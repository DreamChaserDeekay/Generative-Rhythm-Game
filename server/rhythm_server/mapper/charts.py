"""Charts by Mapperatorinator: the request a chart makes (columns, star rating, the song's timing as
an .osu file), and the .osu it gives back as one of our charts (docs/MAPPERATORINATOR.md).

Key modes: Mapperatorinator makes osu!mania charts of 1 to 18 columns. Every lane but the FX ones
is a column, in our lane order: 4K, 5K, 6K, 8K as they are, 4K+FX and 6K+FX as 4K and 6K, some
of whose notes are then moved to the FX lanes (fx.py).

Timing: the model's own, made one tempo where the song is steady (steady.py). A song's first chart finds it (Mapperatorinator's timing pass); the
song keeps it (`song_timing`) and its other charts are given it as timing context, so every tier
of a song has the same beats and bar lines and skips the timing pass. The timing pass can lose the
beat late in a song (a tempo of 2.9 BPM from 160 s on), so a tempo the song's onsets do not follow
is taken out first (checked_timing), and a first chart made on such a beat is made again.

Difficulty: a tier aims at the middle of its level range (or the level asked for), turned into an
osu! star rating by mapper.json starsForLevel (by key count: starsForLevelByMode); the chart's level
is then our own estimate of the notes it got, as for every chart, and it must be in the tier's
range: a chart outside it is made again at other stars, or thinned (fit.py).
"""

from __future__ import annotations

import bisect
import hashlib
import json
import math
from pathlib import Path
from typing import Any

import numpy as np

from ..analysis.stems import STEM_NAMES
from ..config import TIERS_SYSTEM, key_modes
from ..difficulty.consistency import chart_consistency
from ..difficulty.estimator import effective_nps, estimate, lane_hands, level_for
from ..difficulty.patterns import pattern_summary
from ..formats.common import drop_conflicts, measures, normalize_notes, structural_problems
from ..formats.osu import OSU_WIDTH, _pairs, _sections, parse_osu, timing_from_reds
from ..chart.camera_notes import camera_from_notes
from ..chart.effects import camera_effects
from ..chart.keysounds import keysound_meta, mark_sound_ends
from ..chart.lanes import lane_infos
from ..chart.tempo import TempoMap
from ..difficulty.tiers import resolve_tier
from .audio_follow import VERSION as AUDIO_FOLLOW_VERSION
from .fit import thinned
from .fx import fx_notes
from .ln_optimizer import optimize_long_notes
from .musicality import (
    detect_style_profile,
    optimize_musicality,
    settings as musicality_settings,
    settings_payload as musicality_payload,
)
from .quality_model import score_notes as score_chart_quality
from .density_prior import DENSITY, TEMPO_EXPONENT

# the request and conversion's form; part of every chart id. A tier keeps the chart it has under
# another one (made_before in api/app.py): a new one is for the charts made from then on
MAPPER_VERSION = "3"
ACCELERATION_VERSION = 1
# a note within this of an analysed onset follows that onset's stem (keysounds)
SRC_TOLERANCE_MS = 45.0
# holds shorter than this are taps
MIN_HOLD_MS = 60.0


def columns(key_mode: str) -> list[int]:
    """Our lane of each column Mapperatorinator is asked for (every lane but FX ones)."""
    return [l.index for l in lane_infos(key_mode) if l.kind != "side"]


def target_level(key_mode: str, difficulty: str, level: int | None) -> int:
    params = resolve_tier(key_mode, difficulty, level)
    if level is not None:
        return int(level)
    lo, hi = params.levels
    return int(round((lo + hi) / 2))


def stars_for(level: float, table: list[list[float]]) -> float:
    """The star rating for a level: piecewise linear through mapper.json starsForLevel."""
    pts = sorted((float(a), float(b)) for a, b in table)
    if level <= pts[0][0]:
        return pts[0][1]
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        if level <= x1:
            return round(y0 + (y1 - y0) * (level - x0) / (x1 - x0), 2)
    return pts[-1][1]


LAYOUT_FIT_VERSION = 2
CPU_LAYOUT_VERSION = LAYOUT_FIT_VERSION  # its name while only the CPU used it


def layout_fit(cfg: dict[str, Any]) -> bool:
    """Before a retry, the same draw's second lane layout (musicality v2's neutral beam) for a chart
    one level outside its tier, and the valid trims of earlier draws kept for the last resort
    (Mapper._fitted). The CPU's since 153bb13; a GPU's too: a GPU decode is still tens of seconds a
    song (docs/MAPPER_GPU_SPEED.md), the layout a moment of the server's CPU. Part of the chart id."""
    if not (cfg.get("accelerate") and not cfg.get("parallel")):
        return False
    mus = musicality_settings(cfg)
    return bool(mus and int(mus["version"]) >= 2 and float(mus["patternWeight"]) > 0)


cpu_layout_fit = layout_fit  # the name earlier builds and tests use


#: the holdNoteRatio range the CUDA worker's v32 anchors were checked under (docs/MAPPER_GPU_SPEED.md,
#: 2차): 0.0, 0.1 and 0.2 rated as the model's own hold share did at the same stars; the CPU worker's
#: anchors and other ratios keep the original curve
CUDA_HOLD_RATIOS = (0.0, 0.2)


def _hold_ratio_calibrated(cfg: dict[str, Any]) -> bool:
    ratio = cfg.get("holdNoteRatio")
    if ratio is None:
        return True
    low, high = CUDA_HOLD_RATIOS
    return not cfg.get("_cpu") and low <= float(ratio) <= high


def calibrated_anchors(cfg: dict[str, Any], key_mode: str) -> list[list[float]]:
    # A lane-head adapter only changes the column logits. Preserve the base model's
    # difficulty calibration, including for +FX. General-purpose LoRAs may change density.
    adapter = lora_of(key_mode, cfg)
    if (not cfg.get("accelerate") or cfg.get("parallel") or (adapter and not adapter.get("laneHead"))
            or conditions_of(key_mode, cfg)):
        return []
    mode = f"{len(columns(key_mode))}K"
    model = cfg.get("model", "v32")
    if model == "v32" and (
        not cfg.get("hitsounds", True)
        or not _hold_ratio_calibrated(cfg) or cfg.get("temperature") is not None
        or cfg.get("lookback", .5) != .5 or cfg.get("lookahead", .4) != .4
    ):
        return []
    # v32's anchors were measured per device: the CPU worker's under "v32", a CUDA worker's
    # (its fp16 and fp32 alike) under "v32@cuda"
    stars = cfg.get("acceleratedStars") or {}
    anchors = stars.get(model, {}) if model != "v32" or cfg.get("_cpu") else stars.get("v32@cuda", {})
    # FX holds and taps change the measured level. An explicit [] keeps the
    # original curve for this variant even when the key count has a new fit.
    return anchors.get(key_mode, anchors.get(mode, []))


def stars_table(cfg: dict[str, Any], key_mode: str | None = None) -> list[list[float]]:
    """The level -> star rating table of a key mode's charts: starsForLevelByMode of its key count
    (4K+FX and 6K+FX are made as 4K and 6K), else starsForLevel."""
    if key_mode is not None:
        mode = f"{len(columns(key_mode))}K"
        by_mode = cfg.get("starsForLevelByMode") or {}
        table = by_mode.get(mode)
        if table:
            anchors = calibrated_anchors(cfg, key_mode)
            if anchors:
                return [[level, stars] for level, stars in sorted({**dict(table), **dict(anchors)}.items())]
            return table
    return cfg["starsForLevel"]


def stars_of(level: float, cfg: dict[str, Any], key_mode: str | None = None) -> float:
    """The star rating asked for a level (a rating: 12.5 is the middle of level 12): the key mode's
    table (stars_table) times the settings' starsScale."""
    return round(stars_for(level, stars_table(cfg, key_mode)) * float(cfg.get("starsScale") or 1.0), 2)


def aim_of(key_mode: str, difficulty: str, target_level: int | None) -> float:
    """The rating a chart aims at (fit.aim): the level asked for, else its tier's middle."""
    from .fit import aim, window_for

    resolve_tier(key_mode, difficulty, target_level)
    return aim(window_for(difficulty, target_level), target_level)


# the settings a chart depends on: a chart id holds them, and so does the generator tag the song
# select keeps its briefs under (a change of them makes other charts)
CHART_SETTINGS = (
    "model", "cameraFrom", "holdNoteRatio", "temperature", "starsForLevel", "starsForLevelByMode", "starsScale", "levelFit", "hitsounds",
    "lookback", "lookahead", "parallel",
)


def density_tag(mode: str | None = None) -> str:
    """A retrained curve changes the repeat guidance, including for +FX."""
    keys = f"{len(columns(mode))}K" if mode else None
    inputs = (DENSITY[keys], TEMPO_EXPONENT[keys]) if keys else (DENSITY, TEMPO_EXPONENT)
    return hashlib.sha256(json.dumps(inputs, sort_keys=True).encode()).hexdigest()[:12]


def settings_tag(cfg: dict[str, Any]) -> str:
    payload = {k: cfg.get(k) for k in CHART_SETTINGS}
    # a tier is answered with its chart made under other settings (made_before in api/app.py): the
    # "not made" the song select kept from before it was is asked for again
    payload["keepsMade"] = 1
    if cfg.get("audioFollow"):
        payload["audioFollow"] = AUDIO_FOLLOW_VERSION
    if cfg.get("accelerate"):
        payload["accelerate"] = ACCELERATION_VERSION
        payload["density"] = density_tag()
        if layout_fit(cfg):
            payload["laneFit"] = LAYOUT_FIT_VERSION
        model = cfg.get("model", "v32")
        if model == "v32":
            # The anchors of the worker's device (calibrated_anchors); configurations
            # that bypass calibration keep the previous tag. The selection screen
            # caches briefs under this tag.
            payload["acceleratedStars"] = {
                mode: anchors for mode in ("4K", "4K+FX", "5K", "6K", "6K+FX", "8K")
                if (anchors := calibrated_anchors(cfg, mode))
            } or None
        else:
            payload["acceleratedStars"] = (cfg.get("acceleratedStars") or {}).get(model)
    # the adapters and conditions in use make other charts too (absent, the tag is what it was)
    if cfg.get("_lora"):
        payload["lora"] = {str(k): v["tag"] for k, v in sorted(cfg["_lora"].items())}
    conditions = {k: v for k, v in (cfg.get("conditions") or {}).items() if not k.startswith("_") and v}
    if conditions:
        payload["conditions"] = conditions
    mus = musicality_payload(cfg)
    if mus:
        payload["musicality"] = mus
    if cfg.get("_source"):
        payload["source"] = cfg["_source"]
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()[:8]


def source_tag(cfg: dict[str, Any]) -> str:
    """The source of the charts in short (runtime.source_identity: Mapper.config puts it in the config
    as `_source`): "<commit's 12 digits>", "dev-<fingerprint>", "" for the original."""
    source = cfg.get("_source") or {}
    if source.get("dev"):
        return f"dev-{source['dev']}"
    return str(source.get("commit") or "")[:12]


def lora_of(key_mode: str, cfg: dict[str, Any]) -> dict[str, Any] | None:
    """The LoRA adapter a key mode's charts are made with ({"path", "tag", "r"}: lora.adapters, which
    Mapper.config puts in the config as `_lora` by key count), None for the base model."""
    return (cfg.get("_lora") or {}).get(len(columns(key_mode)))


def conditions_of(key_mode: str, cfg: dict[str, Any]) -> dict[str, Any]:
    """The model's other conditions for a key mode's charts (mapper.json `conditions`, by key count:
    descriptors, negativeDescriptors, cfgScale, columnTemperature, mapperId, year). None by default."""
    given = (cfg.get("conditions") or {}).get(f"{len(columns(key_mode))}K") or {}
    return {k: given[k] for k in ("descriptors", "negativeDescriptors", "cfgScale", "columnTemperature", "mapperId", "year") if given.get(k) is not None}


def analysis_tag(analysis: dict[str, Any]) -> str:
    """What a chart id holds of the song's analysis, in short. A chart says it (generator.analysisTag),
    so that one made under other settings is told from one of another analysis (made_before in api/app.py)."""
    payload = {"audioHash": analysis.get("audioHash", ""), "analyzer": analysis.get("analyzer"), "overrides": analysis.get("overrides", {})}
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()[:12]


def chart_id(analysis: dict[str, Any], key_mode: str, difficulty: str, level: int, seed: int, cfg: dict[str, Any]) -> str:
    payload = {
        "audioHash": analysis.get("audioHash", ""),
        "analyzer": analysis.get("analyzer"),
        "overrides": analysis.get("overrides", {}),
        "keyMode": key_mode,
        "difficulty": difficulty,
        "level": level,
        "seed": seed,
        "mapper": f"{cfg.get('model', 'v32')}-{MAPPER_VERSION}",
        "holdNoteRatio": cfg.get("holdNoteRatio"),
        "temperature": cfg.get("temperature"),
        "stars": stars_table(cfg, key_mode),
        "starsScale": float(cfg.get("starsScale") or 1.0),
        # how a chart is kept in its tier's range (fit.py)
        "levelFit": {k: v for k, v in (cfg.get("levelFit") or {}).items() if not k.startswith("_")},
        "hitsounds": bool(cfg.get("hitsounds", True)),
        "lookback": float(cfg.get("lookback", 0.5)),
        "lookahead": float(cfg.get("lookahead", 0.4)),
        "parallel": bool(cfg.get("parallel", False)),
        "camera": cfg.get("cameraFrom", "notes"),
    }
    # an adapter's or a condition's charts are other charts; without either the id is what it was
    if cfg.get("audioFollow"):
        payload["audioFollow"] = AUDIO_FOLLOW_VERSION
    if cfg.get("accelerate"):
        payload["accelerate"] = ACCELERATION_VERSION
        payload["density"] = density_tag(key_mode)
        if layout_fit(cfg):
            payload["laneFit"] = LAYOUT_FIT_VERSION
    lora, conditions = lora_of(key_mode, cfg), conditions_of(key_mode, cfg)
    if lora:
        payload["lora"] = lora["tag"]
    if conditions:
        payload["conditions"] = conditions
    mus = musicality_payload(cfg, key_mode)
    if mus:
        payload["musicality"] = mus
    # charts of another Mapperatorinator source are other charts (the original's keep their ids)
    if cfg.get("_source"):
        payload["source"] = cfg["_source"]
    return "c" + hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()[:20]


def timing_red_lines(timing: dict[str, Any]) -> list[tuple[float, float, int]]:
    """Our timing as osu! red lines: (ms, beat length in ms, beats a bar) at every tempo and meter
    change, by time."""
    tempo = TempoMap(timing)
    points = sorted(timing["tempoMap"], key=lambda p: p["beat"])
    last_beat = max([float(p["beat"]) for p in points] + [0.0]) + 1.0
    bars = measures(timing.get("meter"), max(last_beat, 4.0))
    meter_at: list[tuple[float, float]] = []
    for start, length in bars:
        if not meter_at or abs(meter_at[-1][1] - length) > 1e-6:
            meter_at.append((start, length))
    # a bar that starts at a tempo change is one red line (the bars' starts are sums, a hair off)
    beats = sorted({round(float(p["beat"]), 6) for p in points} | {round(b, 6) for b, _ in meter_at} | {0.0})

    def bpm_at(beat: float) -> float:
        k = bisect.bisect_right([float(p["beat"]) for p in points], beat + 1e-9) - 1
        return float(points[max(0, k)]["bpm"])

    def meter_of(beat: float) -> int:
        # a bar cut short before a red line (0.01 or 3.98 beats) is no meter: the one before it holds
        # (as one of 1 beat it would hold on when the tempo after it is taken out: checked_timing)
        k = bisect.bisect_right([b for b, _ in meter_at], beat + 1e-9) - 1
        while k >= 0 and abs(meter_at[k][1] - round(meter_at[k][1])) > 1e-6:
            k -= 1
        return max(1, int(round(meter_at[k][1]))) if k >= 0 else 4

    return [(tempo.beat_to_ms(beat), 60000.0 / bpm_at(beat), meter_of(beat)) for beat in beats]


def timing_osu(timing: dict[str, Any], keycount: int, audio_name: str, title: str = "", artist: str = "") -> str:
    """An osu!mania file with the song's timing points only (red lines at every tempo and meter
    change), for Mapperatorinator's timing context."""
    lines = [
        "osu file format v14", "", "[General]", f"AudioFilename: {audio_name}", "AudioLeadIn: 0", "PreviewTime: -1", "Mode: 3",
        "SpecialStyle: 0", "", "[Metadata]", f"Title:{title or 'Untitled'}", f"Artist:{artist}", "Creator:Generative Rhythm",
        "Version:timing", "", "[Difficulty]", "HPDrainRate:8", f"CircleSize:{keycount}", "OverallDifficulty:8",
        "ApproachRate:5", "SliderMultiplier:1.4", "SliderTickRate:1", "", "[TimingPoints]",
    ]
    for t, beat_len, meter in timing_red_lines(timing):
        lines.append(f"{t:.3f},{beat_len:.9f},{meter},1,0,60,1,0")
    lines += ["", "[HitObjects]", ""]
    return "\n".join(lines)


# A tempo of the model's timing is believed where the song's onsets gather in its grid's sixteenths
# about as tightly as in those of the tempo before it, run on (grid_gather, TIMING_MARGIN less at most). None outside these bounds,
# nor slower or faster than these shares of the tempo that holds longest
TEMPO_MIN_BPM, TEMPO_MAX_BPM = 30.0, 400.0
TEMPO_MIN_SHARE, TEMPO_MAX_SHARE = 0.4, 2.5
TIMING_MARGIN = 0.1
# fewer onsets than this under a tempo: nothing to judge it by, it stays (within the bounds)
TIMING_MIN_ONSETS = 8
# the timing changes only for tempos taken out over this long in all (ms), by the bounds or with
# the old grid fitting the onsets this much better (TIMING_GAIN); smaller ones leave it as it was
TIMING_SPAN_MS = 4000.0
TIMING_GAIN = 0.25


def grid_gather(onsets: list[float], start: float, beat_len: float) -> float:
    """How tightly onsets gather at one place in the sixteenths of a grid (0: all over them, 1: at
    one place), wherever that place is: a grid of the right tempo a little off gathers them as well as
    one on them, a grid of a wrong tempo passes every place and gathers nothing."""
    sub = beat_len / 4.0
    c = sum(math.cos(2.0 * math.pi * (t - start) / sub) for t in onsets)
    s = sum(math.sin(2.0 * math.pi * (t - start) / sub) for t in onsets)
    return math.hypot(c, s) / len(onsets)


def _spans(reds: list[tuple[float, float, int]], duration_ms: float) -> list[tuple[float, float, int]]:
    """Each red line's (start, end, its index): until the next red line, or the song's end."""
    return [(t, reds[i + 1][0] if i + 1 < len(reds) else float(duration_ms), i) for i, (t, _, _) in enumerate(reds)]


def onset_lag(reds: list[tuple[float, float, int]], onsets: list[dict[str, Any]], duration_ms: float) -> float:
    """How late the song's onsets lie after the timing's grid, in ms: where the stronger half of them
    falls in the sixteenths of the tempo held longest (counted from each red line, where the bars
    start again), as a circular mean. The analysis's onsets came 18-33 ms after the model's grid on
    the runner's 24 timings; at 180 BPM a sixteenth is 83 ms, so a median would fold near 41 ms."""
    held: dict[float, float] = {}
    for start, end, i in _spans(reds, duration_ms):
        held[round(reds[i][1], 6)] = held.get(round(reds[i][1], 6), 0.0) + max(0.0, end - start)
    if not held:
        return 0.0
    main = max(held, key=lambda k: held[k])
    strengths = sorted(float(o.get("strength", 1.0)) for o in onsets if "t" in o)
    floor = strengths[len(strengths) // 2] if strengths else 0.0
    times = sorted(float(o["t"]) for o in onsets if "t" in o and float(o.get("strength", 1.0)) >= floor)
    c = s = 0.0
    sub = main / 4.0
    for start, end, i in _spans(reds, duration_ms):
        if round(reds[i][1], 6) != main:
            continue
        for t in times[bisect.bisect_left(times, start):bisect.bisect_left(times, end)]:
            angle = 2.0 * math.pi * ((t - start) / sub)
            c, s = c + math.cos(angle), s + math.sin(angle)
    if c == 0.0 and s == 0.0:
        return 0.0
    return math.atan2(s, c) / (2.0 * math.pi) * sub


def checked_timing(timing: dict[str, Any], onsets: list[dict[str, Any]], duration_ms: float) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """The timing without the tempos the song does not follow, the tempo before each running on.
    Mapperatorinator's timing pass can lose the beat late in a song (6.5-67 BPM from 226.7 s in one
    song, 2.9 and 29.5 BPM from 160 s in another; 2 of 20 runs on the runner,
    docs/MAPPERATORINATOR.md), and a song's first chart's timing serves all its charts. The onsets
    are judged with their lag behind the grid taken out (onset_lag); a real change stays (its own
    grid gathers the onsets after it better than the old one run on: 176 -> 185 BPM at 103.6 s; so
    does a grid of the right tempo a little off them, which a share of onsets within 20 ms took for
    a lost one in fast songs), and
    so does a timing whose lost stretches are short or barely worse (TIMING_SPAN_MS, TIMING_GAIN).
    Returns the timing (the same object when it stays) and what was taken out of it."""
    # red lines at one time: the last holds, as in osu!
    reds = list({round(t, 3): (t, beat_len, meter) for t, beat_len, meter in timing_red_lines(timing)}.values())
    if len(reds) < 2:
        return timing, []
    lag = onset_lag(reds, onsets, duration_ms)
    times = sorted(float(o["t"]) - lag for o in onsets if "t" in o)
    held: dict[float, float] = {}
    for start, end, i in _spans(reds, duration_ms):
        held[reds[i][1]] = held.get(reds[i][1], 0.0) + max(0.0, end - start)
    main_bpm = 60000.0 / max(held, key=lambda k: held[k])
    low, high = max(TEMPO_MIN_BPM, TEMPO_MIN_SHARE * main_bpm), min(TEMPO_MAX_BPM, TEMPO_MAX_SHARE * main_bpm)
    kept = [reds[0]]
    dropped: list[dict[str, Any]] = []
    lost = False  # the tempo of the red line before was taken out
    for i, (t, beat_len, meter) in enumerate(reds[1:], start=1):
        if abs(beat_len - reds[i - 1][1]) < 1e-6:
            # a bar restarted within a tempo: kept or taken out with it
            if not lost:
                kept.append((t, beat_len, meter))
            continue
        # the tempo holds until the next red line of another tempo
        j = i + 1
        while j < len(reds) and abs(reds[j][1] - beat_len) < 1e-6:
            j += 1
        end = reds[j][0] if j < len(reds) else float(duration_ms)
        bpm = 60000.0 / beat_len
        why, gain = None, None
        if not low <= bpm <= high:
            why = "bounds"
        else:
            under = times[bisect.bisect_left(times, t):bisect.bisect_left(times, end)]
            if len(under) >= TIMING_MIN_ONSETS:
                prev_t, prev_len, _ = kept[-1]
                gain = grid_gather(under, prev_t, prev_len) - grid_gather(under, t, beat_len)
                if gain > TIMING_MARGIN:
                    why = "onsets"
        lost = why is not None
        if lost:
            dropped.append({"ms": round(t, 1), "bpm": round(bpm, 3), "why": why, "spanMs": round(end - t, 1),
                            **({"gain": round(gain, 3)} if gain is not None else {})})
        else:
            kept.append((t, beat_len, meter))
    clear = sum(d["spanMs"] for d in dropped if d["why"] == "bounds" or d.get("gain", 0.0) >= TIMING_GAIN)
    if not dropped or clear < TIMING_SPAN_MS:
        return timing, []
    return timing_from_reds(kept), dropped


# the slowest and fastest tempo of a song are among those held this share of it
BPM_SHARE = 0.05
# and they are one tempo when they differ by less than this share of the one held longest
BPM_ONE = 0.02


def song_bpm(timing: dict[str, Any], duration_ms: float) -> dict[str, float]:
    """A song's BPM as the song list shows it, of a chart's timing: the tempo held longest, and the
    slowest and fastest (of those held BPM_SHARE of the song)."""
    tempo = TempoMap(timing)
    points = sorted(timing["tempoMap"], key=lambda p: p["beat"])
    held: dict[float, float] = {}
    for i, p in enumerate(points):
        start = tempo.beat_to_ms(float(p["beat"]))
        end = tempo.beat_to_ms(float(points[i + 1]["beat"])) if i + 1 < len(points) else max(float(duration_ms), start + 1.0)
        held[float(p["bpm"])] = held.get(float(p["bpm"]), 0.0) + max(0.0, end - start)
    main = max(held, key=lambda b: held[b])
    # a tempo held for a moment (a red line of the model's that lasts two beats) is not the song's range
    bpms = [b for b in held if held[b] >= BPM_SHARE * sum(held.values())] or [main]
    if max(bpms) - min(bpms) < BPM_ONE * main:
        # a tempo that sways a little (161-162) is one tempo to the player
        bpms = [main]
    return {"bpm": round(main, 4), "bpmMin": round(min(bpms), 4), "bpmMax": round(max(bpms), 4)}


def chart_sections(analysis: dict[str, Any], tempo: TempoMap) -> list[dict[str, Any]]:
    """The analysed sections on a chart's own beats (the analysis counts beats on its own grid:
    only their times carry over)."""
    out = []
    for s in analysis.get("sections", []):
        if "t" not in s:
            continue
        end_t = float(s.get("endT", s["t"] + 1))
        if end_t <= tempo.beat_to_ms(0.0) - 1:
            continue
        row = {k: s[k] for k in ("label", "group", "energy", "loopBars", "confidence", "stems") if s.get(k) is not None}
        row["startBeat"] = round(tempo.ms_to_beat(float(s["t"])), 3)
        row["endBeat"] = round(tempo.ms_to_beat(end_t), 3)
        out.append(row)
    return out


def notes_from_osu(text: str, lanes: list[int]) -> list[dict[str, Any]]:
    """Notes of an osu!mania file on our lanes (column i on lanes[i]): times in ms, holds shorter
    than MIN_HOLD_MS as taps."""
    sec = _sections(text.lstrip("﻿"))
    keys = int(round(float(_pairs(sec.get("Difficulty", [])).get("CircleSize", str(len(lanes))))))
    notes: list[dict[str, Any]] = []
    for line in sec.get("HitObjects", []):
        f = line.split(",")
        if len(f) < 4:
            continue
        x, t, kind = float(f[0]), float(f[2]), int(f[3])
        # A supplied beat grid can start just before sample zero. A negative
        # bin would abort difficulty estimation after the entire decode.
        if not math.isfinite(t) or not math.isfinite(x):
            continue
        head = max(0.0, t)
        column = min(keys - 1, max(0, int(math.floor(x * keys / OSU_WIDTH))))
        if column >= len(lanes):
            continue
        lane = lanes[column]
        if kind & 128 and len(f) > 5:
            end = float(f[5].split(":")[0])
            if math.isfinite(end) and end - head >= MIN_HOLD_MS:
                notes.append({"t": head, "lane": lane, "type": "hold", "endT": end})
                continue
        if t >= -50 and kind & (1 | 128):
            notes.append({"t": head, "lane": lane, "type": "tap"})
    notes, _ = drop_conflicts(notes)
    return notes


def moved_notes(notes: list[dict[str, Any]], moves: Any) -> list[dict[str, Any]]:
    """The notes at their place in the beat on another grid (steady.Moves): heads and hold ends each
    by the grid they were on."""
    out: list[dict[str, Any]] = []
    for n in notes:
        n = {**n, "t": max(0.0, moves.time(float(n["t"])))}
        if n.get("type") == "hold":
            n["endT"] = max(0.0, moves.time(float(n["endT"])))
            if n["endT"] - n["t"] < MIN_HOLD_MS:
                n = {k: v for k, v in n.items() if k != "endT"} | {"type": "tap"}
        out.append(n)
    return drop_conflicts(out)[0]


def drop_silent(notes: list[dict[str, Any]], quiet: list[tuple[float, float]], margin_ms: float) -> tuple[list[dict[str, Any]], int]:
    """The notes without those in a silence of the song (`quiet`: (start, end) ms spans; a note up
    to `margin_ms` into one stays: its sound began before), and how many were dropped. A hold that
    reaches into a silence ends where the silence starts (a tap when too short for a hold)."""
    if not quiet:
        return notes, 0
    starts = [a for a, _ in quiet]

    def span_at(t: float) -> tuple[float, float] | None:
        k = bisect.bisect_right(starts, t) - 1
        return quiet[k] if k >= 0 and t < quiet[k][1] else None

    kept: list[dict[str, Any]] = []
    for n in notes:
        span = span_at(float(n["t"]))
        if span is not None and float(n["t"]) > span[0] + margin_ms:
            continue
        if n.get("type") == "hold":
            # the first silence the hold reaches into
            k = bisect.bisect_right(starts, float(n["t"]))
            inside = span_at(float(n["endT"])) or (quiet[k] if k < len(quiet) and quiet[k][0] < float(n["endT"]) else None)
            if inside is not None and float(n["endT"]) > inside[0] + margin_ms:
                end = inside[0] + margin_ms
                n = {**n, "endT": end} if end - float(n["t"]) >= MIN_HOLD_MS else {k2: v for k2, v in n.items() if k2 != "endT"} | {"type": "tap"}
        kept.append(n)
    return kept, len(notes) - len(kept)


def hits_from_osu(text: str) -> list[tuple[float, int, int]]:
    """The hitsounds of an osu!mania file's objects as (time ms, hitsound bits, volume 0..100; 0:
    none given): what the model heard as accents (whistle 2, finish 4, clap 8)."""
    out: list[tuple[float, int, int]] = []
    for line in _sections(text.lstrip("\ufeff")).get("HitObjects", []):
        f = line.split(",")
        if len(f) < 5:
            continue
        try:
            sample = f[5].split(":") if len(f) > 5 else []
            # a hold's sample follows its end time
            if int(f[3]) & 128:
                sample = sample[1:]
            volume = int(sample[3]) if len(sample) > 3 and sample[3].strip() else 0
            out.append((float(f[2]), int(f[4]), volume))
        except ValueError:
            continue
    return out


def attach_sources(notes: list[dict[str, Any]], onsets: list[dict[str, Any]]) -> None:
    """The stem of the analysed onset nearest each note (within SRC_TOLERANCE_MS): what the stem
    keysound mode plays for it."""
    marks = sorted((float(o["t"]), o.get("source")) for o in onsets if o.get("source") in STEM_NAMES)
    times = [t for t, _ in marks]
    for n in notes:
        k = bisect.bisect_left(times, n["t"])
        best = None
        for j in (k - 1, k):
            if 0 <= j < len(times) and abs(times[j] - n["t"]) <= SRC_TOLERANCE_MS:
                if best is None or abs(times[j] - n["t"]) < abs(times[best] - n["t"]):
                    best = j
        if best is not None:
            n["src"] = marks[best][1]


def predicted_meta(
    analysis: dict[str, Any], key_mode: str, difficulty: str, level: int, seed: int, cid: str, cfg: dict[str, Any], meta: dict[str, Any],
    asked: int | None = None,
) -> dict[str, Any]:
    """What the song select shows for a tier before its chart is made (it is made when opened):
    the level it aims at, in the tier's range (`asked`: the level asked for, None for the tier's
    default chart)."""
    return {
        "chartId": cid, "audioHash": analysis.get("audioHash", ""), "songId": meta.get("songId"), "title": meta.get("title", "Untitled"),
        "artist": meta.get("artist", ""), "keyMode": key_mode, "lanes": [l["id"] for l in key_modes()[key_mode]["lanes"]],
        "difficulty": difficulty, "level": level, "noteCount": 0, "predicted": True,
        "generator": {"name": "mapperatorinator", "model": cfg.get("model", "v32"), "seed": seed, "stars": stars_of(aim_of(key_mode, difficulty, asked), cfg, key_mode)},
    }


def _play_metrics(notes: list[dict[str, Any]], analysis: dict[str, Any], key_mode: str,
                  sections: list[dict[str, Any]], tempo: TempoMap, params: Any) -> dict[str, Any]:
    last = max(n.get("endT", n["t"]) for n in notes)
    span = max(float(analysis["durationMs"]), last + 1.0)
    est = estimate(notes, key_mode, len(lane_infos(key_mode)), span, params.min_jack_ms,
                   params.level_table, params.level_factor)
    return {
        **est,
        "noteCount": len(notes),
        "patterns": pattern_summary(notes, key_mode),
        "keysound": keysound_meta(notes),
        "consistency": chart_consistency(notes, sections, key_mode, tempo.beats_per_bar),
    }


def _effects(notes, timing, sections, lanes, analysis, hits, cfg):
    if cfg.get("cameraFrom") == "structure":
        return camera_effects(sections, TempoMap(timing), notes, lanes, analysis.get("onsets", []), [])
    return camera_from_notes(notes, timing, lanes, hits)


def shared_timing(chart: dict[str, Any]) -> dict[str, Any]:
    """The timing supplied to the generator before this particular chart's local delay."""
    timing = chart["timing"]
    gen = chart["meta"]["generator"]
    report = gen.get("audioFollow") or {}
    if report.get("phaseMs") and not gen.get("retimed"):
        return {**timing, "offsetMs": report["inputOffsetMs"]}
    return timing


def follow_audio(chart: dict[str, Any], analysis: dict[str, Any], cfg: dict[str, Any],
                 pcm: np.ndarray, sr: int, quiet: list[tuple[float, float]],
                 osu_text: str, moves: Any = None) -> None:
    """Apply local audio evidence only to the winning decode, including its own camera accents."""
    from .audio_follow import align

    meta = chart["meta"]
    gen = meta["generator"]
    mode = meta["keyMode"]
    notes, moved, report = align(chart, analysis, cfg, pcm, sr, quiet)
    gen["audioFollow"] = report
    gen["version"] += f"+f{report['version']}"
    delay = report.get("phaseMs", 0.)
    if not moved and not report["relaned"] and not delay:
        return
    lanes = lane_infos(mode)
    problems = structural_problems(notes, len(lanes))
    if problems:
        raise ValueError("채보 구조 오류 (음원 보정): " + "; ".join(problems[:5]))
    if delay:
        report["inputOffsetMs"] = chart["timing"]["offsetMs"]
        chart["timing"] = {**chart["timing"], "offsetMs": round(report["inputOffsetMs"] + delay, 6)}
        chart["sections"] = chart_sections(analysis, TempoMap(chart["timing"]))
    if moved or delay:
        # A global translation preserves the length of every hold. Rebind the
        # keysounds against the actual PCM at the new times, including releases.
        destinations = set(moved.values())
        changed = [n for n in notes if delay or n["t"] in destinations]
        for n in changed:
            n.pop("src", None)
            n.pop("srcEnd", None)
        attach_sources(changed, analysis.get("onsets", []))
        mark_sound_ends(changed, analysis)
        if gen.get("fx"):
            fx = gen["fx"]
            fx["rate"] = round((fx["taps"] + fx["holds"]) / len({n["t"] for n in notes}), 4)

    params = resolve_tier(mode, meta["difficulty"], gen["targetLevel"])
    meta.update(_play_metrics(notes, analysis, mode, chart["sections"], TempoMap(chart["timing"]), params))
    hits = hits_from_osu(osu_text)
    if moves is not None and (gen.get("timingSteady") or {}).get("notesMoved"):
        hits = [(moves.time(t), bits, v) for t, bits, v in hits]
    hits = [(moved.get(round(t + delay, 3), t + delay), bits, v) for t, bits, v in hits]
    chart["effects"] = _effects(notes, chart["timing"], chart["sections"], lanes, analysis, hits, cfg)
    chart["notes"] = notes


def make_chart(
    analysis: dict[str, Any], key_mode: str, difficulty: str, level: int, seed: int, cid: str, cfg: dict[str, Any], meta: dict[str, Any],
    osu_text: str, info: dict[str, Any], target_level: int | None = None, song_timing: dict[str, Any] | None = None,
    quiet: list[tuple[float, float]] | None = None, found_timing: dict[str, Any] | None = None,
    timing_fixed: list[dict[str, Any]] | None = None, timing_steady: dict[str, Any] | None = None, moves: Any = None,
    stars: float | None = None, max_level: int | None = None, fit: dict[str, Any] | None = None,
    *, neutral_layout: bool = False,
) -> dict[str, Any]:
    """One of our charts from the .osu Mapperatorinator made (`target_level`: the level asked for,
    None for a tier's default chart; `song_timing`: the timing it was given, None when it found
    its own; `quiet`: the song's silences, whose notes are dropped; `found_timing`: the timing it
    found, checked, when the .osu was made again on it; `timing_fixed`: the tempos checked_timing
    took out of the timing, which the song keeps from now on; `timing_steady`: what
    steady.steady_timing did to the timing; `moves`: where the times of the grid the .osu was made on
    lie on that timing, for a first chart's notes; `stars`: the star rating it was made at, when not
    the level's (a try of fit.py); `max_level`: notes are taken out until its level is this at most
    (fit.thinned); `fit`: what fit.py did, for the meta)."""
    params = resolve_tier(key_mode, difficulty, level)
    lanes = lane_infos(key_mode)
    timing = song_timing or found_timing or parse_osu(osu_text).timing
    tempo = TempoMap(timing)
    notes = notes_from_osu(osu_text, columns(key_mode))
    hits = hits_from_osu(osu_text)
    if moves is not None:
        notes, hits = moved_notes(notes, moves), [(moves.time(t), bits, volume) for t, bits, volume in hits]
    duration = float(analysis["durationMs"])
    # nothing is played in a silence, nor past the song's end
    notes, silent = drop_silent(notes, [*(quiet or []), (duration, float("inf"))], float((cfg.get("silence") or {}).get("marginMs", 100.0)))
    if not notes:
        raise ValueError("Mapperatorinator가 만든 채보에 노트가 없습니다")
    attach_sources(notes, analysis.get("onsets", []))
    notes = normalize_notes(notes, tempo)
    sections = chart_sections(analysis, tempo)
    m_cfg = musicality_settings(cfg)
    ln_report: dict[str, Any] | None = None
    if m_cfg is not None and bool(m_cfg.get("lnOptimize", True)):
        style = detect_style_profile(analysis, tempo)
        # Pre-musicality: clear physically impossible cross-lane hold congestion & short-sound surges
        # while leaving same-lane tail checks until after lane reassignment (avoids unnecessary trims).
        notes, ln_pre = optimize_long_notes(
            notes,
            analysis,
            key_mode,
            difficulty,
            tempo,
            explicit_hold_ratio=cfg.get("holdNoteRatio") is not None,
            genre_ln_scale=float(style["lnScale"]),
            same_lane=False,
            congestion=True,
        )
        ln_report = dict(ln_pre)
    notes, musicality_report = optimize_musicality(
        notes, analysis, sections, key_mode, difficulty, tempo, cfg, neutral_layout=neutral_layout,
    )
    if m_cfg is not None and bool(m_cfg.get("lnOptimize", True)):
        # Post-musicality: trim any remaining same-lane release traps on final lanes.
        notes, ln_post = optimize_long_notes(
            notes,
            analysis,
            key_mode,
            difficulty,
            tempo,
            explicit_hold_ratio=True,
            same_lane=True,
            congestion=False,
        )
        if ln_report is not None:
            ln_report["trimmed"] += ln_post["trimmed"]
            ln_report["toTap"] += ln_post["toTap"]
        if musicality_report is not None and ln_report is not None:
            musicality_report["ln"] = ln_report
    pre_fx_problems = structural_problems(notes, len(lanes))
    if pre_fx_problems:
        raise ValueError("채보 구조 오류 (FX 전): " + "; ".join(pre_fx_problems[:5]))
    hands = lane_hands(key_mode)

    def placed(ns: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], dict[str, Any] | None]:
        # 4K+FX, 6K+FX: some of the key notes go to the FX lanes (the model has none)
        return fx_notes(ns, key_mode, difficulty, analysis.get("onsets", []), hits, cfg)

    thinned_from = None
    if max_level is not None:
        # notes are taken out before the FX lanes get theirs (they keep the tier's share), measured
        # as the chart will be: with its FX notes
        def level_of(ns: list[dict[str, Any]]) -> int:
            return level_for(effective_nps(placed(ns)[0], hands)[0], key_mode, params.level_table, params.level_factor)[0]

        before = len(notes)
        notes, removed = thinned(notes, level_of, max_level)
        if removed:
            thinned_from = {"notes": before, "removed": removed}
    notes, fx = placed(notes)
    problems = structural_problems(notes, len(lanes))
    if problems:
        raise ValueError("채보 구조 오류: " + "; ".join(problems[:5]))
    mark_sound_ends(notes, analysis)
    quality_summary: dict[str, Any] | None = None
    if m_cfg is not None:
        qm = score_chart_quality(notes, key_mode, difficulty)
        quality_summary = {
            "version": qm["version"],
            "score": qm["score"],
            "patternScore": qm["patternScore"],
            **({"worstSpans": qm["worstSpans"]} if qm.get("worstSpans") else {}),
        }
    mus_tag = musicality_payload(cfg, key_mode)
    gen_version = f"mapperatorinator-{cfg.get('model', 'v32')}-{MAPPER_VERSION}" + (f"+m{mus_tag['version']}" if mus_tag else "")
    if cfg.get("accelerate"):
        gen_version += f"+a{ACCELERATION_VERSION}"
    return {
        "formatVersion": 1,
        "meta": {
            "chartId": cid,
            "audioHash": analysis.get("audioHash", ""),
            "songId": meta.get("songId"),
            "title": meta.get("title", "Untitled"),
            "artist": meta.get("artist", ""),
            "keyMode": key_mode,
            "lanes": [l["id"] for l in key_modes()[key_mode]["lanes"]],
            "difficulty": difficulty,
            "difficultySystem": TIERS_SYSTEM,
            **_play_metrics(notes, analysis, key_mode, sections, tempo, params),
            "durationMs": duration,
            "densityLimited": False,
            "repeatConsistency": None,
            "generator": {
                "name": "mapperatorinator",
                "version": gen_version,
                "model": cfg.get("model", "v32"),
                "analyzer": f"{analysis['analyzer']['name']}-{analysis['analyzer']['version']}",
                "analysisTag": analysis_tag(analysis),
                "seed": seed,
                # what the client asks for again for a new pattern of the same chart
                "params": {"difficulty": difficulty, "targetLevel": target_level},
                "targetLevel": level,
                "stars": stars if stars is not None else stars_of(aim_of(key_mode, difficulty, target_level), cfg, key_mode),
                "keycount": len(columns(key_mode)),
                **({"acceleration": {**info["acceleration"], "densityTag": density_tag(key_mode)}}
                   if info.get("acceleration") else {}),
                # how the chart was kept in its tier's range (fit.py): the tries (stars, level, rating)
                # and the notes taken out of the last
                **({"fit": fit} if fit else {}),
                **({"thinned": thinned_from} if thinned_from else {}),
                # the LoRA adapter merged into the model for the notes (lora.py): its tag (of the
                # weights and the adapter's settings), rank and alpha; absent for the base model
                **({"lora": {"tag": lora_of(key_mode, cfg)["tag"], "r": lora_of(key_mode, cfg).get("r"), "alpha": lora_of(key_mode, cfg).get("alpha")}}
                   if info.get("lora") and lora_of(key_mode, cfg) else {}),
                # Mapperatorinator's source when it is not the original (the GRG fork's commit, or a
                # development checkout's fingerprint)
                **({"source": cfg["_source"]} if cfg.get("_source") else {}),
                # the model's other conditions it was made with (mapper.json conditions)
                **({"conditions": conditions_of(key_mode, cfg)} if conditions_of(key_mode, cfg) else {}),
                # "song": the timing of the song's first chart, given; "model": found for this chart
                "timing": "song" if song_timing else "model",
                # the tempos taken out of it, the song not following them (checked_timing)
                **({"timingFixed": timing_fixed} if timing_fixed else {}),
                # the timing made one tempo where the song is steady (steady.steady_timing): its tempo
                # points before and after, the tempo of each zone; `notesMoved` when this chart's notes
                # were made on the grid before and moved with it
                **({"timingSteady": {**timing_steady, "notesMoved": moves is not None}} if timing_steady else {}),
                "camera": "structure" if cfg.get("cameraFrom") == "structure" else "notes",
                # the key notes moved to the FX lanes (fx.fx_notes): their share of the note instants
                # and the tier's, taps and holds, left and right
                **({"fx": fx} if fx else {}),
                # music-aware lane optimization & repeat memory (musicality.optimize_musicality)
                **({"musicality": musicality_report} if musicality_report else {}),
                # CPU-trained commercial playability score (quality_model.score_notes)
                **({"qualityModel": quality_summary} if quality_summary else {}),
                # notes the model put in a silence of the song (or past its end), dropped
                "silentDropped": silent,
                "seconds": info.get("seconds"),
                "device": info.get("device"),
                "precision": info.get("precision"),
                # "fp32" when a fp16 model's encoder ran in fp32 (worker.encoder_fp32)
                **({"encoder": info["encoder"]} if info.get("encoder") else {}),
            },
        },
        "timing": timing,
        "sections": sections,
        # the camera: from the chart's own notes and hitsounds (mapper.json cameraFrom "notes"), or
        # from the analysed sections as before ("structure")
        "effects": _effects(notes, timing, sections, lanes, analysis, hits, cfg),
        "notes": notes,
    }


def audio_cues(analysis: dict[str, Any]) -> dict[str, Any]:
    """Send only the local audio features used by the fork, never a reference chart."""
    waveform = analysis.get("waveform") or {}
    return {
        "durationMs": analysis.get("durationMs"),
        "bpm": (analysis.get("tempo") or {}).get("bpm"),
        "sections": analysis.get("sections") or [],
        "waveform": {k: waveform[k] for k in ("peaks", "frameMs") if k in waveform},
        "onsets": [{k: o[k] for k in ("t", "pitch", "melody", "harmonic", "source") if k in o}
                   for o in analysis.get("onsets", []) if "t" in o],
    }


def request_for(
    key_mode: str, level: float, seed: int, cfg: dict[str, Any], audio: Path, out: Path, beatmap: Path | None, meta: dict[str, Any],
    end_ms: float | None = None, stars: float | None = None, cues: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """`level`: the rating aimed at (its star rating: stars_of); `stars`: a star rating to ask for
    instead (a try of fit.py); `end_ms`: where the music ends when the song ends in a silence (the
    model stops there)."""
    extra: dict[str, Any] = {}
    adapter = lora_of(key_mode, cfg)
    if adapter:
        extra.update(lora=adapter["path"], loraTag=adapter["tag"])
        if adapter.get("laneHead"):
            extra["laneHead"] = True
    if cfg.get("accelerate"):
        extra["accelerate"] = True
        mus = musicality_payload(cfg, key_mode)
        if cues and not cfg.get("parallel") and mus:
            extra["useMelody"] = mus["melodyWeight"] > 0
            extra["useRepeats"] = mus["repeatWeight"] > 0 and cfg.get("holdNoteRatio") is None
            if extra["useMelody"] or extra["useRepeats"]:
                extra["cues"] = cues
            mode = f"{len(columns(key_mode))}K"
            density = DENSITY[mode]
            bpm = float(cues.get("bpm") or 145)
            ratio = max(.5, min(2., bpm / 145)) if math.isfinite(bpm) and bpm > 0 else 1.
            extra["density"] = density[min(len(density), max(1, round(level))) - 1] * ratio ** TEMPO_EXPONENT[mode]
    gpu = cfg.get("gpuDecode") or {}
    if (cfg.get("accelerate") and not cfg.get("parallel") and not cfg.get("_cpu") and gpu
            and cfg.get("model", "v32") in gpu.get("models", ())):
        # how a CUDA worker decodes (worker.Generator.args_for) the models it was measured with: like
        # the precision, not part of the chart id; a source without it decodes as before
        extra.update(gpuSegments=int(gpu.get("segments") or 1), gpuSegmentsMinGiB=float(gpu.get("minMemoryGiB") or 0),
                     gpuGuardedEncoder=bool(gpu.get("guardedEncoder", False)))
    return {
        **extra,
        "endTime": None if end_ms is None else int(round(end_ms + float((cfg.get("silence") or {}).get("endPadMs", 200.0)))),
        "audio": str(audio), "out": str(out), "beatmap": str(beatmap) if beatmap else None, "model": cfg.get("model", "v32"),
        "keycount": len(columns(key_mode)), "difficulty": stars if stars is not None else stars_of(level, cfg, key_mode), "seed": int(seed),
        "holdNoteRatio": cfg.get("holdNoteRatio"), "temperature": cfg.get("temperature"),
        "hitsounds": bool(cfg.get("hitsounds", True)), "lookback": float(cfg.get("lookback", 0.5)), "lookahead": float(cfg.get("lookahead", 0.4)),
        "parallel": bool(cfg.get("parallel", False)),
        "precision": cfg.get("precision", "auto"), "device": "cpu" if cfg.get("_cpu") else "auto",
        "title": meta.get("title"), "artist": meta.get("artist"),
        **conditions_of(key_mode, cfg),
    }
