"""Conservative, optional alignment of the selected chart to its own audio.

Operate after fitting so this pass cannot trigger another decode. Only single key taps can
move independently. A confirmed global mismatch shifts the whole grid as one unit.
No BPM change, hold shortening or changes to the shared timing of other charts.
"""

from __future__ import annotations

import bisect
from collections import Counter, defaultdict
from collections.abc import Callable
from typing import Any

import numpy as np

from ..chart.lanes import lane_infos
from ..chart.tempo import TempoMap
from ..difficulty.estimator import effective_nps, lane_hands, level_for
from ..difficulty.tiers import resolve_tier
from .audio_evidence import Evidence, listen
from .musicality import settings as musicality_settings

VERSION = 1
Note = dict[str, Any]


def _nearest(times: list[float], t: float) -> int:
    i = bisect.bisect_left(times, t)
    if i and (i == len(times) or t - times[i-1] <= times[i] - t):
        return i - 1
    return i


class _Board:
    """Small mutable occupancy index. Check both sides of a proposed key and its FX hand."""

    def __init__(self, notes: list[Note], key_mode: str, gap: float):
        self.notes = list(notes)
        self.lanes = lane_infos(key_mode)
        self.keys = [l.index for l in self.lanes if l.kind == "key"]
        self.fx = {l.hand: l.index for l in self.lanes if l.kind == "side"}
        self.gap = max(55.0, gap)
        self.by_lane: list[list[tuple[float, float, int]]] = [[] for _ in self.lanes]
        for i, n in enumerate(notes):
            self.by_lane[n["lane"]].append((n["t"], n.get("endT", n["t"]), i))
        self.edits: list[list[tuple[int, Note]]] = []

    def free(self, lane: int, t: float, moving: tuple[int, ...]) -> bool:
        for key in (lane, self.fx.get(self.lanes[lane].hand)):
            if key is None:
                continue
            spans = self.by_lane[key]
            j = bisect.bisect_left(spans, (t - self.gap,))
            for k in range(max(0, j - 1), len(spans)):
                start, end, i = spans[k]
                if start >= t + self.gap:
                    break
                if i not in moving and end > t - self.gap:
                    return False
        return True

    def spaced(self, t: float, moving: int) -> bool:
        """Check current head times, including any swing edits already made on other keys."""
        for spans in self.by_lane:
            k = bisect.bisect_left(spans, (t - 60,))
            while k < len(spans) and spans[k][0] < t + 60:
                start, _, i = spans[k]
                if i != moving and 0 < abs(start - t) < 60:
                    return False
                k += 1
        return True

    def commit(self, changes: list[tuple[int, Note]]) -> None:
        for i, n in changes:
            prev = self.notes[i]
            self.by_lane[prev["lane"]].remove((prev["t"], prev["t"], i))
            bisect.insort(self.by_lane[n["lane"]], (n["t"], n["t"], i))
            self.notes[i] = n
        self.edits.append(changes)

    def rows(self) -> dict[float, list[int]]:
        rows = defaultdict(list)
        for i, n in enumerate(self.notes):
            rows[n["t"]].append(i)
        return dict(sorted(rows.items()))


def _offsets(board: _Board, tempo: TempoMap, ticks: list[float], rows: dict[float, list[int]],
             times: list[float]) -> dict[float, float]:
    """A repeated push or delay on the same subdivision, never a whole-song shift.

    Require at least two *other* observations in the local phrase. Unrelated isolated
    transients and onsets jittering around the beat must not bend a straight pattern.
    """
    phases: dict[int, list[tuple[float, float, float]]] = defaultdict(list)
    for t in ticks:
        beat = board.notes[rows[t][0]]["beat"]
        unit = round(beat * 4)
        if unit % 4 == 0 or abs(beat - unit/4) > .025:
            continue
        delta = times[_nearest(times, t)] - t
        if abs(delta) < min(48., .10 * tempo.beat_ms(beat)):
            phases[unit % 4].append((beat, t, delta))

    shifts = {}
    for group in phases.values():
        for j, (beat, t, delta) in enumerate(group):
            if abs(delta) < 12:
                continue
            nearby = [d for b, x, d in group[max(0, j-5):j+6] if x != t and abs(b-beat) <= 5]
            agree = sorted(d for d in nearby if d*delta > 0 and abs(delta-d) <= 8 and abs(d) >= 9)
            if len(agree) >= max(2, .55 * len(nearby)):
                size = min(18., abs(agree[len(agree)//2]), abs(delta), tempo.beat_ms(beat) * .04)
                shifts[t] = round(t + (size if delta > 0 else -size), 3)
    return shifts


def _move_taps(board: _Board, tempo: TempoMap, audio: dict[float, Evidence],
               onsets: list[Note], times: list[float], protected: set[float],
               quiet: list[tuple[float, float]], duration: float,
               sample: Callable[[list[float]], dict[float, Evidence]]) -> None:
    """An unsupported subdivision may reinforce a clear nearby accent, never a global offset."""
    rows = board.rows()
    ticks = list(rows)
    largest = min(3, max(sum(board.notes[i]["lane"] in board.keys for i in row) for row in rows.values()))
    shifts = _offsets(board, tempo, ticks, rows, times)
    swing = []
    candidates = []
    for j in range(1, len(ticks) - 1):
        t = ticks[j]
        if len(rows[t]) != 1 or t in protected:
            continue
        i = rows[t][0]
        n = board.notes[i]
        if n["type"] != "tap" or n["lane"] not in board.keys:
            continue
        beat = n["beat"]
        step = tempo.beat_ms(beat) / 4
        if t in shifts:
            # Grid estimates can trail a real attack on the exact note. Even
            # repeated off-grid detections may be leakage from a second voice.
            if audio[t].percussion:
                continue
            dest = shifts[t]
            if ticks[j-1] < dest < ticks[j+1] and not any(a <= dest < b for a, b in quiet):
                swing.append((i, dest))
            continue

        # A very short, silent pickup can be the decoder splitting off
        # one key of an accent. Only consider the adjacent sixteenth
        # chord, never invent a new 32nd or roll it into another pickup.
        fine = (round(beat * 8) % 2 == 1 and abs(beat - round(beat * 8) / 8) <= .02
                and 60 <= step * .5 <= 100)
        if fine:
            step *= .5
        # Preserve beats, triplets, swung rhythms and any supported quiet attacks.
        if (abs(beat - round(beat)) < .04 or (not fine and abs(beat - round(beat * 4) / 4) > .035)
                or abs(times[_nearest(times, t)] - t) <= 42
                or audio[t].percussion or audio[t].attack >= .32 or audio[t].lead >= .32):
            continue
        div = 8 if fine else 4
        for offset in ((-1, 1) if fine else (-1, 1, -2, 2)):
            target_beat = (round(beat * div) + offset) / div
            grid = tempo.beat_to_ms(target_beat)
            if not 0 < grid < duration or not 45 <= abs(grid - t) <= 225:
                continue
            near = ticks[_nearest(ticks, grid)]
            occupied = abs(grid - near) <= min(20, step * .23)
            if fine and not occupied:
                continue
            if occupied:
                # Joining two instants costs a distinct stroke. Keep a
                # plausible late attack within half a subdivision separate.
                if abs(times[_nearest(times, t)] - t) <= min(.5 * step, 65.):
                    continue
                if abs(offset) > 1 or near in protected or near in shifts or len(rows[near]) >= largest:
                    continue
                chord = [board.notes[k] for k in rows[near]]
                if any(x["type"] != "tap" or x["lane"] not in board.keys for x in chord):
                    continue
                if fine and (len(chord) < 2 or audio[t].attack >= .25 or audio[near].attack < .75):
                    continue
                owners = [board.lanes[x["lane"]].hand for x in chord]
                if owners.count(board.lanes[n["lane"]].hand) >= (1 if len(chord) == 1 else 2):
                    continue
                if len(chord) == 1 and audio[near].attack < .6:
                    continue
                if abs(grid - ticks[j + offset]) > 20:
                    continue
                dest = near
            else:
                if (abs(near-grid) < max(60., .60 * step) or near in protected
                        or not ticks[j - 1] < grid < ticks[j + 1]):
                    continue
                dest = round(grid, 3)
            if any(a <= dest < b for a, b in quiet):
                continue
            k = _nearest(times, dest)
            dist = abs(times[k] - dest)
            if dist > min(23., .26 * step):
                continue
            mark = onsets[k]
            strength = float(mark.get("strength", 0.))
            attack = float(mark.get("attack", 1.))
            if attack < .36 and strength < .25:
                continue
            score = (not occupied, .6 * attack + min(strength, 1.) - audio[t].attack - .01 * dist)
            candidates.append((score, i, dest))

    # Verify the destination too, including any empty grid points. Read all
    # extra windows in one batch and reuse them for the melodic check.
    proposed = {dest for _, dest in swing} | {dest for _, _, dest in candidates}
    audio.update(sample(sorted(proposed.difference(audio))))

    def place(i: int, dest: float) -> bool:
        n = board.notes[i]
        e = audio[dest]
        if e.attack < .32 and e.lead < .32 and not e.percussion:
            return False
        if not board.spaced(dest, i) or not board.free(n["lane"], dest, (i,)):
            return False
        board.commit([(i, dict(n, t=dest, beat=round(tempo.ms_to_beat(dest), 6)))])
        return True

    for i, dest in swing:
        place(i, dest)

    # Sparse corrections only. Don't hollow out a stream to maximize onset coverage.
    locked: set[float] = set()
    for _, i, dest in sorted(candidates, reverse=True):
        if len(locked) // 2 >= max(1, int(len(ticks) * .10)):
            break
        n = board.notes[i]
        src = n["t"]
        if src in locked or dest in locked:
            continue
        if any(abs(src - t) < .44 * tempo.beat_ms(n["beat"]) for t in locked):
            continue
        if place(i, dest):
            locked.update((src, dest))


def _pitch(t: float, audio: dict[float, Evidence], onsets: list[Note],
           times: list[float]) -> tuple[float | None, float | None]:
    """Return the leading voice and independently reliable analyzer pitch, if any."""
    k = _nearest(times, t)
    o = onsets[k]
    original = None
    if (abs(times[k] - t) <= 35 and o.get("pitch") is not None and 24 <= float(o["pitch"]) <= 115
            and float(o.get("melody") or 0) >= .5 and float(o.get("harmonic") or 0) >= .5):
        original = float(o["pitch"])
    e = audio.get(t)
    if e is None or e.midi is None or e.lead < .36:
        return original, original
    if original is not None and abs(e.midi - original) > 1.2 and e.lead < .45:
        # A bass fundamental one octave below a simultaneous lead can win the
        # broadband pitch estimate. Preserve both readings in that case.
        if abs(e.midi - original - 12) > .55:
            return original, original
    return e.midi, original


def _steer(board: _Board, audio: dict[float, Evidence], onsets: list[Note],
           times: list[float], protected: set[float]) -> None:
    """Repair wrong-way steps in a lead line. First try exchanging the two keys.

    A non-melodic drum between the two does not necessarily end a line. Avoid
    destroying an existing step, both for the new voice and for the analyzer.
    """
    rows = board.rows()
    edges: dict[int, list[tuple[int, float]]] = defaultdict(list)
    pairs = []
    prev: list[tuple[int, float] | None] = [None, None]
    for t, row in rows.items():
        keys = [i for i in row if board.notes[i]["lane"] in board.keys]
        if not keys:  # A side sample alone is not the next melodic note.
            continue
        if len(keys) > 1:
            prev[1] = None
            # Don't break a line for a drum-only chord between melodic taps.
            if _pitch(t, audio, onsets, times)[0] is not None:
                prev[0] = None
            continue
        i = keys[0]
        for j, p in enumerate(_pitch(t, audio, onsets, times)):
            last = prev[j]
            if p is None:
                if j == 1:
                    prev[j] = None
                continue
            if last is not None:
                a, pitch = last
                dt = t - board.notes[a]["t"]
                if .5 <= abs(p - pitch) and dt <= 600:
                    edges[a].append((i, p - pitch))
                    edges[i].append((a, pitch - p))
                    if j == 0 and .85 <= abs(p - pitch) <= 16:
                        pairs.append((a, i, p - pitch))
            prev[j] = i, p

    counts = Counter(n["lane"] for n in board.notes)
    before = counts.copy()
    key_count = sum(counts[l] for l in board.keys)
    budget = max(1, key_count // 60)
    minimum = max(2, (key_count + 49) // 50)
    fixed = set()
    # Indices are stable edit identifiers, not necessarily chronological
    # after the timing pass. Check every key in both neighboring chords.
    order = list(rows)
    adjacent: dict[float, list[int]] = defaultdict(list)
    for t, nxt in zip(order, order[1:]):
        adjacent[t].extend(rows[nxt])
        adjacent[nxt].extend(rows[t])
    hand = {l.index: {"L": -1, "T": 0, "R": 1}[l.hand] for l in board.lanes}

    def movable(i: int) -> bool:
        n = board.notes[i]
        return n["type"] == "tap" and n["t"] not in protected and i not in fixed

    def safe(changes: dict[int, int]) -> bool:
        if any(not movable(i) for i in changes):
            return False
        diff = Counter(changes.values())
        diff.subtract(board.notes[i]["lane"] for i in changes)
        for key, d in diff.items():
            if ((d < 0 and counts[key] + d < max(minimum, before[key] - budget))
                    or (d > 0 and counts[key] + d > before[key] + budget)):
                return False
        # A pair may cross hands together. A one-sided change must not
        # increase the chart's existing imbalance between hands.
        balance = sum(counts[l] * hand[l] for l in board.keys)
        change = sum(d * hand[l] for l, d in diff.items())
        if abs(balance + change) > abs(balance):
            return False
        for i, new in changes.items():
            old = board.notes[i]["lane"]
            if not board.free(new, board.notes[i]["t"], tuple(changes)):
                return False
            for other, delta in edges[i]:
                lane = board.notes[other]["lane"]
                if (lane - old) * delta > 0 and (changes.get(other, lane) - new) * delta <= 0:
                    return False
            for k in adjacent[board.notes[i]["t"]]:
                prev = board.notes[k]["lane"]
                if prev not in board.keys or abs(board.notes[k]["t"] - board.notes[i]["t"]) >= 225:
                    continue
                neighbor = changes.get(k, prev)
                if neighbor == new:
                    return False
                # Reach is primarily a same-hand constraint. Alternating
                # hands may be further apart, especially with 6 or 8 keys.
                limit = 2 if board.lanes[neighbor].hand == board.lanes[new].hand else max(2, len(board.keys) // 2)
                if abs(neighbor-new) > max(limit, abs(prev-old)):
                    return False
        return True

    for a, b, delta in pairs:
        x, y = board.notes[a]["lane"], board.notes[b]["lane"]
        if delta * (y - x) > 0:
            continue
        options = []
        if x != y:
            options.append({a: y, b: x})
        for lane in board.keys:
            if (y - lane) * delta > 0:
                options.append({a: lane})
            if (lane - x) * delta > 0:
                options.append({b: lane})
        # A small change on both sides can be more playable than a leap
        # on one side of a melody, especially on wider keyboards.
        if movable(a) and movable(b):
            for la in board.keys:
                for lb in board.keys:
                    if (la != x and lb != y and (lb - la) * delta > 0
                            and max(abs(la-x), abs(lb-y)) <= 2):
                        options.append({a: la, b: lb})
        options.sort(key=lambda opt: sum(abs(board.notes[i]["lane"] - l) for i, l in opt.items()))
        for change in options:
            if safe(change):
                for i, lane in change.items():
                    counts[board.notes[i]["lane"]] -= 1
                    counts[lane] += 1
                board.commit([(i, dict(board.notes[i], lane=lane)) for i, lane in change.items()])
                fixed.update(change)
                break


def _common_delay(chart: dict, analysis: dict, pcm: np.ndarray, sr: int,
                  times: list[float]) -> float:
    """A single timing offset is exceptional. Demand independent agreement between
    the beat tracker, the analyzed attacks and the raw percussive waveform.
    """
    timing = chart["timing"]
    beats = analysis.get("beats") or []
    if (len(beats) < 16 or len(timing["tempoMap"]) != 1 or timing.get("stops")
            or analysis.get("overrides") or not (analysis.get("tempo") or {}).get("constant")):
        return 0.
    period = 60000 / timing["tempoMap"][0]["bpm"]
    # Ignore intros not covered by the chart. Use a bounded sample even on long tracks.
    first = chart["notes"][0]["t"]
    last = chart["notes"][-1]["t"]
    points = [b["t"] for b in beats if first - 40 <= b["t"] <= last + 40]
    if len(points) < 16 or points[-1] - points[0] < 6000:
        return 0.
    points = np.asarray(points[::max(1, len(points) // 128)])
    offset = timing["offsetMs"]
    grid = offset + np.rint((points - offset) / period) * period
    residuals = points - grid
    delay = round(float(np.median(residuals)), 1)
    if not 12 <= abs(delay) <= min(38, period * .105) or np.mean(np.abs(residuals - delay) <= 5) < .85:
        return 0.

    def support(shift: float) -> float:
        return sum(abs(times[_nearest(times, t)] - t) <= 9 for t in grid + shift) / len(grid)

    if support(delay) < max(.60, support(0) + .35):
        return 0.
    # The model can place its notes correctly even if its timing grid is
    # offset. Require improvement at actual note heads, not just beat lines.
    hits = sorted({n["t"] for n in chart["notes"]})
    hits = hits[::max(1, len(hits) // 256)]

    def error(shift: float) -> float:
        return sum(min(60., abs(times[_nearest(times, t + shift)] - (t + shift))) for t in hits) / len(hits)

    if error(0.) - error(delay) < .1 * abs(delay):
        return 0.
    # Reject a slowly swelling pad or a beat track inferred through silence.
    width = round(sr * .01)
    centers = np.rint((grid + delay) * (.001 * sr)).astype(int)
    centers = centers[(centers >= width) & (centers < len(pcm) - width)]
    if len(centers) < 12:
        return 0.
    windows = pcm[centers[:, None] + np.arange(-width, width)]
    energy = np.diff(windows.astype(np.float32), axis=1) ** 2
    if energy.ndim == 3:
        energy = energy.mean(axis=2)
    pre = energy[:, :round(.75 * width)].mean(axis=1)
    post = energy[:, width:].mean(axis=1)
    return delay if np.mean(post > 1.65 * pre + 1.e-8) >= .55 else 0.


def _translated(notes: list[Note], delta: float) -> list[Note]:
    result = []
    for n in notes:
        head = {**n, "t": round(n["t"] + delta, 3)}
        if "endT" in n:
            head["endT"] = round(n["endT"] + delta, 3)
        result.append(head)
    return result


def align(chart: dict[str, Any], analysis: dict[str, Any], cfg: dict[str, Any],
          pcm: np.ndarray, sr: int, quiet: list[tuple[float, float]]) -> tuple[list[Note], dict[float, float], dict]:
    """Return notes, a mapping for the model's hit accents and diagnostics. Never edit the input."""
    original = chart["notes"]
    meta = chart["meta"]
    mode = meta["keyMode"]
    onsets = sorted((o for o in analysis.get("onsets", ()) if "t" in o), key=lambda o: o["t"])
    times = [float(o["t"]) for o in onsets]
    params = resolve_tier(mode, meta["difficulty"], meta["generator"]["targetLevel"])
    stats = {"version": VERSION, "moved": 0, "relaned": 0, "joined": 0}
    if not times or not original or sr < 16000 or not len(pcm):
        return original, {}, stats

    hands = lane_hands(mode)

    def in_budget(ns: list[Note]) -> bool:
        eff, load = effective_nps(ns, hands)
        level, rating = level_for(eff, mode, params.level_table, params.level_factor)
        return (level == meta["level"] and abs(rating - meta["rating"]) <= .30
                and abs(load["L"] - .5) <= abs(meta["handLoad"]["L"] - .5) + .015)

    timing = chart["timing"]
    delay = _common_delay(chart, analysis, pcm, sr, times)
    if delay:
        shifted = _translated(original, delay)
        if (shifted[0]["t"] >= 0
                and max(n.get("endT", n["t"]) for n in shifted) < float(analysis["durationMs"])
                and not any(a <= m["t"] < b and not a <= n["t"] < b
                            for a, b in quiet for n, m in zip(original, shifted))
                and in_budget(shifted)):
            original = shifted
            timing = {**timing, "offsetMs": timing["offsetMs"] + delay}
            stats["phaseMs"] = delay

    board = _Board(original, mode, params.min_jack_ms)
    rows = board.rows()
    repeated = Counter(s["group"] for s in chart["sections"] if s.get("group") and s.get("confidence", 0) >= .55)
    spans = [(s["startBeat"], s["endBeat"]) for s in chart["sections"] if repeated[s.get("group")] > 1]
    protected = {n["t"] for n in original if any(a <= n["beat"] < b for a, b in spans)}
    targets = [t for t, row in rows.items() if t not in protected
               and any(original[i]["lane"] in board.keys for i in row)]

    def sample(ticks: list[float]) -> dict[float, Evidence]:
        return listen(pcm, sr, ticks)

    audio = sample(targets)
    tempo = TempoMap(timing)
    if not analysis.get("overrides"):
        # A move just outside a repeated section must not fill one of the
        # section's intentional rests, either.
        locked = [(tempo.beat_to_ms(a), tempo.beat_to_ms(b)) for a, b in spans]
        _move_taps(board, tempo, audio, onsets, times, protected, [*quiet, *locked], float(analysis["durationMs"]), sample)
    mus = musicality_settings(cfg)
    if mus and mus["melodyWeight"] > 0:
        _steer(board, audio, onsets, times, protected)
    if not board.edits:
        return original, {}, stats

    # A prefix of the edits is also a legal board. Shrink the budget instead of
    # changing the level or rerunning the expensive decoder near a tier boundary.
    size = len(board.edits)
    while size:
        ns = list(original)
        for edit in board.edits[:size]:
            for i, n in edit:
                ns[i] = n
        if in_budget(ns):
            moved = {n["t"]: m["t"] for n, m in zip(original, ns) if n["t"] != m["t"]}
            stats.update(moved=len(moved), joined=sum(t in rows for t in moved.values()),
                         relaned=sum(n["lane"] != m["lane"] for n, m in zip(original, ns)))
            return sorted(ns, key=lambda n: (n["t"], n["lane"])), moved, stats
        size //= 2
    return original, {}, stats
