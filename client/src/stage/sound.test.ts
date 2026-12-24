import { describe, expect, it } from 'vitest';
import { TempoMap } from '../engine/tempo';
import { accentsOf, barLevels, high90, loudness, soundsOf, turnBeat, type Accent, type SongSound, type SoundOnset } from './sound';
import type { Bar } from './structure';

/** 120 BPM in 4/4 from 0: a beat is 500 ms, a bar 2 s. */
const tempo = new TempoMap({ offsetMs: 0, tempoMap: [{ beat: 0, bpm: 120 }], meter: [{ measure: 0, beatsPerMeasure: 4 }] });
const BEAT = 500;
const BAR = 2000;
const barsOf = (n: number): Bar[] => Array.from({ length: n }, (_, i) => ({ t0: i * BAR, t1: (i + 1) * BAR, beat: i * 4, beats: 4, notes: 4, density: 1 }));
/** A sound as loud as `beats` say, a value a beat. */
const loud = (beats: number[], onsets: SoundOnset[] = []): SongSound => ({ frameMs: 100, energy: beats.flatMap((v) => Array(5).fill(v)), onsets });
const perBar = (levels: number[]) => levels.flatMap((v) => Array(4).fill(v));

describe('how loud a song is', () => {
  it('is the mean of its frames, each by how much of it lies in the stretch, and nothing past its end', () => {
    const sound: SongSound = { frameMs: 100, energy: [0.2, 0.4, 0.6], onsets: [] };
    expect(loudness(sound, 50, 250)).toBeCloseTo((0.1 + 0.4 + 0.3) / 2, 9);
    expect(loudness(sound, 200, 400)).toBeCloseTo(0.3, 9);
    expect(loudness(sound, 1000, 2000)).toBe(0);
  });

  it('goes from nothing to all of it over 18 dB, measured from the bars that are played', () => {
    // (0.3 of the 60 dB is 18 dB; the silence after the last note is not the song's own quiet)
    const levels = barLevels(loud(perBar([0.9, 0.9, 0.75, 0.6, 0.4, 0.9, 0, 0, 0, 0, 0, 0])), barsOf(12), 0, 6 * BAR);
    expect(levels.slice(0, 7).map((x) => +x.toFixed(3))).toEqual([1, 1, 0.5, 0, 0, 1, 0]);
  });

  it('counts a bar with its high sounds as more than one as loud without them', () => {
    const hats = Array.from({ length: 16 }, (_, i): SoundOnset => [i * 250, 0.5, 0, 1]);
    const [withHats, , without] = barLevels(loud(perBar([0.8, 0.8, 0.8, 0.8]), hats), barsOf(4), 0, 4 * BAR);
    expect(withHats).toBeCloseTo(1, 6);
    expect(without).toBeCloseTo(0.8, 6);
  });

  it('is told of no song without its loudness', () => {
    expect(barLevels({ frameMs: 100, energy: [], onsets: [] }, barsOf(4), 0, 4 * BAR)).toEqual([]);
    expect(barLevels({ frameMs: 0, energy: [1], onsets: [] }, barsOf(4), 0, 4 * BAR)).toEqual([]);
    expect(barLevels(loud(perBar([0, 0, 0, 0])), barsOf(4), 0, 4 * BAR)).toEqual([]);
    expect(high90([])).toBe(0);
  });
});

describe('the beat a song turns on', () => {
  it('is the bar line, unless the song is clearly there sooner or later', () => {
    const at = (beats: number[], up: boolean) => turnBeat(loud(beats), tempo, barsOf(3), 1, up) / BEAT;
    expect(at([0.9, 0.9, 0.9, 0.9, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4], false)).toBe(4);
    // a break that begins on the third beat of the bar before, a chorus a beat late
    expect(at([0.9, 0.9, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4], false)).toBe(2);
    expect(at([0.4, 0.4, 0.4, 0.4, 0.4, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9], true)).toBe(5);
    expect(turnBeat(loud([1, 1]), tempo, barsOf(1), 0, true)).toBe(0);
  });
});

describe('the moments the beat is shown on', () => {
  const sounds = (at: [beat: number, strength: number][]): Accent[] => at.map(([beat, strength]) => ({ t: beat * BEAT, strength }));
  const beatsOf = (accents: Accent[]) => accents.map((a) => a.t / BEAT);
  const all = { t0: 0, t1: 2 * BAR, gapMs: 0.75 * BEAT };

  it('joins what begins together, the strongest’s time and strength kept', () => {
    const onsets: SoundOnset[] = [[100, 0.3, 0, 0], [120, 0.8, 0, 0], [134, 0.5, 0, 0], [140, 0.9, 0, 0], [900, 0.2, 0, 0]];
    expect(soundsOf({ frameMs: 100, energy: [], onsets })).toEqual([{ t: 120, strength: 0.8 }, { t: 140, strength: 0.9 }, { t: 900, strength: 0.2 }]);
  });

  it('are the song’s strong sounds, off the beat as well, and its beats where nothing is struck', () => {
    // two bars of a rhythm with its hard hits on 1, 2.5 and 4, and soft hats between
    const bar = (b: number): [number, number][] => [[b, 1], [b + 0.5, 0.2], [b + 1, 0.2], [b + 1.5, 1], [b + 2, 0.2], [b + 2.5, 0.2], [b + 3, 1]];
    const chosen = accentsOf(sounds([...bar(0), ...bar(4)]), tempo, barsOf(2), all);
    expect(beatsOf(chosen.filter((a) => a.strength === 1))).toEqual([0, 1.5, 3, 4, 5.5, 7]);
    expect(beatsOf(accentsOf([], tempo, barsOf(2), all))).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('leave room between any two, whatever is struck', () => {
    const roll = sounds(Array.from({ length: 64 }, (_, i) => [i / 8, 0.4 + 0.6 * ((i * 7) % 5) / 4]));
    for (const gapMs of [333, 375, 750]) {
      const at = accentsOf(roll, tempo, barsOf(2), { ...all, gapMs }).map((a) => a.t);
      expect(at.length).toBeGreaterThan(0.6 * ((2 * BAR) / gapMs) - 1);
      for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThanOrEqual(gapMs - 1e-6);
    }
  });

  it('keep to the rhythm: a place struck in every bar comes before a stray hit as hard', () => {
    const steady: [number, number][] = [];
    for (let b = 0; b < 32; b += 4) steady.push([b, 0.8], [b + 2, 0.8]);
    const chosen = beatsOf(accentsOf(sounds([...steady, [9.75, 0.8]].sort((a, b) => a[0] - b[0]) as [number, number][]), tempo, barsOf(8), { ...all, t1: 8 * BAR }));
    expect(chosen).toContain(10);
    expect(chosen).not.toContain(9.75);
  });

  it('are on the chart’s grid where the sound is played on it, and at the sound itself where it is not', () => {
    const chosen = accentsOf([{ t: 1021, strength: 1 }, { t: 3062, strength: 1 }], tempo, barsOf(2), all).filter((a) => a.strength === 1);
    expect(chosen.map((a) => a.t)).toEqual([1000, 3062]);
  });

  it('have the moments that are to be among them, and nothing outside their stretch', () => {
    const near = sounds([[3.75, 1], [4.25, 1]]);
    expect(beatsOf(accentsOf(near, tempo, barsOf(2), all))).not.toContain(4);
    expect(beatsOf(accentsOf(near, tempo, barsOf(2), { ...all, sure: [4 * BEAT] }))).toContain(4);
    const part = beatsOf(accentsOf(near, tempo, barsOf(2), { ...all, t0: 2 * BEAT, t1: 4 * BEAT }));
    expect(Math.min(...part)).toBeGreaterThanOrEqual(2);
    expect(Math.max(...part)).toBeLessThan(4);
  });
});
