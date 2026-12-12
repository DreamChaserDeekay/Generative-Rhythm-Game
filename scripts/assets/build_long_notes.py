"""Builds the notes and long notes drawn with the image model (assets-src/styles/longs/<long>.jpg, made by
make_long_notes.py): the tap into client/public/media/notes/<note>.png ("notes/<note>": the key lanes' tap, NOTE_W × NOTE_H; the sheets
have a scratch's tap beside it, of when there was a scratch lane, which is not built), the long note into client/public/media/longs/<long>.png ("longs/<long>"),
listed in client/public/media/manifest.json (its other entries are kept). The long note is in the layout of the concept sets' long.png (build_styles.py): 512 × 256,
body idle | body held | end idle | end held, 128 wide, the body a tile that repeats along the note, the ends
`end` px deep, as tint pictures (red how much of the lane colour shows, green how far it is lifted toward white).

    python scripts/assets/build_long_notes.py [<long> ...]

The game draws a note or long note from its picture where it is listed (client/src/render/styleArt.ts: ART_NOTES,
ART_LONGS, whose ends' depth must match end_px below) and loaded; without it, from code. Needs Pillow, numpy and scipy.
"""

from __future__ import annotations

import json
import sys

import numpy as np

from build_styles import LONG_TILE, LONG_W, MEDIA, SRC, blobs, load, paste, resize_premultiplied, save_rgba, seamless_rows, shape_alpha, tint, unpremultiply, value

NOTE_STRETCH = 1.7
#: the code's end depth per body width (tintArt.ts: LONG_PAINT[…].endDepth): the end is cut from the rail's top as deep
END_DEPTH = {"prism": 0.5 * NOTE_STRETCH * 0.55}
#: the references were drawn for a lane 0.72 grey: a value of 0.72 is all of the lane colour
GAIN = 1 / 0.72
#: `see`: the body's dark inside, half see-through (its alpha), as the code's is; `window`: where the body's tile is cut
#: from the idle rail (its first row and its rows, of the rail as found: from halfway between one mark and the next
#: to halfway between it and the one after, so a tile holds one mark whole; read off the picture), else one width of
#: its middle (the generated rails are short: a longer stretch would take in their ends' details)
LOOK: dict[str, dict] = {
    # Continuous glowing tubes: damp vertical luminance blotches (`smooth_y`: (idle, held)) so HI_SPEED 10
    # scrolling keeps razor-sharp horizontal neon rails with comfortable WCAG 2.3.1 transition headroom (P2 fix).
    "solid": {"smooth_y": (0.82, 0.55)}, "prism": {"smooth_y": (0.45, 0.25)}, "sky": {"see": 0.55, "smooth_y": (0.45, 0.25)}, "fire": {"smooth_y": (0.88, 0.55)},
    # a chevron every 460 rows (at 310 and 770), a rivet pair every 410 (305, 715), a square every 230 (210, 440, 670)
    "aqua": {"see": 0.75, "window": (80, 460)}, "steel": {"window": (100, 410)}, "noir": {"window": (325, 230)}, "wire": {"see": 0.4},
    "astral": {},
}
OUT = MEDIA / "longs"


def end_px(long: str) -> int:
    """How deep the end is in the built picture (px of 128 across), as the code's end for its width."""
    return round(LONG_W * END_DEPTH.get(long, 0.2) * NOTE_STRETCH)


def solid(v: np.ndarray, box: tuple[slice, slice], thresh: float = 0.08) -> tuple[slice, slice]:
    """The rail itself in its box: the rows and columns inside its outer lit silhouette
    (filling dark interiors between glowing twin edge rails such as noir, wire, and astral)."""
    ys, xs = box
    lit = v[ys, xs] > thresh
    # Fill between leftmost & rightmost lit pixels on each row so hollow/dark-core rails keep their full silhouette
    filled = np.maximum.accumulate(lit, axis=1) & np.maximum.accumulate(lit[:, ::-1], axis=1)[:, ::-1]
    rows = np.flatnonzero(filled.mean(axis=1) > 0.65)
    cols = np.flatnonzero(filled.mean(axis=0) > 0.65)
    if rows.size == 0 or cols.size == 0:
        return ys, xs
    return slice(ys.start + int(rows[0]), ys.start + int(rows[-1]) + 1), slice(xs.start + int(cols[0]), xs.start + int(cols[-1]) + 1)


#: the tap's layout in media/notes/<note>.png (styleArt.ts: ART_NOTE): the key lanes' tap, NOTE_W × NOTE_H at
#: NOTE_TOP of a picture NOTE_ROW deep
NOTE_W, NOTE_H, NOTE_ROW, NOTE_TOP = 1024, 224, 256, 16
#: each long note's tap style (the skin's note)
NOTE_OF = {"solid": "flat"}


def level(rgba: np.ndarray, mid: int, length: int) -> np.ndarray:
    """The rail with its tint evened out along its length about its middle: a picture a little brighter at one end
    than the other would show a step at every tile of the body."""
    out = rgba.copy()
    span = slice(max(0, mid - length), min(len(rgba), mid + length))
    rows = rgba[span, :, 0].mean(axis=1)
    # the drift: a straight line fitted to the rows' means
    y = np.arange(len(rows), dtype=np.float32)
    k, c = np.polyfit(y, rows, 1)
    trend = k * y + c
    target = float(rows.mean())
    out[span, :, 0] = np.clip(rgba[span, :, 0] * (target / np.maximum(trend, 1e-3))[:, None], 0, 1)
    return out


def build_taps(long: str, v: np.ndarray, below: int) -> dict:
    """The key lanes' tap above the rails (the left of the two there: the right one is the scratch's, not built) as a
    tint picture, stretched to NOTE_W × NOTE_H."""
    ys, xs = sorted(blobs(v[:below], 0.15, 2), key=lambda b: b[1].start)[0]
    atlas = np.zeros((NOTE_ROW, NOTE_W, 4), np.float32)
    # all of its outline (the fire's flames rise off it: not "mostly lit" rows)
    tap = v[ys, xs]
    alpha = shape_alpha(tap)
    rgba = tint(unpremultiply(tap, alpha), alpha, gain=GAIN, lift=0.74, white=0.8)
    paste(atlas, resize_premultiplied(rgba, NOTE_W, NOTE_H), 0, NOTE_TOP)
    note = NOTE_OF.get(long, long)
    save_rgba(atlas, MEDIA / "notes" / f"{note}.png")
    return {f"notes/{note}": {"file": f"notes/{note}.png", "bundle": "notes", "size": [NOTE_W, NOTE_ROW]}}


def build(long: str) -> dict:
    look = LOOK[long]
    v = value(load(SRC / "longs" / f"{long}.jpg"))
    # the two rails (the tallest shapes), found above their glow; the taps above them
    idle, held = sorted(sorted(blobs(v, 0.06, 4), key=lambda b: b[0].stop - b[0].start)[-2:], key=lambda b: b[1].start)
    textures = build_taps(long, v, min(idle[0].start, held[0].start) - 4)
    end = end_px(long)
    atlas = np.zeros((256, 512, 4), np.float32)
    width = (lambda xs: xs.stop - xs.start)(solid(v, idle, 0.08)[1])
    for i, (box, (lift, white)) in enumerate([(idle, (0.74, 0.75)), (held, (0.6, 0.9))]):
        ys, xs = solid(v, box, 0.08 if i == 0 else 0.18)
        # both as wide as the idle rail (a held rail's glow can pass for its edge), about its own middle
        mid_x = (xs.start + xs.stop) // 2
        xs = slice(mid_x - width // 2, mid_x - width // 2 + width)
        rail = v[ys, xs]
        rail_w = xs.stop - xs.start
        alpha = shape_alpha(rail)
        own = unpremultiply(rail, alpha)
        if "see" in look:
            alpha = np.where((alpha > 0.99) & (own < 0.18), look["see"], alpha)
        rgba = tint(own, alpha, gain=GAIN, lift=lift, white=white)
        # the body: one tile of the rail (body_window: one mark whole, or a width of its plain middle), the idle rail's
        # window for both (alike in length for its width), stored LONG_TILE deep (the game stretches it back: `tile`),
        # its two ends blended over a few rows so it repeats without a seam
        if i == 0:
            y0, length = look.get("window") or (rail.shape[0] // 2 - rail_w // 2, rail_w)
            blend_est = max(2, length // 10)
            if y0 + length + blend_est > rail.shape[0]:
                length = min(length, max(16, rail.shape[0] - blend_est - 2))
                y0 = max(0, (rail.shape[0] - length - blend_est) // 2)
            share, tiles = y0 / rail.shape[0], length / rail_w
        else:
            y0, length = round(share * rail.shape[0]), round(tiles * rail_w)
        blend = max(2, length // 10)
        if y0 + length + blend > rgba.shape[0]:
            length = min(length, max(16, rgba.shape[0] - blend - 2))
            y0 = max(0, min(y0, rgba.shape[0] - length - blend))
        rgba = level(rgba, y0 + length // 2, length)
        body = seamless_rows(rgba[y0:y0 + length + blend], length, blend)
        if "smooth_y" in look:
            sy = float(look["smooth_y"][i])
            if sy > 0:
                col_mean = body.mean(axis=0, keepdims=True)
                body = (1.0 - sy) * body + sy * col_mean
        paste(atlas, resize_premultiplied(body, LONG_W, LONG_TILE), i * LONG_W, 0)
        # the end: the rail's top, as deep for its width as the code's end
        cap = round(end * rail_w / LONG_W)
        paste(atlas, resize_premultiplied(rgba[:cap], LONG_W, end), 256 + i * LONG_W, 0)
    save_rgba(atlas, OUT / f"{long}.png")
    print(long, "tile", round(tiles, 4))
    return {**textures, f"longs/{long}": {"file": f"longs/{long}.png", "bundle": "notes", "size": [512, 256]}}


#: the AI companies' notes' materials (make_long_notes.py material): a tint square filling the mark (styleArt.ts: ART_MATERIALS)
MATERIALS = ("gpt", "gemini", "grok", "claude")
MATERIAL_PX = 512


def build_material(logo: str) -> dict:
    """The material as a tint picture, opaque: its light grey all of the lane colour, its brightest lifted toward white."""
    from PIL import Image

    a = load(SRC / "longs" / f"{logo}.jpg")
    v = np.asarray(Image.fromarray((value(a) * 255).astype(np.uint8)).resize((MATERIAL_PX, MATERIAL_PX), Image.LANCZOS), np.float32) / 255
    rgba = tint(v, np.ones_like(v), gain=1 / 0.6, lift=0.72, white=0.6)
    save_rgba(rgba, MEDIA / "notes" / f"{logo}.png")
    return {f"notes/{logo}": {"file": f"notes/{logo}.png", "bundle": "notes", "size": [MATERIAL_PX, MATERIAL_PX]}}


def main() -> None:
    longs = sys.argv[1:] or [p.stem for p in sorted((SRC / "longs").glob("*.jpg"))]
    path = MEDIA / "manifest.json"
    manifest = json.loads(path.read_text(encoding="utf-8"))
    textures = manifest["textures"]
    for long in longs:
        if long in MATERIALS:
            textures.update(build_material(long))
            print(long, "material")
            continue
        if long not in LOOK:
            sys.exit(f"unknown long note: {long}")
        textures.update(build(long))
        print(long, "end", end_px(long))
    manifest["textures"] = dict(sorted(textures.items()))
    path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
