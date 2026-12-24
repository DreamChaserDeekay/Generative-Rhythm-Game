import { TempoMap } from '../engine/tempo';
import type { ChartSection, ChartTiming } from '../engine/types';
import { barLevels, meanLevel, type Heard, type SongSound } from './sound';

/**
 * What a song is made of, as the stage's direction reads it (stage/show.ts): its bars, and its scenes, the
 * stretches that are shown one way each. Read off the chart alone: the sections the analysis found where the
 * chart has them (a generated chart), else the shape of the notes themselves (an imported chart has no
 * sections: its busy and its sparse stretches stand for the song's loud and quiet ones). Where the song's own sound
 * is at hand (stage/sound.ts), a stretch that is not what it is called is taken for what is heard: a chorus that falls
 * silent for a phrase is a break, a quiet stretch the beat has come back in is the song going along.
 *
 *   intro   before the song is under way: wide, dim, still
 *   calm    a quiet stretch of the song proper
 *   groove  the song going along (a verse): the beat shown, lightly
 *   build   what leads up to a peak (a pre-chorus, the last bars before a drop): closing in, tension
 *   peak    a chorus, a drop: everything the stage has
 *   break   the song stepping back in its middle (a bridge, a breakdown): space, a slow move
 *   outro   the way out
 */
export type SceneKind = 'intro' | 'calm' | 'groove' | 'build' | 'peak' | 'break' | 'outro';

/** A note as the stage reads it. */
export interface StageNote {
  t: number;
  endT?: number;
  lane: number;
}

export interface Bar {
  /** Song ms it starts and ends at. */
  t0: number;
  t1: number;
  /** The beat it starts on, and how many it has. */
  beat: number;
  beats: number;
  /** Notes begun in it, and for each of its beats. */
  notes: number;
  /** Notes a beat. */
  density: number;
}

export interface Scene {
  kind: SceneKind;
  /** Its bars: from `bar0` up to (not with) `bar1`. */
  bar0: number;
  bar1: number;
  t0: number;
  t1: number;
  /** How much of the song's most it has (0..1): its loudness where the analysis gave one, and how busy its notes are. */
  energy: number;
  /** A peak's place among the peaks (0 the first), and whether it is the last. */
  peak?: number;
  lastPeak?: boolean;
  /** Whether a peak is the song's climax, not a chorus on the way to it: only where its sound tells which is. */
  climax?: boolean;
}

/** Notes begun at one moment (within CHORD_MS of each other): a chord when more than one. */
export interface Instant {
  t: number;
  /** How many key notes, and how many side notes on the left and on the right. */
  keys: number;
  left: number;
  right: number;
}

/** A long note held. */
export interface Hold {
  t0: number;
  t1: number;
  /** -1: a side note on the left, 1: on the right, 0: a key. */
  side: -1 | 0 | 1;
  /** Where its lane lies across the keys (-1 the leftmost .. 1 the rightmost). */
  x: number;
}

export interface Structure {
  tempo: TempoMap;
  bars: Bar[];
  scenes: Scene[];
  instants: Instant[];
  holds: Hold[];
  /** Song ms of the first and the last note (its end, for a long note); NaN, NaN with no notes. */
  firstMs: number;
  lastMs: number;
  durationMs: number;
  /** Whether the scenes are the analysis's sections (else read off the notes). */
  fromSections: boolean;
  /** The song as it sounds, bar by bar: only where its analysis is at hand. */
  heard?: Heard;
}

export interface StructureInput {
  notes: readonly StageNote[];
  /** Each lane's kind, in the chart's order. */
  lanes: readonly { kind: 'key' | 'side' }[];
  timing: ChartTiming;
  sections?: readonly ChartSection[];
  durationMs: number;
  /** What is really heard of the song, where its analysis is at hand. */
  sound?: SongSound;
}

/** Notes this close together are one moment (ms). */
const CHORD_MS = 12;
/** A long note is a held one from this many beats. */
const HOLD_BEATS = 1;
/** A chart's phrases are taken to be this many bars where nothing says otherwise. */
export const PHRASE_BARS = 4;
/** The bars before a peak that lead up to it, where the song has no section that does: by how long the scene before it is. */
const LEAD_BARS = [
  [8, 2],
  [3, 1],
] as const;
/** Scenes read off the notes: a block of bars is a peak from this share of the busiest blocks' density, and a quiet one up to this. */
const NOTES_PEAK = 0.8;
const NOTES_QUIET = 0.42;
/** …and only where the chart's busy and quiet blocks differ this much (busiest over the middle one). */
const NOTES_CONTRAST = 1.22;
/** A bar with less of the song's loudest than this has fallen away (stage/sound.ts levels), and stays so until one has this much. */
const LULL_FROM = 0.3;
const LULL_TO = 0.45;
/** A quiet stretch is the song going along again from a bar with this much, that much over what was heard of it before… */
const BACK_FROM = 0.6;
const BACK_OVER = 0.3;
/** …for a phrase, or for this many bars where the song goes straight on from them. */
const BACK_BARS = 2;
/** Levels within this of each other sound the same: a break no softer than what is on either side of it is none to the ear. */
const SAME_WITHIN = 0.15;

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/** The index of the last of `starts` (ascending) at or before `x` (-1: before them all). */
export function lastAtOrBefore(starts: readonly number[], x: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  let at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= x) {
      at = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return at;
}

function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];
}

/** The song's bars up to its end, with the notes begun in each. */
export function barsOf(tempo: TempoMap, notes: readonly StageNote[], durationMs: number): Bar[] {
  // (a bar line on the song's very end starts no bar of it)
  const lines = tempo.barLines(durationMs).filter((t) => t < durationMs - 1e-6);
  const bars: Bar[] = [];
  for (let i = 0; i < lines.length; i++) {
    const t0 = lines[i];
    const beat = tempo.msToBeat(t0);
    // the last bar is as long as the one before it (the song may end in its middle)
    const t1 = i + 1 < lines.length ? lines[i + 1] : tempo.beatToMs(beat + (bars.length > 0 ? bars[bars.length - 1].beats : 4));
    const beats = Math.max(1e-6, tempo.msToBeat(t1) - beat);
    bars.push({ t0, t1, beat, beats, notes: 0, density: 0 });
  }
  if (bars.length === 0) return bars;
  const starts = bars.map((b) => b.t0);
  for (const n of notes) {
    const at = lastAtOrBefore(starts, n.t + 1e-6);
    if (at >= 0 && n.t < bars[at].t1 + 1e-6) bars[at].notes++;
  }
  for (const b of bars) b.density = b.notes / b.beats;
  return bars;
}

/** The notes' moments in time order: those begun together counted as one. */
export function instantsOf(notes: readonly StageNote[], lanes: StructureInput['lanes']): Instant[] {
  const sides = lanes.map((l, i) => (l.kind === 'side' ? (i < lanes.length / 2 ? -1 : 1) : 0));
  const out: Instant[] = [];
  for (const n of [...notes].sort((a, b) => a.t - b.t)) {
    const last = out[out.length - 1];
    const at = last && n.t - last.t <= CHORD_MS ? last : (out.push({ t: n.t, keys: 0, left: 0, right: 0 }), out[out.length - 1]);
    const side = sides[n.lane] ?? 0;
    if (side < 0) at.left++;
    else if (side > 0) at.right++;
    else at.keys++;
  }
  return out;
}

/** The long notes held a beat or more. */
export function holdsOf(notes: readonly StageNote[], lanes: StructureInput['lanes'], tempo: TempoMap): Hold[] {
  const keys = lanes.map((l, i) => (l.kind === 'key' ? i : -1)).filter((i) => i >= 0);
  const out: Hold[] = [];
  for (const n of notes) {
    if (n.endT === undefined || tempo.msToBeat(n.endT) - tempo.msToBeat(n.t) < HOLD_BEATS - 1e-6) continue;
    const kind = lanes[n.lane]?.kind ?? 'key';
    const side = kind === 'side' ? (n.lane < lanes.length / 2 ? -1 : 1) : 0;
    const at = keys.indexOf(n.lane);
    const x = side !== 0 ? side : keys.length > 1 && at >= 0 ? (2 * at) / (keys.length - 1) - 1 : 0;
    out.push({ t0: n.t, t1: n.endT, side, x });
  }
  return out.sort((a, b) => a.t0 - b.t0);
}

/** The bar a beat falls in (the nearest bar line to it: sections are cut on beats, bars start on them). */
function barAtBeat(bars: readonly Bar[], beat: number): number {
  let best = 0;
  let gap = Infinity;
  for (let i = 0; i <= bars.length; i++) {
    const at = i < bars.length ? bars[i].beat : bars[bars.length - 1].beat + bars[bars.length - 1].beats;
    const d = Math.abs(at - beat);
    if (d < gap) {
      gap = d;
      best = i;
    }
  }
  return best;
}

const meanDensity = (bars: readonly Bar[], bar0: number, bar1: number): number => {
  let notes = 0;
  let beats = 0;
  for (let i = bar0; i < bar1; i++) {
    notes += bars[i].notes;
    beats += bars[i].beats;
  }
  return beats > 0 ? notes / beats : 0;
};

interface Stretch {
  kind: SceneKind;
  bar0: number;
  bar1: number;
  energy: number;
}

/**
 * The scenes of a chart with the analysis's sections: each section one scene, named after what it is in
 * the song and how much it has of the song's most (its loudness and its notes).
 */
function fromSections(sections: readonly ChartSection[], bars: readonly Bar[]): Stretch[] {
  const cut = [...sections]
    .sort((a, b) => a.startBeat - b.startBeat)
    .map((s, i, all) => ({ s, bar0: barAtBeat(bars, Math.max(0, s.startBeat)), bar1: barAtBeat(bars, s.endBeat ?? all[i + 1]?.startBeat ?? Infinity) }))
    .filter((x) => x.bar1 > x.bar0);
  // no bar is left between two sections, and none is in two: each starts where the one kept before it ends, and one
  // that then has no bar of its own (it lies inside the one before, or they overlap by all of it) is left out. (A
  // section started where the one before ends without this had a stretch that ended before it began, and the one
  // after it then began inside the one before: two scenes over the same bars.)
  const apart: typeof cut = [];
  for (const x of cut) {
    const before = apart[apart.length - 1];
    if (before) x.bar0 = before.bar1;
    if (x.bar1 > x.bar0) apart.push(x);
  }
  cut.length = 0;
  cut.push(...apart);
  if (cut.length === 0) return [];
  // the first reaches back to the first bar, the last on to the last
  cut[0].bar0 = 0;
  cut[cut.length - 1].bar1 = bars.length;
  const density = cut.map((x) => meanDensity(bars, x.bar0, x.bar1));
  const most = Math.max(1e-6, quantile(density, 0.9));
  const heat = cut.map((x, i) => clamp01(0.5 * clamp01(x.s.energy) + 0.5 * clamp01(density[i] / most)));
  const top = Math.max(...heat);
  const stretches: Stretch[] = cut.map((x, i) => {
    const label = x.s.label;
    const next = cut[i + 1]?.s.label;
    const h = heat[i];
    let kind: SceneKind;
    if (label === 'intro') kind = h < 0.6 * top || i === 0 ? 'intro' : 'groove';
    else if (label === 'outro') kind = 'outro';
    else if (label === 'chorus' || label === 'drop') kind = h >= 0.5 * top ? 'peak' : 'groove';
    else if (label === 'pre-chorus') kind = next === 'chorus' || next === 'drop' ? 'build' : 'groove';
    else if (label === 'bridge') kind = h < 0.75 * top ? 'break' : 'groove';
    else kind = h < 0.3 * top ? 'calm' : 'groove';
    return { kind, bar0: x.bar0, bar1: x.bar1, energy: h };
  });
  // a song whose sections name no chorus has its peaks where it has the most
  if (!stretches.some((s) => s.kind === 'peak')) {
    for (const s of stretches) if (s.kind === 'groove' && s.energy >= 0.85 * top && s.bar1 - s.bar0 >= PHRASE_BARS) s.kind = 'peak';
  }
  return stretches;
}

/**
 * The scenes of a chart without sections, read off its notes: phrases of bars from the first note's bar on,
 * the busy ones a peak, the sparse ones quiet (the first an intro, the last an outro, one in the middle a
 * break), the others the song going along. A chart as busy all through has no peaks: one scene.
 */
function fromNotes(bars: readonly Bar[]): Stretch[] {
  const first = bars.findIndex((b) => b.notes > 0);
  if (first < 0) return [{ kind: 'intro', bar0: 0, bar1: bars.length, energy: 0 }];
  let last = bars.length - 1;
  while (last > first && bars[last].notes === 0) last--;
  const blocks: { bar0: number; bar1: number; density: number }[] = [];
  for (let b = first; b <= last; b += PHRASE_BARS) blocks.push({ bar0: b, bar1: Math.min(last + 1, b + PHRASE_BARS), density: 0 });
  for (const k of blocks) k.density = meanDensity(bars, k.bar0, k.bar1);
  const most = Math.max(1e-6, quantile(blocks.map((k) => k.density), 0.9));
  const middle = Math.max(1e-6, quantile(blocks.map((k) => k.density), 0.5));
  const contrast = most / middle >= NOTES_CONTRAST;
  const stretches: Stretch[] = [];
  if (first > 0) stretches.push({ kind: 'intro', bar0: 0, bar1: first, energy: 0 });
  for (const k of blocks) {
    const share = clamp01(k.density / most);
    const kind: SceneKind = contrast && share >= NOTES_PEAK ? 'peak' : share <= NOTES_QUIET ? 'calm' : 'groove';
    const before = stretches[stretches.length - 1];
    if (before && before.kind === kind && before.bar1 === k.bar0) {
      const bars0 = before.bar1 - before.bar0;
      const bars1 = k.bar1 - k.bar0;
      before.energy = (before.energy * bars0 + share * bars1) / (bars0 + bars1);
      before.bar1 = k.bar1;
    } else stretches.push({ kind, bar0: k.bar0, bar1: k.bar1, energy: share });
  }
  if (last + 1 < bars.length) stretches.push({ kind: 'outro', bar0: last + 1, bar1: bars.length, energy: 0 });
  // the quiet stretches by where they are
  const played = stretches.filter((s) => s.bar1 > first && s.bar0 <= last);
  played.forEach((s, i) => {
    if (s.kind !== 'calm') return;
    if (i === 0 && played.length > 1) s.kind = 'intro';
    else if (i === played.length - 1 && played.length > 1 && last + 1 >= bars.length) s.kind = 'outro';
    else if (i > 0 && i < played.length - 1) s.kind = 'break';
  });
  // (the bars before the first note and a sparse first phrase are one intro, not two that each open the bars)
  const joined: Stretch[] = [];
  for (const s of stretches) {
    const before = joined[joined.length - 1];
    if (before && before.kind === s.kind && before.bar1 === s.bar0 && (s.kind === 'intro' || s.kind === 'outro')) {
      const [bars0, bars1] = [before.bar1 - before.bar0, s.bar1 - s.bar0];
      before.energy = (before.energy * bars0 + s.energy * bars1) / (bars0 + bars1);
      before.bar1 = s.bar1;
    } else joined.push(s);
  }
  return joined;
}

/**
 * The runs of bars, of a phrase or more, in which next to nothing is heard of the song. A stretch that begins clearly
 * louder than the run before it is no part of it, soft as it may still be (a verse after a silent opening).
 */
function lullsOf(named: readonly Stretch[], levels: readonly number[]): [number, number][] {
  const starts = new Set(named.map((s) => s.bar0));
  const out: [number, number][] = [];
  for (let bar = 0; bar < levels.length; bar++) {
    if (levels[bar] >= LULL_FROM) continue;
    const louder = (at: number) => starts.has(at)
      && meanLevel(levels, at, Math.min(levels.length, at + PHRASE_BARS)) >= meanLevel(levels, bar, at) + SAME_WITHIN;
    let to = bar + 1;
    while (to < levels.length && levels[to] < LULL_TO && !louder(to)) to++;
    if (to - bar >= PHRASE_BARS) out.push([bar, to]);
    bar = to - 1;
  }
  return out;
}

const plays = (kind: SceneKind | undefined) => kind === 'groove' || kind === 'peak';

/**
 * The stretches as they sound (a section is cut where its melody changes, which is not always where the drums drop out
 * or come in):
 * - a verse or a chorus is a break where next to nothing is heard of it for a phrase or more;
 * - a quiet stretch is a verse from where the song is back in full, and all of it where nothing has gone quiet at all.
 */
function byEar(named: readonly Stretch[], levels: readonly number[]): Stretch[] {
  const lulls = lullsOf(named, levels);
  const out: Stretch[] = [];
  const add = (kind: SceneKind, bar0: number, bar1: number, energy: number) => {
    const before = out[out.length - 1];
    if (bar1 <= bar0) return;
    // (two breaks in a row are one, and a bar left over beside a break goes on with what came before it)
    if (before && ((kind === 'break' && before.kind === 'break') || (kind === 'groove' && plays(before.kind) && bar1 - bar0 < BACK_BARS))) {
      if (kind === 'break') before.energy = (before.energy * (before.bar1 - before.bar0) + energy * (bar1 - bar0)) / (bar1 - before.bar0);
      before.bar1 = bar1;
    } else out.push({ kind, bar0, bar1, energy });
  };
  /** A stretch of the song going along, without its lulls. */
  const playing = (kind: SceneKind, bar0: number, bar1: number, energy: number) => {
    let from = bar0;
    for (const [a, b] of lulls) {
      const [lull0, lull1] = [Math.max(a, bar0), Math.min(b, bar1)];
      if (lull1 <= lull0) continue;
      add(kind, from, lull0, energy);
      add('break', lull0, lull1, Math.min(energy, meanLevel(levels, lull0, lull1)));
      from = lull1;
    }
    add(kind, from, bar1, energy);
  };
  named.forEach((s, i) => {
    if (s.kind === 'outro' || s.kind === 'build') return add(s.kind, s.bar0, s.bar1, s.energy);
    const [before, after] = [named[i - 1], named[i + 1]];
    if (plays(s.kind)) {
      // (a song that opens on silence has not begun: however short that is, it is not a chorus's first beat)
      let bar0 = s.bar0;
      if (i === 0) while (bar0 < s.bar1 && levels[bar0] < LULL_FROM) bar0++;
      if (bar0 >= s.bar1) bar0 = s.bar0;
      add('intro', s.bar0, bar0, 0);
      return playing(s.kind, bar0, s.bar1, s.energy);
    }
    const level = meanLevel(levels, s.bar0, s.bar1);
    if (s.kind !== 'intro' && plays(before?.kind) && plays(after?.kind) && level >= BACK_FROM
      && level >= Math.min(meanLevel(levels, before.bar0, before.bar1), meanLevel(levels, after.bar0, after.bar1)) - SAME_WITHIN) {
      return playing('groove', s.bar0, s.bar1, Math.max(s.energy, level));
    }
    for (let bar = s.bar0 + 1; bar < s.bar1; bar++) {
      const quiet = meanLevel(levels, s.bar0, bar);
      if (levels[bar] < Math.max(BACK_FROM, quiet + BACK_OVER)) continue;
      let to = bar + 1;
      while (to < s.bar1 && levels[to] >= LULL_TO) to++;
      if (to - bar >= (to === s.bar1 && plays(after?.kind) ? BACK_BARS : PHRASE_BARS)) {
        add(s.kind, s.bar0, bar, Math.min(s.energy, quiet));
        return playing('groove', bar, s.bar1, Math.max(s.energy, meanLevel(levels, bar, to)));
      }
      bar = to;
    }
    add(s.kind, s.bar0, s.bar1, s.energy);
  });
  return out;
}

/**
 * The bars that lead up to each peak are a build: all of a section that does (a pre-chorus), and where the
 * song has none, the last bars of whatever comes before it.
 */
function withBuilds(stretches: Stretch[]): Stretch[] {
  const out: Stretch[] = [];
  for (const s of stretches) {
    const before = out[out.length - 1];
    if (s.kind === 'peak' && before && before.kind !== 'build' && before.kind !== 'peak') {
      const length = before.bar1 - before.bar0;
      const lead = LEAD_BARS.find(([from]) => length >= from)?.[1] ?? 0;
      if (lead > 0) {
        before.bar1 -= lead;
        out.push({ kind: 'build', bar0: before.bar1, bar1: s.bar0, energy: Math.max(before.energy, 0.5 * (before.energy + s.energy)) });
      }
    }
    out.push({ ...s });
  }
  return out;
}

/**
 * After the last note the stage has nothing left to perform: whatever the song still does (a chorus that goes on
 * under no notes, a fade), the bars from the first that starts at the last note's end or after it are one outro,
 * the show's quiet close (show.ts), joined to an outro already under way. A last note on a bar line (a final hit)
 * is that outro's first moment.
 */
function afterNotes(stretches: Stretch[], bars: readonly Bar[], lastMs: number): Stretch[] {
  if (!Number.isFinite(lastMs)) return stretches;
  const cut = bars.findIndex((b) => b.t0 >= lastMs - 1);
  if (cut < 0) return stretches;
  const out: Stretch[] = [];
  for (const s of stretches) {
    if (s.bar0 >= cut) break;
    out.push({ ...s, bar1: Math.min(s.bar1, cut) });
  }
  const before = out[out.length - 1];
  if (before?.kind === 'outro') before.bar1 = bars.length;
  else out.push({ kind: 'outro', bar0: cut, bar1: bars.length, energy: Math.min(before?.energy ?? OUTRO_ENERGY, OUTRO_ENERGY) });
  return out;
}
/** How much of the song's most the bars after the last note are taken to have (no more than what came before them). */
const OUTRO_ENERGY = 0.15;

/** A song's climax is found by its strongest bars, this many in a row. */
const CLIMAX_BARS = 8;
/** Songs build: bars at the end are taken before bars at the start that have up to this much more of a level (2 dB). */
const CLIMAX_LATE = 0.1;
/** Peaks that run into each other and are this close in level are one. */
const AS_LOUD = 0.015;

/**
 * The climax: the peak with the song's strongest bars in a row, and those beside it that go on as loud. (A song with
 * one peak has nothing for it to stand out from.)
 */
function markClimax(scenes: readonly Scene[], levels: readonly number[]): void {
  const peaks = scenes.filter((s) => s.kind === 'peak');
  if (levels.length === 0 || peaks.length < 2) return;
  const joined = (i: number) => i > 0 && i < peaks.length && peaks[i - 1].bar1 === peaks[i].bar0;
  let best = -Infinity;
  let level = 0;
  let middle = 0;
  for (let i = 0, next = 0; i < peaks.length; i = next) {
    next = i + 1;
    while (joined(next)) next++;
    const end = peaks[next - 1].bar1;
    const bars = Math.min(CLIMAX_BARS, end - peaks[i].bar0);
    for (let bar = peaks[i].bar0; bar + bars <= end; bar++) {
      const strong = meanLevel(levels, bar, bar + bars);
      const worth = strong + (CLIMAX_LATE * bar) / levels.length;
      if (worth <= best) continue;
      best = worth;
      level = strong;
      middle = bar + (bars >> 1);
    }
  }
  const asLoud = (s: Scene) => meanLevel(levels, s.bar0, s.bar1) >= level - AS_LOUD;
  let first = peaks.findIndex((s) => middle < s.bar1);
  let last = first;
  while (joined(first) && asLoud(peaks[first - 1])) first--;
  while (joined(last + 1) && asLoud(peaks[last + 1])) last++;
  peaks.forEach((s, i) => {
    s.climax = i >= first && i <= last;
  });
}

/** What the stage reads of a chart. */
export function structureOf(input: StructureInput): Structure {
  const tempo = new TempoMap(input.timing);
  const notes = input.notes;
  let firstMs = NaN;
  let lastMs = NaN;
  for (const n of notes) {
    if (!(n.t >= firstMs)) firstMs = Number.isNaN(firstMs) ? n.t : Math.min(firstMs, n.t);
    const end = n.endT ?? n.t;
    if (!(end <= lastMs)) lastMs = Number.isNaN(lastMs) ? end : Math.max(lastMs, end);
  }
  const durationMs = Math.max(input.durationMs, Number.isNaN(lastMs) ? 0 : lastMs);
  const bars = barsOf(tempo, notes, durationMs);
  const sections = (input.sections ?? []).filter((s) => Number.isFinite(s.startBeat));
  const sectioned = sections.length >= 2 && bars.length > 0 ? fromSections(sections, bars) : [];
  const fromAnalysis = sectioned.length >= 2;
  const levels = input.sound ? barLevels(input.sound, bars, firstMs, lastMs) : [];
  const named = fromAnalysis ? sectioned : bars.length > 0 ? fromNotes(bars) : [];
  const stretches = afterNotes(withBuilds(levels.length > 0 ? byEar(named, levels) : named), bars, lastMs);
  const peaks = stretches.filter((s) => s.kind === 'peak');
  const scenes: Scene[] = stretches
    .filter((s) => s.bar1 > s.bar0)
    .map((s) => {
      const scene: Scene = { kind: s.kind, bar0: s.bar0, bar1: s.bar1, t0: bars[s.bar0].t0, t1: bars[s.bar1 - 1].t1, energy: clamp01(s.energy) };
      if (s.kind === 'peak') {
        scene.peak = peaks.indexOf(s);
        scene.lastPeak = scene.peak === peaks.length - 1;
      }
      return scene;
    });
  markClimax(scenes, levels);
  return {
    tempo, bars, scenes, instants: instantsOf(notes, input.lanes), holds: holdsOf(notes, input.lanes, tempo), firstMs, lastMs, durationMs,
    fromSections: fromAnalysis, heard: input.sound && levels.length > 0 ? { sound: input.sound, levels } : undefined,
  };
}

/** Whether no note begins from `t0` up to (not with) `t1`. */
export function quiet(instants: readonly Instant[], t0: number, t1: number): boolean {
  let lo = 0;
  let hi = instants.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (instants[mid].t < t0) lo = mid + 1;
    else hi = mid;
  }
  return lo >= instants.length || instants[lo].t >= t1;
}

/** How many notes begin from `t0` up to (not with) `t1`. */
export function notesBetween(instants: readonly Instant[], t0: number, t1: number): number {
  let count = 0;
  for (const i of instants) {
    if (i.t >= t1) break;
    if (i.t >= t0) count += i.keys + i.left + i.right;
  }
  return count;
}
