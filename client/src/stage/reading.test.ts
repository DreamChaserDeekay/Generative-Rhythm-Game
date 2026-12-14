import { expect, it } from 'vitest';
import { readingPeaks, readingWeight } from './reading';

it('anticipates jacks, dense streams, chords and FX overlapping a hold release', () => {
  const lanes = [{kind:'key'}, {kind:'key'}, {kind:'key'}, {kind:'side'}] as const;
  const peaks = readingPeaks([
    {t:0,lane:1}, {t:900,lane:0}, {t:1020,lane:0},
    {t:2000,lane:0},{t:2000,lane:1},{t:2000,lane:2},
    {t:3500,lane:1,endT:4500},{t:4420,lane:3},
    ...[0,1,2,0,1].map((lane,i)=>({lane,t:6000+i*125})),
  ], lanes);
  expect(peaks).toEqual([900,1020,2000,4420,6000,6500]);
  expect(readingWeight(peaks, 0)).toBe(0);
  expect(readingWeight(peaks, 390)).toBeCloseTo(0.5);
  expect(readingWeight(peaks, 6250)).toBe(1);
  expect(readingWeight(peaks, 8000)).toBe(0);
  expect(readingWeight([], 0)).toBe(0);
});
