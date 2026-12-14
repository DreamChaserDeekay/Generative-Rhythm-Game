import { expect, it } from 'vitest';
import { TempoMap } from '../engine/tempo';
import { PhraseMemory } from './phraseMemory';

it('recalls only confident repeats, including hand, meter and hold length, then clears both layers', () => {
  const tempo = new TempoMap({ offsetMs: 0, meter: [], tempoMap: [{ beat: 0, bpm: 120 }] });
  const bars = [0, 3, 6].map((beat) => ({
    t0: beat * 500, t1: (beat + 3) * 500, beat, beats: 3, notes: 1, density: 1,
  }));
  const sections = bars.map(({ beat }, i) => ({
    startBeat: beat, label: 'chorus', energy: 1, group: 'A', confidence: i === 1 ? 0.2 : 1,
  }));
  const m = new PhraseMemory({ bars, tempo }, sections, 4, 23);
  m.hit({ t: 750, endT: 1750, lane: 2, src: 'bass' });
  m.hit({ t: 0, endT: 0, lane: 0 });
  expect(m.sample(1500).previous).toBeNull();
  expect(m.sample(3000).previous?.[12]).toBe(1);
  expect(m.sample(3000).previous?.[0]).toBe(0.5);
  expect(m.sample(3000).seed).toBe(m.sample(0).seed);
  expect(m.sample(3000).slots[12]).toBe(0);
  m.reset();
  expect(m.sample(3000).previous?.some(Boolean)).toBe(false);
  expect(m.sample(0).lastHand).toBe(0);
});

it('does not assume repeats in a chart without structure', () => {
  const tempo = new TempoMap({ offsetMs: 0, meter: [], tempoMap: [{ beat: 0, bpm: 120 }] });
  const m = new PhraseMemory({ bars: [], tempo }, undefined, 4, 1);
  m.hit({ t: 0, endT: 0, lane: 3, src: 'drums' });
  expect(m.sample(0)).toMatchObject({ previous: null, lastHand: 1, lastStem: 'drums' });
});
