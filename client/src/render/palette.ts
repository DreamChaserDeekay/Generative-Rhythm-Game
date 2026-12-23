import type { LaneColor } from '../engine/config';

/** Lane colours by the lane's colour in its key mode's layout (기본 of 설정 → 기어·노트 → 노트 색). */
export const LANE_COLORS: Record<LaneColor, number> = {
  white: 0xeaf6ff,
  blue: 0x4fc3ff,
  gold: 0xffc94f,
  // the side lanes' colours vivid, as DJMAX's side tracks are (the user's, 2026-11-17: the lavender and the pale
  // orange were too faint): a hot pink on the left, a deep orange on the right
  sideL: 0xff2e9a,
  sideR: 0xff6a12,
};

/** Hit-effect colour per grade class (matches the grades' CSS variables). */
export const GRADE_COLORS: Record<string, number> = {
  'g-max': 0x7cf7ff,
  'g-high': 0x8bff9c,
  'g-mid': 0xffe26b,
  'g-low': 0xffb15c,
  'g-break': 0xff4d6a,
};

/** A colour less vivid than this (its saturation) is as good as white; a lane's light is at least as vivid as VIVID. */
const PALE = 0.1;
const VIVID = 0.6;

/**
 * The colour of the light of a lane whose colour (or whose hits' skin's: MediaTexture.tone) is `own`: what its best
 * hits and its held notes shine in, so that several lanes struck at once each still show as themselves. (A hit short
 * of the best shines in its judgement's colour: what fell short tells more than where.) An own colour as good as
 * white takes the best judgement's, for its light would be a white bar; a pale one is made vivid, a dark one bright. A
 * red near pure is eased off it: flashes of saturated red are the ones WCAG 2.3.1 is strictest on.
 */
export function laneLight(own: number): number {
  const rgb = [(own >> 16) & 0xff, (own >> 8) & 0xff, own & 0xff];
  const top = Math.max(...rgb);
  const vivid = top > 0 ? (top - Math.min(...rgb)) / top : 0;
  if (vivid < PALE) return GRADE_COLORS['g-max'];
  const stretch = Math.max(1, VIVID / vivid);
  const [r, g, b] = rgb.map((c) => 255 * (1 - (1 - c / top) * stretch));
  const red = r / (r + g + b) >= 0.78;
  const out = [r, red ? Math.max(g, r * 0.22) : g, red ? Math.max(b, r * 0.36) : b].map(Math.round);
  return (out[0] << 16) | (out[1] << 8) | out[2];
}

/** FEVER tint per multiplier (x2..x5): the --fever-2..5 tokens, kept off the accent and the brand colour. */
export const FEVER_COLORS: Record<number, number> = {
  2: 0x6dff8a,
  3: 0xffd84f,
  4: 0xff8f4f,
  5: 0xff6b6b,
};
