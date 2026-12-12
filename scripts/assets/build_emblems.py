"""Builds Phase 5 commercial emblem mask atlases (`client/public/emblems/*.webp` + `manifest.json`).

Uses picked Gemini Image API 2K sources in `assets-src/emblems/<name>.png` when available, and falls
back cleanly to high-precision deterministic procedural masks (`--procedural` forces fallback).

Each packed WebP is 512x512 RGBA where:
  - R=G=B = crisp normalized white luma crest (for WebGL2 additive shaders)
  - A     = identical clean alpha mask (for CSS `mask-image` HUD overlays)
  - Outer radial margin (r > 0.90) is feathered cleanly to 0 so zero border seams occur in WebGL or CSS.
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "assets-src" / "emblems"
DEST = ROOT / "client" / "public" / "emblems"
OUT_PX = 512

NAMES = ("emblem_fever", "emblem_milestone", "emblem_clear", "emblem_crash")


def _radial_margin_mask(n: int) -> np.ndarray:
    lin = np.linspace(-1.0, 1.0, n, dtype=np.float32)
    xx, yy = np.meshgrid(lin, lin)
    r = np.sqrt(xx * xx + yy * yy)
    t = np.clip((0.97 - r) / (0.97 - 0.85), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def _normalize_luma(arr: np.ndarray) -> np.ndarray:
    """Clean black floor removal + crisp crest normalization + radial edge safety."""
    x = arr.astype(np.float32) / 255.0
    # Subtract residual dark studio background (e.g. near-black 2-4% floor)
    floor = float(np.percentile(x, 30))
    x = np.clip((x - max(floor, 0.03)) / max(1e-4, 1.0 - max(floor, 0.03)), 0.0, 1.0)
    hi = float(np.percentile(x, 99.6))
    if hi > 0.12:
        x = np.clip(x / hi, 0.0, 1.0)
    # Gentle contrast lift to keep fine vector lines sharp without crushing subtle glow halos
    x = np.power(x, 0.92)
    x *= _radial_margin_mask(x.shape[0])
    # Suppress tiny <1.5% dust so black background is bit-exact 0
    x = np.where(x < 0.015, 0.0, x)
    return np.clip(np.round(x * 255.0), 0, 255).astype(np.uint8)


def _pack_rgba(luma: np.ndarray) -> Image.Image:
    rgba = np.stack([luma, luma, luma, luma], axis=-1)
    return Image.fromarray(rgba, mode="RGBA")


def _synth_procedural(name: str, n: int = OUT_PX) -> np.ndarray:
    """Deterministic geometric fallback emblem mask matching each Phase 5 silhouette."""
    img = Image.new("L", (n, n), 0)
    d = ImageDraw.Draw(img)
    cx = cy = n * 0.5
    s = n * 0.5

    if name == "emblem_fever":
        # Central hexagonal accelerator ring + symmetrical angular triple wings
        for rad, w in ((0.27, 6), (0.33, 3)):
            pts = [
                (cx + math.cos(math.radians(60 * k + 30)) * s * rad, cy + math.sin(math.radians(60 * k + 30)) * s * rad)
                for k in range(6)
            ]
            d.polygon(pts, outline=255, width=w)
        for side in (-1, 1):
            for idx, (y0, x1, x2, h) in enumerate(((0.0, 0.36, 0.80, 0.065), (-0.14, 0.34, 0.72, 0.045), (0.14, 0.34, 0.72, 0.045))):
                poly = [
                    (cx + side * s * x1, cy + s * (y0 - h)),
                    (cx + side * s * x2, cy + s * (y0 - h * 0.35 - idx * 0.04)),
                    (cx + side * s * (x2 - 0.08), cy + s * (y0 + h * 0.55 - idx * 0.02)),
                    (cx + side * s * (x1 + 0.03), cy + s * (y0 + h)),
                ]
                d.polygon(poly, fill=235 if idx == 0 else 195)
        d.arc([cx - s * 0.44, cy - s * 0.44, cx + s * 0.44, cy + s * 0.44], start=230, end=310, fill=215, width=3)
        d.arc([cx - s * 0.44, cy - s * 0.44, cx + s * 0.44, cy + s * 0.44], start=50, end=130, fill=215, width=3)

    elif name == "emblem_milestone":
        # 8-point crystalline star-burst + hollow faceted diamond core
        for k in range(8):
            ang = math.radians(k * 45)
            r_out = s * (0.76 if k % 2 == 0 else 0.52)
            r_in = s * 0.24
            half_w = math.radians(5.5 if k % 2 == 0 else 4.0)
            pts = [
                (cx + math.cos(ang) * r_out, cy + math.sin(ang) * r_out),
                (cx + math.cos(ang + half_w) * r_in, cy + math.sin(ang + half_w) * r_in),
                (cx + math.cos(ang) * (r_in * 0.85), cy + math.sin(ang) * (r_in * 0.85)),
                (cx + math.cos(ang - half_w) * r_in, cy + math.sin(ang - half_w) * r_in),
            ]
            d.polygon(pts, fill=245 if k % 2 == 0 else 195)
        for rad, w in ((0.22, 5), (0.36, 3)):
            pts = [(cx, cy - s * rad), (cx + s * rad, cy), (cx, cy + s * rad), (cx - s * rad, cy)]
            d.polygon(pts, outline=255, width=w)

    elif name == "emblem_clear":
        # Regal ceremonial halo rings + angular crystal laurel wings + crown star
        d.ellipse([cx - s * 0.44, cy - s * 0.44, cx + s * 0.44, cy + s * 0.44], outline=240, width=5)
        d.ellipse([cx - s * 0.36, cy - s * 0.36, cx + s * 0.36, cy + s * 0.36], outline=185, width=2)
        for side in (-1, 1):
            for k in range(6):
                a = math.radians(-52 + k * 21)
                rx = cx + side * math.cos(a) * s * 0.56
                ry = cy + math.sin(a) * s * 0.56
                tip_x = cx + side * math.cos(a - 0.16) * s * (0.74 - abs(k - 2.5) * 0.03)
                tip_y = cy + math.sin(a - 0.16) * s * (0.74 - abs(k - 2.5) * 0.03)
                d.polygon(
                    [
                        (rx, ry),
                        (tip_x, tip_y),
                        (rx + side * s * 0.05, ry + s * 0.05),
                    ],
                    fill=235,
                )
        # Crown 4-point star
        cy_star = cy - s * 0.56
        d.polygon(
            [
                (cx, cy_star - s * 0.11),
                (cx + s * 0.03, cy_star - s * 0.03),
                (cx + s * 0.11, cy_star),
                (cx + s * 0.03, cy_star + s * 0.03),
                (cx, cy_star + s * 0.11),
                (cx - s * 0.03, cy_star + s * 0.03),
                (cx - s * 0.11, cy_star),
                (cx - s * 0.03, cy_star - s * 0.03),
            ],
            fill=255,
        )

    else:
        # emblem_crash: shattered hexagon ring splitting along sharp diagonal cracks
        offsets = [(-0.04, -0.05), (0.05, -0.03), (0.06, 0.04), (0.01, 0.06), (-0.06, 0.04), (-0.05, -0.01)]
        for k in range(6):
            ox, oy = offsets[k]
            a0 = math.radians(60 * k + 6)
            a1 = math.radians(60 * (k + 1) - 6)
            r0, r1 = s * 0.34, s * 0.58
            pts = [
                (cx + ox * s + math.cos(a0) * r0, cy + oy * s + math.sin(a0) * r0),
                (cx + ox * s + math.cos(a0) * r1, cy + oy * s + math.sin(a0) * r1),
                (cx + ox * s + math.cos(a1) * r1, cy + oy * s + math.sin(a1) * r1),
                (cx + ox * s + math.cos(a1) * r0, cy + oy * s + math.sin(a1) * r0),
            ]
            d.polygon(pts, fill=215, outline=255, width=3)
            # Outer splinter shard
            am = 0.5 * (a0 + a1)
            d.polygon(
                [
                    (cx + ox * s * 1.6 + math.cos(am - 0.1) * s * 0.65, cy + oy * s * 1.6 + math.sin(am - 0.1) * s * 0.65),
                    (cx + ox * s * 1.9 + math.cos(am) * s * 0.80, cy + oy * s * 1.9 + math.sin(am) * s * 0.80),
                    (cx + ox * s * 1.6 + math.cos(am + 0.12) * s * 0.63, cy + oy * s * 1.6 + math.sin(am + 0.12) * s * 0.63),
                ],
                fill=235,
            )

    # Subtle optical anti-aliased halo layered behind crisp vector core
    glow = img.filter(ImageFilter.GaussianBlur(radius=3.5))
    arr = np.maximum(np.asarray(img, dtype=np.float32), np.asarray(glow, dtype=np.float32) * 0.55)
    return _normalize_luma(arr)


def build(force_procedural: bool = False) -> None:
    DEST.mkdir(parents=True, exist_ok=True)
    manifest: dict[str, dict[str, object]] = {}

    for name in NAMES:
        src_path = SRC / f"{name}.png"
        if not force_procedural and src_path.exists():
            im = Image.open(src_path).convert("L").resize((OUT_PX, OUT_PX), Image.Resampling.LANCZOS)
            luma = _normalize_luma(np.asarray(im, dtype=np.float32))
            source = "gemini"
        else:
            luma = _synth_procedural(name, OUT_PX)
            source = "procedural"

        out_img = _pack_rgba(luma)
        out_file = f"{name}.webp"
        out_img.save(DEST / out_file, format="WEBP", lossless=True, quality=90, method=6)
        manifest[name] = {
            "file": out_file,
            "size": [OUT_PX, OUT_PX],
            "source": source,
            "mean": round(float(luma.mean() / 255.0), 4),
        }
        print(f"  {out_file:24s} {source:10s} mean={manifest[name]['mean']:.4f}", flush=True)

    (DEST / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {DEST.relative_to(ROOT) / 'manifest.json'}")


def main(argv: list[str]) -> None:
    force_procedural = "--procedural" in argv[1:]
    build(force_procedural=force_procedural)


if __name__ == "__main__":
    main(sys.argv)
