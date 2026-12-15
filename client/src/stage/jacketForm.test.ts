import { expect, it } from 'vitest';
import { jacketFeatures, jacketForm, materialOf, materials } from './jacketForm';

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

it('extracts straightness, symmetry, contrast, complexity, and monochrome chroma from covers', () => {
  const side = 32;
  // 1) Crisp diagonal high-contrast saturated stripes (asymmetric, anisotropic, vivid)
  const diag = new Uint8ClampedArray(4 * side * side);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const band = ((x + y) % 8) < 4;
      const i = (x + y * side) * 4;
      diag[i] = band ? 255 : 16;
      diag[i + 1] = band ? 235 : 12;
      diag[i + 2] = band ? 40 : 30;
      diag[i + 3] = 255;
    }
  }
  const fDiag = jacketFeatures(diag, side);
  expect(fDiag.anisotropy).toBeGreaterThan(0.6);
  expect(fDiag.contrast).toBeGreaterThan(0.5);
  expect(fDiag.complexity).toBeGreaterThan(0.35);
  expect(fDiag.chroma).toBeGreaterThan(0.55);

  // 2) Symmetric centered monochrome circular glow (isotropic, symmetric, monochrome)
  const monoOrb = new Uint8ClampedArray(4 * side * side);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const dx = (x - (side - 1) * 0.5) / (side * 0.5);
      const dy = (y - (side - 1) * 0.5) / (side * 0.5);
      const v = Math.round(235 * Math.exp(-3.2 * (dx * dx + dy * dy)));
      const i = (x + y * side) * 4;
      monoOrb[i] = v;
      monoOrb[i + 1] = v;
      monoOrb[i + 2] = v;
      monoOrb[i + 3] = 255;
    }
  }
  const fMono = jacketFeatures(monoOrb, side);
  expect(fMono.symmetry).toBeGreaterThan(0.95);
  expect(fMono.anisotropy).toBeLessThan(0.2);
  expect(fMono.chroma).toBeLessThan(0.05);
});
