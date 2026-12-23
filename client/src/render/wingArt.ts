import { mix, smoothstep } from '../stage/frameMath';
import type { Rgb } from '../stage/palette';

/** A material's own tint in the side lighting and its share (jacketForm's materials, in their order; a circuit has none). */
const TINTS: readonly (readonly [Rgb, number] | null)[] = [
  [[0.65, 0.82, 1.0], 0.42],
  [[1.0, 0.68, 0.37], 0.55],
  [[0.85, 0.64, 0.98], 0.32],
  [[0.38, 0.68, 1.0], 0.50],
  [[1.0, 0.52, 0.26], 0.45],
  [[0.56, 0.45, 1.0], 0.40],
  null,
  [[0.25, 1.0, 0.68], 0.42],
];

/** The play's own share in the side lighting at this moment. */
export interface WingState {
  /** jacketForm's materials, by index. */
  material: number;
  openL: number;
  openR: number;
  closing: number;
  /** The hand that struck last (-1 left, 1 right, 0 none) and what is left of its stroke. */
  hand: number;
  attack: number;
  voice: number;
  /** Share of the phrase's slots that have been played. */
  active: number;
  /** The closing scene's tint: toward the first colour (-1) or the second (1). */
  stem: number;
  bright: number;
  reduced: boolean;
}

/** The side lighting's two ends of colour, and into `light` the light and the memory of each side (left, right): the same at every pixel of a frame. */
export function packWings(light: Float32Array, endA: Float32Array, endB: Float32Array, main: Rgb, second: Rgb, w: Readonly<WingState>): void {
  const own = TINTS[w.material];
  const share = own ? own[1] : 0;
  const stem = w.stem < 0 ? main : second;
  const toStem = Math.abs(w.stem) * w.closing;
  for (let i = 0; i < 3; i++) {
    const tint = own ? own[0][i] : 0;
    endA[i] = mix(mix(main[i], tint, share), stem[i], toStem);
    endB[i] = mix(mix(second[i], tint, share), stem[i], toStem);
  }
  const safe = (1 - 0.55 * smoothstep(0.72, 1, w.bright)) * (w.reduced ? 0.35 : 1) * (1 - 0.44 * w.closing);
  for (let side = 0; side < 2; side++) {
    const gain = mix(0.14, 1, side === 0 ? w.openL : w.openR) * safe;
    const hit = Math.max(0, side === 0 ? -w.hand : w.hand) * w.attack;
    light[side] = (0.16 + 0.04 * w.active + 0.045 * hit + 0.025 * w.voice) * gain;
    light[2 + side] = gain;
  }
}

/** Smooth side lighting with the original hand, stem and phrase responses.
 * Keep this layer in screen space, separate from the polygons at the lane. */
export const WING_ART = `
uniform vec4 uWingLight;   // packWings: the light of the left and the right side, then their memory of the phrase
uniform vec3 uWingA;
uniform vec3 uWingB;
uniform vec2 uPhrase;      // seed, share of the phrase before
uniform float uMarks[16];
uniform float uEchoes[16];

vec3 wingLight(vec2 uv) {
  bool left = uv.x < 0.5;
  // Interpolate the strength of neighbouring beats without drawing their positions.
  float slot = uv.y * 7.0;
  int i = (left ? 0 : 8) + min(6, int(slot));
  float k = smoothstep(0.0, 1.0, fract(slot));
  float mark = mix(uMarks[i], uMarks[i+1], k);
  float echo = mix(uEchoes[i], uEchoes[i+1], k) * uPhrase.y;
  vec3 tint = mix(uWingA, uWingB, 0.5 + 0.36 * sin(uPhrase.x + (left ? -1.6 : 1.6) + uv.y * 2.2));
  vec3 memory = uColC * (0.06 * mark + 0.04 * echo + 0.05 * mark * echo);
  return left ? tint * uWingLight.x + memory * uWingLight.z : tint * uWingLight.y + memory * uWingLight.w;
}
`;
