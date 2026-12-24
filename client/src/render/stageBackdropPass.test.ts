import { describe, expect, it } from 'vitest';
import { feverLight, packScene, SCENE_FLOATS, sceneLight, type SceneView } from './stageBackdropPass';
import { packWings, type WingState } from './wingArt';

const colors = { main: [0.9, 0.2, 0.3], second: [0.2, 0.4, 0.9], accent: [0.1, 0.9, 0.7] } as const;
const jacket = { angle: 0.4, space: 0.5, x: 0.6, y: 0.4, anisotropy: 0.5, symmetry: 0.5, contrast: 0.5, complexity: 0.4, chroma: 0.6 };
const view = (over: Partial<SceneView> = {}): SceneView => ({
  flow: 40, ribFlow: 30, pulse: 0.8, fever: 0, bright: 0.6, speed: 1, reduced: false, material: 6, risk: 0, jacket, colors, ...over,
});
function pack(scene: number, variant: number, over: Partial<SceneView> = {}): Float32Array {
  const out = new Float32Array(SCENE_FLOATS);
  packScene(out, 0, scene, variant, view(over));
  return out;
}
const DRIFT = 0, OUTLINE = 1, TUNNEL = 2;
const light = (p: Float32Array, at: number) => p[at] + p[at + 1] + p[at + 2];

describe('the scenes’ shapes for a frame', () => {
  it('scroll the tunnel’s wall at one pace whatever the scroll speed, slower and softer on a bright backdrop (WCAG 2.3.1)', () => {
    for (const speed of [0.55, 1, 1.85]) {
      expect(pack(TUNNEL, 0, { speed })[3]).toBeCloseTo(40 * 0.22, 4);
      expect(pack(TUNNEL, 0, { speed, bright: 1 })[3]).toBeCloseTo(40 * 0.12, 4);
    }
    expect(pack(TUNNEL, 0)[7]).toBeCloseTo(2.1, 5);
    expect(pack(TUNNEL, 0, { bright: 1 })[7]).toBeCloseTo(2.1 + 2.8, 5);
    expect(pack(TUNNEL, 0, { reduced: true })[7]).toBeCloseTo(2.1 + 1.1, 5);
  });

  it('bring the tunnel’s ribs on with the scroll speed, but not on a bright backdrop', () => {
    expect(pack(TUNNEL, 0, { speed: 1.85 })[11]).toBeCloseTo(1.22 * pack(TUNNEL, 0)[11], 4);
    expect(pack(TUNNEL, 0, { speed: 1.85, bright: 1 })[11]).toBeCloseTo(pack(TUNNEL, 0, { bright: 1 })[11], 5);
    expect(light(pack(TUNNEL, 0, { reduced: true }), 4)).toBeLessThan(0.4 * light(pack(TUNNEL, 0), 4));
    expect(light(pack(TUNNEL, 0, { bright: 1 }), 4)).toBeLessThan(0.4 * light(pack(TUNNEL, 0), 4));
  });

  it('light the tunnel’s wall beside the lanes, but not on a bright backdrop or under 번쩍임 줄이기', () => {
    expect(pack(TUNNEL, 0)[15]).toBeCloseTo(1.8, 5);
    expect(pack(TUNNEL, 0, { reduced: true })[15]).toBe(0);
    expect(pack(TUNNEL, 0, { bright: 1 })[15]).toBe(0);
  });

  it('hold the tunnel’s wall back for a cover that flickers in motion as on a bright backdrop: slower, softer, not lifted', () => {
    const [wild, bright] = [pack(TUNNEL, 0, { risk: 1 }), pack(TUNNEL, 0, { bright: 1 })];
    for (const at of [3, 7, 15]) expect(wild[at]).toBeCloseTo(bright[at], 5);
    // (the ribs are the song's colours, not the cover's: they stay)
    expect(light(wild, 4)).toBeCloseTo(light(pack(TUNNEL, 0), 4), 6);
    expect(pack(TUNNEL, 0, { risk: 0.5 })[7]).toBeCloseTo(2.1 + 1.4, 5);
  });

  it('light the tunnel’s ribs more on a beat a note was hit on, but not on a bright backdrop or under 번쩍임 줄이기', () => {
    const ribs = (pulse: number, over: Partial<SceneView> = {}) => light(pack(TUNNEL, 0, { pulse, ...over }), 4);
    expect(ribs(1.3)).toBeGreaterThan(1.1 * ribs(0.85));
    expect(ribs(3)).toBeCloseTo(ribs(1.3), 6);
    for (const held of [{ bright: 1 }, { reduced: true }]) expect(ribs(3, held)).toBeCloseTo(ribs(0.85, held), 6);
  });

  it('cut the tunnel round, or with six, eight or four corners by its variant and the jacket', () => {
    const corners = (variant: number, over: Partial<SceneView> = {}) => {
      const p = pack(TUNNEL, variant, over);
      return p[2] === 0 ? 0 : Math.round(2 * Math.PI / p[0]);
    };
    expect([0, 1, 2, 3].map((v) => corners(v))).toEqual([0, 6, 4, 0]);
    expect(corners(0, { jacket: { ...jacket, anisotropy: 0.8 } })).toBe(8);
    expect(corners(1, { jacket: { ...jacket, symmetry: 0.9 } })).toBe(8);
  });

  it('let the outlines round the lane breathe with the beat, still under 번쩍임 줄이기', () => {
    expect(pack(OUTLINE, 0)[3]).toBeGreaterThan(pack(OUTLINE, 0, { pulse: 0 })[3]);
    expect(pack(OUTLINE, 0, { reduced: true })[3]).toBeCloseTo(0.34, 6);
    expect(pack(OUTLINE, 0, { reduced: true })[7]).toBeCloseTo(0.47, 6);
    // the variants turn opposite ways
    const turned = (variant: number) => pack(OUTLINE, variant, { flow: 1 })[1] - pack(OUTLINE, variant, { flow: 0 })[1];
    expect(turned(0)).toBeCloseTo(-turned(1), 6);
  });

  it('light the drift with a skyline in City Pop alone, and draw a colourless jacket’s light to silver', () => {
    expect([0, 1, 2, 3, 4].map((material) => pack(DRIFT, 0, { material })[3] > 0)).toEqual([false, false, false, true, false]);
    const grey = pack(DRIFT, 0, { jacket: { ...jacket, chroma: 0 } }), vivid = pack(DRIFT, 0);
    const spread = (p: Float32Array) => Math.max(p[8], p[9], p[10]) - Math.min(p[8], p[9], p[10]);
    expect(spread(grey)).toBeLessThan(0.6 * spread(vivid));
  });
});

describe('the light of a scene and FEVER’s', () => {
  it('has all of FEVER in a verse and a chorus, and lets it fall away with a scene that goes dark', () => {
    // (the glow as the director hands it on in FEVER: 0.36 over the show's own)
    expect(feverLight({ glow: 0.68, dim: 0, fever: 1 })).toBe(1);
    expect(feverLight({ glow: 1, dim: 0, fever: 0.5 })).toBe(0.5);
    const hush = { glow: 0.36, dim: 0.35, fever: 1 };
    expect(feverLight(hush)).toBeLessThan(0.3);
    expect(feverLight(hush)).toBeCloseTo(sceneLight(hush) ** 2, 6);
    expect(feverLight({ glow: 1, dim: 1, fever: 1 })).toBe(0);
    expect(feverLight({ glow: 1, dim: 0, fever: 0 })).toBe(0);
  });
});

describe('the light at the sides', () => {
  const at = (over: Partial<WingState>) => {
    const out = new Float32Array(4), a = new Float32Array(3), b = new Float32Array(3);
    packWings(out, a, b, colors.main, colors.second, {
      material: 6, openL: 1, openR: 1, closing: 0, hand: 0, attack: 0, voice: 0, active: 0, stem: 0, bright: 0.6, reduced: false, ...over,
    });
    return { left: out[0], right: out[1], a: [...a], b: [...b] };
  };

  it('answers on the side of the hand that struck, and opens each side by itself', () => {
    const rest = at({});
    expect(rest.left).toBe(rest.right);
    const struck = at({ hand: -1, attack: 1 });
    expect(struck.left).toBeGreaterThan(1.2 * rest.left);
    expect(struck.right).toBe(rest.right);
    expect(at({ openR: 0 }).right).toBeLessThan(0.2 * rest.right);
  });

  it('is held back on a bright backdrop and under 번쩍임 줄이기', () => {
    expect(at({ bright: 1 }).left).toBeCloseTo(0.45 * at({}).left, 6);
    expect(at({ reduced: true }).left).toBeCloseTo(0.35 * at({}).left, 6);
  });

  it('keeps the jacket’s colours for a circuit, tints the others, and settles into the closing stem’s colour', () => {
    const near = (a: number[], b: readonly number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 6));
    near(at({}).a, colors.main);
    near(at({}).b, colors.second);
    expect(at({ material: 1 }).a).not.toEqual(at({}).a);
    const ended = at({ material: 1, stem: -1, closing: 1 });
    near(ended.a, colors.main);
    near(ended.b, colors.main);
  });
});
