"""CPU-trained commercial chart quality preference scorer (<8ms per chart).

Uses compact Bradley-Terry weights trained on 6,220 EZ2ON/DJMAX charts (`quality_coefficients.py`)
plus optional audio-alignment adjustments (melody direction, repeat consistency, off-audio rate)
to score charts on a 0..100 scale, pinpoint worst 4-bar spans, and pick the best candidate when
multiple candidates exist (e.g. inside fit.py without adding any extra model inference!).
"""

from __future__ import annotations

import math
from typing import Any

from .quality import evaluate as evaluate_audio_quality
from .quality_coefficients import META as QUALITY_META, MODEL as _MODEL
from .quality_features import FEATURE_NAMES, extract_features


def _sigmoid(x: float) -> float:
    if x >= 40.0:
        return 1.0
    if x <= -40.0:
        return 0.0
    return 1.0 / (1.0 + math.exp(-x))


def score_notes(
    notes: list[dict[str, Any]],
    key_mode: str,
    difficulty: str = "HARD",
    analysis: dict[str, Any] | None = None,
    sections: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Return a 0..100 commercial playability score, feature breakdown, and worst 4-bar spans."""
    feats = extract_features(notes, key_mode, difficulty)
    mean = _MODEL["mean"]
    std = _MODEL["std"]
    weights = _MODEL["weights"]
    center = float(_MODEL["center"])
    scale = max(0.25, float(_MODEL["scale"]))

    logit = 0.0
    contributions: dict[str, float] = {}
    for name, x, mu, sd, w in zip(FEATURE_NAMES, feats, mean, std, weights):
        z = (x - mu) / max(1e-4, sd)
        c = z * w
        logit += c
        contributions[name] = round(c, 3)

    # Calibrated 0..100 pattern playability score (commercial charts center ~82..94)
    pattern_score = 100.0 * _sigmoid((logit - center) / scale)

    # Optional audio-alignment delta (-12 .. +8 points) when song analysis is provided
    audio_delta = 0.0
    audio_summary: dict[str, Any] | None = None
    if analysis and (analysis.get("onsets") or sections):
        q = evaluate_audio_quality(notes, analysis, key_mode, difficulty, sections=sections)
        mel = q["melody"].get("share")
        rep = q["repeat"].get("overlap")
        off = q["timing"].get("offAudio")
        if mel is not None:
            audio_delta += (mel - 0.65) * 14.0
        if rep is not None:
            audio_delta += (rep - 0.55) * 10.0
        if off is not None and off > 0.08:
            audio_delta -= min(10.0, (off - 0.08) * 40.0)
        audio_delta = max(-14.0, min(10.0, audio_delta))
        audio_summary = {
            "melody": mel,
            "repeatOverlap": rep,
            "offAudio": off,
            "delta": round(audio_delta, 2),
        }

    total = max(0.0, min(100.0, pattern_score + audio_delta))

    # Flag the worst 4-bar spans (by fast jack/LN-trap density) for targeted inspection/repair
    worst_spans = find_weak_spans(notes, key_mode, difficulty, limit=3)

    return {
        "version": int(QUALITY_META.get("version", 1)),
        "score": round(total, 2),
        "patternScore": round(pattern_score, 2),
        "logit": round(logit, 3),
        **({"audio": audio_summary} if audio_summary else {}),
        "features": {name: round(val, 4) for name, val in zip(FEATURE_NAMES, feats)},
        **({"worstSpans": worst_spans} if worst_spans else {}),
    }


def find_weak_spans(
    notes: list[dict[str, Any]],
    key_mode: str,
    difficulty: str = "HARD",
    span_bars: int = 4,
    limit: int = 3,
) -> list[dict[str, Any]]:
    """Locate 4-bar stretches with the lowest commercial playability score."""
    if len(notes) < 24:
        return []
    span_beats = span_bars * 4.0
    max_beat = max(float(n.get("beat", 0.0)) for n in notes)
    if max_beat < span_beats:
        return []
    mean = _MODEL["mean"]
    std = _MODEL["std"]
    weights = _MODEL["weights"]
    center = float(_MODEL["center"])
    scale = max(0.25, float(_MODEL["scale"]))

    by_span: dict[int, list[dict[str, Any]]] = {}
    for n in notes:
        b = int(float(n.get("beat", 0.0)) // span_beats)
        by_span.setdefault(b, []).append(n)

    scored: list[dict[str, Any]] = []
    for b, sub in sorted(by_span.items()):
        if len(sub) < 12:
            continue
        feats = extract_features(sub, key_mode, difficulty)
        logit = sum(((x - mu) / max(1e-4, sd)) * w for x, mu, sd, w in zip(feats, mean, std, weights))
        sc = 100.0 * _sigmoid((logit - center) / scale)
        scored.append({
            "startBeat": round(b * span_beats, 2),
            "endBeat": round((b + 1) * span_beats, 2),
            "notes": len(sub),
            "score": round(sc, 2),
            "jacks": round(feats[2] * len(sub)),
            "lnTraps": round(feats[3] * len(sub)),
        })
    scored.sort(key=lambda r: r["score"])
    return [r for r in scored[:limit] if r["score"] < 72.0 or r["lnTraps"] > 0 or r["jacks"] >= 2]


def prefer_candidate(
    candidates: list[dict[str, Any]],
    key_mode: str,
    difficulty: str,
    analysis: dict[str, Any] | None = None,
    sections: list[dict[str, Any]] | None = None,
) -> int:
    """Return index of the highest-scoring chart among already-generated valid candidates."""
    if len(candidates) <= 1:
        return 0
    best_i = 0
    best_score = -1.0
    for i, chart in enumerate(candidates):
        res = score_notes(chart["notes"], key_mode, difficulty, analysis=analysis, sections=sections)
        if res["score"] > best_score:
            best_score = res["score"]
            best_i = i
    return best_i


def meta() -> dict[str, Any]:
    return dict(QUALITY_META)
