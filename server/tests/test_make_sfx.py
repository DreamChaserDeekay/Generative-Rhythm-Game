"""Unit and asset-integrity tests for scripts/assets/make_sfx.py (Phase 6)."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import re
from pathlib import Path

import numpy as np
import soundfile as sf

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT_PATH = REPO_ROOT / "scripts" / "assets" / "make_sfx.py"
SFX_DIR = REPO_ROOT / "client" / "public" / "sfx"


def _load_make_sfx():
    spec = importlib.util.spec_from_file_location("make_sfx", SCRIPT_PATH)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    import sys

    sys.modules["make_sfx"] = mod
    spec.loader.exec_module(mod)
    return mod


def test_trim_attack_zero_ms_removes_leading_silence():
    mod = _load_make_sfx()
    sr = mod.SR
    lead_zeros = np.zeros(int(0.125 * sr), dtype=np.float64)
    t = np.arange(int(0.06 * sr), dtype=np.float64) / sr
    pulse = np.sin(2.0 * np.pi * 1200.0 * t) * np.exp(-t / 0.012)
    tail_zeros = np.zeros(int(0.10 * sr), dtype=np.float64)
    raw = np.concatenate([lead_zeros, pulse, tail_zeros])

    trimmed, attack_ms = mod.trim_attack_zero_ms(raw, sr=sr, threshold_db=-34.0, lead_in_ms=0.25)
    assert attack_ms < 1.0, f"expected 0ms attack trim (<1ms), got {attack_ms:.3f}ms"
    assert trimmed.shape[0] < int(0.09 * sr), "leading & trailing silence should be removed"
    assert abs(float(trimmed[-1, 0])) == 0.0, "trimmed cue must end at exact 0.0 (no click)"


def test_lufs_normalization_and_true_peak_ceiling():
    mod = _load_make_sfx()
    sr = mod.SR
    t = np.arange(int(0.6 * sr), dtype=np.float64) / sr
    # Quiet sine + harmonic tone -> should normalize cleanly to target LUFS
    quiet = 0.05 * (np.sin(2.0 * np.pi * 880.0 * t) + 0.3 * np.sin(2.0 * np.pi * 1760.0 * t))
    norm = mod.normalize_lufs(quiet, target_lufs=-14.0, sr=sr)
    measured = mod.measure_lufs(norm, sr=sr)
    assert abs(measured - (-14.0)) <= 0.5, f"expected -14.0 LUFS ±0.5, got {measured:.2f}"
    assert float(np.max(np.abs(norm))) <= mod.TRUE_PEAK_CEILING + 1e-4

    # Extremely hot impulse -> ceiling limiter must strictly prevent clipping (> -1 dBTP)
    hot = 4.5 * np.sin(2.0 * np.pi * 1000.0 * t)
    limited = mod.apply_true_peak_ceiling(hot)
    assert float(np.max(np.abs(limited))) <= mod.TRUE_PEAK_CEILING + 1e-4


def test_script_has_no_hardcoded_api_keys_and_uses_header():
    src = SCRIPT_PATH.read_text(encoding="utf-8")
    assert not re.search(r"sk_[a-fA-F0-9]{20,}", src), "hardcoded ElevenLabs API key detected"
    assert "xi-api-key" in src
    assert "?api_key=" not in src and "?key=" not in src
    assert 'os.environ.get("ELEVENLABS_API_KEY"' in src


def test_elevenlabs_flag_fails_cleanly_without_env_key(monkeypatch, tmp_path):
    mod = _load_make_sfx()
    monkeypatch.delenv("ELEVENLABS_API_KEY", raising=False)
    rc = mod.main(["--elevenlabs", "--out", str(tmp_path)])
    assert rc == 2


def test_public_sfx_manifest_and_wav_integrity():
    mod = _load_make_sfx()
    manifest_path = SFX_DIR / "manifest.json"
    assert manifest_path.exists(), "client/public/sfx/manifest.json must exist"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    assert manifest["sampleRate"] == 48_000
    assert manifest["truePeakCeilingDb"] == -1.2

    cues = manifest["cues"]
    expected_ids = {c.cue_id for c in mod.CUES}
    assert set(cues.keys()) == expected_ids

    hit_waveforms: dict[str, np.ndarray] = {}
    for spec in mod.CUES:
        meta = cues[spec.cue_id]
        wav_path = SFX_DIR / meta["file"]
        assert wav_path.exists(), f"missing {wav_path}"
        assert hashlib.sha256(wav_path.read_bytes()).hexdigest()[:16] == meta["sha256"]

        data, sr = sf.read(str(wav_path), dtype="float64", always_2d=True)
        assert sr == 48_000
        assert data.shape[1] == spec.channels
        peak = float(np.max(np.abs(data)))
        assert 0.15 < peak <= 0.88, f"{spec.cue_id} peak out of range: {peak}"
        assert meta["peakDbfs"] <= -1.2
        assert meta["attackMs"] < (1.0 if spec.category == "hit" else 2.0), f"{spec.cue_id} attack too slow: {meta['attackMs']}ms"
        assert abs(meta["lufs"] - mod.TARGET_LUFS[spec.category]) <= 0.6, f"{spec.cue_id} LUFS drift: {meta['lufs']}"
        if spec.category == "hit":
            hit_waveforms[spec.cue_id] = data[:, 0]

    # All 5 hit packs must be acoustically distinct (pairwise normalized correlation < 0.75)
    ids = sorted(hit_waveforms.keys())
    for i in range(len(ids)):
        for j in range(i + 1, len(ids)):
            a, b = hit_waveforms[ids[i]], hit_waveforms[ids[j]]
            n = min(len(a), len(b))
            corr = abs(float(np.corrcoef(a[:n], b[:n])[0, 1]))
            assert corr < 0.75, f"hit packs {ids[i]} and {ids[j]} too similar (r={corr:.3f})"
