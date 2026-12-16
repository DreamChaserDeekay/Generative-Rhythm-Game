"""Verify real PEFT merges, teacher-forcing alignment and the switch back to base on CPU.

This runs in the Mapperatorinator environment. It needs no chart data or feature cache.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import random
from pathlib import Path

import numpy as np
import torch
from safetensors.torch import load_file

from extract_lane_states import Extractor
from fit_lane_lora import TARGET


def fingerprint(weight):
    return hashlib.sha256(weight.detach().cpu().float().numpy().tobytes()).hexdigest()


def check_prefix(ext):
    # Change the third label but neither the rhythm nor the conditioning.
    def sample(col):
        notes = [(400 + 250 * i, c, 0) for i, c in enumerate((0, 2, col, 1, 3, 0))]
        return ext.forward(4, notes, 400, 500, random.Random(7))

    left, right = sample(0), sample(3)
    np.testing.assert_array_equal(np.flatnonzero(left["y"] != right["y"]), [2])
    np.testing.assert_array_equal(left["x"][:3], right["x"][:3])
    if np.array_equal(left["x"][3:], right["x"][3:]):
        raise ValueError("Changing a previous note should affect future predictions")


def verify(folder, key, args, generator, original, ids, reference):
    metadata = json.loads((folder / "mapperatorinator_lora_metadata.json").read_text(encoding="utf8"))["grg"]
    weights = folder / "adapter_model.safetensors"
    if (
        metadata["keys"] != key
        or metadata["laneTokenIds"] != ids
        or hashlib.sha256(weights.read_bytes()).hexdigest() != metadata["adapterSha256"]
    ):
        raise ValueError(f"Invalid adapter metadata for {key}K")
    args.lora_path = str(folder)
    args.lora_tag = metadata["adapterSha256"][:12]
    args.keycount = key
    args.grg_lane_head = True
    loaded = generator._model(args, True)[0].transformer
    merged = loaded.proj_out.weight.detach()
    tensors = load_file(weights)
    update = tensors[TARGET + ".lora_B.weight"] @ tensors[TARGET + ".lora_A.weight"]
    changed = torch.where(torch.any(original != merged, dim=1))[0].tolist()
    if changed != ids or anchors(loaded) != reference:
        raise ValueError(f"Unexpected weights changed for {key}K")
    torch.testing.assert_close(merged, original + update, rtol=0, atol=1e-6)
    return {"changedRows": changed, "maxDiff": float((merged - (original + update)).abs().max())}


def anchors(transformer):
    return (
        fingerprint(transformer.model.encoder.conv1.weight),
        fingerprint(transformer.model.decoder.embed_tokens.weight),
    )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--worker", type=Path, required=True)
    parser.add_argument("--src", type=Path, required=True)
    parser.add_argument("--model", choices=("v32", "v32-mini"), required=True)
    parser.add_argument("--out", type=Path, required=True, help="Output directory used for fit")
    parser.add_argument("--keys", type=int, nargs="+", choices=(4, 5, 6, 8), default=[4, 5, 6, 8])
    opts = parser.parse_args()
    root = opts.out.resolve() / opts.model
    torch.set_num_threads(3)
    ext = Extractor(opts.worker.resolve(), opts.src.resolve(), opts.model)
    ext.debug = False
    check_prefix(ext)
    ext.handle.remove()
    args, generator, ids = ext.args, ext.gen, ext.ids
    original = ext.output.weight.detach().clone()
    reference = anchors(ext.model.transformer)
    del ext
    for key in opts.keys:
        result = verify(root / f"{key}K", key, args, generator, original, ids[:key], reference)
        print(f"{key}K", result)
    args.lora_path, args.lora_tag, args.grg_lane_head = None, "", False
    restored = generator._model(args, True)[0].transformer
    if not torch.equal(restored.proj_out.weight, original) or anchors(restored) != reference:
        raise ValueError("The base weights did not round-trip")
    print("Prefix verified. Base output layer restored", fingerprint(original))


if __name__ == "__main__":
    main()
