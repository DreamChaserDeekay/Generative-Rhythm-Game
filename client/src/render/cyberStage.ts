import * as THREE from 'three';
import type { AudioReactorFrame } from '../audio/audioReactor';
import type { Presentation } from '../settings/settings';
import type { StageDirective } from '../stage/aiDirector';
import { LIGHT_LUMINANCE, LIGHT_RED } from '../stage/palette';
import type { StageState } from '../stage/sample';
import { VISUAL_PROFILE_SPECS, type VisualProfile } from '../stage/visualProfile';
import { FEVER_STAGE_SPECS, type FeverStageTier } from './cinematicFx';
import type { InstrumentVoice } from './hitVfx';
import { LIGHT_OVER, SCREEN_LIGHT_GLSL } from './lightBlend';
import type { FxQuality } from './postFx';
import type { VfxTextureSet } from './vfxTextures';

/**
 * Hyper-Velocity 3D Cyber Stage (`CyberStage3D`) — Streamlined Commercial Arcade Architecture.
 *
 * Designed strictly for maximum velocity sensation, clean visual negative space, zero Rising-Sun
 * radial rays, zero rail step-offs ("단차 없음"), and bit-exact note readability:
 *   1. Continuous Seamless Rail-Integrated 3-Band Glow Ribbons (1 unbroken full-length ribbon per
 *      side, smoothly blending Bass/Mid/High along the track + organic key-press shimmer & traveling
 *      energy ripples launched on every keypress/hit).
 *   2. Gear-Flank & Rail-Side 3D Slipstream Particles (GPU-Instanced, 280 streaks): aerodynamic
 *      velocity-stretched particles whose density adapts smoothly to musical note density & beat
 *      pulse (`aDensityRank` vs `uDensity`, zero popping) and whose speed scales strictly linearly
 *      with player note speed (`HI_SPEED`).
 *   3. Peripheral Hyper-Speed 3D Warp Streaks (GPU-Instanced, 144 beams): multi-layer Z-parallax
 *      speed streaks synchronized to musical density/beat and strictly proportional to note speed.
 *   4. Outer Track Rail High-Speed Aero Underglow & Speed Ticks: unbroken rail-edge optical strips
 *      with note-speed-proportional speed ticks and key-press pulse feedback.
 *
 * Strict Safety & Toggle Guarantees:
 *   - Completely hidden (`visible = false`, 0 draw calls) whenever `stage === null` (`stageFx === 'off'`)
 *     OR `arenaEnabled === false` (`stageBackdrop === false`).
 *   - All outer stage HDR bloom is masked behind `trackOccluder` (`renderOrder = -0.2`) so lanes stay dark.
 *   - `prefers-reduced-motion` (`still`): hides slipstream & warp streaks, freezes rail glow & key ripples (0/255 diff).
 *   - `reducedFlash`: caps speed scale <= 1.0, reduces particle budget/density, and softens key-press ripples.
 */

export const CYBER_EQ_BANDS = 3; // Continuous 3-band spatial profile (Bass near, Mid middle, High far)
export const SLIPSTREAM_PARTICLE_COUNT = 320;
export const WARP_BEAM_COUNT = 160;

/**
 * How far a section opens the rails' light, by its look's glow (show.ts LOOKS; the combo's heat and FEVER add to it):
 * held back in an intro, a break and a verse (still lit: a rail of neon, not a dark line), wide open in a chorus.
 */
export function railLight(glow: number): number {
  const g = Math.min(1, Math.max(0, glow));
  return 0.16 + 0.14 * g + 0.55 * g * g;
}

/** How far a rail gives way to the ribbon of a sound effect held on its side (fxRibbon3d.ts): two colours half through each other are a pale one. */
const FX_YIELD = 0.8;

/** The colour a FEVER tier brings to the rails: its own (x5's is near white, as light it would be white: its accent). */
const feverRailHex = (tier: FeverStageTier): number => (tier === 4 ? FEVER_STAGE_SPECS[4].accentHex : FEVER_STAGE_SPECS[tier].primaryHex);

/** How many times a second x5's waves go round the colour wheel. */
const RAINBOW_HZ = 0.06;

const hslFrom = { h: 0, s: 0, l: 0 };
const hslTo = { h: 0, s: 0, l: 0 };
const rgbNow = { r: 0, g: 0, b: 0 };
const PAPER = new THREE.Color(0xffffff);

/**
 * Turns `color` `t` of the way to `target` round the colour wheel, the short way. (Mixed channel by channel, two colours
 * far apart on it meet in grey: the rails went white and pink-grey in FEVER whatever the song's colours were.)
 */
export function turnToward(color: THREE.Color, target: THREE.Color, t: number): THREE.Color {
  color.getHSL(hslFrom, THREE.SRGBColorSpace);
  target.getHSL(hslTo, THREE.SRGBColorSpace);
  let turn = hslTo.h - hslFrom.h;
  turn -= Math.round(turn);
  return color.setHSL(
    (hslFrom.h + turn * t + 1) % 1,
    hslFrom.s + (hslTo.s - hslFrom.s) * t,
    hslFrom.l + (hslTo.l - hslFrom.l) * t,
    THREE.SRGBColorSpace,
  );
}

/**
 * A colour as a light may be (stage/palette.ts), after a section's turn or a FEVER tier's: off pure red, to the side of
 * red it is on (an orange stays an orange; halfway between the sides it is made paler), and a dark blue paler.
 */
export function asLight(color: THREE.Color): THREE.Color {
  const { r, g, b } = color.getRGB(rgbNow, THREE.SRGBColorSpace);
  const short = r * (1 / LIGHT_RED - 1) - g - b;
  if (r > 0 && short > 0) {
    const side = Math.max(-1, Math.min(1, (g - b) / (0.15 * r)));
    color.setRGB(r, g + (short * (1 + side)) / 2, b + (short * (1 - side)) / 2, THREE.SRGBColorSpace);
  }
  const seen = 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
  return seen < LIGHT_LUMINANCE ? color.lerp(PAPER, (LIGHT_LUMINANCE - seen) / (1 - seen)) : color;
}

export interface CyberStageStats {
  active: boolean;
  eqBandCount: number;
  slipstreamCount: number;
  warpCount: number;
  warpIntensity: number;
  slipstreamIntensity: number;
  eqMean: number;
  railHitPulse: number;
  particleDensity: number;
  particleVelocityScale: number;
  architecture: string;
  feverTier: FeverStageTier;
}

const LINEAR_TO_SRGB_GLSL = `
vec3 linearToSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}
`;

const BASIC_VERTEX = `precision highp float;
in vec3 position;
in vec2 uv;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
out vec2 vUv;
out float vViewZ;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vViewZ = -mv.z;
  gl_Position = projectionMatrix * mv;
}`;

// ── 1) Continuous Full-Length Seamless Rail Glow & Key-Press Ripple Shader ───────

export const CYBER_RAIL_EQ_FRAGMENT = `precision highp float;
in vec2 vUv;
in float vViewZ;

uniform vec3 uPrimary;
uniform vec3 uSecondary;
uniform vec3 uAccent;
uniform float uBass;
uniform float uMid;
uniform float uHigh;
uniform float uHitPulse;     // 0..1 smoothed local key-press energy on this rail
uniform vec4 uWavePos;       // 4 traveling key-press ripple positions along vUv.y (0=gear, 0.18=judge, 1=far)
uniform vec4 uWaveAmp;       // 4 traveling key-press ripple amplitudes (0..1)
uniform vec4 uWaveWidth;     // 4 wave Gaussian sharpness values (6.0 = heavy bass swell, 10.5 = crisp key wave)
uniform float uHoldFlow;     // 0..1 sustained long-note energy flowing seamlessly up this rail
uniform float uChordPulse;   // 0..1 synchronized chord twin-crest harmonic
uniform float uReleaseFold;  // 0..1 crisp fold-in residue near judge line when a long note finishes
uniform float uTime;
uniform float uGain;         // the rail's own light: as far as the section opens it (railLight)
uniform float uWaveGain;     // the light of what the keys send up it
uniform float uOwn;          // how much of its own colour it keeps under a sound effect's ribbon (FX_YIELD)
uniform float uSide;         // -1 = left rail, +1 = right rail
uniform float uOutputSrgb;

out vec4 outColor;
${SCREEN_LIGHT_GLSL}

void main() {
  if (max(uGain, uWaveGain) <= 0.004) discard;
  // outward: 0 = flush against outer rail edge, 1 = far outward edge away from track
  float outward = uSide > 0.0 ? vUv.x : (1.0 - vUv.x);

  // Seamless continuous 3-band longitudinal profile (zero joints, zero step-offs along the entire rail)
  float wBass = exp(-pow((vUv.y - 0.22) / 0.34, 2.0));
  float wMid  = exp(-pow((vUv.y - 0.54) / 0.36, 2.0));
  float wHigh = exp(-pow((vUv.y - 0.86) / 0.34, 2.0));
  float bandLevel = (uBass * wBass + uMid * wMid + uHigh * wHigh) / (wBass + wMid + wHigh + 0.001);

  // Organic key-press shimmer & 4 localized traveling energy ripples launched from judge line (instrument-shaped width)
  float ripple = 0.0;
  ripple += exp(-pow((vUv.y - uWavePos.x) * uWaveWidth.x, 2.0)) * uWaveAmp.x;
  ripple += exp(-pow((vUv.y - uWavePos.y) * uWaveWidth.y, 2.0)) * uWaveAmp.y;
  ripple += exp(-pow((vUv.y - uWavePos.z) * uWaveWidth.z, 2.0)) * uWaveAmp.z;
  ripple += exp(-pow((vUv.y - uWavePos.w) * uWaveWidth.w, 2.0)) * uWaveAmp.w;
  // Short downward gear-deck echo right near the judge line on fresh key press
  float judgeZone = exp(-pow((vUv.y - 0.16) * 11.5, 2.0)) * uHitPulse;
  // Sustained long-note smooth harmonic stream flowing continuously while a hold is active on this side
  float holdStream = uHoldFlow * (0.55 + 0.45 * sin(vUv.y * 18.0 - uTime * 9.5 + uSide * 0.9)) * smoothstep(0.10, 0.26, vUv.y) * smoothstep(0.96, 0.36, vUv.y);
  // Subtle inward fold-in residue right at the judge anchor when a long note finishes cleanly
  float relFold = uReleaseFold * exp(-pow((vUv.y - 0.18) * 16.0, 2.0)) * exp(-pow(outward * 8.0, 2.0));
  ripple = min(1.45, ripple + judgeZone * 0.45 + holdStream * 0.48);

  // Vivid liquid wave undulation along the rail boundary when keys are pressed (frozen when uTime == 0 under still)
  float waveOsc = uTime > 0.0
    ? (sin(vUv.y * 26.0 - uTime * 11.5 + uSide * 1.2) * 0.70 + sin(vUv.y * 44.0 - uTime * 17.5 - uSide * 0.8) * 0.30)
    : 0.0;
  float undulate = waveOsc * (0.28 * uHitPulse + 0.42 * min(1.2, ripple) + 0.22 * uHoldFlow);
  float shimmerWave = max(0.0, 0.55 * undulate + 0.45 * ripple);
  float level = clamp(bandLevel * 0.72 + ripple * 0.78 + uHitPulse * 0.24 + uHoldFlow * 0.25, 0.0, 1.45);

  // Geometric outward-swelling wave contour: sleek at rest (~0.16), swells outward on keypress & twin-crests on chords
  float contour = clamp(0.14 + 0.20 * bandLevel + 0.44 * min(1.22, ripple) + 0.18 * undulate + 0.09 * uHitPulse + 0.08 * uChordPulse, 0.10, 0.84);
  // The rail's own light: a thin line along the track's edge, and its glow falling off outward
  float innerRim = exp(-pow(outward * 19.0, 2.0)) * (0.72 + 0.38 * min(1.0, bandLevel));
  float fall = exp(-outward * 7.0) * (0.12 + 0.30 * min(1.0, bandLevel));
  // The wave of a key press on it: a crisp liquid crest riding along the undulating outer edge (+ secondary chord echo
  // crest), over a body that is seen through, a little of it thicker toward the crest as water is. (As bright as the
  // crest, it was a solid slab as wide as the ribbon.)
  float crestLine = exp(-pow((outward - contour) * 19.0, 2.0)) * (0.04 + 1.05 * min(1.22, ripple) + 0.20 * uHitPulse);
  float twinCrest = uChordPulse * exp(-pow((outward - contour * 0.62) * 22.0, 2.0)) * (0.55 * min(1.2, ripple));
  float insideWave = smoothstep(0.0, 0.04, outward) * (1.0 - smoothstep(contour * 0.55, contour + 0.10, outward));
  float waveBody = insideWave * (0.35 + 0.65 * smoothstep(contour * 0.35, contour, outward)) * (0.03 * min(1.18, level) + 0.13 * min(1.22, ripple) + 0.10 * shimmerWave);
  float rimWave = exp(-pow(outward * 19.0, 2.0)) * (0.55 * min(1.22, ripple) + 0.45 * relFold);
  // Seamless soft taper only at the very near-camera & far-horizon endpoints
  float endFade = smoothstep(0.0, 0.04, vUv.y) * smoothstep(1.0, 0.92, vUv.y);
  float flow = 0.90 + 0.10 * sin(vUv.y * 12.566 - uTime * 4.5);
  float rail = (innerRim + fall) * endFade * flow * uGain;
  float body = (waveBody + rimWave) * endFade * flow * uWaveGain;
  float crest = (crestLine + twinCrest + relFold * 0.75) * endFade * flow * uWaveGain;
  if (rail + body + crest <= 0.002) discard;

  // The rail in the song's own colour, a shade further round toward its second one up the track, and the wave swelling
  // out of it in the same. Only the wave's crests, thin lines, are in the second one, or a FEVER tier's: laid over the
  // rest (added, colours far apart on the wheel turn white), and no wider, for they are muddy where they mix
  vec3 railLit = mix(uPrimary, uSecondary, smoothstep(0.15, 0.90, vUv.y)) * ((rail + body) * uOwn);
  float white = uOutputSrgb * clamp((crestLine * 0.24 + twinCrest * 0.18) * ripple + relFold * 0.35, 0.0, 0.35);
  vec3 crestLit = mix(uAccent, vec3(1.0), white) * crest;
  vec4 c = screenLight(crestLit);
  outColor = uOutputSrgb > 0.5 ? c + (1.0 - c.a) * screenLight(railLit) : vec4(crestLit + (1.0 - c.a) * railLit, 1.0);
}`;

// ── 2) GPU-Instanced Gear-Flank & Rail-Side 3D Slipstream Particles Shader ───────

export const CYBER_SLIPSTREAM_VERTEX = `precision highp float;
in vec3 position; // unit quad (-0.5..0.5, 0, -0.5..0.5)
in vec2 uv;
in vec3 aAnchor;  // x = signed rail flank X, y = elevation Y, z = initial phase 0..1
in vec3 aSpec;    // x = base length, y = width, z = speed multiplier
in vec3 aMisc;    // x = color mix (0..1), y = gear aero flare, z = density rank (0..1)

uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform float uScroll;
uniform float uTrackLen;
uniform float uStretch;
uniform float uDensity;
uniform float uMaterial; // 0=water, 1=brass, 2=silk, 3=windows, 4=metal, 5=facets, 6=circuit, 7=breaks

out vec2 vUv;
out float vAlpha;
out float vColorMix;

void main() {
  vUv = uv;
  vColorMix = aMisc.x;

  // Smooth density gating per particle (no sudden popping as musical note density & beat change!)
  float densityVis = smoothstep(aMisc.z - 0.08, aMisc.z + 0.14, uDensity);
  if (densityVis <= 0.005) {
    vAlpha = 0.0;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  // Particle rushes from far horizon (-trackLen*1.12) past the gear deck (+6.8) toward camera
  float phase = fract(aAnchor.z + uScroll * aSpec.z);
  float zMin = -uTrackLen * 1.12;
  float zMax = 6.8;
  float z = mix(zMin, zMax, phase);

  // Aerodynamic slipstream flare as particles whip past the judge line & gear body (z > -3.5)
  float sideSign = aAnchor.x >= 0.0 ? 1.0 : -1.0;
  float nearGear = smoothstep(-3.8, 5.2, z);
  // Water and brass float gently, breaks shear diagonally and silk sways.
  float floating = (uMaterial < 1.5) ? 1.0 : 0.0;
  float isSilk = (uMaterial > 1.5 && uMaterial < 2.5) ? 1.0 : 0.0;
  float isBreaks = (uMaterial > 6.5) ? 1.0 : 0.0;
  float sway = (floating * 0.42 + isSilk * 0.28) * sin(phase * 6.283 + aAnchor.z * 19.0);
  float shearX = isBreaks * ((mod(floor(aAnchor.z * 100.0), 2.0) < 0.5 ? 1.0 : -1.0) * 0.36);

  float xCenter = aAnchor.x + sideSign * aMisc.y * nearGear * (0.45 + 0.55 * uStretch) + sway;
  float yCenter = aAnchor.y + nearGear * 0.18 * (aMisc.z - 0.35) + floating * 0.22 * cos(phase * 6.283 + aMisc.x * 12.0);

  // Keep the speed cues local so streaks don't cut across the artwork.
  float len = floating > 0.5
    ? aSpec.y * (3.6 + 1.8 * uStretch)
    : aSpec.x * (0.11 + 0.20 * uStretch) * (0.7 + 0.65 * nearGear);
  float wid = aSpec.y * (1.6 + 2.4 * uStretch + 0.45 * nearGear);

  vec3 worldPos = vec3(
    xCenter + position.x * wid + position.z * len * shearX,
    yCenter + position.y * wid,
    z + position.z * len
  );

  float fadeIn = smoothstep(0.0, 0.14, phase);
  float fadeOut = smoothstep(1.0, 0.88, phase);
  vAlpha = fadeIn * fadeOut * densityVis;

  gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
}`;

export const CYBER_SLIPSTREAM_FRAGMENT = `precision highp float;
in vec2 vUv;
in float vAlpha;
in float vColorMix;

uniform vec3 uPrimary;
uniform vec3 uSecondary;
uniform vec3 uAccent;
uniform float uIntensity;
uniform float uGain;
uniform float uMaterial;
uniform float uOutputSrgb;

out vec4 outColor;
${LINEAR_TO_SRGB_GLSL}

void main() {
  if (uIntensity <= 0.005 || vAlpha <= 0.005) discard;
  float shape = 0.0;
  float coreHot = 0.0;
  if (uMaterial < 1.5) {
    // No hard discs or rims on the quiet profiles.
    vec2 d = (vUv - 0.5) * 2.0;
    shape = exp(-5.0 * dot(d, d)) * vAlpha;
    coreHot = shape * 0.45;
  } else {
    // vUv.y: 1 = leading comet head (toward camera/gear), 0 = trailing aerodynamic tail
    float across = abs(vUv.x - 0.5) * 2.0;
    float coreW = exp(-across * across * 12.0);
    float haloW = exp(-across * across * 6.8) * 0.20;
    float head = exp(-pow((1.0 - vUv.y) * 4.8, 2.0));
    float tail = smoothstep(0.0, 0.88, vUv.y) * smoothstep(1.0, 0.88, vUv.y) * 0.76;
    shape = (head * 1.35 * (coreW + haloW * 0.60) + tail * (coreW + haloW * 0.45)) * vAlpha;
    coreHot = clamp(head * 0.55 * coreW, 0.0, 0.6);
  }
  if (shape <= 0.004) discard;

  // (each in one of the song's three colours: mixed, colours far apart on the wheel turn grey)
  vec3 base = vColorMix < 0.45 ? uPrimary : (vColorMix < 0.76 ? uSecondary : uAccent);
  // Subtle genre color temperature accent (warm amber for jazz brass, cool pearl for classical water)
  if (uMaterial < 0.5) base = mix(base, vec3(0.86, 0.94, 1.0), 0.28);
  else if (uMaterial < 1.5) base = mix(base, vec3(1.0, 0.76, 0.44), 0.42);
  else if (uMaterial > 2.5 && uMaterial < 3.5) base = mix(base, vec3(1.0, 0.48, 0.82), 0.22 * vColorMix);
  else if (uMaterial > 3.5 && uMaterial < 4.5) base = mix(base, vec3(1.0, 0.62, 0.38), 0.24 * vColorMix);

  vec3 col = mix(base, vec3(1.0), coreHot);
  vec3 lit = col * shape * uIntensity * uGain;
  if (uOutputSrgb > 0.5) lit = linearToSrgb(lit);
  outColor = vec4(lit, 1.0);
}`;

// ── 3) GPU-Instanced Peripheral Hyper-Speed 3D Warp Streaks Shader ───────────────

export const CYBER_WARP_VERTEX = `precision highp float;
in vec3 position; // unit quad (-0.5..0.5, 0, -0.5..0.5)
in vec2 uv;
in vec3 aAnchor;  // x, y = peripheral corridor anchor, z = initial phase 0..1
in vec3 aSpec;    // x = beam length, y = beam width, z = color mix (0..1)
in float aRank;   // deterministic density rank (0..1) for smooth musical density scaling

uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform float uScroll;
uniform float uTrackLen;
uniform float uStretch;
uniform float uDensity;

out vec2 vUv;
out float vAlpha;
out float vColorMix;

void main() {
  vUv = uv;
  vColorMix = aSpec.z;

  float densityVis = smoothstep(aRank - 0.08, aRank + 0.14, uDensity);
  if (densityVis <= 0.005) {
    vAlpha = 0.0;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  float speedMul = 0.72 + 0.72 * fract(aAnchor.z * 7.31);
  float phase = fract(aAnchor.z + uScroll * speedMul);
  float zMin = -uTrackLen * 1.25;
  float zMax = 6.5;
  float z = mix(zMin, zMax, phase);

  float len = aSpec.x * (0.05 + 0.11 * uStretch);
  float wid = aSpec.y * 4.8;

  // Radial tangent orientation around the outer peripheral corridor
  vec2 rad = normalize(aAnchor.xy + vec2(0.0001));
  vec2 tang = vec2(-rad.y, rad.x);
  vec3 worldPos = vec3(
    aAnchor.x + tang.x * position.x * wid,
    aAnchor.y + tang.y * position.x * wid,
    z + position.z * len
  );

  float fadeIn = smoothstep(0.0, 0.16, phase);
  float fadeOut = smoothstep(1.0, 0.84, phase);
  vAlpha = fadeIn * fadeOut * densityVis;

  gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
}`;

export const CYBER_WARP_FRAGMENT = `precision highp float;
in vec2 vUv;
in float vAlpha;
in float vColorMix;

uniform vec3 uPrimary;
uniform vec3 uAccent;
uniform float uIntensity;
uniform float uGain;
uniform float uOutputSrgb;

out vec4 outColor;
${LINEAR_TO_SRGB_GLSL}

void main() {
  if (uIntensity <= 0.005 || vAlpha <= 0.005) discard;
  float across = abs(vUv.x - 0.5) * 2.0;
  float core = exp(-across * across * 11.0);
  float tip = smoothstep(0.0, 0.20, vUv.y) * smoothstep(1.0, 0.76, vUv.y);
  float headHot = smoothstep(0.54, 0.92, vUv.y) * smoothstep(1.0, 0.92, vUv.y);
  float shape = core * (tip * 0.86 + headHot * 0.64) * vAlpha;
  if (shape <= 0.004) discard;

  vec3 col = vColorMix < 0.62 ? uPrimary : uAccent;
  col = mix(col, vec3(1.0), clamp(headHot * 0.55 * core, 0.0, 0.6));
  vec3 lit = col * shape * uIntensity * uGain;
  if (uOutputSrgb > 0.5) lit = linearToSrgb(lit);
  outColor = vec4(lit, 1.0);
}`;

// ── 4) Outer Track Rail High-Speed Aero Underglow & Speed Ticks Shader ───────────

export const CYBER_UNDERGLOW_FRAGMENT = `precision highp float;
in vec2 vUv;
in float vViewZ;

uniform sampler2D uFlowTex;
uniform vec3 uPrimary;
uniform float uTime;
uniform float uScroll;
uniform float uSubBass;
uniform float uHitPulse;
uniform vec4 uWavePos;
uniform vec4 uWaveAmp;
uniform float uFever;
uniform float uGain;
uniform float uWaveGain;
uniform float uTrackLen;
uniform float uSide;       // -1 = left rail, +1 = right rail
uniform float uOutputSrgb;

out vec4 outColor;
${SCREEN_LIGHT_GLSL}

void main() {
  if (max(uGain, uWaveGain) <= 0.004) discard;
  // vUv.x: 0..1 across narrow outer rail strip; outward = 0 flush against rail, 1 outer feather
  float outward = uSide > 0.0 ? vUv.x : (1.0 - vUv.x);
  float across = smoothstep(0.0, 0.14, outward) * exp(-max(0.0, outward - 0.14) * 5.2);
  // Note-speed-proportional optical speed ticks rushing from far horizon toward gear along outer rail edge
  float tickPhase = fract(vUv.y * 18.0 + uScroll * 9.5);
  float speedTick = pow(smoothstep(0.0, 0.18, tickPhase) * smoothstep(0.55, 0.18, tickPhase), 2.0) * smoothstep(0.75, 0.10, outward);
  float flow = texture(uFlowTex, vec2(outward * 1.15, vUv.y * 4.5 + uScroll * 2.4)).b;
  float depthFade = smoothstep(0.0, 0.06, vUv.y) * smoothstep(1.0, 0.90, vUv.y);
  // Synchronized traveling key-press wave crest along the inner rail optical strip
  float ugWave = 0.0;
  ugWave += exp(-pow((vUv.y - uWavePos.x) * 11.0, 2.0)) * uWaveAmp.x;
  ugWave += exp(-pow((vUv.y - uWavePos.y) * 11.0, 2.0)) * uWaveAmp.y;
  ugWave += exp(-pow((vUv.y - uWavePos.z) * 11.0, 2.0)) * uWaveAmp.z;
  ugWave += exp(-pow((vUv.y - uWavePos.w) * 11.0, 2.0)) * uWaveAmp.w;
  ugWave = min(1.35, ugWave);
  float rippleShimmer = uTime > 0.0 ? (0.5 + 0.5 * sin(vUv.y * 24.0 - uTime * 11.0 + uSide * 1.3)) * (0.45 * uHitPulse + 0.55 * ugWave) : 0.0;
  // The rail's glow on the ground with the speed ticks in it, and the keys' wave
  float glow = across * (0.16 + 0.26 * flow + (0.62 + 0.25 * uFever) * speedTick + 0.20 * uSubBass) * depthFade;
  float wave = across * (0.20 * ugWave + 0.14 * rippleShimmer) * depthFade;
  float energy = glow * uGain + wave * uWaveGain;
  if (energy <= 0.002) discard;

  vec3 lit = mix(uPrimary, vec3(1.0), clamp(speedTick * 0.30 * across, 0.0, 0.3)) * energy;
  outColor = uOutputSrgb > 0.5 ? screenLight(lit) : vec4(lit, 1.0);
}`;

// ── Deterministic Procedural Geometry Builders ───────────────────────────────────

/** Deterministic hash (0..1) for reproducible slipstream & peripheral warp distribution. */
function hash01(i: number, salt: number): number {
  const x = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

/** Builds GPU-instanced gear-flank & rail-side 3D slipstream particle geometry (280 streaks). */
function buildSlipstreamGeometry(halfW: number, railOuter: number): THREE.InstancedBufferGeometry {
  const base = new THREE.PlaneGeometry(1, 1);
  base.rotateX(-Math.PI / 2);

  const geo = new THREE.InstancedBufferGeometry();
  geo.index = base.index;
  geo.attributes.position = base.attributes.position;
  geo.attributes.uv = base.attributes.uv;

  const anchors = new Float32Array(SLIPSTREAM_PARTICLE_COUNT * 3);
  const specs = new Float32Array(SLIPSTREAM_PARTICLE_COUNT * 3);
  const misc = new Float32Array(SLIPSTREAM_PARTICLE_COUNT * 3);

  for (let i = 0; i < SLIPSTREAM_PARTICLE_COUNT; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    // Concentrate 65% tight around rail/gear flanks (0.55..2.0u), 35% wider mid-flank (2.0..4.2u)
    const tight = hash01(i, 1.3) < 0.65;
    const lateral = tight
      ? 0.55 + Math.pow(hash01(i, 2.7), 1.3) * 1.55
      : 2.0 + hash01(i, 3.9) * 2.3;
    const x = side * (halfW + railOuter + lateral);
    const y = -0.15 + Math.pow(hash01(i, 5.1), 1.6) * 1.6;
    const zPhase = hash01(i, 6.7);

    const len = 0.72 + hash01(i, 8.3) * 1.65;
    const wid = 0.028 + hash01(i, 9.9) * 0.034;
    const speedMul = 0.85 + hash01(i, 11.1) * 0.85;

    const colorMix = hash01(i, 13.7);
    const aeroFlare = 0.45 + hash01(i, 15.3) * 1.35;
    // Quasi-uniform density rank (0..1) so sparse density stays symmetrically balanced on left & right
    const densityRank = ((i * 73) % SLIPSTREAM_PARTICLE_COUNT) / SLIPSTREAM_PARTICLE_COUNT;

    anchors[i * 3] = x;
    anchors[i * 3 + 1] = y;
    anchors[i * 3 + 2] = zPhase;
    specs[i * 3] = len;
    specs[i * 3 + 1] = wid;
    specs[i * 3 + 2] = speedMul;
    misc[i * 3] = colorMix;
    misc[i * 3 + 1] = aeroFlare;
    misc[i * 3 + 2] = densityRank;
  }

  geo.setAttribute('aAnchor', new THREE.InstancedBufferAttribute(anchors, 3));
  geo.setAttribute('aSpec', new THREE.InstancedBufferAttribute(specs, 3));
  geo.setAttribute('aMisc', new THREE.InstancedBufferAttribute(misc, 3));
  geo.instanceCount = SLIPSTREAM_PARTICLE_COUNT;
  return geo;
}

/** Builds GPU-instanced outer peripheral 3D warp streak geometry (144 beams, strictly outside track & HUD). */
function buildWarpBeamGeometry(halfW: number): THREE.InstancedBufferGeometry {
  const base = new THREE.PlaneGeometry(1, 1);
  base.rotateX(-Math.PI / 2);

  const geo = new THREE.InstancedBufferGeometry();
  geo.index = base.index;
  geo.attributes.position = base.attributes.position;
  geo.attributes.uv = base.attributes.uv;

  const anchors = new Float32Array(WARP_BEAM_COUNT * 3);
  const specs = new Float32Array(WARP_BEAM_COUNT * 3);
  const ranks = new Float32Array(WARP_BEAM_COUNT);

  for (let i = 0; i < WARP_BEAM_COUNT; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const rBand = hash01(i, 1.1);
    const radiusX = halfW + 4.4 + rBand * 9.4;
    const angle = (hash01(i, 2.3) - 0.22) * Math.PI * 0.72;
    const x = side * (radiusX * Math.max(0.58, Math.cos(angle * 0.55)));
    const y = Math.max(-0.4, Math.sin(angle) * (4.2 + rBand * 5.8) + 1.4);
    const zPhase = hash01(i, 3.7);

    const len = 1.9 + hash01(i, 5.1) * 4.2;
    const wid = 0.026 + hash01(i, 7.3) * 0.034;
    const colorMix = hash01(i, 9.7);

    anchors[i * 3] = x;
    anchors[i * 3 + 1] = y;
    anchors[i * 3 + 2] = zPhase;
    specs[i * 3] = len;
    specs[i * 3 + 1] = wid;
    specs[i * 3 + 2] = colorMix;
    ranks[i] = ((i * 53) % WARP_BEAM_COUNT) / WARP_BEAM_COUNT;
  }

  geo.setAttribute('aAnchor', new THREE.InstancedBufferAttribute(anchors, 3));
  geo.setAttribute('aSpec', new THREE.InstancedBufferAttribute(specs, 3));
  geo.setAttribute('aRank', new THREE.InstancedBufferAttribute(ranks, 1));
  geo.instanceCount = WARP_BEAM_COUNT;
  return geo;
}

interface DualEntry {
  sceneMesh: THREE.Mesh;
  bloomMesh: THREE.Mesh;
  sceneMat: THREE.RawShaderMaterial;
  bloomMat: THREE.RawShaderMaterial;
}

interface RailRibbonEntry extends DualEntry {
  side: -1 | 1;
}

interface RailWaveSlot {
  lane?: number;
  startMs: number;
  strength: number;
  width: number;
}

export interface CyberStageOptions {
  particles?: Presentation;
  trackWidth: number;
  trackLength: number;
  railOuter: number;
  reducedFlash: boolean;
  still: boolean;
}

const RAIL_WAVE_SLOTS = 4;
const RAIL_WAVE_DURATION_MS = 600;
const RAIL_JUDGE_UV_Y = 0.18;

export class CyberStage3D {
  private readonly sceneGroup = new THREE.Group();
  private readonly bloomGroup = new THREE.Group();
  private readonly trackOccluder: THREE.Mesh;
  private readonly trackOccluderGeo: THREE.PlaneGeometry;
  private readonly trackOccluderMat: THREE.MeshBasicMaterial;

  private readonly railRibbons: RailRibbonEntry[] = [];
  private readonly underglows: DualEntry[] = [];
  private readonly slipSceneMesh: THREE.Mesh;
  private readonly slipBloomMesh: THREE.Mesh;
  private readonly slipSceneMat: THREE.RawShaderMaterial;
  private readonly slipBloomMat: THREE.RawShaderMaterial;
  private readonly warpSceneMesh: THREE.Mesh;
  private readonly warpBloomMesh: THREE.Mesh;
  private readonly warpSceneMat: THREE.RawShaderMaterial;
  private readonly warpBloomMat: THREE.RawShaderMaterial;

  private readonly railRibbonGeo: THREE.PlaneGeometry;
  private readonly slipGeo: THREE.InstancedBufferGeometry;
  private readonly warpGeo: THREE.InstancedBufferGeometry;
  private readonly railGeo: THREE.PlaneGeometry;

  private readonly reducedFlash: boolean;
  private readonly still: boolean;
  private readonly particles: Presentation;

  // Smoothed 3-band EQ envelopes (fast attack, silky release -> zero jitter!)
  private readonly smoothBands = new Float32Array(CYBER_EQ_BANDS);
  // Per-side key-press shimmer, hold flow, chord/release pulses & 4 traveling wave slots per rail (left=0, right=1)
  private readonly railPulse = new Float32Array(2);
  private readonly railHold = new Float32Array(2);
  private readonly railRelease = new Float32Array(2);
  private railChordPulse = 0;
  private smoothBridgeCalm = 0;
  private readonly railWaves: [RailWaveSlot[], RailWaveSlot[]] = [
    Array.from({ length: RAIL_WAVE_SLOTS }, () => ({ startMs: -1e9, strength: 0, width: 10.5 })),
    Array.from({ length: RAIL_WAVE_SLOTS }, () => ({ startMs: -1e9, strength: 0, width: 10.5 })),
  ];
  private readonly railWaveNext = [0, 0];

  // Reusable scratch colors & wave vectors (zero per-frame heap allocation)
  private readonly colorPrimary = new THREE.Color(0x37e2ff);
  private readonly colorSecondary = new THREE.Color(0x7a5cff);
  private readonly colorAccent = new THREE.Color(0xff3ca6);
  private readonly colorScratch = new THREE.Color();
  private readonly feverColorScratch = new THREE.Color();
  private readonly wavePosScratch = [new THREE.Vector4(-2, -2, -2, -2), new THREE.Vector4(-2, -2, -2, -2)] as const;
  private readonly waveAmpScratch = [new THREE.Vector4(0, 0, 0, 0), new THREE.Vector4(0, 0, 0, 0)] as const;
  private readonly waveWidthScratch = [new THREE.Vector4(10.5, 10.5, 10.5, 10.5), new THREE.Vector4(10.5, 10.5, 10.5, 10.5)] as const;

  private slipScroll = 0;
  private warpScroll = 0;
  private railScroll = 0;
  private smoothDensity = 0.35;
  private lastPerfMs = 0;
  private lastActive = false;
  private lastWarpIntensity = 0;
  private lastSlipIntensity = 0;
  private lastEqMean = 0;
  private lastRailHitPulse = 0;
  private lastParticleVelocityScale = 1.0;
  private lastArchitecture = 'velocity-corridor';
  private lastFeverTier: FeverStageTier = 0;
  private smoothFeverTier = 0;
  /** How far round the wheel x5's waves are (turns). */
  private rainbow = 0;

  constructor(
    scene: THREE.Scene,
    bloomScene: THREE.Scene,
    textures: VfxTextureSet,
    options: CyberStageOptions,
  ) {
    this.reducedFlash = options.reducedFlash;
    this.still = options.still;
    this.particles = options.particles ?? 'concert';
    const halfW = options.trackWidth / 2;

    this.sceneGroup.visible = false;
    this.bloomGroup.visible = false;
    scene.add(this.sceneGroup);
    bloomScene.add(this.bloomGroup);

    // Opaque pure-black track corridor occluder inside bloomScene (renderOrder -0.2):
    // Masks out all outer 3D stage HDR bloom strictly behind the note highway so lanes stay dark!
    this.trackOccluderGeo = new THREE.PlaneGeometry(options.trackWidth + options.railOuter * 1.4, options.trackLength + 18).rotateX(-Math.PI / 2);
    this.trackOccluderMat = new THREE.MeshBasicMaterial({
      color: 0x000000,
      transparent: false,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.trackOccluder = new THREE.Mesh(this.trackOccluderGeo, this.trackOccluderMat);
    this.trackOccluder.position.set(0, -0.02, -options.trackLength / 2 + 8);
    this.trackOccluder.renderOrder = -0.2;
    this.bloomGroup.add(this.trackOccluder);

    // (`over`: the rails' on the screen, wide lights that lie on each other; the specks are too small to pile up)
    const makeAdditiveMat = (vertexShader: string, fragmentShader: string, uniforms: Record<string, THREE.IUniform>, over = false) =>
      new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader,
        fragmentShader,
        uniforms,
        transparent: true,
        ...(over ? LIGHT_OVER : { blending: THREE.AdditiveBlending }),
        depthTest: false,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });

    // 1) Continuous Full-Length Seamless Rail Glow Ribbons (1 unbroken mesh per side -> ZERO step-offs / "단차 없음")
    const ribbonW = 0.98;
    const ribbonLen = options.trackLength + 5.6;
    const ribbonCenterZ = (-options.trackLength + 5.6) * 0.5;
    this.railRibbonGeo = new THREE.PlaneGeometry(ribbonW, ribbonLen).rotateX(-Math.PI / 2);
    for (const side of [-1, 1] as const) {
      const baseX = side * (halfW + options.railOuter + ribbonW * 0.5 + 0.02);
      const makeUniforms = (srgb: number) => ({
        uPrimary: { value: this.colorPrimary.clone() },
        uSecondary: { value: this.colorSecondary.clone() },
        uAccent: { value: this.colorAccent.clone() },
        uBass: { value: 0.15 },
        uMid: { value: 0.15 },
        uHigh: { value: 0.15 },
        uHitPulse: { value: 0 },
        uWavePos: { value: new THREE.Vector4(-2, -2, -2, -2) },
        uWaveAmp: { value: new THREE.Vector4(0, 0, 0, 0) },
        uWaveWidth: { value: new THREE.Vector4(10.5, 10.5, 10.5, 10.5) },
        uHoldFlow: { value: 0 },
        uChordPulse: { value: 0 },
        uReleaseFold: { value: 0 },
        uTime: { value: 0 },
        uGain: { value: srgb > 0.5 ? 0.55 : 0.72 },
        uWaveGain: { value: 0 },
        uOwn: { value: 1 },
        uSide: { value: side },
        uOutputSrgb: { value: srgb },
      });
      const sMat = makeAdditiveMat(BASIC_VERTEX, CYBER_RAIL_EQ_FRAGMENT, makeUniforms(1), true);
      const bMat = makeAdditiveMat(BASIC_VERTEX, CYBER_RAIL_EQ_FRAGMENT, makeUniforms(0));
      const sMesh = new THREE.Mesh(this.railRibbonGeo, sMat);
      sMesh.position.set(baseX, 0.014, ribbonCenterZ);
      sMesh.renderOrder = 0.45;
      const bMesh = new THREE.Mesh(this.railRibbonGeo, bMat);
      bMesh.position.copy(sMesh.position);
      bMesh.renderOrder = 0.45;
      this.sceneGroup.add(sMesh);
      this.bloomGroup.add(bMesh);
      this.railRibbons.push({ sceneMesh: sMesh, bloomMesh: bMesh, sceneMat: sMat, bloomMat: bMat, side });
    }

    // 2) GPU-Instanced Gear-Flank & Rail-Side 3D Slipstream Particles (280 streaks rushing past the gear)
    this.slipGeo = buildSlipstreamGeometry(halfW, options.railOuter);
    this.slipSceneMat = makeAdditiveMat(CYBER_SLIPSTREAM_VERTEX, CYBER_SLIPSTREAM_FRAGMENT, {
      uScroll: { value: 0 },
      uTrackLen: { value: options.trackLength },
      uStretch: { value: 0.5 },
      uDensity: { value: 0.5 },
      uMaterial: { value: 6 },
      uPrimary: { value: this.colorPrimary.clone() },
      uSecondary: { value: this.colorSecondary.clone() },
      uAccent: { value: this.colorAccent.clone() },
      uIntensity: { value: 0 },
      uGain: { value: 0.48 },
      uOutputSrgb: { value: 1 },
    });
    this.slipBloomMat = makeAdditiveMat(CYBER_SLIPSTREAM_VERTEX, CYBER_SLIPSTREAM_FRAGMENT, {
      uScroll: { value: 0 },
      uTrackLen: { value: options.trackLength },
      uStretch: { value: 0.5 },
      uDensity: { value: 0.5 },
      uMaterial: { value: 6 },
      uPrimary: { value: this.colorPrimary.clone() },
      uSecondary: { value: this.colorSecondary.clone() },
      uAccent: { value: this.colorAccent.clone() },
      uIntensity: { value: 0 },
      uGain: { value: 0.24 },
      uOutputSrgb: { value: 0 },
    });
    this.slipSceneMesh = new THREE.Mesh(this.slipGeo, this.slipSceneMat);
    this.slipSceneMesh.frustumCulled = false;
    this.slipSceneMesh.renderOrder = -1.2;
    this.slipBloomMesh = new THREE.Mesh(this.slipGeo, this.slipBloomMat);
    this.slipBloomMesh.frustumCulled = false;
    this.slipBloomMesh.renderOrder = -1.2;
    this.sceneGroup.add(this.slipSceneMesh);
    this.bloomGroup.add(this.slipBloomMesh);

    // 3) GPU-Instanced Peripheral Hyper-Speed 3D Warp Streaks (144 beams in outer peripheral vision)
    this.warpGeo = buildWarpBeamGeometry(halfW);
    this.warpSceneMat = makeAdditiveMat(CYBER_WARP_VERTEX, CYBER_WARP_FRAGMENT, {
      uScroll: { value: 0 },
      uTrackLen: { value: options.trackLength },
      uIntensity: { value: 0 },
      uStretch: { value: 0.5 },
      uDensity: { value: 0.5 },
      uPrimary: { value: this.colorPrimary.clone() },
      uAccent: { value: this.colorAccent.clone() },
      uGain: { value: 0.44 },
      uOutputSrgb: { value: 1 },
    });
    this.warpBloomMat = makeAdditiveMat(CYBER_WARP_VERTEX, CYBER_WARP_FRAGMENT, {
      uScroll: { value: 0 },
      uTrackLen: { value: options.trackLength },
      uIntensity: { value: 0 },
      uStretch: { value: 0.5 },
      uDensity: { value: 0.5 },
      uPrimary: { value: this.colorPrimary.clone() },
      uAccent: { value: this.colorAccent.clone() },
      uGain: { value: 0.22 },
      uOutputSrgb: { value: 0 },
    });
    this.warpSceneMesh = new THREE.Mesh(this.warpGeo, this.warpSceneMat);
    this.warpSceneMesh.frustumCulled = false;
    this.warpSceneMesh.renderOrder = -1.5;
    this.warpBloomMesh = new THREE.Mesh(this.warpGeo, this.warpBloomMat);
    this.warpBloomMesh.frustumCulled = false;
    this.warpBloomMesh.renderOrder = -1.5;
    this.sceneGroup.add(this.warpSceneMesh);
    this.bloomGroup.add(this.warpBloomMesh);

    // 4) Dual Outer Track Rail High-Speed Aero Underglow & Speed Ticks (renderOrder 0.5 strictly hugging rail rim)
    const railLen = options.trackLength + 10;
    const stripW = 0.44;
    this.railGeo = new THREE.PlaneGeometry(stripW, railLen).rotateX(-Math.PI / 2);
    for (const side of [-1, 1] as const) {
      const makeUgUniforms = (srgb: number) => ({
        uFlowTex: { value: textures.flow },
        uPrimary: { value: this.colorPrimary.clone() },
        uTime: { value: 0 },
        uScroll: { value: 0 },
        uSubBass: { value: 0 },
        uHitPulse: { value: 0 },
        uWavePos: { value: new THREE.Vector4(-2, -2, -2, -2) },
        uWaveAmp: { value: new THREE.Vector4(0, 0, 0, 0) },
        uWaveWidth: { value: new THREE.Vector4(10.5, 10.5, 10.5, 10.5) },
        uHoldFlow: { value: 0 },
        uChordPulse: { value: 0 },
        uReleaseFold: { value: 0 },
        uFever: { value: 0 },
        uGain: { value: srgb > 0.5 ? 0.62 : 0.92 },
        uWaveGain: { value: 0 },
        uTrackLen: { value: options.trackLength },
        uSide: { value: side },
        uOutputSrgb: { value: srgb },
      });
      const sMat = makeAdditiveMat(BASIC_VERTEX, CYBER_UNDERGLOW_FRAGMENT, makeUgUniforms(1), true);
      const bMat = makeAdditiveMat(BASIC_VERTEX, CYBER_UNDERGLOW_FRAGMENT, makeUgUniforms(0));
      const sMesh = new THREE.Mesh(this.railGeo, sMat);
      sMesh.position.set(side * (halfW + options.railOuter + stripW * 0.5 + 0.04), 0.008, -options.trackLength / 2 + 4);
      sMesh.renderOrder = 0.5;
      const bMesh = new THREE.Mesh(this.railGeo, bMat);
      bMesh.position.copy(sMesh.position);
      bMesh.renderOrder = 0.5;
      this.sceneGroup.add(sMesh);
      this.bloomGroup.add(bMesh);
      this.underglows.push({ sceneMesh: sMesh, bloomMesh: bMesh, sceneMat: sMat, bloomMat: bMat });
    }
  }

  /**
   * Injects an organic luminous shimmer & traveling rail wave whenever the player presses a key or hits a note.
   * `sideBias`: -1 (leftmost lane) .. +1 (rightmost lane); drives primary surge on that rail + sympathetic opposite ripple.
   * Adapts wave thickness & harmonic crests to instrument voice (heavy bass swell, crisp drum, twin-crest chords).
   */
  triggerRailKeyPulse(
    sideBias: number,
    strength: number,
    perfNow: number,
    lane?: number,
    refine = false,
    instrument: InstrumentVoice = 'default',
    chordCount = 1,
  ): void {
    if (this.still) return;
    const scale = this.reducedFlash ? 0.35 : 1.0;
    const bassBoost = instrument === 'bass' ? 1.15 : 1.0;
    const amp = Math.max(0.25, Math.min(1.0, strength * bassBoost)) * scale;
    const clampedBias = Math.max(-1, Math.min(1, sideBias));
    const leftAmp = amp * (clampedBias <= 0 ? 1.0 : Math.max(0.55, 1.0 - clampedBias * 0.45));
    const rightAmp = amp * (clampedBias >= 0 ? 1.0 : Math.max(0.55, 1.0 + clampedBias * 0.45));
    // Lower width factor = wider Gaussian swell along rail (bass swells heavily; drums are crisp & tight)
    const waveWidth = instrument === 'bass' ? 6.0 : instrument === 'drums' ? 13.0 : chordCount >= 2 ? 8.2 : 10.5;
    if (chordCount >= 2) this.railChordPulse = Math.min(1.0, Math.max(this.railChordPulse, 0.85 * scale));

    const amps: readonly [number, number] = [leftAmp, rightAmp];
    for (let idx = 0; idx < 2; idx++) {
      const a = amps[idx];
      this.railPulse[idx] = Math.min(1.0, Math.max(this.railPulse[idx], a));
      const next = this.railWaveNext[idx];
      if (refine) {
        // The session emits key-down and then its judgement synchronously.
        const current = this.railWaves[idx][(next + RAIL_WAVE_SLOTS - 1) % RAIL_WAVE_SLOTS];
        if (current.lane === lane) {
          current.strength = a;
          current.width = waveWidth;
        }
        continue;
      }
      const slot = this.railWaves[idx][next];
      slot.lane = lane;
      this.railWaveNext[idx] = (this.railWaveNext[idx] + 1) % RAIL_WAVE_SLOTS;
      slot.startMs = perfNow;
      slot.strength = a;
      slot.width = waveWidth;
    }
  }

  /** Brief inward fold-in glow along the judge rail edge when a sustained long note finishes cleanly. */
  triggerRailRelease(sideBias: number): void {
    if (this.still || this.reducedFlash) return;
    const clamped = Math.max(-1, Math.min(1, sideBias));
    if (clamped <= 0.15) this.railRelease[0] = Math.min(1, Math.max(this.railRelease[0], 0.9));
    if (clamped >= -0.15) this.railRelease[1] = Math.min(1, Math.max(this.railRelease[1], 0.9));
  }

  get stats(): CyberStageStats {
    return {
      active: this.lastActive,
      eqBandCount: CYBER_EQ_BANDS * 2,
      slipstreamCount: this.slipGeo.instanceCount,
      warpCount: this.warpGeo.instanceCount,
      warpIntensity: this.lastWarpIntensity,
      slipstreamIntensity: this.lastSlipIntensity,
      eqMean: this.lastEqMean,
      railHitPulse: this.lastRailHitPulse,
      particleDensity: this.smoothDensity,
      particleVelocityScale: this.lastParticleVelocityScale,
      architecture: this.lastArchitecture,
      feverTier: this.lastFeverTier,
    };
  }

  /**
   * Updates all 4 velocity-focused 3D cyber-stage layers from real-time FFT audio, stage state, AI directive,
   * player HI_SPEED factor (note-speed proportional), musical note density, beat rhythm, and Phase 5 FEVER tier.
   * Auto-hides completely (`visible = false`, 0 draw calls) whenever `stage === null` OR `arenaEnabled === false`.
   */
  update(
    stage: StageState | null,
    audio: AudioReactorFrame | null,
    directive: StageDirective | null,
    perfNow: number,
    moving: boolean,
    hdrActive: boolean,
    emissiveScale: number,
    quality: FxQuality = 'high',
    feverTier: FeverStageTier = 0,
    arenaEnabled = true,
    stageSpeed = 1.0,
    noteDensity = -1,
    beatPulse = 0,
    materialIndex = 6,
    holdSides: readonly [number, number] = [0, 0],
    fxSides: readonly [number, number] = [0, 0],
  ): void {
    const active = stage !== null && arenaEnabled;
    this.lastActive = active;
    this.lastFeverTier = active ? feverTier : 0;
    this.sceneGroup.visible = active;
    const bloomMult = active && hdrActive ? emissiveScale * (this.reducedFlash ? 0.25 : 1.0) : 0;
    this.bloomGroup.visible = active && bloomMult > 0.005;
    if (!active || !stage) {
      this.lastWarpIntensity = 0;
      this.lastSlipIntensity = 0;
      this.lastEqMean = 0;
      this.lastRailHitPulse = 0;
      return;
    }

    const dtSec = this.lastPerfMs > 0 ? Math.min(0.1, Math.max(0, (perfNow - this.lastPerfMs) / 1000)) : 0.016;
    this.lastPerfMs = perfNow;
    const tSec = perfNow / 1000;
    const animSec = this.still ? 0 : tSec;
    // Strictly proportional to player note speed (HI_SPEED / 4.0 -> 0.25x..2.75x); capped <= 1.0 under reducedFlash
    const rawSpeedFactor = Math.max(0.25, Math.min(2.75, stageSpeed));
    const speedFactor = this.reducedFlash ? Math.min(1.0, rawSpeedFactor) : rawSpeedFactor;
    this.lastParticleVelocityScale = speedFactor;

    // Quality-tier instance budgets (scales smoothly on medium/low/reducedFlash)
    const lowTier = quality === 'low' || !hdrActive;
    const medTier = quality === 'medium';
    const maxSlip = this.reducedFlash
      ? 96
      : lowTier
        ? 110
        : medTier
          ? 180
          : SLIPSTREAM_PARTICLE_COUNT;
    const maxWarp = this.reducedFlash
      ? 56
      : lowTier
        ? 64
        : medTier
          ? 100
          : WARP_BEAM_COUNT;
    // A pair of instances covers both wings. Limit even the busiest FEVER passage
    // in focus mode, without changing the note-speed relationship or the rail waves.
    const focus = this.particles === 'focus';
    this.slipGeo.instanceCount = focus ? 2 * Math.floor(maxSlip / 6) : maxSlip;
    this.warpGeo.instanceCount = focus ? 2 * Math.floor(maxWarp / 8) : maxWarp;

    // Resolve palette colors: blend AI Stage Director palette with song hueShift & FEVER tier evolution
    const priHex = directive?.primaryHex ?? 0x37e2ff;
    const secHex = directive?.secondaryHex ?? 0x7a5cff;
    const accHex = directive?.accentHex ?? 0xff3ca6;
    this.colorPrimary.setHex(priHex);
    this.colorSecondary.setHex(secHex);
    this.colorAccent.setHex(accHex);
    const hueShiftRad = ((stage.hue + (directive?.hueShift ?? 0)) % 360) / 360;
    if (Math.abs(hueShiftRad) > 0.001) {
      this.colorPrimary.offsetHSL(hueShiftRad, 0, 0);
      this.colorSecondary.offsetHSL(hueShiftRad, 0, 0);
      this.colorAccent.offsetHSL(hueShiftRad, 0, 0);
    }

    // Smooth FEVER x2..x5 color & velocity tier evolution. The rails stay the song's: the tier's colour is in the
    // crests of the keys' waves and in the specks
    const tierStep = this.still ? 1 : Math.min(1, dtSec * 4.5);
    this.smoothFeverTier += (feverTier - this.smoothFeverTier) * tierStep;
    const effTier = this.smoothFeverTier;
    const loIdx = Math.min(4, Math.max(0, Math.floor(effTier))) as FeverStageTier;
    const hiIdx = Math.min(4, Math.max(0, Math.ceil(effTier))) as FeverStageTier;
    const tierFrac = effTier - loIdx;
    const loSpec = FEVER_STAGE_SPECS[loIdx];
    const hiSpec = FEVER_STAGE_SPECS[hiIdx];
    const smoothWarpBoost = loSpec.warpBoost + (hiSpec.warpBoost - loSpec.warpBoost) * tierFrac;
    const smoothStageLift = loSpec.stageLift + (hiSpec.stageLift - loSpec.stageLift) * tierFrac;
    if (effTier > 0.01) {
      this.feverColorScratch.setHex(feverRailHex(loIdx));
      if (hiIdx !== loIdx) turnToward(this.feverColorScratch, this.colorScratch.setHex(feverRailHex(hiIdx)), tierFrac);
      turnToward(this.colorAccent, this.feverColorScratch, 0.9 * Math.min(1, effTier));
    }
    // x5: the crests go slowly round the whole wheel (and back the short way as it ends)
    const x5 = Math.max(0, effTier - 3);
    if (x5 > 0 && !this.still && !this.reducedFlash) {
      this.rainbow = (this.rainbow + dtSec * RAINBOW_HZ * x5) % 1;
      this.colorAccent.offsetHSL((this.rainbow - Math.round(this.rainbow)) * x5, 0, 0);
    } else this.rainbow = 0;
    asLight(this.colorPrimary);
    asLight(this.colorSecondary);
    asLight(this.colorAccent);

    // Audio & rhythm signals: smoothly damped 3-band energy (frozen under `still`)
    const stageBeatPulse = this.still ? 0 : Math.max(0, Math.min(1, stage.pulse * 0.55));
    const rhythmBeat = this.still ? 0 : Math.max(0, Math.min(1, Math.max(beatPulse, audio?.onset ?? 0, stageBeatPulse)));
    const eqSens = directive?.eqSensitivity ?? 1.0;
    const subBass = this.still ? 0 : Math.min(1, Math.max((audio?.subBass ?? 0) * eqSens, stageBeatPulse * 0.22));
    const bass = this.still ? 0 : Math.min(1, Math.max((audio?.bass ?? 0) * eqSens, stageBeatPulse * 0.25));
    const mid = this.still ? 0 : Math.min(1, Math.max((audio?.mid ?? 0) * eqSens, stage.glow * 0.2));
    const high = this.still ? 0 : Math.min(1, Math.max((audio?.high ?? 0) * eqSens, stage.fever * 0.3 + stage.burstLight * 0.35));

    const dimMask = Math.max(0.16, 1 - stage.dim * 0.8);
    const fever = Math.max(stage.fever, effTier > 0.01 ? 0.35 * Math.min(1, effTier) + effTier * 0.16 : 0);
    const profile: VisualProfile = directive?.visualProfile ?? 'electronic_cyber';
    const profSpec = VISUAL_PROFILE_SPECS[profile];
    this.lastArchitecture = directive?.architecture ?? 'velocity-corridor';

    // Musical density & beat-driven particle density envelope (0.16 in sparse breaks .. 1.0 in intense drops).
    // Follows phrase/bar note density & sustained energy smoothly (low per-beat pumping keeps WCAG margin wide).
    const audioEnergy = Math.min(1, Math.max(audio?.energy ?? 0, (bass + mid + high) / 3));
    const hasChartDensity = noteDensity >= 0;
    const baseDensity = hasChartDensity
      ? 0.16 + 0.66 * Math.min(1, noteDensity) + 0.16 * audioEnergy + 0.05 * rhythmBeat + 0.14 * stage.lines + 0.12 * fever
      : 0.24 + 0.32 * audioEnergy + 0.24 * stage.glow + 0.05 * rhythmBeat + 0.22 * stage.lines + 0.16 * fever;
    const densityCap = this.reducedFlash ? 0.45 : Math.max(0.36, profSpec.slipCap);
    // Fill more of the same instance budget in spectator mode, within each genre's
    // existing density and brightness limits. Keep the bridge's falloff intact.
    const cinema = this.particles === 'cinema' && !this.reducedFlash && stage.sceneKind !== 'break';
    const targetDensity = this.still ? 0 : Math.max(0.14, Math.min(densityCap, baseDensity * dimMask * (cinema ? 1.4 : 1)));
    const densityRate = targetDensity > this.smoothDensity ? 3.0 : 1.6;
    this.smoothDensity = this.still
      ? 0
      : this.smoothDensity + (targetDensity - this.smoothDensity) * Math.min(1, dtSec * densityRate);

    // Strictly note-speed-proportional Z-scroll advancement (doubling HI_SPEED doubles particle velocity!)
    if (moving && !this.still) {
      const rhythmBoost = 1.0 + stage.lines * 0.24 + fever * 0.16 + smoothWarpBoost * 0.18;
      const slipPace = speedFactor * 0.72 * profSpec.particleSpeedMul * rhythmBoost;
      const warpPace = speedFactor * 0.68 * profSpec.particleSpeedMul * rhythmBoost;
      this.slipScroll = (this.slipScroll + dtSec * slipPace) % 1;
      this.warpScroll = (this.warpScroll + dtSec * warpPace) % 1;
      this.railScroll = (this.railScroll + dtSec * speedFactor * profSpec.particleSpeedMul * (0.85 + fever * 0.22)) % 1;
    }

    // Smoothly sustain & decay per-side key-press rail shimmer, sustained hold flow, chord & release pulses
    const pulseDecay = Math.exp(-dtSec * 3.0);
    const fastDecay = Math.exp(-dtSec * 6.5);
    this.railPulse[0] = this.still ? 0 : this.railPulse[0] * pulseDecay;
    this.railPulse[1] = this.still ? 0 : this.railPulse[1] * pulseDecay;
    this.railRelease[0] = this.still ? 0 : this.railRelease[0] * fastDecay;
    this.railRelease[1] = this.still ? 0 : this.railRelease[1] * fastDecay;
    this.railChordPulse = this.still ? 0 : this.railChordPulse * Math.exp(-dtSec * 4.5);
    const holdTargetL = this.still ? 0 : Math.max(0, Math.min(1, holdSides[0])) * (this.reducedFlash ? 0.35 : 1);
    const holdTargetR = this.still ? 0 : Math.max(0, Math.min(1, holdSides[1])) * (this.reducedFlash ? 0.35 : 1);
    const holdRate = Math.min(1, dtSec * 10.0);
    this.railHold[0] = this.still ? 0 : this.railHold[0] + (holdTargetL - this.railHold[0]) * holdRate;
    this.railHold[1] = this.still ? 0 : this.railHold[1] + (holdTargetR - this.railHold[1]) * holdRate;
    // Phase 5 Bridge choreography: speed lines clear gracefully during 'break' sections so sustained holds & outer traces breathe
    const bridgeTarget = !this.still && stage.sceneKind === 'break' ? 1 : 0;
    this.smoothBridgeCalm = this.still
      ? 0
      : this.smoothBridgeCalm + (bridgeTarget - this.smoothBridgeCalm) * Math.min(1, dtSec * 3.2);
    this.lastRailHitPulse = Math.max(this.railPulse[0], this.railPulse[1]);

    // 1) Update Continuous Seamless Full-Length Rail Ribbons (3-band smooth blend + vivid key-press waves, ZERO step-offs)
    const rawBands: readonly [number, number, number] = [
      Math.min(1, 0.55 * subBass + 0.45 * bass),
      mid,
      high,
    ];
    let eqSum = 0;
    for (let b = 0; b < CYBER_EQ_BANDS; b++) {
      if (this.still) {
        this.smoothBands[b] = 0.28;
      } else {
        const target = rawBands[b];
        const cur = this.smoothBands[b];
        const rate = target > cur ? 14.0 : 4.2;
        this.smoothBands[b] = cur + (target - cur) * Math.min(1, dtSec * rate);
      }
      eqSum += this.smoothBands[b];
    }
    this.lastEqMean = eqSum / CYBER_EQ_BANDS;

    // Precompute traveling wave slots per side (shared between railRibbons and underglows)
    for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
      const waves = this.railWaves[sideIdx];
      const wPos = this.wavePosScratch[sideIdx];
      const wAmp = this.waveAmpScratch[sideIdx];
      const wWid = this.waveWidthScratch[sideIdx];
      for (let k = 0; k < RAIL_WAVE_SLOTS; k++) {
        const age = perfNow - waves[k].startMs;
        if (!this.still && age >= 0 && age < RAIL_WAVE_DURATION_MS && waves[k].strength > 0.005) {
          const p = age / RAIL_WAVE_DURATION_MS;
          const pos = RAIL_JUDGE_UV_Y + p * (1.06 - RAIL_JUDGE_UV_Y);
          const env = Math.sin(Math.min(1, p * 4.5) * (Math.PI * 0.5)) * Math.pow(1 - p, 1.55);
          wPos.setComponent(k, pos);
          wAmp.setComponent(k, waves[k].strength * env);
          wWid.setComponent(k, waves[k].width || 10.5);
        } else {
          wPos.setComponent(k, -2);
          wAmp.setComponent(k, 0);
          wWid.setComponent(k, 10.5);
        }
      }
    }

    // The rails as bright as the section opens them; the keys' waves follow it less, for they answer the player in a
    // quiet verse as well
    const open = railLight(stage.glow);
    const calmFlash = this.reducedFlash ? 0.45 : 1;
    const eqSceneGain = (open + 0.08 * fever) * dimMask * calmFlash;
    const waveSceneGain = (0.26 + 0.6 * open + 0.08 * fever) * dimMask * calmFlash;
    const eqBloomGain = Math.min(0.54, eqSceneGain * 0.62 * bloomMult);
    const waveBloomGain = Math.min(0.5, waveSceneGain * 0.48 * bloomMult);
    for (let idx = 0; idx < this.railRibbons.length; idx++) {
      const ribbon = this.railRibbons[idx];
      const sideIdx = ribbon.side < 0 ? 0 : 1;
      const wPos = this.wavePosScratch[sideIdx];
      const wAmp = this.waveAmpScratch[sideIdx];
      const wWid = this.waveWidthScratch[sideIdx];
      const hitPulse = this.railPulse[sideIdx];
      const own = 1 - FX_YIELD * Math.min(1, fxSides[sideIdx]);
      for (const [mat, gain, waveGain] of [
        [ribbon.sceneMat, eqSceneGain, waveSceneGain],
        [ribbon.bloomMat, eqBloomGain, waveBloomGain],
      ] as const) {
        mat.uniforms.uPrimary.value.copy(this.colorPrimary);
        mat.uniforms.uSecondary.value.copy(this.colorSecondary);
        mat.uniforms.uAccent.value.copy(this.colorAccent);
        mat.uniforms.uBass.value = this.smoothBands[0];
        mat.uniforms.uMid.value = this.smoothBands[1];
        mat.uniforms.uHigh.value = this.smoothBands[2];
        mat.uniforms.uHitPulse.value = hitPulse;
        mat.uniforms.uWavePos.value.copy(wPos);
        mat.uniforms.uWaveAmp.value.copy(wAmp);
        mat.uniforms.uWaveWidth.value.copy(wWid);
        mat.uniforms.uHoldFlow.value = this.railHold[sideIdx];
        mat.uniforms.uChordPulse.value = this.railChordPulse;
        mat.uniforms.uReleaseFold.value = this.railRelease[sideIdx];
        mat.uniforms.uTime.value = animSec;
        mat.uniforms.uGain.value = gain;
        mat.uniforms.uWaveGain.value = waveGain;
        mat.uniforms.uOwn.value = own;
      }
    }

    // 2) Update Gear-Flank & Rail-Side 3D Slipstream Particles (density-driven + note-speed proportional + genre material)
    const dirWarp = directive?.warpIntensity ?? 0.35;
    const bridgeSlipScale = 1 - 0.72 * this.smoothBridgeCalm;
    const awake = Math.min(1, stage.glow / 0.32); // a verse's glow: all of the particles' resting light from there on
    const rawSlip = Math.max(
      0.22 + 0.16 * awake,
      stage.lines * 0.88,
      stage.glow * 0.66 + bass * 0.30,
      fever * 0.68 + smoothStageLift * 0.42,
      stage.burstLight * 0.85,
      dirWarp * 0.78,
    ) * bridgeSlipScale;
    const slipIntensity = this.still ? 0 : Math.min(this.reducedFlash ? 0.26 : profSpec.slipCap, rawSlip * dimMask) * (focus ? 0.6 : 1);
    this.lastSlipIntensity = slipIntensity;
    const showSlip = slipIntensity > 0.01 && this.smoothDensity > 0.01;
    this.slipSceneMesh.visible = showSlip;
    this.slipBloomMesh.visible = showSlip && bloomMult > 0.005 && !this.reducedFlash && !focus;
    // Energy-conservation motion-blur taper at extreme HI_SPEED (>1.20x): vivid at normal play speed, WCAG-calm at HI_SPEED 10
    const hyperBlurDamp = 1.0 / (1.0 + 0.58 * Math.max(0, speedFactor - 1.2));
    if (showSlip) {
      const stretchCap = profSpec.shaderIndex === 0 ? 0.45 : profSpec.shaderIndex === 1 ? 0.85 : 1.38;
      const slipStretch = Math.min(
        stretchCap,
        (0.20 + 0.36 * speedFactor + stage.lines * 0.35 + fever * 0.28 + stage.burstLight * 0.3) * profSpec.particleSpeedMul,
      );
      for (const [mat, gain] of [
        [this.slipSceneMat, this.reducedFlash ? 0.26 : hyperBlurDamp],
        [this.slipBloomMat, Math.min(0.4, 0.35 * hyperBlurDamp * bloomMult)],
      ] as const) {
        mat.uniforms.uScroll.value = this.slipScroll;
        mat.uniforms.uStretch.value = slipStretch;
        mat.uniforms.uDensity.value = this.smoothDensity;
        mat.uniforms.uMaterial.value = materialIndex;
        mat.uniforms.uIntensity.value = slipIntensity;
        mat.uniforms.uPrimary.value.copy(this.colorPrimary);
        mat.uniforms.uSecondary.value.copy(this.colorSecondary);
        mat.uniforms.uAccent.value.copy(this.colorAccent);
        mat.uniforms.uGain.value = gain;
      }
    }

    // 3) Update Peripheral Hyper-Speed 3D Warp Streaks (clears first on 'break' bridges so traces breathe!)
    const bridgeWarpScale = 1 - 0.88 * this.smoothBridgeCalm;
    const rawWarp = Math.max(
      0.16 + 0.12 * awake,
      stage.lines,
      stage.burstLight * 0.85,
      fever * 0.65 + smoothStageLift * 0.45,
      dirWarp * (0.38 + 0.62 * high),
    ) * bridgeWarpScale;
    const warpIntensity = this.still ? 0 : Math.min(this.reducedFlash ? 0.24 : profSpec.warpCap, rawWarp * dimMask) * (focus ? 0.5 : 1);
    this.lastWarpIntensity = warpIntensity;
    const showWarp = warpIntensity > 0.01 && this.smoothDensity > 0.01;
    this.warpSceneMesh.visible = showWarp;
    this.warpBloomMesh.visible = showWarp && bloomMult > 0.005 && !this.reducedFlash && !focus;
    if (showWarp) {
      const warpStretchCap = profSpec.shaderIndex === 0 ? 0.42 : profSpec.shaderIndex === 1 ? 0.82 : 1.40;
      const stretch = Math.min(
        warpStretchCap,
        (0.18 + 0.34 * speedFactor + stage.lines * 0.45 + fever * 0.32 + stage.burstLight * 0.35 + high * 0.2) * profSpec.particleSpeedMul,
      );
      for (const [mat, gain] of [
        [this.warpSceneMat, this.reducedFlash ? 0.24 : 0.9 * hyperBlurDamp],
        [this.warpBloomMat, Math.min(0.35, 0.3 * hyperBlurDamp * bloomMult)],
      ] as const) {
        mat.uniforms.uScroll.value = this.warpScroll;
        mat.uniforms.uIntensity.value = warpIntensity;
        mat.uniforms.uStretch.value = stretch;
        mat.uniforms.uDensity.value = this.smoothDensity;
        mat.uniforms.uPrimary.value.copy(this.colorPrimary);
        mat.uniforms.uAccent.value.copy(this.colorAccent);
        mat.uniforms.uGain.value = gain;
      }
    }

    // 4) Update Dual Outer Track Rail High-Speed Aero Underglow & Speed Ticks (synchronized with key-press rail waves)
    const railGain = (0.14 + 0.55 * open + 0.22 * subBass + 0.08 * fever) * dimMask * calmFlash;
    const railBloomGain = Math.min(0.54, railGain * 0.5 * bloomMult);
    for (let i = 0; i < this.underglows.length; i++) {
      const ug = this.underglows[i];
      const sideIdx = i === 0 ? 0 : 1;
      const hitPulse = this.railPulse[sideIdx];
      const wPos = this.wavePosScratch[sideIdx];
      const wAmp = this.waveAmpScratch[sideIdx];
      for (const [mat, gain, waveGain] of [
        [ug.sceneMat, railGain, waveSceneGain],
        [ug.bloomMat, railBloomGain, waveBloomGain],
      ] as const) {
        mat.uniforms.uPrimary.value.copy(this.colorPrimary);
        mat.uniforms.uTime.value = animSec;
        mat.uniforms.uScroll.value = this.still ? 0 : this.railScroll;
        mat.uniforms.uSubBass.value = subBass;
        mat.uniforms.uHitPulse.value = hitPulse;
        mat.uniforms.uWavePos.value.copy(wPos);
        mat.uniforms.uWaveAmp.value.copy(wAmp);
        mat.uniforms.uFever.value = fever;
        mat.uniforms.uGain.value = gain;
        mat.uniforms.uWaveGain.value = waveGain;
      }
    }
  }

  reset(): void {
    this.slipScroll = 0;
    this.warpScroll = 0;
    this.railScroll = 0;
    this.smoothDensity = 0.35;
    this.smoothBands.fill(0);
    this.railPulse.fill(0);
    this.railHold.fill(0);
    this.railRelease.fill(0);
    this.railChordPulse = 0;
    this.smoothBridgeCalm = 0;
    for (const side of this.railWaves) {
      for (const s of side) {
        s.startMs = -1e9;
        s.strength = 0;
        s.width = 10.5;
      }
    }
    this.railWaveNext[0] = 0;
    this.railWaveNext[1] = 0;
    this.lastPerfMs = 0;
    this.lastActive = false;
    this.lastWarpIntensity = 0;
    this.lastSlipIntensity = 0;
    this.lastEqMean = 0;
    this.lastRailHitPulse = 0;
    this.lastParticleVelocityScale = 1.0;
    this.lastFeverTier = 0;
    this.smoothFeverTier = 0;
    this.rainbow = 0;
    this.sceneGroup.visible = false;
    this.bloomGroup.visible = false;
  }

  dispose(): void {
    this.sceneGroup.removeFromParent();
    this.bloomGroup.removeFromParent();
    this.trackOccluderGeo.dispose();
    this.trackOccluderMat.dispose();
    this.railRibbonGeo.dispose();
    this.slipGeo.dispose();
    this.warpGeo.dispose();
    this.railGeo.dispose();
    this.slipSceneMat.dispose();
    this.slipBloomMat.dispose();
    this.warpSceneMat.dispose();
    this.warpBloomMat.dispose();
    for (const e of [...this.railRibbons, ...this.underglows]) {
      e.sceneMat.dispose();
      e.bloomMat.dispose();
    }
  }
}
