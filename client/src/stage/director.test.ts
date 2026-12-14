import { describe, expect, it } from 'vitest';
import type { Chart, ChartSection } from '../engine/types';
import { CAMERA_DEFAULT, StageDirector, type StageSettings } from './director';
import { restState, sampleShow } from './sample';

const keys4 = Array.from({ length: 4 }, () => ({ kind: 'key' as const }));
const section = (label: string, bar0: number, bar1: number, energy: number): ChartSection => ({ label, startBeat: bar0 * 4, endBeat: bar1 * 4, energy });

/** 120 BPM: a verse, a pre-chorus and a chorus (its drop at 16 s). */
function chart(): Pick<Chart, 'notes' | 'timing' | 'sections' | 'meta'> {
  const notes = [];
  for (let beat = 0; beat < 64; beat++) notes.push({ beat, t: beat * 500, lane: beat % 4, type: 'tap' as const });
  return {
    notes,
    timing: { offsetMs: 0, tempoMap: [{ beat: 0, bpm: 120 }], meter: [{ measure: 0, beatsPerMeasure: 4 }] },
    sections: [section('verse', 0, 4, 0.5), section('pre-chorus', 4, 8, 0.8), section('chorus', 8, 16, 1)],
    meta: { chartId: 'director-test' } as Chart['meta'],
  };
}
const settings = (over: Partial<StageSettings> = {}): StageSettings => ({ level: 'standard', camera: CAMERA_DEFAULT, reducedFlash: false, still: false, ...over });
const director = (over: Partial<StageSettings> = {}) => new StageDirector(chart(), keys4, 32_000, settings(over));
/** Just before the drop: the build has the view at its closest. */
const CLOSE = 15_400;

describe('the director', () => {
  it('steadies a two-hand chord before its beat without flattening a quiet build', () => {
    const data = chart();
    // Beat 30 already has lane 2. One more key on the opposite hand is enough.
    data.notes = [...data.notes, { beat: 30, t: 15_000, lane: 0, type: 'tap' }].sort((a, b) => a.t - b.t);
    const d = new StageDirector(data, keys4, 32_000, settings());
    const near = d.frame(14_800, 0);
    const plain = sampleShow(d.show, 14_800, restState());
    expect(plain.zoom).toBeGreaterThan(0.03);
    expect(near.zoom).toBeCloseTo(plain.zoom * 0.2, 6);
    expect(Math.abs(near.roll)).toBeLessThanOrEqual(0.85001);
    expect(d.frame(15_900, 1100).zoom).toBeCloseTo(sampleShow(d.show, 15_900, restState()).zoom, 6);
  });

  it('reads the chart’s show on the song’s clock', () => {
    const d = director();
    const shown = { ...d.frame(CLOSE, 0) };
    const plain = sampleShow(d.show, CLOSE, restState());
    expect(shown.zoom).toBeCloseTo(plain.zoom, 9);
    expect(shown.letterbox).toBe(plain.letterbox);
    expect(d.moves).toBe(true);
  });

  it('gives the camera its pose: closer is a narrower view, the lean and the dive in radians', () => {
    const d = director();
    const s = d.frame(CLOSE, 0);
    const pose = d.cameraPose();
    expect(s.zoom).toBeGreaterThan(0.05);
    expect(pose.fovScale).toBeCloseTo(Math.exp(-s.zoom), 9);
    expect(pose.fovScale).toBeLessThan(1);
    expect(pose.roll).toBeCloseTo((s.roll * Math.PI) / 180, 9);
    expect(pose.pitch).toBeCloseTo((s.pitch * Math.PI) / 180, 9);
  });

  it('scales the camera by 카메라 연출 over its default, moves nothing at 0 or under 동작 줄이기, and half as far under 번쩍임 줄이기', () => {
    const zoom = (over: Partial<StageSettings>) => director(over).frame(CLOSE, 0).zoom;
    const base = zoom({});
    expect(zoom({ camera: 1 })).toBeCloseTo((base * 1) / CAMERA_DEFAULT, 6);
    expect(zoom({ camera: 0.3 })).toBeCloseTo(base / 2, 6);
    expect(zoom({ camera: 0 })).toBe(0);
    expect(director({ camera: 0 }).moves).toBe(false);
    expect(zoom({ still: true })).toBe(0);
    expect(zoom({ reducedFlash: true })).toBeCloseTo(base / 2, 6);
    // the light plays on without the camera
    expect(director({ camera: 0 }).frame(CLOSE, 0).letterbox).toBeGreaterThan(0.3);
  });

  it('keeps the camera within its bounds whatever the settings', () => {
    const d = director({ level: 'high', camera: 1 });
    for (let t = 0; t < 32_000; t += 37) {
      const s = d.frame(t, t);
      expect(s.zoom).toBeLessThanOrEqual(0.62);
      expect(s.zoom).toBeGreaterThanOrEqual(-0.5);
      expect(Math.abs(s.shiftX)).toBeLessThan(0.05);
    }
  });

  it('warms with the combo and cools at once on a miss', () => {
    const d = director();
    d.frame(1000, 0);
    d.onCombo(120, false, 0);
    for (let t = 16; t <= 3000; t += 16) d.frame(1000, t);
    expect(d.heat).toBeGreaterThan(0.95);
    const warm = { ...d.state };
    d.onCombo(0, true, 3000);
    for (let t = 3016; t <= 3800; t += 16) d.frame(1000, t);
    expect(d.heat).toBeLessThan(0.1);
    expect(d.state.glow).toBeLessThan(warm.glow);
  });

  it('after a miss the colour drains and the lane is levelled over a moment, never in one frame; the scene’s own view stays', () => {
    // (a moment of the chorus with the lane leaning)
    const probe = director();
    let lean = 0;
    for (let t = 17_000; t < 31_000 && lean === 0; t += 125) if (Math.abs(probe.frame(t, 0).roll) > 2) lean = t;
    expect(lean).toBeGreaterThan(0);
    for (const songMs of [CLOSE, lean]) {
      const d = director();
      const before = { ...d.frame(songMs, 0) };
      d.onCombo(0, true, 16);
      // the frame of the miss: nothing has moved yet
      const atOnce = { ...d.frame(songMs, 16) };
      expect(atOnce.sat).toBeCloseTo(before.sat, 6);
      expect(atOnce.zoom).toBeCloseTo(before.zoom, 6);
      expect(atOnce.roll).toBeCloseTo(before.roll, 6);
      // it comes in over a few frames: no frame moves the view or the lean by much
      let last = atOnce;
      for (let t = 32; t <= 96; t += 16) {
        const now = { ...d.frame(songMs, t) };
        expect(Math.abs(now.zoom - last.zoom)).toBeLessThan(0.02);
        expect(Math.abs(now.roll - last.roll)).toBeLessThan(1.2);
        last = now;
      }
      // then it is all there: the colour drained, the lean at a third, the view as close as the scene has it
      expect(last.sat).toBeLessThan(before.sat * 0.6);
      expect(Math.abs(last.roll)).toBeLessThan(Math.abs(before.roll) * 0.4 + 1e-9);
      expect(last.zoom).toBeGreaterThanOrEqual(before.zoomHeld - 1e-9);
      expect(last.zoomHeld).toBeCloseTo(before.zoomHeld, 9);
      // and it is gone again
      const later = d.frame(songMs, 16 + 80 + 600);
      expect(later.zoom).toBeCloseTo(before.zoom, 6);
      expect(later.roll).toBeCloseTo(before.roll, 6);
      expect(later.sat).toBeCloseTo(before.sat, 6);
    }
  });

  it('a miss on a miss goes on from where the first has the picture: a run of misses never throws it back for a frame', () => {
    // (a moment of the chorus with the lane leaning; the song's clock held still, so only the misses move the picture)
    const probe = director();
    let lean = 0;
    for (let t = 17_000; t < 31_000 && lean === 0; t += 125) if (Math.abs(probe.frame(t, 0).roll) > 2) lean = t;
    const d = director();
    const before = { ...d.frame(lean, 0) };
    // a stream let go: a miss every 60 ms (each comes while the one before it is nearly all there)
    const misses = [16, 76, 136, 196, 256];
    const sats: number[] = [];
    const rolls: number[] = [];
    for (let t = 16; t <= 400; t += 4) {
      if (misses.includes(t)) d.onCombo(0, true, t);
      const now = d.frame(lean, t);
      sats.push(now.sat);
      rolls.push(Math.abs(now.roll));
    }
    // the colour only goes, and the lean only levels, until the last miss is all there: never back up between two
    const last = (misses[misses.length - 1] + 80 - 16) / 4;
    for (let i = 1; i <= last; i++) {
      expect(sats[i], `sat at frame ${i}`).toBeLessThanOrEqual(sats[i - 1] + 1e-9);
      expect(rolls[i], `lean at frame ${i}`).toBeLessThanOrEqual(rolls[i - 1] + 1e-9);
    }
    // from the first miss in, the picture stays drained and level right through the run
    const firstIn = (16 + 80 - 16) / 4;
    for (let i = firstIn; i <= last; i++) {
      expect(sats[i]).toBeLessThan(before.sat * 0.62);
      expect(rolls[i]).toBeLessThan(Math.abs(before.roll) * 0.45);
    }
    // and no frame moves it by much anywhere (4 ms apart: far less than a miss's whole way)
    for (let i = 1; i < sats.length; i++) expect(Math.abs(sats[i] - sats[i - 1])).toBeLessThan(0.08 * before.sat);
    // a new run starts with none of it
    d.reset();
    expect(d.frame(lean, 1000).sat).toBeCloseTo(before.sat, 6);
  });

  it('lifts the light while FEVER lasts', () => {
    const d = director();
    const plain = d.frame(1000, 0).glow;
    d.onFever(true);
    for (let t = 16; t <= 600; t += 16) d.frame(1000, t);
    expect(d.fever).toBe(1);
    expect(d.state.fever).toBe(1);
    expect(d.state.glow).toBeGreaterThan(plain + 0.15);
    d.onFever(false);
    for (let t = 616; t <= 1300; t += 16) d.frame(1000, t);
    expect(d.fever).toBe(0);
  });

  it('shows the show alone once a play has ended or failed, and starts over with a new run', () => {
    const d = director();
    d.onCombo(200, false, 0);
    for (let t = 0; t <= 3000; t += 16) d.frame(1000, t);
    expect(d.heat).toBeGreaterThan(0.9);
    for (let t = 3016; t <= 4500; t += 16) d.frame(1000, t, false);
    expect(d.heat).toBeLessThan(0.05);
    d.onCombo(200, false, 4500);
    d.reset();
    d.frame(1000, 5000);
    expect(d.heat).toBe(0);
  });

  it('tells what the camera holds for a stretch, for the HUD to keep clear of', () => {
    const held = director().heldPose();
    expect(held.fovScale).toBeLessThan(1);
    // (the lean that brings the gear toward the song's plate at the top left: the negative one)
    expect(held.roll).toBeLessThan(0);
    expect(director({ camera: 0 }).heldPose()).toEqual({ roll: 0, fovScale: 1, pitch: 0 });
  });

  describe('a spin', () => {
    /** A song whose choruses end on a bar with one note on its first beat: nothing on its way after it. */
    function spinChart(): Pick<Chart, 'notes' | 'timing' | 'sections' | 'meta'> {
      const notes: Chart['notes'] = [];
      const fill = (bar0: number, bar1: number, perBeat: number) => {
        for (let beat = bar0 * 4; beat < bar1 * 4; beat++) for (let k = 0; k < perBeat; k++) notes.push({ beat: beat + k / perBeat, t: (beat + k / perBeat) * 500, lane: (beat + k) % 4, type: 'tap' as const });
      };
      const chorus = (bar0: number) => {
        fill(bar0, bar0 + 7, 4);
        notes.push({ beat: (bar0 + 7) * 4, t: (bar0 + 7) * 2000, lane: 0, type: 'tap' as const });
      };
      fill(2, 4, 1);
      fill(4, 12, 2);
      fill(12, 16, 3);
      chorus(16);
      fill(24, 32, 1);
      chorus(32);
      chorus(40);
      fill(48, 50, 1);
      return {
        notes,
        timing: { offsetMs: 0, tempoMap: [{ beat: 0, bpm: 120 }], meter: [{ measure: 0, beatsPerMeasure: 4 }] },
        sections: [section('intro', 0, 4, 0), section('verse', 4, 12, 0.6), section('pre-chorus', 12, 16, 0.9), section('chorus', 16, 24, 1), section('bridge', 24, 32, 0.3), section('chorus', 32, 40, 1), section('chorus', 40, 48, 1), section('outro', 48, 52, 0.2)],
        meta: { chartId: 'director-spin' } as Chart['meta'],
      };
    }
    const high = (over: Partial<StageSettings> = {}) => new StageDirector(spinChart(), keys4, 104_000, settings({ level: 'high', ...over }));

    it('is a whole turn whatever 카메라 연출 is, through a miss too: the lane ends level, with no jump', () => {
      for (const camera of [CAMERA_DEFAULT, 0.8, 1]) {
        const d = high({ camera });
        const spin = d.show.hits.find((h) => h.kind === 'spin');
        expect(spin, `a spin at ${camera}`).toBeDefined();
        if (!spin) continue;
        // a miss in the middle of it
        d.onCombo(0, true, 100);
        let last = NaN;
        let most = 0;
        for (let t = spin.t - 50, perf = 0; t <= spin.t + 1.5 * spin.ms; t += 8, perf += 8) {
          const { roll, spin: turned } = d.frame(t, perf);
          // (no frame turns the lane by more than a spin's own pace: nothing jumps; a whole turn on is the same picture)
          if (!Number.isNaN(last)) expect(Math.abs(((((roll - last) % 360) + 540) % 360) - 180)).toBeLessThan(40);
          last = roll;
          most = Math.max(most, Math.abs(turned));
        }
        // it went right round (the turn itself is not scaled), and what is left is the lean alone
        expect(most).toBeGreaterThan(355);
        expect(most).toBeLessThan(375);
        const after = d.frame(spin.t + 1.5 * spin.ms, 10_000);
        expect(after.spin).toBe(0);
        expect(Math.abs(after.roll)).toBeLessThan(12);
      }
    });

    it('is not planned where the camera is turned well down, by its setting or by 번쩍임 줄이기', () => {
      expect(high({ camera: 0.3 }).show.hits.some((h) => h.kind === 'spin')).toBe(false);
      expect(high({ reducedFlash: true }).show.hits.some((h) => h.kind === 'spin')).toBe(false);
      expect(high({ still: true }).show.hits.some((h) => h.kind === 'spin')).toBe(false);
      expect(high().show.hits.some((h) => h.kind === 'spin')).toBe(true);
    });
  });
});
