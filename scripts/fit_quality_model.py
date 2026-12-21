"""Train a compact CPU pairwise chart quality preference model from 6,220 EZ2ON/DJMAX charts.

Learns an L2-regularized Bradley-Terry linear preference scorer over 16 ergonomic, pattern,
hand-balance, jack, and long-note features (server/rhythm_server/mapper/quality_coefficients.py).
Strictly respects the song-grouped train/val/test split (5,129 / 585 / 506 charts) and stores
zero raw external chart data.
"""

from __future__ import annotations

import argparse
import json
import math
import random
import sys
from pathlib import Path
from typing import Any

import numpy as np
from scipy.optimize import minimize

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))

from rhythm_server.mapper.quality_features import FEATURE_NAMES, extract_features

TICKS_PER_BEAT = 48.0
KEYS = (4, 5, 6, 8)
MODE_BY_K = {4: "4K", 5: "5K", 6: "6K", 8: "8K"}
CORRUPTIONS = ("scramble", "collapse", "jacks", "ln_surge", "ln_bloat", "leaps", "partial_noise", "density_drop")

# Physically indisputable sign constraints prevent collinear sign flips under L-BFGS-B.
FEATURE_BOUNDS = [
    (0.0, None),   # pattern_log_odds
    (0.0, None),   # chord_log_odds
    (None, 0.0),   # jack_rate
    (None, 0.0),   # ln_trap_rate
    (None, 0.0),   # fast_repeat_rate
    (None, 0.0),   # hand_skew
    (0.0, None),   # lane_min_over_even
    (0.0, None),   # lane_entropy_norm
    (0.0, None),   # alternation
    (None, 0.0),   # same_hand_leaps
    (None, 0.0),   # wide_leaps
    (None, 0.0),   # weak_trill_rate
    (0.0, None),   # stair_rate
    (None, 0.0),   # hold_share_excess
    (None, 0.0),   # short_hold_rate
    (None, 0.0),   # burst_density_cv
]


def _doc_to_notes(doc: dict[str, Any]) -> list[dict[str, Any]]:
    bpm = max(40.0, float(doc["bpm"]))
    ms_per_tick = 60000.0 / bpm / TICKS_PER_BEAT
    out: list[dict[str, Any]] = []
    # Lay the chart's clips back-to-back with a clean 1-bar separator so cross-clip jumps don't create fake jacks.
    offset_ticks = 0
    for clip in doc.get("clips", []):
        if not clip:
            continue
        max_end = 0
        for tick, lane, dur in clip:
            t_tick = offset_ticks + int(tick)
            t_ms = t_tick * ms_per_tick
            dur_t = int(dur)
            if dur_t > 0 and dur_t * ms_per_tick >= 60.0:
                end_t = (t_tick + dur_t) * ms_per_tick
                out.append({
                    "t": t_ms,
                    "beat": t_tick / TICKS_PER_BEAT,
                    "lane": int(lane),
                    "type": "hold",
                    "endT": end_t,
                    "endBeat": (t_tick + dur_t) / TICKS_PER_BEAT,
                })
                max_end = max(max_end, int(tick) + dur_t)
            else:
                out.append({
                    "t": t_ms,
                    "beat": t_tick / TICKS_PER_BEAT,
                    "lane": int(lane),
                    "type": "tap",
                })
                max_end = max(max_end, int(tick))
        offset_ticks += max(384, max_end + 192)
    out.sort(key=lambda n: (n["t"], n["lane"]))
    return out


def _degrade(notes: list[dict[str, Any]], k: int, kind: str, rng: random.Random) -> list[dict[str, Any]]:
    out = [dict(n) for n in notes]
    if not out:
        return out
    by_t: dict[float, list[int]] = {}
    for i, n in enumerate(out):
        by_t.setdefault(round(n["t"], 2), []).append(i)
    times = sorted(by_t)

    if kind == "scramble":
        active_end = [-1e9] * k
        for t in times:
            idxs = by_t[t]
            free = [c for c in range(k) if t > active_end[c] + 1.5]
            if len(free) < len(idxs):
                continue
            chosen = rng.sample(free, len(idxs))
            for i, c in zip(idxs, chosen):
                out[i]["lane"] = c
                if out[i]["type"] == "hold":
                    active_end[c] = out[i]["endT"]
    elif kind == "collapse":
        # Starve outer right lane(s) & push density to left half (mirrors 6K/8K Mapperatorinator collapse)
        keep_n = max(2, k - (2 if k >= 6 else 1))
        pool = list(range(keep_n))
        active_end = [-1e9] * k
        for t in times:
            idxs = by_t[t]
            free = [c for c in pool if t > active_end[c] + 1.5]
            if len(free) < len(idxs):
                free = [c for c in range(k) if t > active_end[c] + 1.5]
            if len(free) < len(idxs):
                continue
            chosen = rng.sample(free, len(idxs))
            for i, c in zip(idxs, chosen):
                out[i]["lane"] = c
                if out[i]["type"] == "hold":
                    active_end[c] = out[i]["endT"]
    elif kind == "jacks":
        # Force unintentional fast same-lane re-presses on ~25% of single notes
        prev_lane = None
        prev_end = -1e9
        for t in times:
            idxs = by_t[t]
            if len(idxs) == 1:
                i = idxs[0]
                if prev_lane is not None and 25.0 <= t - prev_end <= 140.0 and rng.random() < 0.55:
                    out[i]["lane"] = prev_lane
                prev_lane = out[i]["lane"]
                prev_end = out[i].get("endT", t) if out[i]["type"] == "hold" else t
            else:
                prev_lane = None
    elif kind == "ln_surge":
        # Convert ~55% of taps into extended holds that crowd the next note on the same lane (mirrors 4K+FX 79% LN bug!)
        by_lane: dict[int, list[int]] = {}
        for i, n in enumerate(out):
            by_lane.setdefault(n["lane"], []).append(i)
        for lane, idxs in by_lane.items():
            for pos, i in enumerate(idxs):
                if out[i]["type"] != "tap" or rng.random() > 0.60:
                    continue
                t = out[i]["t"]
                nxt_t = out[idxs[pos + 1]]["t"] if pos + 1 < len(idxs) else t + 600.0
                if nxt_t - t >= 120.0:
                    # End just 30..65ms before next note on the same lane -> LN release trap!
                    end_t = max(t + 75.0, nxt_t - rng.uniform(25.0, 65.0))
                    dt_b = (end_t - t) / 500.0
                    out[i]["type"] = "hold"
                    out[i]["endT"] = end_t
                    out[i]["endBeat"] = out[i]["beat"] + dt_b
    elif kind == "ln_bloat":
        # Cleanly-gapped excessive hold saturation (55-75% LN without release traps)
        by_lane: dict[int, list[int]] = {}
        for i, n in enumerate(out):
            by_lane.setdefault(n["lane"], []).append(i)
        for lane, idxs in by_lane.items():
            for pos, i in enumerate(idxs):
                if out[i]["type"] != "tap" or rng.random() > 0.65:
                    continue
                t = out[i]["t"]
                nxt_t = out[idxs[pos + 1]]["t"] if pos + 1 < len(idxs) else t + 700.0
                if nxt_t - t >= 220.0:
                    end_t = min(t + 450.0, nxt_t - 130.0)
                    out[i]["type"] = "hold"
                    out[i]["endT"] = end_t
                    out[i]["endBeat"] = out[i]["beat"] + (end_t - t) / 500.0
    elif kind == "density_drop":
        # Unmotivated abrupt bar-to-bar density collapse (drops 75% of notes in odd 4-bar blocks)
        kept = [n for n in out if (int(n["beat"] // 16.0) % 2 == 0) or rng.random() < 0.25]
        if len(kept) >= 16:
            out = kept
    elif kind == "leaps":
        # Push single notes into awkward wide leaps / same-hand jumps
        prev_c = None
        active_end = [-1e9] * k
        for t in times:
            idxs = by_t[t]
            if len(idxs) == 1:
                i = idxs[0]
                free = [c for c in range(k) if t > active_end[c] + 1.5]
                if prev_c is not None and free and rng.random() < 0.65:
                    far = sorted(free, key=lambda c: -abs(c - prev_c))
                    c = far[0]
                    out[i]["lane"] = c
                else:
                    c = out[i]["lane"] if out[i]["lane"] in free else (free[0] if free else out[i]["lane"])
                    out[i]["lane"] = c
                prev_c = c
                if out[i]["type"] == "hold":
                    active_end[c] = out[i]["endT"]
            else:
                for i in idxs:
                    if out[i]["type"] == "hold":
                        active_end[out[i]["lane"]] = out[i]["endT"]
                prev_c = None
    elif kind == "partial_noise":
        # Subtle 30% lane jitter — trains fine-grained discrimination
        active_end = [-1e9] * k
        for t in times:
            idxs = by_t[t]
            if rng.random() < 0.30:
                free = [c for c in range(k) if t > active_end[c] + 1.5]
                if len(free) >= len(idxs):
                    chosen = rng.sample(free, len(idxs))
                    for i, c in zip(idxs, chosen):
                        out[i]["lane"] = c
            for i in idxs:
                if out[i]["type"] == "hold":
                    active_end[out[i]["lane"]] = out[i]["endT"]
    out.sort(key=lambda n: (n["t"], n["lane"]))
    return out


def build_pairs(phrases_dir: Path) -> dict[str, tuple[np.ndarray, np.ndarray, list[str]]]:
    rng = random.Random(20261217)
    splits: dict[str, tuple[list[np.ndarray], list[np.ndarray], list[str]]] = {
        s: ([], [], []) for s in ("train", "val", "test")
    }
    for p in sorted(phrases_dir.glob("*.json")):
        d = json.loads(p.read_text(encoding="utf-8"))
        k = int(d.get("k", 0))
        sp = d.get("split")
        if k not in KEYS or sp not in splits:
            continue
        notes = _doc_to_notes(d)
        if len(notes) < 24:
            continue
        mode = MODE_BY_K[k]
        f_pos = np.asarray(extract_features(notes, mode, "HARD"), dtype=np.float64)
        # Generate 2 degradations per train chart (all 6 on val/test for clean per-type evaluation)
        kinds = rng.sample(CORRUPTIONS, 2) if sp == "train" else list(CORRUPTIONS)
        pos_l, neg_l, kind_l = splits[sp]
        for kind in kinds:
            bad = _degrade(notes, k, kind, rng)
            f_neg = np.asarray(extract_features(bad, mode, "HARD"), dtype=np.float64)
            pos_l.append(f_pos)
            neg_l.append(f_neg)
            kind_l.append(kind)
    return {
        sp: (np.vstack(p), np.vstack(n), ks)
        for sp, (p, n, ks) in splits.items()
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--phrases", type=Path, default=Path(r"C:\grg-ml\ez2-scale\phrases"))
    ap.add_argument("--out", type=Path, default=Path("server/rhythm_server/mapper/quality_coefficients.py"))
    args = ap.parse_args()

    data = build_pairs(args.phrases)
    x_tr_p, x_tr_n, _ = data["train"]
    x_va_p, x_va_n, _ = data["val"]
    x_te_p, x_te_n, k_te = data["test"]

    # Standardize using training positives + negatives
    all_tr = np.vstack([x_tr_p, x_tr_n])
    mean = all_tr.mean(axis=0)
    std = np.maximum(all_tr.std(axis=0), 1e-4)

    d_tr = (x_tr_p - x_tr_n) / std
    d_va = (x_va_p - x_va_n) / std
    d_te = (x_te_p - x_te_n) / std

    def fit_l2(reg: float) -> np.ndarray:
        def loss_and_grad(w: np.ndarray) -> tuple[float, np.ndarray]:
            z = d_tr @ w
            # Numerically stable log(1 + exp(-z))
            loss = float(np.mean(np.logaddexp(0.0, -z)) + 0.5 * reg * np.dot(w, w))
            sig = 1.0 / (1.0 + np.exp(np.clip(z, -40.0, 40.0)))
            grad = -(d_tr.T @ sig) / len(d_tr) + reg * w
            return loss, grad

        res = minimize(loss_and_grad, np.zeros(d_tr.shape[1]), jac=True, method="L-BFGS-B", bounds=FEATURE_BOUNDS)
        return res.x

    best_reg = 0.01
    best_va_loss = float("inf")
    best_w = np.zeros(d_tr.shape[1])
    for reg in (1e-4, 1e-3, 5e-3, 2e-2, 0.1, 0.5):
        w = fit_l2(reg)
        va_loss = float(np.mean(np.logaddexp(0.0, -(d_va @ w))))
        if va_loss < best_va_loss:
            best_va_loss = va_loss
            best_reg = reg
            best_w = w

    # Calibrate score mapping on training positives so typical commercial charts land ~82..94
    pos_logits = ((x_tr_p - mean) / std) @ best_w
    neg_logits = ((x_tr_n - mean) / std) @ best_w
    center = float(np.median(0.5 * (pos_logits + neg_logits)))
    scale = float(max(0.5, np.percentile(pos_logits, 85) - np.percentile(neg_logits, 15))) * 0.45

    va_acc = float(np.mean((d_va @ best_w) > 0.0))
    te_scores = d_te @ best_w
    te_acc = float(np.mean(te_scores > 0.0))
    by_kind = {}
    for kind in CORRUPTIONS:
        mask = np.array([k == kind for k in k_te])
        by_kind[kind] = round(float(np.mean(te_scores[mask] > 0.0)), 4)

    meta = {
        "version": 1,
        "trainPairs": int(len(d_tr)),
        "valPairs": int(len(d_va)),
        "testPairs": int(len(d_te)),
        "reg": best_reg,
        "valAcc": round(va_acc, 4),
        "testAcc": round(te_acc, 4),
        "testByKind": by_kind,
        "posMedianLogit": round(float(np.median(pos_logits)), 4),
        "negMedianLogit": round(float(np.median(neg_logits)), 4),
    }
    payload = {
        "features": list(FEATURE_NAMES),
        "mean": [round(float(v), 6) for v in mean],
        "std": [round(float(v), 6) for v in std],
        "weights": [round(float(v), 6) for v in best_w],
        "center": round(center, 6),
        "scale": round(scale, 6),
    }

    lines = [
        '"""Compact CPU-trained commercial chart quality preference weights (no raw charts).',
        "",
        "Generated by scripts/fit_quality_model.py from song-split EZ2ON/DJMAX charts.",
        '"""',
        "",
        "from __future__ import annotations",
        "",
        f"META = {json.dumps(meta, ensure_ascii=False, sort_keys=True)}",
        "",
        f"MODEL = {json.dumps(payload, ensure_ascii=False, sort_keys=True)}",
        "",
    ]
    args.out.write_text("\n".join(lines), encoding="utf-8")
    print("Wrote", args.out, "size=", args.out.stat().st_size, "bytes")
    print("META:", json.dumps(meta, indent=2))
    print("WEIGHTS:")
    for name, w in zip(FEATURE_NAMES, best_w):
        print(f"  {name:22s}: {w:+.4f}")


if __name__ == "__main__":
    main()
