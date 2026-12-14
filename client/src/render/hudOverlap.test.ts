import { expect, it } from 'vitest';
import { keyModes } from '../engine/config';
import { HudOverlap } from './hudOverlap';
import { computeTrackGeometry } from './layout';

it('tracks judgement and combo separately, ignoring clipped or absent notes', () => {
  const text = new HudOverlap();
  text.layout(120, 25, 300, 40);
  text.begin();
  text.note(1, 100, 116);
  text.note(2, 280, 295);
  text.note(3, 157, 118);
  expect([text.judge, text.combo]).toEqual([2, 4]);
  text.begin();
  text.note(0, 0, 410);
  expect([text.judge, text.combo]).toEqual([1, 1]);
  text.begin();
  expect([text.judge, text.combo]).toEqual([0, 0]);
});

it('combines notes under an FX half into one soft edge without dimming the other half', () => {
  const text = new HudOverlap();
  const lanes = computeTrackGeometry(keyModes['6K+FX'], 6, 40, 'half').lanes;
  expect(text.mask(0, lanes, 80)).toBe('');
  const half = text.mask(1, lanes, 80);
  expect(half).toContain('50% - 246px');
  expect(half).toContain('50% + 6px');
  expect(text.mask(0b1111, lanes, 80)).toEqual(half);
  expect(text.mask(0b10000001, lanes, 80)).toContain('50% + 246px');
});
