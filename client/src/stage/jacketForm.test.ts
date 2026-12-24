import { expect, it } from 'vitest';
import { jacketFeatures, jacketForm, jacketMotionRisk, jacketPale, jacketPois, materialOf, materials, packedPois } from './jacketForm';

it('damps dense high-contrast patterns while preserving a plain field or a single sharp edge', () => {
  const n = 48;
  const pixels = new Uint8ClampedArray(4 * n * n);
  for (const style of ['flat', 'edge', 'checker']) {
    for (let i = 0; i < n * n; i++) {
      const x = i % n, y = Math.floor(i / n);
      const white = style === 'flat' || (style === 'edge' ? x < 24 : (Math.floor(x / 3) + Math.floor(y / 3)) % 2 === 0);
      pixels.fill(white ? 255 : 0, i * 4, i * 4 + 4);
    }
    expect(jacketMotionRisk(jacketFeatures(pixels, n))).toBe(style === 'checker' ? 1 : 0);
  }
});

it('takes a white cover for pale, and one as light as most are not', () => {
  const cover = (share: number, light: number) => {
    const pixels = new Uint8ClampedArray(4 * 100).fill(255);
    for (let i = Math.round(share * 100); i < 100; i++) pixels.fill(light, i * 4, i * 4 + 3);
    return jacketPale(pixels);
  };
  expect(cover(1, 0)).toBe(1);
  expect(cover(0.9, 128)).toBe(1);
  expect(cover(0.5, 0)).toBe(0);
  expect(cover(0, 128)).toBe(0);
  expect(cover(0.7, 0)).toBeCloseTo(0.5, 6);
  expect(jacketPale(new Uint8ClampedArray(0))).toBe(0);
});

it('locates five separate subjects in texture coordinates and frames the light centroid', () => {
  const n = 48;
  const pixels = new Uint8ClampedArray(4 * n * n);
  const paint = (x: number, y: number, rgb: number[]) => {
    for (let row = y - 3; row <= y + 3; row++) {
      for (let col = x - 3; col <= x + 3; col++) pixels.set([...rgb, 255], 4 * (row * n + col));
    }
  };
  paint(10, 10, [255, 255, 255]);
  paint(37, 10, [230, 230, 230]);
  paint(37, 37, [255, 65, 0]);
  paint(10, 37, [140, 140, 140]);
  paint(24, 24, [130, 130, 130]);
  const points = jacketPois(pixels, n);
  expect(points.map((p) => p.kind)).toEqual(['detail', 'highlight', 'color', 'secondary', 'secondary', 'wide']);
  expect(points[0].x).toBeLessThan(0.35);
  expect(points[0].y).toBeGreaterThan(0.65);
  expect(points[1].x).toBeGreaterThan(0.65);
  expect(points[1].y).toBeGreaterThan(0.65);
  expect(points[2].x).toBeGreaterThan(0.65);
  expect(points[2].y).toBeLessThan(0.35);
  expect(points[5].y).toBeGreaterThan(0.5);
  for (const [i, p] of points.slice(0, 5).entries()) {
    expect(Math.min(p.x, p.y, 1 - p.x, 1 - p.y)).toBeGreaterThanOrEqual(0.15);
    for (const q of points.slice(0, i)) expect(Math.hypot(q.x - p.x, q.y - p.y)).toBeGreaterThanOrEqual(0.24);
  }
  expect(packedPois(pixels, n)).toEqual(new Float32Array(points.flatMap(({ x, y }) => [x, y])));
});

it('uses the same finite anchors for a missing, black or solid jacket', () => {
  for (const value of [0, 128, 255]) {
    expect(packedPois(new Uint8ClampedArray(4 * 48 ** 2).fill(value), 48)).toEqual(packedPois());
  }
  expect(packedPois()).toEqual(new Float32Array([0.5, 0.52, 0.3, 0.64, 0.7, 0.38, 0.34, 0.34, 0.66, 0.66, 0.5, 0.5]));
});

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
