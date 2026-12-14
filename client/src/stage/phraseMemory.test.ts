import { expect, it } from 'vitest';
import { gaugeRules, judgementConfig, keyModes, sideLanesOf } from '../engine/config';
import { JudgementTable } from '../engine/judgement';
import { ReplayPlayer, ReplayRecorder } from '../engine/replay';
import { GameSession } from '../engine/session';
import type { Chart } from '../engine/types';
import { TempoMap } from '../engine/tempo';
import { StageDirector } from './director';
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
  expect(m.sample(90_000).previous).toBeNull();
  expect(m.signature()?.[8]).toBe(0.5);
});

const timing = { offsetMs: 0, meter: [], tempoMap: [{ beat: 0, bpm: 120 }] };
const section = (startBeat: number, label = 'chorus', group = 'A', confidence = 1) =>
  ({ startBeat, endBeat: startBeat + 4, label, group, confidence, energy: 0.8 });
const trace = (...sections: ReturnType<typeof section>[]) =>
  new PhraseMemory({ bars: [], tempo: new TempoMap(timing) }, sections, 4, 19);
const tap = (t: number, lane: number) => ({ t, endT: t, lane });

it('retains the first performed chorus through skipped sections and an unrelated repeated verse', () => {
  const m = trace(section(0), section(4, 'chorus', 'A', 0.549), section(8, 'chorus', 'A', 0.55),
    section(12, 'verse', 'B'), section(16), section(20), section(24, 'verse', 'B'), section(28, 'outro', 'C'));
  m.hit(tap(2250, 2));
  expect(m.sample(2250).previous).toBeNull();
  expect(m.sample(4000).occurrence).toBe(2);
  m.hit(tap(4000, 0));
  m.hit(tap(6000, 1));
  m.hit(tap(8250, 1));
  m.hit(tap(10_500, 3));
  expect(m.sample(10_500).occurrence).toBe(4);
  expect(m.sample(10_500).previous).toBe(m.sample(4000).slots);
  expect(m.sample(10_500).previous?.[1]).toBe(0);
  expect(m.sample(0).previous).toBeNull();
  m.hit(tap(12_000, 0));
  m.hit(tap(14_000, 2));
  m.hit(tap(61_000, 2)); // beyond the last labelled section
  const saved = m.signature()!;
  expect(saved[0]).toBeCloseTo(0.325);
  expect(saved[10]).toBe(0.5);
  expect(saved.filter(Boolean)).toHaveLength(2);
  expect(Array.from(m.finale()!.slots)).toEqual(saved);
  m.reset();
  expect(m.signature()).toBeUndefined();
  expect(saved[10]).toBe(0.5);
  m.hit(tap(0, 3));
  expect(m.sample(4000).previous?.[8]).toBe(0.5);
});

it('chooses a representative chorus by coverage, then accuracy, over an outro or a denser verse', () => {
  const m = trace(section(0, 'chorus', ''), section(4, 'chorus', 'X'), section(8, 'verse', 'V'), section(12, 'outro', 'O'));
  const hit = (t: number, lane: number, percent: number) =>
    m.judge(tap(t, lane), { kind: 'tap', errorMs: 0, percent, isBreak: false, timeMs: t });
  hit(0, 0, 100);
  hit(2000, 2, 90);
  expect(m.signature()?.[0]).toBe(0.5);
  hit(2250, 1, 90);
  for (const ms of [4000, 4250, 4500, 6000]) hit(ms, 3, 100);
  expect(m.signature()?.[0]).toBe(0);
  expect(m.signature()?.[1]).toBe(0.5);
  expect(m.signature()?.[8]).toBe(0.5);
  expect(m.sample(2250).accuracy).toBeCloseTo(0.9);
});

it('does not count an unplayed FX MAX 1% or a BREAK, and records only performed hold time across a boundary', () => {
  const m = trace(section(0), section(4, 'bridge', 'B'));
  const hold = { t: 1750, endT: 3250, lane: 0 };
  m.judge(hold, { kind: 'head', errorMs: 0, percent: 100, isBreak: false, timeMs: hold.t });
  expect(m.sample(2000).holdUntil).toBe(3250);
  m.judge(hold, { kind: 'tail', errorMs: null, percent: 0, isBreak: true, timeMs: 2250 });
  expect(m.sample(2250).holdUntil).toBe(-Infinity);
  expect(m.sample(1750).slots[7]).toBe(0.75);
  expect(m.sample(1750).accuracy).toBe(0.5);
  m.judge(tap(2500, 3), { kind: 'tap', errorMs: null, percent: 1, isBreak: false, timeMs: 2700 });
  expect(m.sample(2500).slots.some(Boolean)).toBe(false);
  expect(m.signature()?.[7]).toBe(0.75);
});

it('reproduces FX hands, stems, judgements and outro from the session log at a different cadence', () => {
  const mode = keyModes['6K+FX'];
  const chart: Chart = {
    formatVersion: 1,
    meta: { chartId: 'trace', audioHash: 'trace', title: 'Trace', artist: '', keyMode: '6K+FX',
      lanes: mode.lanes.map(l => l.id), difficulty: 'TEST', level: 1 },
    timing, sections: [section(0), section(4), section(8, 'outro', 'B')],
    notes: [
      { beat: 0, t: 0, lane: 0, type: 'tap', src: 'bass' },
      { beat: 0, t: 0, lane: 7, type: 'tap', src: 'vocals' },
      { beat: 1, t: 500, lane: 7, type: 'tap', src: 'vocals' }, // automatic MAX 1%
      { beat: 2, t: 1000, lane: 4, type: 'tap' }, // BREAK
      { beat: 4, t: 2000, lane: 3, type: 'hold', endBeat: 6, endT: 3000, src: 'bass' },
      { beat: 5, t: 2500, lane: 4, type: 'tap', src: 'bass' },
      { beat: 7, t: 3500, lane: 7, type: 'tap', src: 'drums' },
    ],
  };
  const d = new StageDirector(chart, mode.lanes, 60_000, { level: 'standard', camera: 1, still: false, reducedFlash: false });
  const run = () => {
    const game = new GameSession(chart, new JudgementTable(judgementConfig, 'NORMAL'), {
      gauge: gaugeRules.NORMAL, sideLanes: sideLanesOf('6K+FX'), sideMissPercent: judgementConfig.sideMissPercent,
      holdTickBeats: judgementConfig.hold.tickBeats, releaseGraceMs: judgementConfig.hold.releaseGraceMs,
      missMarginMs: judgementConfig.missMarginMs, fever: 'AUTO',
    });
    game.on(e => { if (e.type === 'judge') d.phrases.judge(game.notes[e.noteIndex], e); });
    return game;
  };
  const live = run();
  const r = new ReplayRecorder(live);
  r.press(0, 0); r.press(7, 0); r.release(0, 50); r.release(7, 50);
  r.update(1600);
  const first = d.frame(1600, 1600).phrase!;
  expect(first).toMatchObject({ firstHand: -1, lastHand: 1, lastMs: 0, accuracy: 0.5025 });
  expect(Array.from(first.slots).filter(Boolean)).toHaveLength(2);
  expect(first.slots[0]).toBe(0.5);
  expect(first.slots[8]).toBe(0.5);
  expect(live.result().breaks).toBe(1);
  r.press(3, 2000); r.press(4, 2500); r.release(4, 2550); r.release(3, 3000);
  r.press(7, 3500); r.release(7, 3550); r.update(5000);
  const second = d.frame(3700, 3700).phrase!;
  expect(second).toMatchObject({ dominantStem: 'bass', lastStem: 'drums', occurrence: 2 });
  expect(second.slots[0]).toBe(1);
  expect(second.slots[10]).toBe(0.5);
  const saved = d.phrases.signature()!;
  expect(Array.from(d.frame(55_000, 55_000).finale!.slots)).toEqual(saved);
  d.reset();
  expect(d.state.finale).toBeUndefined();
  expect(d.frame(2300, 0).phrase).toMatchObject({ firstHand: 0, lastHand: 0, accuracy: null, dominantStem: null });
  const replay = run();
  const player = new ReplayPlayer(r.log);
  for (let t = 0; !player.done; t += 137) {
    player.feed(replay, t);
    d.frame(t, t);
  }
  expect(replay.result()).toEqual(live.result());
  expect(d.phrases.signature()).toEqual(saved);
  expect(d.phrases.sample(3700).dominantStem).toBe('bass');
});
