"""Train compact CPU pattern-sequence and long-note statistics from cleaned EZ2ON/DJMAX clips.

Reads the deduplicated song-split phrase JSONs produced by the EZ2Pattern corpus pipeline
(default: C:/grg-ml/ez2-scale/phrases) and emits only compact statistical tables
(server/rhythm_server/mapper/pattern_coefficients.py). No external chart data is saved.

Split discipline:
- Parameters are counted strictly on split == "train" (5,129 charts) with mirror augmentation
  and equal game/song weighting (EZ2ON 50% / DJMAX 50%).
- Smoothing strength alpha is selected on split == "val" (585 charts).
- Final held-out NLL and top-1 accuracy are reported on split == "test" (506 charts).
"""

from __future__ import annotations

import argparse
import json
import math
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

TICKS_PER_BEAT = 48.0
FAST_MS = 240.0
KEYS = (4, 5, 6, 8)


def _iter_clips(path: Path) -> list[dict[str, Any]]:
    rows = []
    for p in sorted(path.glob("*.json")):
        d = json.loads(p.read_text(encoding="utf-8"))
        if int(d.get("k", 0)) in KEYS and d.get("split") in ("train", "val", "test"):
            rows.append(d)
    return rows


def _clip_instants(clip: list[list[int]], bpm: float) -> list[tuple[float, tuple[int, ...], list[tuple[int, float]]]]:
    """Group clip triples [tick, lane, dur_ticks] into (t_ms, sorted_lanes, [(lane, dur_ms)])."""
    ms_per_tick = 60000.0 / max(40.0, float(bpm)) / TICKS_PER_BEAT
    by_t: dict[int, list[tuple[int, float]]] = defaultdict(list)
    for tick, lane, dur in clip:
        by_t[int(tick)].append((int(lane), float(dur) * ms_per_tick))
    out = []
    for tick in sorted(by_t):
        items = sorted(by_t[tick], key=lambda x: x[0])
        lanes = tuple(l for l, _ in items)
        out.append((float(tick) * ms_per_tick, lanes, items))
    return out


def _mirror_instants(insts: list[tuple[float, tuple[int, ...], list[tuple[int, float]]]], k: int):
    out = []
    for t, lanes, items in insts:
        m_items = sorted(((k - 1 - l, d) for l, d in items), key=lambda x: x[0])
        out.append((t, tuple(l for l, _ in m_items), m_items))
    return out


def _quantile(vals: list[float], q: float) -> float:
    if not vals:
        return 0.0
    s = sorted(vals)
    idx = min(len(s) - 1, max(0, int(round(q * (len(s) - 1)))))
    return float(s[idx])


def fit_corpus(phrases_dir: Path) -> tuple[dict[str, Any], dict[str, Any]]:
    docs = _iter_clips(phrases_dir)
    if not docs:
        raise SystemExit(f"No phrase JSON files found in {phrases_dir}")

    # Song/game balanced weights on train split so no single song or game dominates
    train_docs = [d for d in docs if d["split"] == "train"]
    by_game_k_sid: dict[tuple[str, int, str], int] = Counter(
        (d["game"], int(d["k"]), str(d["sid"])) for d in train_docs
    )
    songs_per_game_k: dict[tuple[str, int], int] = Counter()
    for (g, k, _sid) in by_game_k_sid:
        songs_per_game_k[(g, k)] += 1

    def doc_weight(d: dict[str, Any]) -> float:
        g, k, sid = d["game"], int(d["k"]), str(d["sid"])
        n_charts_for_song = max(1, by_game_k_sid[(g, k, sid)])
        n_songs = max(1, songs_per_game_k[(g, k)])
        # Equal weight per game (0.5 each) divided equally across its unique songs & clips
        return 1000.0 / (n_songs * n_charts_for_song)

    # Counts per key count k
    c1: dict[int, list[list[list[float]]]] = {
        k: [[[0.0] * k for _ in range(k)] for _ in range(2)] for k in KEYS
    }  # [fast][cur][next]
    c2: dict[int, list[list[list[list[float]]]]] = {
        k: [[[[0.0] * k for _ in range(k)] for _ in range(k)] for _ in range(2)] for k in KEYS
    }  # [fast][prev][cur][next]
    chord2: dict[int, dict[tuple[int, int], float]] = {k: defaultdict(float) for k in KEYS}
    chord3: dict[int, dict[tuple[int, int, int], float]] = {k: defaultdict(float) for k in KEYS}

    # Long-note statistics per key count (train only)
    ln_shares: dict[int, list[float]] = {k: [] for k in KEYS}
    ln_beats: dict[int, list[float]] = {k: [] for k in KEYS}
    ln_rel_gaps: dict[int, list[float]] = {k: [] for k in KEYS}
    ln_max_sim: dict[int, list[float]] = {k: [] for k in KEYS}

    for d in train_docs:
        k = int(d["k"])
        bpm = float(d["bpm"])
        w = doc_weight(d)
        beat_ms = 60000.0 / max(40.0, bpm)
        total_notes = 0
        total_holds = 0
        for clip in d.get("clips", []):
            insts = _clip_instants(clip, bpm)
            # Collect LN stats on un-mirrored clip (identical under mirror)
            last_hold_end: dict[int, float] = {}
            active_ends: list[float] = []
            max_sim = 0
            for t, lanes, items in insts:
                active_ends = [e for e in active_ends if e > t + 1.0]
                for l, dur in items:
                    total_notes += 1
                    if l in last_hold_end:
                        gap = t - last_hold_end[l]
                        if 0.0 <= gap <= 1200.0:
                            ln_rel_gaps[k].append(gap)
                        del last_hold_end[l]
                    if dur >= 60.0:
                        total_holds += 1
                        ln_beats[k].append(dur / beat_ms)
                        last_hold_end[l] = t + dur
                        active_ends.append(t + dur)
                if len(active_ends) > max_sim:
                    max_sim = len(active_ends)
            if total_holds:
                ln_max_sim[k].append(float(max_sim))

            # Train transitions on original + horizontally mirrored clip (symmetric ergonomics)
            for seq in (insts, _mirror_instants(insts, k)):
                prev2: int | None = None
                prev1: int | None = None
                prev_t = -1e9
                for t, lanes, _ in seq:
                    dt = t - prev_t
                    fast = 1 if dt <= FAST_MS else 0
                    if len(lanes) == 1:
                        col = lanes[0]
                        if prev1 is not None and dt <= 650.0:
                            c1[k][fast][prev1][col] += w
                            if prev2 is not None:
                                c2[k][fast][prev2][prev1][col] += w
                        prev2 = prev1 if dt <= 650.0 else None
                        prev1 = col
                    else:
                        if len(lanes) == 2:
                            chord2[k][(lanes[0], lanes[1])] += w
                        elif len(lanes) == 3:
                            chord3[k][(lanes[0], lanes[1], lanes[2])] += w
                        prev2 = None
                        prev1 = None
                    prev_t = t
        if total_notes >= 12:
            ln_shares[k].append(total_holds / total_notes)

    def build_tables(alpha1: float, alpha2: float, blend2: float) -> dict[str, Any]:
        tables: dict[str, Any] = {}
        for k in KEYS:
            p1 = []
            for fast in (0, 1):
                mat = []
                for cur in range(k):
                    row = c1[k][fast][cur]
                    tot = sum(row) + alpha1 * k
                    mat.append([(v + alpha1) / tot for v in row])
                p1.append(mat)
            # Store log-odds centered around uniform log(1/k) -> positive means preferred by pro charts!
            u = math.log(1.0 / k)
            log1 = [[[round(math.log(p) - u, 4) for p in row] for row in mat] for mat in p1]
            log2 = []
            for fast in (0, 1):
                cube = []
                for pcol in range(k):
                    mat = []
                    for ccol in range(k):
                        row = c2[k][fast][pcol][ccol]
                        tot = sum(row)
                        # Backoff interpolation toward 1st-order table p1[fast][ccol]
                        w2 = tot / (tot + alpha2) if tot > 0 else 0.0
                        eff = blend2 * w2
                        probs = [
                            eff * (row[n] / tot if tot > 0 else 1.0 / k) + (1.0 - eff) * p1[fast][ccol][n]
                            for n in range(k)
                        ]
                        mat.append([round(math.log(max(1e-6, p)) - u, 4) for p in probs])
                    cube.append(mat)
                log2.append(cube)

            # Chord shape centered log-odds
            c2_pairs = [(a, b) for a in range(k) for b in range(a + 1, k)]
            tot2 = sum(chord2[k].values()) + 2.0 * len(c2_pairs)
            u2 = math.log(1.0 / max(1, len(c2_pairs)))
            ch2_log = {
                f"{a},{b}": round(math.log((chord2[k].get((a, b), 0.0) + 2.0) / tot2) - u2, 4)
                for a, b in c2_pairs
            }
            c3_triples = [(a, b, c) for a in range(k) for b in range(a + 1, k) for c in range(b + 1, k)]
            tot3 = sum(chord3[k].values()) + 2.0 * len(c3_triples)
            u3 = math.log(1.0 / max(1, len(c3_triples)))
            ch3_log = {
                f"{a},{b},{c}": round(math.log((chord3[k].get((a, b, c), 0.0) + 2.0) / tot3) - u3, 4)
                for a, b, c in c3_triples
            }
            tables[str(k)] = {
                "order1": log1,
                "order2": log2,
                "chord2": ch2_log,
                "chord3": ch3_log,
                "ln": {
                    "shareP50": round(_quantile(ln_shares[k], 0.50), 4),
                    "shareP90": round(_quantile(ln_shares[k], 0.90), 4),
                    "shareP95": round(_quantile(ln_shares[k], 0.95), 4),
                    "beatsP10": round(_quantile(ln_beats[k], 0.10), 3),
                    "beatsP50": round(_quantile(ln_beats[k], 0.50), 3),
                    "beatsP90": round(_quantile(ln_beats[k], 0.90), 3),
                    "releaseGapP05Ms": round(_quantile(ln_rel_gaps[k], 0.05), 1),
                    "releaseGapP10Ms": round(_quantile(ln_rel_gaps[k], 0.10), 1),
                    "releaseGapP25Ms": round(_quantile(ln_rel_gaps[k], 0.25), 1),
                    "releaseGapP50Ms": round(_quantile(ln_rel_gaps[k], 0.50), 1),
                    "maxSimP95": round(_quantile(ln_max_sim[k], 0.95), 1),
                },
            }
        return tables

    def eval_split(tables: dict[str, Any], split: str) -> dict[str, Any]:
        nll = 0.0
        hits = 0
        total = 0
        by_k: dict[int, list[float]] = {k: [0.0, 0.0, 0.0] for k in KEYS}  # nll, hits, total
        for d in docs:
            if d["split"] != split:
                continue
            k = int(d["k"])
            bpm = float(d["bpm"])
            t = tables[str(k)]
            o1, o2 = t["order1"], t["order2"]
            u = math.log(1.0 / k)
            for clip in d.get("clips", []):
                insts = _clip_instants(clip, bpm)
                prev2: int | None = None
                prev1: int | None = None
                prev_t = -1e9
                for ts, lanes, _ in insts:
                    dt = ts - prev_t
                    fast = 1 if dt <= FAST_MS else 0
                    if len(lanes) == 1:
                        col = lanes[0]
                        if prev1 is not None and dt <= 650.0:
                            row = o2[fast][prev2][prev1] if prev2 is not None else o1[fast][prev1]
                            # Convert log-odds back to exact normalized log-prob
                            logp = [v + u for v in row]
                            m = max(logp)
                            z = m + math.log(sum(math.exp(v - m) for v in logp))
                            lp = logp[col] - z
                            nll -= lp
                            pred = max(range(k), key=lambda c: logp[c])
                            ok = 1 if pred == col else 0
                            hits += ok
                            total += 1
                            by_k[k][0] -= lp
                            by_k[k][1] += ok
                            by_k[k][2] += 1
                        prev2 = prev1 if dt <= 650.0 else None
                        prev1 = col
                    else:
                        prev2 = None
                        prev1 = None
                    prev_t = ts
        return {
            "total": total,
            "nll": round(nll / max(1, total), 4),
            "top1": round(hits / max(1, total), 4),
            "byK": {
                str(k): {
                    "total": int(v[2]),
                    "nll": round(v[0] / max(1.0, v[2]), 4),
                    "top1": round(v[1] / max(1.0, v[2]), 4),
                }
                for k, v in by_k.items()
            },
        }

    # Select smoothing on val split
    best_cfg = None
    best_val = None
    best_tables = None
    for alpha1 in (0.5, 2.0, 5.0):
        for alpha2 in (15.0, 40.0, 100.0):
            for blend2 in (0.75, 0.90, 1.0):
                tbl = build_tables(alpha1, alpha2, blend2)
                ev = eval_split(tbl, "val")
                if best_val is None or ev["nll"] < best_val["nll"]:
                    best_val = ev
                    best_cfg = {"alpha1": alpha1, "alpha2": alpha2, "blend2": blend2}
                    best_tables = tbl

    assert best_tables is not None and best_cfg is not None and best_val is not None
    test_ev = eval_split(best_tables, "test")
    meta = {
        "version": 1,
        "trainCharts": len(train_docs),
        "valCharts": sum(1 for d in docs if d["split"] == "val"),
        "testCharts": sum(1 for d in docs if d["split"] == "test"),
        "hyper": best_cfg,
        "val": best_val,
        "test": test_ev,
    }
    return best_tables, meta


def write_module(out_path: Path, tables: dict[str, Any], meta: dict[str, Any]) -> None:
    lines = [
        '"""Compact EZ2ON/DJMAX pattern-sequence & long-note priors (CPU-trained, no raw charts).',
        "",
        "Generated by scripts/fit_pattern_model.py from deduplicated song-split EZ2Pattern clips.",
        '"""',
        "",
        "from __future__ import annotations",
        "",
        f"META = {json.dumps(meta, ensure_ascii=False, sort_keys=True)}",
        "",
        f"TABLES = {json.dumps(tables, ensure_ascii=False, separators=(',', ':'), sort_keys=True)}",
        "",
    ]
    out_path.write_text("\n".join(lines), encoding="utf-8")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--phrases", type=Path, default=Path(r"C:\grg-ml\ez2-scale\phrases"))
    ap.add_argument("--out", type=Path, default=Path("server/rhythm_server/mapper/pattern_coefficients.py"))
    args = ap.parse_args()
    tables, meta = fit_corpus(args.phrases)
    write_module(args.out, tables, meta)
    print("Wrote", args.out, "size=", args.out.stat().st_size, "bytes")
    print("META:", json.dumps(meta, indent=2))
    for k in KEYS:
        print(f"  {k}K LN priors:", tables[str(k)]["ln"])


if __name__ == "__main__":
    main()
