import { clamp, mix, smoothstep, turnMatrix } from './frameMath';
import type { ShotState } from './sample';
import type { ShotCue } from './show';

/** Three vec4s per camera, a transition and how much of its move each camera has made: what packPrint works the frame's cameras out of. */
export const SHOT_FLOATS = 30;
const PHASE_AT = 28;

function packLens(data: Float32Array, offset: number, cue: Readonly<ShotCue>, progress: number): void {
  data[offset] = cue.mode;
  data[offset + 1] = cue.poiFrom;
  data[offset + 2] = cue.poiTo;
  data[offset + 3] = progress;
  data[offset + 4] = cue.zoomFrom;
  data[offset + 5] = cue.zoomTo;
  data[offset + 6] = cue.tiltX;
  data[offset + 7] = cue.tiltY;
  data[offset + 8] = cue.angleDeg * Math.PI / 180;
  data[offset + 9] = cue.grade;
  data[offset + 10] = cue.framing === 'build' ? 1 : 0;
  // Positive selects the wide outro in both renderers. Negative values
  // distinguish the two directions of a chorus move without extra uniforms.
  data[offset + 11] = cue.framing === 'outro' ? 1 : cue.framing === 'chorusIn' ? -1 : cue.framing === 'chorusOut' ? -2 : 0;
}

export function packShots(data: Float32Array, shot: ShotState, still: boolean, reduced: boolean): void {
  packLens(data, 0, shot.current, still ? 0.5 : shot.progress);
  packLens(data, 12, shot.previous, 1);
  data[24] = still ? 1 : shot.blend;
  data[25] = still || reduced ? 0 : shot.whipAmt;
  data[26] = shot.current.whipDirX;
  data[27] = shot.current.whipDirY;
  data[PHASE_AT] = still ? 0.5 : shot.phase;
  data[PHASE_AT + 1] = 1;
}

/** What the cameras depend on besides their shots: the screen, the stage at this moment and the jacket (jacketForm). */
export interface PrintView {
  aspect: number;
  /** The backdrop's lean (backdropRoll). */
  roll: number;
  pulse: number;
  /** 배경 밝기 as the shader has it (backdropBrightness). */
  bright: number;
  /** The jacket's spots (packedPois), the angle of its strongest lines, how it flickers in motion (jacketMotionRisk) and how pale it is (jacketPale). */
  pois: Float32Array;
  angle: number;
  risk: number;
  pale: number;
  reduced: boolean;
  still: boolean;
}

/** Four vec4s per camera and one for both (uPrint). */
export const PRINT_FLOATS = 36;

/** How the moment and the jacket hold the cameras back. */
interface Restraint { high: number; calm: number; free: number; beat: number }

/** How much nearer the print comes on a beat: a verse's a little, a chorus's as it always has. */
const VERSE_BEAT = 0.018;
const CHORUS_BEAT = 0.06;
/** A beat the player has struck counts for up to this much of one (the director adds the hit to it). */
const BEAT_MOST = 1.4;
/** The print's highlights glint on a beat harder than this only: not on the softer ones in between (show.ts BETWEEN_BEATS), struck or not. */
const GLINT_FROM = 0.55;

/** The camera of the shot at `cut` of `cuts` for this frame, into the four vec4s from `at`. */
function packCamera(out: Float32Array, at: number, cuts: Float32Array, cut: number, phase: number, view: Readonly<PrintView>, held: Restraint, slide: number, smear: number): void {
  const mode = cuts[cut], along = cuts[cut + 3];
  const zoomFrom = cuts[cut + 4], zoomTo = cuts[cut + 5];
  const bankTo = cuts[cut + 8], levels = cuts[cut + 10], framing = cuts[cut + 11];
  const dirX = cuts[26], dirY = cuts[27];
  const { high, calm, free, beat } = held;
  const motion = (1 - 0.65 * calm) * (1 - 0.6 * high);
  const chorus = framing <= -0.5 ? free : 0;
  const tilt = (1 - phase * levels) * motion;
  // Bank through level as the camera crosses the print. The lane stays fixed.
  const bank = clamp(bankTo * 1.8, -0.22, 0.22) * (1 - 2 * phase);
  const angle = mix(bankTo * tilt, bank, chorus);
  // The 1.30 wide endpoint fills the long axis. A larger multiplier crops
  // into it without stretching square prints on 16:9 or ultrawide screens.
  const fit = Math.max(1, view.aspect / 1.30);
  let zoom = mix(zoomFrom, zoomTo, phase);
  if (chorus > 0) {
    // Front-load travel after the downbeat, then settle before the next cut.
    const travel = phase * (2 - phase);
    const wide = Math.max(1.38, zoomFrom * 0.83);
    const closeUp = clamp(zoomTo * 1.18, 2.35, 2.95);
    zoom = mix(zoom, mix(wide, closeUp, framing < -1.5 ? 1 - travel : travel), chorus);
  }
  zoom *= 1 + beat * mix(VERSE_BEAT, mode === 5 ? 0.026 : CHORUS_BEAT, chorus);
  if (mode === 5) zoom *= 1 + 0.08 * beat;

  // Frame the subject near a third so the lane does not cover the entire
  // feature. Both ends of the move use the same, continuous coordinate system.
  const { pois } = view;
  const ax = pois[2 * cuts[cut + 1]], ay = pois[2 * cuts[cut + 1] + 1];
  const bx = pois[2 * cuts[cut + 2]], by = pois[2 * cuts[cut + 2] + 1];
  const halfX = 0.5 * view.aspect / (fit * zoom), halfY = 0.5 / (fit * zoom);
  const lean = Math.abs(Math.sin(angle));
  const padX = Math.min(0.5, halfX + halfY * lean + 0.004);
  const padY = Math.min(0.5, halfY + halfX * lean + 0.004);
  const aside = Math.min(cuts[cut + 1], cuts[cut + 2]) >= 5 ? 0 : halfX * 0.59;
  const track = mode === 2 ? mix(0.19, 0.81, phase) : phase;
  let x = mix(clamp(ax + (ax < 0.5 ? aside : -aside), padX, 1 - padX), clamp(bx + (bx < 0.5 ? aside : -aside), padX, 1 - padX), track);
  let y = mix(clamp(ay, padY, 1 - padY), clamp(by, padY, 1 - padY), track);
  const arcX = Math.cos(along * Math.PI), arcY = Math.sin(along * Math.PI);
  if (mode === 3) {
    x += arcX * 0.044 * motion;
    y += arcY * 0.044 * motion;
  }
  // A short arc perpendicular to the pan. It vanishes at both shot endpoints.
  const across = 0.058 * chorus * arcY / Math.max(0.24, Math.hypot(bx - ax, by - ay));
  x = clamp(x - (by - ay) * across, padX, 1 - padX);
  y = clamp(y + (bx - ax) * across, padY, 1 - padY);

  // The screen onto the print: the lean and the camera's own turn in one, then the slide of a whip cut.
  turnMatrix(out, at, angle + view.roll * (1 - calm), view.aspect, 1 / fit);
  out[at + 4] = (Math.cos(angle) * dirX - Math.sin(angle) * dirY) * slide / fit;
  out[at + 5] = (Math.sin(angle) * dirX + Math.cos(angle) * dirY) * slide / fit;
  out[at + 6] = x;
  out[at + 7] = y;
  out[at + 8] = 1 / zoom;
  out[at + 9] = mode;
  out[at + 10] = dirX * smear / zoom;
  out[at + 11] = dirY * smear / zoom;

  // The four numbers of the lens itself.
  let a = 0, b = 0, c = 0, d = 0;
  const focusX = mix(ax, bx, phase), focusY = mix(ay, by, phase);
  if (mode === 0) {
    // A band of focus along the jacket's strongest lines (none in the wide outro).
    a = Math.cos(view.angle) * zoom;
    b = -Math.sin(view.angle) * zoom;
    c = focusX * a + focusY * b;
    d = framing < 0.5 ? 3.1 * (1 - levels) : 0;
  } else if (mode === 1 || mode === 7) {
    a = cuts[cut + 6] * tilt;
    b = cuts[cut + 7] * tilt;
    c = cuts[cut + 9];
  } else if (mode === 2) {
    a = focusX;
    b = focusY;
    c = zoom;
  } else if (mode === 3 || mode === 5) {
    // Keep the baseline short: large offsets would bend printed lettering.
    const amp = (mode === 3 ? 0.032 : 0.058 * (1 - calm)) * motion;
    a = 0.36 * arcX * amp;
    b = 0.48 * (arcY - 0.5) * amp;
  } else if (mode === 6) {
    a = 0.14 + 0.04 * beat;
  } else if (mode === 8) {
    // The wave runs on shot time, so a seek lands on the same refraction.
    a = along * 2 * Math.PI;
    b = 0.014 * motion;
    c = 0.14 * motion;
  }
  out[at + 12] = a;
  out[at + 13] = b;
  out[at + 14] = c;
  out[at + 15] = d;
}

/** The two cameras of `cuts` (packShots) as they stand this frame: all that is the same at every pixel. */
export function packPrint(out: Float32Array, cuts: Float32Array, view: Readonly<PrintView>): void {
  const high = Math.max(view.risk, smoothstep(0.72, 1, view.bright));
  const calm = view.reduced || view.still ? 1 : 0;
  const free = (1 - calm) * (1 - high);
  const held = { high, calm, free, beat: Math.min(view.pulse, BEAT_MOST) * free };
  const blend = cuts[24], whip = cuts[25] * free;
  const slide = 0.42 * whip * Math.max(1, view.aspect);
  // (a smear too short to see is not drawn: it costs four more readings of the print)
  const smear = 0.035 * whip * Math.hypot(cuts[26], cuts[27]) > 0.0001 ? 0.035 * whip : 0;
  packCamera(out, 0, cuts, 0, cuts[PHASE_AT], view, held, (blend - 1) * slide, smear);
  packCamera(out, 16, cuts, 12, cuts[PHASE_AT + 1], view, held, blend * slide, smear);
  // the share of the shot in view, how soft the print is and its softest edge, and the light of its highlights
  out[32] = blend >= 0.999 ? 1 : mix(smoothstep(0, 1, blend), smoothstep(0.42, 0.58, blend), whip);
  out[33] = 0.62 + 2 * high + (view.reduced ? 1.2 : 0);
  // Filter repeated fine edges before moving them, not after composition.
  out[34] = 5.65 * view.risk;
  // (a hard beat lights those up, and a pale cover is a highlight all over: next to none of it there, WCAG 2.3.1)
  const glint = Math.max(0, held.beat - GLINT_FROM) / (BEAT_MOST - GLINT_FROM);
  out[35] = (0.24 + 0.34 * glint * (1 - 0.85 * view.pale)) * (1 - 0.72 * high) * (1 - 0.75 * calm);
}

/** Always project the entire viewport onto one print. The only screen-space
 * mask controls sharpness under the lane, never the UVs of the picture. */
export const JACKET_ART = `
uniform vec4 uPrint[9]; // packPrint
const vec3 PRINT_LUMA = vec3(0.2126, 0.7152, 0.0722);

// A camera can briefly overshoot while panning. Do not expose mirrored
// repeats from the wrapping mode used by the tunnel and atmospheric scenes.
vec3 sampleCover(vec2 uv, float lod) {
  vec2 over = max(vec2(0.0), max(-uv, uv - 1.0));
  float fade = smoothstep(0.0, 0.14, length(over));
  vec2 bound = mix(vec2(0.001), vec2(0.075), fade);
  return pic(clamp(uv, bound, 1.0 - bound), lod + 3.8 * fade);
}

vec3 renderShot(vec2 pos, int at, float lane, out vec3 hlEmit) {
  vec4 turn = uPrint[at], place = uPrint[at + 1], view = uPrint[at + 2], lens = uPrint[at + 3];
  int mode = int(view.y);
  vec2 p = turn.xy * pos.x + turn.zw * pos.y + place.xy;
  if (mode == 1 || mode == 7) {
    p /= max(0.48, 1.0 + dot(p, lens.xy));
  } else if (mode == 6) {
    p *= 1.0 - lens.x * dot(p, p);
  }

  vec2 uv = place.zw + p * view.x;
  float sweep = 0.0;
  if (mode == 3 || mode == 5) {
    uv -= lens.xy * (dot(sampleCover(uv, 3.4), PRINT_LUMA) - 0.5);
  } else if (mode == 8) {
    vec2 dir = vec2(0.8, 0.6);
    sweep = sin(dot(p, dir) * 3.2 - lens.x);
    uv += dir * (sweep * lens.y);
  }

  float lod = max(uPrint[8].y + 0.75 * lane, uPrint[8].z);
  float light = 1.0;
  if (mode == 0) {
    lod += lens.w * smoothstep(0.14, 0.56, abs(dot(uv, lens.xy) - lens.z));
  } else if (mode == 2) {
    float spot = length(uv - lens.xy) * lens.z;
    lod += 3.0 * smoothstep(0.18, 0.62, spot);
    light = mix(1.0, 0.56, smoothstep(0.22, 0.68, spot));
  }

  vec3 ink = sampleCover(uv, lod);
  vec2 d = view.zw;
  if (d != vec2(0.0)) {
    ink = (ink * 4.0 + (sampleCover(uv + d, lod) + sampleCover(uv - d, lod)) * 2.0
      + sampleCover(uv + 2.0 * d, lod) + sampleCover(uv - 2.0 * d, lod)) * 0.1;
  }
  float l = dot(ink, PRINT_LUMA);
  vec3 col = (ink + 0.64 * ink * (1.0 - ink)) * light;
  if (mode == 7 && lens.z > 0.01) {
    vec3 duo = mix(uColA * 0.22, uColC * 1.15, smoothstep(0.14, 0.86, l));
    col = mix(col, duo, lens.z);
  }

  hlEmit = vec3(0.0);
  if (mode >= 4) {
    float hl = smoothstep(0.74, 0.96, l);
    if (mode == 6) {
      // A short horizontal bloom anchored to real highlights only.
      vec2 dx = vec2(0.017 * view.x, 0.0);
      vec3 neighbors = (sampleCover(uv - dx, lod + 1.6) + sampleCover(uv + dx, lod + 1.6)) * 0.5;
      hl += 0.28 * smoothstep(0.72, 0.94, dot(neighbors, PRINT_LUMA));
    }
    if (mode == 8) hl += lens.z * pow(max(sweep, 0.0), 12.0) * l;
    hlEmit = col * (hl * uPrint[8].w);
  }
  return col;
}

vec3 jacketDirectorView(out vec3 emission) {
  vec2 pos = vUv - 0.5;
  float lane = 1.0 - smoothstep(0.10, 0.24, abs(vUv.x - uCenter.x));
  float share = uPrint[8].x;
  vec3 col = vec3(0.0);
  emission = vec3(0.0);
  // A settled shot has just one projection. The second runs only during a cut.
  if (share > 0.000001) {
    col = renderShot(pos, 0, lane, emission) * share;
    emission *= share;
  }
  if (share < 0.999999) {
    vec3 glow;
    col += renderShot(pos, 4, lane, glow) * (1.0 - share);
    emission += glow * (1.0 - share);
  }
  return col;
}
`;
