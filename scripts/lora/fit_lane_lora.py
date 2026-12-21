"""Fit one reversible output-layer LoRA per key count. No audio/beatmap dependency.

Train and select with 'fit'. Only 'evaluate' opens the held-out split's
activations. Do not use test data to select the epoch, rank or scale.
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
from safetensors.torch import load_file, save_file
from torch.nn import functional as F


def read_index(folder):
    tags = {}
    seen = set()
    index = []
    for file in sorted(folder.glob("*.npz")):
        if file.name == "base.npz":
            continue
        with np.load(file, allow_pickle=False) as f:
            record = {
                "path": file,
                "k": int(f["k"]),
                "sid": str(f["sid"]),
                "game": str(f["game"]),
                "split": str(f["split"]),
                "uid": str(f["id"]),
                "windows": int(f["windows"]),
            }
            if record["uid"] in seen or record["split"] not in ("train", "val", "test"):
                raise ValueError(f"Invalid partition or duplicate ID for {file.name}")
            seen.add(record["uid"])
            if tags.setdefault(record["sid"], record["split"]) != record["split"]:
                raise ValueError("One song must not appear in more than one partition")
            index.append(record)
    return index


def batch(index, k, split):
    files = [f for f in index if f["k"] == k and f["split"] == split]
    games = sorted({f["game"] for f in files})
    if not games:
        raise ValueError(f"No {split} records for {k}K")
    hits, refs, labels, kind, game, group = [], [], [], [], [], []
    for i, row in enumerate(files):
        with np.load(row["path"], allow_pickle=False) as data:
            m = data["cat"] < 3  # heads only. A sustain/tail has an already assigned lane.
            x, y = data["x"], data["y"]
            hits.append(torch.from_numpy(x[m]).float())
            refs.append(torch.from_numpy(np.concatenate((x[~m], data["ref"]))).float())
            labels.append(torch.from_numpy(y[m]).long())
            kind.append(torch.from_numpy(data["cat"][m]).long())
            game.append(torch.full((int(m.sum()),), games.index(row["game"])))
            group.append(torch.full((int(m.sum()),), i))
    x, r, y, c, g, h = [torch.cat(v, 0) for v in (hits, refs, labels, kind, game, group)]
    if x.ndim != 2 or (y < 0).any() or (y >= k).any() or not torch.isfinite(x).all():
        raise ValueError("Malformed features")
    # Balance the games and cap how much a single dense map can contribute.
    weight = torch.bincount(h).float()[h].rsqrt()
    weight /= torch.bincount(g, weights=weight)[g]
    return {
        "x": x,
        "ref": r,
        "y": y,
        "cat": c,
        "game": g,
        "games": games,
        "chart": h,
        "n": len(files),
        "weight": weight / weight.mean(),
    }


def stats(values, target):
    loss = F.cross_entropy(values, target).item()
    return {
        "n": len(target),
        "nll": round(loss, 6),
        "top1": round((values.argmax(1) == target).float().mean().item(), 6),
    }


def scores(b, base, delta):
    before = F.linear(b["x"], base)
    after = F.linear(b["x"], base + delta)
    masks = {
        "all": torch.ones_like(b["y"], dtype=torch.bool),
        "solo": b["cat"] == 0,
        "chordFirst": b["cat"] == 1,
        "chordMore": b["cat"] == 2,
    }
    masks.update({name: b["game"] == j for j, name in enumerate(b["games"])})
    result = {
        name: {"base": stats(before[m], b["y"][m]), "lora": stats(after[m], b["y"][m])}
        for name, m in masks.items()
        if m.any()
    }
    d = F.cross_entropy(before, b["y"], reduction="none") - F.cross_entropy(after, b["y"], reduction="none")
    dif = torch.bincount(b["chart"], weights=d) / torch.bincount(b["chart"])
    result["charts"] = b["n"]
    result["lowerLossCharts"] = int((dif > 0).sum())
    result["meanLossGainPerChart"] = round(dif.mean().item(), 6)
    result["otherContextRmsLogitChange"] = round(F.linear(b["ref"], delta).square().mean().sqrt().item(), 6)
    result["headRmsLogitChange"] = round((after - before).square().mean().sqrt().item(), 6)
    return result


def selection(val, base, delta):
    out = F.linear(val["x"], base + delta)
    gains = F.cross_entropy(val["logits"], val["y"], reduction="none") - F.cross_entropy(
        out, val["y"], reduction="none"
    )
    g = val["game"]
    by_game = torch.bincount(g, weights=gains) / torch.bincount(g)
    solo = gains[val["cat"] == 0]
    # Score is fixed before evaluation. Avoid a result driven solely by intra-chord sorting.
    penalty = 0.03 * F.linear(val["ref"], delta).square().mean()
    solo_gain = solo.mean() if solo.numel() else by_game.mean()
    return (0.5 * by_game.mean() + 0.25 * by_game.min() + 0.25 * solo_gain - penalty).item()


def train(k, base, data, val, seed, epochs):
    generator = torch.Generator().manual_seed(seed + k)
    d = base.shape[1]
    rank = min(k - 1, 4)
    a = torch.nn.Parameter(torch.randn((rank, d), generator=generator) / math.sqrt(d))
    b = torch.nn.Parameter(torch.zeros((k, rank)))
    opt = torch.optim.AdamW([a, b], lr=0.015, weight_decay=0.03)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs, eta_min=0.001)
    x, y, r, w = data["x"], data["y"], data["ref"], data["weight"]
    logits = F.linear(x, base)
    val["logits"] = F.linear(val["x"], base)
    best = 0.0
    picked = None
    choices = (0.25, 0.5, 0.75, 1.0)
    for epoch in range(1, epochs + 1):
        for ids in torch.randperm(len(x), generator=generator).split(512):
            rs = torch.randint(len(r), (len(ids),), generator=generator)
            opt.zero_grad(set_to_none=True)
            # Exact gradient for the only trainable layer. Mean-centre to avoid a global lane bias.
            update = (b - b.mean(0)) @ a
            diff = F.linear(x[ids], update)
            ce = F.cross_entropy(logits[ids] + diff, y[ids], reduction="none")
            keep = F.linear(r[rs], update).square().mean()
            loss = (
                (ce * w[ids]).mean()
                + 0.013 * diff.square().mean()
                + 0.085 * keep
                + 0.0001 * update.square().sum()
            )
            loss.backward()
            torch.nn.utils.clip_grad_norm_([a, b], 0.5)
            opt.step()
        sched.step()
        with torch.no_grad():
            centred = b - b.mean(0)
            for scale in choices:
                change = (centred * scale) @ a
                score = selection(val, base, change)
                if math.isfinite(score) and score > best:
                    best = score
                    picked = a.detach().clone(), centred.detach().clone() * scale, epoch, scale
    if picked is None:
        raise RuntimeError(f"No validation gain for {k}K. Keeping the base model.")
    return picked


TARGET = "base_model.model.transformer.proj_out"


def write_adapter(out, base, k, a, b, name):
    from peft import LoraConfig

    out.mkdir(parents=True, exist_ok=True)
    rank = a.shape[0]
    config = LoraConfig(
        inference_mode=True,
        r=rank,
        lora_alpha=rank,
        lora_dropout=0.0,
        target_modules=["transformer.proj_out"],
        bias="none",
    )
    config.base_model_name_or_path = f"OliBomby/Mapperatorinator-{name}"
    config.save_pretrained(out)
    big = torch.zeros(int(base["shape"][0]), rank)
    big[torch.as_tensor(base["ids"][:k])] = b
    assert torch.isfinite(a).all() and torch.isfinite(big).all()
    weights = out / "adapter_model.safetensors"
    save_file(
        {TARGET + ".lora_A.weight": a.contiguous(), TARGET + ".lora_B.weight": big.contiguous()},
        weights,
        metadata={"format": "pt"},
    )
    info = {
        "format_version": 1,
        "ckpt_subfolders": ["gamemode=3"],
        "grg": {
            "type": "lane-head-v1",
            "model": name,
            "keys": k,
            "baseHeadSha256": str(base["digest"]),
            "laneTokenIds": base["ids"][:k].tolist(),
            "adapterSha256": hashlib.sha256(weights.read_bytes()).hexdigest(),
        },
    }
    (out / "mapperatorinator_lora_metadata.json").write_text(
        json.dumps(info, indent=2) + "\n", encoding="utf8"
    )


def evaluate_adapter(out, base, k):
    tensors = load_file(out / "adapter_model.safetensors")
    cfg = json.loads((out / "adapter_config.json").read_text(encoding="utf-8"))
    meta = json.loads((out / "mapperatorinator_lora_metadata.json").read_text(encoding="utf-8"))["grg"]
    if (
        meta["keys"] != k
        or meta["model"] != str(base["model"])
        or meta["baseHeadSha256"] != str(base["digest"])
        or meta["adapterSha256"]
        != hashlib.sha256((out / "adapter_model.safetensors").read_bytes()).hexdigest()
    ):
        raise ValueError("Adapter and feature cache do not match")
    a, b = tensors[TARGET + ".lora_A.weight"], tensors[TARGET + ".lora_B.weight"]
    change = (b @ a) * (cfg["lora_alpha"] / cfg["r"])
    ids = torch.as_tensor(base["ids"][:k])
    assert torch.equal(torch.where(change.abs().sum(1) > 0)[0], ids)
    assert list(change.shape) == list(base["shape"])
    return change[ids]


def run(args):
    if args.epochs < 1 or args.threads < 1:
        raise ValueError("Use a positive epoch count and CPU thread count")
    if not args.features.is_dir() or args.features.resolve() == args.out.resolve():
        raise ValueError("Use a separate output directory")
    torch.set_num_threads(args.threads)
    folder = args.features / args.model
    index = read_index(folder)
    if args.count is not None and len(index) != args.count:
        raise ValueError(f"Expected {args.count} records, got {len(index)}")
    report = {
        "total": len(index),
        "uniqueTitles": len({f["sid"] for f in index}),
        "clips": sum(f["windows"] for f in index),
        "model": args.model,
        "parts": dict(Counter(f["split"] for f in index)),
        "keys": {},
    }
    with np.load(folder / "base.npz", allow_pickle=False) as base:
        assert str(base["model"]) == args.model
        report["digest"] = str(base["digest"])
        report["trainViews"] = int(base["repeats"])
        for k in args.keys:
            root = args.out / args.model / f"{k}K"
            w = torch.from_numpy(base["weight"][:k]).float()
            if args.action == "fit":
                data = batch(index, k, "train")
                val = batch(index, k, "val")
                a, b, epoch, scale = train(k, w, data, val, args.seed, args.epochs)
                write_adapter(root, base, k, a, b, args.model)
                delta = evaluate_adapter(root, base, k)
                assert torch.allclose(delta, b @ a, atol=1e-6)
                metrics = {
                    "epoch": epoch,
                    "scale": scale,
                    "rank": len(a),
                    "trainExamples": len(data["y"]),
                    "learnedParameters": a.numel() + b.numel(),
                    "deltaNorm": round(delta.norm().item(), 5),
                    "val": scores(val, w, delta),
                }
                del data, val
                summary = metrics["val"]
            else:
                holdout = batch(index, k, "test")
                delta = evaluate_adapter(root, base, k)
                metrics = scores(holdout, w, delta)
                summary = metrics
                del holdout
            report["keys"][k] = metrics
            print(k, summary["all"], "charts", summary["lowerLossCharts"], "/", summary["charts"], flush=True)
    (args.out / args.model / f"{args.action}.json").write_text(
        json.dumps(report, indent=2) + "\n", encoding="utf8"
    )


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("action", choices=("fit", "evaluate"))
    ap.add_argument("--features", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--model", default="v32-mini", choices=["v32", "v32-mini"])
    ap.add_argument("--keys", type=int, nargs="+", choices=(4, 5, 6, 8), default=[4, 5, 6, 8])
    ap.add_argument("--seed", type=int, default=175)
    ap.add_argument("--epochs", type=int, default=28)
    ap.add_argument("--count", type=int)
    ap.add_argument("--threads", type=int, default=3)
    run(ap.parse_args())
