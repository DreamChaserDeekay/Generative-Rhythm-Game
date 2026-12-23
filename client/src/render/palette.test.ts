import { describe, expect, it } from 'vitest';
import { GRADE_COLORS, LANE_COLORS, laneLight } from './palette';

const rgb = (hex: number) => [(hex >> 16) & 0xff, (hex >> 8) & 0xff, hex & 0xff];
const vivid = (hex: number) => (Math.max(...rgb(hex)) - Math.min(...rgb(hex))) / Math.max(...rgb(hex));

describe('the light of a lane', () => {
  it('is the lane’s own colour where that is one, and the best judgement’s on a white lane', () => {
    expect(laneLight(LANE_COLORS.blue)).toBe(LANE_COLORS.blue);
    expect(laneLight(LANE_COLORS.white)).toBe(GRADE_COLORS['g-max']);
    expect(laneLight(0xffffff)).toBe(GRADE_COLORS['g-max']);
    expect(laneLight(0x000000)).toBe(GRADE_COLORS['g-max']);
  });

  it('tells the lanes of the default colours apart', () => {
    const lights = Object.values(LANE_COLORS).map(laneLight);
    expect(new Set(lights).size).toBe(lights.length);
  });

  it('makes a pale colour vivid and a dark one bright, in the same hue', () => {
    const pale = rgb(laneLight(0xffc0c8));
    expect(vivid(laneLight(0xffc0c8))).toBeGreaterThanOrEqual(0.55);
    expect(pale[0]).toBe(255);
    expect(pale[2]).toBeGreaterThan(pale[1]);
    const dark = rgb(laneLight(0x103060));
    expect(dark[2]).toBe(255);
    expect(dark[1]).toBeGreaterThan(dark[0]);
  });

  it('eases a pure red off it: flashes of saturated red are the ones to be careful with', () => {
    const [r, g, b] = rgb(laneLight(0xff0000));
    expect(r / (r + g + b)).toBeLessThan(0.78);
    expect(r).toBe(255);
  });
});
