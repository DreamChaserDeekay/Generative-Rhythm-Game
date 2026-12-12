#!/usr/bin/env python3
"""
Phase 6 Offline SFX & Announcer Voice Generation + Studio DSP Post-Processing Pipeline.

Supports two generation backends with an identical mastering chain:
  1. ElevenLabs API (`ELEVENLABS_API_KEY` env var via `xi-api-key` header, NEVER hardcoded):
     - Sound Effects: POST https://api.elevenlabs.io/v1/sound-generation
     - Announcer Voice (TTS): POST https://api.elevenlabs.io/v1/text-to-speech/{voice_id}
  2. Commercial Procedural Synthesis Fallback (`--procedural`, or automatic when `ELEVENLABS_API_KEY` is unset):
     - Deterministic, multi-layer FM / subtractive / formant-vocoder arcade audio synthesis.

Mastering / Post-Processing Chain (applied identically to every cue):
  - 20 Hz DC-block high-pass filter
  - 0 ms attack trim (leading silence removal with sub-ms anti-click lead-in & clean cosine fade-out)
  - ITU-R BS.1770-4 K-weighted integrated LUFS normalization (category-specific target LUFS)
  - 4x oversampled -1.2 dBTP soft-knee true-peak ceiling limiter (zero clipping, <= -1.0 dBTP even under ffmpeg ebur128)
  - 48 kHz 16-bit PCM WAV export (zero codec priming delay -> exact sample-0 onset in Web Audio)
  - Manifest generation (`client/public/sfx/manifest.json`) with sha256, LUFS, attackMs, peakDbfs, durationMs.

Usage:
  python scripts/assets/make_sfx.py                  # ElevenLabs if ELEVENLABS_API_KEY is set, else procedural
  python scripts/assets/make_sfx.py --procedural     # Force deterministic procedural synthesis
  python scripts/assets/make_sfx.py --elevenlabs     # Require ELEVENLABS_API_KEY and call ElevenLabs API
  python scripts/assets/make_sfx.py --only hit_arcade,sfx_clear
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import os
import shutil
import subprocess
import sys
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Literal

import numpy as np
import soundfile as sf
from scipy import signal

SR = 48_000
TRUE_PEAK_CEILING_DB = -1.2
TRUE_PEAK_CEILING = 10.0 ** (TRUE_PEAK_CEILING_DB / 20.0)

ELEVENLABS_SFX_URL = "https://api.elevenlabs.io/v1/sound-generation"
ELEVENLABS_TTS_URL = "https://api.elevenlabs.io/v1/text-to-speech/{voice_id}"
DEFAULT_VOICE_ID = "pNInz6obpgDQGcFmaJgB"  # Energetic English announcer voice; override via ELEVENLABS_VOICE_ID

Category = Literal["hit", "ui", "sfx", "voice"]

TARGET_LUFS: dict[Category, float] = {
    "hit": -14.0,
    "ui": -16.0,
    "sfx": -14.0,
    "voice": -13.0,
}

ATTACK_THRESHOLD_DB: dict[Category, float] = {
    "hit": -34.0,
    "ui": -42.0,
    "sfx": -46.0,
    "voice": -44.0,
}

LEAD_IN_MS: dict[Category, float] = {
    "hit": 0.25,
    "ui": 1.6,
    "sfx": 1.2,
    "voice": 1.5,
}


@dataclass(frozen=True)
class CueSpec:
    cue_id: str
    category: Category
    channels: int  # 1 = mono, 2 = stereo
    duration_s: float
    prompt: str
    tts_text: str | None = None
    prompt_influence: float = 0.45


CUES: tuple[CueSpec, ...] = (
    # --- 5 Commercial Hit Sound Packs (0 ms attack percussive transients) ---
    CueSpec(
        "hit_arcade",
        "hit",
        1,
        0.065,
        "Ultra-crisp Japanese arcade rhythm game tap hit sound, tight punchy laser-clap transient with woody snap, zero tail, dry studio",
    ),
    CueSpec(
        "hit_cyber",
        "hit",
        1,
        0.060,
        "Futuristic sci-fi cyber plasma click hit sound for rhythm game, sharp high-tech metallic ping and tight sub-transient, dry",
    ),
    CueSpec(
        "hit_mechanical",
        "hit",
        1,
        0.055,
        "Crisp tactile mechanical arcade switch click and solid keycap bottom-out thock, ultra fast percussive attack, dry studio",
    ),
    CueSpec(
        "hit_crystal",
        "hit",
        1,
        0.078,
        "Bright crystalline glass chime tap hit sound, razor-sharp high sparkle transient with clean short harmonic ping, dry",
    ),
    CueSpec(
        "hit_drum",
        "hit",
        1,
        0.072,
        "Tight studio electronic rimshot and crisp snare crack percussion hit, punchy immediate transient, short decay, dry",
    ),
    # --- 7 High-Tech Menu UI SFX (replaces pure sine oscillators) ---
    CueSpec(
        "ui_move",
        "ui",
        1,
        0.075,
        "Sleek futuristic arcade menu cursor tick, glassy cyber micro-click pitched near D6, ultra short, clean and refined",
    ),
    CueSpec(
        "ui_up",
        "ui",
        1,
        0.095,
        "Futuristic arcade UI value step up tick, bright crystalline glass ping pitched near E6, crisp short transient",
    ),
    CueSpec(
        "ui_down",
        "ui",
        1,
        0.095,
        "Futuristic arcade UI value step down tick, soft cyber glass ping pitched near A5, crisp short transient",
    ),
    CueSpec(
        "ui_confirm",
        "ui",
        1,
        0.24,
        "High-tech cyber rhythm game menu confirm chime, two ascending glassy harmonic tones (A5 to E6) with subtle metallic sheen",
    ),
    CueSpec(
        "ui_open",
        "ui",
        1,
        0.21,
        "Sleek holographic UI panel open sound, soft ascending cyber glass two-note shimmer (B5 to D6) with light air click",
    ),
    CueSpec(
        "ui_back",
        "ui",
        1,
        0.24,
        "High-tech arcade menu cancel back sound, two descending cyber glass tones (B5 to E5) with crisp mechanical latch",
    ),
    CueSpec(
        "ui_start",
        "ui",
        2,
        0.52,
        "Exciting commercial rhythm game song start launch chime, rising four-note D-pentatonic crystal synth flourish with energy sweep",
    ),
    # --- 10 Gameplay, Cinematic & Result SFX ---
    CueSpec(
        "sfx_fever_start",
        "sfx",
        2,
        0.72,
        "Explosive arcade rhythm game FEVER overdrive activation, futuristic energy ignition riser, sub bass drop and radiant synth chord burst",
    ),
    CueSpec(
        "sfx_milestone",
        "sfx",
        2,
        0.56,
        "Sparkling arcade rhythm game combo milestone celebration chime, rapid ascending crystalline prism bell arpeggio with stereo shimmer",
    ),
    CueSpec(
        "sfx_fx_engage",
        "sfx",
        1,
        0.13,
        "Sleek DJ controller cyber FX relay switch engage click, short upward resonant laser lock-in",
    ),
    CueSpec(
        "sfx_fx_release",
        "sfx",
        1,
        0.11,
        "Crisp futuristic FX switch release sound, soft pneumatic micro-snap and downward damped metallic click",
    ),
    CueSpec(
        "sfx_clear",
        "sfx",
        2,
        1.15,
        "Triumphant commercial arcade rhythm game TRACK CLEAR fanfare, bright futuristic synth brass and shimmering major ninth chord",
    ),
    CueSpec(
        "sfx_fullcombo",
        "sfx",
        2,
        1.35,
        "Euphoric arcade rhythm game FULL COMBO celebration fanfare, sparkling harmonic cascade and soaring bright cyber synth chord",
    ),
    CueSpec(
        "sfx_allperfect",
        "sfx",
        2,
        1.55,
        "Grand celestial arcade rhythm game ALL PERFECT ultimate fanfare, dazzling crystalline double-octave arpeggio, deep impact and radiant bloom",
    ),
    CueSpec(
        "sfx_crash",
        "sfx",
        2,
        1.10,
        "Dramatic arcade rhythm game TRACK CRASH failure sound, sharp glass shatter shards with heavy electrical power-down pitch drop and sub thud",
    ),
    CueSpec(
        "sfx_rank_stamp",
        "sfx",
        2,
        0.42,
        "Heavy metallic arcade result screen rank stamp impact, punchy sub-bass slam with crisp steel anvil clang and air snap",
    ),
    CueSpec(
        "sfx_new_record",
        "sfx",
        2,
        0.65,
        "Celebratory arcade NEW RECORD sparkle fanfare, rapid four-note ascending diamond chime with bright uplifting halo shimmer",
    ),
    # --- 6 Announcer Voice Cues (ElevenLabs TTS / Cyber-Vocoder Formant Fallback) ---
    CueSpec("vo_ready", "voice", 1, 0.55, "Energetic futuristic arcade game announcer shouting Ready", tts_text="Ready!"),
    CueSpec("vo_fever", "voice", 1, 0.62, "Hype arcade rhythm game announcer shouting Fever", tts_text="Fever!"),
    CueSpec("vo_fullcombo", "voice", 1, 0.88, "Triumphant arcade rhythm game announcer shouting Full Combo", tts_text="Full Combo!"),
    CueSpec("vo_allperfect", "voice", 1, 0.95, "Grand ecstatic arcade rhythm game announcer shouting All Perfect", tts_text="All Perfect!"),
    CueSpec("vo_clear", "voice", 1, 0.80, "Confident arcade rhythm game announcer declaring Track Clear", tts_text="Track Clear!"),
    CueSpec("vo_crash", "voice", 1, 0.85, "Dramatic deep arcade rhythm game announcer declaring Track Crash", tts_text="Track Crash!"),
)

CUE_BY_ID: dict[str, CueSpec] = {c.cue_id: c for c in CUES}


# ---------------------------------------------------------------------------
# Studio DSP Post-Processing: DC Block, 0ms Attack Trim, BS.1770 LUFS, -1 dBTP
# ---------------------------------------------------------------------------


def _ensure_2d(audio: np.ndarray) -> np.ndarray:
    arr = np.asarray(audio, dtype=np.float64)
    if arr.ndim == 1:
        return arr[:, None]
    if arr.ndim == 2:
        return arr
    raise ValueError(f"Expected 1D or 2D audio array, got shape {arr.shape}")


def dc_block(audio: np.ndarray, sr: int = SR, cutoff_hz: float = 20.0) -> np.ndarray:
    """Remove sub-audible DC offset via 1st-order high-pass filter."""
    x = _ensure_2d(audio)
    if x.shape[0] < 8:
        return x.copy()
    sos = signal.butter(1, cutoff_hz / (0.5 * sr), btype="highpass", output="sos")
    return signal.sosfilt(sos, x, axis=0)


def _k_weighting_filters(sr: int = SR) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """
    ITU-R BS.1770-4 K-weighting Stage 1 (high-shelf) & Stage 2 (RLB high-pass)
    computed via bilinear transform for arbitrary sample rate.
    """
    # Stage 1: pre-filter high shelf (+4 dB above ~1.68 kHz)
    f0 = 1681.974450955533
    g_db = 3.999843853973347
    q = 0.7071752369554196
    vh = 10.0 ** (g_db / 20.0)
    vb = vh ** 0.4996667741545416
    k = math.tan(math.pi * f0 / sr)
    a0 = 1.0 + k / q + k * k
    b1 = np.array([(vh + vb * k / q + k * k) / a0, 2.0 * (k * k - vh) / a0, (vh - vb * k / q + k * k) / a0])
    a1 = np.array([1.0, 2.0 * (k * k - 1.0) / a0, (1.0 - k / q + k * k) / a0])

    # Stage 2: RLB high-pass (~38.1 Hz)
    f0_hp = 38.13547087602444
    q_hp = 0.5003270373238773
    k_hp = math.tan(math.pi * f0_hp / sr)
    a0_hp = 1.0 + k_hp / q_hp + k_hp * k_hp
    b2 = np.array([1.0, -2.0, 1.0]) / a0_hp
    a2 = np.array([1.0, 2.0 * (k_hp * k_hp - 1.0) / a0_hp, (1.0 - k_hp / q_hp + k_hp * k_hp) / a0_hp])
    return b1, a1, b2, a2


def measure_lufs(audio: np.ndarray, sr: int = SR) -> float:
    """
    Measure ITU-R BS.1770-4 K-weighted integrated loudness (LUFS).
    For cues >= 400 ms, uses BS.1770 400 ms / 75% overlap gated blocks (-70 LUFS abs, -10 LU rel).
    For ultra-short percussive transients (< 400 ms), computes K-weighted mean square over active samples.
    """
    x = _ensure_2d(audio)
    if x.shape[0] == 0:
        return -120.0
    b1, a1, b2, a2 = _k_weighting_filters(sr)
    y = signal.lfilter(b1, a1, x, axis=0)
    y = signal.lfilter(b2, a2, y, axis=0)

    # Channel power summed per BS.1770 (G_i = 1.0 for L/R/mono)
    ch_energy = np.sum(y * y, axis=1)
    win = int(round(0.400 * sr))
    step = int(round(0.100 * sr))

    if x.shape[0] >= win:
        starts = range(0, x.shape[0] - win + 1, step)
        blocks = np.array([float(np.mean(ch_energy[s : s + win])) for s in starts], dtype=np.float64)
        abs_thresh = 10.0 ** ((-70.0 + 0.691) / 10.0)
        gated = blocks[blocks > abs_thresh]
        if gated.size == 0:
            mean_sq = float(np.mean(ch_energy))
        else:
            ungated_mean = float(np.mean(gated))
            rel_thresh = ungated_mean * (10.0 ** (-10.0 / 10.0))
            rel_gated = gated[gated >= rel_thresh]
            mean_sq = float(np.mean(rel_gated)) if rel_gated.size > 0 else ungated_mean
    else:
        # Short transient (< 400 ms): active window above -45 dBFS relative to peak
        env = np.max(np.abs(x), axis=1)
        peak = float(np.max(env))
        if peak <= 1e-9:
            return -120.0
        active = env >= peak * (10.0 ** (-45.0 / 20.0))
        mean_sq = float(np.mean(ch_energy[active])) if np.any(active) else float(np.mean(ch_energy))

    if mean_sq <= 1e-14:
        return -120.0
    return -0.691 + 10.0 * math.log10(mean_sq)


def trim_attack_zero_ms(
    audio: np.ndarray,
    sr: int = SR,
    threshold_db: float = -36.0,
    lead_in_ms: float = 0.25,
    tail_threshold_db: float = -62.0,
    fade_out_ms: float = 4.0,
) -> tuple[np.ndarray, float]:
    """
    Trim leading silence so the sound's transient begins immediately at sample 0 (0 ms attack),
    applying a sub-ms anti-click lead-in and a clean trailing fade-out.
    Returns (trimmed_audio, measured_attack_ms_to_minus_20db_of_peak).
    """
    x = _ensure_2d(audio).copy()
    env = np.max(np.abs(x), axis=1)
    peak = float(np.max(env))
    if peak <= 1e-9:
        return x, 0.0

    # Locate leading onset relative to peak so quiet cues still trim accurately
    abs_floor = peak * (10.0 ** (threshold_db / 20.0))
    above = np.flatnonzero(env >= abs_floor)
    start = int(above[0]) if above.size > 0 else 0

    # Locate trailing tail end
    tail_floor = peak * (10.0 ** (tail_threshold_db / 20.0))
    above_tail = np.flatnonzero(env >= tail_floor)
    fade_out_n = max(16, int(round(fade_out_ms * sr / 1000.0)))
    end = min(x.shape[0], int(above_tail[-1]) + fade_out_n + 1) if above_tail.size > 0 else x.shape[0]
    if end <= start + 8:
        end = min(x.shape[0], start + max(32, fade_out_n))

    trimmed = x[start:end].copy()

    # Smooth micro cosine lead-in to guarantee zero DC/sample-step click while preserving < 1 ms attack
    lead_n = min(trimmed.shape[0] // 4, max(4, int(round(lead_in_ms * sr / 1000.0))))
    if lead_n > 1:
        ramp = 0.5 * (1.0 - np.cos(np.pi * np.arange(lead_n, dtype=np.float64) / lead_n))
        trimmed[:lead_n] *= ramp[:, None]

    # Smooth cosine fade-out so buffer always ends at 0.0
    out_n = min(trimmed.shape[0] // 3, fade_out_n)
    if out_n > 1:
        ramp_out = 0.5 * (1.0 + np.cos(np.pi * np.arange(out_n, dtype=np.float64) / (out_n - 1)))
        trimmed[-out_n:] *= ramp_out[:, None]
    trimmed[-1, :] = 0.0

    # Measure attack onset (time to reach -20 dB of trimmed peak)
    t_env = np.max(np.abs(trimmed), axis=1)
    t_peak = float(np.max(t_env))
    hit_idx = np.flatnonzero(t_env >= t_peak * 0.1)
    attack_ms = (float(hit_idx[0]) / sr * 1000.0) if hit_idx.size > 0 else 0.0
    return trimmed, attack_ms


def apply_true_peak_ceiling(audio: np.ndarray, ceiling: float = TRUE_PEAK_CEILING) -> np.ndarray:
    """
    Soft-knee tanh limiter followed by 4x oversampled true-peak ceiling guarantee.
    """
    x = _ensure_2d(audio).copy()
    knee = ceiling * 0.86
    head = ceiling - knee
    mag = np.abs(x)
    over = mag > knee
    if np.any(over):
        x[over] = np.sign(x[over]) * (knee + head * np.tanh((mag[over] - knee) / max(head, 1e-6)))

    # 4x oversampled true-peak check (prevents inter-sample clipping during DAC / resampling)
    if x.shape[0] >= 16:
        up = signal.resample_poly(x, 4, 1, axis=0)
        tp = float(np.max(np.abs(up)))
    else:
        tp = float(np.max(np.abs(x)))
    if tp > ceiling and tp > 1e-9:
        x *= ceiling / tp
    return x


def normalize_lufs(audio: np.ndarray, target_lufs: float, sr: int = SR) -> np.ndarray:
    """Normalize integrated K-weighted LUFS to target_lufs with -1.0 dBTP true-peak ceiling."""
    x = _ensure_2d(audio).copy()
    cur = measure_lufs(x, sr)
    if cur <= -110.0:
        return x
    gain_db = max(-24.0, min(28.0, target_lufs - cur))
    x *= 10.0 ** (gain_db / 20.0)
    x = apply_true_peak_ceiling(x, TRUE_PEAK_CEILING)
    # Second micro-pass when soft limiting reduced integrated loudness slightly
    cur2 = measure_lufs(x, sr)
    if abs(target_lufs - cur2) > 0.35 and float(np.max(np.abs(x))) < TRUE_PEAK_CEILING * 0.94:
        adj_db = max(-6.0, min(6.0, target_lufs - cur2))
        x *= 10.0 ** (adj_db / 20.0)
        x = apply_true_peak_ceiling(x, TRUE_PEAK_CEILING)
    return x


def master_cue(audio: np.ndarray, category: Category, channels: int, sr: int = SR) -> tuple[np.ndarray, dict[str, float]]:
    """Run the full mastering chain and return (mastered_2d_array, metrics)."""
    x = _ensure_2d(audio)
    if channels == 1 and x.shape[1] > 1:
        x = np.mean(x, axis=1, keepdims=True)
    elif channels == 2 and x.shape[1] == 1:
        x = np.repeat(x, 2, axis=1)

    x = dc_block(x, sr)
    x, attack_ms = trim_attack_zero_ms(
        x,
        sr=sr,
        threshold_db=ATTACK_THRESHOLD_DB[category],
        lead_in_ms=LEAD_IN_MS[category],
    )
    x = normalize_lufs(x, TARGET_LUFS[category], sr=sr)

    peak = float(np.max(np.abs(x)))
    peak_dbfs = 20.0 * math.log10(max(peak, 1e-9))
    lufs = measure_lufs(x, sr)
    dur_ms = x.shape[0] / sr * 1000.0
    return x, {
        "durationMs": round(dur_ms, 2),
        "attackMs": round(attack_ms, 3),
        "lufs": round(lufs, 2),
        "peakDbfs": round(peak_dbfs, 2),
    }


# ---------------------------------------------------------------------------
# Commercial-Grade Multi-Layer Procedural Arcade Synthesis Fallback
# ---------------------------------------------------------------------------


def _rng(seed_name: str) -> np.random.Generator:
    digest = hashlib.sha256(seed_name.encode("utf-8")).digest()
    seed = int.from_bytes(digest[:8], "little")
    return np.random.default_rng(seed)


def _bp(x: np.ndarray, lo: float, hi: float, order: int = 2) -> np.ndarray:
    nyq = 0.5 * SR
    sos = signal.butter(order, [max(20.0, lo) / nyq, min(nyq * 0.96, hi) / nyq], btype="bandpass", output="sos")
    return signal.sosfilt(sos, x)


def _hp(x: np.ndarray, hz: float, order: int = 2) -> np.ndarray:
    sos = signal.butter(order, min(0.48 * SR, max(20.0, hz)) / (0.5 * SR), btype="highpass", output="sos")
    return signal.sosfilt(sos, x)


def _lp(x: np.ndarray, hz: float, order: int = 2) -> np.ndarray:
    sos = signal.butter(order, min(0.48 * SR, max(20.0, hz)) / (0.5 * SR), btype="lowpass", output="sos")
    return signal.sosfilt(sos, x)


def _sweep_phase(f_start: float, f_end: float, tau: float, t: np.ndarray) -> np.ndarray:
    """Exact phase integral of exponential frequency sweep f(t) = f_end + (f_start - f_end) * exp(-t / tau)."""
    return 2.0 * np.pi * (f_end * t + (f_start - f_end) * tau * (1.0 - np.exp(-t / max(tau, 1e-5))))


def _soft_sat(x: np.ndarray, drive: float = 1.6) -> np.ndarray:
    return np.tanh(x * drive) / math.tanh(drive)


def _synth_hit_arcade() -> np.ndarray:
    n = int(0.068 * SR)
    t = np.arange(n, dtype=np.float64) / SR
    rng = _rng("hit_arcade")
    # Punchy pitch-swept arcade body + woody snap + bright laser clap transient
    body = np.sin(_sweep_phase(3100.0, 210.0, 0.0042, t)) * np.exp(-t / 0.011)
    wood = np.sin(2.0 * np.pi * 980.0 * t + 0.6 * np.sin(2.0 * np.pi * 1960.0 * t) * np.exp(-t / 0.005)) * np.exp(-t / 0.009)
    snap = _bp(rng.standard_normal(n), 2400.0, 8800.0, 2) * np.exp(-t / 0.0065)
    air = _hp(rng.standard_normal(n), 7200.0, 2) * np.exp(-t / 0.0032)
    return _soft_sat(0.65 * body + 0.32 * wood + 0.58 * snap + 0.25 * air, 1.5)


def _synth_hit_cyber() -> np.ndarray:
    n = int(0.062 * SR)
    t = np.arange(n, dtype=np.float64) / SR
    rng = _rng("hit_cyber")
    # Dual FM plasma laser click + high air sparkle + crisp sub core
    mod = 2.4 * np.exp(-t / 0.0045) * np.sin(2.0 * np.pi * 5940.0 * t)
    fm = np.sin(_sweep_phase(4600.0, 1480.0, 0.0055, t) + mod) * np.exp(-t / 0.011)
    sub = np.sin(_sweep_phase(480.0, 125.0, 0.007, t)) * np.exp(-t / 0.014)
    tick = _bp(rng.standard_normal(n), 5500.0, 14500.0, 2) * np.exp(-t / 0.0028)
    return _soft_sat(0.58 * fm + 0.48 * sub + 0.42 * tick, 1.4)


def _synth_hit_mechanical() -> np.ndarray:
    n = int(0.056 * SR)
    t = np.arange(n, dtype=np.float64) / SR
    rng = _rng("hit_mechanical")
    # Tactile arcade micro-switch: primary click at t=0 + secondary keycap resonance at t=2.1 ms
    click1 = _bp(rng.standard_normal(n), 2800.0, 9600.0, 2) * np.exp(-t / 0.0024)
    ping1 = np.sin(2.0 * np.pi * 3420.0 * t) * np.exp(-t / 0.0035)
    t2 = np.maximum(0.0, t - 0.0021)
    mask2 = (t >= 0.0021).astype(np.float64)
    click2 = mask2 * _bp(rng.standard_normal(n), 1800.0, 6200.0, 2) * np.exp(-t2 / 0.0042)
    thock = np.sin(_sweep_phase(360.0, 145.0, 0.005, t)) * np.exp(-t / 0.012)
    return _soft_sat(0.62 * click1 + 0.35 * ping1 + 0.44 * click2 + 0.45 * thock, 1.55)


def _synth_hit_crystal() -> np.ndarray:
    n = int(0.082 * SR)
    t = np.arange(n, dtype=np.float64) / SR
    rng = _rng("hit_crystal")
    # Prismatic glass chime partials (D7 = 2349.32 Hz) + diamond transient
    f0 = 2349.32
    partials = (
        0.55 * np.sin(2.0 * np.pi * f0 * t) * np.exp(-t / 0.022)
        + 0.35 * np.sin(2.0 * np.pi * (f0 * 2.003) * t) * np.exp(-t / 0.014)
        + 0.24 * np.sin(2.0 * np.pi * (f0 * 2.756) * t) * np.exp(-t / 0.009)
        + 0.16 * np.sin(2.0 * np.pi * (f0 * 4.18) * t) * np.exp(-t / 0.005)
    )
    mallet = np.sin(_sweep_phase(920.0, 440.0, 0.004, t)) * np.exp(-t / 0.008)
    sparkle = _hp(rng.standard_normal(n), 8200.0, 2) * np.exp(-t / 0.003)
    return _soft_sat(0.68 * partials + 0.38 * mallet + 0.30 * sparkle, 1.3)


def _synth_hit_drum() -> np.ndarray:
    n = int(0.074 * SR)
    t = np.arange(n, dtype=np.float64) / SR
    rng = _rng("hit_drum")
    # Tight acoustic rimshot + snare crack
    skin = np.sin(_sweep_phase(410.0, 162.0, 0.006, t)) * np.exp(-t / 0.018)
    rim = (0.55 * np.sin(2.0 * np.pi * 1510.0 * t) + 0.38 * np.sin(2.0 * np.pi * 2410.0 * t)) * np.exp(-t / 0.0075)
    wires = _bp(rng.standard_normal(n), 3200.0, 11000.0, 2) * np.exp(-t / 0.013)
    return _soft_sat(0.62 * skin + 0.45 * rim + 0.52 * wires, 1.7)


# Cohesive D-pentatonic melodic palette matching UI_SOUNDS (D5..A6), upgraded to cyber-glass FM + tactile click
D5, E5, A5, B5, D6, E6, A6 = 587.33, 659.26, 880.0, 987.77, 1174.66, 1318.51, 1760.0


def _cyber_glass_note(t: np.ndarray, at_s: float, hz: float, level: float, decay: float, rng: np.random.Generator) -> np.ndarray:
    dt = t - at_s
    active = dt >= 0.0
    u = np.where(active, dt, 0.0)
    # 1.8 ms smooth attack, exponential glass decay
    atk = np.minimum(1.0, u / 0.0018)
    env = np.where(active, atk * np.exp(-u / decay), 0.0)
    # FM cyber-glass voice (NOT pure sine): rich carrier + 2x harmonic FM shimmer + 3x crystalline edge
    fm_mod = 0.38 * np.exp(-u / (decay * 0.45)) * np.sin(2.0 * np.pi * (2.0 * hz) * u)
    body = np.sin(2.0 * np.pi * hz * u + fm_mod)
    tri_edge = (2.0 / np.pi) * np.arcsin(np.sin(2.0 * np.pi * hz * u))
    oct2 = 0.24 * np.sin(2.0 * np.pi * (2.0 * hz) * u) * np.exp(-u / (decay * 0.5))
    shimmer3 = 0.09 * np.sin(2.0 * np.pi * (3.0 * hz) * u) * np.exp(-u / (decay * 0.28))
    # Subtle micro tactile click at note onset
    click = _bp(rng.standard_normal(t.shape[0]), 4000.0, 9500.0, 2) * np.where(active, np.exp(-u / 0.0022), 0.0)
    return level * (env * (0.68 * body + 0.32 * tri_edge) + env * (oct2 + shimmer3) + 0.14 * click)


def _synth_ui(notes: list[tuple[float, float, float, float]], seed: str, stereo: bool = False) -> np.ndarray:
    dur = max(at + 7.5 * dec for at, _, _, dec in notes) + 0.02
    n = int(dur * SR)
    t = np.arange(n, dtype=np.float64) / SR
    rng = _rng(seed)
    if not stereo:
        acc = np.zeros(n, dtype=np.float64)
        for at, hz, lv, dec in notes:
            acc += _cyber_glass_note(t, at, hz, lv, dec, rng)
        return acc
    left = np.zeros(n, dtype=np.float64)
    right = np.zeros(n, dtype=np.float64)
    for idx, (at, hz, lv, dec) in enumerate(notes):
        pan = -0.35 + 0.70 * (idx / max(1, len(notes) - 1))
        note_l = _cyber_glass_note(t, at, hz * 0.9992, lv, dec, rng)
        note_r = _cyber_glass_note(t, at, hz * 1.0008, lv, dec, rng)
        left += note_l * (0.72 - 0.25 * pan)
        right += note_r * (0.72 + 0.25 * pan)
    # Subtle stereo energy rise on song start
    whoosh = _bp(rng.standard_normal(n), 900.0, 5200.0, 2) * (t / dur) * np.exp(-((t - 0.19) ** 2) / (2 * 0.09**2))
    left += 0.08 * whoosh
    right -= 0.08 * whoosh
    return np.stack([left, right], axis=1)


def _synth_fever_start() -> np.ndarray:
    n = int(0.75 * SR)
    t = np.arange(n, dtype=np.float64) / SR
    rng = _rng("sfx_fever_start")
    # Sub impact drop + sweeping overdrive hypersaw chord (D5, A5, D6, F#6) + stereo laser air burst
    sub = np.sin(_sweep_phase(190.0, 52.0, 0.14, t)) * np.exp(-t / 0.24)
    chord_freqs = [587.33, 880.0, 1174.66, 1479.98]
    left = 0.55 * sub.copy()
    right = 0.55 * sub.copy()
    rise_env = np.minimum(1.0, t / 0.025) * np.exp(-t / 0.24)
    for i, f in enumerate(chord_freqs):
        for detune, ch_w in [(-0.006, (0.8, 0.3)), (0.0, (0.55, 0.55)), (0.006, (0.3, 0.8))]:
            fc = f * (1.0 + detune)
            saw = signal.sawtooth(_sweep_phase(fc * 0.75, fc, 0.045, t))
            sig = _lp(saw, 6200.0) * rise_env * (0.20 / (1.0 + 0.15 * i))
            left += sig * ch_w[0]
            right += sig * ch_w[1]
    whoosh_l = _bp(rng.standard_normal(n), 1400.0, 8200.0, 2) * np.exp(-t / 0.11)
    whoosh_r = _bp(rng.standard_normal(n), 1500.0, 8600.0, 2) * np.exp(-t / 0.11)
    left += 0.26 * whoosh_l
    right += 0.26 * whoosh_r
    return _soft_sat(np.stack([left, right], axis=1), 1.45)


def _synth_milestone() -> np.ndarray:
    n = int(0.58 * SR)
    t = np.arange(n, dtype=np.float64) / SR
    rng = _rng("sfx_milestone")
    # Shimmering stereo crystal prism cascade (A5 -> D6 -> E6 -> A6 -> D7)
    arp = [(0.000, A5, 0.55, 0.12), (0.036, D6, 0.58, 0.13), (0.072, E6, 0.60, 0.14), (0.108, A6, 0.65, 0.19), (0.148, 2349.32, 0.52, 0.20)]
    left = np.zeros(n, dtype=np.float64)
    right = np.zeros(n, dtype=np.float64)
    for idx, (at, hz, lv, dec) in enumerate(arp):
        pan = -0.55 + 1.1 * (idx / (len(arp) - 1))
        g_l = _cyber_glass_note(t, at, hz * 0.9988, lv, dec, rng)
        g_r = _cyber_glass_note(t, at, hz * 1.0012, lv, dec, rng)
        left += g_l * (0.7 - 0.35 * pan)
        right += g_r * (0.7 + 0.35 * pan)
    spark = _hp(rng.standard_normal(n), 6800.0, 2) * np.exp(-t / 0.08) * 0.12
    return np.stack([left + spark, right - spark], axis=1)


def _synth_fx_engage() -> np.ndarray:
    n = int(0.135 * SR)
    t = np.arange(n, dtype=np.float64) / SR
    rng = _rng("sfx_fx_engage")
    # Crisp rising cyber relay lock-in
    latch = np.sin(_sweep_phase(640.0, 2680.0, 0.018, t)) * np.exp(-t / 0.028)
    fm = np.sin(2.0 * np.pi * 1920.0 * t + 1.4 * np.sin(2.0 * np.pi * 3840.0 * t) * np.exp(-t / 0.01)) * np.exp(-t / 0.022)
    snap = _bp(rng.standard_normal(n), 3400.0, 11000.0, 2) * np.exp(-t / 0.008)
    return _soft_sat(0.55 * latch + 0.35 * fm + 0.45 * snap, 1.4)


def _synth_fx_release() -> np.ndarray:
    n = int(0.115 * SR)
    t = np.arange(n, dtype=np.float64) / SR
    rng = _rng("sfx_fx_release")
    # Downward pneumatic cyber release
    drop = np.sin(_sweep_phase(1950.0, 520.0, 0.016, t)) * np.exp(-t / 0.024)
    air = _bp(rng.standard_normal(n), 2200.0, 7600.0, 2) * np.exp(-t / 0.016)
    return _soft_sat(0.52 * drop + 0.38 * air, 1.3)


def _synth_fanfare(
    notes: list[tuple[float, float, float, float]],
    pad_freqs: list[float],
    dur_s: float,
    seed: str,
    pad_delay: float = 0.08,
) -> np.ndarray:
    n = int(dur_s * SR)
    t = np.arange(n, dtype=np.float64) / SR
    rng = _rng(seed)
    left = np.zeros(n, dtype=np.float64)
    right = np.zeros(n, dtype=np.float64)

    # Warm stereo sub + arcade synth brass pad bloom
    dt_pad = np.maximum(0.0, t - pad_delay)
    pad_mask = (t >= pad_delay).astype(np.float64)
    pad_env = pad_mask * np.minimum(1.0, dt_pad / 0.06) * np.exp(-dt_pad / (dur_s * 0.42))
    for i, f in enumerate(pad_freqs):
        s_l = _lp(signal.sawtooth(2.0 * np.pi * (f * 0.9965) * t), 3800.0)
        s_r = _lp(signal.sawtooth(2.0 * np.pi * (f * 1.0035) * t), 3800.0)
        w = 0.16 / (1.0 + 0.12 * i)
        left += s_l * pad_env * w
        right += s_r * pad_env * w

    # Sub impact on chord bloom
    sub = np.sin(_sweep_phase(145.0, 73.42, 0.08, dt_pad)) * pad_mask * np.exp(-dt_pad / 0.28)
    left += 0.34 * sub
    right += 0.34 * sub

    # Sparkling arpeggio bells on top
    for idx, (at, hz, lv, dec) in enumerate(notes):
        pan = -0.5 + 1.0 * (idx / max(1, len(notes) - 1))
        g_l = _cyber_glass_note(t, at, hz * 0.999, lv, dec, rng)
        g_r = _cyber_glass_note(t, at, hz * 1.001, lv, dec, rng)
        left += g_l * (0.72 - 0.30 * pan)
        right += g_r * (0.72 + 0.30 * pan)

    shimmer = _hp(rng.standard_normal(n), 7400.0, 2) * pad_env * 0.07
    return _soft_sat(np.stack([left + shimmer, right - shimmer], axis=1), 1.35)


def _synth_clear() -> np.ndarray:
    # Triumphant D-major9 arcade TRACK CLEAR fanfare
    notes = [
        (0.00, 587.33, 0.55, 0.16),
        (0.07, 880.00, 0.58, 0.18),
        (0.14, 1174.66, 0.62, 0.22),
        (0.22, 1479.98, 0.65, 0.34),
    ]
    return _synth_fanfare(notes, [293.66, 440.0, 587.33, 739.99, 1318.51], 1.18, "sfx_clear", pad_delay=0.14)


def _synth_fullcombo() -> np.ndarray:
    # Euphoric MAX COMBO / FULL COMBO fanfare
    notes = [
        (0.00, 587.33, 0.52, 0.15),
        (0.055, 739.99, 0.54, 0.16),
        (0.11, 880.00, 0.58, 0.18),
        (0.165, 1174.66, 0.62, 0.22),
        (0.22, 1479.98, 0.65, 0.26),
        (0.28, 1760.00, 0.68, 0.38),
    ]
    return _synth_fanfare(notes, [293.66, 440.0, 587.33, 739.99, 1108.73, 1760.0], 1.38, "sfx_fullcombo", pad_delay=0.16)


def _synth_allperfect() -> np.ndarray:
    # Grand celestial ALL PERFECT fanfare
    notes = [
        (0.00, 587.33, 0.50, 0.16),
        (0.05, 880.00, 0.54, 0.17),
        (0.10, 1174.66, 0.58, 0.19),
        (0.15, 1479.98, 0.62, 0.22),
        (0.20, 1760.00, 0.65, 0.25),
        (0.26, 2217.46, 0.66, 0.30),
        (0.32, 2349.32, 0.72, 0.48),
    ]
    return _synth_fanfare(notes, [293.66, 440.0, 587.33, 739.99, 1108.73, 1479.98, 2349.32], 1.56, "sfx_allperfect", pad_delay=0.18)


def _synth_crash() -> np.ndarray:
    n = int(1.12 * SR)
    t = np.arange(n, dtype=np.float64) / SR
    rng = _rng("sfx_crash")
    # Heavy impact sub thud + electrical power-down buzz + staggered stereo glass/crystal shatter shards
    thud = np.sin(_sweep_phase(150.0, 34.0, 0.18, t)) * np.exp(-t / 0.30)
    power_down = _lp(signal.sawtooth(_sweep_phase(360.0, 42.0, 0.42, t)), 1600.0) * np.exp(-t / 0.44)
    crackle = _bp(rng.standard_normal(n), 1800.0, 9500.0, 2) * np.exp(-t / 0.09)
    left = 0.58 * thud + 0.34 * power_down + 0.35 * crackle
    right = 0.58 * thud + 0.34 * power_down - 0.35 * crackle

    # 12 metallic/glass shatter shards cascading across stereo field
    for i in range(12):
        at = 0.004 + i * 0.024 + float(rng.uniform(0.0, 0.014))
        dt = np.maximum(0.0, t - at)
        m = (t >= at).astype(np.float64)
        f1 = float(rng.uniform(2100.0, 6800.0))
        f2 = f1 * float(rng.uniform(1.37, 1.83))
        dec = float(rng.uniform(0.035, 0.11))
        shard = m * (np.sin(2.0 * np.pi * f1 * dt) + 0.65 * np.sin(2.0 * np.pi * f2 * dt)) * np.exp(-dt / dec)
        pan = float(rng.uniform(-0.85, 0.85))
        left += 0.13 * shard * (0.65 - 0.45 * pan)
        right += 0.13 * shard * (0.65 + 0.45 * pan)

    return _soft_sat(np.stack([left, right], axis=1), 1.65)


def _synth_rank_stamp() -> np.ndarray:
    n = int(0.44 * SR)
    t = np.arange(n, dtype=np.float64) / SR
    rng = _rng("sfx_rank_stamp")
    # Heavy arcade metallic stamp slam + anvil harmonic clang
    slam = np.sin(_sweep_phase(175.0, 48.0, 0.055, t)) * np.exp(-t / 0.14)
    anvil_l = (
        0.55 * np.sin(2.0 * np.pi * 1174.66 * t) * np.exp(-t / 0.11)
        + 0.40 * np.sin(2.0 * np.pi * 1845.0 * t) * np.exp(-t / 0.075)
        + 0.30 * np.sin(2.0 * np.pi * 2960.0 * t) * np.exp(-t / 0.045)
    )
    anvil_r = (
        0.55 * np.sin(2.0 * np.pi * 1181.0 * t) * np.exp(-t / 0.11)
        + 0.40 * np.sin(2.0 * np.pi * 1858.0 * t) * np.exp(-t / 0.075)
        + 0.30 * np.sin(2.0 * np.pi * 2978.0 * t) * np.exp(-t / 0.045)
    )
    snap = _bp(rng.standard_normal(n), 2600.0, 10500.0, 2) * np.exp(-t / 0.018)
    left = 0.68 * slam + 0.42 * anvil_l + 0.36 * snap
    right = 0.68 * slam + 0.42 * anvil_r + 0.32 * snap
    return _soft_sat(np.stack([left, right], axis=1), 1.6)


def _synth_new_record() -> np.ndarray:
    notes = [
        (0.00, 1174.66, 0.56, 0.085),
        (0.055, 1479.98, 0.60, 0.095),
        (0.11, 1760.00, 0.64, 0.105),
        (0.17, 2349.32, 0.70, 0.115),
    ]
    return _synth_ui(notes, "sfx_new_record", stereo=True)


def _formant_syllable(
    dur_s: float,
    f0_start: float,
    f0_end: float,
    formants: tuple[tuple[float, float], tuple[float, float], tuple[float, float]],
    consonant_hz: float | None,
    rng: np.random.Generator,
) -> np.ndarray:
    """
    Synthesize one crisp retro-futuristic cyber-arcade vocal-formant / vocoder syllable
    using a harmonic glottal sawtooth source passed through 3 parallel resonant vocal-tract formants.
    """
    n = int(dur_s * SR)
    t = np.arange(n, dtype=np.float64) / SR
    phase = 2.0 * np.pi * (f0_start * t + 0.5 * (f0_end - f0_start) * t * t / max(dur_s, 1e-4))
    # Bright glottal pulse-like source (sawtooth + subtle octave cyber edge)
    src = 0.72 * signal.sawtooth(phase) + 0.28 * signal.sawtooth(2.0 * phase + 0.3)
    # Natural vocal amplitude contour
    env = np.minimum(1.0, t / 0.014) * np.minimum(1.0, (dur_s - t) / 0.030) * np.exp(-t / (dur_s * 1.15))

    voiced = np.zeros(n, dtype=np.float64)
    for (f_center, bw), gain in zip(formants, (1.0, 0.72, 0.42)):
        lo = max(90.0, f_center - 0.5 * bw)
        hi = min(0.46 * SR, f_center + 0.5 * bw)
        voiced += gain * _bp(src, lo, hi, order=2)

    out = voiced * env
    if consonant_hz is not None:
        cons = _bp(rng.standard_normal(n), consonant_hz * 0.72, consonant_hz * 1.38, order=2) * np.exp(-t / 0.022)
        out += 0.36 * cons
    return out


def _synth_announcer(
    syllables: list[tuple[float, float, float, float, tuple[tuple[float, float], tuple[float, float], tuple[float, float]], float | None]],
    total_s: float,
    seed: str,
) -> np.ndarray:
    """
    Build a crisp, intelligible cyber-vocoder announcer callout cue (used as offline fallback
    when ELEVENLABS_API_KEY is unset).
    """
    n = int(total_s * SR)
    acc = np.zeros(n, dtype=np.float64)
    rng = _rng(seed)
    for at_s, dur_s, f0_a, f0_b, formants, cons_hz in syllables:
        seg = _formant_syllable(dur_s, f0_a, f0_b, formants, cons_hz, rng)
        i0 = int(round(at_s * SR))
        i1 = min(n, i0 + seg.shape[0])
        if i1 > i0:
            acc[i0:i1] += seg[: i1 - i0]
    # Subtle radio/arcade presence boost (1.8-4.5 kHz) + tight compression saturation
    presence = _bp(acc, 1800.0, 4800.0, 2)
    return _soft_sat(acc + 0.35 * presence, 1.55)


PROCEDURAL_BUILDERS: dict[str, Callable[[], np.ndarray]] = {
    "hit_arcade": _synth_hit_arcade,
    "hit_cyber": _synth_hit_cyber,
    "hit_mechanical": _synth_hit_mechanical,
    "hit_crystal": _synth_hit_crystal,
    "hit_drum": _synth_hit_drum,
    "ui_move": lambda: _synth_ui([(0.0, D6, 0.50, 0.014)], "ui_move"),
    "ui_up": lambda: _synth_ui([(0.0, E6, 0.50, 0.020)], "ui_up"),
    "ui_down": lambda: _synth_ui([(0.0, A5, 0.50, 0.020)], "ui_down"),
    "ui_confirm": lambda: _synth_ui([(0.0, A5, 0.55, 0.030), (0.070, E6, 0.60, 0.055)], "ui_confirm"),
    "ui_open": lambda: _synth_ui([(0.0, B5, 0.42, 0.030), (0.055, D6, 0.45, 0.045)], "ui_open"),
    "ui_back": lambda: _synth_ui([(0.0, B5, 0.50, 0.030), (0.070, E5, 0.50, 0.055)], "ui_back"),
    "ui_start": lambda: _synth_ui(
        [(0.0, D5, 0.42, 0.050), (0.060, A5, 0.42, 0.050), (0.120, D6, 0.46, 0.060), (0.180, A6, 0.50, 0.130)],
        "ui_start",
        stereo=True,
    ),
    "sfx_fever_start": _synth_fever_start,
    "sfx_milestone": _synth_milestone,
    "sfx_fx_engage": _synth_fx_engage,
    "sfx_fx_release": _synth_fx_release,
    "sfx_clear": _synth_clear,
    "sfx_fullcombo": _synth_fullcombo,
    "sfx_allperfect": _synth_allperfect,
    "sfx_crash": _synth_crash,
    "sfx_rank_stamp": _synth_rank_stamp,
    "sfx_new_record": _synth_new_record,
    # Energetic arcade vocoder callouts (syllable formants modeled on English vowels: /E/-/i/, /i/-/3r/, etc.)
    "vo_ready": lambda: _synth_announcer(
        [
            (0.00, 0.16, 175.0, 215.0, ((530.0, 120.0), (1840.0, 200.0), (2480.0, 260.0)), 2200.0),
            (0.15, 0.24, 225.0, 285.0, ((280.0, 90.0), (2290.0, 210.0), (3010.0, 280.0)), 3400.0),
        ],
        0.48,
        "vo_ready",
    ),
    "vo_fever": lambda: _synth_announcer(
        [
            (0.00, 0.20, 210.0, 275.0, ((290.0, 95.0), (2320.0, 220.0), (3050.0, 300.0)), 5200.0),
            (0.18, 0.28, 265.0, 225.0, ((490.0, 130.0), (1350.0, 190.0), (1690.0, 240.0)), 2800.0),
        ],
        0.54,
        "vo_fever",
    ),
    "vo_fullcombo": lambda: _synth_announcer(
        [
            (0.00, 0.16, 185.0, 220.0, ((440.0, 110.0), (1020.0, 160.0), (2240.0, 240.0)), 5000.0),
            (0.16, 0.18, 220.0, 265.0, ((640.0, 130.0), (1190.0, 180.0), (2390.0, 260.0)), 3200.0),
            (0.33, 0.30, 270.0, 310.0, ((500.0, 120.0), (920.0, 160.0), (2400.0, 260.0)), 2600.0),
        ],
        0.72,
        "vo_fullcombo",
    ),
    "vo_allperfect": lambda: _synth_announcer(
        [
            (0.00, 0.18, 195.0, 235.0, ((570.0, 125.0), (840.0, 150.0), (2410.0, 250.0)), 2200.0),
            (0.18, 0.20, 240.0, 285.0, ((490.0, 120.0), (1350.0, 180.0), (1690.0, 230.0)), 3600.0),
            (0.37, 0.30, 290.0, 330.0, ((400.0, 110.0), (1990.0, 210.0), (2550.0, 270.0)), 4400.0),
        ],
        0.76,
        "vo_allperfect",
    ),
    "vo_clear": lambda: _synth_announcer(
        [
            (0.00, 0.18, 175.0, 210.0, ((660.0, 130.0), (1720.0, 200.0), (2410.0, 260.0)), 4200.0),
            (0.18, 0.32, 220.0, 275.0, ((300.0, 95.0), (2250.0, 220.0), (2960.0, 290.0)), 3500.0),
        ],
        0.58,
        "vo_clear",
    ),
    "vo_crash": lambda: _synth_announcer(
        [
            (0.00, 0.18, 155.0, 130.0, ((660.0, 140.0), (1720.0, 220.0), (2410.0, 280.0)), 3900.0),
            (0.17, 0.38, 135.0, 88.0, ((680.0, 150.0), (1680.0, 230.0), (2350.0, 290.0)), 4800.0),
        ],
        0.64,
        "vo_crash",
    ),
}


# ---------------------------------------------------------------------------
# ElevenLabs API Backend (SFX + TTS, xi-api-key header only)
# ---------------------------------------------------------------------------


def _decode_audio_bytes(raw: bytes, target_sr: int = SR) -> np.ndarray:
    """Decode WAV/MP3/OGG bytes to float64 numpy array at target_sr."""
    try:
        data, sr = sf.read(io.BytesIO(raw), dtype="float64", always_2d=True)
    except Exception:
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            raise RuntimeError("ffmpeg is required to decode non-WAV ElevenLabs responses")
        proc = subprocess.run(
            [ffmpeg, "-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-f", "wav", "-acodec", "pcm_s16le", "-ar", str(target_sr), "pipe:1"],
            input=raw,
            capture_output=True,
            check=True,
        )
        data, sr = sf.read(io.BytesIO(proc.stdout), dtype="float64", always_2d=True)
    if sr != target_sr:
        gcd = math.gcd(sr, target_sr)
        data = signal.resample_poly(data, target_sr // gcd, sr // gcd, axis=0)
    return data


def fetch_elevenlabs_cue(spec: CueSpec, api_key: str, voice_id: str) -> np.ndarray:
    """Call ElevenLabs Sound Effects API (or TTS API for voice cues) using xi-api-key header."""
    if spec.category == "voice" and spec.tts_text:
        url = ELEVENLABS_TTS_URL.format(voice_id=voice_id)
        payload = {
            "text": spec.tts_text,
            "model_id": os.environ.get("ELEVENLABS_TTS_MODEL", "eleven_turbo_v2_5"),
            "voice_settings": {"stability": 0.45, "similarity_boost": 0.80, "style": 0.65, "use_speaker_boost": True},
        }
    else:
        url = ELEVENLABS_SFX_URL
        payload = {
            "text": spec.prompt,
            "duration_seconds": max(0.5, min(5.0, spec.duration_s)),
            "prompt_influence": spec.prompt_influence,
        }

    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "xi-api-key": api_key,
            "Content-Type": "application/json",
            "Accept": "audio/mpeg",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            raw = resp.read()
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")[:300]
        raise RuntimeError(f"ElevenLabs API error {exc.code} for {spec.cue_id}: {body}") from exc
    return _decode_audio_bytes(raw, SR)


def synthesize_cue(spec: CueSpec, backend: Literal["procedural", "elevenlabs"], api_key: str = "", voice_id: str = DEFAULT_VOICE_ID) -> np.ndarray:
    if backend == "elevenlabs":
        return fetch_elevenlabs_cue(spec, api_key=api_key, voice_id=voice_id)
    return PROCEDURAL_BUILDERS[spec.cue_id]()


def build_all(
    out_dir: Path,
    backend: Literal["procedural", "elevenlabs"],
    only: set[str] | None = None,
    api_key: str = "",
    voice_id: str = DEFAULT_VOICE_ID,
) -> dict[str, object]:
    out_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = out_dir / "manifest.json"
    existing_cues: dict[str, dict[str, object]] = {}
    if manifest_path.exists() and only:
        try:
            existing_cues = json.loads(manifest_path.read_text(encoding="utf-8")).get("cues", {})
        except Exception:
            existing_cues = {}

    cues_meta: dict[str, dict[str, object]] = dict(existing_cues)
    selected = [c for c in CUES if not only or c.cue_id in only]
    if not selected:
        raise ValueError("No matching cue IDs selected")

    for spec in selected:
        raw = synthesize_cue(spec, backend=backend, api_key=api_key, voice_id=voice_id)
        mastered, metrics = master_cue(raw, category=spec.category, channels=spec.channels, sr=SR)
        out_file = out_dir / f"{spec.cue_id}.wav"
        data_out = mastered[:, 0] if spec.channels == 1 else mastered
        sf.write(str(out_file), data_out, SR, subtype="PCM_16", format="WAV")
        sha = hashlib.sha256(out_file.read_bytes()).hexdigest()[:16]
        cues_meta[spec.cue_id] = {
            "file": out_file.name,
            "category": spec.category,
            "channels": spec.channels,
            "source": backend,
            "targetLufs": TARGET_LUFS[spec.category],
            "sha256": sha,
            "bytes": out_file.stat().st_size,
            **metrics,
        }

    manifest = {
        "version": 1,
        "sampleRate": SR,
        "truePeakCeilingDb": TRUE_PEAK_CEILING_DB,
        "defaultSource": backend,
        "cues": {k: cues_meta[k] for k in sorted(cues_meta)},
    }
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return manifest


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Generate & master Phase 6 rhythm game SFX and announcer voices.")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--procedural", action="store_true", help="Force deterministic commercial procedural synthesis")
    mode.add_argument("--elevenlabs", action="store_true", help="Require ELEVENLABS_API_KEY and call ElevenLabs API")
    parser.add_argument("--only", type=str, default="", help="Comma-separated cue IDs to regenerate")
    parser.add_argument(
        "--out",
        type=Path,
        default=Path(__file__).resolve().parents[2] / "client" / "public" / "sfx",
        help="Output directory for mastered WAV files and manifest.json",
    )
    args = parser.parse_args(argv)

    api_key = os.environ.get("ELEVENLABS_API_KEY", "").strip()
    voice_id = os.environ.get("ELEVENLABS_VOICE_ID", DEFAULT_VOICE_ID).strip() or DEFAULT_VOICE_ID

    if args.elevenlabs:
        if not api_key:
            print("ERROR: --elevenlabs requested but ELEVENLABS_API_KEY is not set.", file=sys.stderr)
            return 2
        backend: Literal["procedural", "elevenlabs"] = "elevenlabs"
    elif args.procedural:
        backend = "procedural"
    else:
        backend = "elevenlabs" if api_key else "procedural"

    only = {s.strip() for s in args.only.split(",") if s.strip()} if args.only else None
    manifest = build_all(args.out, backend=backend, only=only, api_key=api_key, voice_id=voice_id)
    cues = manifest["cues"]
    total_kb = sum(int(m["bytes"]) for m in cues.values()) / 1024.0  # type: ignore[union-attr]
    print(f"Generated {len(cues)} mastered SFX cues ({backend}) -> {args.out} ({total_kb:.1f} KB total)")
    for cid, meta in cues.items():  # type: ignore[union-attr]
        print(
            f"  {cid:16s} {meta['category']:5s} {meta['channels']}ch "
            f"dur={meta['durationMs']:6.1f}ms atk={meta['attackMs']:5.2f}ms "
            f"lufs={meta['lufs']:6.2f} peak={meta['peakDbfs']:5.2f}dBFS ({meta['bytes']/1024:.1f}KB)"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
