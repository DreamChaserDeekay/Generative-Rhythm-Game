"""Gemini API AI Stage Director with per-song disk cache and deterministic offline fallback (Phase 3).

Generates a curated `stage_script.json` per song (mood, 3D cyber-stage architecture, color palette,
laser choreography pattern, and section-by-section lighting cues) using Gemini API when
`GOOGLE_API_KEY` or `GEMINI_API_KEY` is configured in the environment. Automatically routes to
Vertex AI when `GOOGLE_CLOUD_PROJECT` is set (matching `scripts/assets/make_vfx_textures.py`),
and falls back deterministically whenever offline, unconfigured, timed out, or invalid.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import threading
import time
import urllib.error
import urllib.request
from typing import Any

log = logging.getLogger(__name__)

STAGE_SCRIPT_VERSION = 1
DEFAULT_GEMINI_MODEL = "gemini-3-flash-preview"
REQUEST_TIMEOUT_SEC = 10.0
FAILURE_BACKOFF_SEC = 60.0

_backoff_lock = threading.Lock()
_backoff_until_mono = 0.0


def reset_gemini_backoff() -> None:
    """Reset the in-memory failure backoff timer (used in tests and manual retries)."""
    global _backoff_until_mono
    with _backoff_lock:
        _backoff_until_mono = 0.0

MOODS = ("cyber-surge", "neon-euphoria", "crimson-overdrive", "stellar-drift", "obsidian-pulse")
ARCHITECTURES = ("cyber-cathedral", "neon-tunnel", "prism-grid", "orbital-ring")
LASER_PATTERNS = ("sweep", "fan", "cross", "pulse")
SPOTLIGHT_MOODS = ("ambient", "sweep", "converge", "rave")

HEX_RE = re.compile(r"^#[0-9a-fA-F]{6}$")

MOOD_PRESETS: dict[str, dict[str, Any]] = {
    "cyber-surge": {
        "architecture": "cyber-cathedral",
        "laserPattern": "cross",
        "palette": {"primary": "#37e2ff", "secondary": "#7a5cff", "accent": "#ff3ca6"},
    },
    "neon-euphoria": {
        "architecture": "neon-tunnel",
        "laserPattern": "sweep",
        "palette": {"primary": "#3ef2ff", "secondary": "#ff4fd8", "accent": "#ffe066"},
    },
    "crimson-overdrive": {
        "architecture": "prism-grid",
        "laserPattern": "pulse",
        "palette": {"primary": "#ff3864", "secondary": "#ff922b", "accent": "#56e8ff"},
    },
    "stellar-drift": {
        "architecture": "orbital-ring",
        "laserPattern": "fan",
        "palette": {"primary": "#5bc0ff", "secondary": "#45f5b5", "accent": "#c982ff"},
    },
    "obsidian-pulse": {
        "architecture": "cyber-cathedral",
        "laserPattern": "fan",
        "palette": {"primary": "#48b8ff", "secondary": "#b04cff", "accent": "#62ffd4"},
    },
}


def _clamp(value: Any, lo: float, hi: float, default: float) -> float:
    try:
        num = float(value)
    except (TypeError, ValueError):
        return default
    if num != num:  # NaN
        return default
    return max(lo, min(hi, num))


def _valid_hex(value: Any, fallback: str) -> str:
    if isinstance(value, str):
        clean = value.strip()
        if HEX_RE.fullmatch(clean):
            r = int(clean[1:3], 16)
            g = int(clean[3:5], 16)
            b = int(clean[5:7], 16)
            total = r + g + b
            # WCAG 2.3.1 saturated-red guard: forbid R/(R+G+B) >= 0.78 (ITU-R BT.1702 / WCAG red flash safety)
            if total > 0 and (r / total) >= 0.78:
                g = max(g, min(255, round(r * 0.22)))
                b = max(b, min(255, round(r * 0.36)))
                return f"#{r:02x}{g:02x}{b:02x}"
            return clean.lower()
    return fallback


def _seed_of(key: str) -> int:
    digest = hashlib.sha256(key.encode("utf-8")).digest()
    return int.from_bytes(digest[:4], "big")


def _section_preset(label: str, energy: float) -> dict[str, Any]:
    low = label.lower()
    if any(tok in low for tok in ("drop", "chorus", "peak")):
        return {
            "laserIntensity": round(_clamp(0.75 + energy * 0.25, 0.65, 1.0, 0.85), 3),
            "gateSpeed": round(_clamp(1.15 + energy * 0.4, 1.0, 1.65, 1.35), 3),
            "warpIntensity": round(_clamp(0.45 + energy * 0.45, 0.35, 0.95, 0.7), 3),
            "spotlightMood": "rave",
            "hueShift": 0.0,
        }
    if any(tok in low for tok in ("pre-chorus", "build")):
        return {
            "laserIntensity": round(_clamp(0.45 + energy * 0.25, 0.4, 0.8, 0.6), 3),
            "gateSpeed": 1.35,
            "warpIntensity": 0.72,
            "spotlightMood": "converge",
            "hueShift": -12.0,
        }
    if any(tok in low for tok in ("bridge", "break")):
        return {
            "laserIntensity": 0.28,
            "gateSpeed": 0.55,
            "warpIntensity": 0.08,
            "spotlightMood": "ambient",
            "hueShift": 24.0,
        }
    if any(tok in low for tok in ("intro", "outro")):
        return {
            "laserIntensity": 0.2,
            "gateSpeed": 0.5,
            "warpIntensity": 0.0,
            "spotlightMood": "ambient",
            "hueShift": 0.0,
        }
    return {
        "laserIntensity": round(_clamp(0.35 + energy * 0.3, 0.3, 0.7, 0.5), 3),
        "gateSpeed": round(_clamp(0.85 + energy * 0.25, 0.75, 1.2, 0.95), 3),
        "warpIntensity": round(_clamp(energy * 0.25, 0.0, 0.35, 0.15), 3),
        "spotlightMood": "sweep",
        "hueShift": 0.0,
    }


def build_fallback_stage_script(song: dict[str, Any], analysis: dict[str, Any] | None) -> dict[str, Any]:
    """Deterministic musical stage choreography used offline or as the strict schema fallback."""
    song_id = str(song.get("id") or song.get("title") or "grg")
    seed = _seed_of(song_id)
    bpm = _clamp(song.get("bpm") or (analysis or {}).get("bpm") or 128.0, 40.0, 320.0, 128.0)

    if bpm >= 170:
        mood = "crimson-overdrive" if seed % 2 == 0 else "cyber-surge"
    elif bpm >= 140:
        mood = "cyber-surge" if seed % 2 == 0 else "neon-euphoria"
    elif bpm <= 108:
        mood = "stellar-drift" if seed % 2 == 0 else "obsidian-pulse"
    else:
        mood = MOODS[seed % len(MOODS)]

    preset = MOOD_PRESETS[mood]
    arch_idx = ARCHITECTURES.index(preset["architecture"])
    architecture = ARCHITECTURES[(arch_idx + (1 if seed % 3 == 0 else 0)) % len(ARCHITECTURES)]

    raw_sections = (analysis or {}).get("sections") or []
    sections: list[dict[str, Any]] = []
    for sec in raw_sections:
        if not isinstance(sec, dict):
            continue
        start_b = _clamp(sec.get("startBeat", 0), 0.0, 100_000.0, 0.0)
        end_b = _clamp(sec.get("endBeat", start_b + 8), start_b + 1.0, 100_000.0, start_b + 8.0)
        label = str(sec.get("label") or "verse")[:32]
        energy = _clamp(sec.get("energy", 0.6), 0.0, 1.0, 0.6)
        sections.append({"startBeat": start_b, "endBeat": end_b, "label": label, **_section_preset(label, energy)})

    if not sections:
        sections.append(
            {
                "startBeat": 0.0,
                "endBeat": 99999.0,
                "label": "groove",
                "laserIntensity": 0.6,
                "gateSpeed": 1.0,
                "warpIntensity": 0.3,
                "spotlightMood": "sweep",
                "hueShift": 0.0,
            }
        )

    return {
        "version": STAGE_SCRIPT_VERSION,
        "source": "fallback",
        "model": "offline-deterministic",
        "mood": mood,
        "architecture": architecture,
        "palette": dict(preset["palette"]),
        "laserPattern": preset["laserPattern"],
        "gateDensity": 0.92 if bpm >= 150 else 0.78,
        "warpBias": 0.92 if bpm >= 150 else 0.75,
        "eqSensitivity": 1.0,
        "sections": sections,
    }


def sanitize_stage_script(raw: Any, fallback: dict[str, Any], source: str = "gemini", model: str = DEFAULT_GEMINI_MODEL) -> dict[str, Any]:
    """Validates and WCAG-clamps an AI-generated stage script against `fallback`."""
    if not isinstance(raw, dict):
        return fallback

    mood = raw.get("mood") if raw.get("mood") in MOODS else fallback["mood"]
    architecture = raw.get("architecture") if raw.get("architecture") in ARCHITECTURES else fallback["architecture"]
    laser_pattern = raw.get("laserPattern") if raw.get("laserPattern") in LASER_PATTERNS else fallback["laserPattern"]

    pal_in = raw.get("palette") if isinstance(raw.get("palette"), dict) else {}
    palette = {
        "primary": _valid_hex(pal_in.get("primary"), fallback["palette"]["primary"]),
        "secondary": _valid_hex(pal_in.get("secondary"), fallback["palette"]["secondary"]),
        "accent": _valid_hex(pal_in.get("accent"), fallback["palette"]["accent"]),
    }

    sections_in = raw.get("sections") if isinstance(raw.get("sections"), list) else []
    sections: list[dict[str, Any]] = []
    for item in sections_in[:64]:
        if not isinstance(item, dict):
            continue
        start_b = _clamp(item.get("startBeat"), 0.0, 100_000.0, -1.0)
        end_b = _clamp(item.get("endBeat"), 0.0, 100_000.0, -1.0)
        if start_b < 0.0 or end_b <= start_b:
            continue
        label = str(item.get("label") or "section").strip()[:32] or "section"
        spotlight_mood = item.get("spotlightMood") if item.get("spotlightMood") in SPOTLIGHT_MOODS else "sweep"
        sections.append(
            {
                "startBeat": start_b,
                "endBeat": end_b,
                "label": label,
                "laserIntensity": round(_clamp(item.get("laserIntensity"), 0.0, 1.0, 0.5), 3),
                "gateSpeed": round(_clamp(item.get("gateSpeed"), 0.25, 1.8, 1.0), 3),
                "warpIntensity": round(_clamp(item.get("warpIntensity"), 0.0, 1.0, 0.3), 3),
                "spotlightMood": spotlight_mood,
                "hueShift": round(_clamp(item.get("hueShift"), -60.0, 60.0, 0.0), 2),
            }
        )
    sections.sort(key=lambda s: s["startBeat"])

    return {
        "version": STAGE_SCRIPT_VERSION,
        "source": "gemini" if source == "gemini" else "fallback",
        "model": str(model or fallback["model"])[:64],
        "mood": mood,
        "architecture": architecture,
        "palette": palette,
        "laserPattern": laser_pattern,
        "gateDensity": round(_clamp(raw.get("gateDensity"), 0.35, 1.0, fallback["gateDensity"]), 3),
        "warpBias": round(_clamp(raw.get("warpBias"), 0.0, 1.0, fallback["warpBias"]), 3),
        "eqSensitivity": round(_clamp(raw.get("eqSensitivity"), 0.4, 1.4, fallback["eqSensitivity"]), 3),
        "sections": sections if sections else fallback["sections"],
    }


def _resolve_gemini_endpoint(model: str) -> tuple[str, str] | None:
    """Returns `(endpoint_url, api_key)` from env vars without hardcoding any project ID or key."""
    ai_flag = os.environ.get("GRG_STAGE_AI", "1").strip().lower()
    if ai_flag in ("0", "false", "off", "no"):
        return None
    api_key = (os.environ.get("GOOGLE_API_KEY") or os.environ.get("GEMINI_API_KEY") or "").strip()
    if not api_key:
        return None
    override = os.environ.get("GRG_STAGE_ENDPOINT")
    if override:
        return override, api_key
    project = os.environ.get("GOOGLE_CLOUD_PROJECT") or os.environ.get("VERTEX_PROJECT")
    if project:
        location = os.environ.get("GOOGLE_CLOUD_LOCATION", "global")
        return (
            f"https://aiplatform.googleapis.com/v1/projects/{project}/locations/{location}"
            f"/publishers/google/models/{model}:generateContent"
        ), api_key
    return f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent", api_key


def _build_prompt(song: dict[str, Any], analysis: dict[str, Any] | None) -> str:
    # Send ONLY anonymous musical structure (BPM, duration, analysed sections) — never user library title/artist.
    bpm = round(_clamp(song.get("bpm") or (analysis or {}).get("bpm") or 128.0, 40.0, 320.0, 128.0), 1)
    dur_s = round(_clamp((song.get("durationMs") or 0) / 1000.0, 0.0, 3600.0, 0.0), 1)
    secs = []
    for s in ((analysis or {}).get("sections") or [])[:24]:
        if isinstance(s, dict):
            secs.append(
                {
                    "startBeat": round(float(s.get("startBeat", 0)), 1),
                    "endBeat": round(float(s.get("endBeat", 0)), 1),
                    "label": str(s.get("label") or "verse"),
                    "energy": round(float(s.get("energy", 0.5)), 2),
                }
            )
    summary = {"bpm": bpm, "durationSec": dur_s, "sections": secs}
    return (
        "You are an arcade rhythm game 3D concert stage lighting director (SOUND VOLTEX / EZ2ON style).\n"
        "Return ONLY valid JSON (no markdown fences) designing the outer-track 3D cyber-arena lighting script "
        "for this track. Keep the palette vivid and high-contrast, with calm intro/outro/bridge dynamics and "
        "energetic build/drop/chorus climaxes.\n"
        f"Allowed mood: {list(MOODS)}\n"
        f"Allowed architecture: {list(ARCHITECTURES)}\n"
        f"Allowed laserPattern: {list(LASER_PATTERNS)}\n"
        f"Allowed spotlightMood: {list(SPOTLIGHT_MOODS)}\n"
        "JSON schema:\n"
        '{"mood": str, "architecture": str, "palette": {"primary": "#rrggbb", "secondary": "#rrggbb", "accent": "#rrggbb"}, '
        '"laserPattern": str, "gateDensity": 0.35..1.0, "warpBias": 0.0..1.0, "eqSensitivity": 0.4..1.4, '
        '"sections": [{"startBeat": num, "endBeat": num, "label": str, "laserIntensity": 0..1, '
        '"gateSpeed": 0.25..1.8, "warpIntensity": 0..1, "spotlightMood": str, "hueShift": -60..60}]}\n'
        f"Track data: {json.dumps(summary, ensure_ascii=False)}"
    )


def _extract_json_text(response_obj: dict[str, Any]) -> str | None:
    candidates = response_obj.get("candidates")
    if not isinstance(candidates, list) or not candidates:
        return None
    parts = candidates[0].get("content", {}).get("parts", [])
    if not isinstance(parts, list):
        return None
    # Prefer non-thought text parts (Gemini 3 reasoning models may emit thought parts before the JSON answer)
    fallback_text: str | None = None
    for part in parts:
        if not isinstance(part, dict):
            continue
        txt = part.get("text")
        if not isinstance(txt, str) or not txt.strip():
            continue
        if part.get("thought") is True:
            continue
        fallback_text = txt.strip()
        if fallback_text.startswith("{") or fallback_text.startswith("```"):
            return fallback_text
    return fallback_text


def _backoff_seconds() -> float:
    raw = os.environ.get("GRG_STAGE_BACKOFF_SEC")
    if raw is None:
        return FAILURE_BACKOFF_SEC
    return _clamp(raw, 0.0, 3600.0, FAILURE_BACKOFF_SEC)


def generate_stage_script_with_gemini(
    song: dict[str, Any],
    analysis: dict[str, Any] | None,
    fallback: dict[str, Any],
    *,
    timeout_sec: float = REQUEST_TIMEOUT_SEC,
    ignore_backoff: bool = False,
) -> dict[str, Any]:
    """Calls Gemini API if configured, validating & clamping into a safe StageScript; otherwise returns `fallback`."""
    global _backoff_until_mono
    model = os.environ.get("GRG_STAGE_MODEL", DEFAULT_GEMINI_MODEL)
    resolved = _resolve_gemini_endpoint(model)
    if resolved is None:
        return fallback

    now = time.monotonic()
    if not ignore_backoff:
        with _backoff_lock:
            if now < _backoff_until_mono:
                return fallback

    endpoint, api_key = resolved

    gen_config: dict[str, Any] = {
        "responseMimeType": "application/json",
        "temperature": 0.65,
        "maxOutputTokens": 2048,
    }
    if model.startswith("gemini-3"):
        gen_config["thinkingConfig"] = {"thinkingLevel": "MINIMAL"}

    body = {
        "contents": [{"role": "user", "parts": [{"text": _build_prompt(song, analysis)}]}],
        "generationConfig": gen_config,
    }
    req = urllib.request.Request(
        endpoint,
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json", "x-goog-api-key": api_key},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        text = _extract_json_text(payload)
        if not text:
            log.warning("Gemini stage script response had no text; using deterministic fallback")
            with _backoff_lock:
                _backoff_until_mono = time.monotonic() + _backoff_seconds()
            return fallback
        # Strip accidental markdown code fences if a model emits them despite responseMimeType
        if text.startswith("```"):
            text = re.sub(r"^```[a-zA-Z]*\s*|\s*```$", "", text).strip()
        parsed = json.loads(text)
        with _backoff_lock:
            _backoff_until_mono = 0.0
        return sanitize_stage_script(parsed, fallback, source="gemini", model=model)
    except (urllib.error.URLError, TimeoutError, ValueError, KeyError, OSError) as exc:
        log.warning("Gemini stage script request failed (%s); using deterministic fallback", type(exc).__name__)
        with _backoff_lock:
            _backoff_until_mono = time.monotonic() + _backoff_seconds()
        return fallback


def get_or_create_stage_script(
    library: Any,
    song_id: str,
    *,
    refresh: bool = False,
    allow_gemini: bool = True,
) -> tuple[dict[str, Any], bool]:
    """Returns `(script, cached)` for `song_id`, caching `stage_script.json` inside the song folder."""
    song = library.get_song(song_id)
    analysis = library.load_analysis(song_id)
    fallback = build_fallback_stage_script(song, analysis)

    if not refresh:
        cached = library.load_stage_script(song_id)
        # Only reuse cached Gemini scripts; fallback scripts are deterministic & cheap so they never block future API upgrades
        if isinstance(cached, dict) and cached.get("version") == STAGE_SCRIPT_VERSION and cached.get("source") == "gemini":
            sanitized = sanitize_stage_script(
                cached,
                fallback,
                source="gemini",
                model=str(cached.get("model") or DEFAULT_GEMINI_MODEL),
            )
            return sanitized, True

    script = (
        generate_stage_script_with_gemini(song, analysis, fallback, ignore_backoff=refresh)
        if allow_gemini
        else fallback
    )
    if script.get("source") == "gemini":
        library.save_stage_script(song_id, script)
    return script, False
