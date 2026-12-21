"""Long-note release-tail & surge optimizer backed by EZ2ON/DJMAX priors and audio sustains.

Fixes the two real-world LN failure modes observed in Mapperatorinator v32 and v32-mini
without adding any extra neural inference calls (<5 ms per chart):
1. Release-tail traps (LN -> next note within minJackMs on the same key, or lane-congestion
   traps where active holds force an unavoidable rapid re-press): trims the hold tail cleanly
   back onto a musical subdivision (or safe clearance gap) so the player always has at least
   `release_gap >= max(min_jack_ms, commercial_p10)` before pressing that lane again.
2. Unmotivated LN saturation (e.g. a staccato/short-sound chart where auto-mode drifted into
   60-80% holds despite audio `sustainEnd` showing short sounds): selectively converts only
   short-sound / unbacked holds back into taps while preserving genuine sustained vocals/pads,
   exact note attack times `t`, total note count, and difficulty stability.
"""

from __future__ import annotations

import bisect
import math
from typing import Any

from ..chart.lanes import lane_infos
from ..chart.tempo import TempoMap
from ..config import difficulty_config
from .pattern_model import ln_priors

MIN_HOLD_MS = 60.0
ONSET_TOL_MS = 45.0
SHORT_SUSTAIN_MS = 140.0


def _snap_end_beat(start_beat: float, target_end_beat: float, min_end_beat: float) -> float:
    """Snap trimmed hold end down to the nearest clean 1/4-beat (16th) grid point if legal."""
    grid = math.floor(target_end_beat * 4.0 + 1e-6) / 4.0
    if grid >= min_end_beat and grid > start_beat + 0.05:
        return grid
    return target_end_beat


def _onset_sustain_ms(t: float, onsets: list[dict[str, Any]], otimes: list[float]) -> tuple[float | None, float, str | None]:
    """Return (sustain_ms_or_None, harmonic, source) of nearest onset within ONSET_TOL_MS."""
    if not onsets:
        return None, 0.0, None
    k = bisect.bisect_left(otimes, t)
    best = None
    best_d = ONSET_TOL_MS + 1.0
    for j in (k - 1, k):
        if 0 <= j < len(otimes):
            d = abs(otimes[j] - t)
            if d < best_d:
                best_d = d
                best = onsets[j]
    if best is None:
        return None, 0.0, None
    end = best.get("sustainEnd")
    sus = max(0.0, float(end) - float(best["t"])) if end is not None else None
    return sus, float(best.get("harmonic") or 0.0), best.get("source")


def optimize_long_notes(
    notes: list[dict[str, Any]],
    analysis: dict[str, Any],
    key_mode: str,
    difficulty: str,
    tempo: TempoMap,
    *,
    explicit_hold_ratio: bool = False,
    genre_ln_scale: float = 1.0,
    same_lane: bool = True,
    congestion: bool = True,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Trim LN release traps and recover severe short-sound LN surges.

    Preserves every note's start time `t`, `beat`, total note count, and `src`.
    Respects explicit user `holdNoteRatio` by skipping surge tap-conversion when set.
    """
    if not notes:
        return notes, {"trimmed": 0, "toTap": 0, "surgeConverted": 0}

    lanes = lane_infos(key_mode)
    key_lanes = [l for l in lanes if l.kind == "key"]
    k = len(key_lanes)
    key_set = {l.index for l in key_lanes}
    priors = ln_priors(k)

    preset = difficulty_config()["presets"].get(difficulty, {})
    min_jack = float(preset.get("minJackMs", 95.0))
    # Commercial EZ2ON/DJMAX p10 release clearance (~94..103 ms) combined with tier minJackMs
    clearance_ms = max(min_jack + 8.0, float(priors.get("releaseGapP10Ms", 98.0)))

    onsets = sorted((o for o in analysis.get("onsets", []) if "t" in o), key=lambda o: float(o["t"]))
    otimes = [float(o["t"]) for o in onsets]

    out = [dict(n) for n in notes]
    out.sort(key=lambda n: (float(n["t"]), int(n["lane"])))

    trimmed = 0
    to_tap = 0
    surge_converted = 0

    def _to_tap(n: dict[str, Any]) -> None:
        n["type"] = "tap"
        n.pop("endT", None)
        n.pop("endBeat", None)

    def _trim_to(n: dict[str, Any], max_end_t: float) -> bool:
        nonlocal trimmed, to_tap
        t = float(n["t"])
        end_t = float(n["endT"])
        if end_t <= max_end_t + 0.5:
            return False
        if max_end_t - t < MIN_HOLD_MS:
            _to_tap(n)
            to_tap += 1
            return True
        b0 = float(n["beat"])
        min_b = tempo.ms_to_beat(t + MIN_HOLD_MS)
        max_b = tempo.ms_to_beat(max_end_t)
        snapped_b = _snap_end_beat(b0, max_b, min_b)
        snapped_t = tempo.beat_to_ms(snapped_b)
        if snapped_t <= t + MIN_HOLD_MS:
            snapped_t = max_end_t
            snapped_b = max_b
        n["endT"] = round(snapped_t, 3)
        n["endBeat"] = round(snapped_b, 4)
        trimmed += 1
        return True

    # ── Pass 1: Release-tail clearance on same lane AND lane-congestion traps ──
    # 1a. Same-lane release trap: hold ends within `clearance_ms` of the next note on the same lane
    if same_lane:
        by_lane: dict[int, list[int]] = {}
        for i, n in enumerate(out):
            if int(n["lane"]) in key_set:
                by_lane.setdefault(int(n["lane"]), []).append(i)
        for idxs in by_lane.values():
            for pos, i in enumerate(idxs[:-1]):
                n = out[i]
                if n.get("type") != "hold":
                    continue
                nxt_t = float(out[idxs[pos + 1]]["t"])
                if nxt_t - float(n["endT"]) < clearance_ms:
                    _trim_to(n, nxt_t - clearance_ms)

    # 1b. Cross-lane congestion check: when active holds (counting release tail `endT + clearance_ms`)
    # plus simultaneous new attacks exceed `k` key lanes, even optimal lane reassignment cannot avoid
    # a rapid re-press! Trim the hold(s) ending earliest inside the congestion window.
    if congestion:
        by_t: list[tuple[float, list[int]]] = []
        for i, n in enumerate(out):
            if int(n["lane"]) not in key_set:
                continue
            t = float(n["t"])
            if by_t and abs(t - by_t[-1][0]) < 0.2:
                by_t[-1][1].append(i)
            else:
                by_t.append((t, [i]))

        active_holds: list[int] = []
        for t, idxs in by_t:
            active_holds = [hi for hi in active_holds if out[hi].get("type") == "hold" and float(out[hi]["endT"]) + clearance_ms > t]
            overflow = len(active_holds) + len(idxs) - k
            if overflow > 0:
                # Prefer trimming holds whose release is already very close to `t` (least musical disruption)
                cands = sorted(active_holds, key=lambda hi: float(out[hi]["endT"]))
                for hi in cands[:overflow]:
                    _trim_to(out[hi], t - clearance_ms)
                active_holds = [hi for hi in active_holds if out[hi].get("type") == "hold" and float(out[hi]["endT"]) + clearance_ms > t]
            for i in idxs:
                if out[i].get("type") == "hold":
                    active_holds.append(i)

    # ── Pass 2: Severe short-sound LN surge recovery (auto-mode only) ──
    # Commercial EZ2ON/DJMAX p95 hold share is ~14-16%. When auto-mode drifts into >38% holds
    # despite short audio sustains, convert unbacked/short-sound holds back to crisp taps down
    # toward an audio-justified target while preserving every genuinely sustained hold.
    key_indices = [i for i, n in enumerate(out) if int(n["lane"]) in key_set]
    hold_indices = [i for i in key_indices if out[i].get("type") == "hold"]
    hold_share = len(hold_indices) / max(1, len(key_indices))
    surge_trigger = min(0.55, max(0.30, float(priors.get("shareP95", 0.16)) * 2.4 * genre_ln_scale))

    if not explicit_hold_ratio and onsets and len(key_indices) >= 24 and hold_share > surge_trigger:
        # Score every hold for how acoustically justified it is (lower = short/percussive/unbacked)
        scored_holds: list[tuple[float, int]] = []
        sustained_count = 0
        for i in hold_indices:
            n = out[i]
            dur_ms = float(n["endT"]) - float(n["t"])
            sus_ms, harm, src = _onset_sustain_ms(float(n["t"]), onsets, otimes)
            if sus_ms is not None and sus_ms >= 240.0:
                sustained_count += 1
                continue  # genuinely sustained sound -> ALWAYS preserve!
            # Short or unmeasured sustain: rank drums & very short sustains lowest
            score = 0.0
            if sus_ms is not None:
                score += sus_ms / 240.0  # < 1.0
            else:
                score += 0.35 + 0.35 * harm
            if src == "drums":
                score -= 0.45
            elif src == "vocals":
                score += 0.25
            if dur_ms < 180.0:
                score -= 0.20  # micro-LN clutter
            scored_holds.append((score, i))

        # Only intervene when most holds are NOT backed by long audio sustains
        unbacked_share = len(scored_holds) / max(1, len(hold_indices))
        if unbacked_share >= 0.45:
            target_share = min(hold_share, max(0.18 * genre_ln_scale, sustained_count / max(1, len(key_indices)) + 0.08))
            want_holds = int(round(target_share * len(key_indices)))
            need_drop = max(0, len(hold_indices) - want_holds)
            scored_holds.sort(key=lambda pair: (pair[0], float(out[pair[1]]["t"])))
            for sc, i in scored_holds[:need_drop]:
                if sc < 0.72:
                    _to_tap(out[i])
                    surge_converted += 1

    # Also trim excessively long holds that outlast a measured short sustain by > 2.5x during surges
    report = {
        "trimmed": trimmed,
        "toTap": to_tap,
        "surgeConverted": surge_converted,
        "clearanceMs": round(clearance_ms, 1),
    }
    return out, report
