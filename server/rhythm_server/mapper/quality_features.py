"""Fast (<3ms) 16-feature commercial playability & pattern extractor for charts and spans."""

from __future__ import annotations

import math
from typing import Any

from ..chart.lanes import lane_infos
from ..config import difficulty_config
from .pattern_model import FAST_MS, prior_for

WEAK_FINGER_PAIRS = ({2, 3}, {3, 4})

FEATURE_NAMES: tuple[str, ...] = (
    "pattern_log_odds",
    "chord_log_odds",
    "jack_rate",
    "ln_trap_rate",
    "fast_repeat_rate",
    "hand_skew",
    "lane_min_over_even",
    "lane_entropy_norm",
    "alternation",
    "same_hand_leaps",
    "wide_leaps",
    "weak_trill_rate",
    "stair_rate",
    "hold_share_excess",
    "short_hold_rate",
    "burst_density_cv",
)


def extract_features(notes: list[dict[str, Any]], key_mode: str, difficulty: str = "HARD") -> list[float]:
    """Extract the 16-dimensional playability feature vector from a chart's key notes."""
    lanes = lane_infos(key_mode)
    key_lanes = [l for l in lanes if l.kind == "key"]
    k = len(key_lanes)
    if k < 2 or not notes:
        return [0.0] * len(FEATURE_NAMES)

    lane_to_col = {l.index: i for i, l in enumerate(key_lanes)}
    col_hand = [l.hand for l in key_lanes]
    col_finger = [l.finger for l in key_lanes]
    prior = prior_for(k)
    min_jack = float((difficulty_config()["presets"].get(difficulty) or {}).get("minJackMs", 95.0))

    key_notes = [n for n in notes if int(n["lane"]) in lane_to_col]
    n_total = len(key_notes)
    if n_total == 0:
        return [0.0] * len(FEATURE_NAMES)
    key_notes.sort(key=lambda n: (float(n["t"]), int(n["lane"])))

    # Per-lane counts, hands, jacks, LN release traps, holds
    col_counts = [0] * k
    l_cnt = r_cnt = 0.0
    last_end = [-1e9] * k
    last_was_hold = [False] * k
    jacks = 0
    ln_traps = 0
    n_holds = 0
    short_holds = 0
    by_t: list[tuple[float, list[int]]] = []
    bar_counts: dict[int, int] = {}

    for n in key_notes:
        c = lane_to_col[int(n["lane"])]
        t = float(n["t"])
        is_hold = n.get("type") == "hold"
        end_t = float(n.get("endT", t)) if is_hold else t

        col_counts[c] += 1
        h = col_hand[c]
        if h == "L":
            l_cnt += 1.0
        elif h == "R":
            r_cnt += 1.0
        else:
            l_cnt += 0.5
            r_cnt += 0.5

        gap = t - last_end[c]
        if gap < min_jack:
            jacks += 1
            if last_was_hold[c]:
                ln_traps += 1
        last_end[c] = end_t
        last_was_hold[c] = is_hold

        if is_hold:
            n_holds += 1
            dur_b = float(n.get("endBeat", n.get("beat", 0.0))) - float(n.get("beat", 0.0))
            if dur_b < 0.25 or (end_t - t) < 110.0:
                short_holds += 1

        if by_t and abs(t - by_t[-1][0]) < 0.2:
            by_t[-1][1].append(c)
        else:
            by_t.append((t, [c]))

        bar_idx = int(float(n.get("beat", t / 500.0)) // 4.0)
        bar_counts[bar_idx] = bar_counts.get(bar_idx, 0) + 1

    # Single-note transitions, chord shapes, stairs, leaps, alternation, weak trills
    pat_sum = 0.0
    pat_n = 0
    chord_sum = 0.0
    chord_n = 0
    fast_repeats = 0
    fast_moves = 0
    alt_moves = 0
    alt_hits = 0
    sh_leaps = 0
    wide_leaps = 0
    weak_trills = 0
    stair_steps = 0

    prev2: int | None = None
    prev1: int | None = None
    prev_cols: set[int] = set()
    prev_t = -1e9
    wide_thresh = 3 if k <= 5 else 4

    for t, cols in by_t:
        dt = t - prev_t
        fast = dt <= FAST_MS
        cols_set = set(cols)
        if fast and prev_cols:
            fast_repeats += len(cols_set & prev_cols)
        if len(cols) == 1:
            c = cols[0]
            if prev1 is not None and dt <= 650.0:
                pat_sum += prior.single_log_odds(prev2, prev1, c, fast)
                pat_n += 1
                d = abs(c - prev1)
                if dt <= 400.0 and d == 1:
                    stair_steps += 1
                if dt <= 265.0:
                    fast_moves += 1
                    h0, h1 = col_hand[prev1], col_hand[c]
                    if dt <= 210.0:
                        alt_moves += 1
                        if h0 != h1:
                            alt_hits += 1
                    if h0 == h1 and h0 in ("L", "R"):
                        if d >= 2:
                            sh_leaps += 1
                        if d == 1 and prev2 == c and {col_finger[prev1], col_finger[c]} in WEAK_FINGER_PAIRS:
                            weak_trills += 1
                    if d >= wide_thresh:
                        wide_leaps += 1
            prev2 = prev1 if dt <= 650.0 else None
            prev1 = c
        else:
            if len(cols) in (2, 3):
                chord_sum += prior.chord_log_odds(tuple(sorted(cols)))
                chord_n += 1
            prev2 = None
            prev1 = None
        prev_cols = cols_set
        prev_t = t

    shares = [c / n_total for c in col_counts]
    min_over_even = min(shares) * k
    ent = -sum(s * math.log(s) for s in shares if s > 0.0) / math.log(k)
    hand_skew = abs(l_cnt - r_cnt) / max(1.0, l_cnt + r_cnt)

    hold_share = n_holds / n_total
    ln_p90 = float(prior.ln.get("shareP90", 0.125))
    hold_excess = max(0.0, hold_share - ln_p90) / max(0.1, 1.0 - ln_p90)

    bvals = list(bar_counts.values())
    if len(bvals) >= 3:
        mu = sum(bvals) / len(bvals)
        sd = math.sqrt(sum((v - mu) ** 2 for v in bvals) / len(bvals))
        burst_cv = min(2.0, sd / max(1.0, mu))
    else:
        burst_cv = 0.0

    return [
        pat_sum / pat_n if pat_n else 0.0,
        chord_sum / chord_n if chord_n else 0.0,
        jacks / n_total,
        ln_traps / n_total,
        fast_repeats / n_total,
        hand_skew,
        min_over_even,
        ent,
        alt_hits / alt_moves if alt_moves else 0.5,
        sh_leaps / max(1, fast_moves),
        wide_leaps / max(1, fast_moves),
        weak_trills / max(1, n_total) * 100.0,
        stair_steps / max(1, pat_n),
        hold_excess,
        short_holds / max(1, n_holds) if n_holds else 0.0,
        burst_cv,
    ]
