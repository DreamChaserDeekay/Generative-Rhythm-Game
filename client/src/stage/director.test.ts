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

  it('drains the colour and stills the camera for a moment after a miss', () => {
    const d = director();
    const before = { ...d.frame(CLOSE, 0) };
    d.onCombo(0, true, 16);
    const missed = { ...d.frame(CLOSE, 16) };
    expect(missed.sat).toBeLessThan(before.sat * 0.6);
    expect(missed.zoom).toBeLessThan(before.zoom * 0.5);
    const later = d.frame(CLOSE, 16 + 600);
    expect(later.zoom).toBeCloseTo(before.zoom, 6);
    expect(later.sat).toBeCloseTo(before.sat, 6);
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
    expect(held.roll).toBeGreaterThan(0);
    expect(director({ camera: 0 }).heldPose()).toEqual({ roll: 0, fovScale: 1, pitch: 0 });
  });
});
