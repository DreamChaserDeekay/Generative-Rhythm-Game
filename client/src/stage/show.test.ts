import { describe, expect, it } from 'vitest';
import type { ChartSection, ChartTiming } from '../engine/types';
import { restState, sampleShow, trackAt } from './sample';
import { BEAT_MIN_MS, BETWEEN_BEATS, FLASH_GAP_MS, NEUTRAL, planShow, seedOf, seeded, themeOf, TRACKS, type Show, type StageLevel } from './show';
import type { SongSound, SoundOnset } from './sound';
import { structureOf, type StageNote } from './structure';
import type { VisualProfile } from './visualProfile';

const timingAt = (bpm: number): ChartTiming => ({ offsetMs: 0, tempoMap: [{ beat: 0, bpm }], meter: [{ measure: 0, beatsPerMeasure: 4 }] });
const keys4 = Array.from({ length: 4 }, () => ({ kind: 'key' as const }));
const fx6 = [{ kind: 'side' as const }, ...Array.from({ length: 4 }, () => ({ kind: 'key' as const })), { kind: 'side' as const }];

function fill(bar0: number, bar1: number, perBeat: number, beatMs: number, lanes = 4, first = 0): StageNote[] {
  const notes: StageNote[] = [];
  for (let beat = bar0 * 4; beat < bar1 * 4; beat++) {
    for (let k = 0; k < perBeat; k++) notes.push({ t: (beat + k / perBeat) * beatMs, lane: first + ((beat + k) % lanes) });
  }
  return notes;
}

const section = (label: string, bar0: number, bar1: number, energy: number): ChartSection => ({ label, startBeat: bar0 * 4, endBeat: bar1 * 4, energy });
/** A song at `bpm`: intro, verse, pre-chorus, chorus, bridge, chorus, chorus, outro. */
function song(bpm = 120, level: StageLevel = 'standard', seed = 7, reducedFlash = false) {
  const beat = 60_000 / bpm;
  const bar = 4 * beat;
  const sections = [section('intro', 0, 4, 0), section('verse', 4, 12, 0.6), section('pre-chorus', 12, 16, 0.9), section('chorus', 16, 24, 1), section('bridge', 24, 32, 0.3), section('chorus', 32, 40, 1), section('chorus', 40, 48, 1), section('outro', 48, 52, 0.1)];
  // (each chorus's last bar has one note on its first beat: nothing on its way after it)
  const chorus = (bar0: number) => [...fill(bar0, bar0 + 7, 4, beat), { t: (bar0 + 7) * bar, lane: 0 }];
  const notes = [...fill(2, 4, 1, beat), ...fill(4, 12, 2, beat), ...fill(12, 16, 3, beat), ...chorus(16), ...fill(24, 32, 1, beat), ...chorus(32), ...chorus(40), ...fill(48, 50, 1, beat), { t: 50 * bar, lane: 1 }];
  const s = structureOf({ notes, lanes: keys4, timing: timingAt(bpm), sections, durationMs: 52 * bar });
  return { s, show: planShow(s, { level, seed, reducedFlash }), bar, beat };
}

const hitsOf = (show: Show, kind: string) => show.hits.filter((h) => h.kind === kind);
const at = (show: Show, t: number) => sampleShow(show, t, restState());

describe('jacket camera edit', () => {
  it('starts with a tunnel, then takes the edited camera and the tunnel in turn over a chorus of two labels', () => {
    const { s, show, bar } = song();
    const build = show.shots.filter(q => q.t0 >= 12 * bar && q.t0 < 16 * bar);
    expect(build.map(q => [q.t0 / bar, q.t1 / bar])).toEqual([[12, 14], [14, 16]]);
    expect(build.every(q => q.mode >= 4 && q.whip && q.transMs === 175 && !q.framing)).toBe(true);
    expect(at(show, 6 * bar).backdrop).toBe('prism');
    expect(at(show, 13 * bar).backdrop).toBe('kaleido');
    expect(at(show, 16 * bar)).toMatchObject({ backdropFrom: 'kaleido', backdrop: 'tunnel' });
    const peaks = s.scenes.filter(scene => scene.kind === 'peak');
    expect(peaks.map(p => at(show, p.t1 - 1).backdrop)).toEqual(['tunnel', 'kaleido', 'tunnel']);
    for (const tunnel of [16, 40]) expect(show.shots.some(q => q.t0 < (tunnel + 8) * bar && q.t1 > tunnel * bar)).toBe(false);
    const cuts = show.shots.filter(q => q.t0 >= 32 * bar && q.t0 < 48 * bar);
    expect(cuts.map(q => q.t0 / bar)).toEqual([32, 34, 36, 38]);
    expect(cuts.map(q => q.framing)).toEqual(Array(2).fill(['chorusOut', 'chorusIn']).flat());
    expect(cuts.every(q => q.mode >= 4 && q.whip && q.grade === 0)).toBe(true);
    expect(at(show, 37 * bar).shot.current).toBe(cuts[2]);
    expect(at(show, 33 * bar).shot.current).toBe(cuts[0]);
    expect(show.shots.at(-1)).toMatchObject({ framing: 'outro', poiTo: 5, zoomTo: 1.3 });
  });

  it('divides a long chorus into its two pictures on the heads of its phrases, none of them short, and a pop song’s not at all', () => {
    for (const [bpm, choruses] of [[120, [32, 45]], [174, [64, 24]], [90, [12, 20]], [240, [16, 70]]] as const) {
      const { s, bar } = song(bpm);
      let bar0 = 0;
      const scenes = choruses.flatMap((n) => {
        const pair = [['groove', 8], ['peak', n]] as const;
        return pair.map(([kind, bars]) => {
          const scene = { kind, energy: 1, bar0, bar1: bar0 + bars, t0: bar0 * bar, t1: (bar0 + bars) * bar };
          bar0 += bars;
          return scene;
        });
      });
      const bars = Array.from({ length: bar0 }, (_, i) => ({ ...s.bars[0], t0: i * bar, t1: (i + 1) * bar, beat: i * 4 }));
      const structure = { ...s, scenes, bars, lastMs: bar0 * bar };
      const { backdrops, shots } = planShow(structure, { level: 'standard', seed: 3 });
      scenes.forEach((scene, i) => {
        if (scene.kind !== 'peak') return;
        const parts = backdrops.filter((q) => q.t >= scene.t0 - 1 && q.t < scene.t1 - 1);
        const ends = [...parts.slice(1).map((q) => q.t), scene.t1];
        expect(parts[0].t).toBeCloseTo(scene.t0, 6);
        parts.forEach((q, k) => {
          expect((q.t - scene.t0) / (4 * bar)).toBeCloseTo(Math.round((q.t - scene.t0) / (4 * bar)), 6);
          expect(ends[k] - q.t).toBeGreaterThan(7000);
          expect(ends[k] - q.t).toBeLessThan(26_000);
          // the pictures take turns, the next chorus's first another than this one's
          expect(q.scene).toBe((k + (i > 1 ? 1 : 0)) % 2 === 0 ? 'tunnel' : 'kaleido');
          // (the cover's own camera only where the cover is)
          expect(shots.some((x) => x.t0 < ends[k] - 1 && x.t1 > q.t + 1)).toBe(q.scene === 'kaleido');
        });
        expect(new Set(parts.map((q) => q.variant)).size).toBe(parts.length);
      });
      for (const visualProfile of ['melodic_pop', 'jazz_lounge', 'classical'] as const satisfies VisualProfile[]) {
        const pop = planShow(structure, { level: 'standard', seed: 3, visualProfile }).backdrops;
        expect(pop.map((q) => q.t)).toEqual(scenes.map((x) => x.t0));
      }
    }
  });

  it('moves a verse’s picture on with its bars: a step on each bar line, the shot’s end its last', () => {
    for (const visualProfile of ['electronic_cyber', 'melodic_pop'] as const) {
      const { s, bar } = song();
      const show = planShow(s, { level: 'standard', seed: 7, visualProfile });
      const verse = show.shots.filter(q => q.t0 >= 4 * bar && q.t0 < 12 * bar);
      expect(verse.map(q => q.steps?.map(x => [x.t / bar, x.at]))).toEqual([4, 8].map(b => [0, 1, 2, 3, 4].map(k => [b + k, k / 4])));
      expect(show.shots.filter(q => q.framing || q.whip).every(q => !q.steps)).toBe(true);
      const { phase } = at(show, 5.25 * bar).shot;
      expect(phase - 0.25).toBeGreaterThan(0.4 * 0.25);
      const soft = planShow(s, { level: 'standard', seed: 7, visualProfile, reducedFlash: true });
      expect(at(soft, 5.25 * bar).shot.phase).toBeLessThan(phase);
    }
  });

  it('alternates five separate choruses without consuming the five build lenses', () => {
    const { s, bar } = song();
    const scenes = Array.from({ length: 10 }, (_, i) => ({
      kind: i % 2 ? 'peak' as const : 'build' as const, energy: i % 2 ? 1 : 0.7,
      bar0: i * 2, bar1: i * 2 + 2, t0: i * 2 * bar, t1: (i * 2 + 2) * bar,
    }));
    for (let seed = 0; seed < 20; seed++) {
      const { shots, backdrops } = planShow({ ...s, scenes }, { level: 'standard', seed });
      expect(backdrops.filter((_, i) => i % 2).map(q => q.scene)).toEqual(['tunnel', 'kaleido', 'tunnel', 'kaleido', 'tunnel']);
      expect(shots.filter(q => q.framing).map(q => q.t0 / bar)).toEqual([6, 14]);
      const builds = shots.filter(q => !q.framing);
      expect(builds.map(q => q.t0 / bar)).toEqual([0, 4, 8, 12, 16]);
      expect(builds.map(q => q.mode).sort()).toEqual([4, 5, 6, 7, 8]);
      for (let i = 1; i < shots.length; i++) {
        expect(shots[i].mode).not.toBe(shots[i - 1].mode);
        expect(shots[i].poiFrom).not.toBe(shots[i - 1].poiFrom);
      }
    }
  });

  it('keeps the same shot across a label inside a camera chorus, even without a build', () => {
    const { s, bar } = song();
    const scenes = (['peak', 'groove', 'peak', 'peak', 'break', 'peak'] as const).map((kind, i) => ({
      kind, energy: 1, bar0: i * 3, bar1: i * 3 + 3, t0: i * 3 * bar, t1: (i * 3 + 3) * bar,
    }));
    const show = planShow({ ...s, scenes }, { level: 'standard', seed: 2 });
    expect(show.backdrops.map(q => q.scene)).toEqual(['tunnel', 'prism', 'kaleido', 'kaleido', 'drift', 'tunnel']);
    expect(at(show, 9 * bar).shot).toMatchObject({ progress: 0.5, current: { framing: 'chorusIn' } });
    expect(at(show, 9 * bar - 1).shot.current).toBe(at(show, 9 * bar + 1).shot.current);
  });

  it('keeps the single build push-in and edited chorus in pop', () => {
    const { s, bar } = song();
    const show = planShow(s, { level: 'standard', seed: 7, visualProfile: 'melodic_pop' });
    const verse = show.shots.filter(q => q.t0 >= 4 * bar && q.t0 < 12 * bar);
    expect(verse.map(q => [q.t0 / bar, q.t1 / bar])).toEqual([[4, 8], [8, 12]]);
    expect(verse.every(q => q.mode <= 3 && !q.whip && q.transMs === 750)).toBe(true);
    expect(show.shots.find(q => q.framing === 'build')).toMatchObject({
      poiFrom: verse[1].poiTo, poiTo: verse[1].poiTo, zoomFrom: 1.7, zoomTo: 2.55,
    });
    const first = show.shots.filter(q => q.t0 >= 16 * bar && q.t0 < 24 * bar);
    expect(first.map(q => q.t0 / bar)).toEqual([16, 18, 20, 22]);
    expect(first.every(q => q.mode >= 4 && q.mode <= 6 && q.whip && q.transMs === 175)).toBe(true);
    expect(show.shots.at(-1)).toMatchObject({ framing: 'outro', poiTo: 5, zoomTo: 1.3 });
  });

  it('varies subjects and lenses without adjacent repeats or back-to-back grades', () => {
    for (let seed = 0; seed < 20; seed++) {
      const { s } = song(120, 'standard', seed);
      const { shots } = planShow(s, { level: 'standard', seed, visualProfile: 'melodic_pop' });
      for (let i = 1; i < shots.length; i++) {
        expect(shots[i].mode).not.toBe(shots[i - 1].mode);
        expect(shots[i].poiFrom).not.toBe(shots[i - 1].poiFrom);
        expect(shots.slice(i - 1, i + 3).filter(q => q.grade > 0).length).toBeLessThanOrEqual(1);
        expect(Math.hypot(shots[i].whipDirX, shots[i].whipDirY)).toBeCloseTo(1);
      }
    }
  });

  it('slows a quick two bars, preserves the 2400 ms boundary and softens flash-sensitive cuts', () => {
    for (const bpm of [200, 240]) {
      const { show, bar } = song(bpm);
      const build = show.shots.filter(q => q.t0 >= 12 * bar && q.t0 < 16 * bar);
      expect(build).toHaveLength(bpm === 200 ? 2 : 1);
      const chorus = show.shots.filter(q => q.t0 >= 32 * bar && q.t0 < 48 * bar);
      expect(chorus).toHaveLength(bpm === 200 ? 8 : 4);
    }
    expect(song(140, 'high', 41, true).show.shots.every(q => !q.whip && q.transMs >= 450 && q.grade <= 0.325)).toBe(true);
  });
});

describe('a song’s show', () => {
  it('is the same every time for the same chart, and another song’s is its own', () => {
    expect(song().show).toEqual(song().show);
    expect(themeOf(seedOf('chart-a'))).toEqual(themeOf(seedOf('chart-a')));
    const themes = new Set(Array.from({ length: 40 }, (_, i) => JSON.stringify(themeOf(seedOf(`chart-${i}`)))));
    expect(themes.size).toBeGreaterThan(20);
    const [a, b] = [seeded(5), seeded(5)];
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });

  it('keeps its tracks and hits in time order, and knows how far back a hit still shows', () => {
    const { show } = song();
    for (const track of TRACKS) {
      const keys = show.tracks[track];
      for (let i = 1; i < keys.length; i++) expect(keys[i].t, track).toBeGreaterThanOrEqual(keys[i - 1].t);
    }
    for (let i = 1; i < show.hits.length; i++) expect(show.hits[i].t).toBeGreaterThanOrEqual(show.hits[i - 1].t);
    expect(show.reachMs).toBeGreaterThanOrEqual(900);
  });

  it('starts in its intro’s look before the song does: the bars closed, the backdrop dim', () => {
    const { show } = song();
    const before = at(show, -5000);
    expect(before.letterbox).toBeGreaterThan(0.5);
    expect(before.glow).toBeLessThan(NEUTRAL.glow);
    expect(before.flash).toBe(0);
  });

  it('opens the bars as the song gets under way', () => {
    const { show, bar } = song();
    expect(at(show, 4 * bar + 10).letterbox).toBeCloseTo(0, 5);
  });
});

describe('a show that goes with the song’s sound', () => {
  /** The same song with its sound: how loud each bar is (among a song's 18 dB), and the beats of a bar something is struck on, how hard. */
  function heardSong(bpm: number, level: (bar: number) => number, struck: (bar: number) => [beat: number, strength: number][], options: Partial<Parameters<typeof planShow>[1]> = {}) {
    const beat = 60_000 / bpm;
    const bar = 4 * beat;
    const plain = song(bpm);
    const onsets = Array.from({ length: 52 }, (_, b) => struck(b).map(([k, strength]): SoundOnset => [(4 * b + k) * beat, strength, 0.5, 0.2])).flat();
    const sound: SongSound = { frameMs: 100, energy: Array.from({ length: Math.ceil((52 * bar) / 100) }, (_, i) => 0.6 + 0.3 * level(Math.floor(((i + 0.5) * 100) / bar))), onsets };
    const chart = plain.s;
    const notes = chart.instants.map((x) => ({ t: x.t, lane: 0 }));
    const sections = [section('intro', 0, 4, 0), section('verse', 4, 12, 0.6), section('pre-chorus', 12, 16, 0.9), section('chorus', 16, 24, 1), section('bridge', 24, 32, 0.3), section('chorus', 32, 40, 1), section('chorus', 40, 48, 1), section('outro', 48, 52, 0.1)];
    const s = structureOf({ notes, lanes: keys4, timing: timingAt(bpm), sections, durationMs: 52 * bar, sound });
    return { s, show: planShow(s, { level: 'standard', seed: 7, ...options }), bar, beat };
  }
  const usual = (bar: number) => (bar < 4 ? 0.1 : bar < 16 ? 0.7 : bar >= 24 && bar < 32 ? 0.2 : bar >= 48 ? 0.2 : 1);
  /** A song with its hard hits off the beat: on 1, the half after 2, and 4. */
  const syncopated = (): [number, number][] => [[0, 1], [0.5, 0.2], [1, 0.25], [1.5, 1], [2, 0.25], [2.5, 0.2], [3, 1], [3.5, 0.2]];

  it('beats on what is struck, as hard as that is, and not on the beats it leaves empty', () => {
    const { show, bar, beat } = heardSong(120, usual, syncopated);
    const inBar = (kind: string, b: number, least = 0) => hitsOf(show, kind).filter((h) => h.a >= least && h.t >= b * bar - 1 && h.t < (b + 1) * bar - 1).map((h) => (h.t - b * bar) / beat);
    // (a chorus's bar and a verse's, no phrase's first)
    expect(inBar('bump', 18, 0.04)).toEqual([0, 1.5, 3]);
    expect(inBar('pulse', 18, 0.9)).toEqual([0, 1.5, 3]);
    expect(inBar('pulse', 6, 0.6)).toEqual([0, 1.5, 3]);
    // without the sound it is every beat alike
    const plain = hitsOf(song().show, 'pulse').filter((h) => h.t >= 18 * bar - 1 && h.t < 19 * bar - 1);
    expect(plain.map((h) => (h.t - 18 * bar) / beat)).toEqual([0, 1, 2, 3]);
  });

  it('never beats more than three times a second, nor hard or with a flash more than twice, whatever is struck and however the song goes', () => {
    const roll = () => Array.from({ length: 32 }, (_, i): [number, number] => [i / 8, 0.3 + 0.7 * ((i * 5) % 7) / 6]);
    for (const bpm of [90, 128, 174, 200, 240]) {
      for (const level of [usual, (bar: number) => (bar % 2 ? 1 : 0.2), (bar: number) => ((bar * 7) % 5) / 4]) {
        const { show, s } = heardSong(bpm, level, roll, { level: 'high' });
        const builds = s.scenes.filter((x) => x.kind === 'build');
        // (a build's last bar beats on the half beats, too faint to count: "a build and its drop")
        const beats = hitsOf(show, 'pulse').filter((h) => !builds.some((b) => h.t > b.t1 - (b.t1 - b.t0) / (b.bar1 - b.bar0) - 1 && h.t < b.t1 - 1)).map((h) => h.t);
        for (let i = 1; i < beats.length; i++) expect(beats[i] - beats[i - 1], `${bpm} BPM at ${beats[i]}`).toBeGreaterThanOrEqual(BEAT_MIN_MS - 1.5);
        const flashes = show.hits.filter((h) => h.kind === 'flash').map((h) => h.t);
        for (let i = 1; i < flashes.length; i++) expect(flashes[i] - flashes[i - 1]).toBeGreaterThanOrEqual(FLASH_GAP_MS);
        const hard = hitsOf(show, 'pulse').filter((h) => h.a > BETWEEN_BEATS).map((h) => h.t);
        for (let i = 1; i < hard.length; i++) expect(hard[i] - hard[i - 1], `${bpm} BPM at ${hard[i]}`).toBeGreaterThanOrEqual(FLASH_GAP_MS - 1);
      }
    }
    // (the harder of two so close is the one that keeps its light)
    const { show, bar, beat } = heardSong(150, usual, () => [[0, 0.7], [1, 1], [2, 0.7], [3, 1]]);
    const inBar = hitsOf(show, 'pulse').filter((h) => h.t >= 18 * bar - 1 && h.t < 19 * bar - 1);
    expect(inBar.map((h) => [Math.round((h.t - 18 * bar) / beat), h.a > BETWEEN_BEATS])).toEqual([[0, false], [1, true], [2, false], [3, true]]);
  });

  it('dims within a beat where the song falls away in a verse, and is back at once with it', () => {
    const { show, bar, beat, s } = heardSong(120, (b) => (b === 7 || b === 8 ? 0.1 : usual(b)), syncopated);
    expect(s.scenes.map((x) => x.kind)).toEqual(['intro', 'groove', 'build', 'peak', 'break', 'build', 'peak', 'peak', 'outro']);
    const before = at(show, 7 * bar - 100), away = at(show, 7 * bar + beat + 50), back = at(show, 9 * bar + 1);
    expect(away.glow).toBeLessThan(before.glow - 0.25);
    expect(away.speed).toBeLessThan(0.7 * before.speed);
    expect(away.sat).toBeLessThan(before.sat);
    expect(back.glow).toBeCloseTo(before.glow, 1);
    // its return is a moment of its own, the bar line it fell away on is none
    expect(hitsOf(show, 'burst').some((h) => Math.abs(h.t - 9 * bar) < 1)).toBe(true);
    expect(hitsOf(show, 'burst').some((h) => Math.abs(h.t - 7 * bar) < 1)).toBe(false);
  });

  it('holds the light where the song is as loud as it was, and keeps a chorus over a verse over a quiet stretch', () => {
    const { show, bar } = heardSong(120, usual, syncopated);
    const light = (b: number) => at(show, b * bar - 1).glow;
    expect(light(7)).toBeCloseTo(light(11), 6);
    expect(light(23)).toBeGreaterThan(light(11) + 0.2);
    expect(light(11)).toBeGreaterThan(light(29) + 0.1);
    // a drop's look is there on its first beat, as without the sound
    expect(at(show, 16 * bar)).toMatchObject({ dim: 0, letterbox: 0 });
    expect(at(show, 16 * bar).glow).toBeCloseTo(light(23), 6);
  });

  it('keeps its strongest look for the climax: the choruses on the way there are between it and a verse', () => {
    const { show, bar, s } = heardSong(120, usual, syncopated);
    expect(s.scenes.filter((x) => x.kind === 'peak').map((x) => x.climax)).toEqual([false, true, true]);
    const [verse, chorus, climax] = [11, 23, 39].map((b) => ({ ...at(show, b * bar - 1) }));
    for (const track of ['glow', 'speed', 'sat', 'lines'] as const) {
      expect(chorus[track], track).toBeGreaterThan(verse[track]);
      expect((climax[track] - verse[track]) / (chorus[track] - verse[track]), track).toBeGreaterThan(1.5);
    }
    // there on its first beat, and its beats land harder
    expect(at(show, 32 * bar).glow).toBeCloseTo(climax.glow, 6);
    const hardest = (b: number) => Math.max(...hitsOf(show, 'bump').filter((h) => h.t >= b * bar - 1 && h.t < (b + 1) * bar - 1).map((h) => h.a));
    expect(hardest(34)).toBeGreaterThan(1.3 * hardest(18));
    // it opens on the tunnel, whichever of a song's choruses it is, and the two pictures still take turns
    expect([17, 33, 41].map((b) => at(show, b * bar).backdrop)).toEqual(['kaleido', 'tunnel', 'kaleido']);
    const early = heardSong(120, (b) => (b >= 32 && b < 48 ? 0.8 : usual(b)), syncopated).show;
    expect([17, 33, 41].map((b) => at(early, b * bar).backdrop)).toEqual(['tunnel', 'kaleido', 'tunnel']);
    // where the chorus goes on softer after it, the look comes down over a bar
    const past = heardSong(120, (b) => (b >= 40 && b < 48 ? 0.85 : usual(b)), syncopated).show;
    expect(at(past, 40 * bar).glow).toBeCloseTo(climax.glow, 1);
    expect(at(past, 41 * bar).glow).toBeLessThan(climax.glow - 0.15);
    // the chart alone does not tell which it is: every chorus has all of it
    const plain = song().show;
    expect(at(plain, 23 * bar - 1).glow).toBeCloseTo(at(plain, 39 * bar - 1).glow, 6);
  });

  it('breathes on what is struck in a quiet stretch, not on more than every other beat', () => {
    const { show, bar, beat } = heardSong(120, usual, (b) => (b >= 24 && b < 32 ? [[0, 0.3], [2, 0.9], [3, 0.2]] : syncopated()));
    const breaths = hitsOf(show, 'pulse').filter((h) => h.t >= 25 * bar - 1 && h.t < 27 * bar - 1);
    const hard = breaths.filter((h) => h.a > 0.4).map((h) => (h.t - 25 * bar) / beat);
    expect(hard).toEqual([2, 6]);
    for (let i = 1; i < breaths.length; i++) expect(breaths[i].t - breaths[i - 1].t).toBeGreaterThanOrEqual(1.5 * beat - 1);
  });

  it('is the same every time, and the chart’s own where nothing is heard', () => {
    const args = [128, usual, syncopated] as const;
    expect(heardSong(...args).show).toEqual(heardSong(...args).show);
    const { s } = song();
    expect(s.heard).toBeUndefined();
  });
});

describe('a build and its drop', () => {
  const { show, bar, beat } = song();
  const drop = 16 * bar;

  it('closes in through the build: nearer, the colour draining, the bars closing, the lines coming', () => {
    const [early, late] = [at(show, 12 * bar + 100), at(show, drop - beat - 10)];
    expect(late.zoom).toBeGreaterThan(early.zoom + 0.05);
    expect(late.sat).toBeLessThan(0.6);
    expect(late.letterbox).toBeGreaterThan(early.letterbox + 0.3);
    expect(late.lines).toBeGreaterThan(early.lines + 0.3);
    expect(late.shake).toBeGreaterThan(0);
    // level: a build does not lean
    expect(Math.abs(at(show, drop - 2 * beat).roll)).toBeLessThan(1);
  });

  it('holds its breath on the last beat: the backdrop alone goes dark', () => {
    const breath = at(show, drop - beat / 2);
    expect(breath.dim).toBeCloseTo(1, 5);
    expect(breath.flash).toBe(0);
  });

  it('hits on the drop’s first beat: light, a burst, the backdrop’s beat, the look thrown open', () => {
    const hit = at(show, drop + 5);
    expect(hit.flash).toBeGreaterThan(0.3);
    expect(hit.burstLight).toBeGreaterThan(0.8);
    expect(hit.pulse).toBeGreaterThan(1);
    expect(hit.dim).toBe(0);
    expect(hit.letterbox).toBe(0);
    expect(hit.sat).toBeGreaterThan(1.3);
    // the view is thrown out from where the build had it (or jumps in, by the drop's own hit): it moves at once
    expect(Math.abs(hit.zoom - at(show, drop - 1).zoom)).toBeGreaterThan(0.05);
    // and the flash is gone within a second
    expect(at(show, drop + 1000).flash).toBe(0);
  });

  it('gives each peak a hit of its own', () => {
    const first = hitsOf(show, 'flash').find((h) => h.t === drop)!;
    const second = hitsOf(show, 'flash').find((h) => h.t === 32 * bar)!;
    const moves = (t: number) => show.hits.filter((h) => h.t === t && ['punch', 'bump', 'kick', 'shake', 'chroma'].includes(h.kind)).map((h) => `${h.kind}:${h.a.toFixed(3)}:${h.ms}`).join(' ');
    expect(first && second).toBeTruthy();
    expect(moves(drop)).not.toEqual(moves(32 * bar));
  });

  it('shows every beat of a peak, and a verse’s bar lines only', () => {
    const bumps = hitsOf(show, 'bump').map((h) => h.t);
    // (all 32 of its beats but the first, which has the drop's own hit)
    const inPeak = bumps.filter((t) => t >= drop && t < 24 * bar);
    expect(inPeak).toHaveLength(31);
    expect(inPeak[0]).toBe(drop + beat);
    // a verse: a bump a bar (its chords land between them, none on a peak's own beats)
    const onBars = bumps.filter((t) => t >= 4 * bar && t < 12 * bar && t % bar === 0);
    expect(onBars).toHaveLength(8);
  });
});

describe('the quiet stretches', () => {
  it('make one slow move through a break, wide and with space', () => {
    const { show, bar } = song();
    const [a, b] = [at(show, 25 * bar + 100), at(show, 31 * bar)];
    expect(a.zoom).toBeLessThan(-0.05);
    expect(a.letterbox).toBeGreaterThan(0.3);
    // from one lean to its opposite, slowly: no kick, no bump on the way
    expect(Math.sign(a.roll)).not.toBe(Math.sign(b.roll));
    expect(hitsOf(show, 'kick').some((h) => h.t > 24.5 * bar && h.t < 30 * bar)).toBe(false);
    expect(hitsOf(show, 'bump').some((h) => h.t > 24.5 * bar && h.t < 30 * bar)).toBe(false);
  });

  it('ends on the last note, then lets the colour go', () => {
    const { show, bar } = song();
    const last = 50 * bar;
    expect(hitsOf(show, 'burst').some((h) => h.t === last)).toBe(true);
    expect(at(show, last + 3000).sat).toBeLessThan(0.7);
  });

  it('a last note held on has two moments: the hit where it is struck, and a close of its own where it is let go', () => {
    // a verse, then one long note from bar 8's line, held for two bars: the play ends where it is let go
    const beat = 500;
    const bar = 2000;
    const [struck, letGo] = [8 * bar, 10 * bar];
    const notes = [...fill(0, 8, 2, beat), { t: struck, endT: letGo, lane: 1 }];
    const s = structureOf({ notes, lanes: keys4, timing: timingAt(120), durationMs: 10 * bar + 500 });
    expect(s.lastMs).toBe(letGo);
    const show = planShow(s, { level: 'standard', seed: 7 });
    const kinds = (t: number) => show.hits.filter((h) => h.t === t).map((h) => h.kind).sort();
    // the hit on its start is the song's: a white light, the view thrown in, the burst
    expect(kinds(struck)).toEqual(expect.arrayContaining(['bump', 'burst', 'flash', 'pulse']));
    expect(show.hits.find((h) => h.t === struck && h.kind === 'flash')).toMatchObject({ tone: 0 });
    // and its end has light out of the lane's far end and a breath of the song's colour: less than the hit, never white
    expect(kinds(letGo)).toEqual(['bump', 'burst', 'flash', 'pulse']);
    const [first, close] = [struck, letGo].map((t) => Object.fromEntries(show.hits.filter((h) => h.t === t).map((h) => [h.kind, h])));
    expect(close.flash.tone).toBe(1);
    expect(close.flash.a).toBeLessThan(first.flash.a);
    expect(close.bump.a).toBeLessThan(first.bump.a);
    expect(at(show, letGo + 60).burstLight).toBeGreaterThan(0.5);
    // nothing is performed after it, and the colour goes from there
    expect(show.hits.filter((h) => h.t > letGo + 1 && h.kind !== 'pulse')).toEqual([]);
    expect(at(show, letGo + 3000).sat).toBeLessThan(0.7);
    // a last note that is a tap, or held for less than a beat, has the one moment
    const tap = structureOf({ notes: [...fill(0, 8, 2, beat), { t: struck, endT: struck + 300, lane: 1 }], lanes: keys4, timing: timingAt(120), durationMs: 10 * bar });
    const short = planShow(tap, { level: 'standard', seed: 7 });
    expect(short.hits.filter((h) => h.kind === 'burst' && h.t >= struck).map((h) => h.t)).toEqual([struck]);
  });
});

describe('what keeps the notes readable and the light safe', () => {
  it('never starts a flash within half a second of another, at any level', () => {
    for (const level of ['low', 'standard', 'high'] as const) {
      for (const bpm of [90, 128, 200]) {
        const flashes = song(bpm, level).show.hits.filter((h) => h.kind === 'flash' || h.kind === 'invert').map((h) => h.t);
        for (let i = 1; i < flashes.length; i++) expect(flashes[i] - flashes[i - 1], `${level} ${bpm}`).toBeGreaterThanOrEqual(FLASH_GAP_MS);
      }
    }
  });

  it('shows every other beat of a tempo too fast to show each: nothing comes more than three times a second', () => {
    const { show, bar, beat } = song(200);
    expect(beat).toBeLessThan(BEAT_MIN_MS);
    for (const kind of ['bump', 'pulse'] as const) {
      const times = hitsOf(show, kind).map((h) => h.t).filter((t) => t >= 16 * bar && t < 23 * bar);
      for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1], kind).toBeGreaterThanOrEqual(BEAT_MIN_MS);
    }
  });

  it('turns the lane right round only at the high level, and only where no note is on its way', () => {
    expect(hitsOf(song(120, 'low').show, 'spin')).toHaveLength(0);
    expect(hitsOf(song(120, 'standard').show, 'spin')).toHaveLength(0);
    const { s, show } = song(120, 'high');
    const spins = hitsOf(show, 'spin');
    expect(spins.length).toBeGreaterThan(0);
    for (const spin of spins) {
      const coming = s.instants.filter((i) => i.t > spin.t + 300 && i.t < spin.t + spin.ms);
      expect(coming).toEqual([]);
    }
  });

  it('has no spin where the camera is turned too far down for a whole turn: the lower levels’ moves in its place', () => {
    const beat = 500;
    const bar = 4 * beat;
    const sections = [section('intro', 0, 4, 0), section('verse', 4, 12, 0.6), section('pre-chorus', 12, 16, 0.9), section('chorus', 16, 24, 1), section('bridge', 24, 32, 0.3), section('chorus', 32, 40, 1), section('chorus', 40, 48, 1), section('outro', 48, 52, 0.2)];
    const chorus = (bar0: number) => [...fill(bar0, bar0 + 7, 4, beat), { t: (bar0 + 7) * bar, lane: 0 }];
    const notes = [...fill(2, 4, 1, beat), ...fill(4, 12, 2, beat), ...fill(12, 16, 3, beat), ...chorus(16), ...fill(24, 32, 1, beat), ...chorus(32), ...chorus(40), ...fill(48, 50, 1, beat), { t: 50 * bar, lane: 1 }];
    const s = structureOf({ notes, lanes: keys4, timing: timingAt(120), sections, durationMs: 52 * bar });
    const turning = planShow(s, { level: 'high', seed: 7 });
    const level = planShow(s, { level: 'high', seed: 7, spins: false });
    const spins = hitsOf(turning, 'spin');
    expect(spins.length).toBeGreaterThan(0);
    expect(hitsOf(level, 'spin')).toHaveLength(0);
    // where a spin was, the camera still does something there: a push toward the next phrase, or a drop's kick
    for (const spin of spins) expect(level.hits.some((h) => (h.kind === 'push' || h.kind === 'kick') && h.t >= spin.t && h.t < spin.t + bar)).toBe(true);
  });

  it('a drop’s negative keeps the flash of its own moment (they are one light), and the gap after them holds', () => {
    // (a seed whose first drop is the slam: the view jumps in, the song's colour, the picture in negative)
    let found = 0;
    for (let seed = 1; seed < 60 && found < 3; seed++) {
      const { show } = song(120, 'high', seed);
      for (const negative of hitsOf(show, 'invert')) {
        found++;
        const flashes = hitsOf(show, 'flash');
        expect(flashes.some((f) => Math.abs(f.t - negative.t) <= 1)).toBe(true);
        // no other light begins within the gap of them
        expect(flashes.filter((f) => Math.abs(f.t - negative.t) > 1 && Math.abs(f.t - negative.t) < FLASH_GAP_MS)).toEqual([]);
      }
    }
    expect(found).toBeGreaterThan(0);
  });

  it('has the negative and the colours pulled apart only without 번쩍임 줄이기, and its flashes far fainter with it', () => {
    const full = song(120, 'high').show;
    const reduced = song(120, 'high', 7, true).show;
    expect(hitsOf(reduced, 'invert')).toHaveLength(0);
    expect(hitsOf(reduced, 'chroma')).toHaveLength(0);
    const most = (show: Show) => Math.max(...hitsOf(show, 'flash').map((h) => h.a));
    expect(most(reduced)).toBeLessThan(0.4 * most(full));
    expect(most(reduced)).toBeLessThan(0.3);
  });

  it('moves the camera less at a lower level and more at a higher, the look the same', () => {
    const drop = (level: StageLevel) => {
      const { show, bar, beat } = song(120, level);
      return at(show, 16 * bar - beat - 10);
    };
    const [low, standard, high] = [drop('low'), drop('standard'), drop('high')];
    expect(low.zoom).toBeLessThan(standard.zoom);
    expect(standard.zoom).toBeLessThan(high.zoom);
    expect(low.letterbox).toBeCloseTo(standard.letterbox, 5);
    expect(low.lines).toBeCloseTo(high.lines, 5);
  });

  it('leans the lane less where the notes are busier', () => {
    const lean = (perBeat: number) => {
      const beat = 500;
      const notes = fill(0, 16, perBeat, beat);
      const s = structureOf({ notes, lanes: keys4, timing: timingAt(120), sections: [section('verse', 0, 8, 0.5), section('verse', 8, 16, 0.5)], durationMs: 32_000 });
      return Math.abs(sampleShow(planShow(s, { level: 'standard', seed: 3 }), 4000 + 1500, restState()).roll);
    };
    expect(lean(8)).toBeLessThan(lean(1));
    expect(lean(1)).toBeGreaterThan(1);
  });
});

describe('what the notes themselves do', () => {
  it('leans the lane toward a side long note while it is held, as a laser does, and lets go after', () => {
    const beat = 500;
    const notes: StageNote[] = [...fill(0, 8, 1, beat, 4, 1), { t: 8000, endT: 10_000, lane: 5 }, { t: 12_000, endT: 14_000, lane: 0 }];
    const s = structureOf({ notes, lanes: fx6, timing: timingAt(120), sections: [section('verse', 0, 4, 0.5), section('verse', 4, 8, 0.5)], durationMs: 16_000 });
    const show = planShow(s, { level: 'standard', seed: 3 });
    const leans = hitsOf(show, 'lean');
    expect(leans.map((h) => h.dir)).toEqual([1, -1]);
    // (it starts ahead of the note)
    expect(leans[0].t).toBeLessThan(8000);
    const base = (t: number) => sampleShow(planShow(structureOf({ notes: notes.slice(0, -2), lanes: fx6, timing: timingAt(120), sections: [section('verse', 0, 4, 0.5), section('verse', 4, 8, 0.5)], durationMs: 16_000 }), { level: 'standard', seed: 3 }), t, restState()).roll;
    expect(at(show, 9000).roll - base(9000)).toBeGreaterThan(3);
    expect(at(show, 13_000).roll - base(13_000)).toBeLessThan(-3);
    expect(Math.abs(at(show, 11_000).roll - base(11_000))).toBeLessThan(0.01);
  });

  it('lands a chord harder than a single note', () => {
    const beat = 500;
    const single = fill(0, 8, 1, beat);
    const chords = [...single, { t: 4000, lane: 1 }, { t: 4000, lane: 2 }, { t: 4000, lane: 3 }];
    const sections = [section('verse', 0, 4, 0.5), section('verse', 4, 8, 0.5)];
    const plan = (notes: StageNote[]) => planShow(structureOf({ notes, lanes: keys4, timing: timingAt(120), sections, durationMs: 16_000 }), { level: 'standard', seed: 3 });
    expect(hitsOf(plan(chords), 'shake').some((h) => h.t === 4000)).toBe(true);
    expect(hitsOf(plan(single), 'shake').some((h) => h.t === 4000)).toBe(false);
  });
});

describe('a move the one before it left no room for', () => {
  /** Whether a track jumps to another value in no time between `t0` and `t1` (a step it was not asked for). */
  const jumps = (show: Show, track: (typeof TRACKS)[number], t0: number, t1: number): number[] =>
    show.tracks[track].flatMap((k, i, keys) => (i > 0 && k.ease === 'step' && k.t >= t0 && k.t <= t1 && Math.abs(k.v - keys[i - 1].v) > 1e-9 ? [k.t] : []));

  it('a quiet scene of one long bar leans one way and does not flip at its end', () => {
    // 40 BPM: a bar is 6 s. A bridge of one bar between two verses.
    const beat = 1500;
    const bar = 6000;
    const sections = [section('verse', 0, 4, 0.6), section('bridge', 4, 5, 0.2), section('verse', 5, 9, 0.6)];
    const notes = [...fill(0, 4, 2, beat), ...fill(4, 5, 1, beat), ...fill(5, 9, 2, beat)];
    const s = structureOf({ notes, lanes: keys4, timing: timingAt(40), sections, durationMs: 9 * bar });
    expect(s.scenes[1]).toMatchObject({ kind: 'break', t0: 4 * bar, t1: 5 * bar });
    const show = planShow(s, { level: 'high', seed: 7 });
    expect(jumps(show, 'roll', 4 * bar, 5 * bar + 1)).toEqual([]);
  });

  it('takes a moment all the same: the bars of an intro of one bar open, they do not snap', () => {
    // a quiet first phrase read off the notes after a busy pickup makes no such scene; the sections can: a
    // one-bar intro after a verse (a second "intro" in the song), its look still coming as it ends. What comes
    // after it here is the song going along (a verse of three bars: too short to be taken for a peak).
    const beat = 500;
    const bar = 2000;
    const sections = [section('verse', 0, 4, 0.8), section('intro', 4, 5, 0.1), section('verse', 5, 8, 0.8)];
    const notes = [...fill(0, 4, 2, beat), ...fill(5, 8, 2, beat)];
    const s = structureOf({ notes, lanes: keys4, timing: timingAt(120), sections, durationMs: 8 * bar });
    expect(s.scenes.map((x) => x.kind).slice(-2)).toEqual(['intro', 'groove']);
    const show = planShow(s, { level: 'standard', seed: 7 });
    expect(jumps(show, 'letterbox', 4 * bar, 8 * bar)).toEqual([]);
    // (the bars are still closing as the intro ends, and open in a moment after it)
    expect(at(show, 5 * bar - 1).letterbox).toBeGreaterThan(0.5);
    expect(at(show, 5 * bar + 400).letterbox).toBe(0);
    for (const track of ['zoom', 'sat', 'glow', 'vignette', 'speed'] as const) expect(jumps(show, track, 4 * bar + 1, 5 * bar - 1), track).toEqual([]);
  });

  it('never holds a drop’s look back: the bars of a one-bar intro before a drop are open on the drop’s first beat', () => {
    // the same one-bar intro, with a drop after it (a verse of four bars with the song's most is its peak). The
    // intro's own opening had no room and was to end a moment after the drop began: the drop's look is a jump,
    // and is there on its first beat whatever the move before it still had to do.
    const beat = 500;
    const bar = 2000;
    const sections = [section('verse', 0, 4, 0.8), section('intro', 4, 5, 0.1), section('verse', 5, 9, 0.8)];
    const notes = [...fill(0, 4, 2, beat), ...fill(5, 9, 2, beat)];
    const s = structureOf({ notes, lanes: keys4, timing: timingAt(120), sections, durationMs: 9 * bar });
    expect(s.scenes.map((x) => x.kind).slice(-2)).toEqual(['intro', 'peak']);
    const show = planShow(s, { level: 'standard', seed: 7 });
    const drop = 5 * bar;
    expect(at(show, drop - 1).letterbox).toBeGreaterThan(0.5);
    expect(at(show, drop).letterbox).toBe(0);
    expect(at(show, drop).dim).toBe(0);
    // every track still in time order
    for (const track of TRACKS) {
      const keys = show.tracks[track];
      for (let i = 1; i < keys.length; i++) expect(keys[i].t, track).toBeGreaterThanOrEqual(keys[i - 1].t);
    }
  });

  it('whatever the song: every drop has its look on its first beat, and no two scenes share a bar', () => {
    // songs made up by number: tempos, metres, tempo changes, sections of one bar to eight in any order
    let drops = 0;
    for (let seed = 1; seed <= 150; seed++) {
      const r = seeded(seed);
      const beats = [3, 4, 4, 4, 5, 7][Math.floor(r() * 6)];
      const tempoMap = [{ beat: 0, bpm: 80 + Math.floor(r() * 160) }];
      for (let k = Math.floor(r() * 4); k > 0; k--) tempoMap.push({ beat: Math.floor(8 + r() * 200), bpm: 60 + Math.floor(r() * 200) });
      tempoMap.sort((a, b) => a.beat - b.beat);
      const timing: ChartTiming = { offsetMs: Math.floor(r() * 400), tempoMap, meter: [{ measure: 0, beatsPerMeasure: beats }] };
      const msOf = (beat: number) => {
        let ms = timing.offsetMs;
        tempoMap.forEach((m, i) => {
          const to = tempoMap[i + 1]?.beat ?? Infinity;
          if (beat > m.beat) ms += ((Math.min(beat, to) - m.beat) * 60_000) / m.bpm;
        });
        return ms;
      };
      const labels = ['intro', 'verse', 'pre-chorus', 'chorus', 'bridge', 'drop', 'outro', 'verse', 'chorus'];
      const sections: ChartSection[] = [];
      let bar = 0;
      for (let k = 3 + Math.floor(r() * 9); k > 0; k--) {
        const length = 1 + Math.floor(r() * 8);
        const label = sections.length === 0 ? 'intro' : labels[Math.floor(r() * labels.length)];
        sections.push({ label, startBeat: bar * beats, endBeat: (bar + length) * beats, energy: label === 'chorus' || label === 'drop' ? 0.8 + 0.2 * r() : 0.7 * r() });
        bar += length;
      }
      const notes: StageNote[] = [];
      for (const x of sections) {
        const step = x.energy > 0.75 ? 0.5 : x.energy > 0.4 ? 1 : 2;
        for (let b = x.startBeat; b < (x.endBeat ?? 0); b += step) if (r() < 0.9) notes.push({ t: msOf(b), lane: Math.floor(r() * 4) });
      }
      if (notes.length === 0) continue;
      for (const withSections of [true, false]) {
        const s = structureOf({ notes, lanes: keys4, timing, sections: withSections ? sections : undefined, durationMs: msOf(bar * beats) + 2000 });
        for (let i = 1; i < s.scenes.length; i++) expect(s.scenes[i].bar0, `seed ${seed}`).toBe(s.scenes[i - 1].bar1);
        const show = planShow(s, { level: 'standard', seed });
        for (const scene of s.scenes) {
          if (scene.kind !== 'peak') continue;
          drops++;
          const what = `seed ${seed}, a peak at ${Math.round(scene.t0)} ms`;
          expect(trackAt(show.tracks.dim, scene.t0, 0), what).toBe(0);
          expect(trackAt(show.tracks.letterbox, scene.t0, 0), what).toBe(0);
          expect(trackAt(show.tracks.glow, scene.t0, 0), what).toBeCloseTo(0.75, 9);
        }
      }
    }
    expect(drops).toBeGreaterThan(200);
  });
});

describe('a song that goes on after its last note', () => {
  // a chorus to bar 24 and an outro to bar 30, over notes that stop at the end of bar 19
  const beat = 500;
  const bar = 2000;
  const sections = [section('intro', 0, 4, 0), section('verse', 4, 12, 0.6), section('chorus', 12, 24, 1), section('outro', 24, 30, 0.2)];
  const notes = [...fill(4, 12, 2, beat), ...fill(12, 20, 4, beat)];
  const s = structureOf({ notes, lanes: keys4, timing: timingAt(120), sections, durationMs: 30 * bar });
  const show = planShow(s, { level: 'high', seed: 7 });

  it('performs nothing to an empty lane: after the last note the camera is not hit and no light flashes', () => {
    const late = show.hits.filter((h) => h.t > s.lastMs + 1);
    expect(late.length).toBeGreaterThan(0);
    expect(new Set(late.map((h) => h.kind))).toEqual(new Set(['pulse']));
    // (while the notes last the chorus has its beat)
    expect(show.hits.some((h) => h.kind === 'bump' && h.t > 12 * bar && h.t < s.lastMs)).toBe(true);
  });

  it('a close of less than a bar (the song over soon after a final hit) only comes down: nothing snaps', () => {
    // the last note on bar 20's line, the song over three beats later
    const short = structureOf({ notes: [...notes, { t: 20 * bar, lane: 0 }], lanes: keys4, timing: timingAt(120), sections, durationMs: 20 * bar + 3 * beat });
    expect(short.scenes[short.scenes.length - 1]).toMatchObject({ kind: 'outro', t0: 20 * bar });
    const closing = planShow(short, { level: 'standard', seed: 7 });
    for (const track of TRACKS) {
      // no key after the last note is a step to another value (a jump): each move there takes its time
      const keys = closing.tracks[track];
      keys.forEach((k, i) => {
        if (i === 0 || k.t < 20 * bar || k.ease !== 'step') return;
        expect(k.v, `${track} at ${k.t}`).toBeCloseTo(keys[i - 1].v, 9);
      });
    }
    // and well after the song (the play's end is still on the screen) the bars are open
    expect(at(closing, 20 * bar + 10_000).letterbox).toBe(0);
    expect(at(closing, 20 * bar + 10_000).glow).toBeLessThan(0.2);
  });

  it('comes down into its close within a bar, stays there, and closes its bars as the song ends', () => {
    const peak = at(show, 19 * bar);
    const down = at(show, 21 * bar + 100);
    expect(peak.glow).toBeGreaterThan(0.6);
    expect(down.glow).toBeLessThan(0.2);
    expect(down.sat).toBeLessThan(0.8);
    expect(down.zoom).toBeLessThan(0);
    expect(down.backdrop).toBe('drift');
    expect(down.flash).toBe(0);
    expect(down.shake).toBe(0);
    // the same a while on (the song still playing under it), the bars still open
    const on = at(show, 26 * bar);
    expect(on.glow).toBeCloseTo(down.glow, 2);
    expect(on.letterbox).toBe(0);
    expect(Math.abs(on.roll)).toBeLessThan(3.5);
    // and the bars close over the last two
    expect(at(show, 30 * bar - 50).letterbox).toBeGreaterThan(0.8);
    // every track stays in time order (the close is laid after what came before it, not behind it)
    for (const track of TRACKS) {
      const keys = show.tracks[track];
      for (let i = 1; i < keys.length; i++) expect(keys[i].t, track).toBeGreaterThanOrEqual(keys[i - 1].t);
    }
  });
});
