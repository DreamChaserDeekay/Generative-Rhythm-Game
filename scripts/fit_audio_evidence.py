"""Fit the optional chart alignment classifiers using only generated waveforms.

Run from the project root with the server environment. An explicit --out is
required so a local experiment cannot accidentally replace the shipped fit.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import numpy as np
from scipy.optimize import minimize
from scipy.special import expit

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
from rhythm_server.mapper.audio_evidence import features  # noqa: E402

SR = 22050
BATCH = 96


def mixtures(rng: np.random.Generator) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """A mixture can include backing chords, earlier hits and an independent leading voice."""
    n = round(.088 * SR)
    t = np.arange(-n, n, dtype=np.float32)[None, :] / SR
    shape = (BATCH, 1)

    def uniform(lo: float, hi: float) -> np.ndarray:
        return rng.uniform(lo, hi, size=shape).astype(np.float32)

    def flag(prob: float) -> np.ndarray:
        return rng.random(shape) < prob

    def pitched(start, pitch, amplitude, attack):
        dt = np.maximum(0, t - start)
        env = np.minimum(1, dt / attack) * np.exp(-dt / uniform(.07, .85))
        freq = 440 * 2 ** ((pitch - 69) / 12)
        phase = 2 * np.pi * dt * freq + uniform(0, .32) * np.sin(2*np.pi*dt*uniform(3, 8))
        tone = np.sin(phase + uniform(-np.pi, np.pi))
        decay = uniform(.7, 2.4)
        for k in (2, 3, 4, 5, 6):
            tone += np.sin(k*phase + uniform(-np.pi, np.pi)) * uniform(0, 1.4) / k**decay
        return amplitude * env * tone

    def drum(start):
        dt = t - start
        high = rng.standard_normal(dt.shape, dtype=np.float32)
        high[:, 1:] -= uniform(.05, .98) * high[:, :-1]
        click = high * np.exp(-np.abs(dt) / uniform(.006, .09))
        body = np.sin(2*np.pi * dt * (uniform(40, 205) + 90 * np.exp(-np.abs(dt) / .02)))
        return (dt >= 0) * (click * uniform(.015, .19) + body * uniform(0, .38) * np.exp(-np.abs(dt) / .1))

    noise = rng.standard_normal((BATCH, 2*n), dtype=np.float32)
    pcm = noise * 10**uniform(-4.4, -1.6)
    root = uniform(40, 64)
    for interval in (0, 4, 7, 12):
        pcm += pitched(uniform(-.44, -.065), root + interval, uniform(.02, .18) * flag(.67), uniform(.004, .12))
    # A strong new sound outside the target window is not an attack here.
    pcm += pitched(uniform(-.24, -.042), uniform(46, 88), flag(.8)*uniform(.04, .32), uniform(.002, .04))
    pcm += drum(uniform(-.19, -.036)) * flag(.76)
    pcm += drum(uniform(.046, .09)) * flag(.35)
    present = flag(.62)
    melody = present & flag(.62)
    bass = present & flag(.48)
    percussion = present & (flag(.56) | ~(melody | bass))
    low = uniform(31, 56)
    # A busy bass part can reach the lower lead register. When both voices start
    # at once the target stays above that accompaniment.
    pitch = np.where(bass, np.maximum(low + uniform(7, 15), uniform(51, 93)), uniform(49, 93))
    pcm += pitched(uniform(-.012, .012), pitch, melody * uniform(.055, .34), uniform(.001, .042))
    pcm += pitched(uniform(-.012, .012), low, bass * uniform(.06, .49), uniform(.001, .022))
    pcm += drum(uniform(-.014, .014)) * percussion
    # A new pad, or a quiet repeated lead over the same ringing pitch.
    pcm += pitched(uniform(-.015, .015), root, flag(.24) * uniform(.02, .12), uniform(.04, .18))
    pcm += pitched(uniform(-.35, -.08), pitch, flag(.19) * uniform(.03, .20), uniform(.002, .04))
    lag = int(rng.integers(170, 720))
    pcm[:, lag:] += pcm[:, :-lag] * uniform(0, .27)
    pcm = np.tanh(pcm * uniform(.17, 2.4))
    return pcm.astype(np.float32), present[:, 0], np.where(melody, pitch, 0)[:, 0]


def dataset(seed: int, batches: int) -> tuple[np.ndarray, ...]:
    rng = np.random.default_rng(seed)
    data = []
    for _ in range(batches):
        wave, y, pitch = mixtures(rng)
        attacks, midi, leads = features(wave, SR)
        data.append((attacks, y, leads, np.abs(midi - pitch[:, None]) < .8, pitch, midi))
    return tuple(np.concatenate(parts) for parts in zip(*data))


def fit(x: np.ndarray, y: np.ndarray) -> np.ndarray:
    x = x.reshape(-1, x.shape[-1]).astype(np.float64)
    y = y.reshape(-1).astype(np.float64)
    x = np.column_stack((np.ones(len(x)), x))

    def objective(weights):
        logits = x @ weights
        loss = (np.logaddexp(0, logits) - y * logits).sum() + .5 * (weights @ weights)
        return loss, x.T @ (expit(logits) - y) + weights

    result = minimize(objective, np.zeros(x.shape[1]), method="L-BFGS-B", jac=True,
                      options={"ftol": 1.e-12, "maxiter": 1000})
    if not result.success:
        raise RuntimeError(result.message)
    return np.round(result.x, 6)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    x, y, u, v, _, _ = dataset(2762, 256)
    a, b = fit(x, y), fit(u, v)
    x, y, u, v, pitch, midi = dataset(15931, 64)
    attack = expit(x @ a[1:] + a[0])
    lead = expit(u @ b[1:] + b[0])
    lead[(midi < 48) | (midi > 103)] = 0
    print("attack at .5", int(((attack >= .5) == y).sum()), "/", len(y))
    for threshold in (.36, .45, .7):
        confident = lead.max(axis=1) >= threshold
        correct = v[np.arange(len(y)), lead.argmax(axis=1)] & confident
        print("lead at", threshold, int(correct.sum()), "/", int(confident.sum()), "of", int((pitch > 0).sum()))

    def literal(name, weights):
        rows = [", ".join(f"{n:.6f}" for n in weights[i:i+6]) for i in range(0, len(weights), 6)]
        return name + " = (\n" + "".join(f"    {line},\n" for line in rows) + ")\n"

    args.out.write_text('"""Generated by scripts/fit_audio_evidence.py. Intercepts first."""\n\n'
                        + literal("ATTACK", a) + "\n" + literal("LEAD", b), encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
