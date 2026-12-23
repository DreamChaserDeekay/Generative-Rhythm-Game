import { context2d, paintCanvas } from '../render/paintCanvas';

/**
 * A song's colours, taken from its jacket: the stage's light is in them (the backdrop's, the wash over the
 * picture, the tinted flash, the burst out of the lane's far end; the rails and the specks beside them: stageLight).
 * Three: the jacket's main colour, a second one well apart from it, and an accent (the most vivid). A jacket with next
 * to no colour (a black and white one), and a song without a jacket, get colours from the song's own number instead,
 * so that every song has its own.
 */
export type Rgb = readonly [number, number, number];

export interface Palette {
  main: Rgb;
  second: Rgb;
  accent: Rgb;
  /** From the song's number: its jacket has no colour to speak of (or there is none). */
  seeded?: true;
  /** The jacket is all of one colour: `second` is none of its own. */
  single?: true;
}

/** The colours (sRGB numbers) of the light round the track: the rails', what they run to up the track, and the keys' waves on them. */
export interface StageLight {
  primary: number;
  secondary: number;
  accent: number;
}

const BINS = 24;
/** The second colour is at least this far round from the main one (degrees). */
const APART_DEG = 50;
/** A jacket with less vivid colour than this share of its brightness has none to speak of (by the share: a dark jacket's colour is one too). */
const GREY_SHARE = 0.045;
/** A colour well apart from the main one is the jacket's second from this share of the main one's weight on (a teal drum in a brown yard). */
const SECOND_SHARE = 0.05;

function hsv(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 1e-6) {
    if (max === r) h = ((g - b) / d + 6) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
  }
  return [h * 60, max <= 0 ? 0 : d / max, max];
}

export function rgbOfHsv(h: number, s: number, v: number): Rgb {
  const k = (n: number) => (n + ((((h % 360) + 360) % 360) / 60)) % 6;
  const f = (n: number) => v - v * s * Math.max(0, Math.min(k(n), 4 - k(n), 1));
  return [f(5), f(3), f(1)];
}

/**
 * Turns the colours of a picture (RGBA bytes, in place) `degrees` round the colour wheel: each colour as vivid and
 * as bright as it was, greys untouched.
 */
export function turnHue(pixels: Uint8ClampedArray | number[], degrees: number): void {
  if (!(((degrees % 360) + 360) % 360 > 1e-6)) return;
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    const r = pixels[i];
    const g = pixels[i + 1];
    const b = pixels[i + 2];
    if (r === g && g === b) continue;
    const [h, s, v] = hsv(r / 255, g / 255, b / 255);
    const [r2, g2, b2] = rgbOfHsv(h + degrees, s, v);
    pixels[i] = Math.round(r2 * 255);
    pixels[i + 1] = Math.round(g2 * 255);
    pixels[i + 2] = Math.round(b2 * 255);
  }
}

/** A colour for light: its hue kept, vivid and bright enough to show over a dark stage. */
function lit(h: number, s: number, v: number): Rgb {
  return rgbOfHsv(h, Math.min(0.9, Math.max(0.5, s)), Math.min(1, Math.max(0.82, v)));
}

/** The colours of a song with no jacket to take them from: by its number. */
export function seededPalette(seed: number): Palette {
  const hue = (seed >>> 0) % 360;
  const turn = 110 + ((seed >>> 9) % 100);
  return { main: lit(hue, 0.62, 0.9), second: lit(hue + turn, 0.6, 0.9), accent: lit(hue + 35, 0.8, 1), seeded: true };
}

/** How far round from the rails' colour the one they run to is at most (degrees): a shade of the same light, not a third colour. */
const RUN_DEG = 16;
/** How pale the keys' waves are on the rails of a jacket of one colour (1 white). */
const SINGLE_PALE = 0.6;
/** A light's least luminance (0..1), and the most red it may be of all its light (WCAG 2.3.1 counts a saturated red's flashes apart). */
export const LIGHT_LUMINANCE = 0.16;
export const LIGHT_RED = 0.62;

/** A hue as a light's colour: vivid (or `pale` so much), and paler only where vivid it would be dark (blue, violet) or too red. */
function neon(hue: number, pale = 0): number {
  const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  for (let s = 0.86; ; s -= 0.04) {
    const [r, g, b] = rgbOfHsv(hue, s, 1);
    const seen = 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
    if (s > 0.5 && (seen < LIGHT_LUMINANCE || r / (r + g + b) > LIGHT_RED)) continue;
    const [red, green, blue] = [r, g, b].map((c) => Math.round(255 * (c + (1 - c) * pale)));
    return (red << 16) | (green << 8) | blue;
  }
}

/**
 * The light round the track in a song's colours: the rails in its main colour, a shade nearer its second one up the
 * track, and the crests of the keys' waves on them in the second one itself (a jacket's all of one colour: in a pale
 * shade of it). Only the hues are the jacket's: a brown one's light is amber, for brown light is a dim one.
 */
export function stageLight({ main, second, single }: Palette): StageLight {
  const [from] = hsv(...main);
  const [to] = hsv(...second);
  const turn = ((to - from + 540) % 360) - 180;
  return {
    primary: neon(from),
    secondary: neon(from + Math.max(-RUN_DEG, Math.min(RUN_DEG, turn))),
    accent: single ? neon(from, SINGLE_PALE) : neon(to),
  };
}

/**
 * The colours of a picture given as RGBA bytes (a small copy of the jacket is enough: a few hundred pixels).
 * `seed`: the song's number, for a picture with no colour.
 */
export function paletteOf(pixels: ArrayLike<number>, seed: number): Palette {
  const weight = new Float64Array(BINS);
  const sumS = new Float64Array(BINS);
  const sumV = new Float64Array(BINS);
  const sumX = new Float64Array(BINS);
  const sumY = new Float64Array(BINS);
  let vivid = 0;
  let bright = 0;
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    const [h, s, v] = hsv(pixels[i] / 255, pixels[i + 1] / 255, pixels[i + 2] / 255);
    bright += v;
    // (a colour counts by how vivid it is: a grey wall says nothing of the jacket's colours, nor does the noise in its black)
    const w = s * s * v;
    if (w < 0.004) continue;
    vivid += w;
    const bin = Math.min(BINS - 1, Math.floor((h / 360) * BINS));
    weight[bin] += w;
    sumS[bin] += s * w;
    sumV[bin] += v * w;
    const a = (h * Math.PI) / 180;
    sumX[bin] += Math.cos(a) * w;
    sumY[bin] += Math.sin(a) * w;
  }
  if (bright <= 0 || vivid < GREY_SHARE * bright) return seededPalette(seed);
  // a bin with its neighbours: a colour that falls on a bin's edge is one colour still
  const around = (b: number) => weight[b] + 0.6 * (weight[(b + 1) % BINS] + weight[(b + BINS - 1) % BINS]);
  const colorOf = (b: number): [number, number, number] => {
    let x = 0;
    let y = 0;
    let s = 0;
    let v = 0;
    let w = 0;
    for (const k of [b, (b + 1) % BINS, (b + BINS - 1) % BINS]) {
      x += sumX[k];
      y += sumY[k];
      s += sumS[k];
      v += sumV[k];
      w += weight[k];
    }
    return [((Math.atan2(y, x) * 180) / Math.PI + 360) % 360, w > 0 ? s / w : 0, w > 0 ? v / w : 0];
  };
  let first = 0;
  for (let b = 1; b < BINS; b++) if (around(b) > around(first)) first = b;
  const [h1, s1, v1] = colorOf(first);
  const far = (b: number) => {
    const d = Math.abs(((b - first + BINS / 2 + BINS) % BINS) - BINS / 2) * (360 / BINS);
    return d >= APART_DEG;
  };
  let other = -1;
  for (let b = 0; b < BINS; b++) if (far(b) && (other < 0 || around(b) > around(other))) other = b;
  // a jacket all of one colour: its second is the same colour turned a third of the way round
  const single = other < 0 || around(other) <= SECOND_SHARE * around(first);
  const second = single ? ([h1 + 120, s1, v1] as [number, number, number]) : colorOf(other);
  // the accent: the more vivid of the two, pushed brighter
  const pick = second[1] * second[2] > s1 * v1 ? second : ([h1, s1, v1] as [number, number, number]);
  return {
    main: lit(h1, s1, v1),
    second: lit(second[0], second[1], second[2]),
    accent: rgbOfHsv(pick[0], Math.min(0.95, Math.max(0.7, pick[1])), 1),
    ...(single ? { single } : {}),
  };
}

export function cssColor([r, g, b]: Rgb): string {
  const c = (x: number) => Math.round(Math.min(1, Math.max(0, x)) * 255);
  return `rgb(${c(r)} ${c(g)} ${c(b)})`;
}

/** The colours of the jacket at `url` (the song's number's where it cannot be read, or has none). */
export function jacketPalette(url: string | null, seed: number): Promise<Palette> {
  if (!url || typeof Image === 'undefined') return Promise.resolve(seededPalette(seed));
  return new Promise((resolve) => {
    const image = new Image();
    image.decoding = 'async';
    image.onerror = () => resolve(seededPalette(seed));
    image.onload = () => {
      try {
        const canvas = paintCanvas();
        canvas.width = 24;
        canvas.height = 24;
        const g = context2d(canvas);
        if (image.naturalWidth === 0) return resolve(seededPalette(seed));
        const side = Math.min(image.naturalWidth, image.naturalHeight);
        g.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, 24, 24);
        resolve(paletteOf(g.getImageData(0, 0, 24, 24).data, seed));
      } catch {
        resolve(seededPalette(seed));
      }
    };
    image.src = url;
  });
}
