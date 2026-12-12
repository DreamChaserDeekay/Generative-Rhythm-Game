"""Phase 7A Commercial Note, Long Note & Side FX 2K Art Upgrade Pipeline (gemini-nano-banana-3).

Upgrades all 9 bar+long note families (`solid`/`flat`, `prism`, `sky`, `fire`, `aqua`, `steel`,
`noir`, `wire`, `astral`), all 4 AI logo material swatches (`gpt`, `gemini`, `grok`, `claude`),
and both side FX note styles (`bar`, `dots`) to flagship commercial arcade rhythm-game quality
using Vertex AI / Gemini Image API (`gemini-nano-banana-3` 2K) with strict layout preservation
for `build_long_notes.py` and `build_side_notes.py`.

Usage:
    python scripts/assets/make_notes_p7a.py run               # Generate & store all 15 sheets (parallel)
    python scripts/assets/make_notes_p7a.py run solid prism   # Generate a subset

API key & project are read ONLY from environment variables (`GOOGLE_API_KEY`/`GEMINI_API_KEY`,
`GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`), sent via `x-goog-api-key` header.
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import os
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
LONGS_DIR = ROOT / "assets-src" / "styles" / "longs"
LONGS_REFS = LONGS_DIR / "refs"
SIDE_DIR = ROOT / "assets-src" / "styles" / "side"
SIDE_REFS = SIDE_DIR / "refs"
RECORD_PATH = LONGS_DIR / "p7a_picks.json"

MODEL = os.environ.get("GRG_IMAGE_MODEL", "gemini-nano-banana-3")
SIZE = os.environ.get("GRG_NOTE_IMAGE_SIZE", "2K")
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
VERTEX_URL = "https://aiplatform.googleapis.com/v1/projects/{project}/locations/{location}/publishers/google/models/{model}:generateContent"
STORED = 1536
MAX_WORKERS = 1
SPACING_SEC = 5.0

LAYOUT_RULES = (
    "The attached reference layout shows the EXACT bounding boxes and positions of four pieces for one skin of a "
    "high-end commercial arcade PC keyboard rhythm game: top-left = key-lane TAP NOTE; top-right = marked TAP NOTE; "
    "bottom-left = IDLE LONG NOTE vertical rail; bottom-right = HELD LONG NOTE vertical rail.\n\n"
    "UPGRADE THIS INTO FLAGSHIP COMMERCIAL ARCADE GAME ART (razor-sharp optical precision, studio-rendered multi-plane "
    "materials, luminous inner light guides, crisp micro-bevels, luxury specular catchlights).\n"
    "STRICT TECHNICAL CONSTRAINTS:\n"
    "1. EXACT GEOMETRY LOCK: Keep the exact same positions, widths, heights, and outer silhouettes of all four pieces "
    "as the attached reference layout so automated UV slicing aligns pixel-perfectly. Keep pure solid #000000 black "
    "background with wide clean black margins between all four shapes (zero stray glow leaking into the black).\n"
    "2. MONOCHROME LUMINANCE ONLY: Strictly neutral greys and pure luminous white ONLY — ZERO colour hue, ZERO tint, "
    "because the game engine tints every lane colour dynamically in WebGL. Keep average brightness clear and high-contrast "
    "(light grey body 0.65–0.85, dark recessed accents 0.18–0.35, crisp white-hot bevel/core highlights 0.95–1.0).\n"
    "3. JUDGE EDGE PRECISION: The bottom horizontal edge of each tap note is the timing edge — make it razor-straight, "
    "crisp, and the brightest highlight edge of the tap.\n"
    "4. SEAMLESS LONG BODY: Between the top and bottom end-caps of each vertical long note rail, the middle section "
    "must be vertically uniform and seamlessly repeatable (no top-to-bottom fade gradient; any inner markings evenly spaced). "
    "The HELD rail (bottom-right) must be visibly more energized and brighter with a blazing white-hot inner light core "
    "compared to the calmer IDLE rail (bottom-left).\n"
    "5. Strictly flat top-down orthographic view, zero perspective tilt, zero text, zero letters, zero numbers, zero logos.\n\n"
    "SKIN DESIGN BRIEF: "
)

LONG_SPECS: dict[str, str] = {
    "solid": (
        "FLAGSHIP CYBER-ACRYLIC DEFAULT SKIN: Precision-milled smoked optical acrylic and machined aerospace alloy. "
        "Tap note features a crisp double-chamfered specular glass bezel, subtly angled metallic left/right end-cap accents, "
        "a refined dark recessed micro-groove framing a bright glowing inner light-guide bar with a razor-crisp white-hot lower judge edge. "
        "Idle long note has twin luminous neon-glass side rails framing a sleek translucent smoked core with subtle vertical light reflections "
        "and crisp chamfered top/bottom end caps. Held long note ignites with a blazing white-hot central plasma core conduit and bright glowing bevel edges."
    ),
    "prism": (
        "LUXURY CUT-DIAMOND CRYSTAL SKIN: Master-cut optical gemstone crystal with razor-sharp multi-plane specular facets, "
        "brilliant internal caustic light refractions, high-contrast polished chamfered bevels, and crisp diamond star catchlights at opposite corners. "
        "Idle long note is a sculpted triangular refractive glass prism rail with a luminous central crystal ridge and pointed faceted end-caps. "
        "Held long note blazes with intense internal diamond starlight caustics and blindingly crisp white ridge fire."
    ),
    "sky": (
        "LUMINOUS CIRRUS-GLASS SKY SKIN: Opalescent frosted crystal-cloud aesthetic with silky pearlescent pill-beveled edges, "
        "delicate gossamer wind-stream highlights sweeping smoothly inside a translucent luminous body, and a crisp radiant halo lower edge. "
        "Idle long note is a soft ethereal translucent sky-stream ribbon with bright silky side rims and a gentle inner white wind filament. "
        "Held long note radiates bright sunlit cirrus glow down its central stream with crisp airy sparkle."
    ),
    "fire": (
        "OVERDRIVE MOLTEN-CHROME SKIN: Aggressive high-energy machined chrome and incandescent plasma lacquer. "
        "Tap note keeps its exact flame-crested silhouette with sculpted glossy bevel planes, fierce white-hot molten core edge, and precision metallic rim highlights. "
        "Idle long note is a sleek glossy armored conduit with glowing dark-rimmed sides and a razor-bright incandescent filament down its center. "
        "Held long note surges with intense white-hot overdrive plasma fire along the central channel and brilliant radiant edges."
    ),
    "aqua": (
        "HYDRO-MECHA CERAMIC SKIN: Futuristic glossy white-ceramic mecha armor and clear pressurized liquid-crystal glass. "
        "Tap note features crisp 45-degree chamfered armor plates, glossy wet optical lens dome, precision recessed hydro-vents, and a bright radiant lower edge. "
        "Idle long note is a crystal-clear wet glass hydro-rail with sharp glowing side conduits and crisp evenly spaced glowing downward chevrons along the center. "
        "Held long note surges with bright illuminated hydro-energy chevrons and vivid glossy rim highlights."
    ),
    "steel": (
        "CNC AEROSPACE TITANIUM SKIN: Heavy precision-machined brushed gunmetal & dark carbon studio hardware. "
        "Tap note features crisp CNC-milled chamfered bevels, fine horizontal brushed-metal specular grain, recessed precision dark center channel, "
        "micro hex rivets on the flanks, and a bright polished metallic lower timing edge. "
        "Idle long note is an armored brushed titanium rail with a crisp recessed central slot and evenly spaced machined rivet pairs down both sides. "
        "Held long note illuminates the central milled conduit channel with white-hot industrial laser light and bright metallic bevel speculars."
    ),
    "noir": (
        "STEALTH CYBER-TACTICAL GRAPHIC SKIN: Razor-sharp high-contrast architectural cyber design with precision angled corner chamfers, "
        "ultra-crisp double neon hairline framing, dark matte stealth interior panels, and crisp technical micro-ticks. "
        "Idle long note is a sleek dark-core architectural cyber track bounded by razor-sharp glowing twin edge rails with crisp evenly spaced glowing square pulse nodes down the center. "
        "Held long note supercharges both edge rails and center tactical square nodes into blazing bright light."
    ),
    "wire": (
        "HOLOGRAPHIC LASER-VECTOR WIREFRAME SKIN: Ultra-crisp precision luminous laser outlines around a deep dark translucent glass interior. "
        "Tap note features razor-sharp luminous double-hairline bevel wireframe, glowing diamond corner anchor vertices, fine internal holographic grid lines, and a blazing crisp lower edge. "
        "Idle long note is a hollow twin-laser parallel rail with clean subtle holographic cross-ticks and straight luminous end bars. "
        "Held long note intensifies into double-layered bright holographic laser beams with glowing plasma grid resonance inside."
    ),
    "astral": (
        "CELESTIAL OBSERVATORY NIGHT-GLASS SKIN: Deep obsidian observatory glass framed by precision-cut celestial metallic bevels, "
        "delicate engraved astronomical orbit arcs, tiny pinpoint stardust glints, and a razor-crisp glowing four-pointed compass star centerpiece. "
        "Idle long note is a deep celestial dark-glass ribbon with crisp glowing gilded-style edge rails and evenly spaced delicate starlight glints. "
        "Held long note awakens with a radiant white-hot stellar stream down the center and sparkling starlight flares along the rims."
    ),
}

MATERIAL_PROMPT = (
    "A seamless 1:1 edge-to-edge luxury surface material swatch for a flagship commercial arcade rhythm game note fill. "
    "Fill the ENTIRE square edge-to-edge with zero border, zero frame, zero object, and zero black background. "
    "Strictly neutral light greys and crisp luminous white ONLY (zero colour hue — tinted dynamically by the game engine), "
    "bright overall (luminance 0.65–0.98) so notes remain ultra-readable. Flat straight-on studio lighting, razor-sharp optical finish, "
    "no text, no letters, no logos, no watermarks.\n\nMATERIAL: {material}"
)

MATERIAL_SPECS: dict[str, str] = {
    "gpt": "Ultra-refined smooth pearl-satin architectural porcelain with silky top-left studio specular sheen, subtle luminous ceramic depth, and ultra-fine luxury matte-gloss gradient.",
    "gemini": "Radiant multi-layered optical crystal glass with silky diagonal caustic light refractions, luminous pearlescent inner glow, and razor-crisp specular lens glints.",
    "grok": "Precision mirror-polished dark-silver aerospace chrome with bold diagonal razor-sharp anisotropic studio light bands and crisp high-contrast metallic sheen.",
    "claude": "Sculptural fine artisan alabaster ceramic with delicate directional studio light, refined tactile micro-grain, and soft warm-lit luminous satin relief.",
}

SIDE_PROMPTS: dict[str, str] = {
    "bar": (
        "The attached reference layout shows TWO horizontal pieces on pure #000000 black for a commercial arcade rhythm game's "
        "semi-transparent overlay FX side lane: TOP = wide FX TAP BAR; BOTTOM = wide FX LONG NOTE body with bright top/bottom end bands.\n\n"
        "UPGRADE INTO FLAGSHIP HOLOGRAPHIC CYBER-GLASS FX ART:\n"
        "- Keep the EXACT bounding boxes, widths, heights, and rounded/straight silhouettes of both pieces on pure #000000 black.\n"
        "- Strictly neutral greyscale and pure luminous white ONLY (zero colour hue — tinted dynamically by the game).\n"
        "- TOP FX TAP BAR: Sleek chamfered laser-glass bar with bright glowing precision side brackets, crisp luminous top/bottom bevel rims, "
        "and a clean glossy translucent center with a subtle inner holographic light bar.\n"
        "- BOTTOM FX LONG BODY: Bright razor-crisp luminous top and bottom end bars, bright glowing laser side-rails on the far left and far right edges, "
        "and a CLEAN, EVEN, SEMI-TRANSPARENT mid-dark grey interior (luminance ~0.24–0.32 so regular key notes underneath stay super readable!) "
        "accented with a very delicate, evenly repeating seamless holographic diagonal cyber-weave / fine micro-scanline pattern (NO large blobs, NO uneven top-to-bottom gradient).\n"
        "- Strictly flat top-down orthographic view, zero text, zero logos."
    ),
    "dots": (
        "The attached reference layout shows rows of circular LED dots on pure #000000 black for a commercial arcade rhythm game's "
        "LED matrix FX side lane (upper rows = bright LIT optical LED jewels; lower rows = calmer DIM standby LED lenses).\n\n"
        "UPGRADE INTO FLAGSHIP PRECISION OPTICAL LED MATRIX ART:\n"
        "- Keep the EXACT grid positions, circular sizes, and brightness hierarchy (top rows blazing bright lit, bottom rows clearly dimmer) on pure #000000 black.\n"
        "- Strictly neutral greyscale and luminous white ONLY (zero colour hue — tinted dynamically by the game).\n"
        "- Each LIT dot is a razor-sharp faceted optical glass LED lens with a blinding white-hot pinpoint center, crisp concentric refractive inner ring, and tight clean radial micro-halo (never touching neighbour dots).\n"
        "- Each DIM dot is a clean dark-beveled optical glass lens with a soft subtle inner ring glow.\n"
        "- Strictly flat top-down orthographic view, zero text, zero logos."
    ),
}


def endpoint(model: str) -> str:
    if os.environ.get("GRG_IMAGE_ENDPOINT"):
        return os.environ["GRG_IMAGE_ENDPOINT"].format(model=model)
    project = os.environ.get("GOOGLE_CLOUD_PROJECT")
    if project:
        loc = os.environ.get("GOOGLE_CLOUD_LOCATION") or "global"
        return VERTEX_URL.format(project=project, location=loc, model=model)
    return GEMINI_URL.format(model=model)


def api_key() -> str:
    key = (os.environ.get("GOOGLE_API_KEY") or os.environ.get("GEMINI_API_KEY") or "").strip()
    if not key:
        raise SystemExit("GOOGLE_API_KEY (or GEMINI_API_KEY) is required.")
    return key


def call_gemini(prompt: str, ref_path: Path | None = None, attempts: int = 6) -> tuple[bytes, dict]:
    parts: list[dict] = []
    if ref_path is not None:
        parts.append({"inlineData": {"mimeType": "image/jpeg", "data": base64.b64encode(ref_path.read_bytes()).decode()}})
    parts.append({"text": prompt})
    body = {
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": {
            "responseModalities": ["IMAGE"],
            "imageConfig": {"aspectRatio": "1:1", "imageSize": SIZE},
            "thinkingConfig": {"thinkingLevel": "MEDIUM"},
        },
    }
    url = endpoint(MODEL)
    key = api_key()
    last_err: Exception | None = None
    for attempt in range(1, attempts + 1):
        req = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"), method="POST")
        req.add_header("x-goog-api-key", key)
        req.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(req, timeout=300) as resp:
                out = json.loads(resp.read().decode("utf-8"))
            for cand in out.get("candidates", []):
                for part in cand.get("content", {}).get("parts", []):
                    if "inlineData" in part:
                        return base64.b64decode(part["inlineData"]["data"]), out.get("usageMetadata", {})
            raise RuntimeError(f"no image in response: {json.dumps(out)[:240]}")
        except urllib.error.HTTPError as exc:
            last_err = exc
            if attempt < attempts:
                wait = 12.0 * attempt if exc.code == 429 else 4.0 * attempt
                time.sleep(wait)
        except Exception as exc:
            last_err = exc
            if attempt < attempts:
                time.sleep(4.0 * attempt)
    raise RuntimeError(f"Gemini generation failed after {attempts} attempts: {last_err}")


def save_jpg(raw_png: bytes, dest: Path, size: int = STORED) -> tuple[str, list[int]]:
    img = Image.open(io.BytesIO(raw_png)).convert("RGB")
    orig_size = [img.width, img.height]
    if img.width != size or img.height != size:
        img = img.resize((size, size), Image.LANCZOS)
    dest.parent.mkdir(parents=True, exist_ok=True)
    img.save(dest, "JPEG", quality=95, subsampling=0)
    sha = hashlib.sha256(raw_png).hexdigest()[:16]
    return sha, orig_size


def all_targets() -> list[str]:
    return [*LONG_SPECS.keys(), *MATERIAL_SPECS.keys(), *(f"side:{k}" for k in SIDE_PROMPTS.keys())]


def generate_one(target: str) -> tuple[str, dict]:
    if target.startswith("side:"):
        name = target.split(":", 1)[1]
        ref = SIDE_REFS / f"{name}.jpg"
        prompt = SIDE_PROMPTS[name]
        raw, usage = call_gemini(prompt, ref_path=ref)
        dest = SIDE_DIR / f"{name}.jpg"
        sha, orig = save_jpg(raw, dest)
        return target, {
            "file": str(dest.relative_to(ROOT)).replace("\\", "/"),
            "model": MODEL,
            "size": SIZE,
            "origPx": orig,
            "sha256": sha,
            "tokens": usage.get("totalTokenCount", 0),
        }
    if target in MATERIAL_SPECS:
        prompt = MATERIAL_PROMPT.format(material=MATERIAL_SPECS[target])
        raw, usage = call_gemini(prompt, ref_path=None)
        dest = LONGS_DIR / f"{target}.jpg"
        sha, orig = save_jpg(raw, dest)
        return target, {
            "file": str(dest.relative_to(ROOT)).replace("\\", "/"),
            "model": MODEL,
            "size": SIZE,
            "origPx": orig,
            "sha256": sha,
            "tokens": usage.get("totalTokenCount", 0),
        }
    if target in LONG_SPECS:
        ref = LONGS_REFS / f"{target}.jpg"
        prompt = f"{LAYOUT_RULES}{LONG_SPECS[target]}"
        raw, usage = call_gemini(prompt, ref_path=ref)
        dest = LONGS_DIR / f"{target}.jpg"
        sha, orig = save_jpg(raw, dest)
        return target, {
            "file": str(dest.relative_to(ROOT)).replace("\\", "/"),
            "model": MODEL,
            "size": SIZE,
            "origPx": orig,
            "sha256": sha,
            "tokens": usage.get("totalTokenCount", 0),
        }
    raise ValueError(f"Unknown Phase 7A target: {target}")


def main(argv: list[str]) -> int:
    if len(argv) < 2 or argv[1] != "run":
        print("Usage: python scripts/assets/make_notes_p7a.py run [target ...]")
        print("Targets:", ", ".join(all_targets()))
        return 1
    targets = argv[2:] or all_targets()
    api_key()
    rec = json.loads(RECORD_PATH.read_text(encoding="utf-8")) if RECORD_PATH.exists() else {}
    rec.setdefault("items", {})
    t0 = time.perf_counter()
    failed: list[str] = []
    for idx, target in enumerate(targets):
        if idx > 0:
            time.sleep(SPACING_SEC)
        try:
            name, meta = generate_one(target)
            rec["items"][name] = meta
            RECORD_PATH.write_text(json.dumps(rec, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
            print(f"OK   {name:12s} {meta['origPx'][0]}x{meta['origPx'][1]} tok={meta['tokens']:5d} sha={meta['sha256']} -> {meta['file']}", flush=True)
        except Exception as exc:
            failed.append(f"{target}: {exc}")
            print(f"FAIL {target:12s} {exc}", flush=True)
    rec["model"] = MODEL
    rec["size"] = SIZE
    rec["updatedAt"] = time.strftime("%Y-%m-%d %H:%M:%S")
    RECORD_PATH.write_text(json.dumps(rec, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    total_tok = sum(int(m.get("tokens", 0)) for m in rec["items"].values())
    print(f"Done in {time.perf_counter() - t0:.1f}s | generated={len(targets) - len(failed)}/{len(targets)} | total_tokens={total_tok}")
    if failed:
        print("Failures:", *failed, sep="\n  ")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
