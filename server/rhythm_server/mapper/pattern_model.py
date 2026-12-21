"""Runtime lookup for EZ2ON/DJMAX pattern-sequence transitions and commercial LN priors.

Reads only the compact statistical tables in `pattern_coefficients.py` (~20 KB, O(1) lookup).
"""

from __future__ import annotations

from typing import Any

from .pattern_coefficients import META as PATTERN_META, TABLES as _TABLES

FAST_MS = 240.0


class PatternPrior:
    """Fast per-key-count accessor for precomputed commercial transition & chord log-odds."""

    __slots__ = ("k", "order1", "order2", "chord2", "chord3", "chord_mask", "ln")

    def __init__(self, k: int):
        table = _TABLES.get(str(k))
        self.k = k
        if table is None:
            self.order1 = None
            self.order2 = None
            self.chord2: dict[tuple[int, int], float] = {}
            self.chord3: dict[tuple[int, int, int], float] = {}
            self.chord_mask: dict[int, float] = {}
            self.ln: dict[str, float] = {
                "shareP50": 0.045,
                "shareP90": 0.125,
                "shareP95": 0.16,
                "beatsP10": 0.5,
                "beatsP50": 0.75,
                "beatsP90": 2.0,
                "releaseGapP05Ms": 85.0,
                "releaseGapP10Ms": 98.0,
                "releaseGapP25Ms": 155.0,
                "releaseGapP50Ms": 240.0,
                "maxSimP95": 3.0,
            }
            return
        self.order1 = table["order1"]
        self.order2 = table["order2"]
        self.chord2 = {tuple(int(x) for x in key.split(",")): float(v) for key, v in table["chord2"].items()}
        self.chord3 = {tuple(int(x) for x in key.split(",")): float(v) for key, v in table["chord3"].items()}
        self.chord_mask = {}
        for (a, b), v in self.chord2.items():
            self.chord_mask[(1 << a) | (1 << b)] = v
        for (a, b, c), v in self.chord3.items():
            self.chord_mask[(1 << a) | (1 << b) | (1 << c)] = v
        self.ln = {key: float(v) for key, v in table["ln"].items()}

    def single_log_odds(self, prev2: int | None, prev1: int, nxt: int, fast: bool) -> float:
        """Centered log-odds (>0 preferred, <0 discouraged) for single-note step prev2->prev1->nxt."""
        if self.order1 is None:
            return 0.0
        f = 1 if fast else 0
        if prev2 is not None and self.order2 is not None:
            return float(self.order2[f][prev2][prev1][nxt])
        return float(self.order1[f][prev1][nxt])

    def chord_log_odds(self, cols: tuple[int, ...] | int) -> float:
        """Centered log-odds for a 2-note or 3-note chord shape (tuple of cols or bitmask)."""
        if isinstance(cols, int):
            return self.chord_mask.get(cols, 0.0)
        n = len(cols)
        if n == 2:
            a, b = (cols[0], cols[1]) if cols[0] < cols[1] else (cols[1], cols[0])
            return self.chord2.get((a, b), 0.0)
        if n == 3:
            key = tuple(sorted(cols))
            return self.chord3.get((key[0], key[1], key[2]), 0.0)
        return 0.0


_CACHE: dict[int, PatternPrior] = {}


def prior_for(key_count: int) -> PatternPrior:
    p = _CACHE.get(key_count)
    if p is None:
        p = PatternPrior(key_count)
        _CACHE[key_count] = p
    return p


def ln_priors(key_count: int) -> dict[str, float]:
    return dict(prior_for(key_count).ln)


def meta() -> dict[str, Any]:
    return dict(PATTERN_META)
