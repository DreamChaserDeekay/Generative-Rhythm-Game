"""The chart evaluator (server/rhythm_server/mapper/quality.py) counts what it says on small made-up
charts: the melody's direction, a repeat's lanes and chord sizes, hands, jacks, holds and lanes."""

from __future__ import annotations

from rhythm_server.config import difficulty_config
from rhythm_server.mapper.quality import evaluate, headline


def _onset(t: float, pitch: float | None = None, melody: float = 1.0, sustain: float | None = None) -> dict:
    return {"t": t, "pitch": pitch, "melody": melody, "harmonic": 1.0, "sustainEnd": None if sustain is None else t + sustain}


def _tap(t: float, lane: int) -> dict:
    return {"t": t, "lane": lane, "type": "tap"}


def test_the_melody_counts_lanes_that_move_with_the_pitch() -> None:
    pitches = [60, 62, 64, 62, 60, 67]
    onsets = [_onset(i * 250.0, p) for i, p in enumerate(pitches)]
    # up, up, down, down, up: lanes 0 1 2 1 0 3 follow every step; 0 0 3 3 1 1 follows none
    follow = [_tap(i * 250.0, lane) for i, lane in enumerate([0, 1, 2, 1, 0, 3])]
    against = [_tap(i * 250.0, lane) for i, lane in enumerate([3, 2, 1, 2, 3, 0])]
    flat = [_tap(i * 250.0, lane) for i, lane in enumerate([0, 0, 1, 1, 2, 2])]
    analysis = {"onsets": onsets, "sections": []}
    assert evaluate(follow, analysis, "4K")["melody"] == {"pairs": 5, "agree": 5, "sameLane": 0, "share": 1.0}
    assert evaluate(against, analysis, "4K")["melody"]["agree"] == 0
    assert evaluate(flat, analysis, "4K")["melody"]["sameLane"] == 3
    # a chord or an onset that is not melodic is no part of a line
    quiet = {"onsets": [_onset(i * 250.0, p, melody=0.1) for i, p in enumerate(pitches)], "sections": []}
    assert evaluate(follow, quiet, "4K")["melody"]["pairs"] == 0


def test_a_repeat_is_held_against_its_first_section_and_chord_sizes_are_counted_apart() -> None:
    sections = [
        {"t": 0.0, "endT": 2000.0, "group": "C", "confidence": 0.8, "label": "chorus", "energy": 1.0},
        {"t": 2000.0, "endT": 4000.0, "group": "V", "confidence": 0.8, "label": "verse", "energy": 0.5},
        {"t": 4000.0, "endT": 6000.0, "group": "C", "confidence": 0.8, "label": "chorus", "energy": 1.0},
        # a group of low confidence is no repeat
        {"t": 6000.0, "endT": 8000.0, "group": "V", "confidence": 0.3, "label": "verse", "energy": 0.5},
    ]
    first = [_tap(0, 0), _tap(500, 1), _tap(500, 2), _tap(1000, 3), _tap(1500, 0)]
    # the same places: identical, a chord of one (fewer, overlapping), another lane, and one note fewer
    second = [_tap(4000, 0), _tap(4500, 1), _tap(5000, 2)]
    report = evaluate(first + second + [_tap(2500, 1), _tap(6500, 2)], {"onsets": [], "sections": sections}, "4K")["repeat"]
    assert report["pairs"] == 1 and report["matched"] == 3
    assert report["identical"] == round(1 / 3, 4) and report["overlap"] == round(2 / 3, 4)
    assert report["chordSize"] == {"same": 2, "more": 0, "fewer": 1}
    assert report["notesRatio"] == 0.6


def test_hands_jacks_holds_and_lanes() -> None:
    onsets = [_onset(0, sustain=50), _onset(400, sustain=900), _onset(800, sustain=50)]
    notes = [
        {"t": 0, "lane": 0, "type": "hold", "endT": 300},  # a hold on a short sound
        _tap(400, 3),  # a tap on a long sound
        _tap(800, 3),
        _tap(860, 3),  # 60 ms after the last: a jack under HARD's minJackMs
        _tap(1200, 1),
    ]
    r = evaluate(notes, {"onsets": onsets, "sections": []}, "4K", "HARD")
    assert r["hands"] == {"left": 2, "right": 3, "thumb": 0, "leftShare": 0.4}
    assert r["jacks"]["count"] == 1 and r["jacks"]["minJackMs"] == float(difficulty_config()["presets"]["HARD"]["minJackMs"])
    assert r["holds"]["onShortSound"] == 1.0 and r["holds"]["tapsOnLongSound"] == 0.5
    assert r["lanes"]["nearlyEmpty"] == 1  # lane 2 holds nothing
    assert r["timing"]["offAudio"] == round(1 / 5, 4)  # 1200 has no onset within 60 ms (860 has 800's)
    assert set(headline(r)) >= {"melodyDirection", "repeatIdentical", "leftShare", "jacksPer100"}


def test_hold_duration_separates_unknown_and_missing_onsets_from_short_sounds() -> None:
    onsets = [_onset(0), _onset(500, sustain=110), _onset(1000, sustain=120)]
    notes = [dict(t=t, lane=0, type="hold", endT=t + 250) for t in (0, 500, 1000, 1500)]
    r = evaluate(notes, {"onsets": onsets}, "4K")
    h = r["holds"]
    assert (h["holds"], h["matched"], h["unknownSustain"], h["measuredShort"]) == (4, 3, 1, 1)
    assert h["onShortSound"] == 0.6667  # existing metric still includes the unknown
    assert headline(r)["holdsOnMeasuredShortSound"] == .5
    unknown = evaluate(notes, {"onsets": onsets[:1]}, "4K")["holds"]
    assert unknown["onShortSound"] == 1. and unknown["onMeasuredShortSound"] is None


def test_side_lanes_count_only_for_timing() -> None:
    notes = [{"t": 0, "lane": 0, "type": "tap"}, _tap(100, 1), _tap(200, 4)]  # 4K+FX: 0 and 5 are FX
    r = evaluate(notes, {"onsets": [], "sections": []}, "4K+FX")
    assert r["keyNotes"] == 2 and r["hands"]["left"] == 1 and r["hands"]["right"] == 1
