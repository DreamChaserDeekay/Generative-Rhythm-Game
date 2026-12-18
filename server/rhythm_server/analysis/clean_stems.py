"""Disjoint, sample-aligned keysound tracks. The analysis backend's four
stem shares and the chart's note sources remain unchanged.
"""

from __future__ import annotations

from collections.abc import Callable
from contextlib import ExitStack
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import istft, resample_poly, stft

from ..config import SAMPLE_RATE

# Checkpoint order. 'other' here never includes guitar or piano a second time.
TRACKS = ("bass", "drums", "other", "vocals", "guitar", "piano")
DRUMS = TRACKS.index("drums")
HOP_MS = 20
HOP = SAMPLE_RATE * HOP_MS // 1000
GUARD = 19600
SHIFT = 9111  # not a multiple of the model's 512-sample STFT hop
Predict = Callable[[np.ndarray], np.ndarray]


def reconcile(estimates: np.ndarray, mixture: np.ndarray) -> np.ndarray:
    """Distribute the small reconstruction error by power per time/frequency bin.

    Use one weight for both channels to preserve stereo imaging. Assigning
    every error to 'other' puts vocal and percussion transients back in it.
    """
    opts = dict(nperseg=2048, noverlap=1536)
    size = len(mixture)
    if estimates.shape != (len(TRACKS), size, 2) or not np.isfinite(estimates).all():
        raise ValueError("분리된 트랙에 유효하지 않은 샘플이 있습니다.")
    # A failed model returning silence would otherwise spread the mix
    # equally across all six tracks during the reconstruction step.
    if not estimates.any() and np.max(np.abs(mixture)) > 1e-4:
        raise ValueError("소리가 있는 구간에서 모든 트랙이 무음으로 분리됐습니다.")

    # For tiny clips scipy would silently reduce nperseg below noverlap.
    def spectrum(x: np.ndarray) -> np.ndarray:
        y = x.swapaxes(-1, -2)
        if size < 2048:
            y = np.pad(y, [(0, 0)] * (y.ndim - 1) + [(0, 2048 - size)])
        return stft(y, **opts)[2]

    parts = spectrum(estimates)
    residual = spectrum(mixture) - parts.sum(axis=0)
    energy = (np.abs(parts) ** 2).sum(axis=1)
    energy += 1e-17
    energy /= energy.sum(axis=0)
    parts += energy[:, None] * residual
    out = istft(parts, **opts)[1][..., :size].swapaxes(-1, -2)
    return _fit_pcm(out, mixture)


def _fit_pcm(out: np.ndarray, mixture: np.ndarray) -> np.ndarray:
    if not np.isfinite(out).all():
        raise ValueError("분리된 트랙에 유효하지 않은 샘플이 있습니다.")
    # Correct FFT round-off and rare overshoots before PCM24 encoding.
    # Move overflow only to cancelling voices, never to a silent instrument.
    ceiling = 1 - 2 ** -23
    np.clip(out, -1.0, ceiling, out=out)
    error = mixture - out.sum(axis=0)
    opposite = np.maximum(-np.sign(error) * out, 0)
    denom = opposite.sum(axis=0)
    # For a valid mix the sum of cancelling voices covers any clipped peak.
    out += opposite * (error / np.maximum(denom, np.abs(error) + 1e-12))
    return out


def _ensemble(raw: np.ndarray, predict: Predict, half_done: Callable[[], None]) -> np.ndarray:
    """Two independent views of the same passage, aligned before averaging."""
    direct = predict(raw[SHIFT:])[:, GUARD:-GUARD].copy()
    half_done()
    flipped = predict(-raw[:, ::-1])[:, GUARD + SHIFT:-GUARD, ::-1]
    direct -= flipped
    direct *= 0.5
    return reconcile(direct, raw[GUARD + SHIFT:-GUARD])


def _check_drum_spill(parts: np.ndarray, mix: np.ndarray, predict: Predict) -> np.ndarray:
    """Check for bass or pitched accompaniment swallowed by a loud kit.

    Change the pitch and transient spacing together, then undo the rate
    change. Keep the original drums (including the top octave) except for
    the sound that actually moves to a previously missing instrument.
    """
    if len(mix) < 2 * SAMPLE_RATE:
        return parts
    power = np.sum(parts * parts, axis=(1, 2), dtype=np.float64)
    total = power.sum()
    if total < mix.size * 1e-6 or power[DRUMS] < (2 / 3) * total:
        return parts

    faster = resample_poly(mix, 4, 5, axis=0)
    padded = np.pad(faster, ((GUARD, GUARD), (0, 0)), mode="reflect")
    gain = min(4.0, 0.9 / max(float(np.max(np.abs(padded))), 1e-6))
    check = predict(padded * gain)[:, GUARD:-GUARD] / gain
    candidate = resample_poly(check, 5, 4, axis=1)[:, :len(mix)]
    if candidate.shape != parts.shape or not np.isfinite(candidate).all():
        return parts

    # An isolated cymbal, a quiet tail or small differences between passes
    # must not create a new voice. Require sustained evidence in 100 ms bins,
    # a 6 dB gain and a substantial transfer out of the drum track.
    def bins(data: np.ndarray) -> np.ndarray:
        width = SAMPLE_RATE // 10
        frames = len(mix) // width
        values = data[:, :frames * width].reshape(len(data), frames, width * 2)
        return np.mean(values * values, axis=-1)

    alt = np.sum(candidate * candidate, axis=(1, 2), dtype=np.float64)
    if power[DRUMS] - alt[DRUMS] < 0.03 * total:
        return parts
    a, b = bins(parts), bins(candidate)
    sustained = np.mean((b > 2 * a) & (b > 0.001 * b.sum(axis=0)), axis=1) >= 0.1
    recover = sustained & (alt > 4 * power) & (alt > 0.001 * total)
    recover[DRUMS] = False
    if (alt - power)[recover].sum() < 0.03 * total:
        return parts
    parts[DRUMS] -= (candidate[recover] - parts[recover]).sum(axis=0)
    parts[recover] = candidate[recover]
    return _fit_pcm(parts, mix)


def _melody_energy(parts: np.ndarray) -> np.ndarray:
    # Keep short energy envelopes only, never six whole decoded tracks.
    voices = parts[[TRACKS.index(k) for k in ("other", "guitar", "piano")]]
    if len(voices[0]) % HOP:
        voices = np.pad(voices, ((0, 0), (0, -len(voices[0]) % HOP), (0, 0)))
    return np.mean(voices.reshape(3, -1, HOP * 2) ** 2, axis=2)


def melody_route(energy: np.ndarray) -> str:
    """One letter per 20 ms of audio. Route the old 'other' notes only.

    Prefer an attack over the tail of the preceding instrument and look
    slightly ahead so a note on the beat gets its own sound.
    """
    rms = np.sqrt(energy)
    before = np.pad(rms, ((0, 0), (2, 0)))[:, :-2]
    attack = np.maximum(0, rms - before)
    score = rms + 1.5 * attack
    ahead = np.pad(score, ((0, 0), (0, 3)))
    values = sum(w * ahead[:, i:i + score.shape[1]] for i, w in enumerate((1.0, 1.0, 0.65, 0.35)))
    return "".join("ogp"[k] for k in values.argmax(axis=0))


def render(
    source: Path, folder: Path, predict: Predict, chunk: int,
    progress: Callable[[float], None],
) -> dict:
    """Read, infer and write overlapping windows, bounding RAM by window size."""
    width = (chunk - 2 * GUARD - SHIFT) // HOP * HOP
    if width < 4 * HOP:
        raise ValueError("스템 분석 창이 너무 짧습니다.")
    overlap = width // (4 * HOP) * HOP
    step = width - overlap
    fade = np.sin(np.linspace(0, np.pi / 2, overlap, dtype=np.float32)) ** 2
    activity: list[np.ndarray] = []
    with ExitStack() as files:
        audio = files.enter_context(sf.SoundFile(source))
        if audio.samplerate != SAMPLE_RATE or audio.channels != 2 or not len(audio):
            raise ValueError("44.1kHz 스테레오 원본이 필요합니다.")
        outputs = [files.enter_context(sf.SoundFile(folder / f"{k}.flac", mode="w", samplerate=SAMPLE_RATE,
                                                    channels=2, subtype="PCM_24")) for k in TRACKS]
        tail = None
        size = len(audio)
        for start in range(0, size, step):
            end = min(start + width, size)
            lo, hi = start - GUARD - SHIFT, end + GUARD
            audio.seek(max(0, lo))
            pcm = audio.read(min(size, hi) - max(0, lo), dtype="float32")
            padded = np.pad(pcm, ((max(0, -lo), max(0, hi - size)), (0, 0)), mode="reflect")
            # Report both passes, including the first long window on CPU.
            count = step if end < size else end - start
            if padded.any():
                block = _ensemble(padded, predict, lambda: progress((start + 0.5 * count) / size))
                block = _check_drum_spill(block, padded[GUARD + SHIFT:-GUARD], predict)
            else:
                block = np.zeros((len(TRACKS), end - start, 2), dtype=np.float32)
            if tail is not None:
                block[:, :overlap] *= fade[:, None]
                block[:, :overlap] += tail * (1.0 - fade[:, None])
            tail = block[:, step:].copy() if end < size else None
            emitted = block[:, :step] if tail is not None else block
            for track, output in zip(emitted, outputs, strict=True):
                output.write(np.ascontiguousarray(track))
            activity.append(_melody_energy(emitted))
            progress((start + emitted.shape[1]) / size)
            if tail is None:
                break
    return {"frames": size, "names": list(TRACKS), "hopMs": HOP_MS,
            "melody": melody_route(np.concatenate(activity, axis=1))}
