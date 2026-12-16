"""A/B of Mapperatorinator charts on the same song (server/rhythm_server/mapper/quality.py,
docs/MAPPER_QUALITY.md).

    python scripts/mapper_quality.py --analysis analysis.json --mode 4K --osu out.osu --ab musicality
    python scripts/mapper_quality.py --analysis analysis.json --mode 6K --osu a=base.osu --osu b=lookback04.osu
    python scripts/mapper_quality.py --analysis analysis.json --mode 4K --chart chart.json

--osu: an .osu the model made (its raw output), made into our chart the way the app makes it
(charts.make_chart on the timing the model found, as for a song's first chart; no tier retry, no
silence cut). With --ab musicality each .osu is made twice, musicality off and on, so the model's
output is the same on both sides. Several --osu (label=path) go through the same conversion, for an
A/B of the model's own settings (lookback, an adapter, a source). --chart: notes already made (a
chart JSON, or a list of notes). Only numbers are printed: no song or chart leaves the machine.
Needs the server package (`pip install -e ./server`).
"""

from __future__ import annotations

import argparse
import copy
import json
import sys
from pathlib import Path
from typing import Any

from rhythm_server.formats.osu import parse_osu
from rhythm_server.mapper import charts
from rhythm_server.mapper.quality import evaluate, headline
from rhythm_server.mapper.runtime import mapper_config
from rhythm_server.mapper.steady import settled_timing


def chart_from_osu(osu_text: str, analysis: dict[str, Any], key_mode: str, difficulty: str, cfg: dict[str, Any]) -> dict[str, Any]:
    """Our chart of an .osu the model made with its own timing (Mapper.generate's first chart)."""
    model = parse_osu(osu_text).timing
    found, fixed, steadied, moves = settled_timing(model, analysis.get("onsets", []), float(analysis["durationMs"]), True, True)
    if found is model:
        found = None
    level = charts.target_level(key_mode, difficulty, None)
    return charts.make_chart(
        analysis, key_mode, difficulty, level, 1, "c-ab", cfg, {"title": "A/B"}, osu_text, {"seconds": 0.0}, None, None, [],
        found_timing=found, timing_fixed=fixed or None, timing_steady=steadied, moves=moves,
    )


def with_musicality(cfg: dict[str, Any], on: bool) -> dict[str, Any]:
    out = copy.deepcopy(cfg)
    out.setdefault("musicality", {})["enabled"] = on
    return out


def table(rows: dict[str, dict[str, Any]]) -> str:
    names = list(rows)
    keys = list(next(iter(rows.values())))
    width = max(len(k) for k in keys)
    lines = [" " * width + "".join(f"{n:>16}" for n in names)]
    for k in keys:
        cells = []
        for n in names:
            v = rows[n][k]
            cells.append(f"{'-' if v is None else (f'{v:.3f}' if isinstance(v, float) else v):>16}")
        lines.append(f"{k:<{width}}" + "".join(cells))
    return "\n".join(lines)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--analysis", required=True, type=Path)
    ap.add_argument("--mode", required=True, help="key mode of the charts (4K, 4K+FX, 5K, 6K, 6K+FX, 8K)")
    ap.add_argument("--difficulty", default="HARD")
    ap.add_argument("--osu", action="append", default=[], help="[label=]path of a raw .osu")
    ap.add_argument("--chart", action="append", default=[], help="[label=]path of a chart JSON (or a list of notes)")
    ap.add_argument("--ab", choices=["musicality"], help="make each .osu with the setting off and on")
    ap.add_argument("--json", type=Path, help="write the full reports here")
    a = ap.parse_args()
    analysis = json.loads(a.analysis.read_text(encoding="utf-8"))
    cfg = mapper_config()

    def labelled(spec: str) -> tuple[str, Path]:
        label, _, path = spec.rpartition("=")
        return (label or Path(path).stem), Path(path)

    reports: dict[str, dict[str, Any]] = {}
    for spec in a.osu:
        label, path = labelled(spec)
        text = path.read_text(encoding="utf-8-sig")
        variants = [(f"{label}:off", with_musicality(cfg, False)), (f"{label}:on", with_musicality(cfg, True))] if a.ab else [(label, cfg)]
        for name, c in variants:
            chart = chart_from_osu(text, analysis, a.mode, a.difficulty, c)
            reports[name] = evaluate(chart["notes"], analysis, a.mode, a.difficulty)
    for spec in a.chart:
        label, path = labelled(spec)
        data = json.loads(path.read_text(encoding="utf-8"))
        notes = data["notes"] if isinstance(data, dict) else data
        reports[label] = evaluate(notes, analysis, a.mode, a.difficulty)
    if not reports:
        ap.error("give --osu or --chart")
    print(f"{a.mode} {a.difficulty}")
    print(table({k: headline(v) for k, v in reports.items()}))
    if a.json:
        a.json.write_text(json.dumps(reports, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    sys.exit(main())
