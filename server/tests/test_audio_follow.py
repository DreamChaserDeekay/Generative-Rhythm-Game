"""CPU-only regressions for the optional audio pass and the isolated decoder seed."""
from __future__ import annotations

import copy
import json
import random
import runpy
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np
import pytest
import soundfile as sf

from fakes import osu, x_of
from rhythm_server.chart.tempo import TempoMap
from rhythm_server.mapper import Mapper, audio_follow as follow, charts, runtime, worker
from rhythm_server.mapper.audio_evidence import Evidence, listen

SR = 44100
TIMING = {"offsetMs": 0, "tempoMap": [{"beat": 0, "bpm": 120}]}


def tap(t, lane):
    return dict(t=t, lane=lane, type="tap", beat=t/500)


def test_waveform_recognizes_a_new_lead_and_not_its_steady_tail():
    x = np.zeros(SR, dtype=np.float32)
    t = np.arange(SR // 5) / SR
    x[SR//2:SR//2 + len(t)] = sum(
        (.22/k) * np.sin(2*np.pi*523.25*k*t) * np.clip(t*200, 0, 1) for k in range(1, 6)
    )
    readings = listen(x, SR, [0., 250., 500., 590., 990.])
    assert readings[500].midi == pytest.approx(72, abs=.25)
    assert readings[500].lead > .8 and readings[500].attack > .8
    assert readings[590].attack < .2 and readings[590].lead < .2
    assert readings[250].midi is None and readings[250].attack == 0
    stereo = np.column_stack([x, -x])
    assert listen(stereo, SR, [500.])[500] == readings[500]
    assert listen(stereo, SR, [*np.arange(110), 500.])[500] == readings[500]
    assert listen(x, 8000, [500.]) == {}


def test_hat_over_a_held_note_survives_the_pre_pitch_decimation():
    rng = np.random.default_rng(17)
    x = .2 * np.sin(2*np.pi*330*np.arange(SR) / SR)
    start = SR // 2
    x[start:start+450] += .025 * np.diff(rng.normal(size=452), n=2)
    heard = listen(x, SR, [500., 650.])
    assert heard[500.].percussion and not heard[650.].percussion


def _heard(times):
    return {t: Evidence(.98, None, 0.) for t in times}


def _taps(*, extra=(), veto=False, target=True, quiet=(), protected=(), sample=_heard):
    notes = [tap(0, 0), tap(0, 3), tap(500, 0), tap(625, 2), tap(1000, 1)]
    board = follow._Board(sorted([*notes, *extra], key=lambda n: n["t"]), "4K", 95)
    evidence = {t: Evidence(float(t != 625), None, 0., veto) for t in board.rows()}
    times = [0, 500, 750, 1000] if target else [0, 500, 1000]
    marks = [dict(t=t, strength=1., attack=1.) for t in times]
    follow._move_taps(board, TempoMap(TIMING), evidence, marks, times, set(protected), list(quiet), 1600, sample)
    return board


def test_prefer_free_beat_join_only_opposite_hand_and_veto_uncertain_moves():
    assert _taps().notes[3]["t"] == 750
    assert _taps(target=False).notes[3]["t"] == 500
    assert _taps(veto=True).notes[3]["t"] == 625
    # A detected onset in a silent part of the raw file must not win.
    def silent(times):
        return listen(np.zeros(SR * 2, dtype=np.float32), SR, times)
    assert _taps(quiet=[(450, 550)], sample=silent).notes[3]["t"] == 625
    assert _taps(protected=[625]).notes[3]["t"] == 625
    assert _taps(quiet=[(450, 800)]).notes[3]["t"] == 625
    # The proposed key is still recovering from a previous hold.
    hold = dict(tap(250, 2), type="hold", endT=440., endBeat=.88)
    assert not _taps(extra=[hold], target=False).edits


def test_a_silent_32nd_can_rejoin_a_strong_chord_but_not_a_quiet_attack_or_a_roll():
    def resolve(t=562.5, source=.01, target=.99, extra=True):
        ns = [tap(0, lane) for lane in (0, 1, 2)] + [tap(500, 0)]
        if extra:
            ns.append(tap(500, 2))
        board = follow._Board([*ns, tap(t, 3), tap(1000, 1)], "4K", 95)
        heard = _heard(board.rows())
        heard[t] = Evidence(source, None, 0.)
        heard[500] = Evidence(target, None, 0.)
        times = [0., 500., 1000.]
        marks = [dict(t=x, strength=1., attack=1.) for x in times]
        follow._move_taps(board, TempoMap(TIMING), heard, marks, times, set(), [], 1500., _heard)
        return board.notes[-2]["t"]

    assert resolve() == 500
    assert resolve(source=.30) == 562.5
    assert resolve(target=.66) == 562.5
    assert resolve(extra=False) == 562.5
    assert resolve(t=583.33) == 583.33  # sextuplet


def test_swing_requires_other_beats_of_the_same_phase():
    ticks = [i*125 for i in range(32)]
    board = follow._Board([tap(t, j % 4) for j, t in enumerate(ticks)], "4K", 90)
    marks = [t + (21 if j % 4 == 1 else 0) for j, t in enumerate(ticks)]
    marks[10] += 20  # a single late attack on a different subdivision
    shifts = follow._offsets(board, TempoMap(TIMING), ticks, board.rows(), marks)
    assert shifts == {t: t+18 for t in ticks[1::4]}
    assert not follow._offsets(board, TempoMap(TIMING), ticks, board.rows(), ticks)
    # Real cymbal strokes can coincide with a delayed bass line. Don't
    # displace them even when several consecutive bass hits are late.
    exact = {t: Evidence(.2, None, .1, True) for t in ticks}
    follow._move_taps(board, TempoMap(TIMING), exact, [{"t": t} for t in marks], marks, set(), [], 4200, _heard)
    assert not board.edits


def test_empty_grid_slot_keeps_clear_of_an_already_delayed_neighbor(monkeypatch):
    tempo = TempoMap({"offsetMs": 0, "tempoMap": [{"beat": 0, "bpm": 60000/280}]})
    notes = [dict(tap(t, i), beat=t/280) for i, t in enumerate([0, 350, 490, 840])]
    board = follow._Board(notes, "4K", 85)
    audio = {n["t"]: Evidence(0., None, 0.) for n in notes}
    times = [0, 371, 420, 840]
    marks = [dict(t=t, strength=1., attack=1.) for t in times]
    monkeypatch.setattr(follow, "_offsets", lambda *_: {350: 361})
    follow._move_taps(board, tempo, audio, marks, times, set(), [], 1000, _heard)
    # 420 was free on the original grid but would be 59 ms after 361.
    assert [n["t"] for n in board.notes] == [0, 361, 490, 840]


def test_steer_swaps_an_inverted_line_but_keeps_fx_holds_and_hand_clearance():
    a = follow._Board([tap(200, 3), tap(500, 2)], "4K+FX", 110)
    evidence = {200: Evidence(.99, 60, .8), 500: Evidence(.99, 65, .9)}
    marks = [{"t": t} for t in evidence]
    follow._steer(a, evidence, marks, list(evidence), set())
    assert [n["lane"] for n in a.notes] == [2, 3]
    b = follow._Board([dict(tap(100, 0), type="hold", endT=600), tap(200, 3), tap(500, 4)], "4K+FX", 110)
    assert not b.free(2, 450, (1,))
    assert not b.free(2, 700, (1,))
    assert b.free(2, 711, (1,))
    assert not b.free(4, 415, (1,))
    assert b.free(4, 375, (1,))
    follow._steer(b, evidence, marks, list(evidence), {200, 500})
    assert not b.edits


def test_side_sample_does_not_end_a_melody_and_a_locked_repeat_is_untouched():
    notes = [tap(200, 3), tap(400, 0), tap(600, 2)]
    evidence = {200: Evidence(.94, 71, .71), 600: Evidence(.9, 75, .92)}
    marks = [{"t": t} for t in evidence]
    for locked in [True, False]:
        board = follow._Board(notes, "4K+FX", 98)
        follow._steer(board, evidence, marks, list(evidence), {200, 600} if locked else set())
        assert [n["lane"] for n in board.notes] == ([3, 0, 2] if locked else [2, 0, 3])
        assert notes[1] == tap(400, 0)


def test_octave_conflict_does_not_reverse_a_correct_step():
    notes = [tap(100, 1), tap(200, 2)]
    marks = [{"t": 100}, {"t": 200, "pitch": 62, "melody": .75, "harmonic": .9}]
    evidence = {100: Evidence(.94, 72, .71), 200: Evidence(.9, 74, .4)}
    board = follow._Board(notes, "4K", 85)
    assert follow._pitch(200, evidence, marks, [100, 200]) == (74, 62)
    follow._steer(board, evidence, marks, [100, 200], set())
    assert not board.edits


def test_protect_a_late_attack_instead_of_collapsing_two_hits_into_a_chord():
    notes = [tap(0, 0), tap(0, 3), tap(500, 0), tap(625, 2), tap(1000, 1)]
    board = follow._Board(notes, "4K", 85)
    evidence = {t: Evidence(float(t != 625), None, 0.) for t in board.rows()}
    times = [0, 500, 680, 1000]
    marks = [dict(t=t, strength=1., attack=1.) for t in times]
    follow._move_taps(board, TempoMap(TIMING), evidence, marks, times, set(), [], 1600, _heard)
    assert not board.edits


def _pulse_train():
    starts = [200 + i*500 for i in range(24)]
    x = np.zeros(SR * 13, dtype=np.float32)
    for t in starts:
        i = round(t * SR / 1000)
        x[i:i+160] = .4 * np.cos(np.arange(160) * 1.7)
    analysis = {
        "durationMs": 13000, "analyzer": {"name": "test", "version": "1"},
        "tempo": {"constant": True, "confidence": .99, "bpm": 120},
        "beats": [dict(t=t) for t in starts],
        "onsets": [dict(t=t, strength=1., attack=1., source="drums") for t in starts],
        "sections": [], "audioHash": "test-audio",
    }
    return x, starts, analysis


def test_consensus_phase_has_strict_abstention_guards():
    pcm, times, a = _pulse_train()
    chart = {"timing": {**TIMING, "offsetMs": 175}, "notes": [tap(t-25, 1) for t in times]}
    def infer(analysis=a, audio=pcm, onsets=times):
        return follow._common_delay(chart, analysis, audio, SR, onsets)

    assert infer() == 25.
    already_right = {**chart, "notes": [tap(t, 1) for t in times]}
    assert follow._common_delay(already_right, a, pcm, SR, times) == 0.
    assert infer({**a, "overrides": {"offsetMs": 50}}) == 0.
    assert infer({**a, "tempo": {"constant": False}}) == 0.
    assert infer({**a, "beats": a["beats"][:10]}) == 0.
    assert infer(onsets=[t-25 for t in times]) == 0.
    assert infer(audio=np.zeros_like(pcm)) == 0.
    chart["timing"]["offsetMs"] = 225
    assert infer() == 0.  # early notes on a late grid would move further away
    chart["notes"] = [tap(t+25, 1) for t in times]
    assert infer() == -25.
    chart["timing"]["offsetMs"] = 203
    chart["notes"] = [tap(t+3, 1) for t in times]
    assert infer() == 0.


@pytest.mark.parametrize("mode", ["4K", "4K+FX", "5K", "6K", "6K+FX", "8K"])
def test_one_decode_phase_is_local_and_holds_and_record_ids_round_trip(tmp_path, monkeypatch, mode):
    from rhythm_server.mapper.steady import STEADY_VERSION, retimed_chart

    pcm, times, a = _pulse_train()
    snapshot = copy.deepcopy(a)
    channels = np.column_stack([pcm, pcm])
    sound = tmp_path / "song.flac"
    sf.write(sound, channels, SR)
    timing = {**TIMING, "offsetMs": 175, "meter": [{"measure": 0, "beatsPerMeasure": 4}]}
    columns = len(charts.columns(mode))
    rows = []
    for i, t in enumerate(times):
        tail = f"128,8,{t + 575}:0:0:0:0:" if i == 0 else "1,0,0:0:0:0:"
        rows.append(f"{x_of(i % columns, columns)},192,{t-25},{tail}")
    text = osu(columns, rows, "175,500,4,1,0,60,1,0")
    mapper = Mapper()
    focus = dict(runtime.mapper_config(), musicality={"enabled": False}, silence=None,
                 audioFollow=True, levelFit={"enabled": False})
    monkeypatch.setattr(mapper, "config", lambda: focus)

    def make(request, timeout):
        out = Path(request["out"]) / "chart.osu"
        out.write_text(text, encoding="utf-8")
        return {"osu": str(out), "seconds": .5}

    decode = Mock(side_effect=make)
    monkeypatch.setattr(mapper.service, "generate", decode)
    before_id = mapper.plan(a, mode, "NORMAL", None, 918)[2]
    before_tag, before_key = charts.settings_tag(focus), mapper.fit_key(mode)
    enabled = mapper.generate(a, mode, "NORMAL", None, 918, {}, sound,
                              song_timing=lambda: {"steady": STEADY_VERSION, "timing": timing})
    assert decode.call_count == 1
    gen = enabled["meta"]["generator"]
    assert gen["audioFollow"]["phaseMs"] == 25.
    assert enabled["timing"]["offsetMs"] == 200
    assert charts.shared_timing(enabled) == timing and timing["offsetMs"] == 175
    newer = {**timing, "offsetMs": 193}
    assert charts.shared_timing(retimed_chart(enabled, newer)) == newer
    assert enabled["meta"]["chartId"] == before_id
    assert [n["t"] for n in enabled["notes"]] == times
    assert enabled["notes"][0]["endT"] == times[0] + 600
    assert all(n.get("src") == "drums" for n in enabled["notes"])

    focus["audioFollow"] = False
    assert before_id != mapper.plan(a, mode, "NORMAL", None, 918)[2]
    assert before_tag != charts.settings_tag(focus) and before_key != mapper.fit_key(mode)
    plain = mapper.generate(a, mode, "NORMAL", None, 918, {}, sound,
                            song_timing=lambda: {"steady": STEADY_VERSION, "timing": timing})
    assert "audioFollow" not in plain["meta"]["generator"]
    assert all(b["t"] - n["t"] == 25 and b["beat"] == n["beat"] and b["lane"] == n["lane"]
               for n, b in zip(plain["notes"], enabled["notes"], strict=True))
    assert enabled["meta"]["level"] == plain["meta"]["level"]
    del focus["audioFollow"]
    assert mapper.plan(a, mode, "NORMAL", None, 918)[2] == plain["meta"]["chartId"]
    assert snapshot == a
    mapper.close()


def test_quality_cli_compares_one_chart_and_rejects_already_corrected_input(tmp_path, monkeypatch):
    pcm, times, analysis = _pulse_train()
    cfg = runtime.mapper_config()
    mode = "4K"
    rows = [f"{x_of(i % 4, 4)},192,{t-25},1,0,0:0:0:0:" for i, t in enumerate(times)]
    chart = charts.make_chart(analysis, mode, "NORMAL", 8, 42, "demo", cfg, {},
                              osu(4, rows, "175,500,4,1,0,60,1,0"), {"seconds": .1})
    source = tmp_path / "song.flac"
    sf.write(source, pcm, SR)
    path, ap, out = (tmp_path / (key + ".json") for key in ("chart", "analysis", "output"))
    page = tmp_path / "pair.html"
    chart["meta"]["title"] = "</script><h1>track</h1>"
    ap.write_text(json.dumps(analysis), encoding="utf-8")
    path.write_text(json.dumps(chart), encoding="utf-8")
    cli = Path(__file__).resolve().parents[2] / "scripts" / "mapper_quality.py"
    monkeypatch.setattr(sys, "argv", [str(cli), "--mode", mode, "--analysis", str(ap), "--chart", str(path),
                                      "--ab", "audioFollow", "--audio", str(source), "--json", str(out),
                                      "--html", str(page)])
    main = runpy.run_path(str(cli))["main"]
    main()
    result = json.loads(out.read_text(encoding="utf-8"))
    assert result["chart:on"]["audioFollow"]["phaseMs"] == 25.
    assert result["chart:off"]["audioFollow"]["phaseMs"] == 0.
    assert result["chart:on"]["notes"] == result["chart:off"]["notes"] == len(times)
    assert result["chart:on"]["audioFollow"]["within10ms"] == len(times)
    assert result["chart:off"]["audioFollow"]["meanErrorMs"] == 25.
    assert result["chart:on"]["audioFollow"]["p95ErrorMs"] == 0.
    assert result["chart:off"]["audioFollow"]["beyond60ms"] == 0
    html = page.read_text(encoding="utf-8")
    assert chart["meta"]["title"] not in html and "@@AUDIO@@" not in html and "@@CHART@@" not in html
    data = json.loads(html.split('type="application/json">')[1].split("</script>")[0])
    assert data["tracked"] and data["phase"] == [-25., 0.] and data["title"] == chart["meta"]["title"]
    assert data["notes"][0][0][0] == 175 and data["notes"][1][0][0] == 200
    with pytest.raises(SystemExit, match="2"):
        main()  # never overwrite a previous listening page
    monkeypatch.setattr(sys, "argv", sys.argv[:-2])
    chart["meta"]["generator"]["audioFollow"] = {}
    path.write_text(json.dumps(chart), encoding="utf-8")
    with pytest.raises(SystemExit, match="2"):
        main()


def test_note_error_counts_both_keys_and_keeps_silent_cases_unknown():
    cli = Path(__file__).resolve().parents[2] / "scripts" / "mapper_quality.py"
    measure = runpy.run_path(str(cli))["note_alignment"]
    ns = [tap(0, 0), tap(340, 2), tap(340, 3), tap(999, 1)]
    assert measure(ns, {})["meanErrorMs"] is None
    stats = measure(ns, {"onsets": [{"t": 990}, {"t": 279}, {"t": 4}]})
    assert stats == dict(meanErrorMs=33.75, p95ErrorMs=61., within10ms=2, beyond60ms=2)


def test_optional_setting_is_independent_of_weight_and_speed_toggles():
    runtime.save_settings({"audioFollow": True, "accelerate": False, "patternWeights": False})
    settings = runtime.public_settings()
    assert settings["audioFollow"] and not settings["accelerate"] and not settings["patternWeights"]
    with pytest.raises(ValueError):
        runtime.check_settings({"audioFollow": "yes"})


def test_worker_seeds_after_loading_adapter_and_timing_model(monkeypatch):
    # Model construction, unlike cache lookup, can consume random numbers.
    rng = random.Random()
    monkeypatch.setitem(sys.modules, "accelerate.utils", SimpleNamespace(set_seed=rng.seed))
    monkeypatch.setitem(sys.modules, "torch", SimpleNamespace(cuda=SimpleNamespace(is_available=lambda: False)))
    decoded = []
    models = {}

    def model(args, auto_select, lora=True):
        if lora not in models:
            models[lora] = rng.random(), None
        return models[lora]

    def generate(*args, **kwargs):
        decoded.append(rng.random())
        return None, "chart.osu"

    service = worker.Generator.__new__(worker.Generator)
    service.inference = SimpleNamespace(setup_inference_environment=rng.seed, generate=generate,
                                        get_config=lambda _: (None, None), should_load_separate_timing_model=lambda _: True)
    service._model = model
    service.args_for = lambda req: SimpleNamespace(device="cuda", seed=req["seed"], precision="fp32",
                                                  lora_path="local", auto_select_gamemode_model=True)
    for seed in (19, 19, 29):
        service.generate({"seed": seed})
    assert decoded[0] == decoded[1] != decoded[2]
