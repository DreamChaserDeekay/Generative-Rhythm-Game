"""Per-song AI high-resolution 16:9 stage backdrop generator (jacket-referenced multimodal Gemini/Vertex AI).

Generates a crisp 1920x1080 widescreen WebP stage environment (`stage_backdrop.webp`) per song by
referencing the song's album jacket (preserving its color palette, lighting, and artistic theme
without zooming/blurring the raw jacket). Permanently cached per song on disk (keyed by cover
SHA-256 hash in `stage_backdrop.json`) so subsequent plays load in <5 ms at zero API cost.

Environment routing (never hardcodes cloud project IDs or API keys):
- `GOOGLE_API_KEY` or `GEMINI_API_KEY` (required; gracefully returns None if absent)
- `GOOGLE_CLOUD_PROJECT` (+ optional `GOOGLE_CLOUD_LOCATION`, default `global`) -> Vertex AI
- `GRG_IMAGE_ENDPOINT` -> custom endpoint template with `{model}`
- `GRG_BACKDROP_IMAGE_MODEL` / `GRG_IMAGE_MODEL` -> model override
- `GRG_STAGE_AI=0` -> disables external image generation (used in E2E/offline tests)
"""

from __future__ import annotations

import base64
import hashlib
import http.client
import io
import json
import logging
import os
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

log = logging.getLogger(__name__)

STAGE_BACKDROP_VERSION = 1
DEFAULT_VERTEX_IMAGE_MODEL = "gemini-nano-banana-3"
DEFAULT_GEMINI_IMAGE_MODEL = "gemini-2.5-flash-image"
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
VERTEX_URL = (
    "https://aiplatform.googleapis.com/v1/projects/{project}/locations/{location}"
    "/publishers/google/models/{model}:generateContent"
)
REQUEST_TIMEOUT_SEC = 90.0
FAILURE_BACKOFF_SEC = 60.0
TARGET_WIDTH = 1920
TARGET_HEIGHT = 1080
MAX_REFERENCE_PX = 768

_backoff_lock = threading.Lock()
_backoff_until_mono = 0.0
_song_locks_guard = threading.Lock()
_song_locks: dict[str, threading.Lock] = {}

STAGE_ARTWORK_PROMPT = """Re-imagine the attached album cover's color palette, lighting mood, and core visual concept into a BRAND-NEW, ultra-crisp 16:9 widescreen background artwork for a commercial arcade rhythm game stage.

Composition & Visual Requirements:
- DO NOT copy, crop, zoom, or repeat the original album cover directly. Create a fresh panoramic world/environment inspired by its colors, textures, atmosphere, and aesthetic theme (such as neon architecture, ethereal skyscapes, crystalline chambers, cyber vistas, luminous nature, or abstract spatial architecture matching the cover's vibe).
- Place the richest scenic details, architecture, and luminous highlights on the LEFT and RIGHT outer wings (outer 35% on each side).
- Keep the central vertical region (middle 30%) open, atmospheric, and noticeably deeper/darker in tone (such as nocturnal sky, misty abyss, distant horizon, or calm architectural depth) so falling rhythm-game notes rendered on top stay effortlessly readable. DO NOT draw a rhythm-game note lane, grid road, highway deck, or playfield inside the artwork (the 3D engine renders its own lane on top).
- Ultra-sharp, high-resolution, crystal-clear lens focus throughout with rich fine detail and clean lighting gradients. NO whole-image Gaussian blur, NO smudgy low-resolution artifacts, NO film grain or heavy noise.
- Strictly FORBIDDEN: NO text, letters, numbers, logos, watermarks, album frames, borders, UI overlays, human faces/portraits, or Rising-Sun single-point radial sunburst light rays radiating from one center point."""


def reset_backdrop_gen_backoff() -> None:
    """Reset the in-memory failure backoff timer (used in tests and manual retries)."""
    global _backoff_until_mono
    with _backoff_lock:
        _backoff_until_mono = 0.0


def _song_lock(song_id: str) -> threading.Lock:
    with _song_locks_guard:
        lock = _song_locks.get(song_id)
        if lock is None:
            lock = threading.Lock()
            _song_locks[song_id] = lock
        return lock


def _api_key(env: dict[str, str] | None = None) -> str | None:
    env = os.environ if env is None else env
    key = (env.get("GOOGLE_API_KEY") or env.get("GEMINI_API_KEY") or "").strip()
    return key or None


def _model_name(env: dict[str, str] | None = None) -> str:
    env = os.environ if env is None else env
    explicit = (env.get("GRG_BACKDROP_IMAGE_MODEL") or env.get("GRG_IMAGE_MODEL") or "").strip()
    if explicit:
        return explicit
    if (env.get("GOOGLE_CLOUD_PROJECT") or "").strip():
        return DEFAULT_VERTEX_IMAGE_MODEL
    return DEFAULT_GEMINI_IMAGE_MODEL


def endpoint(model: str, env: dict[str, str] | None = None) -> str:
    """Resolve Gemini / Vertex AI image endpoint strictly from environment variables."""
    env = os.environ if env is None else env
    custom = (env.get("GRG_IMAGE_ENDPOINT") or "").strip()
    if custom:
        return custom.format(model=model)
    project = (env.get("GOOGLE_CLOUD_PROJECT") or "").strip()
    if project:
        location = (env.get("GOOGLE_CLOUD_LOCATION") or "global").strip() or "global"
        return VERTEX_URL.format(project=project, location=location, model=model)
    return GEMINI_URL.format(model=model)


def _prepare_reference_jpeg(cover_bytes: bytes) -> bytes:
    """Downscale reference cover <= MAX_REFERENCE_PX RGB JPEG for fast, clean multimodal upload."""
    try:
        from PIL import Image

        with Image.open(io.BytesIO(cover_bytes)) as img:
            rgb = img.convert("RGB")
            rgb.thumbnail((MAX_REFERENCE_PX, MAX_REFERENCE_PX), Image.Resampling.LANCZOS)
            buf = io.BytesIO()
            rgb.save(buf, format="JPEG", quality=88, optimize=True)
            return buf.getvalue()
    except Exception:
        return cover_bytes


def _encode_widescreen_webp(raw_bytes: bytes) -> bytes:
    """Normalize generated artwork to crisp 1920x1080 16:9 WebP (cover-crop if aspect differs slightly)."""
    try:
        from PIL import Image

        with Image.open(io.BytesIO(raw_bytes)) as img:
            rgb = img.convert("RGB")
            src_w, src_h = rgb.size
            target_aspect = TARGET_WIDTH / TARGET_HEIGHT
            src_aspect = src_w / max(1, src_h)
            if abs(src_aspect - target_aspect) > 0.02:
                if src_aspect > target_aspect:
                    new_w = max(1, round(src_h * target_aspect))
                    left = (src_w - new_w) // 2
                    rgb = rgb.crop((left, 0, left + new_w, src_h))
                else:
                    new_h = max(1, round(src_w / target_aspect))
                    top = (src_h - new_h) // 2
                    rgb = rgb.crop((0, top, src_w, top + new_h))
            if rgb.size != (TARGET_WIDTH, TARGET_HEIGHT):
                rgb = rgb.resize((TARGET_WIDTH, TARGET_HEIGHT), Image.Resampling.LANCZOS)
            buf = io.BytesIO()
            rgb.save(buf, format="WEBP", quality=90, method=4)
            return buf.getvalue()
    except Exception as exc:
        log.warning("Stage backdrop WebP normalization failed (%s); keeping raw bytes", exc)
        return raw_bytes


def _extract_image_bytes(response: dict[str, Any]) -> bytes | None:
    for cand in response.get("candidates") or []:
        parts = (cand.get("content") or {}).get("parts") or []
        for part in parts:
            inline = part.get("inlineData") or part.get("inline_data")
            if isinstance(inline, dict) and isinstance(inline.get("data"), str):
                return base64.b64decode(inline["data"])
    return None


def _call_image_api(cover_bytes: bytes, *, env: dict[str, str] | None = None) -> tuple[bytes, str] | None:
    """Invoke Gemini/Vertex AI multimodal image generation using the song cover as reference."""
    global _backoff_until_mono
    env = os.environ if env is None else env
    if (env.get("GRG_STAGE_AI") or "1").strip().lower() in ("0", "false", "off", "no"):
        return None
    key = _api_key(env)
    if not key:
        return None

    now_mono = time.monotonic()
    with _backoff_lock:
        if now_mono < _backoff_until_mono:
            return None

    model = _model_name(env)
    url = endpoint(model, env)
    ref_jpeg = _prepare_reference_jpeg(cover_bytes)
    is_vertex = "aiplatform.googleapis.com" in url

    image_cfg: dict[str, Any] = {"aspectRatio": "16:9"}
    if is_vertex:
        image_cfg["imageSize"] = "2K"

    gen_cfg: dict[str, Any] = {
        "responseModalities": ["IMAGE"],
        "imageConfig": image_cfg,
    }

    payload = {
        "contents": [
            {
                "role": "user",
                "parts": [
                    {"text": STAGE_ARTWORK_PROMPT},
                    {
                        "inlineData": {
                            "mimeType": "image/jpeg",
                            "data": base64.b64encode(ref_jpeg).decode("ascii"),
                        }
                    },
                ],
            }
        ],
        "generationConfig": gen_cfg,
    }

    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", "x-goog-api-key": key},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT_SEC) as resp:
            raw_json = json.loads(resp.read().decode("utf-8"))
        img_bytes = _extract_image_bytes(raw_json)
        if not img_bytes:
            raise ValueError("image response contained no inlineData")
        return _encode_widescreen_webp(img_bytes), model
    except (
        urllib.error.URLError,
        http.client.HTTPException,
        OSError,
        TimeoutError,
        ValueError,
        KeyError,
        json.JSONDecodeError,
    ) as exc:
        backoff_sec = float((env.get("GRG_STAGE_BACKOFF_SEC") or FAILURE_BACKOFF_SEC))
        if backoff_sec > 0:
            with _backoff_lock:
                _backoff_until_mono = time.monotonic() + backoff_sec
        log.warning("Stage backdrop AI generation unavailable (%s); falling back to jacket shader for %.0fs", exc, backoff_sec)
        return None


def _cover_hash(cover_bytes: bytes) -> str:
    return hashlib.sha256(cover_bytes).hexdigest()[:24]


def get_or_create_stage_backdrop(
    library: Any,
    song_id: str,
    *,
    refresh: bool = False,
    env: dict[str, str] | None = None,
) -> tuple[Path, str] | None:
    """Return `(webp_path, source)` for a song's crisp 1920x1080 AI stage backdrop, or None when unavailable.

    Permanently caches generated WebP + metadata (`stage_backdrop.json` keyed by cover SHA-256 hash)
    in the song's directory so subsequent plays serve immediately without hitting the API.
    """
    cover_path: Path | None = library.cover_path(song_id)
    if cover_path is None or not cover_path.exists():
        return None
    cover_bytes = cover_path.read_bytes()
    if not cover_bytes:
        return None
    digest = _cover_hash(cover_bytes)

    img_path: Path = library.stage_backdrop_path(song_id)
    meta_path: Path = library.stage_backdrop_meta_path(song_id)

    def _valid_cache() -> bool:
        if not img_path.exists() or not meta_path.exists():
            return False
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            return meta.get("version") == STAGE_BACKDROP_VERSION and meta.get("coverHash") == digest
        except Exception:
            return False

    if not refresh and _valid_cache():
        return img_path, "cached"

    with _song_lock(song_id):
        # Double-check after acquiring per-song lock so concurrent requests never double-bill
        if not refresh and _valid_cache():
            return img_path, "cached"
        generated = _call_image_api(cover_bytes, env=env)
        if generated is None:
            return None
        webp_bytes, model = generated
        img_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_img = img_path.with_suffix(".webp.tmp")
        tmp_img.write_bytes(webp_bytes)
        tmp_img.replace(img_path)
        meta = {
            "version": STAGE_BACKDROP_VERSION,
            "coverHash": digest,
            "source": "gemini",
            "model": model,
            "width": TARGET_WIDTH,
            "height": TARGET_HEIGHT,
            "createdAt": round(time.time(), 3),
        }
        tmp_meta = meta_path.with_suffix(".json.tmp")
        tmp_meta.write_text(json.dumps(meta, indent=2), encoding="utf-8")
        tmp_meta.replace(meta_path)
        return img_path, "gemini"
