import type { VisualProfile } from './visualProfile';

/** These indices select materials in the backdrop shader, within the existing camera profiles. */
export const materials = ['water', 'brass', 'silk', 'windows', 'metal', 'facets', 'circuit', 'breaks'] as const;
export function materialOf(genre: string | null | undefined, profile: VisualProfile): (typeof materials)[number] {
  const tag = (genre ?? '').toLowerCase();
  if (/ballad|발라드/.test(tag)) return 'silk';
  if (/city[ -]?pop|시티팝|synth[ -]?(wave|pop)/.test(tag)) return 'windows';
  if (/\b(rock|metal|punk|metalcore|hardrock|postrock)\b|록|메탈/.test(tag)) return 'metal';
  if (/\b(dnb|drum\s*(?:and|&|n|'n')\s*bass|jungle|breakbeat)\b|드럼앤베이스/.test(tag)) return 'breaks';
  if (/trance|트랜스/.test(tag)) return 'facets';
  if (/hardcore|speedcore|gabber|하드코어/.test(tag)) return 'circuit';
  return profile === 'classical' ? 'water' : profile === 'jazz_lounge' ? 'brass' : profile === 'melodic_pop' ? 'silk' : 'circuit';
}

export type StageMaterial = (typeof materials)[number];

/** Rich offline visual geometry & colour features extracted from the song's album cover (Phase 4). */
export interface JacketFeatures {
  /** Dominant edge orientation in radians (-pi/2 .. pi/2). */
  angle: number;
  /** Fraction of quiet negative space (0..1). */
  space: number;
  /** Horizontal light centroid (0..1). */
  x: number;
  /** Vertical light centroid (0..1). */
  y: number;
  /** Structure-tensor coherence: 0 = isotropic curves/bokeh, 1 = strong straight/diagonal architecture. */
  anisotropy: number;
  /** Left-right mirror symmetry (0..1). */
  symmetry: number;
  /** Normalized RMS luminance contrast (0..1). */
  contrast: number;
  /** Average high-frequency edge texture complexity (0..1). */
  complexity: number;
  /** Normalized mean chroma (0 = monochrome/B&W film photo, 1 = vivid saturated art). */
  chroma: number;
}

/** Structure tensor of the cover swatch. The sign of the gradient must not depend on image inversion. */
export function jacketForm(rgba: Uint8ClampedArray, side: number) {
  const f = jacketFeatures(rgba, side);
  return { angle: f.angle, space: f.space, x: f.x, y: f.y };
}

/**
 * Extracts 9 offline visual descriptors (dominant angle, negative space, light centroid, straight-vs-curve
 * anisotropy, mirror symmetry, RMS contrast, texture complexity, and chroma/monochrome share) so every
 * album cover shapes its own unique procedural stage architecture without external image APIs.
 */
export function jacketFeatures(rgba: Uint8ClampedArray, side: number): JacketFeatures {
  const luma = (pixel: number) => {
    const i = pixel * 4;
    return (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) / 255;
  };
  let xx = 0, xy = 0, yy = 0, space = 0, xSum = 0, ySum = 0, total = 0;
  let gradSum = 0;
  let lumSum = 0, lumSqSum = 0, chromaSum = 0;
  const nPixels = Math.max(1, side * side);
  for (let p = 0; p < side * side; p++) {
    const i = p * 4;
    const r = rgba[i] / 255;
    const g = rgba[i + 1] / 255;
    const b = rgba[i + 2] / 255;
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    lumSum += l;
    lumSqSum += l * l;
    chromaSum += Math.max(r, g, b) - Math.min(r, g, b);
  }
  let symDiff = 0;
  const halfX = Math.floor(side / 2);
  const symCount = Math.max(1, halfX * side);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < halfX; x++) {
      const li = (x + y * side) * 4;
      const ri = (side - 1 - x + y * side) * 4;
      symDiff += (Math.abs(rgba[li] - rgba[ri]) + Math.abs(rgba[li + 1] - rgba[ri + 1]) + Math.abs(rgba[li + 2] - rgba[ri + 2])) / (3 * 255);
    }
  }
  const interior = Math.max(1, (side - 2) ** 2);
  for (let y = 1; y < side - 1; y++) {
    for (let x = 1; x < side - 1; x++) {
      const i = x + y * side;
      const dx = luma(i + 1) - luma(i - 1);
      const dy = luma(i + side) - luma(i - side);
      xx += dx * dx;
      xy += dx * dy;
      yy += dy * dy;
      const g2 = dx * dx + dy * dy;
      gradSum += Math.sqrt(g2);
      if (g2 < 0.005) space++;
      const w = luma(i) ** 3;
      xSum += (x + 0.5) * w;
      ySum += (y + 0.5) * w;
      total += w;
    }
  }
  const trace = xx + yy;
  const diffEigen = Math.hypot(xx - yy, 2 * xy);
  const meanLum = lumSum / nPixels;
  const stdLum = Math.sqrt(Math.max(0, lumSqSum / nPixels - meanLum * meanLum));
  return {
    angle: diffEigen < 0.01 ? 0 : 0.5 * Math.atan2(2 * xy, xx - yy),
    space: space / interior,
    x: total > 0 ? xSum / (side * total) : 0.5,
    y: total > 0 ? ySum / (side * total) : 0.5,
    anisotropy: trace < 0.01 ? 0 : Math.min(1, diffEigen / trace),
    symmetry: Math.max(0, Math.min(1, 1 - (symDiff / symCount) * 2.2)),
    contrast: Math.min(1, stdLum / 0.36),
    complexity: Math.min(1, (gradSum / interior) / 0.45),
    chroma: Math.min(1, (chromaSum / nPixels) / 0.55),
  };
}
