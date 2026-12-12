"""Phase 7B Commercial Arcade Gear Deck Panels 2K Rebuild Pipeline (gemini-nano-banana-3).

Upgrades all 13 gear deck panels (`standard`, `prism`, `sky`, `fire`, `gpt`, `gemini`,
`grok`, `claude`, `aqua`, `steel`, `noir`, `wire`, `astral`) to flagship commercial arcade
rhythm-game hardware & material craftsmanship using Vertex AI / Gemini Image API
(`gemini-nano-banana-3`, 21:9 2K) while locking every `PANEL_MARKS` lighting anchor and
exact target resolution in `client/src/render/deckPanels.json`.

Usage:
    python scripts/assets/make_panels_p7b.py run                 # Generate all 13 panels
    python scripts/assets/make_panels_p7b.py run standard prism  # Generate a subset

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
from pathlib import Path

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[2]
PANELS_DIR = ROOT / "assets-src" / "gears" / "panels"
DECK_PANELS_JSON = ROOT / "client" / "src" / "render" / "deckPanels.json"
RECORD_PATH = PANELS_DIR / "p7b_picks.json"

MODEL = os.environ.get("GRG_IMAGE_MODEL", "gemini-nano-banana-3")
SIZE = os.environ.get("GRG_PANEL_IMAGE_SIZE", "2K")
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
VERTEX_URL = "https://aiplatform.googleapis.com/v1/projects/{project}/locations/{location}/publishers/google/models/{model}:generateContent"
SPACING_SEC = 5.5

ALL_GEARS = [
    "standard",
    "prism",
    "sky",
    "fire",
    "gpt",
    "gemini",
    "grok",
    "claude",
    "aqua",
    "steel",
    "noir",
    "wire",
    "astral",
]

COMMON_RULES = (
    "The attached image is the EXACT layout and coordinate reference for the lower controller deck panel "
    "(below the key row) of a flagship commercial PC arcade rhythm game.\n\n"
    "REMASTER THIS PANEL INTO AAA COMMERCIAL ARCADE QUALITY (studio-raytraced surface materials, ultra-crisp "
    "machined micro-bevels, authentic physical depth, premium lighting & optical glass reflections, 2K razor sharpness).\n"
    "STRICT CONSTRAINTS:\n"
    "1. EXACT COMPOSITION & LIGHTING ANCHOR LOCK: Keep every major element, silhouette, and glowing light indicator "
    "at the EXACT same relative coordinates and proportions as the attached reference so the game engine's dynamic "
    "real-time light overlays align pixel-perfectly.\n"
    "2. FULL-BLEED FLAT ORTHOGRAPHIC PANEL: Fill the entire 21:9 frame edge-to-edge cleanly as a flat top-down "
    "orthographic hardware/artwork deck panel. Zero black letterbox bars, zero white borders, zero perspective keystone "
    "distortion, zero HUD score/combo numbers added.\n"
    "3. PRESERVE THEME & MOTIFS: Keep the exact iconic theme, color palette, and signature visual motifs of the "
    "attached reference, upgrading flat/plastic rendering into museum-grade material craft.\n\n"
    "PANEL DESIGN BRIEF: "
)

PANEL_SPECS: dict[str, str] = {
    "standard": (
        "FLAGSHIP SOUND-VOLTEX / EZ2ON INSPIRED CYBER ARCADE CONTROLLER DECK: Transform this plain matte slab into "
        "a sleek, ultra-premium dark obsidian & CNC-machined gunmetal arcade console panel. "
        "CRITICAL: Keep the recessed glowing cyan LED power bar at the EXACT bottom-center location (centered horizontally, "
        "about 40% wide, near the bottom edge at ~88% height) as in the reference, upgrading it into an optical glass light-guide "
        "strip set in a chamfered titanium bezel with subtle cyan reflection on the bevel walls. "
        "Flank the deck symmetrically with sculpted angular brushed-graphite chassis wings, precision micro-perforated dark "
        "acoustic speaker grilles on the far left and right, subtle recessed carbon-weave side insets, a dark smoked optical "
        "glass center deck plate with hairline machined geometric seam lines and tiny recessed hex fasteners, and faint cool "
        "cyan edge specular accents. Keep the overall palette dark, refined, and high-contrast (#181c24 to #2d3340) so bright "
        "keycaps above and notes shine effortlessly. Zero text, zero letters, zero logos."
    ),
    "prism": (
        "LUXURY CUT-DIAMOND OPTICAL CRYSTAL DECK: Remaster this crystal panel into a breathtaking studio-rendered "
        "faceted diamond and sapphire-quartz prism surface. Preserve the clean wide diagonal crystal planes, luminous "
        "pearl-ice-blue and pale lavender palette, and crisp top-left/top-center specular star catchlights, while dramatically "
        "upgrading internal optical depth, razor-sharp polished bevel edges, subtle rainbow spectral dispersion along the "
        "facet junctions, and crystal-clear glassy caustics. Zero text, zero letters."
    ),
    "sky": (
        "ANIME-ARCADE SUNLIT SKY AVIONICS WINDOW DECK: Remaster this sky window panel into a luminous Makoto-Shinkai "
        "style sunlit cirrus & billowing cumulus cloudscape framed by precision CNC-machined frosted silver-glass perimeter trim. "
        "Preserve the lush cobalt-to-cerulean gradient, glowing sunlit clouds at left and bottom-right, delicate flowing white "
        "wind-stream ribbons with subtle starlight sparkles, and sleek diagonal anti-reflective glass reflection across the "
        "sky dome window. Ultra-clean painterly depth and crisp glass rim highlights. Zero text, zero letters."
    ),
    "fire": (
        "FIRESTARTER OVERDRIVE CONCERT STAGE DECK: Remaster this pop-rock comeback stage panel into breathtaking "
        "glossy black-chrome and crimson-neon concert production art. Preserve the EXACT four iconic stylized performer "
        "silhouettes, the sculpted metallic chrome 'FIRESTARTER' title lettering in the lower center, the hot crimson-pink "
        "stage spotlights, crisscrossing sharp laser beams, and floating glowing embers/petals, upgrading the metal chrome "
        "bevel reflections, atmospheric volumetric stage haze, glowing rim lights on the silhouettes, and rich glossy lacquer finish."
    ),
    "gpt": (
        "FLAGSHIP PEARL-GLASS & TACTILE ARCADE DECK (GPT THEME): Remaster this deck into studio-raytraced tactile "
        "hardware luxury. Preserve the EXACT central sculpted obsidian-chrome hexagonal swirl emblem (centered) and the "
        "iconic glossy crimson 'RESET' arcade push-button surrounded by its brushed aluminum collar and glowing emerald LED "
        "progress ring at bottom-right. Upgrade the matte porcelain deck plate into silky frosted micro-beaded opalescent "
        "glass with soft pastel iridescent ambient light reflections at the four corners, refined perimeter chamfer bevel, "
        "and ultra-realistic anodized metal / glass material shading."
    ),
    "gemini": (
        "FLAGSHIP PRISMATIC PEARL & RAYTRACED CHROME DECK (GEMINI THEME): Remaster this deck into ultra-clean "
        "studio industrial design art. Preserve the EXACT composition: sculpted dark liquid-chrome 'Gemini' 3D wordmark "
        "centered, jeweled brushed-gold crown perched on the 'G', translucent rainbow-refracting glass four-point star on the "
        "left, and the playful sculpted studio-lit yellow banana at bottom-right. Upgrade the surface into finely brushed "
        "pearl-titanium glass with soft diagonal prism caustics, crisp raytraced contact shadows, and museum-grade specular polish."
    ),
    "grok": (
        "AEROSPACE OBSIDIAN TITANIUM DECK (GROK THEME): Remaster this deck into heavy-duty aerospace machined metal art. "
        "Preserve the EXACT composition: central CNC-brushed titanium 'X' monolith, cute stylized Shiba dog riding a gleaming "
        "stainless-steel 'SPACEX' rocket with blazing blue-white ionized plasma thruster exhaust, smooth matte-white mascot "
        "orb with two dark eyes peeking from bottom-left, and the burnt-orange slashed orbital ring emblem at top-right. "
        "Upgrade the dark anodized carbon-titanium deck surface, metallic reflections, thruster sparks, and dramatic studio rim lighting."
    ),
    "claude": (
        "CRAFT STUDIO ARCHIVAL PAPER & CLAY RELIEF DECK (CLAUDE THEME): Remaster this deck into museum-grade tactile "
        "editorial illustration & sculptural matte ceramic relief. Preserve the EXACT composition: terracotta sunburst rays "
        "at top-left, warm ochre/amber brushstroke accents, bold hand-lettered charcoal ink 'Claude' script, charming stylized "
        "pelican with red scarf riding a red bicycle in the center, tiny pebbles below, and the adorable sculptural matte "
        "terracotta boxy mascot figurine at bottom-right. Upgrade the deck into rich textured cotton rag archival paper with "
        "crisp natural daylight shadows, tactile sculpted matte clay bevels, and artisanal print depth."
    ),
    "aqua": (
        "MECHA HYDRO-CORE CONSOLE DECK (AQUA THEME): Remaster this clean white mecha hardware deck into flagship "
        "CNC-milled pearl-white aerospace armor and crystal-clear hydro-glass. Preserve the EXACT layout and coordinates: "
        "white chamfered armored corner plates with recessed hex bolts and glowing cyan under-trim, central white three-arrow "
        "turbine ring surrounding the glowing cyan spherical optical core (centered at 50%, 51%), translucent glowing aqua "
        "diagonal vent louvers flanking left and right, vibrant magenta-pink accent chevrons/stripes on the sides, and "
        "concentric illuminated water ripples inside the deep teal glass deck bay. Zero text, zero letters."
    ),
    "steel": (
        "INDUSTRIAL PRO-AUDIO SYNTHESIZER DECK (STEEL THEME): Remaster this brushed gunmetal studio hardware deck into "
        "photorealistic CNC-machined dark anodized aluminum and optical sapphire glass. Preserve the EXACT layout and "
        "coordinates: heavy horizontal brushed gunmetal upper bezel step, recessed precision groove and micro status LEDs, "
        "glowing cyan-blue angled optical glass visor window at the right edge (74%–100% X, 40%–55% Y), two recessed "
        "beveled capsule dual-LED VU meter bars on the lower left (vivid green segments + vivid cobalt-blue segments behind "
        "curved glass), and the precision milled tri-circle emblem at bottom-right. Zero text, zero letters."
    ),
    "noir": (
        "TACTICAL CRIMSON MICRO-LED MATRIX DECK (NOIR THEME): Remaster this high-contrast stealth cyber deck into "
        "an ultra-crisp dark obsidian micro-LED display board beneath smoked optical acrylic. Preserve the EXACT layout: "
        "fine uniform perforated dark dot-matrix grid across the entire deck, blazing crimson-red and crisp pure-white "
        "illuminated LED cyber arcs, vertical white dot guide rails at left/right, geometric chevron stripes, and the "
        "twin symmetrical crimson LED dot clusters in the lower-left (16%–30% X, 72%–84% Y) and lower-right (70%–84% X, "
        "72%–84% Y). Elevate LED bloom crispness, glossy dark recessed substrate depth, and stealth arcade precision. Zero text."
    ),
    "wire": (
        "HOLOGRAPHIC CAD VECTOR GLASS DECK (WIRE THEME): Remaster this cyber wireframe HUD deck into razor-sharp "
        "luminous white optical vector engraving layered inside deep obsidian smoked glass. Preserve the EXACT layout: "
        "central glowing open geometric ring + trapezoidal core + two orbital dots (centered at 50%, 46%), tilted elliptical "
        "orbital rings, calibrated circular degree tick dial, subtle circuit-board traces & microchip outlines in the dark "
        "background, floating frosted crystal-glass 3D bars with dot matrices at lower-left and lower-right, directional "
        "chevrons at left/right edges, and soft cool white projector glow rising from the bottom center. Zero text."
    ),
    "astral": (
        "CELESTIAL SAPPHIRE ASTROLABE DECK (ASTRAL THEME): Remaster this starry-night deck into luminous deep-indigo "
        "celestial glass and filigree silver-gold craftsmanship. Preserve the EXACT layout: shimmering midnight-indigo water "
        "ripples, central radiant four-pointed star with sculpted iridescent crystalline angel wings (centered at 50%, 50%), "
        "delicate tilted orbital astrolabe rings with calibrated constellation degree markings, glowing lunar phase sequence "
        "centered above and below the star, and symmetrical pale moon-blue floral blossom & crystalline petal clusters framing "
        "the far left and right edges with soft bokeh starlight blossoms along the bottom. Zero text, zero letters."
    ),
}


def api_key() -> str:
    key = os.environ.get("GOOGLE_API_KEY") or os.environ.get("GEMINI_API_KEY")
    if not key:
        sys.exit("GOOGLE_API_KEY / GEMINI_API_KEY environment variable is required")
    return key


def endpoint() -> tuple[str, str]:
    project = os.environ.get("GOOGLE_CLOUD_PROJECT")
    location = os.environ.get("GOOGLE_CLOUD_LOCATION", "global")
    if project:
        return VERTEX_URL.format(project=project, location=location, model=MODEL), f"vertex:{MODEL}"
    return GEMINI_URL.format(model=MODEL), f"gemini:{MODEL}"


def generate_one(gear: str, target_size: tuple[int, int]) -> dict:
    ref_path = PANELS_DIR / f"{gear}.jpg"
    if not ref_path.exists():
        raise FileNotFoundError(f"Missing reference panel: {ref_path}")

    ref_b64 = base64.b64encode(ref_path.read_bytes()).decode("ascii")
    url, provider = endpoint()
    payload = {
        "contents": [
            {
                "role": "user",
                "parts": [
                    {"text": COMMON_RULES + PANEL_SPECS[gear]},
                    {"inlineData": {"mimeType": "image/jpeg", "data": ref_b64}},
                ],
            }
        ],
        "generationConfig": {
            "responseModalities": ["IMAGE"],
            "imageConfig": {"aspectRatio": "21:9", "imageSize": SIZE},
        },
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", "x-goog-api-key": api_key()},
    )

    last_err: Exception | None = None
    for attempt in range(1, 7):
        try:
            with urllib.request.urlopen(req, timeout=240) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            break
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", errors="replace")[:320]
            last_err = RuntimeError(f"HTTP {e.code}: {body}")
            if e.code in (429, 500, 502, 503, 504) and attempt < 6:
                wait = (14 if e.code == 429 else 5) * attempt
                print(f"  [{gear}] retry {attempt}/6 after HTTP {e.code} ({wait}s)...", flush=True)
                time.sleep(wait)
                continue
            raise last_err
        except Exception as e:
            last_err = e
            if attempt < 6:
                time.sleep(5 * attempt)
                continue
            raise
    else:
        raise last_err or RuntimeError("generation failed")

    raw_bytes: bytes | None = None
    for cand in data.get("candidates", []):
        for part in cand.get("content", {}).get("parts", []):
            inline = part.get("inlineData")
            if inline and inline.get("data"):
                raw_bytes = base64.b64decode(inline["data"])
                break
        if raw_bytes:
            break
    if not raw_bytes:
        raise RuntimeError(f"[{gear}] No image returned in response")

    img = Image.open(io.BytesIO(raw_bytes)).convert("RGB")
    orig_size = list(img.size)
    # Fit cleanly to exact deckPanels.json dimensions (center-crop minimal <1% delta, zero stretching)
    fitted = ImageOps.fit(img, target_size, method=Image.LANCZOS, centering=(0.5, 0.5))
    fitted.save(ref_path, "JPEG", quality=95, subsampling=0)

    tokens = int(data.get("usageMetadata", {}).get("totalTokenCount", 0))
    sha = hashlib.sha256(raw_bytes).hexdigest()[:16]
    return {
        "gear": gear,
        "provider": provider,
        "model": MODEL,
        "size_tier": SIZE,
        "orig_size": orig_size,
        "saved_size": list(fitted.size),
        "tokens": tokens,
        "sha256": sha,
        "out": str(ref_path.relative_to(ROOT)).replace("\\", "/"),
    }


def main() -> None:
    if len(sys.argv) < 2 or sys.argv[1] != "run":
        sys.exit("Usage: python scripts/assets/make_panels_p7b.py run [gear ...]")

    targets = sys.argv[2:] or ALL_GEARS
    bad = [g for g in targets if g not in PANEL_SPECS]
    if bad:
        sys.exit(f"Unknown gear(s): {bad}")

    panel_table = json.loads(DECK_PANELS_JSON.read_text(encoding="utf-8"))
    records: dict[str, dict] = {}
    if RECORD_PATH.exists():
        records = json.loads(RECORD_PATH.read_text(encoding="utf-8"))

    t0 = time.time()
    total_tokens = 0
    for idx, gear in enumerate(targets):
        if idx > 0:
            time.sleep(SPACING_SEC)
        tw, th = panel_table[gear]["size"]
        print(f"[{idx + 1}/{len(targets)}] Generating {gear} ({tw}x{th})...", flush=True)
        rec = generate_one(gear, (int(tw), int(th)))
        records[gear] = rec
        total_tokens += rec["tokens"]
        RECORD_PATH.write_text(json.dumps(records, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        print(
            f"  OK {gear}: orig={rec['orig_size']} -> saved={rec['saved_size']} tokens={rec['tokens']} sha={rec['sha256']}",
            flush=True,
        )

    elapsed = time.time() - t0
    print(f"DONE: {len(targets)} panels generated in {elapsed:.1f}s, total_tokens={total_tokens}", flush=True)


if __name__ == "__main__":
    main()
