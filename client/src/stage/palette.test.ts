import { describe, expect, it } from 'vitest';
import { filterSat, FILTER_REST } from './layers';
import { cssColor, LIGHT_LUMINANCE, LIGHT_RED, paletteOf, rgbOfHsv, seededPalette, stageLight } from './palette';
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

describe('the light round the track', () => {
  const rgb = (hex: number) => [(hex >> 16) & 0xff, (hex >> 8) & 0xff, hex & 0xff].map((c) => c / 255) as [number, number, number];
  const hue = (hex: number) => hueOf(rgb(hex));
  const pale = (hex: number) => Math.min(...rgb(hex));
  const luminance = (hex: number) => {
    const [r, g, b] = rgb(hex).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };

  it('is the cover’s: the rails in its main colour, the waves on them in its second, however little of it there is', () => {
    // a brown yard with a teal drum in it
    const p = paletteOf(pixels([120, 82, 48, 400], [40, 140, 140, 30], [90, 88, 86, 200]), 1);
    const light = stageLight(p);
    expect(p.seeded).toBeUndefined();
    expect(p.single).toBeUndefined();
    expect(apart(hue(light.primary), 28)).toBeLessThan(12);
    expect(apart(hue(light.accent), 180)).toBeLessThan(15);
  });

  it('runs only a shade toward the second colour up the track', () => {
    const light = stageLight(paletteOf(pixels([220, 90, 20, 300], [30, 60, 220, 200]), 1));
    expect(apart(hue(light.secondary), hue(light.primary))).toBeGreaterThan(8);
    expect(apart(hue(light.secondary), hue(light.primary))).toBeLessThan(20);
  });

  it('is one light, its waves a pale shade of it, for a cover of one colour', () => {
    const p = paletteOf(pixels([30, 90, 200, 400]), 1);
    const light = stageLight(p);
    expect(p.single).toBe(true);
    expect(apart(hue(light.accent), hue(light.primary))).toBeLessThan(6);
    expect(pale(light.accent)).toBeGreaterThan(pale(light.primary) + 0.3);
  });

  it('is a dark cover’s as well; only one with no colour gives its song’s number’s', () => {
    const dark = paletteOf(pixels([26, 10, 8, 300], [6, 6, 6, 300]), 1);
    expect(dark.seeded).toBeUndefined();
    expect(apart(hue(stageLight(dark).primary), 7)).toBeLessThan(15);
    expect(paletteOf(pixels([200, 200, 200, 300]), 77).seeded).toBe(true);
  });

  it('is bright enough to be seen and never near a pure red, whatever the hue', () => {
    for (let h = 0; h < 360; h += 5) {
      const light = stageLight({ main: rgbOfHsv(h, 0.8, 0.9), second: rgbOfHsv(h + 90, 0.8, 0.9), accent: [1, 1, 1] });
      for (const hex of [light.primary, light.secondary, light.accent]) {
        const [r, g, b] = rgb(hex);
        expect(luminance(hex), hex.toString(16)).toBeGreaterThan(LIGHT_LUMINANCE - 0.01);
        expect(r / (r + g + b), hex.toString(16)).toBeLessThan(LIGHT_RED + 0.01);
      }
    }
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
