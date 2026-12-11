"""Generates 1K-2K seamless VFX source textures, plasma caustics, flowmaps, shockwave rings, and
anamorphic lens flares via the Gemini Image API for Phase 2 commercial rhythm-game VFX.

Usage:
    GOOGLE_API_KEY=... python scripts/assets/make_vfx_textures.py make vfx_noise vfx_flow vfx_ring vfx_flare
    python scripts/assets/make_vfx_textures.py pick vfx_noise 1
    python scripts/assets/make_vfx_textures.py names

The API key is read from GOOGLE_API_KEY or GEMINI_API_KEY (never hardcoded). Endpoint routing follows
make_backdrops.py: Gemini API by default, Vertex AI when GOOGLE_CLOUD_PROJECT is set, or GRG_IMAGE_ENDPOINT.
Run scripts/assets/build_vfx_textures.py afterwards to pack picked sources (or synthesize high-resolution
seamless procedural fallbacks when API sources are not yet generated) into client/public/vfx/.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "assets-src" / "vfx"
TRIES = OUT / "_tries"
MODEL = os.environ.get("GRG_IMAGE_MODEL", "gemini-nano-banana-3")
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
VERTEX_URL = "https://aiplatform.googleapis.com/v1/projects/{project}/locations/{location}/publishers/google/models/{model}:generateContent"
SIZE = os.environ.get("GRG_VFX_SIZE", "2K")
AT_ONCE = 4

COMMON = """A high-resolution technical VFX game texture map on a pure solid black (#000000) background, designed for WebGL additive shader rendering in an arcade rhythm game:
- pure crisp luminous white/greyscale energy on pure #000000 black (the shader tints it per lane colour);
- ultra sharp optical precision, zero compression noise, zero film grain, zero vignette, zero borders or frames;
- no text, no letters, no numbers, no logos, no watermarks, no objects, no faces, no scenery.

Texture specification: """

TEXTURES: dict[str, dict[str, object]] = {
    "vfx_noise": {
        "aspect": "1:1",
        "size": (1024, 1024),
        "prompt": (
            "A seamlessly tileable 1:1 square plasma and electric caustic noise texture. "
            "Edge-to-edge continuous seamless pattern with zero seams when tiled horizontally or vertically. "
            "Layered multi-scale bright white wispy plasma clouds interwoven with razor-sharp glowing Voronoi water/energy caustic filaments "
            "and subtle crisp micro-sparkle structure over deep black voids. High dynamic contrast, crisp fine filaments."
        ),
    },
    "vfx_flow": {
        "aspect": "1:1",
        "size": (1024, 1024),
        "prompt": (
            "A seamlessly tileable 1:1 vertical-flowing futuristic energy ribbon and turbulence stream texture. "
            "Long smooth upward-streaming luminous white energy streaks, subtle swirling vortex ribbons, and crisp fine cybernetic light filaments "
            "flowing continuously from bottom edge to top edge with seamless wrapping on all four borders. Pure black background between ribbons."
        ),
    },
    "vfx_ring": {
        "aspect": "1:1",
        "size": (1024, 1024),
        "prompt": (
            "A single perfectly centered circular radial shockwave energy ring on pure #000000 black, leaving generous pure black margin all around the outer edge (ring radius around 72% of half-width so nothing touches the borders). "
            "Razor-sharp luminous white primary blast ring with intricate concentric plasma ripples, delicate high-energy radial electric arcs and crisp crystalline light rays radiating slightly outward from the ring crest, pure black hollow centre."
        ),
    },
    "vfx_flare": {
        "aspect": "16:9",
        "size": (1024, 512),
        "prompt": (
            "A cinema-grade horizontal anamorphic optical lens flare centered strictly in the middle of a pure #000000 black frame, fading completely to pure black before all four edges. "
            "Ultra-sharp blindingly bright white-hot central diffraction star point with subtle fine 6-point hexagonal glints and a sleek razor-thin horizontal light streak stretching gracefully left and right with silky feathered falloff."
        ),
    },
}


def endpoint(model: str, env: dict[str, str] | None = None) -> str:
    env = os.environ if env is None else env
    if env.get("GRG_IMAGE_ENDPOINT"):
        return env["GRG_IMAGE_ENDPOINT"].format(model=model)
    project = env.get("GOOGLE_CLOUD_PROJECT")
    if project:
        return VERTEX_URL.format(project=project, location=env.get("GOOGLE_CLOUD_LOCATION") or "global", model=model)
    return GEMINI_URL.format(model=model)


def api_key(env: dict[str, str] | None = None) -> str:
    env = os.environ if env is None else env
    key = env.get("GOOGLE_API_KEY") or env.get("GEMINI_API_KEY")
    if not key:
        raise SystemExit("GOOGLE_API_KEY (or GEMINI_API_KEY) is not set: use build_vfx_textures.py --procedural for offline synthesis")
    return key


def generate(prompt: str, aspect: str, model: str) -> tuple[bytes, dict]:
    body = {
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {
            "responseModalities": ["IMAGE"],
            "imageConfig": {"aspectRatio": aspect, "imageSize": SIZE},
            "thinkingConfig": {"thinkingLevel": "MEDIUM"},
        },
    }
    req = urllib.request.Request(endpoint(model), data=json.dumps(body).encode(), method="POST")
    req.add_header("x-goog-api-key", api_key())
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=300) as r:
            out = json.loads(r.read())
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"{e.code}: {e.read().decode(errors='replace')[:300]}") from None
    for cand in out.get("candidates", []):
        for part in cand.get("content", {}).get("parts", []):
            if "inlineData" in part:
                return base64.b64decode(part["inlineData"]["data"]), out.get("usageMetadata", {})
    raise RuntimeError("no image in the answer: " + json.dumps(out)[:300])


def load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def make(names: list[str]) -> None:
    api_key()
    for name in names:
        if name not in TEXTURES:
            raise SystemExit(f"unknown texture {name!r}; expected one of: {', '.join(TEXTURES)}")
    TRIES.mkdir(parents=True, exist_ok=True)
    record_file = TRIES / "record.json"
    record = load_json(record_file)
    jobs = []
    for name in names:
        spec = TEXTURES[name]
        n = 1 + sum(1 for k in record if k.rsplit("-", 1)[0] == name) + sum(1 for j in jobs if j[0] == name)
        jobs.append((name, n, str(spec["aspect"]), COMMON + str(spec["prompt"])))

    def run(job: tuple[str, int, str, str]) -> tuple[str, int, str, str, bytes | None, dict | str]:
        name, n, aspect, prompt = job
        try:
            png, usage = generate(prompt, aspect, MODEL)
            return name, n, aspect, prompt, png, usage
        except Exception as e:
            return name, n, aspect, prompt, None, str(e)[:400]

    with ThreadPoolExecutor(AT_ONCE) as pool:
        for name, n, aspect, prompt, png, usage in pool.map(run, jobs):
            if png is None:
                print("failed:", name, usage)
                continue
            key = f"{name}-{n}"
            (TRIES / f"{key}.png").write_bytes(png)
            record[key] = {
                "model": MODEL,
                "aspect": aspect,
                "size": SIZE,
                "prompt": prompt,
                "made": time.strftime("%Y-%m-%d %H:%M:%S %z"),
                "bytes": len(png),
                "sha256": hashlib.sha256(png).hexdigest(),
                "usage": usage,
            }
            record_file.write_text(json.dumps(record, ensure_ascii=False, indent=1), encoding="utf-8")
            print("made:", key, len(png))


def pick(name: str, n: int) -> None:
    from PIL import Image

    if name not in TEXTURES:
        raise SystemExit(f"unknown texture {name!r}")
    record = load_json(TRIES / "record.json")
    key = f"{name}-{n}"
    entry = record[key]
    OUT.mkdir(parents=True, exist_ok=True)
    # Kept at the size it came in, as grey: build_vfx_textures.py crops, aligns and packs it into the
    # shader's channels (a straight resize to the runtime size would squash the 16:9 flare to 2:1)
    picture = Image.open(TRIES / f"{key}.png").convert("L")
    picture.save(OUT / f"{name}.png", "PNG", optimize=True)
    picks_file = OUT / "picks.json"
    picks = load_json(picks_file)
    picks[name] = {"try": n, "tries": sum(1 for k in record if k.rsplit("-", 1)[0] == name), **entry}
    picks_file.write_text(json.dumps(picks, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print("picked:", key, "->", OUT / f"{name}.png", picture.size)


def main() -> None:
    if len(sys.argv) >= 3 and sys.argv[1] == "make":
        make(sys.argv[2:])
    elif len(sys.argv) == 4 and sys.argv[1] == "pick":
        pick(sys.argv[2], int(sys.argv[3]))
    elif len(sys.argv) == 2 and sys.argv[1] == "names":
        print(" ".join(TEXTURES))
    else:
        print(__doc__)


if __name__ == "__main__":
    main()
