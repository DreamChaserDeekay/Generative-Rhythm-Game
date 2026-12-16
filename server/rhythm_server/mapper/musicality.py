"""Music-aware lane placement, repeat melody memory, and key-mode ergonomics for AI charts.

Mapperatorinator produces strong rhythmic timing and note density directly from audio, but its
column choices frequently ignore pitch contour, drift inconsistently across repeated choruses,
and starve outer lanes on 6K/8K. This module optimizes *lane assignments* while preserving exact
note timings, note counts, and hold durations:

- Phase A (Melody-guided lane flow): uses general analysis signals (pitch, melody, harmonic,
  attack, source, band, soundGroup) in a beam-search dynamic program so melodic contours move
  naturally across lanes, repeated sound motifs stay cohesive, and low-confidence passages
  respect the model's original placement.
- Phase B (Repeat melody memory & density-drift diagnostics): pairs sections that share a
  structural group *and* pass audio motif similarity, remembers the first occurrence's core
  melody lane and chord shapes, reuses them on repeats (preserving the melody lane even when
  chord sizes change, and allowing extra accompaniment on heightened/final choruses), and
  reports unjustified density drops across identical sections.
- Phase C (Key-mode ergonomics & hand roles): balances L/R strain and lane usage across 4K,
  4K+FX, 5K (thumb center), 6K, 6K+FX, and 8K, avoids unintentional minijacks, weak-finger
  trills, awkward same-hand leaps, and one-hand hold traps, while keeping hard structural
  legality (zero duplicate lanes, zero hold-body overlaps).
"""

from __future__ import annotations

import bisect
import itertools
import math
from dataclasses import dataclass
from typing import Any

from ..chart.lanes import LaneInfo, lane_infos
from ..chart.tempo import TempoMap
from ..config import difficulty_config

MUSICALITY_VERSION = 1

DEFAULTS: dict[str, Any] = {
    "enabled": True,
    "version": MUSICALITY_VERSION,
    "melodyWeight": 1.0,
    "repeatWeight": 1.0,
    "ergonomicWeight": 1.0,
    "beamWidth": 16,
}

ONSET_TOL_MS = 45.0
MELODY_GAP_MS = 1250.0
FAST_MOVE_MS = 265.0
ALT_MOVE_MS = 210.0
HOLD_HARD_EPS_MS = 1.5
WEAK_FINGER_PAIRS = ({2, 3}, {3, 4})


def settings(cfg: dict[str, Any]) -> dict[str, Any] | None:
    """Normalized musicality settings, or None when explicitly disabled."""
    raw = cfg.get("musicality")
    if isinstance(raw, dict) and raw.get("enabled") is False:
        return None
    if raw is None:
        return dict(DEFAULTS)
    out = dict(DEFAULTS)
    for k in ("enabled", "version", "melodyWeight", "repeatWeight", "ergonomicWeight", "beamWidth"):
        if k in raw and raw[k] is not None:
            out[k] = raw[k]
    return out if out.get("enabled", True) else None


def settings_payload(cfg: dict[str, Any]) -> dict[str, Any] | None:
    """Stable config subset included in chart_id / settings_tag when enabled."""
    s = settings(cfg)
    if not s:
        return None
    return {
        "version": int(s["version"]),
        "melodyWeight": round(float(s["melodyWeight"]), 3),
        "repeatWeight": round(float(s["repeatWeight"]), 3),
        "ergonomicWeight": round(float(s["ergonomicWeight"]), 3),
    }


@dataclass(frozen=True)
class AudioCue:
    has_onset: bool
    pitch: float | None
    pitch_conf: float
    melody: float
    harmonic: float
    attack: float
    strength: float
    source: str | None
    band: str | None
    sound_group: int | None
    role: str  # melody | bass | drums_low | drums_mid | drums_high | neutral


@dataclass(frozen=True)
class Instant:
    t: float
    beat: float
    note_indices: tuple[int, ...]
    orig_cols: tuple[int, ...]
    end_times: tuple[float, ...]
    is_hold: tuple[bool, ...]
    is_fx_hold: tuple[bool, ...]
    cue: AudioCue
    section_idx: int


@dataclass(frozen=True)
class MemorySlot:
    rel_beat: float
    mel_col: int
    all_cols: frozenset[int]
    pitch: float | None
    pitch_conf: float
    sound_group: int | None


@dataclass(frozen=True)
class RepeatLink:
    ref_idx: int
    cur_idx: int
    motif_sim: float
    is_final: bool
    energy_ratio: float


@dataclass(frozen=True)
class _BeamState:
    cost: float
    cols: tuple[int, ...]
    mel_col: int
    hold_ends: tuple[float, ...]
    fx_hold_ends: tuple[float, ...]
    last_col_t: tuple[float, ...]
    prev_t: float
    prev_hand: str | None
    prev_single_col: int | None
    prev2_single_col: int | None
    prev_mel_t: float
    prev_mel_pitch: float | None
    prev_mel_col: int | None
    prev_mel_conf: float
    prev_mel_sg: int | None
    strain_l: float
    strain_r: float
    hand_l_count: float
    hand_r_count: float
    col_counts: tuple[int, ...]
    sg_last: tuple[tuple[int, int], ...]  # bounded LRU of (sound_group, col)
    back_idx: int


def _clamp(x: float, lo: float, hi: float) -> float:
    return lo if x < lo else (hi if x > hi else x)


def _cue_from_onsets(t: float, onsets: list[dict[str, Any]], otimes: list[float]) -> AudioCue:
    if not onsets:
        return AudioCue(False, None, 0.0, 0.0, 0.0, 0.0, 0.0, None, None, None, "neutral")
    k = bisect.bisect_left(otimes, t)
    near: list[tuple[float, dict[str, Any]]] = []
    for j in (k - 2, k - 1, k, k + 1):
        if 0 <= j < len(onsets):
            dt = abs(otimes[j] - t)
            if dt <= ONSET_TOL_MS:
                near.append((dt, onsets[j]))
    if not near:
        return AudioCue(False, None, 0.0, 0.0, 0.0, 0.0, 0.0, None, None, None, "neutral")
    near.sort(key=lambda pair: pair[0])
    nearest = near[0][1]

    # When two onsets fall within the same tolerance window (e.g. kick + lead), prefer the
    # stronger melodic onset for pitch contour while keeping acoustic identity anchored.
    best_mel = nearest
    best_mel_score = -1.0
    for dt, o in near:
        m = float(o.get("melody") or 0.0)
        h = float(o.get("harmonic") or 0.0)
        a = float(o.get("attack") if o.get("attack") is not None else 0.7)
        p_ok = 1.0 if (o.get("pitch") is not None and math.isfinite(float(o["pitch"]))) else 0.0
        score = p_ok * (m * 0.7 + h * 0.3) * (0.5 + 0.5 * a) * (1.0 - 0.35 * dt / ONSET_TOL_MS)
        if score > best_mel_score:
            best_mel_score = score
            best_mel = o

    melody = _clamp(float(best_mel.get("melody") or 0.0), 0.0, 1.0)
    harmonic = _clamp(float(best_mel.get("harmonic") or 0.0), 0.0, 1.0)
    attack = _clamp(float(best_mel.get("attack") if best_mel.get("attack") is not None else 0.7), 0.0, 1.0)
    strength = float(nearest.get("strength") or 0.0)
    source = best_mel.get("source") or nearest.get("source")
    band = nearest.get("band")
    sg_raw = best_mel.get("soundGroup") if best_mel.get("soundGroup") is not None else nearest.get("soundGroup")
    sound_group = int(sg_raw) if sg_raw is not None else None

    raw_pitch = best_mel.get("pitch")
    pitch: float | None = None
    if raw_pitch is not None:
        pf = float(raw_pitch)
        if math.isfinite(pf) and 24.0 <= pf <= 115.0:
            pitch = pf

    pitch_conf = 0.0
    if pitch is not None:
        mel_term = max(melody, 0.55 * harmonic if source in ("vocals", "other") else 0.35 * harmonic if source == "bass" else 0.0)
        harm_term = 0.30 + 0.70 * harmonic
        atk_term = 0.55 + 0.45 * attack
        drum_damp = 0.22 if (source == "drums" and melody < 0.32) else 1.0
        pitch_conf = _clamp(mel_term * harm_term * atk_term * drum_damp, 0.0, 1.0)

    if pitch_conf >= 0.30:
        role = "melody"
    elif source == "bass" or (band == "low" and harmonic >= 0.45 and melody < 0.30):
        role = "bass"
    elif source == "drums":
        role = "drums_low" if band == "low" else ("drums_high" if band == "high" else "drums_mid")
    else:
        role = "neutral"

    return AudioCue(
        has_onset=True,
        pitch=pitch,
        pitch_conf=pitch_conf,
        melody=melody,
        harmonic=harmonic,
        attack=attack,
        strength=strength,
        source=source,
        band=band,
        sound_group=sound_group,
        role=role,
    )


def _section_spans(sections: list[dict[str, Any]], end_beat: float) -> list[dict[str, Any]]:
    if not sections:
        return []
    ordered = sorted(sections, key=lambda s: float(s["startBeat"]))
    out: list[dict[str, Any]] = []
    for i, s in enumerate(ordered):
        start = float(s["startBeat"])
        nxt = float(ordered[i + 1]["startBeat"]) if i + 1 < len(ordered) else max(end_beat, start + 1.0)
        end = float(s["endBeat"]) if s.get("endBeat") is not None else nxt
        end = max(start + 0.25, min(nxt, end) if i + 1 < len(ordered) else end)
        out.append({**s, "startBeat": start, "endBeat": end})
    return out


def _section_index(beat: float, spans: list[dict[str, Any]]) -> int:
    for i, s in enumerate(spans):
        if s["startBeat"] - 1e-4 <= beat < s["endBeat"] - 1e-4:
            return i
    if spans and beat >= spans[-1]["startBeat"] - 1e-4:
        return len(spans) - 1
    return -1


def _onset_beat_events(
    onsets: list[dict[str, Any]], tempo: TempoMap, start_beat: float, end_beat: float,
) -> list[tuple[float, dict[str, Any]]]:
    t0 = tempo.beat_to_ms(start_beat) - 40.0
    t1 = tempo.beat_to_ms(end_beat) + 40.0
    out: list[tuple[float, dict[str, Any]]] = []
    for o in onsets:
        t = float(o["t"])
        if t0 <= t <= t1:
            rel = tempo.ms_to_beat(t) - start_beat
            if -0.08 <= rel < (end_beat - start_beat) - 0.02:
                out.append((rel, o))
    out.sort(key=lambda pair: pair[0])
    return out


def _audio_motif_similarity(
    a_events: list[tuple[float, dict[str, Any]]],
    b_events: list[tuple[float, dict[str, Any]]],
    tol_beats: float = 0.12,
) -> tuple[float, int]:
    """Compare two spans using general analysis onsets (rhythm overlap + pitch + soundGroup)."""
    if not a_events or not b_events:
        return 0.0, 0
    b_beats = [b for b, _ in b_events]
    matched_pairs: list[tuple[dict[str, Any], dict[str, Any]]] = []
    used_b: set[int] = set()
    for rel_a, oa in a_events:
        k = bisect.bisect_left(b_beats, rel_a)
        best_j = None
        best_d = tol_beats + 1.0
        for j in (k - 1, k, k + 1):
            if 0 <= j < len(b_beats) and j not in used_b:
                d = abs(b_beats[j] - rel_a)
                if d <= tol_beats and d < best_d:
                    best_d = d
                    best_j = j
        if best_j is not None:
            used_b.add(best_j)
            matched_pairs.append((oa, b_events[best_j][1]))
    n_match = len(matched_pairs)
    if n_match == 0:
        return 0.0, 0
    union = len(a_events) + len(b_events) - n_match
    rhythm_j = n_match / max(1, union)

    sg_both = sg_same = 0
    p_both = p_same = 0
    for oa, ob in matched_pairs:
        sga, sgb = oa.get("soundGroup"), ob.get("soundGroup")
        if sga is not None and sgb is not None:
            sg_both += 1
            if sga == sgb:
                sg_same += 1
        pa, pb = oa.get("pitch"), ob.get("pitch")
        ma = max(float(oa.get("melody") or 0.0), float(oa.get("harmonic") or 0.0))
        mb = max(float(ob.get("melody") or 0.0), float(ob.get("harmonic") or 0.0))
        if pa is not None and pb is not None and ma >= 0.35 and mb >= 0.35:
            p_both += 1
            if abs(float(pa) - float(pb)) <= 1.75:
                p_same += 1

    weights = [0.35]
    scores = [rhythm_j]
    if p_both >= 2:
        weights.append(0.40)
        scores.append(p_same / p_both)
    if sg_both >= 2:
        weights.append(0.25)
        scores.append(sg_same / sg_both)
    sim = sum(w * s for w, s in zip(weights, scores)) / sum(weights)
    return round(sim, 4), n_match


def _find_repeat_links(
    spans: list[dict[str, Any]],
    onsets: list[dict[str, Any]],
    tempo: TempoMap,
    bpb: int,
) -> dict[int, RepeatLink]:
    """Identify verified repeated sections using sections.group + audio motif similarity."""
    if not spans:
        return {}
    by_group: dict[str, list[int]] = {}
    for idx, s in enumerate(spans):
        g = s.get("group")
        if g and (s["endBeat"] - s["startBeat"]) >= bpb * 2 - 0.25:
            by_group.setdefault(str(g), []).append(idx)

    links: dict[int, RepeatLink] = {}
    chorus_indices = [i for i, s in enumerate(spans) if s.get("label") == "chorus"]
    last_chorus = chorus_indices[-1] if len(chorus_indices) >= 2 else -1

    for group_idxs in by_group.values():
        if len(group_idxs) < 2:
            continue
        ref_idx = group_idxs[0]
        ref = spans[ref_idx]
        ref_len = ref["endBeat"] - ref["startBeat"]
        ref_energy = max(0.05, float(ref.get("energy") or 0.5))
        for cur_idx in group_idxs[1:]:
            cur = spans[cur_idx]
            common_len = min(ref_len, cur["endBeat"] - cur["startBeat"])
            if common_len < bpb * 2 - 0.25:
                continue
            a_ev = _onset_beat_events(onsets, tempo, ref["startBeat"], ref["startBeat"] + common_len)
            b_ev = _onset_beat_events(onsets, tempo, cur["startBeat"], cur["startBeat"] + common_len)
            sim, n_match = _audio_motif_similarity(a_ev, b_ev)
            # Require genuine acoustic/rhythmic motif agreement (never blindly trust group tags alone).
            if sim < 0.35 or n_match < 4:
                continue
            cur_energy = float(cur.get("energy") or 0.5)
            is_final = (cur_idx == last_chorus and len(group_idxs) >= 3) or (
                cur_idx == last_chorus and cur_energy > ref_energy + 0.06
            )
            links[cur_idx] = RepeatLink(
                ref_idx=ref_idx,
                cur_idx=cur_idx,
                motif_sim=sim,
                is_final=is_final,
                energy_ratio=round(cur_energy / ref_energy, 3),
            )
    return links


def _density_drift_report(
    instants: list[Instant],
    spans: list[dict[str, Any]],
    links: dict[int, RepeatLink],
) -> list[dict[str, Any]]:
    """Quantify unmotivated density/hold-style drift between verified repeated sections."""
    if not links:
        return []
    sec_stats: dict[int, dict[str, float]] = {}
    for idx in set(links.keys()) | {lk.ref_idx for lk in links.values()}:
        s = spans[idx]
        sec_insts = [inst for inst in instants if inst.section_idx == idx]
        n_inst = len(sec_insts)
        n_notes = sum(len(inst.note_indices) for inst in sec_insts)
        n_holds = sum(sum(inst.is_hold) for inst in sec_insts)
        beats = max(1.0, s["endBeat"] - s["startBeat"])
        sec_stats[idx] = {
            "notes": float(n_notes),
            "instants": float(n_inst),
            "notesPerBeat": n_notes / beats,
            "holdShare": n_holds / max(1, n_notes),
            "avgChord": n_notes / max(1, n_inst),
            "energy": float(s.get("energy") or 0.0),
        }

    out: list[dict[str, Any]] = []
    for cur_idx, lk in sorted(links.items()):
        ref = sec_stats[lk.ref_idx]
        cur = sec_stats[cur_idx]
        note_ratio = cur["notesPerBeat"] / max(1e-6, ref["notesPerBeat"])
        inst_ratio = cur["instants"] / max(1.0, ref["instants"])
        hold_shift = cur["holdShare"] - ref["holdShare"]
        unjustified = lk.energy_ratio >= 0.78 and note_ratio <= 0.72
        reasons: list[str] = []
        if hold_shift >= 0.20:
            reasons.append("hold_style_drift")
        if cur["avgChord"] < ref["avgChord"] * 0.80:
            reasons.append("chord_thinning")
        if inst_ratio < 0.80:
            reasons.append("instant_drop")
        out.append({
            "group": spans[cur_idx].get("group"),
            "label": spans[cur_idx].get("label"),
            "refSection": lk.ref_idx,
            "curSection": cur_idx,
            "motifSim": lk.motif_sim,
            "energyRatio": lk.energy_ratio,
            "refNotes": int(ref["notes"]),
            "curNotes": int(cur["notes"]),
            "noteRateRatio": round(note_ratio, 3),
            "refHoldShare": round(ref["holdShare"], 3),
            "curHoldShare": round(cur["holdShare"], 3),
            "unjustifiedDrop": unjustified,
            **({"causes": reasons} if reasons else {}),
        })
    return out


def _pitch_bounds(instants: list[Instant]) -> tuple[float, float]:
    pitches = sorted(
        inst.cue.pitch for inst in instants
        if inst.cue.pitch is not None and inst.cue.pitch_conf >= 0.30
    )
    if len(pitches) < 4:
        pitches = sorted(inst.cue.pitch for inst in instants if inst.cue.pitch is not None)
    if not pitches:
        return 55.0, 79.0
    lo = pitches[int(0.10 * (len(pitches) - 1))]
    hi = pitches[int(0.90 * (len(pitches) - 1))]
    if hi - lo < 10.0:
        mid = 0.5 * (lo + hi)
        lo, hi = mid - 5.0, mid + 5.0
    return lo, hi


def _section_pitch_bounds(instants: list[Instant], n_sections: int, global_lo: float, global_hi: float) -> dict[int, tuple[float, float]]:
    bounds: dict[int, tuple[float, float]] = {}
    for s_idx in range(n_sections):
        ps = sorted(
            inst.cue.pitch for inst in instants
            if inst.section_idx == s_idx and inst.cue.pitch is not None and inst.cue.pitch_conf >= 0.30
        )
        if len(ps) >= 6:
            lo = ps[int(0.10 * (len(ps) - 1))]
            hi = ps[int(0.90 * (len(ps) - 1))]
            if hi - lo < 8.0:
                mid = 0.5 * (lo + hi)
                lo, hi = mid - 4.0, mid + 4.0
            bounds[s_idx] = (0.55 * global_lo + 0.45 * lo, 0.55 * global_hi + 0.45 * hi)
        else:
            bounds[s_idx] = (global_lo, global_hi)
    return bounds


def _detect_collapse(instants: list[Instant], n_cols: int, col_hands: tuple[str, ...]) -> tuple[bool, float]:
    """Detect lane starvation or extreme L/R imbalance in raw model lanes (e.g. 6K/8K collapse)."""
    counts = [0] * n_cols
    l_cnt = r_cnt = 0.0
    for inst in instants:
        for c in inst.orig_cols:
            counts[c] += 1
            h = col_hands[c]
            if h == "L":
                l_cnt += 1.0
            elif h == "R":
                r_cnt += 1.0
            else:
                l_cnt += 0.5
                r_cnt += 0.5
    total = sum(counts)
    if total < n_cols * 4:
        return False, 0.0
    expected = total / n_cols
    min_share = min(counts) / expected
    hand_skew = abs(l_cnt - r_cnt) / max(1.0, l_cnt + r_cnt)
    collapsed = min_share < 0.25 or hand_skew > 0.35
    severity = max(0.0, min(1.0, max((0.35 - min_share) / 0.35, (hand_skew - 0.22) / 0.40)))
    return collapsed, severity


def _lookup_memory(mem: list[MemorySlot], mem_beats: list[float], rel_beat: float, tol: float = 0.10) -> MemorySlot | None:
    if not mem:
        return None
    k = bisect.bisect_left(mem_beats, rel_beat)
    best: MemorySlot | None = None
    best_d = tol + 1.0
    for j in (k - 1, k):
        if 0 <= j < len(mem):
            d = abs(mem_beats[j] - rel_beat)
            if d <= tol and d < best_d:
                best_d = d
                best = mem[j]
    return best


def _candidate_assignments(
    free_cols: list[int],
    inst: Instant,
    target_col: float | None,
    mem_slot: MemorySlot | None,
    col_hands: tuple[str, ...],
    max_candidates: int = 32,
) -> list[tuple[int, ...]]:
    """Generate ordered column tuples assigning each note at `inst` to a distinct free column."""
    k = len(inst.note_indices)
    if k == 0 or len(free_cols) < k:
        return []
    if k == 1:
        return [(c,) for c in free_cols]

    # Check whether all notes in the chord have identical release duration (pure tap or equal holds).
    distinct_ends = len({round(et, 1) for et in inst.end_times}) > 1
    combos = list(itertools.combinations(free_cols, k))

    if not distinct_ends:
        # Order each combination consistently; if too many (e.g. 8K 4-note chord = 70), keep best subset.
        if len(combos) > max_candidates:
            scored: list[tuple[float, tuple[int, ...]]] = []
            for comb in combos:
                s = 0.0
                if mem_slot is not None:
                    if mem_slot.mel_col in comb:
                        s -= 4.0
                    s -= 2.0 * len(mem_slot.all_cols.intersection(comb))
                if target_col is not None:
                    s += min(abs(c - target_col) for c in comb) * 0.4
                hands = {col_hands[c] for c in comb}
                if "L" in hands and "R" in hands:
                    s -= 1.2
                if set(comb) == set(inst.orig_cols):
                    s -= 1.5
                scored.append((s, comb))
            scored.sort(key=lambda x: x[0])
            combos = [c for _, c in scored[:max_candidates]]
        return combos

    # Mixed hold + tap chord: choose which columns take the longer holds vs taps.
    # Bound permutations cleanly so 8K mixed chords remain fast.
    if len(combos) > 20:
        scored_c: list[tuple[float, tuple[int, ...]]] = []
        for comb in combos:
            s = 0.0
            if mem_slot is not None and mem_slot.mel_col in comb:
                s -= 4.0
            if set(comb) == set(inst.orig_cols):
                s -= 2.0
            hands = {col_hands[c] for c in comb}
            if "L" in hands and "R" in hands:
                s -= 1.0
            scored_c.append((s, comb))
        scored_c.sort(key=lambda x: x[0])
        combos = [c for _, c in scored_c[:20]]

    # Notes with equal end_times are interchangeable; avoid duplicate permutations.
    end_keys = [round(et, 1) for et in inst.end_times]
    out: list[tuple[int, ...]] = []
    seen: set[tuple[tuple[int, float], ...]] = set()
    for comb in combos:
        if k <= 3:
            perms = list(itertools.permutations(comb))
        else:
            # Put longest holds on outer/leftmost or rightmost columns + original order
            perms = [comb, tuple(reversed(comb))]
        for p in perms:
            sig = tuple(sorted(zip(p, end_keys)))
            if sig not in seen:
                seen.add(sig)
                out.append(p)
                if len(out) >= max_candidates:
                    return out
    return out


def _pick_melody_col(
    cols: tuple[int, ...],
    inst: Instant,
    prev_mel_col: int | None,
    prev_mel_pitch: float | None,
    target_col: float | None,
    mem_slot: MemorySlot | None,
    n_cols: int,
    pitch_span: float,
) -> int:
    """Choose which column within a chord carries the melodic voice."""
    if len(cols) == 1:
        return cols[0]
    if mem_slot is not None and mem_slot.mel_col in cols:
        return mem_slot.mel_col
    if inst.cue.pitch is None or inst.cue.pitch_conf < 0.25:
        return cols[-1]
    best_c = cols[-1]
    best_cost = float("inf")
    step_semi = max(2.0, pitch_span / max(1, n_cols - 1))
    for c in cols:
        cost = 0.0
        if target_col is not None:
            cost += 0.45 * abs(c - target_col)
        if prev_mel_col is not None and prev_mel_pitch is not None:
            dp = inst.cue.pitch - prev_mel_pitch
            dl = c - prev_mel_col
            if abs(dp) >= 0.75:
                if dp * dl < 0:
                    cost += 2.2
                elif dl == 0:
                    cost += 1.4
                else:
                    ideal = _clamp(dp / step_semi, -(n_cols - 1), n_cols - 1)
                    cost += 0.35 * abs(dl - ideal)
        if cost < best_cost:
            best_cost = cost
            best_c = c
    return best_c


def _update_sg(sg_last: tuple[tuple[int, int], ...], sg: int | None, col: int, limit: int = 12) -> tuple[tuple[int, int], ...]:
    if sg is None:
        return sg_last
    filtered = [pair for pair in sg_last if pair[0] != sg]
    filtered.append((sg, col))
    if len(filtered) > limit:
        filtered = filtered[-limit:]
    return tuple(filtered)


def _lookup_sg(sg_last: tuple[tuple[int, int], ...], sg: int | None) -> int | None:
    if sg is None:
        return None
    for k, v in reversed(sg_last):
        if k == sg:
            return v
    return None


def _chord_ergo_cost(
    cols: tuple[int, ...],
    col_hands: tuple[str, ...],
    col_fingers: tuple[int, ...],
    n_cols: int,
    fast: bool,
) -> float:
    k = len(cols)
    if k <= 1:
        return 0.0
    cost = 0.0
    hands = [col_hands[c] for c in cols]
    l_cols = [c for c, h in zip(cols, hands) if h == "L"]
    r_cols = [c for c, h in zip(cols, hands) if h == "R"]
    if k == 2:
        # Split-hand 2-note chords (or thumb + side in 5K) feel far cleaner than cramped same-hand chords.
        if len(l_cols) == 2 or len(r_cols) == 2:
            same = l_cols if len(l_cols) == 2 else r_cols
            fpair = {col_fingers[same[0]], col_fingers[same[1]]}
            cost += 1.15 if fast else 0.55
            if fpair in WEAK_FINGER_PAIRS:
                cost += 1.10 if fast else 0.50
        else:
            # Slight appreciation for symmetric/clean split chords
            if cols[0] + cols[1] == n_cols - 1:
                cost -= 0.15
    elif k >= 3:
        # Penalize 3+ notes packed onto a single hand when both hands could share
        if len(l_cols) >= 3 or len(r_cols) >= 3:
            cost += 1.5
        for side in (l_cols, r_cols):
            if len(side) >= 2:
                fs = {col_fingers[c] for c in side}
                if {3, 4}.issubset(fs) and fast:
                    cost += 0.65
    return cost


def optimize_musicality(
    notes: list[dict[str, Any]],
    analysis: dict[str, Any],
    sections: list[dict[str, Any]],
    key_mode: str,
    difficulty: str,
    tempo: TempoMap,
    cfg: dict[str, Any],
) -> tuple[list[dict[str, Any]], dict[str, Any] | None]:
    """Optimize key-lane assignments for musical contour, repeat memory, and hand ergonomics.

    Preserves every note's exact `t`, `beat`, `type`, `endT`, `endBeat`, and `src`.
    Returns `(optimized_notes, report)` where `report` is None when disabled or no audio analysis
    exists for the chart.
    """
    m_cfg = settings(cfg)
    if m_cfg is None or not notes:
        return notes, None

    onsets = sorted((o for o in analysis.get("onsets", []) if "t" in o), key=lambda o: float(o["t"]))
    if not onsets and not sections:
        return notes, None

    lanes = lane_infos(key_mode)
    has_fx = any(l.kind == "side" for l in lanes) and bool((cfg.get("fx") or {}).get("enabled", True))
    fx_min_hold_beats = float((cfg.get("fx") or {}).get("minHoldBeats", 1.0))
    key_lanes = [l for l in lanes if l.kind == "key"]
    n_cols = len(key_lanes)
    if n_cols < 2:
        return notes, None

    lane_to_col = {l.index: idx for idx, l in enumerate(key_lanes)}
    col_to_lane = [l.index for l in key_lanes]
    col_hands = tuple(l.hand for l in key_lanes)
    col_fingers = tuple(l.finger for l in key_lanes)
    col_pos = tuple(l.pos for l in key_lanes)

    preset = difficulty_config()["presets"].get(difficulty, {})
    min_jack_ms = float(preset.get("minJackMs", 95.0))
    hold_soft_gap_ms = max(45.0, min_jack_ms * 0.72)

    w_mel = float(m_cfg["melodyWeight"])
    w_rep = float(m_cfg["repeatWeight"])
    w_erg = float(m_cfg["ergonomicWeight"])
    beam_width = max(6, min(32, int(m_cfg["beamWidth"])))

    # Group notes by instant (exact timing preserved).
    ordered_idx = sorted(range(len(notes)), key=lambda i: (float(notes[i]["t"]), int(notes[i]["lane"])))
    last_beat = max(float(n.get("endBeat", n["beat"])) for n in notes) + 1.0
    spans = _section_spans(sections, last_beat)
    otimes = [float(o["t"]) for o in onsets]

    groups: list[list[int]] = []
    for idx in ordered_idx:
        n = notes[idx]
        if n["lane"] not in lane_to_col:
            continue
        t = float(n["t"])
        if groups and abs(t - float(notes[groups[-1][0]]["t"])) < 0.15:
            groups[-1].append(idx)
        else:
            groups.append([idx])

    if not groups:
        return notes, None

    instants: list[Instant] = []
    for g in groups:
        t = float(notes[g[0]]["t"])
        beat = float(notes[g[0]]["beat"])
        cue = _cue_from_onsets(t, onsets, otimes)
        s_idx = _section_index(beat, spans)
        on_eighth = abs(beat * 2.0 - round(beat * 2.0)) < 0.10
        fx_holds = tuple(
            has_fx
            and notes[i].get("type") == "hold"
            and on_eighth
            and (float(notes[i].get("endBeat", beat)) - beat) >= fx_min_hold_beats - 1e-4
            for i in g
        )
        instants.append(
            Instant(
                t=t,
                beat=beat,
                note_indices=tuple(g),
                orig_cols=tuple(lane_to_col[int(notes[i]["lane"])] for i in g),
                end_times=tuple(float(notes[i]["endT"]) if notes[i].get("type") == "hold" else t for i in g),
                is_hold=tuple(notes[i].get("type") == "hold" for i in g),
                is_fx_hold=fx_holds,
                cue=cue,
                section_idx=s_idx,
            )
        )

    global_lo, global_hi = _pitch_bounds(instants)
    sec_bounds = _section_pitch_bounds(instants, len(spans), global_lo, global_hi)
    collapsed, collapse_sev = _detect_collapse(instants, n_cols, col_hands)

    # Identify verified repeated sections and density-drift telemetry.
    repeat_links = _find_repeat_links(spans, onsets, tempo, tempo.beats_per_bar)
    density_drift = _density_drift_report(instants, spans, repeat_links)

    # Also check within-section loop consistency (e.g. identical 2-bar/4-bar riffs inside a section).
    loop_memory_bars: dict[int, int] = {}
    bpb = tempo.beats_per_bar
    for s_idx, s in enumerate(spans):
        if s_idx in repeat_links:
            continue
        span_bars = int((s["endBeat"] - s["startBeat"] + 1e-4) // bpb)
        raw_lb = int(s.get("loopBars") or 0)
        cand_lbs: list[int] = []
        for lb in (raw_lb, 4, 2):
            if lb >= 2 and span_bars >= lb * 2 and lb not in cand_lbs:
                cand_lbs.append(lb)
        best_lb = 0
        best_sim = 0.0
        for lb in cand_lbs:
            ev0 = _onset_beat_events(onsets, tempo, s["startBeat"], s["startBeat"] + lb * bpb)
            ev1 = _onset_beat_events(onsets, tempo, s["startBeat"] + lb * bpb, s["startBeat"] + 2 * lb * bpb)
            lsim, lmatch = _audio_motif_similarity(ev0, ev1)
            if lsim >= 0.54 and lmatch >= 4 and lsim > best_sim:
                best_sim = lsim
                best_lb = lb
        if best_lb:
            loop_memory_bars[s_idx] = best_lb

    # Chronological section-by-section memory populated as reference sections are solved.
    # To let repeat sections consult the finalized solution of earlier reference sections without
    # losing global continuity at section boundaries, solve in chunks ending at each reference
    # section's end, committing the best beam state and extracting its section memory!
    ref_sections = {lk.ref_idx for lk in repeat_links.values()}
    section_memory: dict[int, tuple[list[MemorySlot], list[float]]] = {}
    loop_memory: dict[int, tuple[list[MemorySlot], list[float]]] = {}

    # Partition instant indices into contiguous segments that break right after any reference
    # section finishes (or after the first loop window of an internal-loop section finishes).
    split_after: set[int] = set()
    for i, inst in enumerate(instants):
        nxt_sec = instants[i + 1].section_idx if i + 1 < len(instants) else -2
        if inst.section_idx in ref_sections and nxt_sec != inst.section_idx:
            split_after.add(i)
        if inst.section_idx in loop_memory_bars:
            s = spans[inst.section_idx]
            lb_beats = loop_memory_bars[inst.section_idx] * tempo.beats_per_bar
            rel_now = inst.beat - s["startBeat"]
            rel_nxt = (instants[i + 1].beat - s["startBeat"]) if (i + 1 < len(instants) and nxt_sec == inst.section_idx) else float("inf")
            if rel_now < lb_beats - 1e-4 <= rel_nxt:
                split_after.add(i)

    init_beam = _BeamState(
        cost=0.0,
        cols=(),
        mel_col=n_cols // 2,
        hold_ends=tuple(-1e9 for _ in range(n_cols)),
        fx_hold_ends=tuple(-1e9 for _ in range(n_cols)),
        last_col_t=tuple(-1e9 for _ in range(n_cols)),
        prev_t=-1e9,
        prev_hand=None,
        prev_single_col=None,
        prev2_single_col=None,
        prev_mel_t=-1e9,
        prev_mel_pitch=None,
        prev_mel_col=None,
        prev_mel_conf=0.0,
        prev_mel_sg=None,
        strain_l=0.0,
        strain_r=0.0,
        hand_l_count=0.0,
        hand_r_count=0.0,
        col_counts=tuple(0 for _ in range(n_cols)),
        sg_last=(),
        back_idx=-1,
    )

    chosen_cols: list[tuple[int, ...]] = [inst.orig_cols for inst in instants]
    chosen_mel: list[int] = [inst.orig_cols[0] for inst in instants]

    # Solve contiguous chunks while carrying exact beam boundary state forward.
    cur_beam: list[_BeamState] = [init_beam]
    seg_start = 0
    total_instants = len(instants)

    while seg_start < total_instants:
        seg_end = seg_start
        while seg_end < total_instants - 1 and seg_end not in split_after:
            seg_end += 1
        seg_end += 1  # exclusive

        layers: list[list[_BeamState]] = [cur_beam]
        for idx in range(seg_start, seg_end):
            inst = instants[idx]
            cue = inst.cue
            p_lo, p_hi = sec_bounds.get(inst.section_idx, (global_lo, global_hi))
            pitch_span = max(8.0, p_hi - p_lo)
            target_col: float | None = None
            if cue.pitch is not None and cue.pitch_conf >= 0.25:
                target_col = _clamp((cue.pitch - p_lo) / pitch_span, 0.0, 1.0) * (n_cols - 1)

            # Check repeat memory (cross-section repeat takes priority over intra-section loop).
            mem_slot: MemorySlot | None = None
            mem_weight_scale = 0.0
            is_final_repeat = False
            if inst.section_idx in repeat_links:
                lk = repeat_links[inst.section_idx]
                ref_mem = section_memory.get(lk.ref_idx)
                if ref_mem is not None:
                    rel_b = inst.beat - spans[inst.section_idx]["startBeat"]
                    cand_slot = _lookup_memory(ref_mem[0], ref_mem[1], rel_b, tol=0.11)
                    if cand_slot is not None:
                        # Local acoustic check: allow if pitch agrees, soundGroup agrees, or low-conf rhythm
                        p_ok = (
                            cue.pitch is None
                            or cand_slot.pitch is None
                            or cue.pitch_conf < 0.25
                            or cand_slot.pitch_conf < 0.25
                            or abs(cue.pitch - cand_slot.pitch) <= 2.5
                        )
                        sg_ok = cue.sound_group is not None and cand_slot.sound_group == cue.sound_group
                        if p_ok or sg_ok:
                            mem_slot = cand_slot
                            mem_weight_scale = w_rep * (0.75 + 0.55 * lk.motif_sim)
                            is_final_repeat = lk.is_final
            elif inst.section_idx in loop_memory:
                lb_beats = loop_memory_bars[inst.section_idx] * tempo.beats_per_bar
                rel_b = (inst.beat - spans[inst.section_idx]["startBeat"]) % lb_beats
                lm = loop_memory[inst.section_idx]
                cand_slot = _lookup_memory(lm[0], lm[1], rel_b, tol=0.10)
                if cand_slot is not None:
                    p_ok = (
                        cue.pitch is None
                        or cand_slot.pitch is None
                        or abs(cue.pitch - cand_slot.pitch) <= 2.0
                    )
                    sg_ok = cue.sound_group is not None and cand_slot.sound_group == cue.sound_group
                    if p_ok or sg_ok:
                        mem_slot = cand_slot
                        mem_weight_scale = w_rep * 0.72

            orig_set = frozenset(inst.orig_cols)
            # Respect original model placement strongly when pitch confidence is low AND no lane collapse
            orig_trust = (1.0 - cue.pitch_conf) * (1.0 - 0.85 * collapse_sev)
            if mem_slot is not None:
                orig_trust *= 0.15

            prev_layer = layers[-1]
            next_candidates: list[_BeamState] = []
            step_semi = max(2.0, pitch_span / max(1, n_cols - 1))

            for bi, prev in enumerate(prev_layer):
                free_cols = [c for c in range(n_cols) if inst.t > prev.hold_ends[c] + HOLD_HARD_EPS_MS]
                if len(free_cols) < len(inst.note_indices):
                    # Emergency safety: drop hold-eps margin slightly if needed (still > 0)
                    free_cols = [c for c in range(n_cols) if inst.t > prev.hold_ends[c] + 0.01]
                assignments = _candidate_assignments(
                    free_cols, inst, target_col, mem_slot, col_hands, max_candidates=24 if n_cols >= 8 else 32
                )
                if not assignments:
                    continue

                dt = max(1.0, inst.t - prev.prev_t) if prev.prev_t > -1e8 else 1000.0
                fast = dt <= FAST_MOVE_MS
                alt_fast = dt <= ALT_MOVE_MS
                # Exponentially decayed hand strain (matches estimator.py spirit)
                decay = 0.20 ** (dt / 1000.0) if dt < 5000.0 else 0.0
                base_sl = prev.strain_l * decay
                base_sr = prev.strain_r * decay
                tot_notes_so_far = max(1, sum(prev.col_counts))
                sg_pref_col = _lookup_sg(prev.sg_last, cue.sound_group)

                # Active holds at this instant (for hold-hand ergonomics and FX-hold hand clearance)
                active_hold_hands = {
                    col_hands[c] for c in range(n_cols) if prev.hold_ends[c] > inst.t + 5.0
                }
                active_fx_hold_hands = (
                    {col_hands[c] for c in range(n_cols) if prev.fx_hold_ends[c] + min_jack_ms > inst.t}
                    if has_fx
                    else set()
                )
                # Pre-check if starting an FX-eligible hold right after a same-hand key within min_jack_ms
                recent_hand_t = {"L": -1e9, "R": -1e9, "T": -1e9}
                if has_fx and any(inst.is_fx_hold):
                    for c in range(n_cols):
                        h_c = col_hands[c]
                        if prev.last_col_t[c] > recent_hand_t[h_c]:
                            recent_hand_t[h_c] = prev.last_col_t[c]

                for cols in assignments:
                    step_cost = 0.0
                    cols_set = frozenset(cols)
                    mel_col = _pick_melody_col(
                        cols, inst, prev.prev_mel_col, prev.prev_mel_pitch, target_col, mem_slot, n_cols, pitch_span
                    )

                    # ── 1. Repeat Melody Memory (Phase B) ──
                    if mem_slot is not None and mem_weight_scale > 0.0:
                        if len(cols) == len(mem_slot.all_cols):
                            if cols_set == mem_slot.all_cols:
                                step_cost -= (5.6 if not is_final_repeat else 3.8) * mem_weight_scale
                            elif mem_slot.mel_col in cols_set:
                                step_cost -= 3.2 * mem_weight_scale
                                overlap_ratio = len(cols_set & mem_slot.all_cols) / max(1, len(cols_set | mem_slot.all_cols))
                                step_cost -= 1.2 * overlap_ratio * mem_weight_scale
                            else:
                                step_cost += 2.2 * mem_weight_scale
                        else:
                            # Different chord size: preserve melody lane FIRST, allow accompaniment freedom!
                            if mem_slot.mel_col in cols_set:
                                step_cost -= 4.8 * mem_weight_scale
                                if len(cols) > len(mem_slot.all_cols) and mem_slot.all_cols.issubset(cols_set):
                                    step_cost -= (1.4 if is_final_repeat else 1.8) * mem_weight_scale
                                elif len(cols) < len(mem_slot.all_cols) and cols_set.issubset(mem_slot.all_cols):
                                    step_cost -= 1.2 * mem_weight_scale
                            else:
                                overlap_any = bool(cols_set & mem_slot.all_cols)
                                step_cost += (1.1 if overlap_any else 3.2) * mem_weight_scale

                    # ── 2. Pitch Contour & Register Alignment (Phase A) ──
                    if cue.pitch is not None and cue.pitch_conf >= 0.25 and w_mel > 0.0:
                        if (
                            prev.prev_mel_col is not None
                            and prev.prev_mel_pitch is not None
                            and inst.t - prev.prev_mel_t <= MELODY_GAP_MS
                        ):
                            dp = cue.pitch - prev.prev_mel_pitch
                            dl = mel_col - prev.prev_mel_col
                            w_pair = min(cue.pitch_conf, prev.prev_mel_conf) * w_mel
                            # Accentuate a single lead within an octave. Keep
                            # the original weight for chords, remembered
                            # motifs, intervening unpitched hits and big
                            # changes of register (often another voice).
                            if (cfg.get("accelerate") and mem_slot is None and len(cols) == 1
                                    and prev.prev_single_col is not None and prev.prev_mel_t == prev.prev_t
                                    and abs(dp) <= 12):
                                w_pair *= 1.9
                            if abs(dp) >= 0.75:
                                at_edge = (dp > 0 and prev.prev_mel_col == n_cols - 1) or (
                                    dp < 0 and prev.prev_mel_col == 0
                                )
                                if dp * dl > 0:
                                    # Reward moving in the true musical direction + smooth stepwise motion
                                    ideal = _clamp(dp / step_semi, -2.0 if fast else -(n_cols - 1), 2.0 if fast else (n_cols - 1))
                                    step_cost -= 3.2 * w_pair
                                    step_cost += 0.55 * abs(dl - ideal) * w_pair
                                    if abs(dl) == 1 and abs(dp) <= 6.0:
                                        step_cost -= 0.45 * w_pair
                                elif dl == 0:
                                    step_cost += 2.6 * w_pair
                                else:
                                    # Wrong direction: strongly penalized unless folding cleanly from boundary
                                    step_cost += (1.15 if at_edge else 3.5) * w_pair
                            else:
                                # Repeated same pitch: gentle anchor when gap is comfortable; avoid forced fast jack
                                mel_gap = inst.t - prev.prev_mel_t
                                if dl == 0 and mel_gap >= min_jack_ms * 1.45:
                                    if cue.sound_group is not None and cue.sound_group == prev.prev_mel_sg:
                                        step_cost -= 0.9 * w_pair
                                    else:
                                        step_cost -= 0.35 * w_pair
                                elif abs(dl) >= 2 and mel_gap <= 450.0:
                                    step_cost += 0.75 * w_pair

                        if target_col is not None:
                            step_cost += 1.05 * cue.pitch_conf * w_mel * abs(mel_col - target_col) / max(1, n_cols - 1)

                    # ── 3. SoundGroup & Instrument Role Consistency (Phase A + C) ──
                    if sg_pref_col is not None and mem_slot is None:
                        sg_gap = inst.t - prev.last_col_t[sg_pref_col]
                        if sg_gap >= min_jack_ms * 1.55:
                            if len(cols) == 1 and cols[0] == sg_pref_col:
                                step_cost -= 0.85 * w_mel
                            elif sg_pref_col in cols_set:
                                step_cost -= 0.45 * w_mel

                    if cue.role == "bass" or cue.role == "drums_low":
                        # Gentle left / center-thumb anchor (never dominates contour or balance)
                        if n_cols == 5 and 2 in cols_set:
                            step_cost -= 0.30 * w_erg
                        else:
                            avg_pos = sum(col_pos[c] for c in cols) / len(cols)
                            if avg_pos > 0.55:
                                step_cost += 0.35 * (avg_pos - 0.45) * w_erg
                    elif cue.role == "drums_high":
                        avg_pos = sum(col_pos[c] for c in cols) / len(cols)
                        if avg_pos < 0.45:
                            step_cost += 0.30 * (0.55 - avg_pos) * w_erg

                    # ── 4. Ergonomics, Jacks, Hand Alternation & Full-Keyboard Balance (Phase C) ──
                    add_l = add_r = 0.0
                    for ci, c in enumerate(cols):
                        h = col_hands[c]
                        if h == "L":
                            add_l += 1.0
                        elif h == "R":
                            add_r += 1.0
                        else:
                            add_l += 0.5
                            add_r += 0.5

                        # Release-to-tap trap right after a hold ends on the same lane
                        rel_gap = inst.t - prev.hold_ends[c]
                        if rel_gap < hold_soft_gap_ms:
                            step_cost += (4.5 if rel_gap < 25.0 else 2.2) * w_erg

                        # Same-lane jack check (covers both fast minijacks and consecutive <=265ms overlaps)
                        col_gap = inst.t - prev.last_col_t[c]
                        same_p = (
                            prev.prev_mel_pitch is not None
                            and cue.pitch is not None
                            and abs(cue.pitch - prev.prev_mel_pitch) < 0.75
                            and c == prev.prev_mel_col
                        )
                        if col_gap < min_jack_ms:
                            step_cost += 5.5 * w_erg
                        elif col_gap < min_jack_ms * 1.45:
                            step_cost += (1.2 if same_p else 3.0) * w_erg
                        elif fast and c in prev.cols:
                            # Discourage accidental 8th-note chord/single jacks (<= 265ms) unless repeating same pitch
                            step_cost += (0.55 if same_p else (1.85 if len(cols) == 1 else 1.45)) * w_erg

                        # Active hold on the same hand: prefer tapping with the free hand;
                        # in +FX modes keep the FX-hold's hand clear (including min_jack_ms release
                        # tail) so fx_notes can promote eligible long holds to FXL/FXR!
                        if active_fx_hold_hands and h in active_fx_hold_hands and h in ("L", "R"):
                            fx_hold_pen = 3.8 if n_cols <= 4 else 6.0
                            step_cost += fx_hold_pen * w_erg
                        elif active_hold_hands and h in active_hold_hands and h in ("L", "R"):
                            step_cost += 1.65 * w_erg
                        if has_fx and inst.is_fx_hold[ci] and h in ("L", "R"):
                            # Avoid starting an FX-eligible hold right after a key on the same hand
                            if 0.0 < inst.t - recent_hand_t[h] < min_jack_ms:
                                step_cost += (3.0 if n_cols <= 4 else 4.2) * w_erg

                        # Starved-lane balancing (prevents 6K/8K outer-lane collapse!)
                        share = prev.col_counts[c] / tot_notes_so_far
                        expected_share = 1.0 / n_cols
                        if tot_notes_so_far >= n_cols * 2:
                            if share < expected_share * 0.65:
                                step_cost -= (1.10 + 1.6 * collapse_sev) * w_erg
                            elif share > expected_share * 1.35:
                                step_cost += (1.00 + 1.4 * collapse_sev) * w_erg

                    # Single-note run ergonomics (alternation, stairs, same-hand leaps, weak-finger trills)
                    if len(cols) == 1 and prev.prev_single_col is not None and dt <= 400.0:
                        c0, c1 = prev.prev_single_col, cols[0]
                        h0, h1 = col_hands[c0], col_hands[c1]
                        d_col = abs(c1 - c0)
                        if d_col == 1:
                            # Reward natural stepwise staircases (e.g. 0->1->2->3) in single-note runs
                            step_cost -= 0.70 * w_erg
                        if fast:
                            if alt_fast and h0 != h1:
                                step_cost -= 0.70 * w_erg
                            if h0 == h1 and h0 in ("L", "R"):
                                if d_col >= 2:
                                    step_cost += 3.25 * w_erg  # strong same-hand leap avoidance
                                if d_col == 1 and {col_fingers[c0], col_fingers[c1]} in WEAK_FINGER_PAIRS:
                                    # Penalize weak-finger trill oscillation (a->b->a) much harder than a passing stair step
                                    is_trill_turn = prev.prev2_single_col == c1
                                    step_cost += (4.8 if is_trill_turn else 0.95) * w_erg
                            # Wide cross-keyboard leap (>=3 lanes) without large pitch jump
                            if d_col >= 3:
                                large_pitch = (
                                    cue.pitch is not None
                                    and prev.prev_mel_pitch is not None
                                    and abs(cue.pitch - prev.prev_mel_pitch) >= 9.0
                                )
                                if not large_pitch:
                                    step_cost += (2.40 if d_col >= 4 else (1.15 if n_cols <= 4 else 1.75)) * w_erg
                    elif prev.prev_t > -1e8 and fast:
                        # Melody-voice continuity across chord<->single boundaries: keeps the lead
                        # line smooth in reference chords so stripped single-note repeats stay fluent!
                        c0, c1 = prev.mel_col, mel_col
                        h0, h1 = col_hands[c0], col_hands[c1]
                        d_col = abs(c1 - c0)
                        if d_col == 1:
                            step_cost -= 0.40 * w_erg
                        if h0 == h1 and h0 in ("L", "R") and d_col >= 2:
                            step_cost += 1.75 * w_erg
                        if d_col >= 3:
                            large_pitch = (
                                cue.pitch is not None
                                and prev.prev_mel_pitch is not None
                                and abs(cue.pitch - prev.prev_mel_pitch) >= 9.0
                            )
                            if not large_pitch:
                                step_cost += (1.50 if d_col >= 4 else 1.05) * w_erg

                    # Chord ergonomics
                    if len(cols) >= 2:
                        step_cost += _chord_ergo_cost(cols, col_hands, col_fingers, n_cols, fast) * w_erg

                    # Running L/R strain & cumulative hand balance
                    new_sl = base_sl + add_l
                    new_sr = base_sr + add_r
                    new_hl = prev.hand_l_count + add_l
                    new_hr = prev.hand_r_count + add_r
                    if new_hl + new_hr >= 6.0:
                        skew = abs(new_hl - new_hr) / (new_hl + new_hr)
                        if skew > 0.05:
                            step_cost += (skew - 0.05) * (3.8 + 2.8 * collapse_sev) * w_erg
                    strain_diff = abs(new_sl - new_sr)
                    if strain_diff > 1.5:
                        step_cost += 0.35 * (strain_diff - 1.5) * w_erg

                    # ── 5. Original Model Respect When Confidence Is Low (Phase A) ──
                    if orig_trust > 0.05:
                        if cols_set == orig_set:
                            step_cost -= 2.45 * orig_trust
                        else:
                            overlap_orig = len(cols_set & orig_set) / max(1, len(cols_set | orig_set))
                            step_cost -= 0.85 * overlap_orig * orig_trust

                    # Build next beam state
                    h_ends = list(prev.hold_ends)
                    fx_h_ends = list(prev.fx_hold_ends)
                    l_times = list(prev.last_col_t)
                    c_counts = list(prev.col_counts)
                    for ci, c in enumerate(cols):
                        if inst.is_hold[ci]:
                            h_ends[c] = max(h_ends[c], inst.end_times[ci])
                        if inst.is_fx_hold[ci]:
                            fx_h_ends[c] = max(fx_h_ends[c], inst.end_times[ci])
                        l_times[c] = inst.end_times[ci]
                        c_counts[c] += 1

                    if cue.pitch is not None and cue.pitch_conf >= 0.28:
                        n_mel_t = inst.t
                        n_mel_p = cue.pitch
                        n_mel_c = mel_col
                        n_mel_conf = cue.pitch_conf
                        n_mel_sg = cue.sound_group
                    else:
                        n_mel_t = prev.prev_mel_t
                        n_mel_p = prev.prev_mel_pitch
                        n_mel_c = prev.prev_mel_col
                        n_mel_conf = prev.prev_mel_conf
                        n_mel_sg = prev.prev_mel_sg

                    sg_target = mel_col if cue.pitch_conf >= 0.28 else cols[0]
                    next_candidates.append(
                        _BeamState(
                            cost=prev.cost + step_cost,
                            cols=cols,
                            mel_col=mel_col,
                            hold_ends=tuple(h_ends),
                            fx_hold_ends=tuple(fx_h_ends),
                            last_col_t=tuple(l_times),
                            prev_t=inst.t,
                            prev_hand=col_hands[cols[0]] if len(cols) == 1 else None,
                            prev_single_col=cols[0] if len(cols) == 1 else None,
                            prev2_single_col=(prev.prev_single_col if (len(cols) == 1 and dt <= 400.0) else None),
                            prev_mel_t=n_mel_t,
                            prev_mel_pitch=n_mel_p,
                            prev_mel_col=n_mel_c,
                            prev_mel_conf=n_mel_conf,
                            prev_mel_sg=n_mel_sg,
                            strain_l=new_sl,
                            strain_r=new_sr,
                            hand_l_count=new_hl,
                            hand_r_count=new_hr,
                            col_counts=tuple(c_counts),
                            sg_last=_update_sg(prev.sg_last, cue.sound_group, sg_target),
                            back_idx=bi,
                        )
                    )

            if not next_candidates:
                # Should never happen thanks to hard-eps fallback; keep original safely.
                fallback_prev = prev_layer[0]
                next_candidates = [
                    _BeamState(
                        cost=fallback_prev.cost,
                        cols=inst.orig_cols,
                        mel_col=inst.orig_cols[0],
                        hold_ends=fallback_prev.hold_ends,
                        fx_hold_ends=fallback_prev.fx_hold_ends,
                        last_col_t=fallback_prev.last_col_t,
                        prev_t=inst.t,
                        prev_hand=None,
                        prev_single_col=None,
                        prev2_single_col=None,
                        prev_mel_t=fallback_prev.prev_mel_t,
                        prev_mel_pitch=fallback_prev.prev_mel_pitch,
                        prev_mel_col=fallback_prev.prev_mel_col,
                        prev_mel_conf=fallback_prev.prev_mel_conf,
                        prev_mel_sg=fallback_prev.prev_mel_sg,
                        strain_l=fallback_prev.strain_l,
                        strain_r=fallback_prev.strain_r,
                        hand_l_count=fallback_prev.hand_l_count,
                        hand_r_count=fallback_prev.hand_r_count,
                        col_counts=fallback_prev.col_counts,
                        sg_last=fallback_prev.sg_last,
                        back_idx=0,
                    )
                ]

            # Prune beam while keeping structural diversity (distinct current cols + melody col).
            next_candidates.sort(key=lambda st: st.cost)
            pruned: list[_BeamState] = []
            seen_keys: set[tuple[tuple[int, ...], int, int | None]] = set()
            for st in next_candidates:
                key = (st.cols, st.mel_col, st.prev_mel_col)
                if key in seen_keys:
                    continue
                seen_keys.add(key)
                pruned.append(st)
                if len(pruned) >= beam_width:
                    break
            layers.append(pruned)

        # Backtrack best path for this chunk [seg_start, seg_end)
        best_state = layers[-1][0]
        cursor = 0
        for step_offset in range(seg_end - seg_start - 1, -1, -1):
            st = layers[step_offset + 1][cursor]
            inst_i = seg_start + step_offset
            chosen_cols[inst_i] = st.cols
            chosen_mel[inst_i] = st.mel_col
            cursor = st.back_idx

        # Populate section / loop memory from newly finalized chunk instants!
        for inst_i in range(seg_start, seg_end):
            inst = instants[inst_i]
            s_idx = inst.section_idx
            if s_idx in ref_sections:
                rel_b = inst.beat - spans[s_idx]["startBeat"]
                slot = MemorySlot(
                    rel_beat=rel_b,
                    mel_col=chosen_mel[inst_i],
                    all_cols=frozenset(chosen_cols[inst_i]),
                    pitch=inst.cue.pitch,
                    pitch_conf=inst.cue.pitch_conf,
                    sound_group=inst.cue.sound_group,
                )
                lst, bts = section_memory.setdefault(s_idx, ([], []))
                lst.append(slot)
                bts.append(rel_b)
            if s_idx in loop_memory_bars:
                lb_beats = loop_memory_bars[s_idx] * tempo.beats_per_bar
                rel_b = inst.beat - spans[s_idx]["startBeat"]
                if rel_b < lb_beats - 1e-4:
                    slot = MemorySlot(
                        rel_beat=rel_b,
                        mel_col=chosen_mel[inst_i],
                        all_cols=frozenset(chosen_cols[inst_i]),
                        pitch=inst.cue.pitch,
                        pitch_conf=inst.cue.pitch_conf,
                        sound_group=inst.cue.sound_group,
                    )
                    lst, bts = loop_memory.setdefault(s_idx, ([], []))
                    lst.append(slot)
                    bts.append(rel_b)

        # Carry forward the committed best state cleanly into the next chunk.
        cur_beam = [
            _BeamState(
                cost=0.0,
                cols=best_state.cols,
                mel_col=best_state.mel_col,
                hold_ends=best_state.hold_ends,
                fx_hold_ends=best_state.fx_hold_ends,
                last_col_t=best_state.last_col_t,
                prev_t=best_state.prev_t,
                prev_hand=best_state.prev_hand,
                prev_single_col=best_state.prev_single_col,
                prev2_single_col=best_state.prev2_single_col,
                prev_mel_t=best_state.prev_mel_t,
                prev_mel_pitch=best_state.prev_mel_pitch,
                prev_mel_col=best_state.prev_mel_col,
                prev_mel_conf=best_state.prev_mel_conf,
                prev_mel_sg=best_state.prev_mel_sg,
                strain_l=best_state.strain_l,
                strain_r=best_state.strain_r,
                hand_l_count=best_state.hand_l_count,
                hand_r_count=best_state.hand_r_count,
                col_counts=best_state.col_counts,
                sg_last=best_state.sg_last,
                back_idx=-1,
            )
        ]
        seg_start = seg_end

    # Apply optimized key lanes while preserving all other note fields verbatim.
    new_lane_by_idx: dict[int, int] = {}
    reassigned = 0
    for inst, cols in zip(instants, chosen_cols):
        for note_idx, col in zip(inst.note_indices, cols):
            new_lane = col_to_lane[col]
            if new_lane != notes[note_idx]["lane"]:
                reassigned += 1
            new_lane_by_idx[note_idx] = new_lane

    out = [
        {**n, "lane": new_lane_by_idx[i]} if i in new_lane_by_idx else n
        for i, n in enumerate(notes)
    ]
    out.sort(key=lambda n: (float(n["t"]), int(n["lane"])))

    melody_instants = sum(1 for inst in instants if inst.cue.pitch_conf >= 0.30)
    report: dict[str, Any] = {
        "version": int(m_cfg["version"]),
        "reassignedNotes": reassigned,
        "totalNotes": len(out),
        "melodyInstants": melody_instants,
        "repeatLinks": len(repeat_links),
        "loopSections": len(loop_memory_bars),
        "collapseRepaired": collapsed,
        **({"densityDrift": density_drift} if density_drift else {}),
    }
    return out, report
