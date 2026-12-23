import { describe, expect, it } from 'vitest';
import { readAt } from './backdrop';
import { gradeMatrix, smoothstep, srgbToLinear, turnMatrix } from './frameMath';

/** A mat3 (or mat2) given by its columns, times a vector: as the shader does it. */
const times = (m: Float32Array, v: number[]) => v.map((_, row) => v.reduce((sum, x, col) => sum + m[col * v.length + row] * x, 0));
const grade = (c: number[], sat: number, hue: number, gain: number) => {
  const m = new Float32Array(9);
  gradeMatrix(m, sat, hue, gain);
  return times(m, c);
};

describe('the sums a backdrop makes once a frame', () => {
  it('follow the shaders’ own functions', () => {
    expect([smoothstep(1, 3, 0.5), smoothstep(1, 3, 1.5), smoothstep(1, 3, 2), smoothstep(1, 3, 9)]).toEqual([0, 0.15625, 0.5, 1]);
    // (edges the other way round: from 1 down to 0)
    expect(smoothstep(0.18, 0.06, 0.02)).toBe(1);
    expect(smoothstep(0.18, 0.06, 0.5)).toBe(0);
    expect(srgbToLinear(1)).toBeCloseTo(1, 9);
    expect(srgbToLinear(0.5)).toBeCloseTo(0.21404, 5);
    expect(srgbToLinear(0.02)).toBeCloseTo(0.02 / 12.92, 9);
    expect(srgbToLinear(-0.1)).toBe(0);
  });

  it('turn the point read as readAt does, on a screen wider than high', () => {
    const m = new Float32Array(5);
    turnMatrix(m, 1, 0.3, 16 / 9, 0.5);
    const [x, y] = times(m.subarray(1), [0.2, -0.4]);
    const [ex, ey] = readAt(0.2 * 16 / 9, -0.4, 0.3);
    expect(x).toBeCloseTo(0.5 * ex, 6);
    expect(y).toBeCloseTo(0.5 * ey, 6);
  });

  it('keep greys grey through a hue turn, and turn red to green and green to blue in a third of the way round', () => {
    for (const hue of [-1, 0.4, 2]) for (const c of grade([0.5, 0.5, 0.5], 1.4, hue, 1)) expect(c).toBeCloseTo(0.5, 6);
    const third = 2 * Math.PI / 3;
    [[1, 0, 0], [0, 1, 0]].forEach((c, i) => {
      const out = grade(c, 1, third, 1);
      out.forEach((v, k) => expect(v).toBeCloseTo(k === i + 1 ? 1 : 0, 6));
    });
  });

  it('take the colour out to its light alone at no saturation, before the gain', () => {
    for (const v of grade([1, 0, 0], 0, 0.7, 2)) expect(v).toBeCloseTo(2 * 0.2126, 6);
    expect(grade([0.3, 0.6, 0.9], 1, 0, 1).map((v) => +v.toFixed(6))).toEqual([0.3, 0.6, 0.9]);
  });
});
