"""BS-RoFormer inference in the chart runtime's Python, including on Windows.

Only fixed-size stereo float32 arrays go across the pipes. The parent owns the
source file, downloads, overlap-add and FLAC encoding. This process starts once
per separation, and exiting it releases the model and the GPU allocator.
"""

from __future__ import annotations

import json
import os
import struct
import sys
from pathlib import Path

import numpy as np
import torch

from bs_roformer import BSRoformer


def main() -> None:
    opts = json.loads(sys.stdin.buffer.readline())
    device = opts["device"]
    torch.set_num_threads(min(6, max(1, (os.cpu_count() or 2) // 2)) if device == "cpu" else 1)
    model = BSRoformer(**opts["model"])
    state = torch.load(Path(opts["path"]), map_location="cpu", mmap=True, weights_only=True)
    model.load_state_dict(state.get("state_dict", state), assign=True)
    del state
    model.eval().to(device)
    del opts
    with torch.inference_mode():
        while header := sys.stdin.buffer.read(4):
            frames, = struct.unpack("<I", header)
            part = np.empty((frames, 2), dtype=np.float32)
            if sys.stdin.buffer.readinto(part) != part.nbytes:
                return
            data = torch.from_numpy(part.T.copy()).unsqueeze(0).to(device)
            with torch.autocast(device_type=device, dtype=torch.float16, enabled=device == "cuda"):
                out = model(data)
            if device == "cuda" and not torch.isfinite(out).all():
                del out
                out = model(data)
            if not torch.isfinite(out).all():
                raise ValueError("Non-finite source estimate")
            raw = out[0].transpose(1, 2).contiguous().float().cpu().numpy()
            sys.stdout.buffer.write(memoryview(raw).cast("B"))
            sys.stdout.buffer.flush()
            del out, data, raw


if __name__ == "__main__":
    main()
