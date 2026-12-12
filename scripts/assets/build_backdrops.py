"""Builds the stage's house pictures from assets-src/backdrops/ into client/public/backdrops/: the pictures the play's
backdrop is made of for a song with no jacket (client/src/stage/housePictures.ts lists them by name: change them
together; where each came from: assets-src/PROVENANCE.md, made by make_backdrops.py).

    python scripts/assets/build_backdrops.py [--src DIR] [--out DIR]

Nothing is done to a picture but making it the size the backdrop reads it at: the backdrop keeps its picture as a square
of 512 px (stage/backdrop.ts, PICTURE_PX), so a little more than that is stored. Needs Pillow.
"""

from __future__ import annotations

import argparse
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "assets-src" / "backdrops"
OUT = ROOT / "client" / "public" / "backdrops"
#: px: a picture's side in the game
SIDE = 640
QUALITY = 82


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--src", type=Path, default=SRC)
    parser.add_argument("--out", type=Path, default=OUT)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    for source in sorted(args.src.glob("*.jpg")):
        picture = Image.open(source).convert("RGB")
        side = min(picture.size)
        left, top = (picture.width - side) // 2, (picture.height - side) // 2
        picture = picture.crop((left, top, left + side, top + side)).resize((SIDE, SIDE), Image.LANCZOS)
        out = args.out / f"{source.stem}.webp"
        picture.save(out, "WEBP", quality=QUALITY, method=6)
        print(f"{out.relative_to(ROOT)}  {out.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
