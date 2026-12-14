import { expect, it } from 'vitest';
import { jacketForm, materialOf, materials } from './jacketForm';

it('finds a bright edge and negative space, with a centred fallback for black covers', () => {
  const pixels = new Uint8ClampedArray(4 * 16 ** 2);
  expect(jacketForm(pixels, 16)).toEqual({ x: 0.5, y: 0.5, angle: 0, space: 1 });
  for (let i = 0; i < 256; i++) if (i % 16 > 8) pixels.fill(255, i * 4, i * 4 + 4);
  const form = jacketForm(pixels, 16);
  expect(form.x).toBeGreaterThan(0.7);
  expect(form.y).toBeCloseTo(0.5);
  expect(form.angle).toBeCloseTo(0);
  expect(form.space).toBeLessThan(1);
});

it('provides eight distinct materials without relying on a remote genre classifier', () => {
  const tags = ['classical', 'jazz', 'ballad', 'City Pop', 'post-rock', '트랜스', 'Hardcore', 'drum & bass'];
  expect(tags.map((tag, i) => materialOf(tag, i === 0 ? 'classical' : i === 1 ? 'jazz_lounge' : 'electronic_cyber'))).toEqual(materials);
});
