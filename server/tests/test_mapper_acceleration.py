"""Offline checks at the boundary between the app, model and difficulty fitter."""
from __future__ import annotations

import copy
from pathlib import Path
from unittest.mock import Mock

import pytest

from rhythm_server.mapper import Mapper, charts, fit, runtime
from rhythm_server.mapper.density_prior import DENSITY


def test_precache_timing_and_configs_and_only_take_complete_snapshots(tmp_path, monkeypatch):
    import sys
    from types import SimpleNamespace
    from rhythm_server.mapper import worker

    seen = {}
    def fetch(repo, allow_patterns):
        seen[repo] = allow_patterns
        return str(tmp_path)

    repo = "OliBomby/Mapperatorinator-v32"
    cfg = Mock()
    fake_hub = SimpleNamespace(snapshot_download=fetch, hf_hub_download=cfg,
                               try_to_load_from_cache=lambda _, f: str(tmp_path / f))
    monkeypatch.setitem(sys.modules, "huggingface_hub", fake_hub)
    assert worker.download(repo) == {"path": str(tmp_path)}
    assert "gamemode=3/*" in seen[repo] and "model.safetensors" in seen[repo]
    cfg.assert_any_call("openai/whisper-base", "config.json")
    cfg.assert_any_call("openai/whisper-small", "config.json")
    folder = tmp_path / "gamemode=3"
    folder.mkdir()
    for name in ("config.json", "tokenizer.json", "model.safetensors"):
        (folder / name).touch()
    assert worker._local_checkpoint(repo, True) == repo
    (folder / "generation_config.json").touch()
    assert worker._local_checkpoint(repo, True) == str(tmp_path)
    assert worker._local_checkpoint(repo, False) == repo
    for name in ("config.json", "tokenizer.json", "model.safetensors", "generation_config.json"):
        (tmp_path / name).touch()
    assert worker._local_checkpoint(repo, False) == str(tmp_path)
    fake_hub.try_to_load_from_cache = lambda *_: None
    assert worker._local_checkpoint(repo, False) == repo
    assert worker._local_checkpoint("local", True) == "local"


def test_cpu_is_explicit_and_upstream_keeps_the_old_ids(tmp_path, monkeypatch):
    monkeypatch.setenv("GRG_MAPPER_HOME", str(tmp_path))
    for key in ("GRG_MAPPER_MODEL", "GRG_MAPPER_SOURCE", "GRG_MAPPER_SRC", "GRG_MAPPER_ALLOW_CPU", "GRG_MAPPER_ACCELERATE"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setattr(runtime, "nvidia_gpus", lambda: [])
    rt = runtime.Runtime()
    assert rt.status()["state"] == "unsupported"
    runtime.save_settings({"allowCpu": True, "model": "v32-mini", "accelerate": True})
    assert rt.status()["state"] == "missing"
    assert runtime.public_settings()["allowCpu"] is True
    assert runtime.public_settings()["model"] == "v32-mini"
    with pytest.raises(ValueError):
        runtime.save_settings({"accelerate": "yes"})
    mapper = Mapper(rt)
    a = dict(audioHash="x", analyzer={"version": 1, "name": "test"})
    new_id = mapper.plan(a, "4K", "HARD", None, 12)[2]
    new_fit = mapper.fit_key("4K")
    monkeypatch.setenv("GRG_MAPPER_ACCELERATE", "0")
    assert mapper.plan(a, "4K", "HARD", None, 12)[2] != new_id
    assert mapper.fit_key("4K") != new_fit
    monkeypatch.setenv("GRG_MAPPER_SOURCE", "upstream")
    monkeypatch.setenv("GRG_MAPPER_ACCELERATE", "1")
    cfg = mapper.config()
    assert not cfg["accelerate"] and "_source" not in cfg
    legacy = {k: v for k, v in cfg.items() if k not in ("allowCpu", "accelerate", "acceleratedStars")}
    assert charts.settings_tag(cfg) == charts.settings_tag(legacy)
    assert charts.chart_id(a, "4K", "HARD", 12, 12, cfg) == charts.chart_id(a, "4K", "HARD", 12, 12, legacy)


def test_calibration_only_applies_to_measured_checkpoint_and_modes():
    cfg = dict(runtime.mapper_config(), accelerate=True, model="v32-mini")
    assert charts.stars_of(13., cfg, "4K") == charts.stars_of(13., cfg, "4K+FX") == 2.56
    assert charts.stars_of(8.5, cfg, "6K+FX") == 2.27
    assert charts.stars_of(8.5, cfg, "8K") == 2.10
    assert charts.stars_of(13., dict(cfg, starsScale=1.5), "4K") == 3.84
    for mode in DENSITY:
        for c in (cfg, dict(cfg, model="v32", _cpu=False), dict(cfg, model="v32", _cpu=True)):
            table = charts.stars_table(c, mode)
            assert all(r < s and u < v for (r, u), (s, v) in zip(table, table[1:]))
        assert len(DENSITY[mode]) == 20 and list(DENSITY[mode]) == sorted(DENSITY[mode])
    for case in (dict(model="v32", _cpu=True), dict(accelerate=False), dict(_lora={4: {"tag": "new"}}),
                 dict(conditions={"4K": {"cfgScale": 2.}}), dict(parallel=True)):
        assert charts.stars_of(13., {**cfg, **case}, "4K") == 3.13
    changed = copy.deepcopy(cfg)
    changed["acceleratedStars"]["v32-mini"]["4K"][0][1] += .01
    assert charts.settings_tag(cfg) != charts.settings_tag(changed)
    assert charts.chart_id({}, "4K", "HARD", 12, 1, cfg) != charts.chart_id({}, "4K", "HARD", 12, 1, changed)


def test_cpu_curve_never_spills_into_fx_conditions_or_custom_weights():
    cfg = dict(runtime.mapper_config(), model="v32", _cpu=True, accelerate=True)

    def stars(mode, **opts):
        return tuple(charts.stars_of(level, {**cfg, **opts}, mode) for level in (8.5, 13.))

    assert stars("6K") == (2.23, 2.71)
    assert stars("6K", _lora={6: {"laneHead": True}}) == stars("6K")
    assert stars("6K+FX") == stars("6K", accelerate=False) == (2.55, 3.16)
    assert stars("6K", conditions={"6K": {"cfgScale": 2}}) == stars("6K+FX")
    assert stars("6K", _lora={6: {"tag": "custom"}}) == stars("6K+FX")
    assert stars("6K", parallel=True) == stars("6K", accelerate=False) == stars("6K+FX")
    for mode in ("4K", "4K+FX", "5K", "6K+FX", "8K"):
        assert stars(mode) == stars(mode, accelerate=False)
    uncalibrated = {**cfg, "acceleratedStars": {}}
    assert charts.settings_tag(cfg) != charts.settings_tag(uncalibrated)
    for option in (dict(parallel=True), dict(temperature=.9), dict(holdNoteRatio=0.),
                   dict(lookback=.4), dict(lookahead=.2), dict(hitsounds=False)):
        assert stars("6K", **option) == stars("6K+FX")
        assert charts.settings_tag({**cfg, **option}) == charts.settings_tag({**uncalibrated, **option})
    for mode in ("4K", "4K+FX", "5K", "6K", "6K+FX", "8K"):
        ids = [charts.chart_id({}, mode, "HARD", 13, 1, c) for c in (cfg, uncalibrated)]
        assert (ids[0] != ids[1]) == (mode == "6K")


def test_cuda_worker_has_its_own_v32_anchors():
    cfg = dict(runtime.mapper_config(), model="v32", _cpu=False, accelerate=True)

    def stars(mode, levels=(8.5, 13., 17.), **opts):
        return tuple(charts.stars_of(level, {**cfg, **opts}, mode) for level in levels)

    # NORMAL, HARD and EXPERT at the middle of a half-star class; +FX as its key count
    assert stars("4K") == stars("4K+FX") == (1.75, 2.25, 3.25)
    assert stars("5K") == (2.38, 2.75, 3.25)
    assert stars("6K") == stars("6K+FX") == (2.25, 2.75, 3.25)
    assert stars("6K", _lora={6: {"laneHead": True}}) == stars("6K")
    # 8K HARD already selects the fitted half-star class. Keep its exact value.
    assert stars("8K") == stars("8K", holdNoteRatio=.1) == (2.25, 3.46, 3.75)
    assert stars("8K", _cpu=True) == stars("8K", accelerate=False) == (2.51, 3.46, 4.43)
    for option in (dict(hitsounds=False), dict(holdNoteRatio=.3), dict(_lora={8: {"tag": "custom"}})):
        assert stars("8K", **option) == stars("8K", accelerate=False)
    for mode in ("4K", "4K+FX", "5K", "6K", "6K+FX", "8K"):
        assert stars(mode, (3.5, 20.)) == stars(mode, (3.5, 20.), accelerate=False)
    assert stars("4K", _cpu=True) == stars("4K", accelerate=False)
    assert stars("6K", (8.5, 13.), _cpu=True) == (2.23, 2.71)
    # anything that changes what the model makes of the stars goes back to the original curve
    uncalibrated = {**cfg, "acceleratedStars": {}}
    for option in (dict(parallel=True), dict(temperature=.9), dict(holdNoteRatio=.3), dict(lookback=.4),
                   dict(lookahead=.2), dict(hitsounds=False), dict(conditions={"6K": {"cfgScale": 2}}),
                   dict(_lora={6: {"tag": "custom"}})):
        assert stars("6K", **option) == stars("6K", accelerate=False)
    for option in (dict(parallel=True), dict(temperature=.9), dict(holdNoteRatio=.3)):
        assert charts.settings_tag({**cfg, **option}) == charts.settings_tag({**uncalibrated, **option})
    # a hold share of 0-0.2 was checked on the CUDA worker (28 charts at 0.1, 14 each at 0 and 0.2)
    for ratio in (0., .1, .2):
        assert stars("4K", holdNoteRatio=ratio) == stars("4K") and stars("6K", holdNoteRatio=ratio) == stars("6K")
        assert charts.settings_tag({**cfg, "holdNoteRatio": ratio}) != charts.settings_tag({**uncalibrated, "holdNoteRatio": ratio})
    assert stars("4K", holdNoteRatio=.1, _cpu=True) == stars("4K", accelerate=False)
    assert stars("6K", (8.5, 13.), holdNoteRatio=.1, _cpu=True) == stars("6K", (8.5, 13.), accelerate=False)
    # a CUDA worker's charts of the calibrated key counts are other charts than a CPU worker's
    for mode in ("4K", "4K+FX", "5K", "6K", "6K+FX", "8K"):
        cuda, cpu = (charts.chart_id({}, mode, "HARD", 13, 1, {**cfg, "_cpu": c}) for c in (False, True))
        assert cuda != cpu


def test_cuda_8k_refit_changes_only_8k_chart_ids():
    cfg = dict(runtime.mapper_config(), model="v32", _cpu=False, accelerate=True)
    curves = cfg["acceleratedStars"]
    prior = {k: v for k, v in curves["v32@cuda"].items() if k != "8K"}
    old = dict(cfg, acceleratedStars={**curves, "v32@cuda": prior})
    for mode in ("4K", "4K+FX", "5K", "6K", "6K+FX", "8K"):
        before, after = (charts.chart_id({}, mode, "NORMAL", 8, 42, c) for c in (old, cfg))
        assert (before != after) == (mode == "8K")


def test_refitting_one_curve_updates_only_the_affected_key_counts(monkeypatch):
    cfg = dict(runtime.mapper_config(), accelerate=True)
    modes = ("4K", "4K+FX", "6K", "6K+FX")

    def ids():
        return [charts.chart_id({}, mode, "HARD", 13, 1, cfg) for mode in modes]

    old, tag = ids(), charts.settings_tag(cfg)
    monkeypatch.setitem(charts.TEMPO_EXPONENT, "4K", charts.TEMPO_EXPONENT["4K"] + .01)
    assert [x != y for x, y in zip(old, ids())] == [True, True, False, False]
    assert tag != charts.settings_tag(cfg)
    assert charts.density_tag("6K") == charts.density_tag("6K+FX")


def test_first_retry_respects_response_and_user_bounds():
    cfg = dict(runtime.mapper_config(), model="v32-mini", accelerate=True)
    rule = fit.settings(cfg)
    table = charts.stars_table(cfg, "4K")
    tries = [(2.56, 7.61)]
    assert fit.retry_stars(tries, 13., rule, table, mini_keys=4) == 3.35
    assert fit.retry_stars(tries, 13., rule, table, mini_keys=6) == 3.58
    assert fit.retry_stars([(2.63, 8.24)], 13., rule, charts.stars_table(cfg, "5K"), mini_keys=5) == 3.64
    # High variance in 8K: defer to the table rather than extrapolating a small fitted slope.
    eight = charts.stars_table(cfg, "8K")
    assert fit.retry_stars(tries, 13., rule, eight, mini_keys=8) == fit.next_stars(tries, 13., rule, eight)
    assert fit.retry_stars(tries, 13., dict(rule, maxStep=1.1), table, mini_keys=4) == 2.82
    assert fit.retry_stars(tries, 17., rule, table, mini_keys=4) == fit.next_stars(tries, 17., rule, table)
    assert fit.retry_stars(tries, 13., rule, table) == fit.next_stars(tries, 13., rule, table)
    tries.append((3.35, 15.6))
    assert fit.retry_stars(tries, 13., rule, table, mini_keys=4) == fit.next_stars(tries, 13., rule, table)


def test_weak_mini_response_does_not_double_the_third_request():
    cfg = dict(runtime.mapper_config(), model="v32-mini", accelerate=True)
    rule = fit.settings(cfg)
    table = charts.stars_table(cfg, "4K+FX")
    tries = [(2.56, 8.30), (3.20, 8.47)]
    assert fit.next_stars(tries, 13., rule, table) == 6.40
    assert fit.retry_stars(tries, 13., rule, table, mini_keys=4) == 5.15
    assert fit.retry_stars(tries, 13., rule, table) == 6.40
    assert fit.retry_stars(tries, 13., rule, table, mini_keys=8) == 6.40
    assert fit.retry_stars(tries, 13., dict(rule, maxStep=1.1), table, mini_keys=4) == 3.52
    tries.append((5.15, 18.2))
    assert fit.retry_stars(tries, 13., rule, table, mini_keys=4) == fit.next_stars(tries, 13., rule, table)


def _sparse(level=8, holds=24):
    return dict(timing={"tempoMap": []}, meta=dict(level=level, rating=level + .2, generator={}),
                notes=[{"type": "hold" if i < holds else "tap"} for i in range(36)])


def _sustains(long=12):
    return {"onsets": [{"t": i * 125, "sustainEnd": i * 125 + 300 if i < long else None}
                       for i in range(40)]}


def test_tap_trial_requires_two_misses_and_measured_sustain_disagreement():
    pair = [_sparse(), _sparse(9)]
    assert fit.try_taps(pair, _sustains(), 11)
    assert not fit.try_taps(pair[:1], _sustains(), 11)
    assert not fit.try_taps(pair + [_sparse()], _sustains(), 11)
    assert not fit.try_taps(pair, _sustains(), 9)
    assert not fit.try_taps([_sparse(holds=17), _sparse()], _sustains(), 11)
    for analysis in [{}, _sustains(0), _sustains(20), {"onsets": [{"t": 1}] * 100 + _sustains()["onsets"]}]:
        assert not fit.try_taps(pair, analysis, 11)


@pytest.mark.parametrize("enabled,ratio,expected", [(True, None, True), (False, None, False),
                                                    (True, 0., False), (True, .45, False)])
def test_tap_trial_reuses_one_retry_and_respects_explicit_ratio(monkeypatch, tmp_path, enabled, ratio, expected):
    path = tmp_path / "retry.osu"
    path.write_text("placeholder", encoding="utf-8")
    answer = dict(seconds=1., osu=str(path))
    make = Mock(return_value=answer)
    first = _sparse()
    monkeypatch.setattr(charts, "make_chart", Mock(side_effect=[_sparse(9), _sparse(10), _sparse(11)]))
    monkeypatch.setattr(fit, "retry_stars", Mock(side_effect=[3.2, 5.15, 6.2]))
    cfg = dict(runtime.mapper_config(), accelerate=True, model="v32-mini", audioFollow=enabled,
               holdNoteRatio=ratio, levelFit=dict(enabled=True, attempts=4))
    chart, _ = Mapper()._fitted(first, "", answer, 2.56, make, _sustains(), "4K+FX", "HARD", 13, 222, "c",
                             cfg, {}, None, first["timing"], [], [], None)
    assert [c.kwargs for c in make.call_args_list] == [{}, {"taps": True} if expected else {}, {}]
    tries = chart["meta"]["generator"]["fit"]["tries"]
    assert [t.get("tapTrial", False) for t in tries] == [False, False, expected, False]
    assert cfg["holdNoteRatio"] == ratio


def test_worker_only_confirms_unmodified_token_only_v32():
    from types import SimpleNamespace
    from rhythm_server.mapper import worker

    train = SimpleNamespace(data=SimpleNamespace(add_diff_token=True), model=SimpleNamespace(do_difficulty_embed=False))
    args = SimpleNamespace(train=train, model_path="OliBomby/Mapperatorinator-v32-mini", lora_path=None)
    model = SimpleNamespace(do_difficulty_embed=False)
    tok = SimpleNamespace(num_diff_classes=24, max_difficulty=12)
    assert worker._half_star_classes(args, model, tok)
    for obj, key, value in ((args, "lora_path", "adapter"), (args, "model_path", "other"),
                            (model, "do_difficulty_embed", True), (train.model, "do_difficulty_embed", True),
                            (train.data, "add_diff_token", False), (tok, "num_diff_classes", 72)):
        before = getattr(obj, key)
        setattr(obj, key, value)
        assert not worker._half_star_classes(args, model, tok)
        setattr(obj, key, before)


def test_discrete_retry_avoids_repeating_the_input_without_exceeding_limits():
    rule = fit.settings({})
    assert fit.distinct_stars(2.38, [], 8.5, rule) == 2.38
    assert fit.distinct_stars(2.38, [(2., 5.5)], 8.5, rule) == 2.50
    assert fit.distinct_stars(2.05, [(2.38, 11.3)], 8.5, rule) == 1.99
    assert fit.distinct_stars(2.85, [(2., 4.), (3.2, 15.)], 8.5, rule) == 2.85
    assert fit.distinct_stars(2.98, [(2.56, 8.), (3.1, 16.)], 13., rule) is None
    assert fit.distinct_stars(2.2, [(2., 5.)], 8.5, dict(rule, maxStep=1.1)) is None
    assert fit.distinct_stars(2.4, [(2., 5.)], 8.5, dict(rule, maxStars=2.49)) is None
    assert fit.distinct_stars(12., [(11.5, 5.)], 8.5, dict(rule, maxStars=16.)) is None


@pytest.mark.parametrize("fixed,fast,expected", [(True, True, 2.5), (False, True, 2.38), (True, False, 2.38)])
def test_fitter_distinguishes_supplied_and_predicted_timing(monkeypatch, tmp_path, fixed, fast, expected):
    timing = {"tempoMap": []}
    path = tmp_path / "sample.osu"
    path.write_text("sample", encoding="utf-8")
    first = dict(timing=timing, meta=dict(level=5, rating=5.4), notes=[])
    answer = dict(seconds=1, acceleration=dict(difficultyStep=.5))
    make = Mock(return_value={**answer, "osu": str(path)})
    monkeypatch.setattr(fit, "retry_stars", lambda *args, **kwargs: 2.38)
    monkeypatch.setattr(charts, "make_chart", lambda *args, **kwargs: dict(
        meta=dict(level=8, rating=8.1, generator={}), notes=[]))
    cfg = dict(runtime.mapper_config(), accelerate=fast, levelFit=dict(enabled=True, attempts=3))
    got, source = Mapper()._fitted(first, "", answer, 2., make, {}, "4K", "NORMAL", 8, 7, "c", cfg, {},
                           None, timing if fixed else None, [], [], None)
    assert source == "sample"
    make.assert_called_once_with(timing, "try1", expected)
    assert got["meta"]["generator"]["fit"].get("avoidedDuplicateClasses", 0) == int(fixed and fast)


def test_request_uses_analysis_only_and_preserves_controls(tmp_path):
    cfg = {**runtime.mapper_config(), "accelerate": True}
    cues = charts.audio_cues(dict(durationMs=1500, title="omit", truth=[1], onsets=[
        {"t": 100, "pitch": 60, "unused": "x"}], waveform={"peaks": [1.], "frameMs": 15, "pcm": [1]}))
    assert set(cues) == {"durationMs", "waveform", "sections", "onsets", "bpm"}
    assert cues["onsets"] == [{"t": 100, "pitch": 60}]
    assert "pcm" not in cues["waveform"]

    def request(**extra):
        return charts.request_for("6K+FX", 13., 90, {**cfg, **extra}, Path("song.wav"), tmp_path, None, {}, cues=cues)

    assert request()["density"] == DENSITY["6K"][12]
    assert request()["cues"] == cues and request()["keycount"] == 6
    cues["bpm"] = 180
    assert request()["density"] > DENSITY["6K"][12]
    cues["bpm"] = 20
    slow = request()["density"]
    cues["bpm"] = 72.5
    assert slow == request()["density"] < DENSITY["6K"][12]
    cues["bpm"] = float("nan")
    assert request()["density"] == DENSITY["6K"][12]
    assert request()["useMelody"] and request()["useRepeats"]
    assert not request(musicality={"melodyWeight": 0})["useMelody"]
    assert not request(musicality={"repeatWeight": 0})["useRepeats"]
    assert not request(holdNoteRatio=0.2)["useRepeats"]
    assert "cues" not in request(musicality={"melodyWeight": 0, "repeatWeight": 0})
    assert "cues" not in request(parallel=True)
    assert "cues" not in request(musicality={"enabled": False})
    assert not {"cues", "density", "accelerate"} & request(accelerate=False).keys()


def test_a_gpu_request_carries_the_configured_segments_and_guarded_encoder(tmp_path):
    """mapper.json gpuDecode reaches a GPU worker's request (worker.args_for decides whether the card
    and the source can use it); the CPU worker, parallel windows and the plain decoder get none of it.
    It is not part of the chart id, like the precision."""
    cfg = {**runtime.mapper_config(), "accelerate": True, "_cpu": False}
    assert cfg["gpuDecode"]["segments"] == 4 and cfg["gpuDecode"]["guardedEncoder"] is True

    def request(**extra):
        return charts.request_for("4K", 12., 7, {**cfg, **extra}, Path("song.wav"), tmp_path, None, {})

    got = request()
    assert (got["gpuSegments"], got["gpuSegmentsMinGiB"], got["gpuGuardedEncoder"]) == (4, 5.5, True)
    assert request(gpuDecode={"models": ["v32"], "segments": 2})["gpuSegments"] == 2
    assert request(gpuDecode={"models": ["v32"], "segments": 2})["gpuGuardedEncoder"] is False
    assert request(model="v32-mini")["gpuSegments"] == 4
    # only the models it was measured with
    for off in ({"_cpu": True}, {"parallel": True}, {"accelerate": False}, {"gpuDecode": None},
                {"gpuDecode": {"segments": 4}}, {"gpuDecode": {**cfg["gpuDecode"], "models": ["v32"]}, "model": "v32-mini"}):
        assert not {"gpuSegments", "gpuSegmentsMinGiB", "gpuGuardedEncoder"} & request(**off).keys()
    analysis = {"audioHash": "sha256:x"}
    assert (charts.chart_id(analysis, "4K", "HARD", 12, 7, cfg)
            == charts.chart_id(analysis, "4K", "HARD", 12, 7, {**cfg, "gpuDecode": {"segments": 1}}))
    assert charts.settings_tag(cfg) == charts.settings_tag({**cfg, "gpuDecode": None})


def test_boundary_notes_never_enter_a_negative_nps_bin():
    osu = "[Difficulty]\nCircleSize:4\n[HitObjects]\n" + "\n".join([
        "192,192,-110,1", "320,192,-31,1", "448,192,-300,128,0,500:0:0:0:0:",
        "64,192,120,1", "192,192,nan,1",
    ])
    notes = charts.notes_from_osu(osu, [0, 1, 2, 3])
    assert [(n["lane"], n["t"], n.get("endT")) for n in notes] == [(2, 0., None), (3, 0., 500.), (0, 120., None)]


def test_light_trim_retains_every_attack_and_hold_and_caps_removals():
    notes = [{"t": t} for t in range(9)] + [dict(t=2, type="hold", endT=7)]
    assert fit.light_trim(notes, notes[:2] + notes[3:])
    assert not fit.light_trim(notes, notes[1:])
    assert not fit.light_trim(notes, notes[:-1])
    assert not fit.light_trim(notes, notes[:2] + notes[3:-1] + [dict(t=2, type="hold", endT=6)])
    assert not fit.light_trim(notes, notes[:-2])
    assert not fit.light_trim(notes, notes)


def test_light_trim_avoids_an_entire_retry_and_keeps_the_measured_attempt(monkeypatch):
    monkeypatch.setitem(fit.DEFAULTS, "enabled", True)  # the suite's fake mapper disables fitting
    notes = [dict(t=i, lane=1) for i in range(12)]
    first = dict(timing={"tempoMap": []}, meta=dict(level=15, rating=15.1), notes=notes + [dict(t=3, lane=2)])
    trimmed = dict(meta=dict(level=14, generator=dict(thinned=dict(notes=13, removed=1))), notes=notes)
    make_chart = Mock(return_value=trimmed)
    monkeypatch.setattr(charts, "make_chart", make_chart)
    make, moves = Mock(), object()
    got, source = Mapper()._fitted(first, "osu", {"seconds": 10}, 2.75, make, {}, "4K", "HARD", 12, 7,
                           "c", {"accelerate": True}, {}, None, None, [], [], None, first_moves=moves)
    gen = got["meta"]["generator"]
    assert source == "osu"
    assert gen["fit"]["earlyTrim"] and gen["seconds"] == 10
    assert gen["fit"]["tries"] == [dict(level=15, rating=15.1, stars=2.75)]
    assert make_chart.call_args.kwargs["moves"] is moves
    make.assert_not_called()


def test_cpu_lane_fit_checks_multiplicity_and_every_hold_interval():
    notes = [{"t": 10, "lane": 1, "type": "hold", "endT": 350},
             {"t": 10, "lane": 2, "type": "tap"}, {"t": 240, "lane": 3, "type": "tap"}]
    moved = [dict(n, lane=4 - n["lane"]) for n in reversed(notes)]
    assert fit.same_events(notes, moved)
    assert not fit.same_events(notes, [*moved[:-1], dict(moved[-1], endT=345)])
    assert not fit.same_events(notes, [moved[0], moved[0], moved[2]])
    assert not fit.same_events(notes, moved[1:])
    assert not fit.same_events([], [])


def test_cpu_lane_fit_uses_same_draw_before_requesting_more_notes(monkeypatch):
    monkeypatch.setitem(fit.DEFAULTS, "enabled", True)
    first = dict(timing={"tempoMap": []}, meta=dict(level=10, rating=10.85, generator={"musicality": {"version": 2}}),
                 notes=[dict(t=123, lane=0, type="tap")])
    layout = dict(meta=dict(level=11, rating=11.27, generator={}), notes=[dict(t=123, lane=1, type="tap")])
    convert = Mock(return_value=layout)
    monkeypatch.setattr(charts, "make_chart", convert)
    make = Mock(side_effect=AssertionError("unexpected extra decode"))
    cfg = dict(runtime.mapper_config(), model="v32-mini", _cpu=True, accelerate=True)
    got, source = Mapper()._fitted(first, "draw", {"seconds": 14}, 3.29, make, {}, "8K", "HARD", 13, 7,
                                  "c", cfg, {}, None, None, [], [], None)
    assert got is layout and source == "draw" and convert.call_count == 1
    assert convert.call_args.kwargs["neutral_layout"] is True
    gen = got["meta"]["generator"]
    assert gen["seconds"] == 14 and "earlyTrim" not in gen["fit"]
    assert gen["fit"]["laneFit"] == {"level": 11, "rating": 11.27}
    assert gen["fit"]["tries"] == [{"stars": 3.29, "level": 10, "rating": 10.85}]
    assert charts.cpu_layout_fit(cfg)
    # a GPU's retries are decodes too (docs/MAPPER_GPU_SPEED.md)
    assert charts.layout_fit({**cfg, "_cpu": False})
    for overrides in (dict(accelerate=False), dict(parallel=True),
                      dict(musicality={"patternWeight": 0}), dict(musicality={"enabled": False})):
        assert not charts.layout_fit({**cfg, **overrides})


@pytest.mark.parametrize("invalid", ["hold", "range", "exception"])
def test_failed_lane_fit_preserves_original_retry_budget_and_source(monkeypatch, tmp_path, invalid):
    monkeypatch.setitem(fit.DEFAULTS, "enabled", True)
    first = dict(timing={"tempoMap": []}, meta=dict(level=10, rating=10.8, generator={"musicality": {"version": 2}}),
                 notes=[dict(t=50, lane=0, type="hold", endT=570)])
    candidate = dict(meta=dict(level=11, rating=11.1, generator={}),
                     notes=[dict(t=50, lane=2, type="hold", endT=500)])
    if invalid == "range":
        candidate = first
    elif invalid == "exception":
        candidate = ValueError("invalid structure")
    good = dict(meta=dict(level=13, rating=13., generator={}), notes=first["notes"])
    convert = Mock(side_effect=[candidate, good])
    monkeypatch.setattr(charts, "make_chart", convert)
    retry = tmp_path / "retry.osu"
    retry.write_text("retry", encoding="utf8")
    make = Mock(return_value={"osu": str(retry), "seconds": 12})
    cfg = dict(runtime.mapper_config(), _cpu=True, accelerate=True)
    got, source = Mapper()._fitted(first, "first", {"seconds": 10}, 3.2, make, {}, "8K", "HARD", 13, 7,
                                  "c", cfg, {}, None, None, [], [], None)
    assert got is good and source == "retry" and make.call_count == 1
    assert [c.kwargs["neutral_layout"] for c in convert.call_args_list] == [True, False]
    gen = got["meta"]["generator"]
    assert gen["seconds"] == 22 and "laneFit" not in gen["fit"]


def test_invalid_early_trim_continues_with_normal_retry(monkeypatch, tmp_path):
    monkeypatch.setitem(fit.DEFAULTS, "enabled", True)
    first = dict(timing={"tempoMap": []}, meta=dict(level=15, rating=15.2), notes=[])
    valid = dict(meta=dict(level=12, rating=12.6, generator={}), notes=[])
    make_chart = Mock(side_effect=[ValueError("overlap"), valid])
    monkeypatch.setattr(charts, "make_chart", make_chart)
    path = tmp_path / "retry.osu"
    path.write_text("second", encoding="utf-8")
    make = Mock(return_value={"osu": str(path), "seconds": 12})
    got, source = Mapper()._fitted(first, "first", {"seconds": 10}, 2.75, make, {}, "4K", "HARD", 12, 7,
                           "c", dict(runtime.mapper_config(), accelerate=True), {}, None, None, [], [], None)
    assert source == "second"
    assert got is valid and make.call_count == 1
    gen = got["meta"]["generator"]
    assert gen["seconds"] == 22 and "earlyTrim" not in gen["fit"]
    assert [r["level"] for r in gen["fit"]["tries"]] == [15, 12]


@pytest.mark.parametrize("extra_loss", ["none", "notes", "instant", "release"])
def test_preference_only_compares_already_fitted_trims_within_loss_budget(tmp_path, monkeypatch, extra_loss):
    # Two big trims are ineligible for the early exit. No normal draw fits.
    # Compare these only after the final retry, without another chart conversion.
    def chart(level, rating, notes):
        return dict(timing={"tempoMap": []}, meta=dict(level=level, rating=rating, generator={}), notes=notes)

    hits = [dict(t=i * 100, lane=i % 4, type="tap") for i in range(24)]
    extras = [dict(t=i * 100, lane=(i + 1) % 4, type="tap") for i in range(6)]
    first = chart(16, 16.1, hits + extras)
    second = chart(16, 16.4, hits + extras)
    heavy = chart(14, 14.1, hits)
    alternate = chart(14, 14.2, list(hits))
    if extra_loss == "notes":
        alternate["notes"].pop()
    elif extra_loss == "instant":
        alternate["notes"][-1] = extras[0]
    elif extra_loss == "release":
        second["notes"][0] = dict(hits[0], type="hold", endT=88)
        alternate["notes"][0] = dict(hits[0], type="hold", endT=76)
    low = chart(9, 9.1, hits)
    convert = Mock(side_effect=[heavy, second, alternate, low])
    monkeypatch.setattr(charts, "make_chart", convert)
    monkeypatch.setattr(fit, "retry_stars", Mock(side_effect=[3.0, 2.5]))
    trials = []
    for text in ("second", "last"):
        path = tmp_path / (text + ".osu")
        path.write_text(text, encoding="utf-8")
        trials.append({"osu": str(path), "seconds": 1})
    make = Mock(side_effect=trials)
    choose = Mock(side_effect=lambda candidates, *args: len(candidates) - 1)
    monkeypatch.setattr("rhythm_server.mapper.prefer_candidate", choose)
    cfg = dict(runtime.mapper_config(), _cpu=True, accelerate=True, levelFit=dict(enabled=True, attempts=3))
    got, source = Mapper()._fitted(first, "first", {"seconds": 10}, 3.5, make, {}, "4K", "HARD", 13, 7,
                                  "c", cfg, {}, None, None, [], [], None)
    other = extra_loss == "none"
    assert got is (alternate if other else heavy)
    assert source == ("second" if other else "first")
    assert choose.call_args.args[0] == ([heavy, alternate] if other else [heavy])
    assert convert.call_count == 4 and make.call_count == 2
    gen = got["meta"]["generator"]
    assert gen["seconds"] == 12 and len(gen["fit"]["tries"]) == 3
    assert gen["fit"]["reusedTrim"] == {"eligible": 2 if other else 1, "attempt": 2 if other else 1}


def test_camera_accents_follow_the_selected_source_when_stars_repeat(tmp_path, monkeypatch):
    first = _sparse(17)
    second = _sparse(18)
    trimmed = _sparse(14)
    path = tmp_path / "retry.osu"
    path.write_text("second accents", encoding="utf-8")
    make = Mock(return_value={"osu": str(path), "seconds": 1})
    convert = Mock(side_effect=[second, trimmed])
    monkeypatch.setattr(charts, "make_chart", convert)
    monkeypatch.setattr(fit, "retry_stars", lambda *args, **kwargs: 2.75)
    cfg = dict(runtime.mapper_config(), accelerate=True, levelFit=dict(enabled=True, attempts=2))
    answer = {"seconds": 1, "acceleration": {"difficultyStep": .5}}
    got, source = Mapper()._fitted(first, "first accents", answer, 2.75, make, {}, "4K", "HARD",
                                   13, 7, "c", cfg, {}, None, None, [], [], None)
    assert got is trimmed and source == "first accents"
    make.assert_called_once_with(first["timing"], "try1", 2.75)
    assert [c.args[8] for c in convert.call_args_list] == ["second accents", "first accents"]


def test_preview_is_local_only_and_allows_explicit_rollback(tmp_path, monkeypatch):
    monkeypatch.delenv("GRG_MAPPER_SOURCE", raising=False)
    monkeypatch.setattr(runtime, "REPO_ROOT", tmp_path)
    monkeypatch.setattr(runtime.sys, "_MEIPASS", str(tmp_path), raising=False)
    cfg = copy.deepcopy(runtime.mapper_config())
    rt = cfg["runtime"]
    preview = rt["localSourceCommit"] = "c" * 40
    folder = tmp_path / "vendor" / "mapperatorinator"
    folder.mkdir(parents=True)
    assert runtime.source_spec(cfg) == rt["source"]
    marker = folder / ".grg-commit"
    marker.write_text("d" * 40)
    assert runtime.source_spec(cfg) == rt["source"]
    marker.write_text(preview)
    local = runtime.source_spec(cfg)
    assert local == {"repo": rt["source"]["repo"], "commit": preview}
    (folder / "config.py").write_text("ready = True")
    rt_home = tmp_path / "home"
    rt_home.mkdir()
    monkeypatch.setenv("GRG_MAPPER_HOME", str(rt_home))
    instance = runtime.Runtime()
    monkeypatch.setattr(runtime, "_download", Mock(side_effect=AssertionError("network")))
    instance._source(local)
    assert (instance.src / "config.py").read_text() == "ready = True"
    monkeypatch.setenv("GRG_MAPPER_SOURCE", "upstream")
    assert runtime.source_spec(cfg) == rt["upstreamSource"]
