import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { SessionNote } from '../engine/session';
import { BEAM_GAPS, beamGain, beamGaps } from './keyBeamFx';

const note = (lane: number, t: number, over: Partial<SessionNote> = {}): SessionNote => ({
  index: 0, lane, t, type: 'tap', endT: t, ticks: [], nextTick: 0, headDone: false, tailDone: false, broken: false, ...over,
});
const hold = (lane: number, t: number, endT: number, over: Partial<SessionNote> = {}) => note(lane, t, { type: 'hold', endT, ...over });

// now = 1000, 0.05 track units a ms, a beam 10 long
const z = (t: number) => (1000 - t) * 0.05;
const gapsOf = (notes: SessionNote[], over = [true], slots = BEAM_GAPS) => {
  const out = Array.from({ length: slots }, () => new THREE.Vector2());
  beamGaps(notes, 0, over, z, -10, out);
  return out.filter((g) => g.x > -1e3).map((g) => [g.x, g.y]);
};

describe('beamGaps', () => {
  it('leaves room around the notes to be played, and none for one struck, missed or beyond the beam', () => {
    expect(gapsOf([note(0, 990, { headDone: true }), note(0, 995, { broken: true, headDone: true }), note(0, 1060), note(0, 1120), note(0, 1400)])).toEqual([
      [-3, -3],
      [-6, -6],
    ]);
  });

  it('counts a note that is just coming into the beam, before the beam reaches its middle', () => {
    expect(gapsOf([note(0, 1240)])).toEqual([[-12, -12]]);
  });

  it('keeps a long note clear whole until it is struck, then only where it is let go', () => {
    expect(gapsOf([hold(0, 1060, 1500)])).toEqual([[-3, -25]]);
    expect(gapsOf([hold(0, 900, 1100, { headDone: true })])).toEqual([[-5, -5]]);
    expect(gapsOf([hold(0, 900, 1500, { headDone: true })])).toEqual([]);
    expect(gapsOf([hold(0, 900, 1100, { headDone: true, tailDone: true })])).toEqual([]);
  });

  it('minds only the lanes the beam lies under', () => {
    expect(gapsOf([note(0, 1040), note(1, 1060), note(2, 1080)], [true, false, true])).toEqual([
      [-2, -2],
      [-4, -4],
    ]);
  });

  it('takes the notes past its last gap into that gap, so that none is left on a bright floor', () => {
    expect(gapsOf([note(0, 1020), note(0, 1060), note(0, 1100), note(0, 1140)], [true], 2)).toEqual([
      [-1, -1],
      [-3, -7],
    ]);
  });
});

it('lights pale lanes less than coloured ones, and none more than whole', () => {
  const [white, green, red] = ['#d4fff0', '#2ee0a0', '#ff2b3b'].map((c) => beamGain(new THREE.Color(c)));
  expect(white).toBeLessThan(green);
  expect(white).toBeGreaterThan(0.6);
  expect(red).toBe(1);
});
