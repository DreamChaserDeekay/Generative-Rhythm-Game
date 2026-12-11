"""Builds runtime Phase 2 VFX texture atlases into client/public/vfx/.

For each texture in (vfx_noise, vfx_flow, vfx_ring, vfx_flare) a 1K procedural texture is synthesized first
(periodic FFT fBM, periodic Voronoi caustic ridges, divergence-free curl flow vectors, concentric harmonic
shockwave rings, an Airy-core anamorphic flare). Each channel means something to the shaders (hitVfx.ts,
keyBeamFx.ts):
  - vfx_ring:  R crest, G halo, B fine rays
  - vfx_flare: R / G / B the same flare, R a little wider and B a little narrower (dispersion)
  - vfx_noise: R large plasma, G caustic filaments, B fine grain (tiled)
  - vfx_flow:  RG a curl velocity (0.5 = still), B rising ribbons (tiled)
If a picked Gemini source exists in assets-src/vfx/<name>.png (make_vfx_textures.py), the channels that hold
a picture are taken from it instead: aligned (the ring's crest on r = 0.68, the flare's streak on the middle
row, cropped to the runtime aspect), made seamless where the texture is tiled (periodic + smooth
decomposition), and matched channel by channel to the procedural one's mean and 99.5th percentile so the
shaders' brightness (note contrast, flash area) stays as tuned. The velocity (vfx_flow RG) and the grain
(vfx_noise B) stay procedural. With --procedural every source is ignored.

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


def to_float(img: Image.Image) -> np.ndarray:
    return np.asarray(img, dtype=np.float32) / 255.0


def resize_float(a: np.ndarray, w: int, h: int) -> np.ndarray:
    return np.asarray(Image.fromarray(a.astype(np.float32), mode="F").resize((w, h), Image.Resampling.LANCZOS), dtype=np.float32)


def levels(a: np.ndarray, black_pct: float, white_pct: float) -> np.ndarray:
    lo, hi = np.percentile(a, [black_pct, white_pct])
    return np.clip((a - lo) / max(float(hi - lo), 1e-6), 0.0, 1.0).astype(np.float32)


def blur(a: np.ndarray, sigma: float) -> np.ndarray:
    """Gaussian blur through the FFT (wraps around: right for tiles, harmless for pictures with black borders)."""
    fy = np.fft.fftfreq(a.shape[0])[:, None]
    fx = np.fft.fftfreq(a.shape[1])[None, :]
    gain = np.exp(-2.0 * (math.pi * sigma) ** 2 * (fx * fx + fy * fy))
    return np.real(np.fft.ifft2(np.fft.fft2(a) * gain)).astype(np.float32)


def periodic(a: np.ndarray) -> np.ndarray:
    """Periodic component of the periodic + smooth decomposition (Moisan 2011): tiles without a seam, detail kept."""
    m, n = a.shape
    v = np.zeros_like(a, dtype=np.float64)
    v[0, :] += a[-1, :] - a[0, :]
    v[-1, :] += a[0, :] - a[-1, :]
    v[:, 0] += a[:, -1] - a[:, 0]
    v[:, -1] += a[:, 0] - a[:, -1]
    q = np.arange(m)[:, None]
    r = np.arange(n)[None, :]
    denom = 2.0 * np.cos(2.0 * math.pi * q / m) + 2.0 * np.cos(2.0 * math.pi * r / n) - 4.0
    denom[0, 0] = 1.0
    s_hat = np.fft.fft2(v) / denom
    s_hat[0, 0] = 0.0
    return (a - np.real(np.fft.ifft2(s_hat))).astype(np.float32)


def seam_ratio(a: np.ndarray) -> float:
    """Step across the wrap over the mean step inside (about 1 = no seam when tiled)."""
    inside = (np.abs(np.diff(a, axis=0)).mean() + np.abs(np.diff(a, axis=1)).mean()) / 2.0
    wrap = (np.abs(a[0, :] - a[-1, :]).mean() + np.abs(a[:, 0] - a[:, -1]).mean()) / 2.0
    return float(wrap / max(inside, 1e-9))


def match(a: np.ndarray, ref: np.ndarray, label: str = "") -> np.ndarray:
    """Maps `a` onto `ref`'s mean and 99.5th percentile (a power curve, then a gain), keeping its shapes.

    The curve is held within 0.5 .. 4: a sparse picture is not lifted so far that its faint dark speckle
    turns into haze (its mean then stays under the procedural one's, which only lowers the brightness).
    """
    hi = float(np.percentile(a, 99.5)) or 1.0
    x = np.clip(a / hi, 0.0, 1.0)
    ref_hi = float(np.percentile(ref, 99.5))
    target = float(ref.mean()) / max(ref_hi, 1e-6)
    lo_g, hi_g = 0.5, 4.0
    for _ in range(40):
        g = math.sqrt(lo_g * hi_g)
        if float(np.power(x, g).mean()) > target:
            lo_g = g
        else:
            hi_g = g
    g = math.sqrt(lo_g * hi_g)
    out = np.clip(np.power(x, g) * ref_hi, 0.0, 1.0)
    if label:
        print(f"  {label}: gamma {g:.2f}, mean {out.mean():.4f} (procedural {ref.mean():.4f}), p99.5 {np.percentile(out, 99.5):.3f}")
    return out


def radial_fade(n: int) -> np.ndarray:
    """The procedural ring's border fade (nothing from r = 0.95 out), so no square edge shows on the mesh."""
    c = np.linspace(-1.0, 1.0, n, dtype=np.float32)
    gx, gy = np.meshgrid(c, c)
    f = np.clip((0.95 - np.hypot(gx, gy)) / 0.12, 0.0, 1.0)
    return f * f * (3.0 - 2.0 * f)


def pack_ring(src: Image.Image, proc: np.ndarray) -> np.ndarray:
    lum = levels(to_float(src), 20.0, 99.95)
    h, w = lum.shape
    weight = lum**2
    cy = float((weight.sum(axis=1) * np.arange(h)).sum() / weight.sum())
    cx = float((weight.sum(axis=0) * np.arange(w)).sum() / weight.sum())
    half = min(cx, cy, w - cx, h - cy)
    yy, xx = np.mgrid[0:h, 0:w]
    rr = np.hypot(xx - cx, yy - cy) / half
    bins = np.clip((rr * 200).astype(np.int32), 0, 299)
    profile = np.bincount(bins.ravel(), lum.ravel(), 300) / np.maximum(np.bincount(bins.ravel(), minlength=300), 1)
    crest = (int(np.argmax(profile[40:190])) + 40 + 0.5) / 200.0
    # the crest on r = 0.68 as the procedural ring's (the shock mesh's size is tuned to it)
    crop = half * crest / 0.68
    pad = int(math.ceil(max(0.0, crop - min(cx, cy, w - cx, h - cy)))) + 2
    padded = Image.fromarray(np.pad(lum, pad).astype(np.float32), mode="F")
    box = (cx - crop + pad, cy - crop + pad, cx + crop + pad, cy + crop + pad)
    n = proc.shape[0]
    lum = np.asarray(padded.resize((n, n), Image.Resampling.LANCZOS, box=box), dtype=np.float32)
    lum = np.clip(lum, 0.0, 1.0) * radial_fade(n)
    core = match(np.power(lum, 1.5), proc[..., 0], "vfx_ring R")
    halo = match(blur(lum, n * 0.012) + 0.25 * lum, proc[..., 1], "vfx_ring G")
    fine = match(lum, proc[..., 2], "vfx_ring B")
    return np.stack([core, halo, fine], axis=-1) * radial_fade(n)[..., None]


def flare_edge(w: int, h: int) -> np.ndarray:
    x = np.linspace(-1.0, 1.0, w, dtype=np.float32)
    y = np.linspace(-1.0, 1.0, h, dtype=np.float32)
    gx, gy = np.meshgrid(x, y)
    return np.clip((0.98 - np.abs(gx)) / 0.14, 0.0, 1.0) * np.clip((0.96 - np.abs(gy)) / 0.16, 0.0, 1.0)


def pack_flare(src: Image.Image, proc: np.ndarray) -> np.ndarray:
    # most of the frame is background: everything up to the median goes to black
    lum = levels(to_float(src), 55.0, 99.98)
    h, w = lum.shape
    out_h, out_w = proc.shape[:2]
    row = int(np.argmax(blur(lum, 2.0).sum(axis=1)))
    col = int(np.argmax(blur(lum, 2.0).sum(axis=0)))
    crop_w = min(w, 2 * min(col, w - col))
    crop_h = crop_w * out_h / out_w
    if crop_h > 2 * min(row, h - row):
        crop_h = 2 * min(row, h - row)
        crop_w = crop_h * out_w / out_h
    box = (col - crop_w / 2, row - crop_h / 2, col + crop_w / 2, row + crop_h / 2)
    edge = flare_edge(out_w, out_h)
    # black margins either side, so the narrower copy (stretch < 1) can reach past the frame
    margin = int(crop_w * 0.05) + 2
    img = Image.fromarray(np.pad(lum, ((0, 0), (margin, margin))).astype(np.float32), mode="F")

    def take(stretch: float) -> np.ndarray:
        # a wider (stretch > 1) or narrower copy about the middle, for the colour fringes
        half_w = crop_w / 2 / stretch
        b = (col + margin - half_w, box[1], col + margin + half_w, box[3])
        return np.clip(np.asarray(img.resize((out_w, out_h), Image.Resampling.LANCZOS, box=b), dtype=np.float32), 0.0, 1.0) * edge

    chans = [match(take(1.035), proc[..., 0], "vfx_flare R"), match(take(1.0), proc[..., 1], "vfx_flare G"), match(take(0.965), proc[..., 2], "vfx_flare B")]
    return np.stack(chans, axis=-1) * edge[..., None]


def tile_source(src: Image.Image, n: int) -> np.ndarray:
    lum = levels(resize_float(to_float(src), n, n), 0.5, 99.8)
    return periodic(lum)


def pack_noise(src: Image.Image, proc: np.ndarray) -> np.ndarray:
    tile = tile_source(src, proc.shape[0])
    print(f"  vfx_noise seam ratio {seam_ratio(tile):.2f} (source {seam_ratio(resize_float(to_float(src), *proc.shape[:2])):.2f})")
    plasma = match(blur(tile, proc.shape[0] * 0.012), proc[..., 0], "vfx_noise R")
    caustic = match(tile, proc[..., 1], "vfx_noise G")
    return np.stack([plasma, caustic, proc[..., 2]], axis=-1)


def pack_flow(src: Image.Image, proc: np.ndarray) -> np.ndarray:
    tile = tile_source(src, proc.shape[0])
    print(f"  vfx_flow seam ratio {seam_ratio(tile):.2f} (source {seam_ratio(resize_float(to_float(src), *proc.shape[:2])):.2f})")
    return np.stack([proc[..., 0], proc[..., 1], match(tile, proc[..., 2], "vfx_flow B")], axis=-1)


PACKS = {"vfx_noise": pack_noise, "vfx_flow": pack_flow, "vfx_ring": pack_ring, "vfx_flare": pack_flare}
#: which channels come from the picture (the rest stay procedural)
FROM_PICTURE = {"vfx_noise": "RG", "vfx_flow": "B", "vfx_ring": "RGB", "vfx_flare": "RGB"}


def build(force_procedural: bool = False) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    manifest: dict[str, dict[str, object]] = {}
    for name, synth in SYNTHS.items():
        gemini_src = SRC / f"{name}.png"
        img = synth()
        source = "procedural"
        if not force_procedural and gemini_src.exists():
            proc = to_float(img)
            packed = PACKS[name](Image.open(gemini_src).convert("L"), proc)
            img = Image.fromarray(np.round(np.clip(packed, 0.0, 1.0) * 255.0).astype(np.uint8), mode="RGB")
            source = "gemini" if FROM_PICTURE[name] == "RGB" else f"gemini ({FROM_PICTURE[name]}) + procedural"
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
