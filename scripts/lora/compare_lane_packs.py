"""Paired evaluation on the same unseen notes, with normalized songs as bootstrap units."""

from __future__ import annotations

import argparse
import json
from collections import defaultdict
from pathlib import Path

import numpy as np
import torch
from fit_lane_lora import batch, evaluate_adapter, read_index
from torch.nn import functional as F

MODELS = ("base", "previous", "current")


def group_report(titles, seed):
    """Each row holds the head count, three correct counts and three summed log losses."""
    if not titles:
        raise ValueError("No songs to evaluate")
    rows = np.stack([titles[sid] for sid in sorted(titles)])
    if rows.ndim != 2 or rows.shape[1] != 7 or not np.isfinite(rows).all() or np.any(rows[:, 0] <= 0):
        raise ValueError("Each song needs a positive head count and results for all three models")
    total = rows.sum(axis=0)
    size = len(rows)
    report = {"songs": size, "heads": int(total[0])}
    for i, model in enumerate(MODELS, start=1):
        report[model] = {
            "hits": int(total[i]),
            "top1": round(float(total[i] / total[0]), 8),
            "songMeanTop1": round(float(np.mean(rows[:, i] / rows[:, 0])), 8),
            "nll": round(float(total[i + 3] / total[0]), 8),
        }

    # Resample whole titles with replacement and keep both predictions together.
    # Each draw includes all chart variants and key counts of its sampled title.
    rng = np.random.default_rng(seed)
    pairs = np.stack((rows[:, 0], rows[:, 3] - rows[:, 2], rows[:, 6] - rows[:, 5]), axis=1)
    sums = np.vstack([pairs[rng.integers(0, size, (200, size))].sum(axis=1) for _ in range(50)])
    delta = np.quantile(sums[:, 1:] / sums[:, :1], [0.025, 0.975], axis=0)
    report["vsPrevious"] = {
        "top1Points": round(float((total[3] - total[2]) * 100 / total[0]), 6),
        "top1Points95": (delta[:, 0] * 100).round(5).tolist(),
        "nll95": delta[:, 1].round(7).tolist(),
        "titlesMoreHits": int((pairs[:, 1] > 0).sum()),
        "titlesFewerHits": int((pairs[:, 1] < 0).sum()),
        "titlesSameHits": int((pairs[:, 1] == 0).sum()),
    }
    return report


def previous_splits(old, heldout):
    """Old training and selection titles are not blind tests, even with a new chart ID."""
    if not old:
        raise ValueError("Expected the feature index of the previous training run")
    prior = {r["sid"]: r["split"] for r in old}
    if not heldout or any(prior.get(r["sid"], "test") != "test" for r in heldout):
        raise ValueError("Test songs missing or used for training/selection of the previous pack")
    return prior


@torch.inference_mode()
def compare(args):
    src = args.features / args.model
    index = read_index(src)
    old = args.previous_features / args.model
    heldout = [r for r in index if r["split"] == "test"]
    prior = previous_splits(read_index(old), heldout)
    # Group by song across charts and key counts before touching the random generator.
    groups = defaultdict(lambda: defaultdict(lambda: np.zeros(7, dtype=np.float64)))
    with np.load(src / "base.npz", allow_pickle=False) as base:
        if str(base["model"]) != args.model:
            raise ValueError("Unexpected model")
        with np.load(old / "base.npz", allow_pickle=False) as previous_base:
            if any(
                not np.array_equal(previous_base[key], base[key])
                for key in ("model", "digest", "weight", "shape", "ids")
            ):
                raise ValueError("Previous features come from a different base model")
        for k in sorted({r["k"] for r in heldout}):
            rows = [r for r in heldout if r["k"] == k]
            val = batch(index, k, "test")
            w = torch.from_numpy(base["weight"][:k]).float()
            delta = [
                evaluate_adapter(p / args.model / f"{k}K", base, k) for p in (args.previous, args.current)
            ]
            scores = [F.linear(val["x"], u) for u in (w, w + delta[0], w + delta[1])]
            correct = [(s.argmax(1) == val["y"]).numpy() for s in scores]
            losses = [F.cross_entropy(s, val["y"], reduction="none").numpy() for s in scores]
            values = np.column_stack((np.ones(len(val["y"])), *correct, *losses))
            # batch() stores the notes of each chart contiguously.
            start = 0
            for r, count in zip(rows, torch.bincount(val["chart"]).tolist(), strict=True):
                end = start + count
                sid = r["sid"]
                for group in ("all", f"{k}K", "game/" + r["game"], "known" if sid in prior else "fresh"):
                    groups[group][sid] += values[start:end].sum(axis=0)
                for kind, group in enumerate(("solo", "chordFirst", "chordMore")):
                    mask = val["cat"][start:end].numpy() == kind
                    if mask.any():
                        groups[group][sid] += values[start:end][mask].sum(axis=0)
                start = end
            del val
    return {name: group_report(songs, args.seed) for name, songs in groups.items()}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", choices=("v32-mini", "v32"), required=True)
    parser.add_argument("--features", type=Path, required=True, help="Features used to evaluate both packs")
    parser.add_argument(
        "--previous-features", type=Path, required=True, help="Old split metadata for leakage checks"
    )
    parser.add_argument("--previous", type=Path, required=True)
    parser.add_argument("--current", type=Path, required=True)
    parser.add_argument("--seed", type=int, default=247)
    options = parser.parse_args()
    torch.set_num_threads(2)
    print(json.dumps(compare(options), indent=2, allow_nan=False))
