"""Compare separated audio to aligned isolated recordings (docs/STEM_SEPARATION.md).

    python scripts/stem_quality.py reference/ clean/ [demucs/ ...]

Each directory contains stereo bass, drums, other and vocals as .wav or .flac,
optionally also guitar and piano. A four-track reference folds both extras into
other. 'other' in a six-track directory must exclude the two extras.
"""

from __future__ import annotations

import argparse
import json
from contextlib import ExitStack
from pathlib import Path

import numpy as np
import soundfile as sf

FOUR = ("bass", "drums", "other", "vocals")
SIX = FOUR + ("guitar", "piano")


def _files(folder: Path) -> dict[str, Path]:
    found = {}
    for track in SIX:
        paths = [folder / (track + ext) for ext in (".wav", ".flac")]
        matches = [path for path in paths if path.is_file()]
        if len(matches) > 1:
            raise ValueError(f"{folder}: duplicate {track} files")
        if matches:
            found[track] = matches[0]
    if tuple(found) not in (FOUR, SIX):
        raise ValueError(f"{folder}: expected four or six tracks, found {list(found)}")
    return found


def _db(numerator: float, denominator: float) -> float:
    return float(10 * np.log10(np.clip(numerator / max(denominator, 1e-30), 1e-12, 1e12)))


def measure(reference: Path, estimate: Path) -> dict:
    """Unscaled, time-domain SDR and leakage while the target is silent.

    No gain alignment or offset search. A perfectly summing, equally divided
    mix must still score poorly against the isolated instruments.
    """
    originals, outputs = _files(reference), _files(estimate)
    if len(originals) > len(outputs):
        raise ValueError("A six-track reference requires six isolated predictions")
    with ExitStack() as stack:
        def open_set(paths: dict[str, Path]) -> list[sf.SoundFile]:
            return [stack.enter_context(sf.SoundFile(path)) for path in paths.values()]

        ref, pred = open_set(originals), open_set(outputs)
        sr, frames = ref[0].samplerate, len(ref[0])
        if not frames or not all(f.channels == 2 and len(f) == frames and f.samplerate == sr for f in ref + pred):
            raise ValueError("Expected stereo recordings of identical, nonzero duration and sample rate")
        # 100 ms windows. The last partial block contributes to SDR only.
        window = max(1, round(sr / 10))
        power, error, spill, backing = np.zeros((4, len(ref)))
        peak = 0.0
        for i in range(0, frames, 10 * window):
            n = min(frames - i, 10 * window)
            a = np.stack([f.read(n) for f in ref])
            b = np.stack([f.read(n) for f in pred])
            if not np.isfinite(a).all() or not np.isfinite(b).all():
                raise ValueError("Non-finite audio")
            if len(ref) < len(pred):
                b[2] += b[4] + b[5]
                b = b[:4]
            power += np.sum(a**2, axis=(1, 2))
            error += np.sum((a - b) ** 2, axis=(1, 2))
            mix = a.sum(axis=0)
            peak = max(peak, float(np.max(np.abs(mix - b.sum(axis=0)))))
            whole = n // window * window
            if whole:
                def rms2(data: np.ndarray) -> np.ndarray:
                    return np.mean(data[:, :whole].reshape(len(data), -1, window * 2) ** 2, axis=2)

                mix_energy = rms2(mix[None])
                quiet = (rms2(a) <= 1e-8) & (mix_energy >= 1e-4)
                spill += np.sum(quiet * rms2(b), axis=1)
                backing += np.sum(quiet * mix_energy, axis=1)
    # Do not grade SDR on effectively absent references (< -68 dBFS).
    sdr = {k: _db(p, e) if p / (frames * 2) >= 10 ** -6.8 else None
           for k, p, e in zip(originals, power, error, strict=True)}
    leakage = {k: _db(p, x) if x else None for k, p, x in zip(originals, spill, backing, strict=True)}
    active = [s for s in sdr.values() if s is not None]
    return {"sdrDb": sdr, "meanSdrDb": float(np.mean(active)) if active else None,
            "quietLeakDb": leakage, "sumPeakError": peak}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path)
    parser.add_argument("estimates", nargs="+", type=Path)
    args = parser.parse_args()
    print(json.dumps({str(d): measure(args.reference, d) for d in args.estimates}, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
