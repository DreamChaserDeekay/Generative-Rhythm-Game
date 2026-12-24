import { describe, expect, it } from 'vitest';
import type { ChartSection, ChartTiming } from '../engine/types';
import type { SongSound } from './sound';
import { lastAtOrBefore, notesBetween, quiet, structureOf, type StageNote } from './structure';

/** 120 BPM in 4/4 from 0: a beat is 500 ms, a bar 2 s. */
const timing: ChartTiming = { offsetMs: 0, tempoMap: [{ beat: 0, bpm: 120 }], meter: [{ measure: 0, beatsPerMeasure: 4 }] };
const BAR = 2000;
const keys4 = Array.from({ length: 4 }, () => ({ kind: 'key' as const }));
const fx6 = [{ kind: 'side' as const }, ...Array.from({ length: 4 }, () => ({ kind: 'key' as const })), { kind: 'side' as const }];

/** `perBeat` notes on every beat of the bars from `bar0` up to `bar1`, walking the lanes. */
function fill(bar0: number, bar1: number, perBeat: number, lanes = 4): StageNote[] {
  const notes: StageNote[] = [];
  for (let beat = bar0 * 4; beat < bar1 * 4; beat++) {
    for (let k = 0; k < perBeat; k++) notes.push({ t: (beat + k / perBeat) * 500, lane: (beat + k) % lanes });
  }
  return notes;
}

const section = (label: string, bar0: number, bar1: number, energy: number): ChartSection => ({ label, startBeat: bar0 * 4, endBeat: bar1 * 4, energy });

describe('a chart with the analysis’s sections', () => {
  const sections = [section('intro', 0, 4, 0), section('verse', 4, 12, 0.6), section('pre-chorus', 12, 16, 0.9), section('chorus', 16, 24, 1), section('bridge', 24, 30, 0.3), section('chorus', 30, 38, 1), section('outro', 38, 42, 0.1)];
  const notes = [...fill(2, 4, 1), ...fill(4, 12, 2), ...fill(12, 16, 3), ...fill(16, 24, 4), ...fill(24, 30, 1), ...fill(30, 38, 4), ...fill(38, 40, 1)];
  const s = structureOf({ notes, lanes: keys4, timing, sections, durationMs: 42 * BAR });

  it('has a scene for each section, named after what it is in the song', () => {
    expect(s.fromSections).toBe(true);
    expect(s.scenes.map((x) => x.kind)).toEqual(['intro', 'groove', 'build', 'peak', 'break', 'build', 'peak', 'outro']);
    // the bars of the song, each in one scene and no other
    expect(s.scenes[0].bar0).toBe(0);
    expect(s.scenes[s.scenes.length - 1].bar1).toBe(s.bars.length);
    for (let i = 1; i < s.scenes.length; i++) expect(s.scenes[i].bar0).toBe(s.scenes[i - 1].bar1);
  });

  it('counts the peaks, and knows the last', () => {
    const peaks = s.scenes.filter((x) => x.kind === 'peak');
    expect(peaks.map((x) => x.peak)).toEqual([0, 1]);
    expect(peaks.map((x) => x.lastPeak)).toEqual([false, true]);
  });

  it('makes the last bars before a peak a build where no section leads up to it', () => {
    // the bridge (6 bars) gives its last bar to the second chorus's build
    const [bridge, build] = [s.scenes[4], s.scenes[5]];
    expect([bridge.bar0, bridge.bar1]).toEqual([24, 29]);
    expect([build.bar0, build.bar1]).toEqual([29, 30]);
    // the pre-chorus is a build as it is: nothing is taken from the verse
    expect([s.scenes[1].bar0, s.scenes[1].bar1, s.scenes[2].bar0, s.scenes[2].bar1]).toEqual([4, 12, 12, 16]);
  });

  it('gives each scene its times and its share of the song’s most', () => {
    const peak = s.scenes[3];
    expect([peak.t0, peak.t1]).toEqual([16 * BAR, 24 * BAR]);
    expect(peak.energy).toBeGreaterThan(s.scenes[1].energy);
    expect(s.scenes[0].energy).toBeLessThan(0.3);
  });

  it('has its peaks where it has the most when no section is named a chorus', () => {
    const plain = sections.map((x) => ({ ...x, label: x.label === 'chorus' || x.label === 'pre-chorus' || x.label === 'bridge' ? 'verse' : x.label }));
    const kinds = structureOf({ notes, lanes: keys4, timing, sections: plain, durationMs: 42 * BAR }).scenes.map((x) => x.kind);
    expect(kinds.filter((k) => k === 'peak')).toHaveLength(2);
  });
});

describe('a song whose sound is at hand', () => {
  const sections = [section('intro', 0, 4, 0), section('verse', 4, 12, 0.6), section('pre-chorus', 12, 16, 0.8), section('chorus', 16, 32, 1), section('bridge', 32, 40, 0.3), section('chorus', 40, 48, 1), section('outro', 48, 52, 0.1)];
  const notes = [...fill(0, 16, 2), ...fill(16, 48, 4), ...fill(48, 52, 1)];
  /** As loud as `level` says of each bar, among a song's 18 dB. */
  const sound = (level: (bar: number) => number): SongSound => ({
    frameMs: 100, onsets: [],
    energy: Array.from({ length: 52 * 20 }, (_, i) => 0.6 + 0.3 * level(Math.floor(i / 20))),
  });
  const within = (bar: number, a: number, b: number) => bar >= a && bar < b;
  const usual = (bar: number) => (bar < 4 ? 0.1 : bar < 16 ? 0.7 : within(bar, 32, 40) ? 0.3 : bar >= 48 ? 0.2 : 1);
  const scenes = (level?: (bar: number) => number) => structureOf({ notes, lanes: keys4, timing, sections, durationMs: 52 * BAR, sound: level && sound(level) })
    .scenes.map((x) => [x.kind, x.bar0, x.bar1]);
  const plain = [['intro', 0, 4], ['groove', 4, 12], ['build', 12, 16], ['peak', 16, 32], ['break', 32, 38], ['build', 38, 40], ['peak', 40, 48], ['outro', 48, 52]];

  it('has the scenes of its sections where it sounds as they are called', () => {
    expect(scenes()).toEqual(plain);
    expect(scenes(usual)).toEqual(plain);
  });

  it('has a break where a chorus falls silent for a phrase, and none for a bar or two', () => {
    expect(scenes((bar) => (within(bar, 24, 28) ? 0.05 : usual(bar)))).toEqual([...plain.slice(0, 3), ['peak', 16, 24], ['break', 24, 27], ['build', 27, 28], ['peak', 28, 32], ...plain.slice(4)]);
    expect(scenes((bar) => (within(bar, 24, 26) ? 0.05 : usual(bar)))).toEqual(plain);
  });

  it('goes along from the bar the song is back in, in an intro or a break', () => {
    expect(scenes((bar) => (within(bar, 34, 40) ? 0.9 : usual(bar))).slice(3)).toEqual([['peak', 16, 32], ['break', 32, 34], ['groove', 34, 39], ['build', 39, 40], ...plain.slice(6)]);
    expect(scenes((bar) => (within(bar, 2, 4) ? 0.8 : usual(bar))).slice(0, 3)).toEqual([['intro', 0, 2], ['groove', 2, 4], ['groove', 4, 12]]);
  });

  it('has no break where nothing has gone quiet', () => {
    expect(scenes((bar) => (within(bar, 32, 40) ? 0.95 : usual(bar))).slice(3, 6)).toEqual([['peak', 16, 32], ['groove', 32, 38], ['build', 38, 40]]);
  });

  it('has not begun while it is silent, whatever its first section is called', () => {
    const named = [section('chorus', 0, 16, 1), section('verse', 16, 32, 0.6), section('chorus', 32, 52, 1)];
    const s = structureOf({ notes, lanes: keys4, timing, sections: named, durationMs: 52 * BAR, sound: sound((bar) => (bar < 2 ? 0 : 1)) });
    expect(s.scenes.slice(0, 2).map((x) => [x.kind, x.bar0, x.bar1])).toEqual([['intro', 0, 2], ['peak', 2, 16]]);
  });

  it('leaves what leads up to a chorus and what comes after the song as they are, and has every bar in one scene', () => {
    for (const level of [() => 1, () => 0.5, (bar: number) => (bar % 8 < 4 ? 0 : 1), (bar: number) => ((bar * 7) % 5) / 4]) {
      const found = scenes(level);
      expect(found.filter(([kind, bar0]) => kind === 'build' && bar0 === 12)).toEqual([['build', 12, 16]]);
      expect(found[found.length - 1]).toEqual(['outro', 48, 52]);
      expect(found[0][1]).toBe(0);
      for (let i = 1; i < found.length; i++) expect(found[i][1]).toBe(found[i - 1][2]);
    }
  });

  it('has its climax where its strongest bars in a row are: the later of two about as loud, all the labels of that chorus', () => {
    const climax = (level: (bar: number) => number, charted = sections) => structureOf({ notes, lanes: keys4, timing, sections: charted, durationMs: 52 * BAR, sound: sound(level) })
      .scenes.filter((x) => x.kind === 'peak').map((x) => [x.bar0, x.climax]);
    expect(climax(usual)).toEqual([[16, false], [40, true]]);
    expect(climax((bar) => (within(bar, 40, 48) ? 0.98 : usual(bar)))).toEqual([[16, false], [40, true]]);
    expect(climax((bar) => (within(bar, 40, 48) ? 0.8 : usual(bar)))).toEqual([[16, true], [40, false]]);
    // (its quiet bars take nothing from the strong ones: by its mean the first would be the softer)
    expect(climax((bar) => (within(bar, 16, 22) && bar % 2 ? 0.3 : within(bar, 40, 48) ? 0.9 : usual(bar)))).toEqual([[16, true], [40, false]]);
    const labels = [...sections.slice(0, 5), section('chorus', 40, 44, 1), section('drop', 44, 48, 1), sections[6]];
    expect(climax(usual, labels)).toEqual([[16, false], [40, true], [44, true]]);
    expect(climax((bar) => (within(bar, 40, 44) ? 0.7 : usual(bar)), labels)).toEqual([[16, true], [40, false], [44, false]]);
    // a song of one chorus has nothing for it to stand out from, and a chart alone does not tell
    expect(climax(usual, [...sections.slice(0, 4), section('verse', 32, 48, 0.6), sections[6]])).toEqual([[16, undefined]]);
    expect(structureOf({ notes, lanes: keys4, timing, sections, durationMs: 52 * BAR }).scenes.some((x) => 'climax' in x)).toBe(false);
  });

  it('goes by its chart alone where the sound says nothing', () => {
    const s = structureOf({ notes, lanes: keys4, timing, sections, durationMs: 52 * BAR, sound: { frameMs: 100, energy: [], onsets: [] } });
    expect(s.heard).toBeUndefined();
    expect(s.scenes.map((x) => [x.kind, x.bar0, x.bar1])).toEqual(plain);
  });
});

describe('sections that overlap', () => {
  // an analysis's sections follow one another; an edited or imported chart's may overlap, or lie one inside another
  const check = (sections: ChartSection[], label: string) => {
    const notes = fill(0, 24, 2);
    const s = structureOf({ notes, lanes: keys4, timing, sections, durationMs: 24 * BAR });
    expect(s.scenes.length, label).toBeGreaterThan(0);
    expect(s.scenes[0].bar0, label).toBe(0);
    expect(s.scenes[s.scenes.length - 1].bar1, label).toBe(s.bars.length);
    for (const scene of s.scenes) expect(scene.bar1, label).toBeGreaterThan(scene.bar0);
    // every bar in one scene and no other: each scene starts where the one before it ends, in bars and in time
    for (let i = 1; i < s.scenes.length; i++) {
      expect(s.scenes[i].bar0, label).toBe(s.scenes[i - 1].bar1);
      expect(s.scenes[i].t0, label).toBeGreaterThanOrEqual(s.scenes[i - 1].t1 - 1e-6);
    }
    return s;
  };

  it('one inside the one before it is left out, and the next starts where that one ends', () => {
    // (the verse runs to bar 12; the bridge lies inside it; the chorus starts at bar 12)
    const s = check([section('intro', 0, 4, 0.1), section('verse', 4, 12, 0.6), section('bridge', 6, 10, 0.2), section('chorus', 12, 20, 1), section('outro', 20, 24, 0.1)], 'inside');
    expect(s.scenes.some((x) => x.kind === 'break')).toBe(false);
  });

  it('one that overlaps the one before it keeps the bars past it', () => {
    check([section('intro', 0, 4, 0.1), section('verse', 4, 12, 0.6), section('chorus', 10, 20, 1), section('outro', 18, 24, 0.1)], 'overlap');
  });

  it('several inside one another, and a last one inside the one before: the song is still covered once', () => {
    check([section('verse', 0, 20, 0.6), section('chorus', 2, 8, 1), section('bridge', 4, 6, 0.2), section('chorus', 6, 18, 1), section('outro', 10, 14, 0.1)], 'nested');
    check([section('verse', 0, 12, 0.6), section('chorus', 12, 24, 1), section('outro', 14, 20, 0.1)], 'last inside');
  });
});

describe('a song that goes on after its last note', () => {
  // a chorus to bar 24 and an outro to bar 30, over notes that stop in bar 20
  const sections = [section('intro', 0, 4, 0), section('verse', 4, 12, 0.6), section('chorus', 12, 24, 1), section('outro', 24, 30, 0.2)];
  const until = (last: StageNote[]) => structureOf({ notes: [...fill(4, 12, 2), ...fill(12, 20, 4), ...last], lanes: keys4, timing, sections, durationMs: 30 * BAR });

  it('is one outro from the first bar after the last note, whatever the song still does', () => {
    // (the last note half a beat before bar 20's line)
    const s = until([]);
    expect(s.lastMs).toBe(20 * BAR - 125);
    expect(s.scenes.map((x) => `${x.kind} ${x.bar0}-${x.bar1}`)).toEqual(['intro 0-4', 'groove 4-10', 'build 10-12', 'peak 12-20', 'outro 20-30']);
    const outro = s.scenes[s.scenes.length - 1];
    expect(outro.t0).toBe(20 * BAR);
    expect(outro.t1).toBe(30 * BAR);
    // quieter than what it follows: the show comes down into it
    expect(outro.energy).toBeLessThan(s.scenes[3].energy);
    expect(s.scenes.filter((x) => x.kind === 'peak').map((x) => x.lastPeak)).toEqual([true]);
  });

  it('begins on the last note itself where that is on a bar line (a final hit)', () => {
    const s = until([{ t: 20 * BAR, lane: 0 }]);
    expect(s.scenes[s.scenes.length - 1]).toMatchObject({ kind: 'outro', bar0: 20, bar1: 30, t0: 20 * BAR });
    // a long note's end counts, not its start
    const held = until([{ t: 20 * BAR, endT: 21 * BAR + 500, lane: 0 }]);
    expect(held.scenes[held.scenes.length - 1]).toMatchObject({ kind: 'outro', bar0: 22, bar1: 30 });
  });

  it('joins an outro already under way, and leaves a song whose notes run to its end as it is', () => {
    const inOutro = structureOf({ notes: [...fill(4, 12, 2), ...fill(12, 24, 4), ...fill(24, 26, 1)], lanes: keys4, timing, sections, durationMs: 30 * BAR });
    expect(inOutro.scenes.map((x) => `${x.kind} ${x.bar0}-${x.bar1}`)).toEqual(['intro 0-4', 'groove 4-10', 'build 10-12', 'peak 12-24', 'outro 24-30']);
    const toTheEnd = structureOf({ notes: [...fill(4, 12, 2), ...fill(12, 30, 4)], lanes: keys4, timing, sections, durationMs: 30 * BAR });
    expect(toTheEnd.scenes.map((x) => `${x.kind} ${x.bar0}-${x.bar1}`)).toEqual(['intro 0-4', 'groove 4-10', 'build 10-12', 'peak 12-24', 'outro 24-30']);
    // (a chorus the notes play right to the song's end stays a peak: no bar is left after them)
    const loudEnd = structureOf({ notes: [...fill(4, 12, 2), ...fill(12, 30, 4)], lanes: keys4, timing, sections: sections.slice(0, 3).concat(section('chorus', 24, 30, 1)), durationMs: 30 * BAR });
    expect(loudEnd.scenes[loudEnd.scenes.length - 1].kind).toBe('peak');
  });
});

describe('a chart without sections (an imported one)', () => {
  it('reads its scenes off its notes: busy stretches are peaks, sparse ones quiet', () => {
    const notes = [...fill(2, 6, 1), ...fill(6, 14, 2), ...fill(14, 22, 5), ...fill(22, 26, 0.5), ...fill(26, 34, 5), ...fill(34, 36, 1)];
    const s = structureOf({ notes, lanes: keys4, timing, sections: [], durationMs: 38 * BAR });
    expect(s.fromSections).toBe(false);
    const kinds = s.scenes.map((x) => x.kind);
    expect(kinds[0]).toBe('intro');
    expect(kinds.filter((k) => k === 'peak')).toHaveLength(2);
    expect(kinds).toContain('build');
    expect(kinds).toContain('break');
    expect(kinds[kinds.length - 1]).toBe('outro');
    // a peak is where the notes are busiest
    const peak = s.scenes.find((x) => x.kind === 'peak')!;
    expect(peak.bar0).toBe(14);
  });

  it('the bars before the first note and a sparse first phrase are one intro', () => {
    // two empty bars, eight sparse ones, then the song proper
    const s = structureOf({ notes: [...fill(2, 10, 0.5), ...fill(10, 26, 2), ...fill(26, 34, 4)], lanes: keys4, timing, durationMs: 34 * BAR });
    expect(s.fromSections).toBe(false);
    expect(s.scenes.filter((x) => x.kind === 'intro').map((x) => `${x.bar0}-${x.bar1}`)).toEqual(['0-10']);
    for (let i = 1; i < s.scenes.length; i++) expect(s.scenes[i].bar0).toBe(s.scenes[i - 1].bar1);
  });

  it('has no peak in a chart as busy all through: one stretch of the song going along', () => {
    const s = structureOf({ notes: fill(0, 32, 2), lanes: keys4, timing, durationMs: 32 * BAR });
    expect(s.scenes.map((x) => x.kind)).toEqual(['groove']);
  });

  it('is an intro alone with no notes at all, and nothing with no bar', () => {
    expect(structureOf({ notes: [], lanes: keys4, timing, durationMs: 8 * BAR }).scenes.map((x) => x.kind)).toEqual(['intro']);
    expect(structureOf({ notes: [], lanes: keys4, timing, durationMs: -1 }).scenes).toEqual([]);
  });
});

describe('the notes as the stage reads them', () => {
  it('counts notes begun together as one moment, the side notes by their side', () => {
    const notes: StageNote[] = [
      { t: 1000, lane: 1 },
      { t: 1004, lane: 2 },
      { t: 1008, lane: 0 },
      { t: 2000, lane: 5 },
      { t: 3000, lane: 3 },
    ];
    const s = structureOf({ notes, lanes: fx6, timing, durationMs: 8000 });
    expect(s.instants).toEqual([
      { t: 1000, keys: 2, left: 1, right: 0 },
      { t: 2000, keys: 0, left: 0, right: 1 },
      { t: 3000, keys: 1, left: 0, right: 0 },
    ]);
  });

  it('keeps the long notes held a beat or more, with where they lie', () => {
    const notes: StageNote[] = [
      { t: 0, endT: 2000, lane: 1 },
      { t: 0, endT: 300, lane: 2 },
      { t: 4000, endT: 6000, lane: 5 },
      { t: 8000, endT: 9000, lane: 4 },
    ];
    const s = structureOf({ notes, lanes: fx6, timing, durationMs: 10_000 });
    expect(s.holds).toEqual([
      { t0: 0, t1: 2000, side: 0, x: -1 },
      { t0: 4000, t1: 6000, side: 1, x: 1 },
      { t0: 8000, t1: 9000, side: 0, x: 1 },
    ]);
    expect([s.firstMs, s.lastMs]).toEqual([0, 9000]);
  });

  it('tells a stretch with no note on its way', () => {
    const { instants } = structureOf({ notes: fill(0, 2, 1), lanes: keys4, timing, durationMs: 8 * BAR });
    expect(quiet(instants, 100, 500)).toBe(true);
    expect(quiet(instants, 100, 501)).toBe(false);
    expect(quiet(instants, 4000, 9000)).toBe(true);
    expect(notesBetween(instants, 0, 2000)).toBe(4);
  });

  it('finds the last start at or before a time', () => {
    expect(lastAtOrBefore([0, 10, 20], -1)).toBe(-1);
    expect(lastAtOrBefore([0, 10, 20], 10)).toBe(1);
    expect(lastAtOrBefore([0, 10, 20], 99)).toBe(2);
    expect(lastAtOrBefore([], 5)).toBe(-1);
  });
});
