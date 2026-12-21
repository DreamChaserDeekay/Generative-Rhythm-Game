"""The desktop separator's audio contract and its independent, opt-in cache."""

import hashlib
import io
import json
import runpy
import threading
import zipfile
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from rhythm_server.analysis import clean_stems as cs
from rhythm_server.api import separation
from rhythm_server.api.app import create_app


def isolated(part):
    result = np.zeros((6, len(part), 2), np.float32)
    result[4] = part
    return result


def test_route_preserves_the_attack_under_a_louder_sustained_chord():
    # Other, guitar and piano, at 20 ms intervals. The other notes of a chart
    # use one consistent choice through the onset, not a second copy of the chord.
    energy = np.zeros((3, 18))
    energy[1, :10] = 0.8**2
    energy[2, 5:14] = 0.55**2
    energy[0, 14:] = 0.4**2
    route = cs.melody_route(energy)
    assert len(route) == 18
    assert route[0] == "g" and route[4:6] == "pp" and route[14] == "o"
    assert cs.melody_route(np.zeros_like(energy)) == "o" * len(route)


@pytest.mark.parametrize("size", [1, 2047, 10 * cs.HOP, 10 * cs.HOP + 1, 28 * cs.HOP + 15])
def test_edges_stereo_and_overlapping_windows_preserve_an_isolated_instrument(tmp_path, size):
    rng = np.random.default_rng(57)
    pcm = rng.uniform(-0.9, 0.9, size=(size, 2)).astype(np.float32)
    source = tmp_path / "mix.flac"
    sf.write(source, pcm, 44100, subtype="PCM_16")
    mix, _ = sf.read(source)
    progress = []
    result = cs.render(source, tmp_path, isolated, 2 * cs.GUARD + cs.SHIFT + 10 * cs.HOP, progress.append)
    assert result["frames"] == size
    assert result["melody"] == "g" * ((size + cs.HOP - 1) // cs.HOP)
    assert progress == sorted(set(progress)) and progress[-1] == 1
    for name in cs.TRACKS:
        track = tmp_path / f"{name}.flac"
        assert sf.info(track).subtype == "PCM_24"
        data, sr = sf.read(track)
        assert sr == 44100 and data.shape == mix.shape
        assert np.max(abs(data - (mix if name == "guitar" else 0))) < 2e-6


def test_residual_goes_to_active_bands_and_tracks_sum_to_the_mix():
    t = np.arange(44100) / 44100
    parts = np.zeros((6, len(t), 2), np.float32)
    parts[0] = (0.5 * np.sin(t * 2 * np.pi * 80))[:, None]
    parts[3] = (0.25 * np.sin(t * 2 * np.pi * 880))[:, None]
    mix = parts.sum(axis=0)
    estimated = parts.copy()
    estimated[0] *= 0.96
    estimated[3] *= 0.92
    restored = cs.reconcile(estimated, mix)
    assert abs(restored.sum(axis=0) - mix).max() < 1e-6
    assert abs(restored[[1, 2, 4, 5]]).max() < 1e-6
    assert abs(restored[:, 2205:-2205] - parts[:, 2205:-2205]).max() < 2e-5
    estimated[0] *= 3
    estimated[3] = mix - estimated[0]
    restored = cs.reconcile(estimated, mix)
    assert abs(restored).max() <= 1
    assert abs(restored.sum(axis=0) - mix).max() < 1e-6
    assert not cs.reconcile(np.zeros_like(parts), np.zeros_like(mix)).any()
    with pytest.raises(ValueError, match="무음"):
        cs.reconcile(np.zeros_like(parts), mix)
    estimated[1, 25, 0] = np.nan
    with pytest.raises(ValueError, match="샘플"):
        cs.reconcile(estimated, mix)


def test_silent_audio_does_not_invent_a_track_or_run_inference(tmp_path):
    source = tmp_path / "silent.flac"
    sf.write(source, np.zeros((22050, 2)), 44100)
    result = cs.render(source, tmp_path, lambda _: pytest.fail("silence"), 588800, lambda _: None)
    assert result["melody"] == "o" * 25
    for track in cs.TRACKS:
        assert not sf.read(tmp_path / f"{track}.flac")[0].any()


def test_drum_check_recovers_a_missing_voice_at_the_original_time_and_preserves_the_rest():
    # Bass panned left, kit and an already isolated vocal on the right.
    t = np.arange(2 * 44100 + 17) / 44100
    mix = np.column_stack((0.31 * np.sin(2 * np.pi * 73 * t), 0.55 * np.sin(2 * np.pi * 810 * t))).astype(np.float32)
    vocal = np.column_stack((np.zeros_like(t), 0.06 * np.sin(2 * np.pi * 510 * t))).astype(np.float32)
    mix += vocal
    parts = np.zeros((6, len(mix), 2), np.float32)
    parts[cs.DRUMS], parts[3] = mix - vocal, vocal
    lengths = []

    def split(pcm):
        lengths.append(len(pcm))
        alt = np.zeros((6, len(pcm), 2), np.float32)
        alt[0, :, 0] = pcm[:, 0]
        alt[cs.DRUMS, :, 1] = pcm[:, 1]
        return alt

    result = cs._check_drum_spill(parts, mix, split)
    assert lengths == [(4 * len(mix) + 4) // 5 + 2 * cs.GUARD]
    assert np.max(abs(result[0, 100:-100, 0] - mix[100:-100, 0])) < 0.001
    assert np.max(abs(result[cs.DRUMS, 100:-100, 0])) < 0.001
    np.testing.assert_allclose(result[3], vocal, atol=1e-6)
    assert not result[[2, 4, 5]].any()
    assert np.max(abs(result.sum(0) - mix)) < 1e-6


def test_drum_check_skips_ordinary_mixes_and_rejects_a_false_voice_on_one_hit():
    mix = np.full((4 * 44100, 2), 0.1, np.float32)
    original = np.zeros((6, len(mix), 2), np.float32)
    original[0] = original[cs.DRUMS] = mix / 2
    cs._check_drum_spill(original.copy(), mix, lambda _: pytest.fail("unnecessary third pass"))
    original[0] = 0
    original[cs.DRUMS] = mix

    def spurious(pcm):
        alt = np.zeros((6, len(pcm), 2), np.float32)
        alt[cs.DRUMS] = pcm
        attack = slice(cs.GUARD, cs.GUARD + 6500)
        alt[0, attack] = pcm[attack]
        alt[cs.DRUMS, attack] = 0
        return alt

    np.testing.assert_array_equal(cs._check_drum_spill(original.copy(), mix, spurious), original)
    np.testing.assert_array_equal(cs._check_drum_spill(original.copy(), mix, lambda x: np.zeros((6, len(x), 2))), original)


def test_model_integrity_and_atomic_download(tmp_path, monkeypatch):
    model = tmp_path / "test.ckpt"
    model.write_bytes(b"bad")
    valid = b"correct"
    options = {"file": model.name, "url": "", "sha256": hashlib.sha256(valid).hexdigest()}
    backend = separation.roformer_backend
    replies = iter([b"wrong", valid])
    monkeypatch.setattr(backend.urllib.request, "urlopen", lambda *a, **kw: io.BytesIO(next(replies)))
    with pytest.raises(ValueError, match="sha256"):
        backend.weights(options, directory=tmp_path)
    assert model.read_bytes() == b"bad"
    assert not list(tmp_path.glob("*.part"))
    progress = []
    assert backend.weights(options, directory=tmp_path, progress=progress.append) == model
    assert progress == [len(valid)]
    assert backend.weights(options, directory=tmp_path).read_bytes() == valid


def test_reference_scores_detect_leakage_even_when_recombined_audio_is_exact(tmp_path):
    measure = runpy.run_path(str(Path(__file__).parents[2] / "scripts/stem_quality.py"))["measure"]
    ref, good, bad = [tmp_path / name for name in ("ref", "good", "bad")]
    for folder in (ref, good, bad):
        folder.mkdir()
    sr = 44100
    t = np.arange(2 * sr + 1) / sr
    parts = np.zeros((6, len(t), 2), np.float32)
    parts[4] = (0.25 * np.sin(2 * np.pi * 300 * t))[:, None]
    parts[3, :sr] = (0.25 * np.sin(2 * np.pi * 550 * t[:sr]))[:, None]
    crossed = parts.copy()
    crossed[3] += parts[4] * 0.1
    crossed[4] *= 0.9
    for i, name in enumerate(cs.TRACKS):
        for folder, data in [(good, parts[i]), (bad, crossed[i])]:
            sf.write(folder / f"{name}.wav", data, sr, subtype="FLOAT")
        if i < 4:
            sf.write(ref / f"{name}.wav", parts[4 if i == 2 else i], sr, subtype="FLOAT")
    clean = measure(ref, good)
    leaked = measure(ref, bad)
    assert clean["sdrDb"]["other"] == 120 and clean["sdrDb"]["bass"] is None
    assert leaked["sumPeakError"] < 1e-6
    assert leaked["quietLeakDb"]["vocals"] == pytest.approx(-20, abs=1e-3)
    assert leaked["meanSdrDb"] < clean["meanSdrDb"]
    with pytest.raises(ValueError, match="six"):
        measure(good, ref)
    sf.write(good / "piano.wav", parts[5, :-1], sr)
    with pytest.raises(ValueError, match="stereo"):
        measure(ref, good)


class FakeWorker:
    def __init__(self, *_):
        self.closed = threading.Event()

    def predict(self, part):
        return isolated(part)

    def interrupt(self):
        self.closed.set()

    close = interrupt


@pytest.fixture()
def setup_song(tmp_path, monkeypatch):
    # No optional analysis models or downloads when running on an ML machine.
    # Manual separation runs in the isolated chart environment.
    monkeypatch.setenv("GRG_ML", "0")
    monkeypatch.setattr(separation.roformer_backend, "weights", lambda *a, **kw: Path("model"))
    monkeypatch.setattr(separation, "Worker", FakeWorker)
    app = create_app(tmp_path / "data", client_dist=None, synchronous_jobs=True)
    with TestClient(app) as client:
        song = client.post("/api/songs/demo", json={"bpm": 200, "bars": 8}).json()["song"]
        yield client, f'/api/songs/{song["id"]}', app.state.separation


def test_six_track_api_cache_toggle_and_four_track_compatibility(setup_song):
    client, base, service = setup_song
    url = base + "/separation"
    assert client.get(url).json()["state"] == "idle"
    assert client.get(url + "/piano").status_code == 404
    assert client.post(url, json={"action": "enable"}).status_code == 409
    assert client.post(url, json={"action": "start"}).status_code == 200
    first = service.thread
    first.join(30)
    status = client.get(url).json()
    assert status["state"] == "ready" and status["enabled"] and "melody" not in status
    assert status["names"] == list(cs.TRACKS)
    assert set(client.get(url + "?routes=true").json()["melody"]) <= {"o", "g"}
    track = client.get(url + "/guitar?rev=" + status["revision"])
    assert track.status_code == 200 and track.headers["content-type"] == "audio/flac"
    actual = sf.read(io.BytesIO(track.content))[0]
    original = sf.read(io.BytesIO(client.get(base + "/audio").content))[0]
    assert np.max(abs(actual - original)) < 2e-6
    assert client.get(url + "/guitar?rev=old").status_code == 404
    assert client.get(url + "/tracks.zip?rev=old").status_code == 404
    response = client.get(url + "/tracks.zip?rev=" + status["revision"])
    assert response.status_code == 200
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        assert archive.testzip() is None
        assert archive.namelist() == [f"{k}.flac" for k in cs.TRACKS]
        assert archive.read("guitar.flac") == track.content
    assert client.get(url + "/manifest.json").status_code == 404
    assert client.get(base + "/stems/guitar").status_code == 404
    assert not client.get(base + "/stems").json()["cached"]
    assert client.post(url, json={"action": "disable"}).json()["enabled"] is False
    assert "melody" not in client.get(url + "?routes=true").json()
    assert client.post(url, json={"action": "enable"}).json()["enabled"] is True
    assert client.post(url, json={"action": "start"}).json()["revision"] == status["revision"]
    assert service.thread is first
    manifest = service.track(base.rsplit("/", 1)[1], "drums").with_name("manifest.json")
    meta = json.loads(manifest.read_text())
    for change in ({"melody": "bad"}, {"revision": None}, {"sha256": "old"}, {"frames": 0}):
        manifest.write_text(json.dumps(meta | change))
        assert client.get(url + "?routes=true").json()["state"] == "idle"
    manifest.write_text(json.dumps(meta))
    service.track(base.rsplit("/", 1)[1], "drums").write_bytes(b"truncated")
    assert client.get(url).json()["state"] == "idle"


def test_source_ml_installation_also_works_without_the_chart_runtime(setup_song, monkeypatch):
    client, base, service = setup_song
    monkeypatch.setattr(service.mapper.runtime, "state", lambda: None)
    monkeypatch.setattr(separation, "installed", lambda name: name == "roformer")
    monkeypatch.setattr(separation.roformer_backend, "_cuda", lambda: False)
    url = base + "/separation"
    assert client.get(url).json()["available"] is False
    assert client.post(url, json={"action": "start"}).status_code == 409
    monkeypatch.setenv("GRG_ML", "1")
    with monkeypatch.context() as ctx:
        ctx.setattr(separation.sys, "frozen", True, raising=False)
        assert client.get(url).json()["available"] is False
    assert service._environment() == ("cpu", True)
    assert client.post(url, json={"action": "start"}).status_code == 200
    service.thread.join(30)
    assert client.get(url).json()["state"] == "ready"


def test_gpu_memory_retry_releases_worker_and_shrinks_windows(setup_song, monkeypatch):
    client, base, service = setup_song
    workers, lengths = [], []

    class LowMemory(FakeWorker):
        def __init__(self, *args):
            super().__init__(*args)
            assert not workers or workers[0].closed.is_set()
            workers.append(self)

        def predict(self, part):
            lengths.append(len(part))
            if len(workers) == 1:
                raise separation.DeviceMemoryError()
            return isolated(part)

    monkeypatch.setattr(service.mapper.runtime, "state", lambda: {"device": "cuda"})
    monkeypatch.setattr(separation, "Worker", LowMemory)
    url = base + "/separation"
    assert client.post(url, json={"action": "start"}).status_code == 200
    service.thread.join(30)
    assert client.get(url).json()["state"] == "ready"
    assert len(workers) == 2 and all(w.closed.is_set() for w in workers)
    assert max(lengths[1:]) <= separation.ml_config()["models"]["roformer"]["dmlChunk"] < lengths[0]


@pytest.mark.parametrize("cancel", [True, False])
def test_cancellation_and_chart_preemption_are_atomic(setup_song, monkeypatch, cancel):
    client, base, service = setup_song
    url = base + "/separation"
    waiting = threading.Event()

    class Interruptible(FakeWorker):
        def predict(self, part):
            if not waiting.is_set():
                waiting.set()
                assert self.closed.wait(10)
                raise BrokenPipeError()
            return isolated(part)

    monkeypatch.setattr(separation, "Worker", Interruptible)
    monkeypatch.setattr(service.mapper, "generate", lambda: {"chart": True})
    client.post(url, json={"action": "start"})
    assert waiting.wait(10)
    job = service.thread
    assert client.post(url, json={"action": "start"}).json()["state"] == "running"
    assert job is service.thread
    assert client.get(url + "/guitar").status_code == 404
    if cancel:
        client.post(url, json={"action": "cancel"})
    else:
        assert service.generate() == {"chart": True}
    job.join(30)
    status = client.get(url).json()
    assert status["state"] == ("idle" if cancel else "ready")
    assert not status.get("error")
    assert not list((service.library.root / "tmp").glob("stems-*"))


def test_failed_download_and_retry_never_publish_half_a_set(setup_song, monkeypatch):
    client, base, service = setup_song
    url = base + "/separation"

    def fail(*a, **kw):
        raise OSError("offline")

    with monkeypatch.context() as ctx:
        ctx.setattr(separation.roformer_backend, "weights", fail)
        client.post(url, json={"action": "start"})
        service.thread.join(10)
    assert client.get(url).json()["error"]
    assert client.get(url + "/drums").status_code == 404
    client.post(url, json={"action": "start"})
    service.thread.join(30)
    assert client.get(url).json()["state"] == "ready"
