import type { TempoMap } from '../engine/tempo';
import type { Bar } from './structure';

/**
 * What is really heard of a song, for the stage's direction (stage/structure.ts and stage/show.ts): how loud each of
 * its bars is, where it falls away and comes back, and which of its sounds are the strong ones. It is read off the
 * song's own analysis (server/rhythm_server/api/sound.py cuts that down to what is used here), once, as a play is made
 * ready. A song without it (an imported chart, an older server) is directed by its chart alone.
 */
export interface SongSound {
  /** How long a value of `energy` stands for (ms). */
  frameMs: number;
  /** Loudness: 0 (60 dB under full) .. 1. */
  energy: readonly number[];
  /** Every sound's start, in time order. */
  onsets: readonly SoundOnset[];
}

/** Song ms, how strong it is (0..1), and how much of it is low and how much is high (0..1). */
export type SoundOnset = readonly [t: number, strength: number, low: number, high: number];

/** A song's sound as the direction reads it, bar by bar. */
export interface Heard {
  sound: SongSound;
  /** How much each bar has of the song's loudest (0: next to nothing .. 1). */
  levels: number[];
}

/** Loudness this far under the song's loud bars counts as nothing (of `energy`'s 60 dB: 18 dB). */
const FLOOR = 0.3;
/** The share of a bar's level its high sounds have (hats, claps: they tell a beat that has come back from a held chord as loud). */
const HIGH_SHARE = 0.2;
/** A sound this much ahead of a bar line belongs to the bar it leads into (ms: the analysis hears a start a little early). */
const EARLY_MS = 30;

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/** What nine in ten of `values` do not go over. */
export function high90(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.round(0.9 * (sorted.length - 1))];
}

/** The mean loudness from `t0` to `t1` (each frame by how much of it lies there); 0 where the song has none. */
export function loudness(sound: SongSound, t0: number, t1: number): number {
  const { frameMs, energy } = sound;
  const from = Math.max(0, t0 / frameMs);
  const to = Math.min(energy.length, t1 / frameMs);
  let sum = 0;
  for (let i = Math.floor(from); i < to; i++) sum += energy[i] * (Math.min(to, i + 1) - Math.max(from, i));
  return t1 > t0 ? sum / ((t1 - t0) / frameMs) : 0;
}

/**
 * How much each bar has of the song's loudest, or nothing where the sound is not there to be read. The loud bars are
 * measured from the first note to the last: a long silence after the song does not count.
 */
export function barLevels(sound: SongSound, bars: readonly Bar[], firstMs: number, lastMs: number): number[] {
  if (!(sound.frameMs > 0) || sound.energy.length === 0 || bars.length === 0) return [];
  const loud = bars.map((b) => loudness(sound, b.t0, b.t1));
  const high = bars.map(() => 0);
  let bar = 0;
  for (const [t, strength, , share] of sound.onsets) {
    while (bar < bars.length && t >= bars[bar].t1 - EARLY_MS) bar++;
    if (bar === bars.length) break;
    if (t >= bars[bar].t0 - EARLY_MS) high[bar] += (1000 * strength * share) / (bars[bar].t1 - bars[bar].t0);
  }
  const played = bars.map((b) => !(b.t1 <= firstMs || b.t0 >= lastMs));
  const most = high90(loud.filter((_, i) => played[i]));
  const mostHigh = high90(high.filter((_, i) => played[i]));
  if (!(most > 0)) return [];
  const share = mostHigh > 0 ? HIGH_SHARE : 0;
  return bars.map((_, i) => (1 - share) * clamp01(1 - (most - loud[i]) / FLOOR) + (share > 0 ? share * clamp01(high[i] / mostHigh) : 0));
}

/** The mean of `levels` over the bars from `bar0` up to (not with) `bar1`. */
export function meanLevel(levels: readonly number[], bar0: number, bar1: number): number {
  let sum = 0;
  for (let i = bar0; i < bar1; i++) sum += levels[i];
  return bar1 > bar0 ? sum / (bar1 - bar0) : 0;
}

/** A bar line is where most songs change: another beat has to be this much clearer to be taken. */
const BAR_LINE_LEAD = 1.2;

/**
 * The beat a song's level really changes on, where the bar `at` has another than the bar before it: the one with the
 * clearest step the right way, from the second beat of the bar before to the last of `at` (a break that begins on the
 * bar's third beat, a chorus that comes in an upbeat late).
 */
export function turnBeat(sound: SongSound, tempo: TempoMap, bars: readonly Bar[], at: number, up: boolean): number {
  const line = bars[at];
  const before = bars[at - 1];
  if (!line || !before) return line?.t0 ?? 0;
  const step = (beat: number) => {
    const t = tempo.beatToMs(beat);
    const change = loudness(sound, t, tempo.beatToMs(beat + 2)) - loudness(sound, tempo.beatToMs(beat - 2), t);
    return up ? change : -change;
  };
  let best = line.beat;
  let most = BAR_LINE_LEAD * step(line.beat);
  for (let beat = before.beat + 1; beat < line.beat + line.beats - 1e-6; beat++) {
    if (Math.abs(beat - line.beat) < 1e-6) continue;
    const size = step(beat);
    if (size > most) {
      most = size;
      best = beat;
    }
  }
  return tempo.beatToMs(best);
}

/** A moment the stage's beat falls on: a strong sound, or (where the song has none) the song's own beat. */
export interface Accent {
  t: number;
  /** How strong it is among the song's sounds (0..1); 0: a beat with nothing struck on it. */
  strength: number;
}

/** Starts this close together are one sound to the ear (ms), and one this close to a step of the bar is played on it. */
const JOIN_MS = 35;
/** A bar's rhythm is read in this many steps a beat, over this many bars together. */
const STEPS = 4;
const RHYTHM_BARS = 8;
/** How much a sound counts where its place in the bar is empty in the bars around it, against 1 where they all have one there. */
const ODD_PLACE = 0.1;
/** What a beat counts with no sound on it: a bar line and any other. Next to any sound struck there it is nothing. */
const EMPTY_LINE = 0.03;
const EMPTY_BEAT = 0.015;
/** What a moment that is to be among them counts on top: more than all the sounds it could cost. */
const SURE = 10;

/** The song's sounds with those begun together joined, the strongest's own time and strength kept. */
export function soundsOf(sound: SongSound): Accent[] {
  const out: Accent[] = [];
  let first = -Infinity;
  for (const [t, strength] of sound.onsets) {
    const last = out[out.length - 1];
    if (last && t - first <= JOIN_MS) {
      if (strength > last.strength) {
        last.t = t;
        last.strength = strength;
      }
    } else {
      out.push({ t, strength });
      first = t;
    }
  }
  return out;
}

export interface AccentOptions {
  /** The stretch they are chosen for: from `t0` up to (not with) `t1`, song ms. */
  t0: number;
  t1: number;
  /** No two are closer than this (ms). */
  gapMs: number;
  /** Beats that are to be among them whatever is struck there (song ms). */
  sure?: readonly number[];
}

/**
 * The moments the beat is shown on over a run of bars. Of all the ways to choose them, the one with the most in it: a
 * sound counts by the square of its strength (one hard hit is worth more than two soft ones) and by how regular its
 * place in the bar is over the bars round it, so that what is chosen is the song's rhythm and not a scatter of hits.
 * Where nothing is struck the beats themselves are taken, for the time to go on.
 */
export function accentsOf(sounds: readonly Accent[], tempo: TempoMap, bars: readonly Bar[], options: AccentOptions): Accent[] {
  interface Rhythm { places: Map<number, number>; most: number }
  interface Pick extends Accent { step: number; rhythm: Rhythm; weight: number }
  const { t0, t1, gapMs, sure = [] } = options;
  const picks: Pick[] = [];
  let rhythm: Rhythm = { places: new Map(), most: 0 };
  let at = 0;
  bars.forEach((bar, i) => {
    if (i % RHYTHM_BARS === 0) rhythm = { places: new Map(), most: 0 };
    while (at < sounds.length && sounds[at].t < bar.t0 - EARLY_MS) at++;
    const struck = new Set<number>();
    for (let k = at; k < sounds.length && sounds[k].t < bar.t1 - EARLY_MS; k++) {
      const { strength } = sounds[k];
      const step = Math.max(0, Math.round((tempo.msToBeat(sounds[k].t) - bar.beat) * STEPS));
      const place = tempo.beatToMs(bar.beat + step / STEPS);
      // (on the song's own grid where it is played on it, as the notes and the bar lines are)
      const t = Math.abs(sounds[k].t - place) <= JOIN_MS ? place : sounds[k].t;
      if (t < t0 - 1 || t >= t1 - 1) continue;
      const sum = (rhythm.places.get(step) ?? 0) + strength * strength;
      rhythm.places.set(step, sum);
      rhythm.most = Math.max(rhythm.most, sum);
      if (t === place) struck.add(step);
      picks.push({ t, strength, step, rhythm, weight: 0 });
    }
    for (let beat = 0; beat < bar.beats - 1e-6; beat++) {
      const t = tempo.beatToMs(bar.beat + beat);
      if (struck.has(beat * STEPS) || t < t0 - 1 || t >= t1 - 1) continue;
      picks.push({ t, strength: 0, step: -1, rhythm, weight: beat === 0 ? EMPTY_LINE : EMPTY_BEAT });
    }
  });
  picks.sort((a, b) => a.t - b.t || b.strength - a.strength);
  for (const p of picks) {
    if (p.step >= 0) {
      const regular = p.rhythm.most > 0 ? (p.rhythm.places.get(p.step) ?? 0) / p.rhythm.most : 0;
      p.weight = Math.max(EMPTY_BEAT, p.strength * p.strength * (ODD_PLACE + (1 - ODD_PLACE) * regular));
    }
    if (sure.some((t) => Math.abs(t - p.t) <= 1)) p.weight += SURE;
  }

  // the heaviest choice with that much room between any two (one pass forward, one back)
  const n = picks.length;
  const best = new Float64Array(n + 1);
  const room = new Int32Array(n);
  for (let i = 0, k = 0; i < n; i++) {
    while (picks[k].t <= picks[i].t - gapMs) k++;
    room[i] = k;
    best[i + 1] = Math.max(best[i], best[k] + picks[i].weight);
  }
  const out: Accent[] = [];
  for (let i = n; i > 0; ) {
    if (best[i] === best[i - 1]) i--;
    else {
      const { t, strength } = picks[i - 1];
      out.push({ t, strength });
      i = room[i - 1];
    }
  }
  return out.reverse();
}
