"""Local acoustic evidence at proposed notes, including quiet beats the onset list can miss.

The two small logistic classifiers are fitted on generated, labelled mixtures by
scripts/fit_audio_evidence.py. Neither sees a chart, a difficulty, nor the analyzer's onset
timestamps or predictions. In particular, a missing entry in that list is not a negative label.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy.fft import rfft
from scipy.special import expit


@dataclass(frozen=True, slots=True)
class Evidence:
    attack: float
    midi: float | None
    lead: float
    percussion: bool = False


def _spectra(x: np.ndarray, sr: int, centers: tuple[int, ...], ms: int) -> tuple[np.ndarray, float]:
    """Hann-windowed magnitudes over a batch of centered mono snippets."""
    half = round(ms * sr / 2000)
    n = 2 * half
    size = 1 << (n - 1).bit_length()
    win = np.hanning(n).astype(np.float32) / half
    magnitudes = []
    for center in centers:
        start = x.shape[1] // 2 + round(center * sr / 1000) - half
        magnitudes.append(np.abs(rfft(x[:, start:start+n] * win, n=size)))
    return np.stack(magnitudes), size / sr


def features(x: np.ndarray, sr: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Attack features, candidate fundamental frequencies (MIDI), and lead features.

    x contains one row per time of interest, with at least 86 ms of context on each side.
    Use short windows for percussion. Compare longer windows to avoid mistaking a bass
    wave's phase, a held chord, or a cymbal's decay for a new melodic note.
    """
    short, scale = _spectra(x, sr, (-33, -17, -2, 12, 27), 18)
    eps = 1e-6
    attack = []
    for low, high in ((30, 260), (260, 1800), (1800, 5000), (5000, 10500)):
        mag = short[:, :, round(low * scale):round(high * scale)]
        power = np.sqrt(np.sum(mag ** 2, axis=2))
        db = np.log(power + eps)
        flux = np.maximum(0, mag[1:] - mag[:-1]).sum(axis=2)
        attack.extend((
            np.clip(db[2:].max(axis=0) - db[:2].mean(axis=0), -3, 4),
            np.clip(np.diff(db, axis=0)[1:].max(axis=0), -2, 4),
            np.log1p(flux[1:].max(axis=0) / (flux[0] + .005 * mag.sum(axis=2).max(axis=0) + eps)),
        ))

    (pre, early, late), scale = _spectra(x, sr, (-34, 26, 51), 64)
    peak = np.maximum(early, late)
    # An existing accompaniment can be louder than the new lead. Rank growing peaks,
    # then check fundamental strength, overtones, subharmonics and persistence.
    growth = np.maximum(0, peak - pre)
    prominence = growth + .18 * peak
    level = np.sqrt(np.sum(peak ** 2, axis=1, keepdims=True)) + eps
    attack.extend((
        np.linalg.norm(growth, axis=1) / level[:, 0],
        np.log(level[:, 0]),
        growth[:, round(145*scale):round(1600*scale)].max(axis=1) / level[:, 0],
    ))
    valid = (peak > np.roll(peak, 1, axis=1)) & (peak >= np.roll(peak, -1, axis=1))
    valid[:, :round(135 * scale)] = False
    valid[:, round(1600 * scale):] = False
    score = np.where(valid, prominence, 0)
    idx = np.argpartition(-score, 5, axis=1)[:, :6]
    row = np.arange(len(x))[:, None]
    idx = np.where(score[row, idx] > eps, idx, 1)
    # Sub-bin interpolation of the log magnitude around the strongest window.
    left = np.log(peak[row, idx-1] + eps)
    mid = np.log(peak[row, idx] + eps)
    right = np.log(peak[row, idx+1] + eps)
    freq = idx + np.clip(.5 * (right - left) / np.maximum(2*mid - left - right, eps), -.5, .5)
    midi = 69 + 12 * np.log2(freq / (440 * scale))
    amp = peak[row, idx] + eps
    rise = growth[row, idx]
    lead = [
        np.clip((midi - 66) / 12, -3, 3),
        np.abs(midi - 70) / 12,
        amp / level, rise / level, rise / amp,
        np.minimum(early[row, idx], late[row, idx]) / amp,
        np.log1p(amp / (pre[row, idx] + level * .015)),
    ]
    for ratio in (.5, 2, 3, 4, 5):
        band = np.clip(np.rint(freq * ratio).astype(int), 1, peak.shape[1] - 2)
        over = np.maximum.reduce([peak[row, band + d] for d in (-1, 0, 1)])
        new = np.maximum.reduce([growth[row, band + d] for d in (-1, 0, 1)])
        lead.extend((np.minimum(1, over / amp), np.minimum(1, new / amp)))
    # How much stronger is the most prominent growing tone above/below this
    # candidate? It is common for the first bass partial to outrank the lead.
    strength = prominence[row, idx]
    neighbors = midi[:, None, :] - midi[:, :, None]
    for adjacent in (neighbors > 3, neighbors < -3):
        other = np.where(adjacent, strength[:, None, :], 0).max(axis=2)
        lead.extend((other / level, other / (other + amp)))
    lead.append(np.log(level) + np.zeros_like(amp))
    return np.stack(attack, axis=1), midi, np.stack(lead, axis=2)


def _scores(x: np.ndarray, weights: tuple[float, ...]) -> np.ndarray:
    return expit(np.sum(x * np.asarray(weights[1:]), axis=-1) + weights[0])


def _high_transients(samples: np.ndarray, sr: int) -> np.ndarray:
    """Protect brief hats over louder drums before downsampling for pitch.

    A third difference suppresses low frequency energy. A rise within 12 ms
    of the proposed hit is enough to veto merging it into a chord.
    """
    hop = round(.006 * sr)
    mid = samples.shape[1] // 2
    high = np.diff(samples[:, mid-4*hop:mid+3*hop+3], n=3, axis=1)
    bins = np.mean(high.reshape(len(high), 7, hop) ** 2, axis=2)
    # A second quiet hat over a cymbal tail can rise by just 2 dB. Only use
    # this lower threshold for the bin beginning right at the proposed hit.
    centered = bins[:, 4] > .75 * (bins[:, 2] + bins[:, 3]) + 1e-6
    return centered | (bins[:, 2:] > .95 * (bins[:, :-2] + bins[:, 1:-1]) + 1e-6).any(axis=1)


def listen(pcm: np.ndarray, sr: int, times_ms: list[float]) -> dict[float, Evidence]:
    """Read the decoded waveform once, in small bounded batches. No model or FFT cache."""
    from .audio_coefficients import ATTACK, LEAD

    if sr < 16000 or not len(pcm) or not times_ms:
        return {}
    radius = round(.088 * sr)
    offsets = np.arange(-radius, radius)
    out = {}
    for start in range(0, len(times_ms), 96):
        times = times_ms[start:start+96]
        indices = np.rint(np.asarray(times) * (.001 * sr)).astype(int)[:, None] + offsets
        samples = pcm[np.clip(indices, 0, len(pcm) - 1)].astype(np.float32, copy=False)
        if samples.ndim == 3:
            mono = samples.mean(axis=2)
            # A wide, phase-inverted stereo recording can cancel when averaged.
            weak = np.mean(mono**2, axis=1) < .05 * np.mean(samples[:, :, 0]**2, axis=1)
            mono[weak] = samples[weak, :, 0]
            samples = mono
        percussion = _high_transients(samples, sr)
        # Two-sample box filter at the canonical rate preserves the lead band.
        if sr == 44100:
            samples = .5 * (samples[:, ::2] + samples[:, 1::2])
        attack_x, midi, lead_x = features(samples, sr // 2 if sr == 44100 else sr)
        attack = _scores(attack_x, ATTACK)
        scores = _scores(lead_x, LEAD)
        scores[(midi < 48) | (midi > 103)] = 0
        best = scores.argmax(axis=1)
        for i, t in enumerate(times):
            j = best[i]
            conf = round(float(scores[i, j]), 3)
            out[t] = Evidence(round(float(attack[i]), 3), round(float(midi[i, j]), 1) if conf else None,
                              conf, bool(percussion[i]))
    return out
