"""Fit aggregate STANDARD note-density curves from an offline EZ2Pattern API snapshot.

Source: https://ez2pattern.kr/api/ez2on/v2/songs.json (https://ez2pattern.kr/api/docs).
Use only key count, level, BPM, note count and duration. Keep every variant of a song
in one fold. No chart sequences, names, ids or per-song records in the output.
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
from statistics import median

MODES = ("4K", "5K", "6K", "8K")
LEVELS = range(1, 21)


def examples(songs, mode):
    for song in songs:
        if song.get("isDeleted") or song.get("isCourseOnly"):
            continue
        mm, ss = map(int, song["playTime"].split(":"))
        duration = 60 * mm + ss
        if duration <= 0:
            continue
        group = int(song["id"])
        for variant in (song["patterns"]["standard"].get(mode) or {}).values():
            if variant and variant.get("level") in LEVELS and (variant.get("note") or 0) > 0:
                yield group, variant["level"], math.log(variant["note"] / duration)


def fit(rows):
    """Robust nondecreasing regression of log notes/s against level."""
    blocks = []
    for level in LEVELS:
        values = [y for _, x, y in rows if x == level]
        if not values:
            raise ValueError(f"Missing observations for level {level}")
        blocks.append((1, values))
        while len(blocks) >= 2 and median(blocks[-2][1]) > median(blocks[-1][1]):
            n, top = blocks.pop()
            m, bottom = blocks.pop()
            blocks.append((m + n, bottom + top))
    return [round(math.exp(median(values)), 3) for count, values in blocks for _ in range(count)]


def fit_tempo(rows, offsets):
    """Learn a shared tempo effect, then fit the residual curve by level.

    Cap the influence of exceptionally thin/dense charts. The effects of
    tempo and level are estimated solely on the training fold.
    """
    base = fit(rows)
    denom = sum(offsets[i] ** 2 for i, _, _ in rows)
    effect = 0. if not denom else sum(
        offsets[i] * max(-.45, min(.45, y - math.log(base[level - 1])))
        for i, level, y in rows
    ) / denom
    effect = round(effect, 4)
    return fit([(i, x, y - effect * offsets[i]) for i, x, y in rows]), effect


def train(songs):
    curves, effects = {}, {}
    offsets = {int(s["id"]): math.log(max(.5, min(2., (s.get("bpmMax") or 145) / 145)))
               for s in songs if not s.get("isDeleted") and not s.get("isCourseOnly")}
    for mode in MODES:
        rows = list(examples(songs, mode))
        errors = []
        base_errors = []
        for fold in range(5):
            learn = [row for row in rows if row[0] % 5 != fold]
            baseline = fit(learn)
            curve, effect = fit_tempo(learn, offsets)
            for group, level, y in rows:
                if group % 5 == fold:
                    predicted = curve[level - 1] * math.exp(effect * offsets[group])
                    errors.append(abs(predicted / math.exp(y) - 1))
                    base_errors.append(abs(baseline[level - 1] / math.exp(y) - 1))
        print(f"{mode}: {len(rows)} examples. Song-held-out median abs percentage error "
              f"{median(errors):.2%} (level only {median(base_errors):.2%})")
        curves[mode], effects[mode] = fit_tempo(rows, offsets)
    return curves, effects


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("--write", type=Path, help="Optional destination for the aggregate Python table")
    args = parser.parse_args()
    result, effects = train(json.loads(args.snapshot.read_text(encoding="utf-8-sig")))
    code = '\n'.join(f'    "{mode}": {tuple(v)},' for mode, v in result.items())
    output = ('"""STANDARD notes/s at 145 BPM, levels 1..20. Regenerate with scripts/fit_mapper_density.py."""\n\n'
              'DENSITY = {\n' + code + '\n}\n\nTEMPO_EXPONENT = ' + json.dumps(effects) + '\n')
    if args.write:
        args.write.write_text(output, encoding="utf-8", newline="\n")
    else:
        print(output)
