"""How a chart plays against its song: numbers to compare charts of the same song (an A/B of a
setting, an adapter or a source), not a grade of one chart (docs/MAPPER_QUALITY.md).

Everything is read from the chart's notes and the song's analysis (onsets with pitch, melody,
harmonic and sustainEnd; sections with group, confidence and energy). Nothing is fitted to players
yet, so there is no total score: each part says what it counts.

    melody    consecutive single notes on melodic onsets: the lane moves the way the pitch does
    repeat    sections of a confident group against its first one: the same instants keep their
              lanes, their chord sizes (counted apart), and the second's notes per first's
    hands     the key notes' load by hand (left, right, thumb)
    jacks     the same lane again within the tier's minJackMs (config/difficulty.json)
    holds     holds on sounds that do not last, and taps on sounds that do
    density   notes per second by section against the section's energy
    lanes     each key lane's share of the notes
    timing    instants with no analysed onset near them

The side (FX) lanes of 4K+FX and 6K+FX are left out of every part but `timing`.
"""

from __future__ import annotations

import math
from bisect import bisect_left
from collections import Counter
from typing import Any

from ..chart.lanes import lane_infos
from ..config import difficulty_config

#: confidence a section group needs to count as a repeat (as the stage's phrase memory and
#: musicality.py take it)
REPEAT_CONFIDENCE = 0.55
#: a note within this of an analysed onset is that onset's sound
MATCH_MS = 35.0
#: an instant with no onset this near is off the audio
OFF_AUDIO_MS = 60.0
#: what counts as a melodic onset: its melody and harmonic salience at least this
MELODIC = 0.5
#: a pitch step smaller than this (semitones) is no step
MIN_STEP = 0.5
#: consecutive melody notes further apart than this are no line
MAX_GAP_MS = 600.0
#: notes of a section and of its repeat at the same place within this are the same instant
ALIGN_MS = 35.0
#: a sound shorter than this is short (a hold on it does not follow the sound)
SHORT_SOUND_MS = 120.0
#: a sound at least this long is sustained (a tap on it does not follow the sound)
LONG_SOUND_MS = 500.0


def _share(n: int, d: int) -> float | None:
    return round(n / d, 4) if d else None


def _instants(notes: list[dict[str, Any]], lanes: set[int]) -> list[tuple[float, tuple[int, ...]]]:
    """The chart's key notes by instant: (time, lanes sorted)."""
    by_t: dict[float, set[int]] = {}
    for n in notes:
        if int(n["lane"]) in lanes:
            by_t.setdefault(round(float(n["t"]), 3), set()).add(int(n["lane"]))
    return [(t, tuple(sorted(by_t[t]))) for t in sorted(by_t)]


class _Onsets:
    def __init__(self, onsets: list[dict[str, Any]]):
        self.items = sorted((o for o in onsets if "t" in o), key=lambda o: float(o["t"]))
        self.times = [float(o["t"]) for o in self.items]

    def near(self, t: float, within: float) -> dict[str, Any] | None:
        i = bisect_left(self.times, t)
        best = None
        for j in (i - 1, i):
            if 0 <= j < len(self.times) and abs(self.times[j] - t) <= within and (best is None or abs(self.times[j] - t) < abs(self.times[best] - t)):
                best = j
        return self.items[best] if best is not None else None


def _melodic(o: dict[str, Any] | None) -> bool:
    return bool(o) and o.get("pitch") is not None and float(o.get("melody") or 0) >= MELODIC and float(o.get("harmonic") or 0) >= MELODIC


def melody_direction(instants, onsets: _Onsets, pos: dict[int, float]) -> dict[str, Any]:
    pairs = agree = flat = 0
    prev = None
    for t, ls in instants:
        o = onsets.near(t, MATCH_MS)
        cur = (t, ls[0], float(o["pitch"])) if len(ls) == 1 and _melodic(o) else None
        if cur and prev and cur[0] - prev[0] <= MAX_GAP_MS and abs(cur[2] - prev[2]) >= MIN_STEP:
            pairs += 1
            move = pos[cur[1]] - pos[prev[1]]
            if move == 0:
                flat += 1
            elif (move > 0) == (cur[2] > prev[2]):
                agree += 1
        prev = cur
    return {"pairs": pairs, "agree": agree, "sameLane": flat, "share": _share(agree, pairs)}


def repeat_consistency(instants, sections: list[dict[str, Any]]) -> dict[str, Any]:
    groups: dict[str, list[dict[str, Any]]] = {}
    for s in sorted(sections, key=lambda s: float(s.get("t", 0))):
        g = str(s.get("group") or "").strip()
        if g and float(s.get("confidence") or 0) >= REPEAT_CONFIDENCE and s.get("endT") is not None:
            groups.setdefault(g, []).append(s)
    times = [t for t, _ in instants]

    def inside(s: dict[str, Any]) -> list[tuple[float, tuple[int, ...]]]:
        a, b = bisect_left(times, float(s["t"])), bisect_left(times, float(s["endT"]))
        return [(t - float(s["t"]), ls) for t, ls in instants[a:b]]

    pairs = matched = identical = overlap = same_size = more = fewer = ref_notes = rep_notes = 0
    for members in groups.values():
        if len(members) < 2:
            continue
        ref = inside(members[0])
        ref_times = [t for t, _ in ref]
        for later in members[1:]:
            pairs += 1
            rep = inside(later)
            ref_notes += sum(len(ls) for _, ls in ref)
            rep_notes += sum(len(ls) for _, ls in rep)
            for t, ls in rep:
                i = bisect_left(ref_times, t - ALIGN_MS)
                if i >= len(ref_times) or ref_times[i] > t + ALIGN_MS:
                    continue
                matched += 1
                a, b = set(ref[i][1]), set(ls)
                identical += a == b
                overlap += bool(a & b)
                same_size += len(a) == len(b)
                more += len(b) > len(a)
                fewer += len(b) < len(a)
    return {
        "pairs": pairs, "matched": matched,
        "identical": _share(identical, matched), "overlap": _share(overlap, matched), "sameSize": _share(same_size, matched),
        # chord size of the repeat against the first: counted apart, as a different size can never be identical
        "chordSize": {"same": same_size, "more": more, "fewer": fewer},
        "notesRatio": round(rep_notes / ref_notes, 3) if ref_notes else None,
    }


def evaluate(notes: list[dict[str, Any]], analysis: dict[str, Any], key_mode: str, difficulty: str = "HARD",
             sections: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """The parts above for a chart's notes ({"t", "lane", "type", "endT"}) on its song's analysis."""
    infos = lane_infos(key_mode)
    keys = [l for l in infos if l.kind == "key"]
    key_set = {l.index for l in keys}
    pos = {l.index: l.pos for l in keys}
    onsets = _Onsets(analysis.get("onsets") or [])
    sections = sections if sections is not None else list(analysis.get("sections") or [])
    key_notes = [n for n in notes if int(n["lane"]) in key_set]
    instants = _instants(notes, key_set)
    out: dict[str, Any] = {"keyMode": key_mode, "notes": len(notes), "keyNotes": len(key_notes), "instants": len(instants)}

    out["melody"] = melody_direction(instants, onsets, pos)
    out["repeat"] = repeat_consistency(instants, sections)

    load = Counter({"L": 0, "R": 0, "T": 0})
    hand = {l.index: l.hand for l in keys}
    for n in key_notes:
        load[hand[int(n["lane"])]] += 1
    lr = load["L"] + load["R"]
    out["hands"] = {"left": load["L"], "right": load["R"], "thumb": load["T"], "leftShare": _share(load["L"], lr)}

    min_jack = float((difficulty_config()["presets"].get(difficulty) or {}).get("minJackMs", 100.0))
    last: dict[int, float] = {}
    jacks = 0
    for n in sorted(key_notes, key=lambda n: float(n["t"])):
        lane, t = int(n["lane"]), float(n["t"])
        if lane in last and t - last[lane] < min_jack:
            jacks += 1
        last[lane] = float(n.get("endT") or t) if n.get("type") == "hold" else t
    out["jacks"] = {"minJackMs": min_jack, "count": jacks, "per100": round(100 * jacks / len(key_notes), 2) if key_notes else None}

    holds = [n for n in key_notes if n.get("type") == "hold"]
    taps = [n for n in key_notes if n.get("type") != "hold"]

    def sounds(notes):
        for n in notes:
            o = onsets.near(float(n["t"]), MATCH_MS)
            if o is not None:
                end = o.get("sustainEnd")
                yield max(0.0, float(end) - float(o["t"])) if end is not None else None

    # The original metric counts a matched onset without a detected tail
    # as short. Keep it comparable, but expose that group separately from
    # sounds whose duration was actually estimated. Ignore unmatched hits.
    hold_sounds = list(sounds(holds))
    tap_sounds = list(sounds(taps))
    unknown = hold_sounds.count(None)
    measured_short = sum(s is not None and s < SHORT_SOUND_MS for s in hold_sounds)
    out["holds"] = {
        "holds": len(holds), "holdShare": _share(len(holds), len(key_notes)),
        "matched": len(hold_sounds), "unknownSustain": unknown, "measuredShort": measured_short,
        "onMeasuredShortSound": _share(measured_short, len(hold_sounds) - unknown),
        "onShortSound": _share(measured_short + unknown, len(hold_sounds)),
        "tapsOnLongSound": _share(sum(s is not None and s >= LONG_SOUND_MS for s in tap_sounds), len(tap_sounds)),
    }

    rows = []
    for s in sorted(sections, key=lambda s: float(s.get("t", 0))):
        if s.get("endT") is None or float(s["endT"]) <= float(s["t"]):
            continue
        a, b = float(s["t"]), float(s["endT"])
        count = sum(a <= float(n["t"]) < b for n in key_notes)
        rows.append({"label": s.get("label"), "group": s.get("group"), "energy": s.get("energy"), "nps": round(count * 1000.0 / (b - a), 3)})
    with_energy = [r for r in rows if r["energy"] is not None]
    out["density"] = {"sections": rows, "energyCorrelation": _pearson([r["energy"] for r in with_energy], [r["nps"] for r in with_energy])}

    per_lane = Counter(int(n["lane"]) for n in key_notes)
    shares = [per_lane[l.index] / len(key_notes) if key_notes else 0.0 for l in keys]
    out["lanes"] = {"shares": [round(x, 4) for x in shares], "minOverEven": round(min(shares) * len(keys), 3) if key_notes else None,
                    "nearlyEmpty": sum(x < 0.02 for x in shares)}

    all_instants = sorted({round(float(n["t"]), 3) for n in notes})
    off = sum(onsets.near(t, OFF_AUDIO_MS) is None for t in all_instants)
    out["timing"] = {"offAudio": _share(off, len(all_instants))}
    return out


def _pearson(xs: list[float], ys: list[float]) -> float | None:
    if len(xs) < 3:
        return None
    mx, my = sum(xs) / len(xs), sum(ys) / len(ys)
    vx = sum((x - mx) ** 2 for x in xs)
    vy = sum((y - my) ** 2 for y in ys)
    if vx <= 0 or vy <= 0:
        return None
    return round(sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / math.sqrt(vx * vy), 3)


def headline(report: dict[str, Any]) -> dict[str, Any]:
    """The few numbers an A/B table shows."""
    r = report
    return {
        "notes": r["keyNotes"],
        "melodyDirection": r["melody"]["share"],
        "repeatIdentical": r["repeat"]["identical"],
        "repeatOverlap": r["repeat"]["overlap"],
        "repeatSameSize": r["repeat"]["sameSize"],
        "repeatNotesRatio": r["repeat"]["notesRatio"],
        "leftShare": r["hands"]["leftShare"],
        "jacksPer100": r["jacks"]["per100"],
        "holdShare": r["holds"]["holdShare"],
        "holdsOnShortSound": r["holds"]["onShortSound"],
        "holdsOnMeasuredShortSound": r["holds"]["onMeasuredShortSound"],
        "tapsOnLongSound": r["holds"]["tapsOnLongSound"],
        "densityVsEnergy": r["density"]["energyCorrelation"],
        "laneMinOverEven": r["lanes"]["minOverEven"],
        "offAudio": r["timing"]["offAudio"],
    }
