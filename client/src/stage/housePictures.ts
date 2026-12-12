/**
 * The stage's house pictures: what the play's backdrop (backdrop.ts) is made of for a song with no jacket. Each is
 * an abstract picture (light, gas, liquid, glass) with no subject, since the backdrop mirrors, tiles and bends its
 * picture. A song gets one by its number, and its colours are turned by its number too, so that two songs that
 * share a picture do not look alike, and a song looks the same every time.
 *
 * The pictures are client/public/backdrops/<name>.webp, made with the image model (scripts/assets/make_backdrops.py,
 * built by build_backdrops.py; where each came from: assets-src/PROVENANCE.md). The names here and the files there
 * are changed together (housePictures.test.ts holds them to each other).
 */
export const HOUSE_PICTURES = ['aurora', 'bokeh', 'crystal', 'ink', 'lasers', 'liquid', 'nebula', 'neon'] as const;
export type HousePicture = (typeof HOUSE_PICTURES)[number];

/**
 * A picture's colours are turned by a whole number of these (degrees round the colour wheel), no further than
 * TURN_MOST_DEG either way: far enough for another look, not so far that a deep blue becomes a dark yellow (which
 * reads as mud).
 */
export const TURN_STEP_DEG = 30;
export const TURN_MOST_DEG = 60;

export interface HouseChoice {
  name: HousePicture;
  url: string;
  /** How far round its colours are turned (degrees, either way). */
  turn: number;
}

/** The house picture of the song whose number is `seed`. */
export function housePicture(seed: number): HouseChoice {
  const n = seed >>> 0;
  const name = HOUSE_PICTURES[n % HOUSE_PICTURES.length];
  // (the turn from other bits than the picture: every picture comes in every turn)
  const steps = TURN_MOST_DEG / TURN_STEP_DEG;
  const turn = TURN_STEP_DEG * (((n >>> 8) % (2 * steps + 1)) - steps);
  return { name, url: `${import.meta.env.BASE_URL}backdrops/${name}.webp`, turn };
}
