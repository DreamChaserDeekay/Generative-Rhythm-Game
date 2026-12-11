"""Builds runtime Phase 2 VFX texture atlases into client/public/vfx/.

For each texture in (vfx_noise, vfx_flow, vfx_ring, vfx_flare):
  - If a Gemini-generated picked source exists in assets-src/vfx/<name>.png (created via make_vfx_textures.py),
    packs & normalizes it into client/public/vfx/<name>.webp (re-encoding RGB channels cleanly for shader use).
  - Otherwise (or with --procedural), synthesizes a mathematically seamless 1K procedural VFX texture using
    periodic FFT fBM, periodic Voronoi caustic ridges, divergence-free curl flow vectors, concentric harmonic
    shockwave plasma rings, and optical Airy-core anamorphic lens flares.

Usage:
    python scripts/assets/build_vfx_textures.py
    python scripts/assets/build_vfx_textures.py --procedural
"""

from __future__ import annotations

import hashlib
import json
import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "assets-src" / "vfx"
OUT = ROOT / "client" / "public" / "vfx"


def periodic_fbm(n: int, seed: int, octaves: list[tuple[float, float]], normalize: bool = True) -> np.ndarray:
    """Generates a mathematically 100% tileable multi-octave periodic noise field via 2D real FFT."""
    rng = np.random.default_rng(seed)
    fy = np.fft.fftfreq(n) * n
    fx = np.fft.rfftfreq(n) * n
    kx, ky = np.meshgrid(fx, fy)
    k = np.hypot(kx, ky)
    acc = np.zeros((n, n), dtype=np.float32)
    weight_sum = 0.0
    for freq, amp in octaves:
        phase = rng.uniform(0.0, 2.0 * math.pi, size=k.shape)
        band = np.exp(-0.5 * ((k - freq) / max(1.2, freq * 0.42)) ** 2) * (k > 0.5)
        spec = band * (np.cos(phase) + 1j * np.sin(phase))
        layer = np.fft.irfft2(spec, s=(n, n)).astype(np.float32)
        std = float(np.std(layer)) or 1.0
        acc += (layer / std) * amp
        weight_sum += amp
    acc /= max(weight_sum, 1e-6)
    if not normalize:
        return acc
    lo, hi = np.percentile(acc, [1.5, 98.5])
    return np.clip((acc - lo) / max(hi - lo, 1e-6), 0.0, 1.0)


def periodic_voronoi_ridges(n: int, cells: int, seed: int) -> np.ndarray:
    """Computes crisp periodic Voronoi ridge caustics (F2 - F1 ridge extraction, 100% seamless)."""
    rng = np.random.default_rng(seed)
    pts_x = (np.arange(cells)[None, :] + rng.uniform(0.15, 0.85, size=(cells, cells))).ravel() / cells
    pts_y = (np.arange(cells)[:, None] + rng.uniform(0.15, 0.85, size=(cells, cells))).ravel() / cells

    y = (np.arange(n, dtype=np.float32) + 0.5) / n
    x = (np.arange(n, dtype=np.float32) + 0.5) / n
    gx, gy = np.meshgrid(x, y)

    d1 = np.full((n, n), 1e9, dtype=np.float32)
    d2 = np.full((n, n), 1e9, dtype=np.float32)

    # Evaluate per tile block in small chunks so memory stays tiny while staying super fast in NumPy
    cell_y = np.floor(gy * cells).astype(np.int32)
    cell_x = np.floor(gx * cells).astype(np.int32)
    pts_x_2d = pts_x.reshape(cells, cells).astype(np.float32)
    pts_y_2d = pts_y.reshape(cells, cells).astype(np.float32)

    for dy in (-1, 0, 1):
        ny = (cell_y + dy) % cells
        for dx in (-1, 0, 1):
            nx = (cell_x + dx) % cells
            px = pts_x_2d[ny, nx]
            py = pts_y_2d[ny, nx]
            ddx = gx - px
            ddx -= np.round(ddx)
            ddy = gy - py
            ddy -= np.round(ddy)
            dist = np.hypot(ddx, ddy) * cells
            closer = dist < d1
            d2 = np.where(closer, d1, np.minimum(d2, dist))
            d1 = np.where(closer, dist, d1)

    ridge = np.exp(-((d2 - d1) / 0.14) ** 2)
    return np.clip(ridge, 0.0, 1.0).astype(np.float32)


def synth_vfx_noise(n: int = 1024) -> Image.Image:
    """RGB-packed seamless VFX atlas: R=fBM plasma, G=electric caustic ridges, B=crisp micro-energy grain."""
    r = periodic_fbm(n, 101, [(4, 0.45), (9, 0.30), (20, 0.17), (44, 0.08)])
    caustic_a = periodic_voronoi_ridges(n, 10, 202)
    caustic_b = periodic_voronoi_ridges(n, 22, 303)
    g = np.clip(0.68 * caustic_a + 0.45 * caustic_b * (0.4 + 0.6 * r), 0.0, 1.0)
    b = periodic_fbm(n, 404, [(24, 0.35), (56, 0.35), (120, 0.30)])
    b = np.clip(np.power(b, 1.35), 0.0, 1.0)
    rgb = np.stack([r, g, b], axis=-1)
    return Image.fromarray(np.round(rgb * 255.0).astype(np.uint8), mode="RGB")


def synth_vfx_flow(n: int = 1024) -> Image.Image:
    """RGB-packed seamless flowmap: RG=divergence-free curl velocity vector (0.5=zero), B=vertical ribbon mask."""
    pot_raw = periodic_fbm(n, 505, [(3, 0.55), (7, 0.30), (16, 0.15)], normalize=False)
    # Periodic central differences on unclipped potential -> 100% smooth divergence-free curl with zero flat spots
    dp_dy = (np.roll(pot_raw, -1, axis=0) - np.roll(pot_raw, 1, axis=0)) * 0.5
    dp_dx = (np.roll(pot_raw, -1, axis=1) - np.roll(pot_raw, 1, axis=1)) * 0.5
    vx = dp_dy
    vy = -dp_dx
    scale = float(np.percentile(np.hypot(vx, vy), 99.0)) or 1.0
    rg_x = 0.5 + 0.48 * np.tanh((vx / scale) * 1.15)
    rg_y = 0.5 + 0.48 * np.tanh((vy / scale) * 1.15)
    pot = 0.5 + 0.5 * np.tanh(pot_raw * 0.65)

    # Vertical rising cyber energy ribbons (seamless along both axes)
    y = np.linspace(0.0, 2.0 * math.pi, n, endpoint=False, dtype=np.float32)
    x = np.linspace(0.0, 2.0 * math.pi, n, endpoint=False, dtype=np.float32)
    gx, gy = np.meshgrid(x, y)
    warp = (pot - 0.5) * 2.2
    streak_a = np.power(0.5 + 0.5 * np.sin(gx * 8.0 + warp * 2.4 + np.sin(gy * 2.0) * 0.4), 5.0)
    streak_b = np.power(0.5 + 0.5 * np.sin(gx * 18.0 - warp * 3.1 + gy * 1.0), 7.0)
    fine = periodic_fbm(n, 606, [(10, 0.4), (28, 0.35), (64, 0.25)])
    b = np.clip((0.72 * streak_a + 0.45 * streak_b) * (0.45 + 0.55 * fine), 0.0, 1.0)

    rgb = np.stack([rg_x, rg_y, b], axis=-1)
    return Image.fromarray(np.round(rgb * 255.0).astype(np.uint8), mode="RGB")


def synth_vfx_ring(n: int = 1024) -> Image.Image:
    """High-precision radial shockwave ring mask (pure black edges, crisp double crest + radial plasma rays)."""
    coords = np.linspace(-1.0, 1.0, n, dtype=np.float32)
    gx, gy = np.meshgrid(coords, coords)
    r = np.hypot(gx, gy)
    ang = np.arctan2(gy, gx)

    # Angular plasma modulation & fine crystalline starburst spokes
    ang_mod = (
        0.5
        + 0.22 * np.sin(ang * 12.0 + 0.4)
        + 0.16 * np.sin(ang * 29.0 - 1.1)
        + 0.12 * np.sin(ang * 53.0 + 2.3)
    )
    spokes = np.power(np.clip(0.5 + 0.5 * np.cos(ang * 36.0 + np.sin(ang * 7.0) * 0.6), 0.0, 1.0), 8.0)

    # Primary razor-sharp blast crest at r=0.68, secondary trailing harmonic at r=0.52
    outer_crest = np.exp(-((r - 0.68) / 0.042) ** 2)
    outer_halo = 0.58 * np.exp(-((r - 0.66) / 0.115) ** 2)
    inner_crest = 0.42 * np.exp(-((r - 0.50) / 0.036) ** 2)
    radial_rays = spokes * np.exp(-((r - 0.68) / 0.14) ** 2) * (0.45 + 0.55 * (r > 0.56))

    # Strict smooth zero fade before border (r >= 0.92 -> 0.0) so UV edges never clip into squares
    border_fade = np.clip((0.95 - r) / 0.12, 0.0, 1.0)
    border_fade = border_fade * border_fade * (3.0 - 2.0 * border_fade)

    core = np.clip((outer_crest * (0.82 + 0.28 * ang_mod) + inner_crest * ang_mod) * border_fade, 0.0, 1.0)
    halo = np.clip((outer_halo + radial_rays * 0.72) * border_fade, 0.0, 1.0)
    fine = np.clip((outer_crest + radial_rays * 0.95) * border_fade, 0.0, 1.0)

    rgb = np.stack([core, halo, fine], axis=-1)
    return Image.fromarray(np.round(rgb * 255.0).astype(np.uint8), mode="RGB")


def synth_vfx_flare(w: int = 1024, h: int = 512) -> Image.Image:
    """Cinema-grade horizontal anamorphic lens flare (Airy star core + razor-thin streak + feathered tips)."""
    x = np.linspace(-1.0, 1.0, w, dtype=np.float32)
    y = np.linspace(-1.0, 1.0, h, dtype=np.float32)
    gx, gy = np.meshgrid(x, y)

    # Aspect-corrected radius for circular diffraction core
    rx = gx * 2.0
    ry = gy
    r = np.hypot(rx, ry)

    # Razor-thin horizontal anamorphic light blade
    blade_core = np.exp(-(np.abs(gy) / 0.028) ** 1.35) * np.exp(-(np.abs(gx) / 0.52) ** 1.75)
    blade_wing = 0.55 * np.exp(-(np.abs(gy) / 0.11) ** 1.4) * np.exp(-(np.abs(gx) / 0.68) ** 2.0)

    # Central diffraction star (6-point fine optical glint + bright Airy core)
    airy = np.exp(-(r / 0.11) ** 1.6) + 0.42 * np.exp(-(r / 0.34) ** 1.4)
    # Two angled diffraction blades at +/-30 deg
    d1 = np.abs(rx * 0.5 + ry * 0.866)
    d2 = np.abs(rx * 0.5 - ry * 0.866)
    star = 0.45 * (np.exp(-(d1 / 0.024) ** 1.3) + np.exp(-(d2 / 0.024) ** 1.3)) * np.exp(-(r / 0.36) ** 1.8)

    # Strict smooth zero fade before edges
    edge_x = np.clip((0.98 - np.abs(gx)) / 0.14, 0.0, 1.0)
    edge_y = np.clip((0.96 - np.abs(gy)) / 0.16, 0.0, 1.0)
    edge = edge_x * edge_y

    # Subtle optical chromatic dispersion packed into R (slightly wider) / G (balanced) / B (tighter)
    r_ch = np.clip((blade_core + blade_wing * 0.92 + airy + star) * edge, 0.0, 1.0)
    g_ch = np.clip((blade_core * 1.05 + blade_wing * 0.82 + airy * 1.05 + star * 0.9) * edge, 0.0, 1.0)
    b_ch = np.clip((blade_core * 1.12 + blade_wing * 1.08 + airy + star * 1.1) * edge, 0.0, 1.0)

    rgb = np.stack([r_ch, g_ch, b_ch], axis=-1)
    return Image.fromarray(np.round(rgb * 255.0).astype(np.uint8), mode="RGB")


SYNTHS = {
    "vfx_noise": synth_vfx_noise,
    "vfx_flow": synth_vfx_flow,
    "vfx_ring": synth_vfx_ring,
    "vfx_flare": synth_vfx_flare,
}


def build(force_procedural: bool = False) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    manifest: dict[str, dict[str, object]] = {}
    for name, synth in SYNTHS.items():
        gemini_src = SRC / f"{name}.png"
        if not force_procedural and gemini_src.exists():
            img = Image.open(gemini_src).convert("RGB")
            source = "gemini"
        else:
            img = synth()
            source = "procedural"
        dst = OUT / f"{name}.webp"
        # Lossless for flowmap (exact vector neutrality at 128), high-quality lossy for visual masks
        if name == "vfx_flow":
            img.save(dst, "WEBP", lossless=True, quality=100, method=6)
        else:
            img.save(dst, "WEBP", quality=92, method=6)
        data = dst.read_bytes()
        manifest[name] = {
            "file": dst.name,
            "source": source,
            "width": img.width,
            "height": img.height,
            "bytes": len(data),
            "sha256": hashlib.sha256(data).hexdigest(),
        }
        print(f"built {dst.name}: {img.width}x{img.height} ({source}, {len(data):,} B)")

    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    build(force_procedural="--procedural" in sys.argv)
