"""Music-aware lane placement, repeat melody memory, and key-mode ergonomics (mapper/musicality.py).

Covers Phases A, B, and C:
- Phase A: pitch-contour alignment, soundGroup motif cohesion, low-confidence preservation.
- Phase B: verified repeat section memory (group + audio similarity), false-group rejection,
  melody-lane retention across chord-size changes, final-chorus embellishment, density-drift report.
- Phase C: 4K/4K+FX/5K/6K/6K+FX/8K ergonomics, 8K/6K lane-collapse repair, FX hold preservation,
  pre/post-FX and thinned structural validity, exact timing/hold preservation, legacy chart-ID separation.
"""

from __future__ import annotations

import random
from collections import Counter, defaultdict
from functools import lru_cache
from pathlib import Path
from typing import Any

import pytest

from rhythm_server.analysis.analyzer import analyze
from rhythm_server.chart.lanes import lane_infos
from rhythm_server.chart.tempo import TempoMap
from rhythm_server.difficulty.consistency import chart_consistency
from rhythm_server.difficulty.patterns import pattern_profile
from rhythm_server.formats.common import normalize_notes, structural_problems
from rhythm_server.formats.osu import OSU_WIDTH
from rhythm_server.mapper import Mapper, charts
from rhythm_server.mapper.ln_optimizer import optimize_long_notes
from rhythm_server.mapper.musicality import detect_style_profile, optimize_musicality
from rhythm_server.mapper.pattern_model import ln_priors, prior_for
from rhythm_server.mapper.quality_model import find_weak_spans, prefer_candidate, score_notes
from rhythm_server.mapper.runtime import mapper_config
from rhythm_server.synth import make_structured_song

TIMING_120 = {
    "offsetMs": 0.0,
    "tempoMap": [{"beat": 0.0, "bpm": 120.0}],
    "meter": [{"measure": 0, "beatsPerMeasure": 4}],
}


def _x(col: int, keys: int) -> int:
    return int((col + 0.5) * OSU_WIDTH / keys)


def _osu(keys: int, objs: list[str], bpm: float = 120.0, offset: float = 0.0) -> str:
    beat_len = 60000.0 / bpm
    return "\n".join(
        [
            "osu file format v14",
            "",
            "[General]",
            "AudioFilename: song.wav",
            "Mode: 3",
            "",
            "[Difficulty]",
            f"CircleSize:{keys}",
            "",
            "[TimingPoints]",
            f"{offset:.3f},{beat_len:.9f},4,1,0,60,1,0",
            "",
            "[HitObjects]",
            *objs,
            "",
        ]
    )


def _base_analysis(onsets: list[dict[str, Any]], sections: list[dict[str, Any]], duration_ms: float) -> dict[str, Any]:
    return {
        "audioHash": "sha256:musicality-test",
        "analyzer": {"name": "core", "version": "1.16.0"},
        "durationMs": duration_ms,
        "timing": TIMING_120,
        "onsets": onsets,
        "sections": sections,
        "overrides": {},
    }


def _melody_onset(t: float, pitch: float, sg: int, melody: float = 0.85, harmonic: float = 0.9, source: str = "vocals") -> dict[str, Any]:
    return {
        "t": t,
        "strength": 0.75,
        "band": "mid",
        "bands": [0.1, 0.7, 0.2],
        "pitch": pitch,
        "harmonic": harmonic,
        "melody": melody,
        "attack": 0.9,
        "source": source,
        "soundGroup": sg,
    }


def _drum_onset(t: float, band: str = "low", sg: int = 99) -> dict[str, Any]:
    bands = [0.8, 0.15, 0.05] if band == "low" else ([0.1, 0.75, 0.15] if band == "mid" else [0.05, 0.15, 0.8])
    return {
        "t": t,
        "strength": 0.8,
        "band": band,
        "bands": bands,
        "pitch": 62.0,  # spurious drum pitch with low melody & harmonic confidence
        "harmonic": 0.12,
        "melody": 0.05,
        "attack": 0.95,
        "source": "drums",
        "soundGroup": sg,
    }


def test_phase_a_melody_contour_follows_ascending_and_descending_phrases() -> None:
    tempo = TempoMap(TIMING_120)
    # Two clear melodic arches (ascending then descending) across 32 eighth notes
    motif = [60, 62, 64, 67, 69, 67, 64, 62] * 4
    onsets = [_melody_onset(1000.0 + i * 250.0, float(p), sg=p) for i, p in enumerate(motif)]
    # Deliberately inverted/scrambled raw lanes (moving opposite to pitch)
    raw_cols = [5, 2, 4, 1, 3, 5, 2, 4] * 4
    notes = normalize_notes(
        [{"t": 1000.0 + i * 250.0, "lane": raw_cols[i], "type": "tap"} for i in range(len(motif))],
        tempo,
    )
    analysis = _base_analysis(onsets, [], 12_000.0)
    opt, report = optimize_musicality(notes, analysis, [], "6K", "HARD", tempo, {})
    assert report is not None and report["melodyInstants"] == len(motif)
    assert structural_problems(opt, 6) == []
    # Exact timings preserved
    assert [n["t"] for n in opt] == [n["t"] for n in notes]

    def dir_rate(ns: list[dict[str, Any]]) -> float:
        ok = tot = 0
        for (p0, n0), (p1, n1) in zip(zip(motif, ns), zip(motif[1:], ns[1:])):
            if p0 != p1:
                tot += 1
                if (p1 - p0) * (n1["lane"] - n0["lane"]) > 0:
                    ok += 1
        return ok / tot

    assert dir_rate(notes) < 0.55
    assert dir_rate(opt) >= 0.85


def test_phase_a_low_pitch_confidence_passages_respect_original_lanes() -> None:
    tempo = TempoMap(TIMING_120)
    # Balanced 4K percussive groove with low melody/harmonic confidence and no lane collapse
    pattern = [0, 3, 1, 2, 0, 2, 1, 3] * 4
    onsets = [_drum_onset(1000.0 + i * 250.0, band=("low" if i % 2 == 0 else "high"), sg=10 + (i % 4)) for i in range(len(pattern))]
    notes = normalize_notes(
        [{"t": 1000.0 + i * 250.0, "lane": pattern[i], "type": "tap"} for i in range(len(pattern))],
        tempo,
    )
    analysis = _base_analysis(onsets, [], 12_000.0)
    opt, report = optimize_musicality(notes, analysis, [], "4K", "HARD", tempo, {})
    assert report is not None and report["melodyInstants"] == 0 and not report["collapseRepaired"]
    preserved = sum(a["lane"] == b["lane"] for a, b in zip(notes, opt))
    assert preserved / len(notes) >= 0.80


def test_phase_b_repeat_memory_preserves_melody_lane_across_chord_sizes_and_final_chorus() -> None:
    tempo = TempoMap(TIMING_120)
    # 3 choruses of 4 bars (16 beats = 8000ms each) with identical 16-note melody:
    # C1 (beats 0..16): 2-note chords on downbeats/even beats
    # C2 (beats 16..32): single notes only (simulating chord thinning!) + hold style drift
    # C3 (beats 32..48): higher energy final chorus with 3-note embellished chords on beats
    phrase = [60, 62, 64, 67, 69, 67, 64, 62, 60, 64, 67, 71, 72, 71, 67, 64]
    sections = [
        {"t": 0.0, "endT": 8000.0, "startBeat": 0.0, "endBeat": 16.0, "label": "chorus", "group": "C", "energy": 0.85},
        {"t": 8000.0, "endT": 16000.0, "startBeat": 16.0, "endBeat": 32.0, "label": "chorus", "group": "C", "energy": 0.85},
        {"t": 16000.0, "endT": 24000.0, "startBeat": 32.0, "endBeat": 48.0, "label": "chorus", "group": "C", "energy": 1.0},
    ]
    onsets: list[dict[str, Any]] = []
    raw: list[dict[str, Any]] = []
    rng = random.Random(11)
    for sec_i, base_t in enumerate((0.0, 8000.0, 16000.0)):
        for j, p in enumerate(phrase):
            t = base_t + j * 500.0
            onsets.append(_melody_onset(t, float(p), sg=p))
            if sec_i == 0:
                k = 2 if j % 2 == 0 else 1
            elif sec_i == 1:
                k = 1
            else:
                k = 3 if j % 4 == 0 else (2 if j % 2 == 0 else 1)
            cols = rng.sample(range(6), k)
            for ci, c in enumerate(cols):
                if sec_i == 1 and j % 3 == 0 and ci == 0:
                    raw.append({"t": t, "lane": c, "type": "hold", "endT": t + 350.0})
                else:
                    raw.append({"t": t, "lane": c, "type": "tap"})

    notes = normalize_notes(raw, tempo)
    analysis = _base_analysis(onsets, sections, 25_000.0)
    chart_secs = charts.chart_sections(analysis, tempo)
    opt, report = optimize_musicality(notes, analysis, chart_secs, "6K", "HARD", tempo, {})
    assert report is not None and report["repeatLinks"] == 2
    assert structural_problems(opt, 6) == []

    by_sec: list[dict[int, set[int]]] = [defaultdict(set), defaultdict(set), defaultdict(set)]
    for n in opt:
        sec_i = int(n["t"] // 8000.0)
        slot = int(round((n["t"] - sec_i * 8000.0) / 500.0))
        by_sec[sec_i][slot].add(n["lane"])

    # C2 (single notes) overlaps C1's melody lane even where C1 had 2-note chords!
    c1_c2_overlap = sum(bool(by_sec[0][j] & by_sec[1][j]) for j in range(16))
    assert c1_c2_overlap >= 14
    # C3 (final chorus with 3-note embellishments) retains C1's lanes while preserving full 3-note chords
    c1_c3_overlap = sum(bool(by_sec[0][j] & by_sec[2][j]) for j in range(16))
    assert c1_c3_overlap >= 14
    assert all(len(by_sec[2][j]) == 3 for j in range(0, 16, 4))
    # Density drift accurately flags C2's unjustified drop (16 notes vs 24 notes at equal energy)
    drift = report.get("densityDrift", [])
    c2_drift = next(d for d in drift if d["curSection"] == 1)
    assert c2_drift["unjustifiedDrop"] is True and "hold_style_drift" in c2_drift.get("causes", [])


def test_phase_b_false_group_tag_is_rejected_when_audio_motifs_differ() -> None:
    tempo = TempoMap(TIMING_120)
    # Two sections mistakenly share group="X", but have completely disjoint rhythms, pitches, and soundGroups
    sections = [
        {"t": 0.0, "endT": 8000.0, "startBeat": 0.0, "endBeat": 16.0, "label": "verse", "group": "X", "energy": 0.6},
        {"t": 8000.0, "endT": 16000.0, "startBeat": 16.0, "endBeat": 32.0, "label": "verse", "group": "X", "energy": 0.6},
    ]
    onsets = (
        [_melody_onset(i * 500.0, 52.0 + (i % 4) * 2, sg=100 + i) for i in range(16)]
        + [_melody_onset(8000.0 + i * 500.0 + 250.0, 76.0 - (i % 4) * 2, sg=200 + i) for i in range(16)]
    )
    notes = normalize_notes(
        [{"t": o["t"], "lane": i % 4, "type": "tap"} for i, o in enumerate(onsets)],
        tempo,
    )
    analysis = _base_analysis(onsets, sections, 17_000.0)
    _, report = optimize_musicality(notes, analysis, charts.chart_sections(analysis, tempo), "4K", "NORMAL", tempo, {})
    assert report is not None and report["repeatLinks"] == 0


@lru_cache(maxsize=4)
def _structured_analysis(bpm: float, seed: int) -> dict[str, Any]:
    s = make_structured_song(bpm=bpm, seed=seed)
    return analyze(s.pcm, s.sample_rate, f"sha256:struct-{bpm}-{seed}", backends={})


def test_phase_c_8k_lane_collapse_repaired_and_5k_thumb_balanced() -> None:
    a = _structured_analysis(140.0, 5)
    tempo = TempoMap(a["timing"])
    secs = charts.chart_sections(a, tempo)
    rng = random.Random(3)

    # Collapsed 8K chart (lane 7 starved < 2%, skewed to left hand — mirroring SpecialStyle 7K+1S bias)
    raw_8k = []
    for i, o in enumerate(a["onsets"][:240]):
        c = 7 if i % 60 == 0 else rng.choice([0, 1, 2, 3, 4])
        raw_8k.append({"t": float(o["t"]), "lane": c, "type": "tap"})
    notes_8k = normalize_notes(raw_8k, tempo)
    opt_8k, rep_8k = optimize_musicality(notes_8k, a, secs, "8K", "HARD", tempo, {})
    assert rep_8k is not None and rep_8k["collapseRepaired"] is True
    assert structural_problems(opt_8k, 8) == []
    counts_8k = Counter(n["lane"] for n in opt_8k)
    assert set(counts_8k) == set(range(8)) and counts_8k[7] >= 12
    prof_8k = pattern_profile(opt_8k, "8K")
    assert prof_8k["weakTrills"] == 0 and prof_8k["sameHandLeaps"] <= 0.08

    # 5K with center thumb lane (lane 2)
    raw_5k = [{"t": float(o["t"]), "lane": i % 5, "type": "tap"} for i, o in enumerate(a["onsets"][:200])]
    notes_5k = normalize_notes(raw_5k, tempo)
    opt_5k, _ = optimize_musicality(notes_5k, a, secs, "5K", "HARD", tempo, {})
    assert structural_problems(opt_5k, 5) == []
    counts_5k = Counter(n["lane"] for n in opt_5k)
    assert set(counts_5k) == set(range(5)) and counts_5k[2] >= 20


def test_8k_continuous_balance_reaches_beyond_the_old_threshold() -> None:
    # Every column is populated. A moderate deficit must not need collapse recovery.
    rng = random.Random(428)
    times = [i * 300.0 for i in range(600)]
    raw = [{"t": t, "lane": 7 if i % 16 == 0 else rng.randrange(7), "type": "tap"} for i, t in enumerate(times)]
    onsets = [_melody_onset(t, rng.randint(60, 75), i % 5) for i, t in enumerate(times)]
    analysis = _base_analysis(onsets, [], 180000.0)
    tempo = TempoMap(analysis["timing"])
    notes = normalize_notes(raw, tempo)

    def counts(version: int) -> Counter[int]:
        cfg = {"musicality": {"version8K": version}}
        out, report = optimize_musicality(notes, analysis, [], "8K", "HARD", tempo, cfg)
        assert report and not report["collapseRepaired"]
        assert [n["t"] for n in out] == times
        assert not structural_problems(out, 8)
        return Counter(n["lane"] for n in out)

    previous, current = counts(2), counts(3)
    assert current[7] >= len(notes) * 0.10 and current[7] > previous[7]
    assert min(current[i] for i in range(8)) > min(previous[i] for i in range(8))


def test_balanced_layout_only_invalidates_8k_chart_and_fit_history(monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = mapper_config()
    legacy = {**cfg, "musicality": dict(cfg["musicality"])}
    assert legacy["musicality"].pop("version8K") == 3
    assert charts.settings_tag(cfg) != charts.settings_tag(legacy)
    mapper = Mapper()
    for mode in ("4K", "4K+FX", "5K", "6K", "6K+FX", "8K"):
        args = ({"audioHash": "test"}, mode, "HARD", 12, 77)
        changed = mode == "8K"
        assert (charts.chart_id(*args, cfg) != charts.chart_id(*args, legacy)) == changed
        monkeypatch.setattr(mapper, "config", lambda: legacy)
        previous = mapper.fit_key(mode)
        monkeypatch.setattr(mapper, "config", lambda: cfg)
        assert (mapper.fit_key(mode) != previous) == changed
    off = {**cfg, "musicality": {**cfg["musicality"], "enabled": False}}
    assert charts.musicality_payload(off, "8K") is None
    assert charts.settings_tag(off) == charts.settings_tag({**cfg, "musicality": {"enabled": False}})


@pytest.mark.parametrize("key_mode", ["4K", "4K+FX", "5K", "6K", "6K+FX", "8K"])
def test_phase_c_make_chart_fx_thinning_and_legacy_version_preservation(key_mode: str) -> None:
    a = {**_structured_analysis(136.0, 9), "audioHash": f"sha256:full-{key_mode}"}
    keys = len(charts.columns(key_mode))
    objs: list[str] = []
    last_end: dict[int, float] = {}
    for i, o in enumerate(a["onsets"][:260]):
        t = int(round(float(o["t"])))
        c = i % keys
        if t <= last_end.get(c, -1e9) + 30:
            continue
        if i % 10 == 0:
            end = t + 500
            objs.append(f"{_x(c, keys)},192,{t},128,0,{end}:0:0:0:0:")
            last_end[c] = end
        else:
            objs.append(f"{_x(c, keys)},192,{t},1,{8 if i % 4 == 0 else 0},0:0:0:0:")
            last_end[c] = t
    osu_text = _osu(keys, objs, bpm=136.0, offset=float(a["timing"]["offsetMs"]))

    cfg_on = dict(mapper_config())
    cfg_off = {**cfg_on, "musicality": {"enabled": False}}
    cid_on = charts.chart_id(a, key_mode, "HARD", 12, 77, cfg_on)
    cid_off = charts.chart_id(a, key_mode, "HARD", 12, 77, cfg_off)
    assert cid_on != cid_off
    assert charts.settings_tag(cfg_on) != charts.settings_tag(cfg_off)

    raw_chart = charts.make_chart(a, key_mode, "HARD", 12, 77, cid_off, cfg_off, {"songId": None, "title": "S"}, osu_text, {"seconds": 1.0})
    mus_chart = charts.make_chart(a, key_mode, "HARD", 12, 77, cid_on, cfg_on, {"songId": None, "title": "S"}, osu_text, {"seconds": 1.0})
    cfg_noln = {**cfg_on, "musicality": {**cfg_on["musicality"], "lnOptimize": False}}
    noln_chart = charts.make_chart(a, key_mode, "HARD", 12, 77, cid_on + "n", cfg_noln, {"songId": None, "title": "S"}, osu_text, {"seconds": 1.0})

    version = 3 if key_mode == "8K" else 2
    assert f"+m{version}" in mus_chart["meta"]["generator"]["version"]
    assert mus_chart["meta"]["generator"]["musicality"]["version"] == version
    assert "+m" not in raw_chart["meta"]["generator"]["version"]
    assert "musicality" in mus_chart["meta"]["generator"] and "musicality" not in raw_chart["meta"]["generator"]
    assert "qualityModel" in mus_chart["meta"]["generator"] and "qualityModel" not in raw_chart["meta"]["generator"]
    assert structural_problems(mus_chart["notes"], len(lane_infos(key_mode))) == []
    # Exact attack timings & total note count preserved with lnOptimize=True
    attacks = lambda ns: sorted(round(n["t"], 2) for n in ns)
    assert attacks(raw_chart["notes"]) == attacks(mus_chart["notes"])
    # Exact hold durations preserved when lnOptimize=False
    sig = lambda ns: sorted((round(n["t"], 2), n["type"], round(n.get("endT", 0.0), 2)) for n in ns)
    assert sig(raw_chart["notes"]) == sig(noln_chart["notes"])
    if "+FX" in key_mode:
        fx = mus_chart["meta"]["generator"].get("fx")
        assert fx is not None and fx["holds"] > 0 and fx["left"] > 0 and fx["right"] > 0
    # Thinning (max_level) still respects ceiling cleanly with zero structural errors
    thinned_chart = charts.make_chart(
        a, key_mode, "HARD", 12, 77, cid_on, cfg_on, {"songId": None, "title": "S"}, osu_text, {"seconds": 1.0}, max_level=8
    )
    assert thinned_chart["meta"]["level"] <= 8
    assert structural_problems(thinned_chart["notes"], len(lane_infos(key_mode))) == []


def test_cpu_pattern_model_priors_and_ln_stats() -> None:
    for k in (4, 5, 6, 8):
        p = prior_for(k)
        # Stepwise stairs beat same-lane fast jacks in commercial EZ2ON/DJMAX charts
        stair = p.single_log_odds(0, 1, 2, True)
        jack = p.single_log_odds(0, 1, 1, True)
        assert -2.5 <= stair <= 2.5 and -2.5 <= jack <= 2.5
        assert stair > jack
        # Split chord beats empty / invalid mask cleanly
        split_mask = (1 << 0) | (1 << (k - 1))
        assert -2.0 <= p.chord_log_odds(split_mask) <= 2.0
        lp = ln_priors(k)
        assert 0.02 <= lp["shareP50"] <= 0.10
        assert 70.0 <= lp["releaseGapP10Ms"] <= 140.0


def test_cpu_quality_model_ranks_clean_over_corrupted_and_prefers_candidate() -> None:
    tempo = TempoMap(TIMING_120)
    # Clean alternating staircase on 4K (64 eighth notes)
    clean_cols = [0, 2, 1, 3, 2, 0, 3, 1] * 8
    clean = normalize_notes(
        [{"t": 1000.0 + i * 160.0, "lane": clean_cols[i], "type": "tap"} for i in range(len(clean_cols))],
        tempo,
    )
    # Corrupted 1: rapid same-lane minijacks (<95ms)
    jacks = normalize_notes(
        [{"t": 1000.0 + i * 75.0, "lane": 0 if (i % 4) < 3 else 1, "type": "tap"} for i in range(64)],
        tempo,
    )
    # Corrupted 2: lane collapse (all notes packed onto lanes 0-1 in 6K)
    clean_6k = normalize_notes(
        [{"t": 1000.0 + i * 160.0, "lane": [0, 3, 1, 4, 2, 5][i % 6], "type": "tap"} for i in range(64)],
        tempo,
    )
    collapsed_6k = normalize_notes(
        [{"t": 1000.0 + i * 160.0, "lane": i % 2, "type": "tap"} for i in range(64)],
        tempo,
    )
    # Corrupted 3: LN release-tail traps + short-hold saturation
    ln_bad = normalize_notes(
        [{"t": 1000.0 + i * 180.0, "lane": i % 2, "type": "hold", "endT": 1000.0 + i * 180.0 + 340.0} for i in range(64)],
        tempo,
    )

    s_clean = score_notes(clean, "4K", "HARD")
    s_jacks = score_notes(jacks, "4K", "HARD")
    s_lnbad = score_notes(ln_bad, "4K", "HARD")
    assert s_clean["score"] > s_jacks["score"] + 10.0
    assert s_clean["score"] > s_lnbad["score"] + 10.0
    assert score_notes(clean_6k, "6K", "HARD")["score"] > score_notes(collapsed_6k, "6K", "HARD")["score"] + 10.0

    # prefer_candidate picks clean chart without extra inference
    assert prefer_candidate([{"notes": jacks}, {"notes": clean}, {"notes": ln_bad}], "4K", "HARD") == 1

    # find_weak_spans isolates the corrupted 4-bar window
    mixed = list(clean)
    # Inject rapid jacks + LN traps into beat 16..32
    for n in mixed:
        if 16.0 <= n["beat"] < 32.0:
            n["lane"] = 0
    bad_spans = find_weak_spans(mixed, "4K", "HARD")
    assert bad_spans and any(16.0 <= sp["startBeat"] < 32.0 for sp in bad_spans)


def test_ln_optimizer_trims_release_traps_and_recovers_short_sound_surge() -> None:
    tempo = TempoMap(TIMING_120)
    # 1. Same-lane release-tail trap (hold ends only 25ms before next tap on same lane)
    trap_notes = normalize_notes(
        [
            {"t": 1000.0, "lane": 0, "type": "hold", "endT": 1475.0},
            {"t": 1500.0, "lane": 0, "type": "tap"},
            {"t": 2000.0, "lane": 1, "type": "hold", "endT": 2500.0},
            {"t": 3000.0, "lane": 1, "type": "tap"},
        ],
        tempo,
    )
    opt, rep = optimize_long_notes(trap_notes, {"onsets": []}, "4K", "HARD", tempo)
    assert rep["trimmed"] >= 1
    assert len(opt) == len(trap_notes)
    assert [n["t"] for n in opt] == [n["t"] for n in trap_notes]
    # Trapped hold now leaves safe clearance >= clearanceMs; clean hold stays untouched!
    assert opt[1]["t"] - opt[0]["endT"] >= rep["clearanceMs"] - 0.5
    assert opt[2]["endT"] == pytest.approx(2500.0, abs=0.5)

    # 2. Short-sound LN surge (75% holds on staccato drum onsets + 4 genuinely sustained vocal holds)
    onsets: list[dict[str, Any]] = []
    raw_surge: list[dict[str, Any]] = []
    for i in range(40):
        t = 1000.0 + i * 250.0
        sustained = i in (4, 12, 20, 28)
        onsets.append({
            "t": t,
            "harmonic": 0.9 if sustained else 0.1,
            "source": "vocals" if sustained else "drums",
            "sustainEnd": t + 450.0 if sustained else None,
        })
        if sustained or (i % 4 != 3):  # 30/40 = 75% holds!
            raw_surge.append({"t": t, "lane": i % 4, "type": "hold", "endT": t + 350.0})
        else:
            raw_surge.append({"t": t, "lane": i % 4, "type": "tap"})
    surge_notes = normalize_notes(raw_surge, tempo)

    # Auto mode recovers surge while preserving ALL 4 sustained vocal holds
    cleaned, rep_s = optimize_long_notes(surge_notes, {"onsets": onsets}, "4K", "HARD", tempo, explicit_hold_ratio=False)
    assert rep_s["surgeConverted"] >= 10
    assert len(cleaned) == len(surge_notes)
    assert [round(n["t"], 1) for n in cleaned] == [round(n["t"], 1) for n in surge_notes]
    sustained_times = {1000.0 + idx * 250.0 for idx in (4, 12, 20, 28)}
    for n in cleaned:
        if round(n["t"], 1) in sustained_times:
            assert n["type"] == "hold"

    # Explicit user holdNoteRatio skips Pass 2 surge conversion
    kept, rep_exp = optimize_long_notes(surge_notes, {"onsets": onsets}, "4K", "HARD", tempo, explicit_hold_ratio=True)
    assert rep_exp["surgeConverted"] == 0
    assert sum(1 for n in kept if n["type"] == "hold") > sum(1 for n in cleaned if n["type"] == "hold")


def test_detect_style_profile_distinguishes_genres() -> None:
    tempo_slow = TempoMap({"offsetMs": 0.0, "tempoMap": [{"beat": 0.0, "bpm": 92.0}], "meter": [{"measure": 0, "beatsPerMeasure": 4}]})
    tempo_fast = TempoMap({"offsetMs": 0.0, "tempoMap": [{"beat": 0.0, "bpm": 172.0}], "meter": [{"measure": 0, "beatsPerMeasure": 4}]})
    tempo_mid = TempoMap({"offsetMs": 0.0, "tempoMap": [{"beat": 0.0, "bpm": 135.0}], "meter": [{"measure": 0, "beatsPerMeasure": 4}]})

    ballad = detect_style_profile(
        {"stems": {"names": ["drums", "bass", "other", "vocals"], "energyShare": [0.15, 0.15, 0.30, 0.40]}, "onsets": [{"t": 0.0, "harmonic": 0.8}]},
        tempo_slow,
    )
    piano = detect_style_profile(
        {"stems": {"names": ["drums", "bass", "other", "vocals"], "energyShare": [0.05, 0.10, 0.80, 0.05]}, "onsets": [{"t": 0.0, "harmonic": 0.88}]},
        tempo_mid,
    )
    rock = detect_style_profile(
        {"stems": {"names": ["drums", "bass", "other", "vocals"], "energyShare": [0.36, 0.24, 0.25, 0.15]}, "onsets": [{"t": 0.0, "harmonic": 0.4}]},
        tempo_mid,
    )
    elec = detect_style_profile(
        {"stems": {"names": ["drums", "bass", "other", "vocals"], "energyShare": [0.42, 0.10, 0.40, 0.08]}, "onsets": [{"t": 0.0, "harmonic": 0.5}]},
        tempo_fast,
    )
    assert ballad["name"] == "vocal_ballad" and ballad["lnScale"] > 1.2
    assert piano["name"] == "melodic_piano" and piano["melScale"] > 1.1
    assert rock["name"] == "rock_band" and rock["lnScale"] < 0.95
    assert elec["name"] == "electronic_arcade" and elec["patScale"] > 1.05


def test_repeat_fixture_benchmark_improves_contour_repeats_and_6k_balance() -> None:
    """When Codex's local C:\\grg-ml\\repeat fixture is present, verify end-to-end gains without using truth.json."""
    root = Path(r"C:\grg-ml\repeat")
    if not (root / "analysis.json").exists() or not (root / "4K.osu").exists() or not (root / "6K.osu").exists():
        pytest.skip("local repeat fixture not present")
    import json

    a = json.loads((root / "analysis.json").read_text(encoding="utf-8"))
    timing = {"offsetMs": 600.0, "tempoMap": [{"beat": 0.0, "bpm": 150.0}], "meter": [{"measure": 0, "beatsPerMeasure": 4}]}
    cfg_on = dict(mapper_config())
    cfg_off = {**cfg_on, "musicality": {"enabled": False}}

    for mode in ("4K", "6K"):
        osu_text = (root / f"{mode}.osu").read_text(encoding="utf-8")
        c_off = charts.make_chart(a, mode, "HARD", 12, 103, f"off{mode}", cfg_off, {"songId": None, "title": "repeat"}, osu_text, {}, song_timing=timing)
        c_on = charts.make_chart(a, mode, "HARD", 12, 103, f"on{mode}", cfg_on, {"songId": None, "title": "repeat"}, osu_text, {}, song_timing=timing)
        assert structural_problems(c_on["notes"], len(lane_infos(mode))) == []
        assert len(c_on["notes"]) == len(c_off["notes"])
        assert c_on["meta"]["consistency"]["repeatLane"] > c_off["meta"]["consistency"]["repeatLane"] + 0.30
        assert 0.44 <= c_on["meta"]["handLoad"]["L"] <= 0.56
        if mode == "6K":
            assert set(n["lane"] for n in c_on["notes"]) == set(range(6))
            assert c_on["meta"]["generator"]["musicality"]["collapseRepaired"] is True
