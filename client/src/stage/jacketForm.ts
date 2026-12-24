import type { VisualProfile } from './visualProfile';

/** These indices select materials in the backdrop shader, within the existing camera profiles. */
export const materials = ['water', 'brass', 'silk', 'windows', 'metal', 'facets', 'circuit', 'breaks'] as const;
export function materialOf(genre: string | null | undefined, profile: VisualProfile): (typeof materials)[number] {
  const tag = (genre ?? '').toLowerCase();
  if (/ballad|발라드/.test(tag)) return 'silk';
  if (/city[ -]?pop|시티팝|synth[ -]?(wave|pop)/.test(tag)) return 'windows';
  if (/\b(rock|metal|punk|metalcore|hardrock|postrock)\b|록|락|메탈/.test(tag)) return 'metal';
  if (/\b(dnb|drum\s*(?:and|&|n|'n')\s*bass|jungle|breakbeat)\b|드럼앤베이스/.test(tag)) return 'breaks';
  if (/trance|트랜스/.test(tag)) return 'facets';
  if (/hardcore|speedcore|gabber|하드코어/.test(tag)) return 'circuit';
  return profile === 'classical' ? 'water' : profile === 'jazz_lounge' ? 'brass' : profile === 'melodic_pop' ? 'silk' : 'circuit';
}

export type StageMaterial = (typeof materials)[number];

export type PoiKind = 'detail' | 'highlight' | 'color' | 'secondary' | 'wide';
export interface JacketPoi {
  /** Texture coordinates, with the origin at the bottom left. */
  x: number;
  y: number;
  weight: number;
  kind: PoiKind;
}

const POI_KINDS = ['detail', 'highlight', 'color', 'secondary', 'secondary', 'wide'] as const;
const DEFAULT_POINTS = [[0.50, 0.52], [0.30, 0.64], [0.70, 0.38], [0.34, 0.34], [0.66, 0.66], [0.50, 0.50]];

/** Analyse the same square crop as the texture once, when the jacket arrives. */
export function jacketPois(rgba: Uint8ClampedArray, side: number): JacketPoi[] {
  const points = DEFAULT_POINTS.map(([x, y], i) => ({ x, y, weight: 0, kind: POI_KINDS[i] }));
  if (side < 5 || rgba.length < 4 * side * side) return points;
  const size = side * side;
  const luma = new Float32Array(size);
  const color = new Float32Array(size);
  let low = 1, high = 0, minColor = 1, maxColor = 0, total = 0, cx = 0, cy = 0;
  for (let i = 0; i < size; i++) {
    const r = rgba[4 * i] / 255, g = rgba[4 * i + 1] / 255, b = rgba[4 * i + 2] / 255;
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const saturation = Math.max(r, g, b) - Math.min(r, g, b);
    luma[i] = l;
    color[i] = saturation * 4 * l * (1 - l);
    low = Math.min(low, l);
    high = Math.max(high, l);
    minColor = Math.min(minColor, saturation);
    maxColor = Math.max(maxColor, saturation);
    const w = l * l * l;
    total += w;
    cx += (i % side + 0.5) * w;
    cy += (Math.floor(i / side) + 0.5) * w;
  }
  if (high - low < 0.01 && maxColor - minColor < 0.01) return points;

  // Five independent subjects, then one framing anchor. The anchor may coincide
  // with a subject: moving it away from the light centroid would bias wide shots.
  const detail = new Float32Array(size);
  const highlight = new Float32Array(size);
  const pigment = new Float32Array(size);
  const margin = Math.max(1, Math.ceil(side * 0.15 - 0.5));
  for (let y = margin; y < side - margin; y++) {
    for (let x = margin; x < side - margin; x++) {
      const i = x + y * side;
      const a = i - side, b = i + side;
      const dx = luma[a+1] - luma[a-1] + 2 * (luma[i+1] - luma[i-1]) + luma[b+1] - luma[b-1];
      const dy = luma[b-1] - luma[a-1] + 2 * (luma[b] - luma[a]) + luma[b+1] - luma[a+1];
      let sum = 0, square = 0, bright = 0, chroma = 0;
      for (let row = a; row <= b; row += side) {
        for (let p = row - 1; p <= row + 1; p++) {
          const l = luma[p];
          sum += l;
          square += l * l;
          bright += l * l * l;
          chroma += color[p];
        }
      }
      const contrast = Math.sqrt(Math.max(0, square / 9 - (sum / 9) ** 2));
      detail[i] = Math.sqrt(dx * dx + dy * dy) * contrast;
      highlight[i] = (bright / 9) * (0.68 + Math.min(0.32, contrast * 2));
      pigment[i] = chroma / 9;
    }
  }
  const scores = [detail, highlight, pigment, detail, detail];
  for (let k = 0; k < scores.length; k++) {
    const point = points[k];
    const baseX = point.x, baseY = point.y;
    let best = -Infinity;
    for (let y = margin; y < side - margin; y++) {
      for (let x = margin; x < side - margin; x++) {
        const i = x + y * side;
        const u = (x + 0.5) / side, v = 1 - (y + 0.5) / side;
        const weight = scores[k][i] + (k === 4 ? 0.6 * pigment[i] : 0);
        // On ties (including a monochrome picture's color slot), prefer a
        // useful feature close to the default over the first pixel in the row.
        const score = weight + 1e-4 * (detail[i] + highlight[i] - (u - baseX) ** 2 - (v - baseY) ** 2);
        if (score <= best) continue;
        let j = 0;
        while (j < k && (u - points[j].x) ** 2 + (v - points[j].y) ** 2 >= 0.24 ** 2) j++;
        if (j < k) continue;
        best = score;
        point.x = u;
        point.y = v;
        point.weight = weight;
      }
    }
  }
  if (total > 0) {
    points[5].x = 0.35 + 0.3 * cx / (side * total);
    points[5].y = 0.65 - 0.3 * cy / (side * total);
    points[5].weight = total / size;
  }
  return points;
}

/** Two texture-space points per vec4. Both WebGL paths share this layout. */
export function packedPois(rgba: Uint8ClampedArray = new Uint8ClampedArray(0), side = 0): Float32Array {
  return new Float32Array(jacketPois(rgba, side).flatMap(({ x, y }) => [x, y]));
}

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

/** Dense, high-contrast prints can flash when the camera travels across them.
 * Neither a flat white sky nor a detailed but low-contrast photo needs this. */
export function jacketMotionRisk(f: JacketFeatures): number {
  const rise = (v: number) => Math.min(1, Math.max(0, v));
  return rise((f.contrast - 0.72) / 0.24) * rise((f.complexity - 0.34) / 0.50);
}

/** How pale a cover is all over (0: as light as most covers, or darker .. 1: next to white): light laid on it shows as a flash sooner. */
export function jacketPale(rgba: Uint8ClampedArray): number {
  let sum = 0;
  for (let i = 0; i < rgba.length; i += 4) sum += 0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2];
  const mean = (4 * sum) / (255 * Math.max(4, rgba.length));
  return Math.min(1, Math.max(0, (mean - 0.55) / 0.3));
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
