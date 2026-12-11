/**
 * Real-Time 4-Band FFT + Adaptive Spectral Onset Flux Audio Reactor (Phase 3).
 *
 * Samples `AudioEngine.analyser` once per animation frame with ZERO heap allocations and outputs:
 *   - 4 musical frequency bands (`subBass`, `bass`, `mid`, `high`), each normalized 0..1 with fast
 *     attack and smooth musical release.
 *   - Positive half-wave rectified spectral `onset` flux (0..1) normalized against an adaptive running
 *     floor so both quiet verses and compressed loud drops produce punchy transient impulses.
 *   - 8 logarithmically spaced `bars` (30 Hz -> 11 kHz) driving the symmetrical flanking 3D EQ towers.
 */

export const EQ_BAR_COUNT = 8;

export const AUDIO_BANDS_HZ = {
  subBass: [20, 110] as const,
  bass: [110, 300] as const,
  mid: [300, 2500] as const,
  high: [2500, 12000] as const,
} as const;

export interface AnalyserLike {
  readonly frequencyBinCount: number;
  readonly fftSize: number;
  readonly context?: { readonly sampleRate: number };
  getByteFrequencyData(array: Uint8Array<ArrayBuffer>): void;
}

export interface AudioReactorFrame {
  /** 20–110 Hz: sub-kick & 808 rumble (drives rail underglow & deep gate throb). */
  subBass: number;
  /** 110–300 Hz: kick punch & bassline (drives neon gate arch pulse). */
  bass: number;
  /** 300–2500 Hz: synths, vocals & snares (drives volumetric spotlights). */
  mid: number;
  /** 2500–12000 Hz: hi-hats, supersaws & air (drives sweeping lasers & warp sparkle). */
  high: number;
  /** Positive adaptive spectral onset flux transient envelope (0..1). */
  onset: number;
  /** Weighted overall audio energy envelope (0..1). */
  energy: number;
  /** 8 log-spaced smoothed EQ band energies (0..1), low -> high, for flanking 3D EQ pillars. */
  readonly bars: Float32Array;
}

export function restAudioReactorFrame(): AudioReactorFrame {
  return {
    subBass: 0,
    bass: 0,
    mid: 0,
    high: 0,
    onset: 0,
    energy: 0,
    bars: new Float32Array(EQ_BAR_COUNT),
  };
}

/** Converts a `[lowHz, highHz]` frequency band into inclusive FFT bin indices for `sampleRate` and `fftSize`. */
export function bandBinRange(
  lowHz: number,
  highHz: number,
  sampleRate: number,
  fftSize: number,
): readonly [number, number] {
  const binCount = Math.max(1, fftSize >> 1);
  const hzPerBin = Math.max(1, sampleRate) / Math.max(2, fftSize);
  const lo = Math.max(0, Math.min(binCount - 1, Math.floor(lowHz / hzPerBin)));
  const hi = Math.max(lo, Math.min(binCount - 1, Math.ceil(highHz / hzPerBin)));
  return [lo, hi];
}

const clamp01 = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x);

function smoothEnvelope(current: number, target: number, dtSec: number, attackSec: number, releaseSec: number): number {
  const tau = target > current ? attackSec : releaseSec;
  const k = 1 - Math.exp(-dtSec / Math.max(0.001, tau));
  const next = current + (target - current) * k;
  return next < 0.0008 ? 0 : next;
}

/**
 * Stateful, zero-allocation audio spectrum reactor wrapping an `AnalyserNode` (or mock in tests).
 */
export class AudioReactor {
  readonly state: AudioReactorFrame = restAudioReactorFrame();
  private readonly analyser: AnalyserLike | null;
  private readonly bins: Uint8Array<ArrayBuffer>;
  private readonly prevBins: Float32Array;
  private readonly sampleRate: number;
  private readonly fftSize: number;
  private readonly subRange: readonly [number, number];
  private readonly bassRange: readonly [number, number];
  private readonly midRange: readonly [number, number];
  private readonly highRange: readonly [number, number];
  private readonly onsetRange: readonly [number, number];
  private readonly barRanges: readonly (readonly [number, number])[];
  private fluxBaseline = 0.015;
  private hasPrev = false;

  constructor(analyser: AnalyserLike | null) {
    this.analyser = analyser;
    const count = Math.max(0, analyser?.frequencyBinCount ?? 0);
    this.fftSize = Math.max(32, analyser?.fftSize ?? (count > 0 ? count * 2 : 1024));
    this.sampleRate = analyser?.context?.sampleRate ?? 48000;
    this.bins = new Uint8Array(new ArrayBuffer(count));
    this.prevBins = new Float32Array(count);

    this.subRange = bandBinRange(AUDIO_BANDS_HZ.subBass[0], AUDIO_BANDS_HZ.subBass[1], this.sampleRate, this.fftSize);
    this.bassRange = bandBinRange(AUDIO_BANDS_HZ.bass[0], AUDIO_BANDS_HZ.bass[1], this.sampleRate, this.fftSize);
    this.midRange = bandBinRange(AUDIO_BANDS_HZ.mid[0], AUDIO_BANDS_HZ.mid[1], this.sampleRate, this.fftSize);
    this.highRange = bandBinRange(AUDIO_BANDS_HZ.high[0], AUDIO_BANDS_HZ.high[1], this.sampleRate, this.fftSize);
    this.onsetRange = bandBinRange(60, 8000, this.sampleRate, this.fftSize);

    // 8 logarithmically spaced bands from 35 Hz to 11,500 Hz
    const fMin = 35;
    const fMax = 11500;
    const ratio = Math.pow(fMax / fMin, 1 / EQ_BAR_COUNT);
    const ranges: (readonly [number, number])[] = [];
    for (let i = 0; i < EQ_BAR_COUNT; i++) {
      const f0 = fMin * Math.pow(ratio, i);
      const f1 = f0 * ratio;
      ranges.push(bandBinRange(f0, f1, this.sampleRate, this.fftSize));
    }
    this.barRanges = ranges;
  }

  private bandPower(range: readonly [number, number], gain: number, exponent: number): number {
    const [lo, hi] = range;
    const n = this.bins.length;
    if (n === 0 || lo >= n) return 0;
    const end = Math.min(hi, n - 1);
    let sumSq = 0;
    let peak = 0;
    const count = end - lo + 1;
    for (let i = lo; i <= end; i++) {
      const v = this.bins[i] / 255;
      sumSq += v * v;
      if (v > peak) peak = v;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, count));
    // Blend RMS with 30% band peak so sparse high-frequency synth leads & cymbals still register cleanly
    const blended = rms * 0.7 + peak * 0.3;
    return clamp01(Math.pow(blended * gain, exponent));
  }

  /**
   * Samples the current FFT frame and updates `this.state` in-place.
   * When `active` is false (paused/stopped/no analyser), decays cleanly to rest.
   */
  sample(active: boolean, dtMs: number): AudioReactorFrame {
    const dtSec = Math.min(0.1, Math.max(0.001, dtMs / 1000));
    const s = this.state;

    if (!active || !this.analyser || this.bins.length === 0) {
      s.subBass = smoothEnvelope(s.subBass, 0, dtSec, 0.025, 0.14);
      s.bass = smoothEnvelope(s.bass, 0, dtSec, 0.025, 0.14);
      s.mid = smoothEnvelope(s.mid, 0, dtSec, 0.025, 0.14);
      s.high = smoothEnvelope(s.high, 0, dtSec, 0.025, 0.14);
      s.onset = smoothEnvelope(s.onset, 0, dtSec, 0.01, 0.09);
      s.energy = smoothEnvelope(s.energy, 0, dtSec, 0.03, 0.15);
      for (let i = 0; i < EQ_BAR_COUNT; i++) {
        s.bars[i] = smoothEnvelope(s.bars[i], 0, dtSec, 0.03, 0.14);
      }
      this.hasPrev = false;
      return s;
    }

    this.analyser.getByteFrequencyData(this.bins);

    const rawSub = this.bandPower(this.subRange, 1.12, 1.35);
    const rawBass = this.bandPower(this.bassRange, 1.15, 1.3);
    const rawMid = this.bandPower(this.midRange, 1.24, 1.25);
    const rawHigh = this.bandPower(this.highRange, 1.48, 1.18);

    // Half-wave rectified positive spectral flux across transient-rich bins (60 Hz .. 8 kHz)
    const [oLo, oHi] = this.onsetRange;
    const oEnd = Math.min(oHi, this.bins.length - 1);
    let posFlux = 0;
    let weightSum = 0;
    if (this.hasPrev) {
      for (let i = oLo; i <= oEnd; i++) {
        const cur = this.bins[i] / 255;
        const diff = cur - this.prevBins[i];
        // Slight emphasis on kick/snare low-mid bins for rhythmic onset punch
        const w = i <= this.bassRange[1] ? 1.5 : 1.0;
        if (diff > 0) posFlux += diff * w;
        weightSum += w;
        this.prevBins[i] = cur;
      }
    } else {
      for (let i = 0; i < this.bins.length; i++) this.prevBins[i] = this.bins[i] / 255;
      this.hasPrev = true;
    }

    const normFlux = weightSum > 0 ? posFlux / weightSum : 0;
    // Adaptive running baseline (~0.9s EMA) keeps onset detection sensitive across both quiet & brickwalled tracks
    const baseAlpha = 1 - Math.exp(-dtSec / 0.9);
    this.fluxBaseline = Math.max(0.006, this.fluxBaseline + (normFlux - this.fluxBaseline) * baseAlpha);
    const excess = Math.max(0, normFlux - this.fluxBaseline * 1.15);
    const rawOnset = clamp01(excess / Math.max(0.025, this.fluxBaseline * 1.85));

    // Asymmetric musical attack/release smoothing
    s.subBass = smoothEnvelope(s.subBass, rawSub, dtSec, 0.022, 0.145);
    s.bass = smoothEnvelope(s.bass, rawBass, dtSec, 0.02, 0.135);
    s.mid = smoothEnvelope(s.mid, rawMid, dtSec, 0.024, 0.14);
    s.high = smoothEnvelope(s.high, rawHigh, dtSec, 0.018, 0.12);
    s.onset = smoothEnvelope(s.onset, rawOnset, dtSec, 0.008, 0.105);

    const rawEnergy = clamp01(rawSub * 0.28 + rawBass * 0.3 + rawMid * 0.25 + rawHigh * 0.17);
    s.energy = smoothEnvelope(s.energy, rawEnergy, dtSec, 0.028, 0.16);

    for (let i = 0; i < EQ_BAR_COUNT; i++) {
      // Gentle treble boost across log-spaced bars so outer high-band towers stay lively
      const gain = 1.1 + (i / (EQ_BAR_COUNT - 1)) * 0.45;
      const rawBar = this.bandPower(this.barRanges[i], gain, 1.25);
      s.bars[i] = smoothEnvelope(s.bars[i], rawBar, dtSec, 0.024, 0.135);
    }

    return s;
  }

  /** Resets all bands, onset flux baseline, and EQ bars immediately (e.g. song restart). */
  reset(): void {
    const s = this.state;
    s.subBass = 0;
    s.bass = 0;
    s.mid = 0;
    s.high = 0;
    s.onset = 0;
    s.energy = 0;
    s.bars.fill(0);
    this.prevBins.fill(0);
    this.fluxBaseline = 0.015;
    this.hasPrev = false;
  }
}
