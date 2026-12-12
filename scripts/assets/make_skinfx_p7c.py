"""Phase 7C Commercial Skin Hit Burst & Hold FX 2K Rebuild Pipeline (gemini-nano-banana-3).

Upgrades all 13 skin hit burst & hold loop 4×4 VFX sprite sheets (`basic`, `prism`, `sky`, `fire`,
`gpt`, `gemini`, `grok`, `claude`, `aqua`, `steel`, `noir`, `wire`, `astral` — 26 sheets total)
using Vertex AI / Gemini Image API (`gemini-nano-banana-3`, 1:1 2K → 1536×1536 JPEG Q95) while
attaching each existing sheet as visual look anchor so `scripts/assets/build_skin_fx.py` slices
ultra-crisp 6-cell `layerFx` atlases with exact timing & color signatures.

Usage:
    python scripts/assets/make_skinfx_p7c.py run                  # Generate all 26 sheets (13 burst + 13 hold)
    python scripts/assets/make_skinfx_p7c.py run basic prism fire # Generate both burst & hold for a subset
    python scripts/assets/make_skinfx_p7c.py run --kind burst     # Burst sheets only

API key & project are read ONLY from environment variables (`GOOGLE_API_KEY`/`GEMINI_API_KEY`,
`GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`), sent via `x-goog-api-key` header.
"""

from __future__ import annotations

import argparse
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

from PIL import Image

from make_skin_fx import HITS, prompt_of

ROOT = Path(__file__).resolve().parents[2]
SKINFX_DIR = ROOT / "assets-src" / "styles" / "skinfx"
RECORD_PATH = SKINFX_DIR / "p7c_picks.json"

MODEL = os.environ.get("GRG_IMAGE_MODEL", "gemini-nano-banana-3")
SIZE = os.environ.get("GRG_SKINFX_IMAGE_SIZE", "2K")
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
VERTEX_URL = "https://aiplatform.googleapis.com/v1/projects/{project}/locations/{location}/publishers/google/models/{model}:generateContent"
STORED = 1536
SPACING_SEC = 15.0

ALL_HITS = list(HITS.keys())

UPGRADE_PREFIX = (
    "AAA COMMERCIAL ARCADE 2K VFX REMASTER: The attached 4×4 sprite sheet is our game's existing VFX sheet. "
    "REMASTER IT to flagship commercial rhythm-game quality (razor-sharp luminous cores, crisp anti-aliased light arcs, "
    "high-precision sparkling particles, rich optical energy depth, clean pure #000000 black background with generous "
    "black margin inside every cell so zero glow touches a cell border).\n"
    "KEEP THE EXACT SAME 4×4 GRID ALIGNMENT, COLOR PALETTE, SIGNATURE SHAPES, AND FRAME-1 PEAK BRIGHTNESS TIMING "
    "so our automated 6-layer VFX slicer extracts crisp CORE, SHAPE, SPARKS, GLOW, and LATE-SPECK layers.\n\n"
)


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


def generate_one(hit: str, kind: str) -> dict:
    ref_path = SKINFX_DIR / f"{hit}_{kind}.jpg"
    if not ref_path.exists():
        raise FileNotFoundError(f"Missing reference skinfx sheet: {ref_path}")

    ref_b64 = base64.b64encode(ref_path.read_bytes()).decode("ascii")
    base_prompt = prompt_of(hit, kind, redraw=(kind == "burst"))
    if kind == "hold":
        base_prompt = (
            "The attached 4×4 sprite sheet is our game's existing looping hold-effect sheet. Keep its exact colour palette, "
            "shapes, centered positioning, and steady per-frame brightness.\n\n" + base_prompt
        )
    full_prompt = UPGRADE_PREFIX + base_prompt

    url, provider = endpoint()
    payload = {
        "contents": [
            {
                "role": "user",
                "parts": [
                    {"inlineData": {"mimeType": "image/jpeg", "data": ref_b64}},
                    {"text": full_prompt},
                ],
            }
        ],
        "generationConfig": {
            "responseModalities": ["IMAGE"],
            "imageConfig": {"aspectRatio": "1:1", "imageSize": SIZE},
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
                wait = (15 if e.code == 429 else 5) * attempt
                print(f"  [{hit}_{kind}] retry {attempt}/6 after HTTP {e.code} ({wait}s)...", flush=True)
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
        raise RuntimeError(f"[{hit}_{kind}] No image returned in response")

    img = Image.open(io.BytesIO(raw_bytes)).convert("RGB")
    orig_size = list(img.size)
    if img.size != (STORED, STORED):
        img = img.resize((STORED, STORED), Image.LANCZOS)
    img.save(ref_path, "JPEG", quality=95, subsampling=0)

    tokens = int(data.get("usageMetadata", {}).get("totalTokenCount", 0))
    sha = hashlib.sha256(raw_bytes).hexdigest()[:16]
    return {
        "hit": hit,
        "kind": kind,
        "provider": provider,
        "model": MODEL,
        "size_tier": SIZE,
        "orig_size": orig_size,
        "saved_size": [STORED, STORED],
        "tokens": tokens,
        "sha256": sha,
        "out": str(ref_path.relative_to(ROOT)).replace("\\", "/"),
    }


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("cmd", choices=["run"])
    p.add_argument("--kind", choices=["both", "burst", "hold"], default="both")
    p.add_argument("--skip-done", action="store_true", help="Skip entries already recorded in p7c_picks.json")
    p.add_argument("hits", nargs="*", help="Subset of hit skins (default: all 13)")
    args = p.parse_args()

    hits = args.hits or ALL_HITS
    bad = [h for h in hits if h not in HITS]
    if bad:
        sys.exit(f"Unknown hit skin(s): {bad}")

    kinds = ["burst", "hold"] if args.kind == "both" else [args.kind]
    jobs = [(h, k) for h in hits for k in kinds]

    records: dict[str, dict] = {}
    if RECORD_PATH.exists():
        records = json.loads(RECORD_PATH.read_text(encoding="utf-8"))

    t0 = time.time()
    total_tokens = 0
    done = 0
    for hit, kind in jobs:
        key = f"{hit}_{kind}"
        if args.skip_done and key in records:
            print(f"[SKIP] {key} (already in p7c_picks.json)", flush=True)
            continue
        if done > 0:
            time.sleep(SPACING_SEC)
        done += 1
        print(f"[{done}/{len(jobs)}] Generating {key}...", flush=True)
        rec = generate_one(hit, kind)
        records[key] = rec
        total_tokens += rec["tokens"]
        RECORD_PATH.write_text(json.dumps(records, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        print(
            f"  OK {key}: orig={rec['orig_size']} -> saved={rec['saved_size']} tokens={rec['tokens']} sha={rec['sha256']}",
            flush=True,
        )

    elapsed = time.time() - t0
    print(f"DONE: {done} sheets generated in {elapsed:.1f}s, total_tokens={total_tokens}", flush=True)


if __name__ == "__main__":
    main()
