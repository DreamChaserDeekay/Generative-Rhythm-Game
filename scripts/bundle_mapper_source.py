"""Stage the pinned local Mapperatorinator preview for a game checkout.

The public download pin remains usable on machines without this checkout.
Only git-tracked files of the exact preview commit are included.
"""
from __future__ import annotations

import argparse
import io
import json
import subprocess
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def bundle(checkout: Path, root: Path = ROOT) -> Path:
    cfg = json.loads((root / "config/mapper.json").read_text(encoding="utf-8"))
    commit = cfg["runtime"]["localSourceCommit"]
    head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=checkout, text=True).strip()
    if head != commit:
        raise ValueError(f"Expected {commit}, found {head}")
    dest = root / "packaging/vendor/mapperatorinator"
    if dest.exists():
        raise FileExistsError(f"Refusing to overwrite {dest}")
    data = subprocess.check_output(["git", "archive", "--format=zip", commit], cwd=checkout)
    dest.parent.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        tree = Path(tmp) / "mapperatorinator"
        with zipfile.ZipFile(io.BytesIO(data)) as source:
            for name in ("LICENSE", "inference.py", "grg/repeats.py", "osuT5/osuT5/inference/cpu_block.py"):
                source.getinfo(name)
            source.extractall(tree)
        (tree / ".grg-commit").write_text(commit, encoding="ascii")
        tree.rename(dest)
    return dest


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("checkout", type=Path)
    print(bundle(p.parse_args().checkout))
