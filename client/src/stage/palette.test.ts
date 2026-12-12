import { describe, expect, it } from 'vitest';
import { filterSat, FILTER_REST } from './layers';
import { cssColor, paletteOf, rgbOfHsv, seededPalette } from './palette';
import { backdropBrightness } from './backdrop';

/** A picture of `n` pixels of each of the colours given. */
function pixels(...colors: [number, number, number, number?][]): number[] {
  return colors.flatMap(([r, g, b, n = 50]) => Array.from({ length: n }, () => [r, g, b, 255]).flat());
}
const hueOf = ([r, g, b]: readonly [number, number, number]) => {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return h * 60;
};
const apart = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

describe('a song’s colours', () => {
  it('are its jacket’s: the main one, and a second well apart from it', () => {
    const p = paletteOf(pixels([220, 40, 30, 200], [30, 60, 220, 80], [128, 128, 128, 300]), 1);
    expect(apart(hueOf(p.main), 3)).toBeLessThan(15);
    expect(apart(hueOf(p.second), 231)).toBeLessThan(15);
    // (the grey says nothing of its colours)
    expect(apart(hueOf(p.accent), hueOf(p.main))).toBeLessThan(15);
  });

  it('are bright and vivid enough to be light on a dark stage, whatever the jacket’s own', () => {
    const p = paletteOf(pixels([60, 20, 20, 300], [20, 20, 50, 100]), 1);
    for (const c of [p.main, p.second, p.accent]) {
      expect(Math.max(...c)).toBeGreaterThanOrEqual(0.8);
      expect(Math.max(...c) - Math.min(...c)).toBeGreaterThan(0.35);
    }
  });

  it('turns a jacket of one colour a third of the way round for its second', () => {
    const p = paletteOf(pixels([30, 200, 60, 400]), 1);
    expect(apart(hueOf(p.second), hueOf(p.main))).toBeGreaterThan(100);
  });

  it('come from the song’s own number for a jacket with no colour, and for none', () => {
    const grey = paletteOf(pixels([200, 200, 200, 300], [20, 20, 20, 300]), 77);
    expect(grey).toEqual(seededPalette(77));
    expect(paletteOf([], 77)).toEqual(seededPalette(77));
    expect(seededPalette(77)).not.toEqual(seededPalette(78));
    // pixels that are not there do not count
    expect(paletteOf([255, 0, 0, 0, 255, 0, 0, 0], 5)).toEqual(seededPalette(5));
  });

  it('are written for the page', () => {
    expect(cssColor([1, 0.5, 0])).toBe('rgb(255 128 0)');
    expect(cssColor([2, -1, 0.25])).toBe('rgb(255 0 64)');
    expect(rgbOfHsv(0, 1, 1)).toEqual([1, 0, 0]);
    expect(rgbOfHsv(120, 1, 1)).toEqual([0, 1, 0]);
    expect(rgbOfHsv(-120, 1, 1)).toEqual([0, 0, 1]);
  });
});

describe('the stage’s colour filter', () => {
  it('leaves the colour as it is near plain, and comes in from nothing beyond: no step', () => {
    const [lo, hi] = FILTER_REST;
    expect(filterSat(1)).toBe(1);
    expect(filterSat(lo)).toBe(1);
    expect(filterSat(hi)).toBe(1);
    expect(filterSat(lo - 0.001)).toBeGreaterThan(0.99);
    expect(filterSat(hi + 0.001)).toBeLessThan(1.01);
    // a build's grey and a drop's burst are what the show asks for
    expect(filterSat(0.35)).toBeCloseTo(0.35, 6);
    expect(filterSat(1.6)).toBeCloseTo(1.6, 6);
    expect(filterSat(-1)).toBe(0);
  });
});

describe('the backdrop’s light for 배경 밝기', () => {
  it('is nothing at 0, all at 1, and more than its share between', () => {
    expect(backdropBrightness(0)).toBe(0);
    expect(backdropBrightness(1)).toBe(1);
    expect(backdropBrightness(0.35)).toBeGreaterThan(0.6);
    expect(backdropBrightness(0.35)).toBeLessThan(0.7);
    expect(backdropBrightness(9)).toBe(1);
  });
});
