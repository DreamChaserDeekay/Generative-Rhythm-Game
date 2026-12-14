import { expect, it } from 'vitest';
import { ImpactMask, MASK_LANES } from './impactMask';
import { computeTrackGeometry } from './layout';
import { keyModes } from '../engine/config';

it('guards only intersecting keys and FX, with less spill on the immediate neighbour', () => {
  const mask = new ImpactMask(computeTrackGeometry(keyModes['6K+FX'], 6, 40, 'half').lanes);
  mask.begin();
  mask.observe(2, 40, 40);
  mask.finish();
  expect(Array.from(mask.beam)).toEqual([1, 0, 1, 0, 0, 0, 0, 0]);
  expect(mask.impact[1]).toBeGreaterThan(0);
  expect(mask.impact[1]).toBeLessThan(mask.impact[2]);
  expect(mask.impact[5]).toBe(0);
  expect(mask.bridge(1.5, 2)).toBe(0);
  mask.begin();
  mask.observe(7, -1500, 72);
  mask.finish();
  expect(Array.from(mask.beam)).toEqual([0, 0, 0, 0, 1, 1, 1, 1]);
  expect(mask.impact[2]).toBe(0);
});

it('retains full overlap protection through an alternating stream and clears it on retry', () => {
  const mask = new ImpactMask(computeTrackGeometry(keyModes['4K'], 4, 40).lanes);
  mask.begin();
  mask.observe(0, -200, Infinity);
  mask.observe(1, -75, Infinity);
  mask.observe(3, 50, 50);
  mask.finish();
  expect(Array.from(mask.impact)).toEqual([1, 1, 1, 1]);
  mask.begin();
  mask.finish();
  expect(mask.impact.some(Boolean)).toBe(false);
  expect(mask.beam.some(Boolean)).toBe(false);
});

it('allocates enough particle zones for every supported mode', () => {
  for (const mode of Object.values(keyModes)) expect(mode.lanes.length).toBeLessThanOrEqual(MASK_LANES);
});
