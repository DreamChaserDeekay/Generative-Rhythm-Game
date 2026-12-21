"""Fit lane-head LoRAs from a large grouped corpus on CPU. No test features are used.

A centred K-class linear update has rank at most K-1. Use an orthonormal
basis for that space, then solve a regularized linear softmax problem in
whitened coordinates. Export the two factors through the same PEFT path as
fit_lane_lora.py. Its evaluate and verify_lane_lora.py apply without changes.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
from collections import Counter
from pathlib import Path

import numpy as np
import torch
from fit_lane_lora import batch, evaluate_adapter, read_index, scores, write_adapter
from torch.nn import functional as F


def nested_training_set(index, anchor, count):
    """For ablations only. Add train IDs by a fixed hash order, keeping val/test unchanged."""
    train = {r["uid"]: r for r in index if r["split"] == "train"}
    first = [r for r in anchor if r["split"] == "train"]
    if not first or not len(first) <= count <= len(train):
        raise ValueError("Training chart count must cover the original set and fit in the new one")
    split_by_title = {r["sid"]: r["split"] for r in anchor}
    if any(split_by_title.get(r["sid"], r["split"]) != r["split"] for r in index):
        raise ValueError("Previous songs must stay in their original partition")
    keep = set()
    for r in first:
        match = train.get(r["uid"])
        if match is None or any(match[key] != r[key] for key in ("sid", "k", "game")):
            raise ValueError("Previous training chart missing or in a different group")
        keep.add(r["uid"])
    rest = sorted(train.keys() - keep, key=lambda uid: hashlib.sha256(uid.encode()).digest())
    keep.update(rest[: count - len(keep)])
    return [r for r in index if r["split"] != "train" or r["uid"] in keep]


def training_set(index, k, width):
    """Bound peak RAM by keeping only the covariance of non-target states."""
    records = [r for r in index if r["k"] == k and r["split"] == "train"]
    if not records:
        raise ValueError(f"No training charts for {k}K")
    games = sorted({r["game"] for r in records})
    sizes = []
    for row in records:
        with np.load(row["path"], allow_pickle=False) as z:
            sizes.append(int((z["cat"] < 3).sum()))
    if not min(sizes):
        raise ValueError("A training chart has no playable heads")
    n = sum(sizes)
    x = torch.empty(n, width)
    y, cat, game, chart = torch.empty(4, n, dtype=torch.long)
    count = Counter((r["game"], r["sid"]) for r in records)
    versions = torch.tensor([count[r["game"], r["sid"]] for r in records], dtype=torch.float32)
    gram = torch.zeros(width, width)
    buffers, ref_count, cursor, buffered = [], 0, 0, 0
    for j, row in enumerate(records):
        end = cursor + sizes[j]
        with np.load(row["path"], allow_pickle=False) as z:
            kind = z["cat"]
            if (kind < 0).any() or (kind > 3).any():
                raise ValueError("Invalid head type")
            take = kind < 3
            data = z["x"]
            x[cursor:end] = torch.from_numpy(data[take])
            y[cursor:end] = torch.from_numpy(z["y"][take])
            cat[cursor:end] = torch.from_numpy(kind[take])
            game[cursor:end] = games.index(row["game"])
            chart[cursor:end] = j
            # Timing, LN ends and every other non-head context get a stability penalty.
            other = torch.from_numpy(np.concatenate((data[~take], z["ref"]))).float()
        buffers.append(other)
        ref_count += len(other)
        buffered += len(other)
        if buffered >= 8192 or end == n:
            block = torch.cat(buffers, dim=0)
            gram.addmm_(block.T, block)
            buffers.clear()
            buffered = 0
        cursor = end
    if not ref_count or not torch.isfinite(gram).all() or (y < 0).any() or (y >= k).any():
        raise ValueError("Invalid reference states or lane labels")
    head_cov = (x.T @ x) / n
    if not torch.isfinite(head_cov).all():
        raise ValueError("Non-finite training activations")
    return {
        "x": x,
        "y": y,
        "cat": cat,
        "game": game,
        "chart": chart,
        "versions": versions,
        "heads": head_cov,
        "refs": gram / ref_count,
        "n": len(records),
        "games": games,
    }


def weights(data, solo):
    # A game has unit mass, then a chart's total mass grows as sqrt(heads).
    # Repeated difficulties/variants of the same song shouldn't dominate.
    chart, game = data["chart"], data["game"]
    w = (torch.bincount(chart).float() * data["versions"]).rsqrt()[chart]
    w = w * torch.where(data["cat"] == 0, solo, 1.0)
    w /= torch.bincount(game, weights=w)[game]
    return w / w.sum()


def coordinates(k, data):
    # Helmert contrasts: orthonormal columns, each summing to zero.
    b = torch.zeros(k, k - 1)
    for i in range(1, k):
        b[:i, i - 1] = 1.0
        b[i, i - 1] = -i
        b[:, i - 1] /= math.sqrt(i * (i + 1))
    # Precondition once. The objective and exported parameters still operate
    # in the model's original coordinates.
    eye = torch.eye(len(data["refs"]), dtype=torch.float64)
    g = data["heads"].double() + 0.25 * data["refs"].double() + 0.001 * eye
    linv = torch.linalg.solve_triangular(torch.linalg.cholesky(g), eye, upper=False)
    return b, linv.float()


def solve(data, logits, coord, solo, keep, iterations):
    b, linv = coord
    k = len(b)
    w = weights(data, solo)
    v = torch.nn.Parameter(torch.zeros(k - 1, len(linv)))
    opt = torch.optim.LBFGS(
        [v],
        max_iter=iterations,
        max_eval=iterations * 2,
        history_size=12,
        tolerance_change=1e-8,
        line_search_fn="strong_wolfe",
    )
    # E[||delta @ ref||^2] equals tr(delta @ E[ref ref^T] @ delta^T).
    penalty = (0.013 * data["heads"] + keep * data["refs"]) / k
    penalty.diagonal().add_(0.0001)

    def closure():
        opt.zero_grad(set_to_none=True)
        delta = b @ (v @ linv)
        ce = F.cross_entropy(logits + F.linear(data["x"], delta), data["y"], reduction="none")
        loss = torch.dot(w, ce) + ((delta @ penalty) * delta).sum()
        loss.backward()
        return loss

    opt.step(closure)
    a = v.detach() @ linv
    if not torch.isfinite(a).all():
        raise ValueError("Unstable optimizer")
    return a, b, opt.state[v]["n_iter"]


def objective(val, base, change):
    out = F.linear(val["x"], base + change)
    gain = val["loss"] - F.cross_entropy(out, val["y"], reduction="none")
    game = val["game"]
    per_game = torch.bincount(game, weights=gain) / torch.bincount(game)
    chart = val["chart"]
    per_chart = torch.bincount(chart, weights=gain) / torch.bincount(chart)
    solo = gain[val["cat"] == 0]
    solo_gain = solo.mean() if len(solo) else gain.mean()
    # Require each source to benefit. Protect single taps and output outside
    # lane decisions instead of optimizing solely for sorted chord tokens.
    if per_game.min() <= 0 or per_chart.mean() <= 0:
        return -math.inf
    score = 0.35 * per_game.mean() + 0.2 * per_game.min() + 0.2 * per_chart.mean() + 0.25 * solo_gain
    return float(score - 0.03 * F.linear(val["ref"], change).square().mean())


def fit(k, base, data, val, iterations):
    if len(data["games"]) < 2 or data["games"] != val["games"]:
        raise ValueError("Expected at least two matching training and validation sources")
    coord = coordinates(k, data)
    logits = F.linear(data["x"], base)
    val["loss"] = F.cross_entropy(F.linear(val["x"], base), val["y"], reduction="none")
    best, pick = 0.0, None
    for solo, keep in ((1.0, 0.085), (1.6, 0.085), (1.3, 0.20), (1.0, 0.035)):
        a, b, steps = solve(data, logits, coord, solo, keep, iterations)
        for scale in (0.6, 0.8, 1.0, 1.15):
            score = objective(val, base, (b * scale) @ a)
            if math.isfinite(score) and score > best:
                best = score
                pick = (
                    a,
                    b * scale,
                    {
                        "soloWeight": solo,
                        "keep": keep,
                        "iterations": steps,
                        "scale": scale,
                        "rank": k - 1,
                        "validationScore": round(score, 7),
                    },
                )
    if pick is None:
        raise RuntimeError(f"No validation improvement for {k}K")
    return pick


def run(args):
    if args.threads < 1 or args.iterations < 1:
        raise ValueError("Expected positive iterations and threads")
    torch.set_num_threads(args.threads)
    src, dst = args.features / args.model, args.out / args.model
    if src.resolve() == dst.resolve():
        raise ValueError("Use distinct feature and output directories")
    index = read_index(src)
    if not index or (args.count is not None and len(index) != args.count):
        raise ValueError(f"Unexpected number of feature files: {len(index)}")
    if (args.anchor_features is None) != (args.train_charts is None):
        raise ValueError("Use --anchor-features and --train-charts together")
    if args.anchor_features is not None:
        if any(dst.glob("*K/adapter_model.safetensors")):
            raise ValueError("Use a fresh output directory for each training-size control")
        index = nested_training_set(index, read_index(args.anchor_features / args.model), args.train_charts)
    report = {
        "model": args.model,
        "total": len(index),
        "uniqueTitles": len({r["sid"] for r in index}),
        "parts": dict(Counter(r["split"] for r in index)),
        "clips": sum(r["windows"] for r in index),
        "keys": {},
        "solver": "centred-lbfgs",
    }
    if args.train_charts is not None:
        report["trainingSizeControl"] = args.train_charts
    with np.load(src / "base.npz", allow_pickle=False) as base:
        if str(base["model"]) != args.model:
            raise ValueError("Mismatched model")
        report["trainViews"] = int(base["repeats"])
        report["digest"] = str(base["digest"])
        for k in args.keys:
            w = torch.from_numpy(base["weight"][:k]).float()
            data = training_set(index, k, w.shape[1])
            val = batch(index, k, "val")
            a, b, info = fit(k, w, data, val, args.iterations)
            # B is a fixed contrast basis times the selected scalar. Only A is fitted.
            info.update(trainExamples=len(data["y"]), learnedParameters=a.numel(), basisEntries=b.numel())
            del data
            folder = dst / f"{k}K"
            write_adapter(folder, base, k, a, b, args.model)
            delta = evaluate_adapter(folder, base, k)
            torch.testing.assert_close(delta, b @ a, rtol=0, atol=1e-6)
            info.update(deltaNorm=round(delta.norm().item(), 5), val=scores(val, w, delta))
            report["keys"][k] = info
            print(
                k, info["val"]["all"], "chosen", info["soloWeight"], info["keep"], info["scale"], flush=True
            )
            del val
    (dst / "fit.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--features", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--model", required=True, choices=("v32", "v32-mini"))
    ap.add_argument("--keys", type=int, nargs="+", choices=(4, 5, 6, 8), default=[4, 5, 6, 8])
    ap.add_argument("--threads", type=int, default=3)
    ap.add_argument("--iterations", type=int, default=36)
    ap.add_argument("--count", type=int)
    ap.add_argument("--anchor-features", type=Path, help="Retain these old training IDs in a size control")
    ap.add_argument("--train-charts", type=int, help="Number of training charts in a size control")
    run(ap.parse_args())
