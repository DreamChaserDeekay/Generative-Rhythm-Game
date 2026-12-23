import { describe, expect, it } from 'vitest';
import { packPrint, packShots, PRINT_FLOATS, SHOT_FLOATS, type PrintView } from './jacketArt';
import { restState, type ShotState } from './sample';
import type { ShotCue, ShotMode } from './show';

const MODES = [0, 1, 2, 3, 4, 5, 6, 7, 8] as const;
const FRAMINGS = [undefined, 'build', 'outro', 'chorusIn', 'chorusOut'] as const;
const pois = Float32Array.from([0.2, 0.3, 0.8, 0.7, 0.45, 0.1, 0.9, 0.9, 0.1, 0.6, 0.5, 0.5]);
const view = (over: Partial<PrintView> = {}): PrintView => ({
  aspect: 16 / 9, roll: 0, pulse: 0.8, bright: 0.6, pois, angle: 0.3, risk: 0, reduced: false, still: false, ...over,
});
const lens = (mode: ShotMode, over: Partial<ShotCue> = {}): ShotCue => ({
  t0: 0, t1: 4000, mode, poiFrom: 0, poiTo: 3, zoomFrom: 1.6, zoomTo: 2.2, tiltX: 0.2, tiltY: -0.2, angleDeg: 9, grade: 0.6,
  transMs: 150, whip: true, whipDirX: 0.8, whipDirY: 0.6, ...over,
});
function pack(shot: Partial<ShotState>, over: Partial<PrintView> = {}): Float32Array {
  const v = view(over);
  const cuts = new Float32Array(SHOT_FLOATS), out = new Float32Array(PRINT_FLOATS);
  packShots(cuts, { ...restState().shot, ...shot }, v.still, v.reduced);
  packPrint(out, cuts, v);
  return out;
}
/** Where on the print a point of the screen (shares from its middle) is read by a straight lens. */
const read = (p: Float32Array, x: number, y: number) => [
  p[6] + (p[0] * x + p[2] * y + p[4]) * p[8],
  p[7] + (p[1] * x + p[3] * y + p[5]) * p[8],
];

describe('the cameras on the print', () => {
  it('stay on the print from corner to corner wherever it is large enough to fill the screen', () => {
    let filled = 0;
    for (const mode of MODES) {
      for (const framing of FRAMINGS) {
        for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
          const p = pack({ current: lens(mode, { framing, zoomFrom: 2.4, zoomTo: 2.9 }), progress });
          for (const [x, y] of [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]) {
            for (const at of read(p, x, y)) {
              expect(at, `${mode} ${framing} ${progress}`).toBeGreaterThan(0);
              expect(at, `${mode} ${framing} ${progress}`).toBeLessThan(1);
              filled++;
            }
          }
        }
      }
    }
    expect(filled).toBe(9 * 5 * 5 * 8);
  });

  it('close in on a chorus or draw back from it, and beat only while the lights may', () => {
    const zoom = (p: Float32Array) => 1 / p[8];
    const at = (framing: ShotCue['framing'], progress: number, over: Partial<PrintView> = {}) => zoom(pack({ current: lens(4, { framing }), progress }, { pulse: 0, ...over }));
    expect(at('chorusIn', 1)).toBeGreaterThan(1.4 * at('chorusIn', 0));
    expect(at('chorusOut', 0)).toBeGreaterThan(1.4 * at('chorusOut', 1));
    expect(at('chorusIn', 0.5, { pulse: 1 })).toBeGreaterThan(1.05 * at('chorusIn', 0.5));
    for (const held of [{ reduced: true }, { still: true }, { bright: 1 }]) {
      expect(at('chorusIn', 0.5, { ...held, pulse: 1 })).toBeCloseTo(at('chorusIn', 0.5, { ...held, pulse: 0 }), 6);
    }
  });

  it('slide and smear only in a whip cut, the outgoing shot ahead of the incoming one', () => {
    const cut = { current: lens(4), previous: lens(4), blend: 0.5, whipAmt: 1 };
    const p = pack(cut);
    expect(p[32]).toBeCloseTo(0.5, 6);
    expect(Math.hypot(p[4], p[5])).toBeGreaterThan(0.1);
    expect(p[4]).toBeLessThan(0);
    expect(p[16 + 4]).toBeGreaterThan(0);
    expect(Math.hypot(p[10], p[11])).toBeGreaterThan(0.005);
    for (const q of [pack({ ...cut, whipAmt: 0 }), pack(cut, { reduced: true })]) {
      expect(Math.hypot(q[4], q[5], q[10], q[11])).toBe(0);
    }
    // 동작 줄이기 shows the shot in view alone, at its middle
    expect(pack(cut, { still: true })[32]).toBe(1);
  });

  it('soften the print for 번쩍임 줄이기, for a bright backdrop and for a cover that flickers in motion', () => {
    const plain = pack({});
    expect(plain[33]).toBeCloseTo(0.62, 6);
    expect(pack({}, { reduced: true })[33]).toBeCloseTo(0.62 + 1.2, 6);
    expect(pack({}, { bright: 1 })[33]).toBeCloseTo(0.62 + 2, 6);
    expect(pack({}, { risk: 0.8 })[34]).toBeCloseTo(5.65 * 0.8, 6);
    // and hold the light of its highlights back
    for (const over of [{ reduced: true }, { bright: 1 }]) expect(pack({}, over)[35]).toBeLessThan(0.4 * plain[35]);
  });

  it('draw no band of focus over the wide outro', () => {
    expect(pack({ current: lens(0) })[15]).toBeCloseTo(3.1, 6);
    expect(pack({ current: lens(0, { framing: 'outro' }) })[15]).toBe(0);
  });
});
