"""Generates 2K high-precision monochrome emblem masks via the Gemini Image API for Phase 5
commercial rhythm-game cinematics (FEVER cut-in & x2-x5 stage crest, combo milestone aura,
CLEAR / MAX COMBO / ALL PERFECT ceremonial halo, and TRACK CRASH shattered fracture emblem).

Usage:
    GOOGLE_API_KEY=... python scripts/assets/make_emblems.py make emblem_fever emblem_milestone emblem_clear emblem_crash
    python scripts/assets/make_emblems.py pick emblem_fever 1
    python scripts/assets/make_emblems.py names

The API key is read from GOOGLE_API_KEY or GEMINI_API_KEY (never hardcoded). Endpoint routing follows
make_backdrops.py / make_vfx_textures.py: Gemini API by default, Vertex AI when GOOGLE_CLOUD_PROJECT
is set, or GRG_IMAGE_ENDPOINT. Run scripts/assets/build_emblems.py afterwards to pack picked sources
(or deterministic procedural fallbacks) into client/public/emblems/.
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
OUT = ROOT / "assets-src" / "emblems"
TRIES = OUT / "_tries"
MODEL = os.environ.get("GRG_IMAGE_MODEL", "gemini-nano-banana-3")
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
VERTEX_URL = "https://aiplatform.googleapis.com/v1/projects/{project}/locations/{location}/publishers/google/models/{model}:generateContent"
SIZE = os.environ.get("GRG_EMBLEM_SIZE", "2K")
AT_ONCE = 4

COMMON = """A high-resolution symmetrical geometric graphic emblem mask on a pure solid black (#000000) background, designed as a WebGL/CSS alpha mask for a futuristic PC music game:
- flat 2D orthographic front view, strictly centered, generous pure #000000 black margin on all four sides (emblem occupies roughly 72% of width and height so nothing touches or clips the borders);
- pure crisp luminous white and light-grey vector-precision graphic lines and sharp faceted shapes on pure #000000 black (no colour tint: the shader applies colours);
- razor-sharp optical precision, clean architectural line weights, zero film grain, zero noise, zero borders or square frames;
- strictly no text, no letters, no numbers, no logos, no watermarks, no faces, no characters, no scenery.

Emblem specification: """

EMBLEMS: dict[str, dict[str, object]] = {
    "emblem_fever": {
        "aspect": "1:1",
        "size": (512, 512),
        "prompt": (
            "A sleek futuristic winged accelerator crest with exact left-right symmetry. "
            "At the centre sits a hollow chamfered hexagonal ring flanked by sweeping layered angular cyber wings "
            "and sharp outward-pointing triple chevron blades extending left and right, accented with fine geometric "
            "orbital tick arcs above and below. Clean luminous white geometric precision on pure black."
        ),
    },
    "emblem_milestone": {
        "aspect": "1:1",
        "size": (512, 512),
        "prompt": (
            "A razor-sharp 8-point crystalline star-burst and concentric faceted diamond crest with exact radial symmetry. "
            "A hollow inner geometric diamond core surrounded by crisp angled chevron brackets, delicate technical compass "
            "ticks, and slender tapered cardinal light needles fading cleanly into pure black."
        ),
    },
    "emblem_clear": {
        "aspect": "1:1",
        "size": (512, 512),
        "prompt": (
            "A regal futuristic ceremonial halo crest with exact left-right symmetry. "
            "Two slender segmented concentric geometric rings embraced by stylized angular crystal laurel wings curving "
            "gracefully upward on both sides, crowned at the top by a tiny crisp four-point star diamond. "
            "Refined thin-and-bold luminous white architectural linework on pure black."
        ),
    },
    "emblem_crash": {
        "aspect": "1:1",
        "size": (512, 512),
        "prompt": (
            "A dramatic shattered hexagonal emblem breaking apart from its centre. "
            "An angular geometric hexagon ring split cleanly along razor-sharp jagged fracture lines into floating "
            "offset triangular shards and fine splinter slivers with crisp black gaps between broken pieces, "
            "radiating tension without messy smoke or clutter. Pure luminous white graphic shards on pure black."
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
        sys.exit("GOOGLE_API_KEY (or GEMINI_API_KEY) is not set.")
    return key


def prompt_for(name: str) -> str:
    return f"{COMMON}{EMBLEMS[name]['prompt']}"


def generate(name: str, key: str) -> tuple[bytes, str, dict]:
    spec = EMBLEMS[name]
    body = {
        "contents": [{"role": "user", "parts": [{"text": prompt_for(name)}]}],
        "generationConfig": {
            "responseModalities": ["IMAGE"],
            "imageConfig": {"aspectRatio": spec["aspect"], "imageSize": SIZE},
        },
    }
    req = urllib.request.Request(
        endpoint(MODEL),
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json", "x-goog-api-key": key},
    )
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=180) as r:
                data = json.loads(r.read())
            break
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 503) and attempt < 3:
                time.sleep(5 * (attempt + 1))
                continue
            sys.exit(f"{name}: HTTP {e.code} {e.read().decode(errors='replace')[:400]}")
    for part in data["candidates"][0]["content"]["parts"]:
        inline = part.get("inlineData") or part.get("inline_data")
        if inline:
            mime = inline.get("mimeType") or inline.get("mime_type") or "image/png"
            return base64.b64decode(inline["data"]), mime, data.get("usageMetadata", {})
    raise RuntimeError(f"{name}: no image in response")


def next_try(name: str) -> int:
    existing = [int(p.stem.split("-")[-1]) for p in TRIES.glob(f"{name}-*.json")] if TRIES.exists() else []
    return max(existing, default=0) + 1


def make(names: list[str]) -> None:
    bad = [n for n in names if n not in EMBLEMS]
    if bad:
        sys.exit(f"Unknown emblem(s): {', '.join(bad)}. Known: {', '.join(EMBLEMS)}")
    key = api_key()
    TRIES.mkdir(parents=True, exist_ok=True)
    jobs = [(n, next_try(n)) for n in names]

    def one(job: tuple[str, int]) -> None:
        name, n = job
        raw, mime, usage = generate(name, key)
        ext = "jpg" if "jpeg" in mime else "png"
        stem = TRIES / f"{name}-{n:02d}"
        stem.with_suffix(f".{ext}").write_bytes(raw)
        meta = {
            "name": name,
            "try": n,
            "model": MODEL,
            "size": SIZE,
            "aspect": EMBLEMS[name]["aspect"],
            "file": f"{stem.name}.{ext}",
            "bytes": len(raw),
            "sha256": hashlib.sha256(raw).hexdigest(),
            "usage": usage,
            "prompt": prompt_for(name),
            "at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        }
        stem.with_suffix(".json").write_text(json.dumps(meta, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(f"  {stem.name}.{ext}  {len(raw)//1024}KB  tokens={usage.get('totalTokenCount')}", flush=True)

    with ThreadPoolExecutor(max_workers=AT_ONCE) as pool:
        list(pool.map(one, jobs))


def pick(name: str, number: int) -> None:
    if name not in EMBLEMS:
        sys.exit(f"Unknown emblem: {name}")
    from PIL import Image

    meta_path = TRIES / f"{name}-{number:02d}.json"
    if not meta_path.exists():
        sys.exit(f"No try found: {meta_path}")
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    src = TRIES / meta["file"]
    OUT.mkdir(parents=True, exist_ok=True)
    im = Image.open(src).convert("L")
    dest = OUT / f"{name}.png"
    im.save(dest, optimize=True)

    picks_path = OUT / "picks.json"
    picks = json.loads(picks_path.read_text(encoding="utf-8")) if picks_path.exists() else {}
    picks[name] = {
        "try": meta["try"],
        "model": meta["model"],
        "size": meta["size"],
        "aspect": meta["aspect"],
        "stored": list(im.size),
        "raw_sha256": meta["sha256"],
        "usage": meta["usage"],
        "prompt": meta["prompt"],
        "at": meta["at"],
    }
    picks_path.write_text(json.dumps(picks, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Picked {dest.relative_to(ROOT)} ({im.size[0]}x{im.size[1]})")


def main(argv: list[str]) -> None:
    if len(argv) < 2 or argv[1] == "names":
        for name, spec in EMBLEMS.items():
            print(f"{name:18s} {spec['aspect']}  {spec['size'][0]}x{spec['size'][1]}")
        return
    cmd = argv[1]
    if cmd == "make":
        make(argv[2:] or list(EMBLEMS))
    elif cmd == "pick" and len(argv) == 4:
        pick(argv[2], int(argv[3]))
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv)
