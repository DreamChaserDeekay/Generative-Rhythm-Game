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

/** Structure tensor of the cover swatch. The sign of the gradient must not depend on image inversion. */
export function jacketForm(rgba: Uint8ClampedArray, side: number) {
  const luma = (pixel: number) => {
    const i = pixel * 4;
    return (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) / 255;
  };
  let xx = 0, xy = 0, yy = 0, space = 0, xSum = 0, ySum = 0, total = 0;
  for (let y = 1; y < side - 1; y++) {
    for (let x = 1; x < side - 1; x++) {
      const i = x + y * side;
      const dx = luma(i + 1) - luma(i - 1);
      const dy = luma(i + side) - luma(i - side);
      xx += dx * dx;
      xy += dx * dy;
      yy += dy * dy;
      if (dx * dx + dy * dy < 0.005) space++;
      const w = luma(i) ** 3;
      xSum += (x + 0.5) * w;
      ySum += (y + 0.5) * w;
      total += w;
    }
  }
  return {
    angle: Math.hypot(xx - yy, 2 * xy) < 0.01 ? 0 : 0.5 * Math.atan2(2 * xy, xx - yy),
    space: space / Math.max(1, (side - 2) ** 2),
    x: total > 0 ? xSum / (side * total) : 0.5,
    y: total > 0 ? ySum / (side * total) : 0.5,
  };
}
