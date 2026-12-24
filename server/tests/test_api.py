from __future__ import annotations

import io
import json
import shutil
import subprocess
import time

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from conftest import synth
from rhythm_server.api.app import create_app


@pytest.fixture()
def client(tmp_path):
    app = create_app(tmp_path / "data", client_dist=None, synchronous_jobs=True)
    with TestClient(app) as c:
        yield c


def wav_bytes(seconds_bars: int = 16, bpm: float = 128.0) -> bytes:
    song = synth(bpm, seconds_bars, 3)
    buf = io.BytesIO()
    sf.write(buf, song.pcm, song.sample_rate, format="WAV", subtype="PCM_16")
    return buf.getvalue()


def test_health(client: TestClient) -> None:
    r = client.get("/api/health")
    assert r.status_code == 200
    body = r.json()
    assert body["ok"] and "4K" in body["keyModes"] and "ELITE" in body["difficulties"] and body["difficulties"][0] == "EASY"
    assert "difficultySystems" not in body


def test_shutdown_only_with_the_desktop_apps_token(tmp_path, monkeypatch) -> None:
    import rhythm_server.api.app as app_module

    stops: list[bool] = []
    monkeypatch.setattr(app_module, "_exit_soon", lambda: stops.append(True))
    # a server the app did not start has no such route
    with TestClient(create_app(tmp_path / "plain", client_dist=None, synchronous_jobs=True)) as c:
        assert c.post("/api/shutdown", headers={"X-Shutdown-Token": "x"}).status_code in (404, 405)
    with TestClient(create_app(tmp_path / "data", client_dist=None, synchronous_jobs=True, shutdown_token="s3cret")) as c:
        assert c.post("/api/shutdown").status_code == 403
        assert c.post("/api/shutdown", headers={"X-Shutdown-Token": "guess"}).status_code == 403
        assert stops == []
        r = c.post("/api/shutdown", headers={"X-Shutdown-Token": "s3cret"})
        assert r.status_code == 202 and r.json() == {"ok": True}
        assert stops == [True]


def test_each_analysis_step_shows_in_the_progress(tmp_path, monkeypatch) -> None:
    """A step that starts right after another (the ML stem separation, once the audio is in memory)
    still shows: the song list would otherwise say "reading the audio" through the whole step."""
    from rhythm_server.api import jobs
    from rhythm_server.api.library import Library

    real = jobs.analyze

    def with_ml_steps(pcm, sr, audio_hash="", overrides=None, progress=None, stems_out=None):
        progress(0.02, "스템 분리 (Demucs)")
        progress(0.35, "비트 추적 (beat_this)")
        return real(pcm, sr, audio_hash, overrides=overrides, progress=progress, stems_out=stems_out, backends={})

    labels: list[str] = []
    update = Library.update_song

    def record(self, song_id, **fields):
        if fields.get("status") == "analyzing":
            labels.append(fields["progress_label"])
        return update(self, song_id, **fields)

    monkeypatch.setattr(jobs, "analyze", with_ml_steps)
    monkeypatch.setattr(Library, "update_song", record)
    with TestClient(create_app(tmp_path / "data", client_dist=None, synchronous_jobs=True)) as c:
        song = c.post("/api/songs", files={"file": ("a.wav", wav_bytes(4), "audio/wav")}).json()["song"]
    assert song["status"] == "ready"
    assert labels[:3] == ["오디오 읽는 중", "스템 분리 (Demucs)", "비트 추적 (beat_this)"]


def test_upload_analyze_generate_and_score(client: TestClient) -> None:
    r = client.post("/api/songs", files={"file": ("groove.wav", wav_bytes(), "audio/wav")})
    assert r.status_code == 201, r.text
    song = r.json()["song"]
    assert song["status"] == "ready"  # synchronous jobs in tests
    assert song["bpm"] is None  # the song's BPM is its first chart's (the model's timing)
    assert song["title"] == "groove"

    # same file again -> same song, not duplicated
    again = client.post("/api/songs", files={"file": ("copy.wav", wav_bytes(), "audio/wav")}).json()
    assert again["song"]["id"] == song["id"] and not again["created"]
    assert len(client.get("/api/songs").json()["songs"]) == 1

    audio = client.get(f"/api/songs/{song['id']}/audio")
    assert audio.status_code == 200 and audio.headers["content-type"] == "audio/flac"
    pcm, sr = sf.read(io.BytesIO(audio.content))
    assert sr == 44100 and abs(len(pcm) / sr * 1000 - song["durationMs"]) < 1

    analysis = client.get(f"/api/songs/{song['id']}/analysis").json()
    assert analysis["tempo"]["constant"]

    r = client.post(f"/api/songs/{song['id']}/charts", json={"keyMode": "8K", "difficulty": "HARD"})
    assert r.status_code == 200, r.text
    chart = r.json()["chart"]
    assert not r.json()["cached"]
    assert chart["meta"]["songId"] == song["id"] and chart["notes"]
    assert client.get(f"/api/songs/{song['id']}").json()["song"]["bpm"] == 128.0  # the stand-in model's timing
    cached = client.post(f"/api/songs/{song['id']}/charts", json={"keyMode": "8K", "difficulty": "HARD"}).json()
    assert cached["cached"] and cached["chart"]["meta"]["chartId"] == chart["meta"]["chartId"]
    fresh = client.post(f"/api/songs/{song['id']}/charts", json={"keyMode": "8K", "difficulty": "HARD", "newSeed": True}).json()
    assert fresh["chart"]["meta"]["chartId"] != chart["meta"]["chartId"]
    assert client.get(f"/api/charts/{chart['meta']['chartId']}").status_code == 200

    score = {
        "chartId": chart["meta"]["chartId"],
        "songId": song["id"],
        "score": 912345,
        "rate": 91.23,
        "maxCombo": 300,
        "lamp": "CLEAR",
        "judgementMode": "NORMAL",
        "breaks": 4,
    }
    assert client.post("/api/scores", json=score).status_code == 201
    assert client.post("/api/scores", json=dict(score, score=950000, rate=95.0, lamp="MAX COMBO")).status_code == 201
    assert client.post("/api/scores", json=dict(score, autoPlay=True)).status_code == 400
    after_best = time.time()
    assert client.post("/api/scores", json=dict(score, score=800000, rate=80.0, lamp="FAILED")).status_code == 201
    records = client.get(f"/api/songs/{song['id']}/scores").json()["records"]
    assert len(records) == 1
    assert records[0]["score"] == 950000 and records[0]["lamp"] == "MAX COMBO" and records[0]["plays"] == 3
    # the last play of the chart, not the best one (the song select's 최근 플레이순)
    assert after_best <= records[0]["lastPlayedAt"] <= time.time()


def test_brief_charts_and_the_records_of_a_chart(client: TestClient) -> None:
    song = client.post("/api/songs/demo", json={"bpm": 140, "bars": 16}).json()["song"]
    req = {"keyMode": "4K", "difficulty": "NORMAL"}
    # the song select's levels: a brief does not make the chart (it is made when opened); it says
    # which chart it would be and the level its tier aims at
    brief = client.post(f"/api/songs/{song['id']}/charts", json={**req, "brief": True}).json()
    assert "chart" not in brief and not brief["cached"] and "notes" not in brief["meta"] and brief["meta"]["predicted"] is True
    assert client.get(f"/api/charts/{brief['meta']['chartId']}").status_code == 404
    # asked for whole: made and saved; the old generator's options are taken and ignored
    full = client.post(f"/api/songs/{song['id']}/charts", json={**req, "params": {"style": "stream", "density": 1.2}}).json()
    assert not full["cached"] and full["chart"]["meta"]["chartId"] == brief["meta"]["chartId"]
    assert client.get(f"/api/charts/{brief['meta']['chartId']}").status_code == 200
    again = client.post(f"/api/songs/{song['id']}/charts", json={**req, "brief": True}).json()
    assert again["cached"] and again["meta"]["noteCount"] == full["chart"]["meta"]["noteCount"] and "predicted" not in again["meta"]
    other = client.post(f"/api/songs/{song['id']}/charts", json={**req, "newSeed": True}).json()["chart"]

    cid = full["chart"]["meta"]["chartId"]
    play = {"chartId": cid, "songId": song["id"], "judgementMode": "NORMAL"}
    plays = [
        dict(play, score=900000, rate=90.0, maxCombo=120, lamp="CLEAR", breaks=6, detail={"ruleset": "RESPECT"}),
        dict(play, score=880000, rate=88.0, maxCombo=200, lamp="HARD CLEAR", breaks=3, detail={"ruleset": "EXSCORE", "exScore": 412}),
        dict(play, score=870000, rate=87.0, maxCombo=90, lamp="FAILED", breaks=9, detail={"ruleset": "GRADE", "weightedScore": 861234.4}),
        dict(play, score=860000, rate=86.0, maxCombo=95, lamp="FAILED", breaks=2, detail={"ruleset": "EXSCORE", "exScore": 380}),
    ]
    for p in plays:
        assert client.post("/api/scores", json=p).status_code == 201
    assert client.post("/api/scores", json=dict(play, chartId=other["meta"]["chartId"], score=1, rate=1, maxCombo=1, lamp="FAILED", breaks=50)).status_code == 201
    records = {r["chartId"]: r for r in client.get(f"/api/songs/{song['id']}/scores").json()["records"]}
    r = records[cid]
    # the best play's score and RATE; the best lamp and MAX COMBO and the fewest BREAK of any play
    assert (r["score"], r["rate"], r["lamp"], r["maxCombo"], r["minBreaks"], r["plays"]) == (900000, 90.0, "HARD CLEAR", 200, 2, 4)
    # the best of each score rule, among the plays under it
    assert r["exScore"] == 412 and r["weightedScore"] == 861234
    # the default pattern of its tier, and the other one not; the generator that made them
    assert r["defaultSeed"] is True and records[other["meta"]["chartId"]]["defaultSeed"] is False
    assert r["generatorVersion"] == full["chart"]["meta"]["generator"]["version"]
    assert records[other["meta"]["chartId"]]["exScore"] is None and records[other["meta"]["chartId"]]["weightedScore"] is None


def test_records_leave_out_charts_of_the_removed_difficulty_systems(tmp_path) -> None:
    """DJMAX and EZ2ON were taken out (2026-10-27): a chart saved on one of them keeps its file, but
    its records are no longer listed, also when the library learns its system from the chart file."""
    import json
    import sqlite3

    data = tmp_path / "data"
    with TestClient(create_app(data, client_dist=None, synchronous_jobs=True)) as c:
        sid = c.post("/api/songs/demo", json={"bpm": 140, "bars": 8, "seed": 3}).json()["song"]["id"]
        req = {"keyMode": "4K", "difficulty": "NORMAL"}
        assert c.post(f"/api/songs/{sid}/charts", json={**req, "targetLevel": 21}).status_code == 422  # levels end at 20
        ids = [c.post(f"/api/songs/{sid}/charts", json={**req, "newSeed": k > 0}).json()["chart"]["meta"]["chartId"] for k in range(2)]
        for cid in ids:
            score = {"chartId": cid, "songId": sid, "score": 900000, "rate": 90.0, "maxCombo": 10, "lamp": "CLEAR", "judgementMode": "NORMAL", "breaks": 1}
            assert c.post("/api/scores", json=score).status_code == 201
        records = c.get(f"/api/songs/{sid}/scores").json()["records"]
        assert {r["chartId"] for r in records} == set(ids) and all("system" not in r for r in records)

    # the second chart as one made on DJMAX before: its file says so, the library column is not filled yet
    path = data / "charts" / f"{ids[1]}.json"
    chart = json.loads(path.read_text(encoding="utf-8"))
    chart["meta"]["difficultySystem"] = "DJMAX"
    path.write_text(json.dumps(chart), encoding="utf-8")
    db = sqlite3.connect(data / "library.sqlite3")
    db.execute("UPDATE charts SET system = NULL WHERE id = ?", (ids[1],))
    db.commit()
    db.close()
    with TestClient(create_app(data, client_dist=None, synchronous_jobs=True)) as c:
        assert [r["chartId"] for r in c.get(f"/api/songs/{sid}/scores").json()["records"]] == [ids[0]]
        songs = {s["id"]: s for s in c.get("/api/songs").json()["songs"]}
        assert [r["chartId"] for r in songs[sid]["records"]] == [ids[0]]


def test_records_by_judgement_mode(client: TestClient) -> None:
    song = client.post("/api/songs/demo", json={"bpm": 140, "bars": 8}).json()["song"]
    cid = client.post(f"/api/songs/{song['id']}/charts", json={"keyMode": "4K", "difficulty": "NORMAL"}).json()["chart"]["meta"]["chartId"]
    play = {"chartId": cid, "songId": song["id"]}
    plays = [
        dict(play, judgementMode="NORMAL", score=950000, rate=95.0, maxCombo=180, lamp="CLEAR", breaks=4, detail={"ruleset": "RESPECT"}),
        dict(play, judgementMode="NORMAL", score=930000, rate=93.0, maxCombo=200, lamp="HARD CLEAR", breaks=2, detail={"ruleset": "EXSCORE", "exScore": 300}),
        dict(play, judgementMode="HARD", score=800000, rate=80.0, maxCombo=90, lamp="CLEAR", breaks=7, detail={"ruleset": "EXSCORE", "exScore": 250}),
        dict(play, judgementMode="HARD", score=820000, rate=82.0, maxCombo=60, lamp="FAILED", breaks=9, detail={"ruleset": "RESPECT"}),
    ]
    ids = [client.post("/api/scores", json=p).json()["id"] for p in plays]
    r = client.get(f"/api/songs/{song['id']}/scores").json()["records"][0]
    # the chart's record is the best of every play, whatever its judgement mode
    assert (r["score"], r["lamp"], r["maxCombo"], r["minBreaks"], r["exScore"], r["plays"]) == (950000, "HARD CLEAR", 200, 2, 300, 4)
    # and the bests of each judgement mode on their own, which a play is compared with
    normal, hard = r["byMode"]["NORMAL"], r["byMode"]["HARD"]
    assert set(r["byMode"]) == {"NORMAL", "HARD"}
    assert (normal["score"], normal["rate"], normal["lamp"], normal["minBreaks"], normal["exScore"], normal["weightedScore"], normal["plays"]) == (950000, 95.0, "HARD CLEAR", 2, 300, None, 2)
    assert (hard["score"], hard["rate"], hard["lamp"], hard["minBreaks"], hard["exScore"], hard["maxCombo"], hard["plays"]) == (820000, 82.0, "CLEAR", 7, 250, 90, 2)
    assert (normal["bestScoreId"], hard["bestScoreId"]) == (ids[0], ids[3])
    # a song's own records carry them (the result screen asks for these); the library's list does not
    assert "byMode" in client.get(f"/api/songs/{song['id']}").json()["song"]["records"][0]
    assert all("byMode" not in rec for s in client.get("/api/songs").json()["songs"] for rec in s["records"])


def test_the_fewest_break_is_of_the_runs_that_reached_the_end(client: TestClient) -> None:
    song = client.post("/api/songs/demo", json={"bpm": 140, "bars": 8}).json()["song"]
    cid = client.post(f"/api/songs/{song['id']}/charts", json={"keyMode": "4K", "difficulty": "NORMAL"}).json()["chart"]["meta"]["chartId"]
    play = {"chartId": cid, "songId": song["id"], "score": 500000, "rate": 50.0, "maxCombo": 40}

    def record() -> dict:
        return client.get(f"/api/songs/{song['id']}/scores").json()["records"][0]

    # a HAZARD run stopped by its first BREAK: the notes after it were never played, so its 1 is no fewest
    hazard = dict(play, judgementMode="NORMAL", lamp="FAILED", breaks=1, detail={"ruleset": "RESPECT", "gauge": "HAZARD", "failedAtMs": 9100.0})
    assert client.post("/api/scores", json=hazard).status_code == 201
    r = record()
    assert (r["minBreaks"], r["byMode"]["NORMAL"]["minBreaks"], r["plays"]) == (None, None, 1)
    assert all(rec["minBreaks"] is None for s in client.get("/api/songs").json()["songs"] if s["id"] == song["id"] for rec in s["records"])
    plays = [
        # a clear; a NORMAL gauge that ended under its clear line (it played every note), saved
        # without failedAtMs as plays from before it was kept
        dict(play, judgementMode="NORMAL", lamp="CLEAR", breaks=16, detail={"ruleset": "RESPECT", "gauge": "NORMAL", "failedAtMs": None}),
        dict(play, judgementMode="NORMAL", lamp="FAILED", breaks=12, detail={"ruleset": "RESPECT"}),
        # HARD JUDGEMENT: an EX-HARD run that failed partway, and a clear
        dict(play, judgementMode="HARD", lamp="FAILED", breaks=2, detail={"ruleset": "RESPECT", "gauge": "EX-HARD", "failedAtMs": 30000.0}),
        dict(play, judgementMode="HARD", lamp="HARD CLEAR", breaks=5, detail={"ruleset": "RESPECT", "gauge": "HARD", "failedAtMs": None}),
    ]
    for p in plays:
        assert client.post("/api/scores", json=p).status_code == 201
    r = record()
    assert (r["minBreaks"], r["byMode"]["NORMAL"]["minBreaks"], r["byMode"]["HARD"]["minBreaks"], r["plays"]) == (5, 12, 5, 5)


def png_bytes() -> bytes:
    """A 1×1 PNG."""
    import struct
    import zlib

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(b"\x00\xff\x00\x00")) + chunk(b"IEND", b"")


def test_a_song_takes_a_picture_as_its_cover(client: TestClient) -> None:
    song = client.post("/api/songs/demo", json={"bpm": 140, "bars": 8}).json()["song"]
    assert not song["hasCover"] and song["coverAt"] is None
    assert client.get(f"/api/songs/{song['id']}/cover").status_code == 404
    # its content decides what it is, whatever it is called
    r = client.post(f"/api/songs/{song['id']}/cover", files={"file": ("jacket.jpg", png_bytes(), "image/jpeg")})
    assert r.status_code == 201, r.text
    covered = r.json()["song"]
    assert covered["hasCover"] and covered["coverAt"] is not None
    got = client.get(f"/api/songs/{song['id']}/cover")
    assert got.status_code == 200 and got.headers["content-type"] == "image/png" and got.content == png_bytes()
    assert client.post(f"/api/songs/{song['id']}/cover", files={"file": ("notes.png", b"not a picture", "image/png")}).status_code == 415
    assert client.delete(f"/api/songs/{song['id']}/cover").status_code == 204
    after = client.get(f"/api/songs/{song['id']}").json()["song"]
    assert not after["hasCover"] and after["coverAt"] >= covered["coverAt"]
    assert client.get(f"/api/songs/{song['id']}/cover").status_code == 404


def test_bpm_correction_triggers_reanalysis(client: TestClient) -> None:
    song = client.post("/api/songs", files={"file": ("g.wav", wav_bytes(), "audio/wav")}).json()["song"]
    r = client.patch(f"/api/songs/{song['id']}", json={"bpm": 64.0, "title": "새 제목"})
    body = r.json()
    assert body["reanalyzing"] and body["song"]["title"] == "새 제목"
    assert body["song"]["overrides"]["bpm"] == 64.0
    r = client.patch(f"/api/songs/{song['id']}", json={"clearBpm": True})
    assert r.json()["reanalyzing"] and "bpm" not in r.json()["song"]["overrides"]


def test_the_corrections_of_a_song_can_all_be_taken_back(client: TestClient) -> None:
    song = client.post("/api/songs", files={"file": ("g.wav", wav_bytes(), "audio/wav")}).json()["song"]
    r = client.patch(f"/api/songs/{song['id']}", json={"bpm": 64.0, "offsetShiftMs": 10})
    assert r.json()["song"]["overrides"] == {"bpm": 64.0, "offsetShiftMs": 10.0}
    # both at once, and nothing is left behind: a shift of 0 kept would still count as a correction
    r = client.patch(f"/api/songs/{song['id']}", json={"clearBpm": True, "offsetShiftMs": 0})
    assert r.json()["reanalyzing"] and r.json()["song"]["overrides"] == {}
    # nothing to take back: the song is not analysed again
    assert not client.patch(f"/api/songs/{song['id']}", json={"clearBpm": True, "offsetShiftMs": 0}).json()["reanalyzing"]


def test_demo_song_and_errors(client: TestClient) -> None:
    demo = client.post("/api/songs/demo", json={"bpm": 140, "bars": 16}).json()["song"]
    assert demo["status"] == "ready" and demo["bpm"] is None
    assert client.post("/api/songs", files={"file": ("x.txt", b"nope", "text/plain")}).status_code == 415
    assert client.post("/api/songs", files={"file": ("bad.mp3", b"not audio", "audio/mpeg")}).status_code == 422
    assert client.get("/api/songs/does-not-exist").status_code == 404
    assert client.post(f"/api/songs/{demo['id']}/charts", json={"keyMode": "9K"}).status_code == 400
    assert client.delete(f"/api/songs/{demo['id']}").status_code == 204
    assert client.get("/api/songs").json()["songs"] == []


def test_decoding_other_formats(tmp_path) -> None:
    from rhythm_server import audio_io

    song = synth(128.0, 4, 3)
    for fmt, ext in (("FLAC", ".flac"), ("OGG", ".ogg")):
        path = tmp_path / f"s{ext}"
        sf.write(path, song.pcm, song.sample_rate, format=fmt)
        pcm = audio_io.decode_audio(path)
        assert pcm.shape[1] == 2
        assert abs(len(pcm) - len(song.pcm)) < song.sample_rate * 0.05
    mono = tmp_path / "mono48k.wav"
    sf.write(mono, np.mean(song.pcm, axis=1), 48000)
    pcm = audio_io.decode_audio(mono)
    assert pcm.shape[1] == 2  # resampled to 44.1k stereo


def test_the_canonical_audio_is_known_before_its_file_is_written(tmp_path) -> None:
    """audio_io.canonical_pcm gives what the 16-bit FLAC gives back, bit for bit (the sign of zero
    too), so an upload's analysis can start on it while the file is written."""
    from rhythm_server import audio_io

    rng = np.random.default_rng(4)
    cases = [
        synth(128.0, 4, 3).pcm,
        rng.uniform(-1.0, 1.0, (50000, 2)),
        rng.normal(0.0, 1.5, (50000, 2)),  # louder than full scale: normalized first
        rng.normal(0.0, 1e-5, (20000, 2)),  # mostly zeros, rounded from both sides
    ]
    for pcm in cases:
        pcm = np.ascontiguousarray(pcm, dtype=np.float32)
        audio_io.write_canonical(tmp_path / "a.flac", pcm)
        back, sr = audio_io.read_canonical(tmp_path / "a.flac")
        known = audio_io.canonical_pcm(pcm)
        assert known is not None and sr == 44100
        assert known.dtype == back.dtype and np.array_equal(known.view(np.int32), back.view(np.int32))
    bad = np.zeros((100, 2), dtype=np.float32)
    bad[5] = np.nan
    assert audio_io.canonical_pcm(bad) is None


def test_an_upload_starts_its_analysis_before_its_file_is_written(tmp_path) -> None:
    from rhythm_server import audio_io
    from rhythm_server.analysis.analyzer import analyze

    app = create_app(tmp_path / "data", client_dist=None)
    queue = app.state.queue
    handed: list[bool] = []
    submit = queue.submit
    queue.submit = lambda song_id, pcm=None: handed.append(pcm is not None) or submit(song_id, pcm=pcm)
    with TestClient(app) as c:
        song = c.post("/api/songs", files={"file": ("groove.wav", wav_bytes(), "audio/wav")}).json()["song"]
        end = time.monotonic() + 120
        while (song := c.get(f"/api/songs/{song['id']}").json()["song"])["status"] not in ("ready", "error"):
            assert time.monotonic() < end
            time.sleep(0.02)
        assert song["status"] == "ready" and handed == [True]
        lib = c.app.state.library
        assert c.get(f"/api/songs/{song['id']}/audio").status_code == 200
        assert not list(lib.song_dir(song["id"]).glob("*.part"))
        # the analysis is the one the file gives
        pcm, sr = audio_io.read_canonical(lib.audio_path(song["id"]))
        made = json.dumps(analyze(pcm, sr, song["audioHash"], overrides={}), sort_keys=True)
        assert json.dumps(lib.load_analysis(song["id"]), sort_keys=True) == made


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="needs the ffmpeg CLI to build a tagged file")
def test_tags_and_cover_are_imported(client: TestClient, tmp_path) -> None:
    song = synth(128.0, 4, 3)
    wav = tmp_path / "in.wav"
    sf.write(wav, song.pcm, song.sample_rate)
    cover = tmp_path / "cover.png"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=blue:s=32x32", "-frames:v", "1", str(cover)], check=True)
    mp3 = tmp_path / "tagged.mp3"
    subprocess.run(
        ["ffmpeg", "-loglevel", "error", "-y", "-i", str(wav), "-i", str(cover), "-map", "0", "-map", "1", "-c:a", "libmp3lame",
         "-c:v", "png", "-disposition:v", "attached_pic", "-id3v2_version", "3", "-metadata", "title=태그 제목", "-metadata", "artist=태그 아티스트", str(mp3)],
        check=True,
    )
    body = client.post("/api/songs", files={"file": ("tagged.mp3", mp3.read_bytes(), "audio/mpeg")}).json()["song"]
    assert body["title"] == "태그 제목" and body["artist"] == "태그 아티스트" and body["hasCover"]
    r = client.get(f"/api/songs/{body['id']}/cover")
    assert r.status_code == 200 and r.content[:8] == b"\x89PNG\r\n\x1a\n"
    assert abs(body["durationMs"] - len(song.pcm) / song.sample_rate * 1000) < 30  # encoder delay/padding trimmed


def test_ids_are_validated_before_touching_files(client: TestClient) -> None:
    assert client.get("/api/charts/..%2F..%2Flibrary").status_code == 404
    assert client.get("/api/charts/not-a-chart").status_code == 404
    assert client.get("/api/songs/..%2Fcharts/analysis").status_code == 404
    assert client.get("/api/songs/ABCDEF0123456789").status_code == 404


def test_sketch_is_the_songs_sections_and_peaks(client: TestClient) -> None:
    song = client.post("/api/songs", files={"file": ("groove.wav", wav_bytes(), "audio/wav")}).json()["song"]
    sketch = client.get(f"/api/songs/{song['id']}/sketch").json()
    analysis = client.get(f"/api/songs/{song['id']}/analysis").json()
    assert len(sketch["peaks"]) == 64 and max(sketch["peaks"]) == 1.0 and min(sketch["peaks"]) >= 0.0
    assert [s["label"] for s in sketch["sections"]] == [s["label"] for s in analysis["sections"]]
    assert sketch["beatsPerBar"] == 4 and sketch["previewMs"] == analysis["previewMs"]
    assert set(sketch["stems"]) == {"drums", "bass", "vocals", "other"}
    assert client.get("/api/songs/0000000000000000/sketch").status_code == 404


def test_sound_is_the_songs_loudness_and_the_starts_of_its_sounds(client: TestClient) -> None:
    song = client.post("/api/songs", files={"file": ("groove.wav", wav_bytes(), "audio/wav")}).json()["song"]
    answer = client.get(f"/api/songs/{song['id']}/sound")
    analysis = client.get(f"/api/songs/{song['id']}/analysis")
    sound, whole = answer.json(), analysis.json()
    assert sound["frameMs"] == whole["energy"]["frameMs"] and sound["energy"] == whole["energy"]["values"]
    assert len(sound["onsets"]) == len(whole["onsets"]) > 0
    for (t, strength, low, high), o in zip(sound["onsets"], sorted(whole["onsets"], key=lambda o: o["t"])):
        assert abs(t - o["t"]) <= 0.051 and abs(strength - o["strength"]) <= 0.00051
        assert abs(low - o["bands"][0]) <= 0.0051 and abs(high - o["bands"][2]) <= 0.0051
    assert len(answer.content) < 0.25 * len(analysis.content)  # fetched as a play is made ready
    assert client.get("/api/songs/0000000000000000/sound").status_code == 404


def test_sound_of_an_analysis_that_lacks_some_of_it() -> None:
    from rhythm_server.api.sound import sound_of

    assert sound_of({}) == {"frameMs": 100.0, "energy": [], "onsets": []}
    rows = [{"t": 900.04, "strength": 0.5}, {"strength": 1.0}, {"t": 100, "strength": 0.25, "bands": [0.9, 0.1, 0.2]}]
    assert sound_of({"onsets": rows})["onsets"] == [[100.0, 0.25, 0.9, 0.2], [900.0, 0.5, 0.0, 0.0]]


def test_charts_and_records_of_a_key_mode_taken_out_stay_on_disk_and_are_not_listed(tmp_path) -> None:
    """7K+1S was taken out (2026-11-17): a library that holds its charts, plays and replays opens as
    before, without them. Nothing is deleted."""
    import json
    import sqlite3

    data = tmp_path / "data"
    with TestClient(create_app(data, client_dist=None, synchronous_jobs=True)) as c:
        sid = c.post("/api/songs/demo", json={"bpm": 140, "bars": 8, "seed": 3}).json()["song"]["id"]
        base = c.post(f"/api/songs/{sid}/charts", json={"keyMode": "8K", "difficulty": "NORMAL"}).json()["chart"]
        kept = c.post(f"/api/songs/{sid}/charts/custom", json={"baseChartId": base["meta"]["chartId"], "name": "mine", "notes": base["notes"]})
        assert kept.status_code == 201, kept.text
        gone = c.post(f"/api/songs/{sid}/charts/custom", json={"baseChartId": base["meta"]["chartId"], "name": "old", "notes": base["notes"][:-1]})
        kept_id, gone_id = kept.json()["chart"]["meta"]["chartId"], gone.json()["chart"]["meta"]["chartId"]
        for cid in (kept_id, gone_id):
            play = {"chartId": cid, "songId": sid, "score": 900000, "rate": 90.0, "maxCombo": 10, "lamp": "CLEAR", "judgementMode": "NORMAL", "breaks": 1}
            assert c.post("/api/scores", json=play).status_code == 201
    # the second one as a library from before has it: a chart of 7K+1S, in the database and in its file
    path = data / "charts" / f"{gone_id}.json"
    chart = json.loads(path.read_text(encoding="utf-8"))
    chart["meta"]["keyMode"] = "7K+1S"
    path.write_text(json.dumps(chart), encoding="utf-8")
    db = sqlite3.connect(data / "library.sqlite3")
    db.execute("UPDATE charts SET key_mode = '7K+1S' WHERE id = ?", (gone_id,))
    db.commit()
    db.close()
    with TestClient(create_app(data, client_dist=None, synchronous_jobs=True)) as c:
        assert "7K+1S" not in c.get("/api/health").json()["keyModes"]
        saved = c.get(f"/api/songs/{sid}/charts").json()
        assert [x["chartId"] for x in saved["charts"]] == [kept_id] and saved["retired"] == [{"keyMode": "7K+1S", "count": 1}]
        for records in (c.get(f"/api/songs/{sid}/scores").json()["records"], c.get("/api/songs").json()["songs"][0]["records"], c.get(f"/api/songs/{sid}").json()["song"]["records"]):
            assert [r["chartId"] for r in records] == [kept_id]
        # it cannot be opened, exported or edited from, and no chart of the mode is made; its file is still there
        r = c.get(f"/api/charts/{gone_id}")
        assert r.status_code == 410 and "7K+1S" in r.json()["detail"]
        assert c.get(f"/api/charts/{gone_id}/export", params={"format": "osu"}).status_code == 410
        assert c.post(f"/api/songs/{sid}/charts/custom", json={"baseChartId": gone_id, "name": "x", "notes": base["notes"]}).status_code == 410
        assert c.post(f"/api/songs/{sid}/charts", json={"keyMode": "7K+1S", "difficulty": "NORMAL"}).status_code == 400
        assert path.exists() and c.get(f"/api/charts/{kept_id}").status_code == 200


def test_records_of_charts_made_on_the_tiers_before_are_kept_but_not_listed(tmp_path) -> None:
    """The tiers became EASY 1-5 … ELITE 19-20 (2026-11-19): a generated chart made on the tiers before
    (system GRG, NORMAL 1-4 … MASTER 17-20; HARD, EXPERT and ELITE are names of both) keeps its file and
    plays, but they are no record (no lamp of it on a tier of the same name), and the song says how
    many such charts were played. Edited and imported charts stay, under the tier of their level."""
    import json
    import sqlite3

    from rhythm_server.config import saved_chart_tier
    from rhythm_server.formats.bms import bms_difficulty

    data = tmp_path / "data"
    with TestClient(create_app(data, client_dist=None, synchronous_jobs=True)) as c:
        sid = c.post("/api/songs/demo", json={"bpm": 140, "bars": 8, "seed": 3}).json()["song"]["id"]
        ids = [c.post(f"/api/songs/{sid}/charts", json={"keyMode": "4K", "difficulty": t}).json()["chart"]["meta"]["chartId"] for t in ("HARD", "EXPERT")]
        for cid in ids:
            score = {"chartId": cid, "songId": sid, "score": 900000, "rate": 90.0, "maxCombo": 10, "lamp": "CLEAR", "judgementMode": "NORMAL", "breaks": 1}
            assert c.post("/api/scores", json=score).status_code == 201
        assert {r["chartId"] for r in c.get(f"/api/songs/{sid}/scores").json()["records"]} == set(ids)
        assert c.get(f"/api/songs/{sid}/charts").json()["retiredRecords"] == 0
    # the second one as made before: its file has no system, nor has the library's row
    path = data / "charts" / f"{ids[1]}.json"
    chart = json.loads(path.read_text(encoding="utf-8"))
    del chart["meta"]["difficultySystem"]
    path.write_text(json.dumps(chart), encoding="utf-8")
    db = sqlite3.connect(data / "library.sqlite3")
    db.execute("UPDATE charts SET system = NULL WHERE id = ?", (ids[1],))
    db.commit()
    db.close()
    with TestClient(create_app(data, client_dist=None, synchronous_jobs=True)) as c:
        assert [r["chartId"] for r in c.get(f"/api/songs/{sid}/scores").json()["records"]] == [ids[0]]
        assert [r["chartId"] for r in {s["id"]: s for s in c.get("/api/songs").json()["songs"]}[sid]["records"]] == [ids[0]]
        assert c.get(f"/api/songs/{sid}/charts").json()["retiredRecords"] == 1
        assert path.exists() and c.get(f"/api/charts/{ids[1]}").status_code == 200  # kept, and opens
    # edited and imported charts show under the tier of their level when theirs is gone or does not hold it
    assert [saved_chart_tier(d, lv) for d, lv in (("MASTER", 18), ("ELITE", 14), ("HARD", 7), ("HARD", 12), ("NORMAL", None))] == [
        "EXPERT", "HARD", "NORMAL", "HARD", "NORMAL"]
    # BMS #DIFFICULTY by the tier of the level
    assert [bms_difficulty({"difficulty": "MASTER", "level": lv}) for lv in (3, 8, 12, 16, 20)] == [1, 2, 3, 4, 5]


def test_uploads_that_fail_leave_nothing_in_tmp(tmp_path, monkeypatch) -> None:
    import rhythm_server.api.app as app_module
    from rhythm_server.api.library import Library

    data = tmp_path / "data"
    with TestClient(create_app(data, client_dist=None, synchronous_jobs=True)) as c:
        tmp = data / "tmp"
        # too big
        monkeypatch.setattr(app_module, "MAX_UPLOAD_BYTES", 1000)
        assert c.post("/api/songs", files={"file": ("big.wav", wav_bytes(4), "audio/wav")}).status_code == 413
        assert list(tmp.iterdir()) == []
        # not audio: read, failed, removed
        monkeypatch.setattr(app_module, "MAX_UPLOAD_BYTES", 300 * 1024 * 1024)
        assert c.post("/api/songs", files={"file": ("noise.wav", b"RIFF not a wave", "audio/wav")}).status_code == 422
        assert list(tmp.iterdir()) == []
        # the library failing before the file is moved in (here: hashing it) still removes the upload
        def broken(_path):
            raise OSError("disk went away")

        monkeypatch.setattr("rhythm_server.audio_io.file_sha256", broken)
        assert c.post("/api/songs", files={"file": ("a.wav", wav_bytes(4), "audio/wav")}).status_code == 422
        assert list(tmp.iterdir()) == []
        monkeypatch.undo()
        # a background video whose saving fails
        song = c.post("/api/songs", files={"file": ("a.wav", wav_bytes(4), "audio/wav")}).json()["song"]

        def no_room(*_args):
            raise OSError("no room")

        monkeypatch.setattr(Library, "save_bga", no_room)
        with pytest.raises(OSError):
            c.post(f"/api/songs/{song['id']}/bga", files={"file": ("v.mp4", b"\x00" * 2048, "video/mp4")})
        assert list(tmp.iterdir()) == []


def test_what_a_stopped_server_left_in_tmp_is_cleared_after_a_day(tmp_path) -> None:
    import os

    from rhythm_server.api.library import Library

    root = tmp_path / "data"
    Library(root)
    tmp = root / "tmp"
    old_file, old_dir, new_file = tmp / "1.wav", tmp / "2-import", tmp / "3.mp4"
    old_file.write_bytes(b"x")
    (old_dir / "package").mkdir(parents=True)
    (old_dir / "package" / "a.osu").write_text("x")
    new_file.write_bytes(b"y")
    day_ago = time.time() - 25 * 3600
    for p in (old_file, old_dir):
        os.utime(p, (day_ago, day_ago))
    Library(root)
    assert sorted(p.name for p in tmp.iterdir()) == ["3.mp4"]
