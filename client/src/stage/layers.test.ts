import { describe, expect, it } from 'vitest';
import { FILTER_REST, filterSat, stageColorFilter, stageLook } from './layers';

describe('the play’s colour, however it is shown', () => {
  it('is plain through the quiet scenes’ looks, and comes in from nothing beyond them', () => {
    for (const sat of [FILTER_REST[0], 0.85, 1, 1.25, FILTER_REST[1]]) expect(stageLook({ sat, invert: false, chroma: 0 }, 1080).sat).toBe(1);
    // a build's end and a drop's burst are as the look has them
    expect(stageLook({ sat: 0.35, invert: false, chroma: 0 }, 1080).sat).toBeCloseTo(0.35, 9);
    expect(stageLook({ sat: 1.6, invert: false, chroma: 0 }, 1080).sat).toBeCloseTo(1.6, 9);
    // and just past plain there is no step: the colour has barely moved
    expect(stageLook({ sat: FILTER_REST[0] - 0.005, invert: false, chroma: 0 }, 1080).sat).toBe(1);
    expect(filterSat(0.7)).toBeGreaterThan(0.85);
    expect(filterSat(0.7)).toBeLessThan(1);
  });

  it('pulls the colours apart by the screen’s height, in half pixels, and not at all for next to nothing', () => {
    expect(stageLook({ sat: 1, invert: false, chroma: 10 }, 1080).chroma).toBe(10);
    expect(stageLook({ sat: 1, invert: false, chroma: 10 }, 720).chroma).toBe(6.5);
    expect(stageLook({ sat: 1, invert: false, chroma: 10 }, 2160).chroma).toBe(20);
    expect(stageLook({ sat: 1, invert: false, chroma: 0.4 }, 1080).chroma).toBe(0);
    expect(stageLook({ sat: 1, invert: true, chroma: 0 }, 1080).invert).toBe(true);
  });

  it('fills in the one object it is given: nothing is made each frame', () => {
    const out = { sat: 1, invert: false, chroma: 0 };
    expect(stageLook({ sat: 0.5, invert: true, chroma: 6 }, 1080, out)).toBe(out);
    expect(out).toEqual({ sat: filterSat(0.5), invert: true, chroma: 6 });
  });

  it('builds a lightweight compositor CSS color filter only outside FILTER_REST (never SVG url()), and blocks invert under reducedFlash', () => {
    expect(stageColorFilter({ sat: 1, invert: false })).toBe('');
    expect(stageColorFilter({ sat: 0.35, invert: false })).toBe('saturate(0.35)');
    expect(stageColorFilter({ sat: 1.6, invert: true })).toBe('saturate(1.60) invert(1) hue-rotate(180deg)');
    expect(stageColorFilter({ sat: 1, invert: true }, true)).toBe('');
    expect(stageColorFilter({ sat: 0.35, invert: true }, true)).toBe('saturate(0.35)');
    expect(stageColorFilter({ sat: 1.6, invert: true })).not.toContain('url(');
  });
});
