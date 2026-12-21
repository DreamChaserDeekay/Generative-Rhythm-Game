"""A/B of Mapperatorinator charts on the same song (server/rhythm_server/mapper/quality.py,
docs/MAPPER_QUALITY.md).

    python scripts/mapper_quality.py --analysis analysis.json --mode 4K --osu out.osu --ab musicality
    python scripts/mapper_quality.py --analysis analysis.json --mode 6K --osu a=base.osu --osu b=lookback04.osu
    python scripts/mapper_quality.py --analysis analysis.json --mode 4K --chart chart.json
    python scripts/mapper_quality.py --analysis analysis.json --mode 4K --chart chart.json --ab audioFollow --audio audio.flac

--osu: an .osu the model made (its raw output), made into our chart the way the app makes it
(charts.make_chart on the timing the model found, as for a song's first chart; no tier retry, no
silence cut). With --ab musicality each .osu is made twice, musicality off and on, so the model's
output is the same on both sides. Several --osu (label=path) go through the same conversion, for an
A/B of the model's own settings (lookback, an adapter, a source). --chart: notes already made (a
chart JSON, or a list of notes). --ab audioFollow uses each full, uncorrected GRG chart and
the same decoded audio as the game to isolate the last pass, without rerunning the mapper.
Give the corresponding canonical audio.flac. The optional --html listening page includes the full
audio and both charts. Keep this file local. Without --html only metrics are written.
Needs the server package (`pip install -e ./server`).
"""

from __future__ import annotations

import argparse
import copy
import json
import sys
from pathlib import Path
from typing import Any

import numpy as np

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


def note_alignment(notes: list[dict[str, Any]], analysis: dict[str, Any]) -> dict[str, Any]:
    """Distance to a detected onset per note, counting all keys of a chord.

    Keep both tails visible. A global phase correction can help many beats and
    still move a few ornaments farther from the nearest transient.
    """
    events = np.sort([float(o["t"]) for o in analysis.get("onsets", [])])
    heads = np.array([n["t"] for n in notes], dtype=float)
    if not events.size or not heads.size:
        return dict(meanErrorMs=None, p95ErrorMs=None, within10ms=None, beyond60ms=None)
    j = events.searchsorted(heads)
    dist = np.minimum(abs(heads - events[np.maximum(0, j - 1)]), abs(heads - events[np.minimum(j, len(events) - 1)]))
    return dict(meanErrorMs=round(float(dist.mean()), 3), p95ErrorMs=round(float(np.percentile(dist, 95)), 3),
                within10ms=int((dist <= 10).sum()), beyond60ms=int((dist > 60).sum()))


def write_listening_page(destination: Path, audio: Path, chart: dict[str, Any], after: list[dict[str, Any]],
                         analysis: dict[str, Any], pcm: np.ndarray, sr: int, stats: dict[str, Any]) -> None:
    """Write a self-contained local A/B. No source paths, API data, or network requests."""
    import base64

    from rhythm_server.chart.lanes import lane_infos
    from rhythm_server.chart.tempo import TempoMap

    meta, before = chart["meta"], chart["notes"]
    if not before or len(pcm) < 1:
        raise ValueError("the listening page requires audio and notes")
    tempo = TempoMap(chart["timing"])
    duration = len(pcm) * 1000 / sr
    delta = stats.get("phaseMs", 0.)
    beats = sorted(o["t"] for o in analysis.get("beats", []) if 0 <= o["t"] < duration)
    # Use the first measurable beat in the played region. Where there is
    # no independent beat reference, label the reference explicitly.
    anchor = grid = before[0]["t"]
    tracked = False
    for t in beats:
        if before[0]["t"] - 60 <= t <= before[-1]["t"] + 60:
            mapped = tempo.beat_to_ms(round(tempo.ms_to_beat(t)))
            if max(abs(mapped - t), abs(mapped + delta - t)) <= 96:
                anchor, grid, tracked = t, mapped, True
                break

    def envelope(wave, count):
        mono = np.abs(wave) if wave.ndim == 1 else np.max(np.abs(wave), axis=1)
        peaks = np.maximum.reduceat(mono, np.arange(count) * len(mono) // count)
        return np.rint(1000 * peaks / max(float(peaks.max()), 1.e-7)).astype(int).tolist()

    mid, radius = round(anchor * sr / 1000), round(.112 * sr)
    excerpt = np.zeros((2 * radius, *pcm.shape[1:]), dtype=pcm.dtype)
    lo, hi = max(0, mid - radius), min(len(pcm), mid + radius)
    excerpt[lo - mid + radius:hi - mid + radius] = pcm[lo:hi]

    def key(n, shift):
        return round(n["t"] + shift, 3), n["lane"]

    def rows(notes, shift, other):
        return [[n["t"], n["lane"], n.get("endT", n["t"]), int(key(n, shift) not in other)] for n in notes]

    a = rows(before, delta, {key(n, 0) for n in after})
    b = rows(after, 0, {key(n, delta) for n in before})
    labels, number = [], 0
    for lane in lane_infos(meta["keyMode"]):
        if lane.kind == "side":
            labels.append(lane.hand)
        else:
            number += 1
            labels.append(str(number))
    data = {
        "title": meta.get("title") or "Generative Rhythm", "mode": f'{meta["keyMode"]} {meta["difficulty"]}',
        "level": meta["level"], "model": meta["generator"].get("model", ""), "keys": len(labels), "labels": labels,
        "notes": [a, b], "delta": delta, "phase": [round(grid - anchor, 1), round(grid + delta - anchor, 1)],
        "tracked": tracked, "anchor": anchor, "beats": beats, "duration": duration,
        "peak": envelope(excerpt, 550), "mix": envelope(pcm, 960),
    }
    # JSON is a script data block. A track name must never be able to close it.
    encoded = json.dumps(data, separators=(",", ":"), allow_nan=False).replace("<", r"\u003c")
    template = Path(__file__).with_name("mapper_listen.html").read_text(encoding="utf-8")
    head, tail = template.split("@@AUDIO@@")
    with destination.open("x", encoding="utf-8", newline="\n") as out:
        out.write(head.replace("@@CHART@@", encoded))
        with audio.open("rb") as src:
            while chunk := src.read(3 * 65536):
                out.write(base64.b64encode(chunk).decode("ascii"))
        out.write(tail)


def audio_pair(chart: dict[str, Any], analysis: dict[str, Any], mode: str, cfg: dict[str, Any],
               pcm, sr: int, quiet: list[tuple[float, float]], *,
               listen: tuple[Path, Path] | None = None) -> dict[str, dict[str, Any]]:
    """Compare the very same chart before/after alignment. Do not readjust a chart twice."""
    from rhythm_server.mapper.audio_follow import align

    meta = chart.get("meta", {}) if isinstance(chart, dict) else {}
    gen = meta.get("generator") or {}
    if gen.get("name") != "mapperatorinator" or "targetLevel" not in gen or "audioFollow" in gen:
        raise ValueError("expected a full Mapperatorinator chart generated with audioFollow disabled")
    if meta.get("keyMode") != mode or meta.get("audioHash") != analysis.get("audioHash"):
        raise ValueError("chart does not match --mode or the audio hash in --analysis")
    if abs(len(pcm) * 1000 / sr - float(analysis["durationMs"])) > 2:
        raise ValueError("audio length does not match --analysis")
    aligned, _, stats = align(chart, analysis, cfg, pcm, sr, quiet)
    reports = {}
    for side, notes in (("off", chart["notes"]), ("on", aligned)):
        report = evaluate(notes, analysis, mode, meta["difficulty"])
        counts = stats if side == "on" else {}
        report["audioFollow"] = {
            "allNotes": len(notes), "allInstants": len({n["t"] for n in notes}),
            **note_alignment(notes, analysis),
            **{k: counts.get(k, 0) for k in ("phaseMs", "moved", "joined", "relaned")},
        }
        reports[side] = report
    if listen:
        write_listening_page(*listen, chart, aligned, analysis, pcm, sr, stats)
    return reports


def table(rows: dict[str, dict[str, Any]]) -> str:
    names = list(rows)
    keys = list(next(iter(rows.values())))
    width = max(len(k) for k in keys)
    widths = {n: max(16, len(n) + 2) for n in names}
    lines = [" " * width + "".join(f"{n:>{widths[n]}}" for n in names)]
    for k in keys:
        cells = []
        for n in names:
            v = rows[n][k]
            cells.append(f"{'-' if v is None else (f'{v:.3f}' if isinstance(v, float) else v):>{widths[n]}}")
        lines.append(f"{k:<{width}}" + "".join(cells))
    return "\n".join(lines)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--analysis", required=True, type=Path)
    ap.add_argument("--mode", required=True, help="key mode of the charts (4K, 4K+FX, 5K, 6K, 6K+FX, 8K)")
    ap.add_argument("--difficulty", default="HARD")
    ap.add_argument("--osu", action="append", default=[], help="[label=]path of a raw .osu")
    ap.add_argument("--chart", action="append", default=[], help="[label=]path of a chart JSON (or a list of notes)")
    ap.add_argument("--ab", choices=["musicality", "audioFollow"], help="compare with the setting off and on")
    ap.add_argument("--audio", type=Path, help="canonical audio.flac for --ab audioFollow")
    ap.add_argument("--json", type=Path, help="write the full reports here")
    ap.add_argument("--html", type=Path, help="new local listening page with audio and notes, for one --chart in --ab audioFollow")
    a = ap.parse_args()
    if a.html:
        if a.ab != "audioFollow" or len(a.chart) != 1 or a.html.suffix.lower() != ".html":
            ap.error("--html requires --ab audioFollow, exactly one --chart and an .html output path")
        if a.html.exists() or (a.json and a.json.resolve() == a.html.resolve()):
            ap.error("choose a new .html path, separate from the JSON report")
    analysis = json.loads(a.analysis.read_text(encoding="utf-8"))
    cfg = mapper_config()
    if a.ab == "audioFollow":
        if a.osu or not a.audio or not a.chart:
            ap.error("--ab audioFollow requires --chart and --audio, and does not accept --osu")
        from rhythm_server.audio_io import read_canonical
        from rhythm_server.mapper.silence import quiet_spans
        pcm, sr = read_canonical(a.audio)
        quiet = quiet_spans(pcm, sr, cfg["silence"]) if cfg.get("silence") else []
    elif a.audio:
        ap.error("--audio requires --ab audioFollow")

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
        if a.ab == "audioFollow":
            try:
                pair = audio_pair(data, analysis, a.mode, cfg, pcm, sr, quiet,
                                  listen=(a.html, a.audio) if a.html else None)
            except ValueError as e:
                ap.error(f"{path}: {e}")
            reports.update({f"{label}:{side}": report for side, report in pair.items()})
            continue
        notes = data["notes"] if isinstance(data, dict) else data
        reports[label] = evaluate(notes, analysis, a.mode, a.difficulty)
    if not reports:
        ap.error("give --osu or --chart")
    print(f"{a.mode} " + ("audioFollow (chart tiers)" if a.ab == "audioFollow" else a.difficulty))
    print(table({k: {**headline(v), **v.get("audioFollow", {})} for k, v in reports.items()}))
    if a.json:
        a.json.write_text(json.dumps(reports, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    sys.exit(main())
