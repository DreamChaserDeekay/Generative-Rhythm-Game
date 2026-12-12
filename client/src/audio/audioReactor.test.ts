import { describe, expect, it } from 'vitest';
import { AUDIO_BANDS_HZ, AudioReactor, EQ_BAR_COUNT, bandBinRange, type AnalyserLike } from './audioReactor';

function fakeAnalyser(fftSize = 1024, sampleRate = 48000): { analyser: AnalyserLike; data: Uint8Array } {
  const bins = fftSize >> 1;
  const data = new Uint8Array(bins);
  const analyser: AnalyserLike = {
    fftSize,
    frequencyBinCount: bins,
    context: { sampleRate },
    getByteFrequencyData(out) {
      out.set(data);
    },
  };
  return { analyser, data };
}

describe('Phase 3 real-time 4-band FFT + adaptive spectral onset flux AudioReactor', () => {
  it('maps frequency bands cleanly to non-empty ordered FFT bin ranges', () => {
    const sub = bandBinRange(...AUDIO_BANDS_HZ.subBass, 48000, 1024);
    const bass = bandBinRange(...AUDIO_BANDS_HZ.bass, 48000, 1024);
    const mid = bandBinRange(...AUDIO_BANDS_HZ.mid, 48000, 1024);
    const high = bandBinRange(...AUDIO_BANDS_HZ.high, 48000, 1024);

    expect(sub[0]).toBeLessThanOrEqual(sub[1]);
    expect(sub[1]).toBeLessThanOrEqual(bass[1]);
    expect(bass[1]).toBeLessThan(mid[1]);
    expect(mid[1]).toBeLessThan(high[1]);
    expect(high[1]).toBeLessThan(512);
  });

  it('isolates sub-bass, bass, mid, and high energy cleanly into their respective bands & 8 log-spaced EQ bars', () => {
    const { analyser, data } = fakeAnalyser(1024, 48000);
    const reactor = new AudioReactor(analyser);

    // Inject pure sub-bass energy (bins 1..2 -> ~47–94 Hz)
    data.fill(0);
    data[1] = 240;
    data[2] = 240;
    for (let i = 0; i < 8; i++) reactor.sample(true, 16);
    expect(reactor.state.subBass).toBeGreaterThan(0.6);
    expect(reactor.state.mid).toBeLessThan(0.05);
    expect(reactor.state.high).toBeLessThan(0.05);
    expect(reactor.state.bars.length).toBe(EQ_BAR_COUNT);
    expect(reactor.state.bars[0]).toBeGreaterThan(reactor.state.bars[EQ_BAR_COUNT - 1] + 0.3);

    // Switch to pure high-frequency energy (~4 kHz..9 kHz -> bins 90..190)
    reactor.reset();
    data.fill(0);
    for (let b = 90; b <= 190; b++) data[b] = 220;
    for (let i = 0; i < 8; i++) reactor.sample(true, 16);
    expect(reactor.state.high).toBeGreaterThan(0.55);
    expect(reactor.state.subBass).toBeLessThan(0.05);
    expect(reactor.state.bass).toBeLessThan(0.05);
    expect(reactor.state.bars[EQ_BAR_COUNT - 1]).toBeGreaterThan(reactor.state.bars[0] + 0.3);
  });

  it('detects sharp positive spectral onset flux transients and decays cleanly on steady signal or pause', () => {
    const { analyser, data } = fakeAnalyser(1024, 48000);
    const reactor = new AudioReactor(analyser);

    // Quiet baseline frames
    data.fill(8);
    for (let i = 0; i < 12; i++) reactor.sample(true, 16);
    const quietOnset = reactor.state.onset;
    expect(quietOnset).toBeLessThan(0.05);

    // Sudden kick + snare transient across low/mid bins
    for (let b = 2; b <= 60; b++) data[b] = 235;
    reactor.sample(true, 16);
    const hitOnset = reactor.state.onset;
    expect(hitOnset).toBeGreaterThan(0.45);

    // Steady sustained loudness -> flux drops back down smoothly
    for (let i = 0; i < 25; i++) reactor.sample(true, 16);
    expect(reactor.state.onset).toBeLessThan(hitOnset * 0.35);

    // Inactive/paused decays all bands & bars to zero
    for (let i = 0; i < 80; i++) reactor.sample(false, 20);
    expect(reactor.state.subBass).toBe(0);
    expect(reactor.state.bass).toBe(0);
    expect(reactor.state.mid).toBe(0);
    expect(reactor.state.high).toBe(0);
    expect(reactor.state.onset).toBe(0);
    expect(reactor.state.energy).toBe(0);
  });
});
