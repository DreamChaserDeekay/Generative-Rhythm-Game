import * as THREE from 'three';
import type { StemName } from '../engine/types';
import { LIGHT_COVER, LIGHT_OVER, SCREEN_LIGHT_GLSL } from './lightBlend';
import { SparkField } from './sparkField';
import type { ImpactMask } from './impactMask';
import type { VfxTextureSet } from './vfxTextures';

/**
 * 3D Volumetric Hit Effects, Judgement-Grade Visual Differentiation & Chord Amplification (Phase 2).
 *
 * Elevates hit feedback to commercial SDVX / EZ2ON caliber with three zero-allocation 3D object pools
 * plus the 1,024-particle GPU Instanced velocity-stretched `SparkField`:
 *
 *   1. 3D Floor Shockwaves       Expanding double-ring plasma waves lying UNDER falling notes (renderOrder 2.8)
 *                                with swirling Voronoi caustics (`vfx_ring` + `vfx_noise`); crimson fracture ring on MISS.
 *   2. Vertical 3D Light Pillars True 3D hollow tapered vertical energy columns rising into +Y space on MAX 100% / 90%,
 *                                Fresnel-rimmed with upward flowmap caustics so center stays translucent for note legibility.
 *   3. Anamorphic Lens Flares    Razor-thin horizontal optical light blades along the judge line (`vfx_flare`),
 *                                plus panoramic Cross-Lane Chord Bridge Flares on simultaneous 2+ lane hits.
 *   4. GPU Instanced 3D Sparks   1,024-slot velocity-stretched 3D ballistic spark shower (`SparkField`).
 *
 * Every pool renders cleanly into BOTH `scene` (exact sRGB) AND `bloomScene` (linear HDR Dual-Kawase glow).
 * At idle (no hits active), all meshes have `visible = false` -> 0/255 impact on SDR notes & gears.
 */

export type HitGrade = 'max100' | 'max90' | 'good' | 'miss';

/**
 * Six musical instrument voices derived from separated stem source + genre material (Phase 3).
 * Lane color stays strictly preserved for sight-reading; only impact geometry, spark ballistics,
 * outer rim tinting, and rail swell adapt to the instrument being played.
 */
export type InstrumentVoice = 'default' | 'drums' | 'bass' | 'piano' | 'guitar' | 'synth' | 'vocals';

export interface InstrumentVfxMod {
  voice: InstrumentVoice;
  /** Shader mode uniform passed to shockwave & pillar shaders (0 = classic balanced). */
  shaderMode: number;
  shockRadiusMul: number;
  shockMsMul: number;
  shockGainMul: number;
  pillarHeightMul: number;
  pillarMsMul: number;
  flareWidthMul: number;
  flareHeightMul: number;
  sparkSpeedMul: number;
  sparkLifeMul: number;
  sparkGravityMul: number;
  sparkUpBiasMul: number;
  sparkSizeMul: number;
  /** Subtle harmonic accent blended only into outer shock/spark rim (never overrides lane identity). */
  accentHex: number;
  accentMix: number;
}

export const INSTRUMENT_VFX_MODS: Readonly<Record<InstrumentVoice, InstrumentVfxMod>> = {
  default: {
    voice: 'default',
    shaderMode: 0,
    shockRadiusMul: 1,
    shockMsMul: 1,
    shockGainMul: 1,
    pillarHeightMul: 1,
    pillarMsMul: 1,
    flareWidthMul: 1,
    flareHeightMul: 1,
    sparkSpeedMul: 1,
    sparkLifeMul: 1,
    sparkGravityMul: 1,
    sparkUpBiasMul: 1,
    sparkSizeMul: 1,
    accentHex: 0xffffff,
    accentMix: 0,
  },
  drums: {
    voice: 'drums',
    shaderMode: 1,
    shockRadiusMul: 0.96,
    shockMsMul: 0.84,
    shockGainMul: 1.0,
    pillarHeightMul: 0.94,
    pillarMsMul: 0.86,
    flareWidthMul: 0.96,
    flareHeightMul: 0.9,
    sparkSpeedMul: 1.24,
    sparkLifeMul: 0.78,
    sparkGravityMul: 1.26,
    sparkUpBiasMul: 1.12,
    sparkSizeMul: 0.92,
    accentHex: 0xffe49e,
    accentMix: 0.14,
  },
  bass: {
    voice: 'bass',
    shaderMode: 2,
    shockRadiusMul: 1.12,
    shockMsMul: 1.12,
    shockGainMul: 0.96,
    pillarHeightMul: 0.76,
    pillarMsMul: 1.08,
    flareWidthMul: 1.08,
    flareHeightMul: 1.02,
    sparkSpeedMul: 0.74,
    sparkLifeMul: 1.14,
    sparkGravityMul: 0.76,
    sparkUpBiasMul: 0.66,
    sparkSizeMul: 1.12,
    accentHex: 0x6284ff,
    accentMix: 0.16,
  },
  piano: {
    voice: 'piano',
    shaderMode: 3,
    shockRadiusMul: 1.06,
    shockMsMul: 1.18,
    shockGainMul: 0.86,
    pillarHeightMul: 0.88,
    pillarMsMul: 1.16,
    flareWidthMul: 0.92,
    flareHeightMul: 0.86,
    sparkSpeedMul: 0.68,
    sparkLifeMul: 1.28,
    sparkGravityMul: 0.52,
    sparkUpBiasMul: 0.78,
    sparkSizeMul: 0.94,
    accentHex: 0xdcf4ff,
    accentMix: 0.2,
  },
  guitar: {
    voice: 'guitar',
    shaderMode: 4,
    shockRadiusMul: 0.94,
    shockMsMul: 0.88,
    shockGainMul: 0.98,
    pillarHeightMul: 1.02,
    pillarMsMul: 0.88,
    flareWidthMul: 1.12,
    flareHeightMul: 0.78,
    sparkSpeedMul: 1.22,
    sparkLifeMul: 0.84,
    sparkGravityMul: 1.12,
    sparkUpBiasMul: 1.08,
    sparkSizeMul: 0.88,
    accentHex: 0xffb366,
    accentMix: 0.16,
  },
  synth: {
    voice: 'synth',
    shaderMode: 5,
    shockRadiusMul: 1.04,
    shockMsMul: 1.05,
    shockGainMul: 0.98,
    pillarHeightMul: 1.02,
    pillarMsMul: 1.06,
    flareWidthMul: 1.04,
    flareHeightMul: 0.96,
    sparkSpeedMul: 1.04,
    sparkLifeMul: 1.08,
    sparkGravityMul: 0.82,
    sparkUpBiasMul: 1.04,
    sparkSizeMul: 1.0,
    accentHex: 0x9ef4ff,
    accentMix: 0.16,
  },
  vocals: {
    voice: 'vocals',
    shaderMode: 6,
    shockRadiusMul: 1.05,
    shockMsMul: 1.15,
    shockGainMul: 0.84,
    pillarHeightMul: 0.84,
    pillarMsMul: 1.14,
    flareWidthMul: 0.96,
    flareHeightMul: 0.94,
    sparkSpeedMul: 0.7,
    sparkLifeMul: 1.24,
    sparkGravityMul: 0.48,
    sparkUpBiasMul: 0.82,
    sparkSizeMul: 1.02,
    accentHex: 0xffb6e6,
    accentMix: 0.22,
  },
};

/** Resolves a chart note's separated stem + song stage material into one of 6 distinct instrument VFX voices. */
export function resolveInstrumentVoice(stem?: StemName | null, material?: string | null): InstrumentVoice {
  if (!stem) return 'default';
  if (stem === 'drums') return 'drums';
  if (stem === 'bass') return 'bass';
  if (stem === 'vocals') return 'vocals';
  if (material === 'water' || material === 'brass' || material === 'silk') return 'piano';
  if (material === 'metal') return 'guitar';
  return 'synth';
}

export interface HitGradeVfxProfile {
  grade: HitGrade;
  /** Shockwave max diameter (in lane widths), duration (ms), and intensity. */
  shockRadius: number;
  shockMs: number;
  shockGain: number;
  /** Vertical 3D light pillar height (track units), duration (ms), and opacity (0 = no pillar). */
  pillarHeight: number;
  pillarMs: number;
  pillarGain: number;
  /** Anamorphic horizontal flare width (lane widths), height (units), duration (ms), and intensity (0 = none). */
  flareWidth: number;
  flareHeight: number;
  flareMs: number;
  flareGain: number;
  /** Number of 3D velocity-stretched sparks emitted at 'high' quality. */
  sparkCount: number;
  sparkSpeedMin: number;
  sparkSpeedMax: number;
  sparkUpBias: number;
  sparkSize: number;
  sparkLifeMin: number;
  sparkLifeMax: number;
  sparkGravity: number;
  /** White-hot core mix (0..1). */
  coreMix: number;
  /** How hot its light burns (1: white at its moment): the better the hit, the whiter and the longer. */
  heat: number;
  /** Judge-line localized plasma ripple strength (0..1). */
  rippleStrength: number;
}

export const GRADE_VFX_PROFILES: Readonly<Record<HitGrade, HitGradeVfxProfile>> = {
  max100: {
    grade: 'max100',
    shockRadius: 1.65,
    shockMs: 205,
    shockGain: 0.88,
    pillarHeight: 3.15,
    pillarMs: 200,
    pillarGain: 0.5,
    flareWidth: 4.4,
    flareHeight: 0.34,
    flareMs: 180,
    flareGain: 1.6,
    sparkCount: 24,
    sparkSpeedMin: 9.5,
    sparkSpeedMax: 20.5,
    sparkUpBias: 9.8,
    sparkSize: 0.042,
    sparkLifeMin: 0.22,
    sparkLifeMax: 0.44,
    sparkGravity: 15.0,
    coreMix: 0.55,
    heat: 1,
    rippleStrength: 0.95,
  },
  max90: {
    grade: 'max90',
    shockRadius: 1.36,
    shockMs: 175,
    shockGain: 0.66,
    pillarHeight: 2.25,
    pillarMs: 170,
    pillarGain: 0.38,
    flareWidth: 2.8,
    flareHeight: 0.26,
    flareMs: 145,
    flareGain: 0.65,
    sparkCount: 12,
    sparkSpeedMin: 7.0,
    sparkSpeedMax: 15.0,
    sparkUpBias: 7.2,
    sparkSize: 0.034,
    sparkLifeMin: 0.18,
    sparkLifeMax: 0.36,
    sparkGravity: 15.5,
    coreMix: 0.3,
    heat: 0.5,
    rippleStrength: 0.65,
  },
  good: {
    grade: 'good',
    shockRadius: 1.06,
    shockMs: 145,
    shockGain: 0.42,
    pillarHeight: 0,
    pillarMs: 0,
    pillarGain: 0,
    flareWidth: 0,
    flareHeight: 0,
    flareMs: 0,
    flareGain: 0,
    sparkCount: 5,
    sparkSpeedMin: 3.2,
    sparkSpeedMax: 6.8,
    sparkUpBias: 4.2,
    sparkSize: 0.028,
    sparkLifeMin: 0.14,
    sparkLifeMax: 0.26,
    sparkGravity: 16.0,
    coreMix: 0.12,
    heat: 0.25,
    rippleStrength: 0.3,
  },
  miss: {
    grade: 'miss',
    shockRadius: 1.12,
    shockMs: 200,
    shockGain: 0.82,
    pillarHeight: 0,
    pillarMs: 0,
    pillarGain: 0,
    flareWidth: 0,
    flareHeight: 0,
    flareMs: 0,
    flareGain: 0,
    sparkCount: 12,
    sparkSpeedMin: 3.5,
    sparkSpeedMax: 8.5,
    sparkUpBias: -1.8,
    sparkSize: 0.044,
    sparkLifeMin: 0.18,
    sparkLifeMax: 0.34,
    sparkGravity: 20.0,
    coreMix: 0.05,
    heat: 0,
    rippleStrength: 0.45,
  },
};

export const MISS_COLOR = 0xff2848;
export const CHORD_WINDOW_MS = 28;
/** The flare across a chord: the judge line's own cyan, whatever its lanes' colours are. */
const BRIDGE_COLOR = 0x7cf7ff;
/** A chord's own flares, in lanes: no wider than that, so that each stays on its lane (the bridge flare spans the chord). */
const CHORD_FLARE_LANES = 1.9;

/**
 * How bright each hit of a chord is, `n` struck at once: together brighter than one alone, each a little less.
 * (Each at a single hit's light or more, a chord was one white bar with no lanes to be seen in it.)
 */
export const chordShare = (n: number): number => (n <= 1 ? 1 : n ** -0.35);

/** Maps DJMAX/ruleset judge outcome into the 4 distinct Phase 2 visual tiers (aligned with `ruleset.ts` gradeClass). */
export function classifyHitGrade(percent: number, isBreak: boolean): HitGrade {
  if (isBreak || percent <= 0) return 'miss';
  if (percent >= 100) return 'max100';
  if (percent >= 80) return 'max90';
  return 'good';
}

export interface ChordSnapshot {
  /** Number of distinct lanes struck within CHORD_WINDOW_MS (1 = single note, 2+ = chord). */
  count: number;
  minX: number;
  maxX: number;
  centerX: number;
  span: number;
}

/** Zero-allocation rolling chord detector tracking distinct lanes struck within `CHORD_WINDOW_MS`. */
export class ChordTracker {
  private readonly entries: { t: number; lane: number; x: number }[] = Array.from({ length: 16 }, () => ({
    t: -Infinity,
    lane: -1,
    x: 0,
  }));
  private cursor = 0;

  record(lane: number, x: number, perfNow: number): ChordSnapshot {
    const slot = this.entries[this.cursor];
    slot.t = perfNow;
    slot.lane = lane;
    slot.x = x;
    this.cursor = (this.cursor + 1) % this.entries.length;

    let minX = x;
    let maxX = x;
    let seenMask = 1 << (lane & 31);
    let count = 1;
    for (const e of this.entries) {
      if (e.lane < 0 || perfNow - e.t > CHORD_WINDOW_MS || e.t > perfNow + 1) continue;
      const bit = 1 << (e.lane & 31);
      if ((seenMask & bit) === 0) {
        seenMask |= bit;
        count++;
        if (e.x < minX) minX = e.x;
        if (e.x > maxX) maxX = e.x;
      }
    }
    return { count, minX, maxX, centerX: (minX + maxX) * 0.5, span: maxX - minX };
  }

  reset(): void {
    for (const e of this.entries) {
      e.t = -Infinity;
      e.lane = -1;
      e.x = 0;
    }
    this.cursor = 0;
  }
}

// ── Shared Mesh Vertex Shader (GLSL 300 es via glslVersion: THREE.GLSL3) ────────

const MESH_VERTEX = `precision highp float;
in vec3 position;
in vec3 normal;
in vec2 uv;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform mat3 normalMatrix;
out vec2 vUv;
out vec3 vViewNormal;
void main() {
  vUv = uv;
  vViewNormal = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

/** GLSL. How white-hot a hit still is `p` of the way through: as hot as its judgement at its moment, little of it four frames on. */
const HIT_HEAT_GLSL = `uniform float uHeat;
float hitHeat(float p) {
  return uHeat * pow(1.0 - p, 4.0);
}
`;

// ── 1) 3D Floor Shockwave Ring Fragment Shader ──────────────────────────────────

export const SHOCKWAVE_FRAGMENT = `precision highp float;
in vec2 vUv;
uniform sampler2D uRingTex;
uniform sampler2D uNoiseTex;
uniform vec3 uColor;
uniform float uProgress;
uniform float uGain;
uniform float uMiss;
uniform float uInstMode;
uniform float uOutputSrgb;
out vec4 outColor;
${SCREEN_LIGHT_GLSL}${HIT_HEAT_GLSL}
void main() {
  vec2 d = vUv - 0.5;
  float r = length(d) * 2.0;
  if (r >= 0.98) discard;

  vec3 ringSample = texture(uRingTex, vUv).rgb;
  // Swirling plasma caustic modulation along the shockwave ring
  float ang = atan(d.y, d.x) / 6.2831853 + 0.5;
  vec2 polarUv = vec2(ang * 2.0 + uProgress * 0.18, r * 1.4 - uProgress * 0.85);
  vec3 noiseSample = texture(uNoiseTex, polarUv).rgb;

  float core = ringSample.r * (0.75 + 0.45 * noiseSample.g);
  float halo = ringSample.g * (0.65 + 0.5 * noiseSample.r);
  float rays = ringSample.b * (0.5 + 0.7 * noiseSample.g);

  // Instrument-specific ring morphology (Phase 3): uInstMode 0 keeps exact baseline geometry
  vec3 instTint = uColor;
  if (uMiss <= 0.5 && uInstMode > 0.5) {
    float radAngle = atan(d.y, d.x);
    if (uInstMode < 1.5) {
      // 1 = drums: crisp faceted percussive micro-shards
      float shard = 0.65 + 0.55 * pow(abs(cos(radAngle * 6.0)), 3.0);
      core *= shard;
      rays *= 1.35 * shard;
      halo *= 0.72;
    } else if (uInstMode < 2.5) {
      // 2 = bass: deep double sub-pressure wave crest
      float subWave = 0.60 + 0.55 * (0.5 + 0.5 * sin(r * 13.0 - uProgress * 6.5));
      halo *= 1.25 * subWave;
      core *= 0.88 + 0.22 * subWave;
    } else if (uInstMode < 3.5) {
      // 3 = piano: delicate translucent concentric water/glass ripples
      float ripple = 0.5 + 0.5 * sin(r * 22.0 - uProgress * 9.0);
      float fineRing = exp(-pow((r - (0.35 + 0.52 * uProgress)) * 10.0, 2.0));
      core = core * 0.68 + fineRing * 0.62;
      halo *= 0.85 + 0.30 * ripple;
      rays *= 0.55;
    } else if (uInstMode < 4.5) {
      // 4 = guitar: sharp crossed riff slash accents
      float slash = pow(abs(cos(radAngle * 2.0 - 0.65)), 6.0);
      core *= 0.82 + 0.45 * slash;
      rays *= 0.75 + 0.85 * slash;
      halo *= 0.76;
    } else if (uInstMode < 5.5) {
      // 5 = synth: fluid organic harmonic waveform ring
      float fluid = 0.75 + 0.38 * sin(radAngle * 3.0 + r * 7.5 - uProgress * 8.0);
      core *= fluid;
      halo *= 0.90 + 0.25 * fluid;
    } else {
      // 6 = vocals: velvety aurora halo with gentle harmonic color shift
      float breath = 0.5 + 0.5 * sin(radAngle * 2.0 - uProgress * 3.2);
      core *= 0.76;
      halo *= 1.18 * (0.82 + 0.24 * breath);
      rays *= 0.50;
      instTint = mix(uColor, vec3(1.0, 0.78, 0.94), 0.22 * breath);
    }
  }

  // On MISS: crisp fractured crimson warning ring with angular glitch breaks
  if (uMiss > 0.5) {
    float glitch = step(0.28, fract(ang * 14.0 + uProgress * 1.5)) * (0.65 + 0.35 * noiseSample.b);
    core *= glitch;
    rays *= glitch * 0.6;
  }

  float fade = smoothstep(0.0, 0.07, uProgress) * pow(1.0 - uProgress, 1.65);
  float shape = (core * 1.15 + halo * 0.55 + rays * 0.42) * fade;
  if (shape <= 0.004) discard;

  vec3 tinted = mix(instTint, vec3(1.0), clamp(core * 0.55 * hitHeat(uProgress), 0.0, 0.6));
  vec3 lit = tinted * (shape * uGain);
  outColor = lightOut(lit, uOutputSrgb);
}`;

// ── 2) Vertical 3D Volumetric Light Pillar Fragment Shader ──────────────────────

export const PILLAR_FRAGMENT = `precision highp float;
in vec2 vUv;
in vec3 vViewNormal;
uniform sampler2D uFlowTex;
uniform sampler2D uNoiseTex;
uniform vec3 uColor;
uniform float uProgress;
uniform float uTime;
uniform float uGain;
uniform float uOutputSrgb;
out vec4 outColor;
${SCREEN_LIGHT_GLSL}${HIT_HEAT_GLSL}
void main() {
  // vUv.y: 0 = base on judge line, 1 = top of 3D light column
  float h = vUv.y;
  // Hollow glowing tube Fresnel: crisp plasma rims along edges, translucent center so oncoming notes stay high-contrast!
  float ndotv = abs(vViewNormal.z);
  float fresnel = mix(0.10, 1.0, pow(1.0 - ndotv, 1.85));

  vec2 flowUv = vec2(vUv.x * 2.0, h * 1.15 - uTime * 2.4 - uProgress * 0.9);
  vec3 flowSample = texture(uFlowTex, flowUv).rgb;
  vec2 warp = (flowSample.rg - 0.5) * 0.14;
  vec3 noiseSample = texture(uNoiseTex, vec2(vUv.x * 2.5, h * 1.4 - uTime * 3.1) + warp).rgb;

  // Tight base ignition hugging the judge line with smooth vertical rolloff so oncoming notes stay crisp
  float baseIgnition = exp(-h * 6.4) * 1.15;
  float verticalEnv = smoothstep(0.0, 0.04, h) * pow(1.0 - h, 1.72);
  float ribbons = (0.45 + 0.72 * flowSample.b) * (0.62 + 0.52 * noiseSample.g);
  float timeFade = smoothstep(0.0, 0.08, uProgress) * pow(1.0 - uProgress, 1.8);

  float energy = (verticalEnv * ribbons * fresnel + baseIgnition * (0.55 + 0.45 * fresnel)) * timeFade;
  if (energy <= 0.004) discard;

  float hotCore = clamp(baseIgnition * 0.55 + pow(1.0 - ndotv, 2.5) * 0.3, 0.0, 0.75);
  vec3 col = mix(uColor, vec3(1.0), hotCore * hitHeat(uProgress));
  vec3 lit = col * (energy * uGain);
  outColor = lightOut(lit, uOutputSrgb);
}`;

// ── 3) Anamorphic Horizontal Optical Lens Flare Fragment Shader ─────────────────

export const FLARE_FRAGMENT = `precision highp float;
in vec2 vUv;
uniform sampler2D uFlareTex;
uniform vec3 uColor;
uniform float uProgress;
uniform float uGain;
uniform float uOutputSrgb;
out vec4 outColor;
${SCREEN_LIGHT_GLSL}${HIT_HEAT_GLSL}
void main() {
  // Subtle optical prismatic dispersion along the outer anamorphic blade tips
  float edge = abs(vUv.x - 0.5) * 2.0;
  float disp = 0.018 * edge;
  float rCh = texture(uFlareTex, vec2(clamp(vUv.x + disp, 0.0, 1.0), vUv.y)).r;
  float gCh = texture(uFlareTex, vUv).g;
  float bCh = texture(uFlareTex, vec2(clamp(vUv.x - disp, 0.0, 1.0), vUv.y)).b;
  vec3 flare = pow(max(vec3(rCh, gCh, bCh), vec3(0.0)), vec3(0.84));
  float lum = max(flare.r, max(flare.g, flare.b));
  if (lum <= 0.004) discard;

  // Snappy flash-in, fast exponential decay
  float fade = smoothstep(0.0, 0.05, uProgress) * pow(1.0 - uProgress, 1.75);
  vec3 tinted = mix(uColor, vec3(1.0), clamp(lum * 0.62 * hitHeat(uProgress), 0.0, 0.6)) * flare;
  vec3 lit = tinted * (fade * uGain);
  // Its ends lie on the judge line of the next lanes and only add to it: covering it, they would darken the line.
  outColor = lightOut(lit, uOutputSrgb, ${LIGHT_COVER.toFixed(2)} * (1.0 - smoothstep(0.2, 0.55, edge)));
}`;

interface ShockSlot {
  lane: number;
  sceneMesh: THREE.Mesh;
  bloomMesh: THREE.Mesh;
  sceneMat: THREE.RawShaderMaterial;
  bloomMat: THREE.RawShaderMaterial;
  startMs: number;
  durMs: number;
  x: number;
  z: number;
  maxRadius: number;
  baseGain: number;
  share: number;
  heat: number;
  isMiss: boolean;
  active: boolean;
}

interface PillarSlot {
  lane: number;
  sceneMesh: THREE.Mesh;
  bloomMesh: THREE.Mesh;
  sceneMat: THREE.RawShaderMaterial;
  bloomMat: THREE.RawShaderMaterial;
  startMs: number;
  durMs: number;
  x: number;
  z: number;
  width: number;
  maxHeight: number;
  baseGain: number;
  share: number;
  heat: number;
  active: boolean;
}

interface FlareSlot {
  lane: number;
  sceneMesh: THREE.Mesh;
  bloomMesh: THREE.Mesh;
  sceneMat: THREE.RawShaderMaterial;
  bloomMat: THREE.RawShaderMaterial;
  startMs: number;
  durMs: number;
  x: number;
  z: number;
  maxWidth: number;
  /** As wide as it is in a chord. */
  chordWidth: number;
  height: number;
  baseGain: number;
  share: number;
  heat: number;
  active: boolean;
}

export interface HitVfxOptions {
  reducedFlash: boolean;
  sizeScale: number;
  enabled: boolean;
}

const SHOCK_POOL = 24;
const PILLAR_POOL = 20;
const FLARE_POOL = 24;

export class HitVfxSystem {
  readonly sparks = new SparkField();
  private readonly chords = new ChordTracker();
  private readonly shockGeo: THREE.PlaneGeometry;
  private readonly pillarGeo: THREE.CylinderGeometry;
  private readonly flareGeo: THREE.PlaneGeometry;
  private readonly shocks: ShockSlot[] = [];
  private readonly pillars: PillarSlot[] = [];
  private readonly flares: FlareSlot[] = [];
  private readonly reducedFlash: boolean;
  private readonly sizeScale: number;
  private readonly enabled: boolean;
  private readonly colorScratch = new THREE.Color();
  private readonly accentScratch = new THREE.Color();

  private shockCursor = 0;
  private pillarCursor = 0;
  private flareCursor = 0;
  private bridge: FlareSlot | null = null;

  /** Telemetry counters for E2E & unit verification. */
  lastGrade: HitGrade | '' = '';
  lastInstrument: InstrumentVoice = 'default';
  lastChordCount = 0;
  activePillars = 0;
  activeShockwaves = 0;
  activeFlares = 0;

  constructor(
    scene: THREE.Scene,
    bloomScene: THREE.Scene,
    textures: VfxTextureSet,
    options: HitVfxOptions,
  ) {
    this.reducedFlash = options.reducedFlash;
    this.sizeScale = options.sizeScale;
    this.enabled = options.enabled;

    scene.add(this.sparks.sceneMesh);
    bloomScene.add(this.sparks.bloomMesh);

    this.shockGeo = new THREE.PlaneGeometry(1, 1);
    this.shockGeo.rotateX(-Math.PI / 2);

    // Open-ended tapered 8-sided vertical light cylinder resting at y = 0, extending up to y = 1
    this.pillarGeo = new THREE.CylinderGeometry(0.36, 0.5, 1, 8, 1, true);
    this.pillarGeo.translate(0, 0.5, 0);

    // Angled horizontal optical blade facing the SDVX/FLAT/LOW camera cleanly
    this.flareGeo = new THREE.PlaneGeometry(1, 1);

    const makeMat = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>, doubleSide = false) =>
      new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: MESH_VERTEX,
        fragmentShader,
        uniforms,
        transparent: true,
        ...LIGHT_OVER,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
        side: doubleSide ? THREE.DoubleSide : THREE.FrontSide,
      });

    for (let i = 0; i < SHOCK_POOL; i++) {
      const sMat = makeMat(SHOCKWAVE_FRAGMENT, {
        uRingTex: { value: textures.ring },
        uNoiseTex: { value: textures.noise },
        uColor: { value: new THREE.Color(0x37e2ff) }, uHeat: { value: 1 },
        uProgress: { value: 0 },
        uGain: { value: 1 },
        uMiss: { value: 0 },
        uInstMode: { value: 0 },
        uOutputSrgb: { value: 1 },
      });
      const bMat = makeMat(SHOCKWAVE_FRAGMENT, {
        uRingTex: { value: textures.ring },
        uNoiseTex: { value: textures.noise },
        uColor: { value: new THREE.Color(0x37e2ff) }, uHeat: { value: 1 },
        uProgress: { value: 0 },
        uGain: { value: 1 },
        uMiss: { value: 0 },
        uInstMode: { value: 0 },
        uOutputSrgb: { value: 0 },
      });
      const sMesh = new THREE.Mesh(this.shockGeo, sMat);
      sMesh.renderOrder = 2.8; // Under falling notes (renderOrder 4) so notes remain 100% crisp
      sMesh.visible = false;
      const bMesh = new THREE.Mesh(this.shockGeo, bMat);
      bMesh.visible = false;
      scene.add(sMesh);
      bloomScene.add(bMesh);
      this.shocks.push({
        lane: -1,
        sceneMesh: sMesh,
        bloomMesh: bMesh,
        sceneMat: sMat,
        bloomMat: bMat,
        startMs: 0,
        durMs: 1,
        x: 0,
        z: 0,
        maxRadius: 1,
        baseGain: 1,
        share: 1,
        heat: 1,
        isMiss: false,
        active: false,
      });
    }

    for (let i = 0; i < PILLAR_POOL; i++) {
      const sMat = makeMat(
        PILLAR_FRAGMENT,
        {
          uFlowTex: { value: textures.flow },
          uNoiseTex: { value: textures.noise },
          uColor: { value: new THREE.Color(0x37e2ff) }, uHeat: { value: 1 },
          uProgress: { value: 0 },
          uTime: { value: 0 },
          uGain: { value: 0.4 },
          uOutputSrgb: { value: 1 },
        },
        true,
      );
      const bMat = makeMat(
        PILLAR_FRAGMENT,
        {
          uFlowTex: { value: textures.flow },
          uNoiseTex: { value: textures.noise },
          uColor: { value: new THREE.Color(0x37e2ff) }, uHeat: { value: 1 },
          uProgress: { value: 0 },
          uTime: { value: 0 },
          uGain: { value: 0.6 },
          uOutputSrgb: { value: 0 },
        },
        true,
      );
      const sMesh = new THREE.Mesh(this.pillarGeo, sMat);
      // Strictly under falling notes (renderOrder 4) and SUDDEN+/HIDDEN+ covers (9) so oncoming notes stay crisp
      sMesh.renderOrder = 2.95;
      sMesh.visible = false;
      const bMesh = new THREE.Mesh(this.pillarGeo, bMat);
      bMesh.visible = false;
      scene.add(sMesh);
      bloomScene.add(bMesh);
      this.pillars.push({
        lane: -1,
        sceneMesh: sMesh,
        bloomMesh: bMesh,
        sceneMat: sMat,
        bloomMat: bMat,
        startMs: 0,
        durMs: 1,
        x: 0,
        z: 0,
        width: 1,
        maxHeight: 2,
        baseGain: 0.4,
        share: 1,
        heat: 1,
        active: false,
      });
    }

    for (let i = 0; i < FLARE_POOL; i++) {
      const sMat = makeMat(
        FLARE_FRAGMENT,
        {
          uFlareTex: { value: textures.flare },
          uColor: { value: new THREE.Color(0x37e2ff) }, uHeat: { value: 1 },
          uProgress: { value: 0 },
          uGain: { value: 1 },
          uOutputSrgb: { value: 1 },
        },
        true,
      );
      const bMat = makeMat(
        FLARE_FRAGMENT,
        {
          uFlareTex: { value: textures.flare },
          uColor: { value: new THREE.Color(0x37e2ff) }, uHeat: { value: 1 },
          uProgress: { value: 0 },
          uGain: { value: 1 },
          uOutputSrgb: { value: 0 },
        },
        true,
      );
      const sMesh = new THREE.Mesh(this.flareGeo, sMat);
      sMesh.renderOrder = 10.6;
      sMesh.visible = false;
      const bMesh = new THREE.Mesh(this.flareGeo, bMat);
      bMesh.visible = false;
      scene.add(sMesh);
      bloomScene.add(bMesh);
      this.flares.push({
        lane: -1,
        sceneMesh: sMesh,
        bloomMesh: bMesh,
        sceneMat: sMat,
        bloomMat: bMat,
        startMs: 0,
        durMs: 1,
        x: 0,
        z: 0,
        maxWidth: 4,
        chordWidth: 4,
        height: 0.5,
        baseGain: 1,
        share: 1,
        heat: 1,
        active: false,
      });
    }
  }

  /**
   * Triggers 3D volumetric hit feedback differentiated by judgement tier, chord size, and musical instrument voice.
   * Returns `{ grade, chordCount, rippleStrength, tint, instrument }` so JudgeRippleFx & rails stay synchronized.
   */
  trigger(
    lane: number,
    laneX: number,
    laneWidth: number,
    trackWidth: number,
    judgeZ: number,
    color: number,
    grade: HitGrade,
    perfNow: number,
    lowQuality: boolean,
    instrument: InstrumentVoice = 'default',
  ): { grade: HitGrade; chordCount: number; rippleStrength: number; tint: number; instrument: InstrumentVoice } {
    const profile = GRADE_VFX_PROFILES[grade];
    const mod = grade === 'miss' ? INSTRUMENT_VFX_MODS.default : INSTRUMENT_VFX_MODS[instrument];
    let tint = grade === 'miss' ? MISS_COLOR : color;
    if (grade !== 'miss' && mod.accentMix > 0) {
      this.colorScratch.setHex(color);
      this.accentScratch.setHex(mod.accentHex);
      this.colorScratch.lerp(this.accentScratch, mod.accentMix);
      tint = this.colorScratch.getHex();
    }
    if (!this.enabled) return { grade, chordCount: 1, rippleStrength: 0, tint, instrument: mod.voice };

    const chord = grade === 'miss' ? { count: 1, minX: laneX, maxX: laneX, centerX: laneX, span: 0 } : this.chords.record(lane, laneX, perfNow);
    const sz = this.sizeScale;

    this.lastGrade = grade;
    this.lastInstrument = mod.voice;
    this.lastChordCount = chord.count;

    // 1) 3D Floor Shockwave Ring (expands UNDER falling notes; compact & calm under reducedFlash)
    const shockScale = this.reducedFlash ? 0.68 : 1.0;
    const shockGain = profile.shockGain * mod.shockGainMul * (this.reducedFlash ? 0.26 : 1.0);
    const shockDur = Math.round(profile.shockMs * mod.shockMsMul * (this.reducedFlash ? 0.8 : 1.0));
    this.spawnShock(
      lane,
      laneX,
      judgeZ,
      laneWidth * profile.shockRadius * mod.shockRadiusMul * sz * shockScale,
      shockDur,
      tint,
      shockGain,
      grade === 'miss',
      mod.shaderMode,
      profile.heat,
      perfNow,
    );

    // 2) Vertical 3D Volumetric Light Pillar (MAX 100% / MAX 90% only; disabled under reducedFlash for WCAG 2.3.1 margin)
    if (profile.pillarHeight > 0 && !this.reducedFlash) {
      const pHeight = profile.pillarHeight * mod.pillarHeightMul * sz * (chord.count >= 2 ? 1.08 : 1);
      const pDur = Math.round(profile.pillarMs * mod.pillarMsMul);
      this.spawnPillar(lane, laneX, judgeZ, laneWidth * 0.9 * Math.min(sz, 1.12), pHeight, pDur, tint, profile.pillarGain, profile.heat, perfNow);
    }

    // 3) Anamorphic Horizontal Lens Flare (clamped to track width; disabled under reducedFlash for WCAG 2.3.1 margin)
    if (profile.flareWidth > 0 && !this.reducedFlash) {
      const maxSingleW = Math.min(trackWidth * 1.12, laneWidth * profile.flareWidth * mod.flareWidthMul) * sz;
      const chordW = Math.min(maxSingleW, laneWidth * CHORD_FLARE_LANES * sz);
      this.spawnFlare(lane, laneX, judgeZ, maxSingleW, chordW, profile.flareHeight * mod.flareHeightMul * sz, profile.flareMs, tint, profile.flareGain, profile.heat, perfNow);
      if (chord.count >= 2) {
        // Track-framed synchronized chord bridge flare spanning across all simultaneously struck lanes
        const bridgeW = Math.min(trackWidth * 1.16, chord.span + laneWidth * 1.8) * sz;
        const bridge = this.bridge;
        if (bridge?.active && perfNow - bridge.startMs <= CHORD_WINDOW_MS) {
          // Extend the existing bridge without stacking or restarting the flash.
          bridge.x = chord.centerX;
          bridge.maxWidth = bridgeW;
        } else this.bridge = this.spawnFlare(
          -1,
          chord.centerX,
          judgeZ,
          bridgeW,
          bridgeW,
          profile.flareHeight * 1.12 * sz,
          Math.round(profile.flareMs * 1.1),
          grade === 'max100' ? BRIDGE_COLOR : tint,
          chord.count >= 3 ? 0.9 : 0.79,
          profile.heat,
          perfNow,
        );
      }
    }
    if (chord.count >= 2) this.shareChord(chordShare(chord.count), perfNow);

    // 4) GPU Instanced 3D Velocity-Stretched Sparks (1,024 pool)
    const qualityMult = lowQuality ? 0.5 : 1.0;
    const sparkMult = (this.reducedFlash ? 0.25 : 1.0) * qualityMult * (chord.count >= 2 ? 1.12 : 1.0);
    const sparkCount = Math.max(2, Math.round(profile.sparkCount * sparkMult));
    this.sparks.emitBurst({
      x: laneX,
      y: 0.09,
      z: judgeZ,
      count: sparkCount,
      color: tint,
      coreMix: profile.coreMix,
      speedMin: profile.sparkSpeedMin * mod.sparkSpeedMul * (chord.count >= 2 ? 1.08 : 1),
      speedMax: profile.sparkSpeedMax * mod.sparkSpeedMul * (chord.count >= 2 ? 1.12 : 1),
      upBias: profile.sparkUpBias * mod.sparkUpBiasMul,
      spreadX: laneWidth * 0.72,
      lifeMin: profile.sparkLifeMin * mod.sparkLifeMul,
      lifeMax: profile.sparkLifeMax * mod.sparkLifeMul,
      size: profile.sparkSize * mod.sparkSizeMul * sz * (this.reducedFlash ? 0.72 : 1),
      gravity: profile.sparkGravity * mod.sparkGravityMul,
      nowSec: perfNow / 1000,
    });

    return {
      grade,
      chordCount: chord.count,
      rippleStrength: profile.rippleStrength * (this.reducedFlash ? 0.22 : 1),
      tint,
      instrument: mod.voice,
    };
  }

  /** Every hit of the chord struck now, the first of them too, at its `share` of a single one's light and heat. */
  private shareChord(share: number, perfNow: number): void {
    for (const s of this.shocks) if (s.active && !s.isMiss && perfNow - s.startMs <= CHORD_WINDOW_MS) s.share = share;
    for (const p of this.pillars) if (p.active && perfNow - p.startMs <= CHORD_WINDOW_MS) p.share = share;
    for (const f of this.flares) {
      if (!f.active || f.lane < 0 || perfNow - f.startMs > CHORD_WINDOW_MS) continue;
      f.share = share;
      f.maxWidth = f.chordWidth;
    }
  }

  /** Subtle spark & micro-ring pulse on held long-note combo ticks. */
  triggerHoldTick(laneX: number, laneWidth: number, judgeZ: number, color: number, perfNow: number, lowQuality: boolean): void {
    if (!this.enabled || this.reducedFlash) return;
    this.sparks.emitBurst({
      x: laneX,
      y: 0.05,
      z: judgeZ,
      count: lowQuality ? 3 : 6,
      color,
      coreMix: 0.42,
      speedMin: 4.5,
      speedMax: 10.5,
      upBias: 6.5,
      spreadX: laneWidth * 0.65,
      lifeMin: 0.14,
      lifeMax: 0.28,
      size: 0.03 * this.sizeScale,
      gravity: 14.5,
      nowSec: perfNow / 1000,
    });
  }

  private spawnShock(
    lane: number,
    x: number,
    z: number,
    maxRadius: number,
    durMs: number,
    color: number,
    gain: number,
    isMiss: boolean,
    instMode: number,
    heat: number,
    perfNow: number,
  ): void {
    const s = this.shocks[this.shockCursor];
    this.shockCursor = (this.shockCursor + 1) % this.shocks.length;
    s.startMs = perfNow;
    s.durMs = durMs;
    s.x = x;
    s.z = z;
    s.maxRadius = maxRadius;
    s.lane = lane;
    s.baseGain = gain;
    s.share = 1;
    s.heat = heat;
    s.isMiss = isMiss;
    s.active = true;
    this.colorScratch.setHex(color);
    s.sceneMat.uniforms.uColor.value.copy(this.colorScratch);
    s.bloomMat.uniforms.uColor.value.copy(this.colorScratch);
    s.sceneMat.uniforms.uMiss.value = isMiss ? 1 : 0;
    s.bloomMat.uniforms.uMiss.value = isMiss ? 1 : 0;
    s.sceneMat.uniforms.uInstMode.value = instMode;
    s.bloomMat.uniforms.uInstMode.value = instMode;
  }

  private spawnPillar(lane: number, x: number, z: number, width: number, maxHeight: number, durMs: number, color: number, gain: number, heat: number, perfNow: number): void {
    const p = this.pillars[this.pillarCursor];
    this.pillarCursor = (this.pillarCursor + 1) % this.pillars.length;
    p.startMs = perfNow;
    p.durMs = durMs;
    p.x = x;
    p.z = z;
    p.width = width;
    p.maxHeight = maxHeight;
    p.lane = lane;
    p.baseGain = gain;
    p.share = 1;
    p.heat = heat;
    p.active = true;
    this.colorScratch.setHex(color);
    p.sceneMat.uniforms.uColor.value.copy(this.colorScratch);
    p.bloomMat.uniforms.uColor.value.copy(this.colorScratch);
  }

  private spawnFlare(lane: number, x: number, z: number, maxWidth: number, chordWidth: number, height: number, durMs: number, color: number, gain: number, heat: number, perfNow: number): FlareSlot {
    const f = this.flares[this.flareCursor];
    if (this.bridge === f) this.bridge = null;
    this.flareCursor = (this.flareCursor + 1) % this.flares.length;
    f.startMs = perfNow;
    f.durMs = durMs;
    f.x = x;
    f.z = z;
    f.maxWidth = maxWidth;
    f.chordWidth = chordWidth;
    f.height = height;
    f.lane = lane;
    f.baseGain = gain;
    f.share = 1;
    f.heat = heat;
    f.active = true;
    this.colorScratch.setHex(color);
    f.sceneMat.uniforms.uColor.value.copy(this.colorScratch);
    f.bloomMat.uniforms.uColor.value.copy(this.colorScratch);
    return f;
  }

  /** Updates all active 3D hit VFX pools and the GPU Instanced spark field for this frame. */
  update(
    perfNow: number,
    aspect: number,
    stretch: number,
    camera: THREE.Camera,
    hdrActive: boolean,
    emissiveScale: number,
    mask?: ImpactMask,
  ): void {
    const nowSec = perfNow / 1000;
    // In reducedFlash mode, suppress Phase 2 additive HDR bloom to keep WCAG 2.3.1 10-degree flash area low
    const bloomMult = hdrActive && !this.reducedFlash ? emissiveScale : 0;

    let shCount = 0;
    for (const s of this.shocks) {
      if (!s.active) continue;
      const p = (perfNow - s.startMs) / s.durMs;
      if (p < 0 || p >= 1) {
        s.active = false;
        s.sceneMesh.visible = false;
        s.bloomMesh.visible = false;
        continue;
      }
      shCount++;
      const readPressure = mask?.impact[s.lane] ?? 0;
      // Snappy OutQuart expansion; Z-foreshortened (0.60x) so ground shockwaves hug judge line and keep 40ms oncoming notes clear
      const ease = s.isMiss ? 0.55 + 0.45 * (1 - (1 - p) ** 2) : 0.24 + 0.76 * (1 - (1 - p) ** 4);
      const diam = s.maxRadius * ease * (1 - 0.24 * readPressure);
      const depth = diam * stretch * 0.6;
      s.sceneMesh.position.set(s.x, 0.022, s.z);
      s.sceneMesh.scale.set(diam, 1, depth);
      s.sceneMesh.visible = true;
      s.sceneMat.uniforms.uProgress.value = p;
      s.sceneMat.uniforms.uGain.value = s.baseGain * s.share * (0.9 - 0.42 * readPressure);
      s.sceneMat.uniforms.uHeat.value = s.bloomMat.uniforms.uHeat.value = s.heat * s.share;

      s.bloomMesh.position.copy(s.sceneMesh.position);
      s.bloomMesh.scale.copy(s.sceneMesh.scale);
      s.bloomMesh.visible = bloomMult > 0.005;
      s.bloomMat.uniforms.uProgress.value = p;
      s.bloomMat.uniforms.uGain.value = s.baseGain * s.share * (0.68 - 0.60 * readPressure) * bloomMult;
    }

    let pCount = 0;
    for (const pSlot of this.pillars) {
      if (!pSlot.active) continue;
      const p = (perfNow - pSlot.startMs) / pSlot.durMs;
      if (p < 0 || p >= 1) {
        pSlot.active = false;
        pSlot.sceneMesh.visible = false;
        pSlot.bloomMesh.visible = false;
        continue;
      }
      pCount++;
      const readPressure = mask?.impact[pSlot.lane] ?? 0;
      // Shoots upward fast on impact, narrows gracefully as it dissolves
      const rise = 0.25 + 0.75 * (1 - (1 - p) ** 3);
      const shrink = 1 - 0.35 * p;
      const w = pSlot.width * shrink;
      const h = pSlot.maxHeight * rise;
      pSlot.sceneMesh.position.set(pSlot.x, 0.02, pSlot.z);
      pSlot.sceneMesh.scale.set(w, h, w);
      pSlot.sceneMesh.visible = true;
      pSlot.sceneMat.uniforms.uProgress.value = p;
      pSlot.sceneMat.uniforms.uTime.value = nowSec;
      pSlot.sceneMat.uniforms.uGain.value = pSlot.baseGain * pSlot.share * (1 - 0.91 * readPressure);
      pSlot.sceneMat.uniforms.uHeat.value = pSlot.bloomMat.uniforms.uHeat.value = pSlot.heat * pSlot.share;

      pSlot.bloomMesh.position.copy(pSlot.sceneMesh.position);
      pSlot.bloomMesh.scale.copy(pSlot.sceneMesh.scale);
      pSlot.bloomMesh.visible = bloomMult > 0.005;
      pSlot.bloomMat.uniforms.uProgress.value = p;
      pSlot.bloomMat.uniforms.uTime.value = nowSec;
      pSlot.bloomMat.uniforms.uGain.value = pSlot.baseGain * pSlot.share * (0.55 - 0.54 * readPressure) * bloomMult;
    }

    let fCount = 0;
    for (const f of this.flares) {
      if (!f.active) continue;
      const p = (perfNow - f.startMs) / f.durMs;
      if (p < 0 || p >= 1) {
        f.active = false;
        f.sceneMesh.visible = false;
        f.bloomMesh.visible = false;
        continue;
      }
      fCount++;
      const readPressure = (f.lane < 0 ? mask?.bridge(f.x, f.maxWidth) : mask?.impact[f.lane]) ?? 0;
      const expandX = 0.78 + 0.22 * (1 - (1 - p) ** 3);
      const squeezeY = 1 - 0.42 * p;
      f.sceneMesh.position.set(f.x, 0.075, f.z);
      f.sceneMesh.quaternion.copy(camera.quaternion);
      f.sceneMesh.scale.set(f.maxWidth * expandX, f.height * squeezeY, 1);
      f.sceneMesh.visible = true;
      f.sceneMat.uniforms.uProgress.value = p;
      f.sceneMat.uniforms.uGain.value = f.baseGain * f.share * (0.92 - 0.36 * readPressure);
      f.sceneMat.uniforms.uHeat.value = f.bloomMat.uniforms.uHeat.value = f.heat * f.share;

      f.bloomMesh.position.copy(f.sceneMesh.position);
      f.bloomMesh.quaternion.copy(f.sceneMesh.quaternion);
      f.bloomMesh.scale.copy(f.sceneMesh.scale);
      f.bloomMesh.visible = bloomMult > 0.005;
      f.bloomMat.uniforms.uProgress.value = p;
      f.bloomMat.uniforms.uGain.value = f.baseGain * f.share * (1.1 - 0.55 * readPressure) * bloomMult;
    }

    this.activeShockwaves = shCount;
    this.activePillars = pCount;
    this.activeFlares = fCount;

    const sparkSceneGain = this.reducedFlash ? 0.42 : 1.0;
    const sparkBloomGain = bloomMult * 0.65;
    this.sparks.update(nowSec, aspect, this.sizeScale, sparkSceneGain, sparkBloomGain, mask?.zones);
  }

  /** Resets all active 3D hit VFX & sparks on song restart. */
  reset(): void {
    this.chords.reset();
    this.bridge = null;
    this.sparks.reset();
    for (const s of this.shocks) {
      s.active = false;
      s.sceneMesh.visible = false;
      s.bloomMesh.visible = false;
    }
    for (const p of this.pillars) {
      p.active = false;
      p.sceneMesh.visible = false;
      p.bloomMesh.visible = false;
    }
    for (const f of this.flares) {
      f.active = false;
      f.sceneMesh.visible = false;
      f.bloomMesh.visible = false;
    }
    this.activeShockwaves = 0;
    this.activePillars = 0;
    this.activeFlares = 0;
    this.lastGrade = '';
    this.lastInstrument = 'default';
    this.lastChordCount = 0;
  }

  dispose(): void {
    this.sparks.sceneMesh.removeFromParent();
    this.sparks.bloomMesh.removeFromParent();
    this.sparks.dispose();
    this.shockGeo.dispose();
    this.pillarGeo.dispose();
    this.flareGeo.dispose();
    for (const s of this.shocks) {
      s.sceneMesh.removeFromParent();
      s.bloomMesh.removeFromParent();
      s.sceneMat.dispose();
      s.bloomMat.dispose();
    }
    for (const p of this.pillars) {
      p.sceneMesh.removeFromParent();
      p.bloomMesh.removeFromParent();
      p.sceneMat.dispose();
      p.bloomMat.dispose();
    }
    for (const f of this.flares) {
      f.sceneMesh.removeFromParent();
      f.bloomMesh.removeFromParent();
      f.sceneMat.dispose();
      f.bloomMat.dispose();
    }
  }
}
