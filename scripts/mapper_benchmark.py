"""Measure the full Mapper.generate path in two fresh workers, including retries.

Input is a private JSON array of objects with audio (canonical FLAC), analysis
(analysis.json), mode, difficulty, seed, and optionally fixed (use the analysed
tempo). Relative paths are resolved from the manifest. Only metrics and row
numbers are written. See docs/MAPPER_ACCELERATION.md for the protocol.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib
import importlib.util
import json
import os
import sys
import time
from pathlib import Path
from statistics import median

from rhythm_server import mapper as current
from rhythm_server.mapper.quality import evaluate, headline
from rhythm_server.mapper.quality_model import score_notes


def measures(notes, analysis, mode, tier):
    """Preserve denominators. A chart may have only one melodic interval."""
    result = evaluate(notes, analysis, mode, tier)
    repeat, melody = result["repeat"], result["melody"]
    return dict(metrics=headline(result), holds=result["holds"], counts={
        "melody": [melody["agree"], melody["pairs"]],
        "sameSize": [repeat["chordSize"]["same"], repeat["matched"]],
        "held": [result["holds"]["holds"], result["keyNotes"]],
    })


def reference_mapper(root: Path):
    """Load a trusted second checkout once. Keep both sides on the same scoring code and runtime."""
    package = root.resolve(strict=True) / "server" / "rhythm_server"
    config = (root / "config").resolve(strict=True)
    if not (package / "mapper" / "worker.py").is_file() or not (config / "mapper.json").is_file():
        raise ValueError("Expected a GRG checkout with server/rhythm_server and config/mapper.json")
    name = "_grg_reference_server"
    if name in sys.modules:
        raise RuntimeError("Use a fresh benchmark process for a different reference checkout")
    spec = importlib.util.spec_from_file_location(name, package / "__init__.py")
    module = importlib.util.module_from_spec(spec)
    previous = os.environ.get("GRG_CONFIG_DIR")
    try:
        # The config module resolves its directory at import time.
        os.environ["GRG_CONFIG_DIR"] = str(config)
        sys.modules[name] = module
        spec.loader.exec_module(module)
        return importlib.import_module(name + ".mapper")
    finally:
        if previous is None:
            os.environ.pop("GRG_CONFIG_DIR", None)
        else:
            os.environ["GRG_CONFIG_DIR"] = previous


def run(manifest, rows, source, fast, output, *, side=None, engine=current, round_id=1):
    side = side or ("fast" if fast else "ref")
    os.environ["GRG_MAPPER_SRC"] = str(source.resolve(strict=True))
    os.environ["GRG_MAPPER_ACCELERATE"] = "1" if fast else "0"
    mapper = engine.Mapper()
    results = []
    try:
        if not mapper.active():
            raise RuntimeError("Set up the local mapper runtime before benchmarking.")
        cfg = mapper.config()
        generate = mapper.service.generate
        calls = []

        def count_call(request, timeout):
            nonlocal first_draw
            # A timing repair triggers a full decode outside the tier fitter.
            # Count each worker request, even one that exits with an error.
            entry = {"stars": request["difficulty"], "fixed": bool(request.get("beatmap")),
                     "holdRatio": request.get("holdNoteRatio")}
            calls.append(entry)
            start = time.perf_counter()
            try:
                result = generate(request, timeout)
                entry["acceleration"] = result.get("acceleration")
                if len(calls) == 1:
                    # Mapper removes its scratch directory on return. Only
                    # retain text in memory until this case has been scored.
                    first_draw = Path(result["osu"]).read_text(encoding="utf-8-sig")
                return result
            finally:
                entry["seconds"] = round(time.perf_counter() - start, 3)

        mapper.service.generate = count_call
        for i, case in enumerate(rows):
            a = json.loads((manifest.parent / case["analysis"]).read_text(encoding="utf-8-sig"))
            mode, difficulty = case["mode"], case["difficulty"]
            fixed = case.get("fixed", False)
            if not isinstance(fixed, bool):
                raise ValueError("fixed must be a JSON boolean")
            seed = int(case["seed"])
            audio = manifest.parent / case["audio"]
            row = dict(row=i, side=side, run=round_id, fast=fast, cold=i == 0, mode=mode,
                       tier=difficulty, seed=seed, fixed=fixed,
                       device="cpu" if cfg["_cpu"] else "cuda", model=cfg["model"], source=cfg.get("_source"))
            calls = []
            first_draw = None
            t0 = time.perf_counter()
            try:
                chart = mapper.generate(a, mode, difficulty, None, seed, {"title": "A/B", "artist": "GRG"},
                                        audio, song_timing=(lambda: a["timing"]) if fixed else None)
            except (engine.MapperError, engine.fit.TierAbsent, ValueError) as error:
                row.update(error=type(error).__name__, wall=round(time.perf_counter() - t0, 3))
            else:
                seconds = time.perf_counter() - t0
                meta = chart["meta"]
                gen = meta["generator"]
                row["chartDigest"] = hashlib.sha256(json.dumps(chart["notes"], sort_keys=True).encode()).hexdigest()
                row.update(wall=round(seconds, 3), level=meta["level"], rating=meta["rating"],
                           notes=len(chart["notes"]), fitTries=len(gen.get("fit", {}).get("tries", [None])),
                           earlyTrim=bool(gen.get("fit", {}).get("earlyTrim")),
                           removed=gen.get("thinned", {}).get("removed", 0),
                           acceleration=gen.get("acceleration"),
                           qualityModel=score_notes(chart["notes"], mode, difficulty, a, chart.get("sections"))["score"],
                           **measures(chart["notes"], a, mode, difficulty))
                if first_draw is not None:
                    raw = current.charts.notes_from_osu(first_draw, current.charts.columns(mode))
                    row["firstDraw"] = measures(raw, a, mode, difficulty)
            row.update(tries=len(calls), requests=calls)
            results.append(row)
            print(json.dumps(row, allow_nan=False), file=output, flush=True)
            print(side, i, mode, row.get("level", row.get("error")), row["wall"], file=sys.stderr)
    finally:
        mapper.close()
    return results


def summarize(ref, fast):
    if len(ref) != len(fast):
        raise ValueError("Unequal row counts")
    for left, right in zip(ref, fast):
        if any(left[k] != right[k] for k in ("row", "mode", "tier", "seed", "model", "device", "fixed")):
            raise ValueError("Model, device or benchmark case changed between runs")
    pairs = [(a, b) for a, b in zip(ref, fast) if "error" not in a and "error" not in b]
    summary = dict(total=len(ref), paired=len(pairs), failed=[sum("error" in r for r in case) for case in (ref, fast)])
    if pairs:
        times = [round(sum(row["wall"] for row in side), 3) for side in zip(*pairs)]
        summary.update(seconds=times, speedup=round(times[0] / max(.001, times[1]), 3),
                       medianSpeedup=round(median(a["wall"] / max(.001, b["wall"]) for a, b in pairs), 3),
                       attempts=[sum(row["tries"] for row in side) for side in zip(*pairs)])
        slower = [dict(row=a["row"], before=a["wall"], after=b["wall"]) for a, b in pairs if b["wall"] > a["wall"]]
        if slower:
            summary["slower"] = slower
        if all("qualityModel" in row for pair in pairs for row in pair):
            summary["qualityModelMean"] = [round(sum(row["qualityModel"] for row in side) / len(pairs), 3)
                                           for side in zip(*pairs)]
        for stage in ("firstDraw", "final"):
            groups = [[row if stage == "final" else row.get(stage, {}) for row in side] for side in zip(*pairs)]
            if all("counts" in r for group in groups for r in group):
                summary[stage] = {
                    key: [[sum(values) for values in zip(*(r["counts"][key] for r in group))] for group in groups]
                    for key in ("melody", "sameSize", "held")
                    if all(key in r["counts"] for group in groups for r in group)
                }
    return summary


def median_rows(runs):
    """Aggregate time only. Refuse to combine failed, reordered or non-reproducible cases."""
    if not runs or any(len(rows) != len(runs[0]) for rows in runs):
        raise ValueError("Expected equal nonempty runs")
    combined = []
    for samples in zip(*runs):
        first = samples[0]
        if any("error" in row or any(row.get(k) != first.get(k) for k in (
                "row", "side", "source", "seed", "mode", "tier", "fixed", "cold", "model", "device",
                "tries", "rating", "metrics", "qualityModel", "notes", "chartDigest")) for row in samples):
            raise ValueError(f"Failed or changed result on row {first['row']}, inspect individual runs")
        combined.append({**first, "wall": median(row["wall"] for row in samples)})
    return combined


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("manifest", type=Path)
    p.add_argument("--base-source", type=Path, required=True)
    p.add_argument("--candidate-source", type=Path, required=True)
    p.add_argument("--output", type=Path, required=True)
    p.add_argument("--base-project", type=Path, help="Trusted GRG checkout with its own server and config.")
    p.add_argument("--rounds", type=int, default=1,
                   help="Alternate the order of fresh workers and compare per-case medians. Default 1.")
    p.add_argument("--base-accelerated", action="store_true",
                   help="Keep acceleration on in both workers when comparing two GRG forks.")
    p.add_argument("--strict-time", action="store_true",
                   help="Fail if any paired case runs longer, even when total time falls.")
    args = p.parse_args()
    rows = json.loads(args.manifest.read_text(encoding="utf-8-sig"))
    if not isinstance(rows, list) or not rows:
        p.error("Expected at least one case.")
    if args.rounds < 1:
        p.error("--rounds must be positive")
    reference = reference_mapper(args.base_project) if args.base_project else current
    runs = {"ref": [], "fast": []}
    sides = [("ref", args.base_source, args.base_accelerated, reference),
             ("fast", args.candidate_source, True, current)]
    with args.output.open("x", encoding="utf-8") as output:
        for i in range(args.rounds):
            for side, source, accelerate, engine in (sides if i % 2 == 0 else reversed(sides)):
                runs[side].append(run(args.manifest, rows, source, accelerate, output, side=side,
                                      engine=engine, round_id=i + 1))
    base, fast = [group[0] if args.rounds == 1 else median_rows(group) for group in runs.values()]
    summary = summarize(base, fast)
    if args.rounds > 1:
        summary["rounds"] = [summarize(a, b) for a, b in zip(runs["ref"], runs["fast"])]
    print(json.dumps(summary))
    if any("error" in r for r in base + fast) or (args.strict_time and summary.get("slower")):
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
