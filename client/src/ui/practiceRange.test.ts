import { describe, expect, it } from 'vitest';
import { breakPractice, rangePoints, sectionRange, stepRange } from './practiceRange';

describe('practice from the result', () => {
  const timing = { offsetMs: 0, meter: [], tempoMap: [{ beat: 0, bpm: 120 }] };
  const note = (t: number, endT: number) => ({ t, endT, beat: t / 500, lane: 0, type: 'hold' as const });
  it('selects the densest four bars with one lead bar and preserves chained holds on both sides', () => {
    const notes = [note(17000, 19200), note(5100, 6800), note(18700, 20000), note(3800, 5500)];
    const drill = breakPractice({ timing, notes }, [1000, 10000, 13000, 17999], 24000);
    expect(drill).toMatchObject({
      count: 3, focusMs: 10000, bars: 4,
      practice: { startMs: 8000, endMs: 20000, rate: 0.85, loop: true },
    });
    expect(breakPractice({ timing, notes }, [8000, 15999], 24000)?.practice.startMs).toBe(3800);
  });
  it('keeps a miss at the song end, skips a perfect run, and avoids the next downbeat', () => {
    const chart = { timing, notes: [note(0, 500), note(8000, 12000)] };
    expect(breakPractice(chart, [12005], 12000)?.practice.endMs).toBe(12000);
    expect(breakPractice(chart, [], 12000)).toBeNull();
    expect(breakPractice(chart, [0], 12000)?.practice.endMs).toBeLessThan(8000);
  });
});

describe('a practice segment by key', () => {
  // bars every 2 s, the chart ends at 9 s
  const points = rangePoints([0, 2000, 4000, 6000, 8000], 9000);

  it('takes the bar lines and the end', () => {
    expect(points).toEqual([0, 2000, 4000, 6000, 8000, 9000]);
    expect(rangePoints([], 5000)).toEqual([0, 5000]);
  });

  it('moves a bar at a time keeping its length, not past either end', () => {
    expect(stepRange(points, [2000, 6000], 1, false)).toEqual([4000, 8000]);
    expect(stepRange(points, [2000, 6000], -1, false)).toEqual([0, 4000]);
    expect(stepRange(points, [0, 4000], -1, false)).toBeNull();
    expect(stepRange(points, [6000, 9000], 1, false)).toBeNull();
    // off the bar lines (dragged): from the nearest ones
    expect(stepRange(points, [2100, 5900], 1, false)).toEqual([4000, 8000]);
  });

  it('grows and shrinks by a bar, a bar long at least', () => {
    expect(stepRange(points, [2000, 6000], 1, true)).toEqual([2000, 8000]);
    expect(stepRange(points, [2000, 6000], -1, true)).toEqual([2000, 4000]);
    expect(stepRange(points, [2000, 4000], -1, true)).toBeNull();
    expect(stepRange(points, [2000, 9000], 1, true)).toBeNull();
  });

  it('takes a section from its bar to the next one', () => {
    expect(sectionRange(points, 1900, 6100)).toEqual([2000, 6000]);
    expect(sectionRange(points, 8000, 9000)).toEqual([8000, 9000]);
    expect(sectionRange(points, 4000, 4100)).toEqual([4000, 6000]);
  });
});
