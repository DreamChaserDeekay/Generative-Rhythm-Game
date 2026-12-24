"""What is heard of a song, for the client's stage direction (client/src/stage/sound.ts)."""

from __future__ import annotations

from typing import Any


def sound_of(analysis: dict[str, Any]) -> dict[str, Any]:
    """The song's loudness over time and every sound's start (song ms, strength, its low and its high share):
    a tenth of the analysis, small enough to fetch as a play is made ready."""
    energy = analysis.get("energy") or {}
    onsets = []
    for o in analysis.get("onsets") or []:
        if "t" not in o:
            continue
        low, high = ([*(o.get("bands") or []), 0.0, 0.0, 0.0][k] for k in (0, 2))
        onsets.append([round(float(o["t"]), 1), round(float(o.get("strength") or 0.0), 3), round(float(low), 2), round(float(high), 2)])
    onsets.sort()
    return {
        "frameMs": float(energy.get("frameMs") or 100),
        "energy": [round(float(v), 3) for v in energy.get("values") or []],
        "onsets": onsets,
    }
