import * as THREE from 'three';
import type { EmblemTextureSet } from './emblemTextures';
import type { FxQuality } from './postFx';
import type { StageFrame } from './stageFx';
import type { VfxTextureSet } from './vfxTextures';

/**
 * Phase 5 Commercial Arcade 3D Cinematics Engine (`CinematicFx3D`).
 *
 * Powers four commercial rhythm-game spectacle layers strictly respecting SDR note readability,
 * judge-line stability, WCAG 2.3.1 photosensitivity limits, `reducedFlash`, and `still`:
 *   1. Combo Milestone Outer Light Bursts (50 / 100 / 200 / 500 / 1000+): twin outer-flank 3D chevron
 *      wing waves + outer `emblem_milestone` crests strictly behind `trackOccluder` (`renderOrder = -1.1`).
 *   2. FEVER Activation 3D Outer Shockwave & x2..x5 Persistent Holographic Stage Crests (`emblem_fever`).
 *   3. Intro Power-Up Convergence Halo & Clear / Full Combo / ALL PERFECT 3D Ceremonial Finale
 *      (`emblem_clear` + ascending celebratory 3D embers).
 *   4. TRACK CRASH 3D Shatter Finale: 64 GPU-instanced tumbling obsidian-crystal track shards +
 *      48 short-circuit electrical sparks + fractured `emblem_crash` horizon emblem.
 *
 * Idle frames hide every group (`visible = false`, 0 draw calls) for bit-exact 0/255 SDR preservation.
 */

export const COMBO_MILESTONES = [50, 100, 200, 500, 1000] as const;
export type MilestoneTier = 1 | 2 | 3 | 4 | 5;
export type FeverStageTier = 0 | 1 | 2 | 3 | 4;
export type EndingCinematicKind = 'none' | 'clear' | 'hard' | 'maxcombo' | 'perfect' | 'failed' | 'crashed';

export interface EndingCinematicState {
  kind: EndingCinematicKind;
  /** Real elapsed ms since ending began. */
  elapsedMs: number;
}

export interface CinematicFxStats {
  active: boolean;
  milestoneActive: boolean;
  milestoneTier: number;
  feverShockActive: boolean;
  feverTier: FeverStageTier;
  introActive: boolean;
  endingKind: EndingCinematicKind;
  shatterActive: boolean;
  shardCount: number;
  emberCount: number;
}

/** WCAG red-safe (R/(R+G+B) <= 0.62) milestone color pairs [primary, secondary]. */
export const MILESTONE_PALETTE: Readonly<Record<MilestoneTier, readonly [number, number]>> = {
  1: [0x37e2ff, 0x2a7fff], // 50: Electric Cyan
  2: [0xffd452, 0x37e2ff], // 100: Champagne Gold + Cyan
  3: [0xc066ff, 0x37e2ff], // 200: Prism Violet + Cyan
  4: [0xff5cb8, 0xffd452], // 500: Solar Magenta + Gold
  5: [0xe8fcff, 0xffd86b], // 1000+: Iridescent Diamond-Gold
};

export interface FeverStageSpec {
  readonly label: string;
  readonly primaryHex: number;
  readonly secondaryHex: number;
  readonly accentHex: number;
  /** Additional warp beam speed multiplier (additive on top of base). */
  readonly warpBoost: number;
  /** Additional laser/spotlight harmonic lift (WCAG-bounded). */
  readonly stageLift: number;
  /** Emblem wing crest scale multiplier. */
  readonly crestScale: number;
}

/** Multi-stage FEVER x2..x5 3D arena evolution specs (all WCAG red-safe, R/(R+G+B) <= 0.62). */
export const FEVER_STAGE_SPECS: Readonly<Record<FeverStageTier, FeverStageSpec>> = {
  0: { label: '', primaryHex: 0x37e2ff, secondaryHex: 0x7a5cff, accentHex: 0xff3ca6, warpBoost: 0, stageLift: 0, crestScale: 0 },
  1: { label: 'x2', primaryHex: 0x37e2ff, secondaryHex: 0x2a88ff, accentHex: 0x62f5ff, warpBoost: 0.18, stageLift: 0.12, crestScale: 0.92 },
  2: { label: 'x3', primaryHex: 0xa855ff, secondaryHex: 0x37e2ff, accentHex: 0xff62c8, warpBoost: 0.34, stageLift: 0.22, crestScale: 1.02 },
  3: { label: 'x4', primaryHex: 0xffcf48, secondaryHex: 0x37e2ff, accentHex: 0xff70b8, warpBoost: 0.5, stageLift: 0.32, crestScale: 1.12 },
  4: { label: 'x5', primaryHex: 0xeafbff, secondaryHex: 0xffcf48, accentHex: 0xc56bff, warpBoost: 0.66, stageLift: 0.42, crestScale: 1.24 },
};

/**
 * Pure detector returning the highest milestone crossed when moving from `prevCombo` to `nextCombo`
 * (50, 100, 200, 500, 1000, and every +500 beyond 1000). Returns `null` if no boundary was crossed.
 */
export function comboMilestoneReached(prevCombo: number, nextCombo: number): number | null {
  if (!(nextCombo > prevCombo) || nextCombo < 50) return null;
  let hit: number | null = null;
  for (const m of COMBO_MILESTONES) {
    if (prevCombo < m && nextCombo >= m) hit = m;
  }
  if (nextCombo >= 1500) {
    const prevBucket = Math.floor(Math.max(0, prevCombo) / 500);
    const nextBucket = Math.floor(nextCombo / 500);
    if (nextBucket > prevBucket && nextBucket >= 3) hit = nextBucket * 500;
  }
  return hit;
}

export function milestoneTierOf(milestone: number): MilestoneTier {
  if (milestone >= 1000) return 5;
  if (milestone >= 500) return 4;
  if (milestone >= 200) return 3;
  if (milestone >= 100) return 2;
  return 1;
}

export function feverTierOf(active: boolean, multiplier: number): FeverStageTier {
  if (!active) return 0;
  if (multiplier >= 5) return 4;
  if (multiplier === 4) return 3;
  if (multiplier === 3) return 2;
  return 1;
}

const BURST_DURATION_MS = 680;
const BURST_COOLDOWN_MS = 600;
const FEVER_SHOCK_DURATION_MS = 740;
const FEVER_SHOCK_COOLDOWN_MS = 600;
export const SHATTER_SHARD_COUNT = 64;
export const CINEMATIC_EMBER_COUNT = 48;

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
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

/** Outer-flank milestone chevron wing wave (sweeps outward away from the track, zero note overlap). */
export const MILESTONE_WING_FRAGMENT = `precision highp float;
in vec2 vUv;

uniform sampler2D uFlowTex;
uniform vec3 uPrimary;
uniform vec3 uSecondary;
uniform float uProgress;   // 0..1 burst life
uniform float uTime;
uniform float uGain;
uniform float uOutputSrgb;

out vec4 outColor;
${LINEAR_TO_SRGB_GLSL}

void main() {
  if (uGain <= 0.004) discard;
  // vUv.x: 0 = inner outer-rail edge, 1 = far outer arena edge
  float env = smoothstep(0.0, 0.22, uProgress) * pow(max(0.0, 1.0 - uProgress), 1.45);
  float front = 0.20 + uProgress * 0.62;

  // Strict centered elliptical + quad-edge guard hits 0.000 BEFORE every PlaneGeometry boundary (zero square cutoff)
  vec2 ell = (vUv - 0.5) * 2.0;
  float radialMask = smoothstep(0.92, 0.28, length(ell));
  float edgeGuard = smoothstep(0.04, 0.24, vUv.x) * smoothstep(0.96, 0.76, vUv.x)
                  * smoothstep(0.06, 0.26, vUv.y) * smoothstep(0.94, 0.74, vUv.y);
  float mask = radialMask * edgeGuard;
  if (mask <= 0.004) discard;

  // Razor-sleek double-chevron energy arc sweeping outward away from the track
  float chev = abs(vUv.y - 0.5) * 2.0;
  float coreGlow = exp(-pow((vUv.x - front) * 8.5, 2.0)) * exp(-chev * chev * 5.2) * 0.42;
  float blade = exp(-pow((vUv.x - (front - chev * 0.22)) * 11.5, 2.0)) * smoothstep(0.88, 0.12, chev);
  float secondaryBlade = exp(-pow((vUv.x - (front - 0.14 - chev * 0.18)) * 13.0, 2.0)) * smoothstep(0.82, 0.16, chev) * 0.55;
  float flow = 0.78 + 0.32 * texture(uFlowTex, vec2(vUv.x * 1.4 - uProgress * 0.8, vUv.y * 2.2)).b;

  float shape = (coreGlow + blade * 1.25 + secondaryBlade) * flow * mask * env;
  shape = smoothstep(0.025, 0.10, shape) * shape;
  if (shape <= 0.004) discard;

  vec3 col = mix(uPrimary, uSecondary, smoothstep(0.1, 0.85, vUv.x));
  col = mix(col, vec3(1.0), clamp(blade * 0.38, 0.0, 0.46));
  vec3 lit = col * (shape * uGain);
  if (uOutputSrgb > 0.5) {
    vec3 s = linearToSrgb(lit);
    outColor = vec4(s, clamp(max(s.r, max(s.g, s.b)), 0.0, 1.0));
  } else {
    outColor = vec4(lit, 1.0);
  }
}`;

/** Holographic 3D emblem billboard shader (samples Gemini 2K emblem mask + metallic sheen sweep). */
export const EMBLEM_CREST_FRAGMENT = `precision highp float;
in vec2 vUv;

uniform sampler2D uEmblemTex;
uniform sampler2D uRingTex;
uniform vec3 uPrimary;
uniform vec3 uSecondary;
uniform float uTime;
uniform float uGlint;      // -0.4..1.4 diagonal sheen sweep position
uniform float uRingMix;    // optional expanding outer shock ring mix (0..1)
uniform float uGain;
uniform float uOutputSrgb;

out vec4 outColor;
${LINEAR_TO_SRGB_GLSL}

void main() {
  if (uGain <= 0.004) discard;
  vec2 centered = vUv - 0.5;
  float r = length(centered) * 2.0;
  // Strict circular quad boundary mask guarantees zero square PlaneGeometry edges
  float quadClip = smoothstep(0.98, 0.84, r);
  if (quadClip <= 0.004) discard;

  vec4 texel = texture(uEmblemTex, vUv);
  float rawMask = texel.a * texel.r;
  float mask = smoothstep(0.04, 0.14, rawMask) * rawMask;
  float rawRing = uRingMix > 0.005 ? max(0.0, texture(uRingTex, vUv).r - 0.04) * uRingMix * smoothstep(0.94, 0.72, r) : 0.0;
  float ring = smoothstep(0.02, 0.10, rawRing) * rawRing;
  float combined = max(mask, ring * 0.85) * quadClip;
  if (combined <= 0.012) discard;

  // Metallic/holographic diagonal sheen across the emblem silhouette
  float diag = vUv.x * 0.72 + vUv.y * 0.55;
  float sheen = exp(-pow((diag - uGlint) * 7.5, 2.0)) * 0.62;
  float grad = clamp(0.5 + centered.y * 1.2 + 0.12 * sin(uTime * 0.7 + r * 3.0), 0.0, 1.0);
  vec3 col = mix(uPrimary, uSecondary, grad);
  col = mix(col, vec3(1.0), clamp(sheen + mask * 0.18, 0.0, 0.58));

  vec3 lit = col * (combined * (1.0 + sheen * 0.65) * uGain);
  if (uOutputSrgb > 0.5) {
    vec3 s = linearToSrgb(lit);
    outColor = vec4(s, clamp(max(s.r, max(s.g, s.b)), 0.0, 1.0));
  } else {
    outColor = vec4(lit, 1.0);
  }
}`;

/** Hollow expanding FEVER / Intro shockwave ring (strictly hollow inside so center notes stay crystal clear). */
export const SHOCK_HALO_FRAGMENT = `precision highp float;
in vec2 vUv;

uniform sampler2D uRingTex;
uniform vec3 uPrimary;
uniform vec3 uSecondary;
uniform float uProgress;
uniform float uGain;
uniform float uOutputSrgb;

out vec4 outColor;
${LINEAR_TO_SRGB_GLSL}

void main() {
  if (uGain <= 0.004) discard;
  vec2 d = (vUv - 0.5) * 2.0;
  float r = length(d);
  // Strictly hollow center + smooth circular outer clamp & track-corridor cutout (zero square quad edges)
  float hollow = smoothstep(0.34, 0.54, r) * smoothstep(0.96, 0.78, r);
  if (hollow <= 0.004) discard;
  float outsideTrack = smoothstep(0.20, 0.42, abs(vUv.x - 0.5));
  vec3 ringSample = max(vec3(0.0), texture(uRingTex, vUv).rgb - vec3(0.035));
  float env = smoothstep(0.0, 0.22, uProgress) * pow(max(0.0, 1.0 - uProgress), 1.35);
  float rawCrest = (ringSample.r * 1.15 + ringSample.g * 0.35 + ringSample.b * 0.5) * hollow * outsideTrack * env;
  float crest = smoothstep(0.015, 0.06, rawCrest) * rawCrest;
  if (crest <= 0.006) discard;

  vec3 col = mix(uPrimary, uSecondary, smoothstep(0.45, 0.9, r));
  col = mix(col, vec3(1.0), clamp(ringSample.r * 0.35, 0.0, 0.45));
  vec3 lit = col * (crest * uGain);
  if (uOutputSrgb > 0.5) {
    vec3 s = linearToSrgb(lit);
    outColor = vec4(s, clamp(max(s.r, max(s.g, s.b)), 0.0, 1.0));
  } else {
    outColor = vec4(lit, 1.0);
  }
}`;

/** GPU-instanced 3D tumbling crystal/obsidian track-shatter shards for TRACK CRASH (1 draw call). */
export const SHATTER_SHARD_VERTEX = `precision highp float;
in vec3 position;
in vec2 uv;
in vec4 aOrigin;   // xyz = spawn pos on track, w = onset delay (sec)
in vec4 aVel;      // xyz = initial velocity, w = scale
in vec4 aSpin;     // xyz = angular velocity (rad/s), w = seed

uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform float uCrashSec;   // elapsed seconds since track crash began
uniform float uStill;      // 1 = frozen static fracture silhouette

out vec2 vUv;
out float vFade;
out float vSeed;

mat3 rotEuler(vec3 a) {
  vec3 c = cos(a);
  vec3 s = sin(a);
  mat3 rx = mat3(1.0, 0.0, 0.0, 0.0, c.x, -s.x, 0.0, s.x, c.x);
  mat3 ry = mat3(c.y, 0.0, s.y, 0.0, 1.0, 0.0, -s.y, 0.0, c.y);
  mat3 rz = mat3(c.z, -s.z, 0.0, s.z, c.z, 0.0, 0.0, 0.0, 1.0);
  return rz * ry * rx;
}

void main() {
  vUv = uv;
  vSeed = aSpin.w;
  float rawT = uStill > 0.5 ? 0.24 : max(0.0, uCrashSec - aOrigin.w);
  float life = clamp(rawT / 1.35, 0.0, 1.0);
  float live = step(0.001, uCrashSec - aOrigin.w * (1.0 - uStill));
  vFade = live * smoothstep(0.0, 0.05, rawT) * (1.0 - smoothstep(0.68, 1.0, life));

  vec3 local = position * aVel.w;
  vec3 ang = aSpin.xyz * rawT;
  vec3 spun = rotEuler(ang) * local;
  vec3 world = aOrigin.xyz + aVel.xyz * rawT + vec3(0.0, -9.8 * rawT * rawT, 0.0);

  gl_Position = projectionMatrix * modelViewMatrix * vec4(world + spun, 1.0);
}`;

export const SHATTER_SHARD_FRAGMENT = `precision highp float;
in vec2 vUv;
in float vFade;
in float vSeed;

uniform vec3 uEdgeColor;
uniform vec3 uAccentColor;
uniform float uGain;
uniform float uOutputSrgb;
uniform float uBloomPass;

out vec4 outColor;
${LINEAR_TO_SRGB_GLSL}

void main() {
  if (vFade <= 0.004 || uGain <= 0.004) discard;
  // Triangle UV rim distance: dark obsidian core + razor-hot glowing fracture rim
  float edgeDist = min(min(vUv.x, vUv.y), max(0.0, 1.0 - vUv.x - vUv.y));
  float rim = smoothstep(0.18, 0.01, edgeDist);
  vec3 edgeCol = mix(uEdgeColor, uAccentColor, fract(vSeed * 7.31));
  if (uBloomPass > 0.5) {
    vec3 lit = edgeCol * (rim * 1.15 * vFade * uGain);
    if (max(lit.r, max(lit.g, lit.b)) <= 0.005) discard;
    outColor = vec4(lit, 1.0);
    return;
  }
  vec3 core = vec3(0.035, 0.04, 0.075);
  vec3 col = mix(core, edgeCol * (0.95 * uGain), rim);
  vec3 outRgb = uOutputSrgb > 0.5 ? linearToSrgb(col) : col;
  outColor = vec4(outRgb, clamp(vFade * (0.86 + 0.14 * rim), 0.0, 1.0));
}`;

/** GPU-instanced 3D embers/sparks: short-circuit crash sparks (mode=0) or ascending clear/FC/AP celebration embers (mode=1). */
export const CINEMATIC_EMBER_VERTEX = `precision highp float;
in vec3 position;
in vec2 uv;
in vec4 aOrigin;   // xyz = spawn pos, w = phase/delay
in vec4 aVel;      // xyz = velocity, w = size

uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform float uElapsed;
uniform float uMode;     // 0 = crash burst sparks, 1 = ascending celebration embers
uniform float uStill;

out vec2 vUv;
out float vFade;
out float vSeed;

void main() {
  vUv = uv;
  vSeed = aOrigin.w;
  float t;
  vec3 pos;
  vec3 vel;
  if (uMode < 0.5) {
    // Crash sparks: ballistic short-circuit burst directly along the shattering lane seams
    float raw = uStill > 0.5 ? 0.22 : max(0.0, uElapsed - aOrigin.w * 0.45);
    float life = clamp(raw / 0.95, 0.0, 1.0);
    vFade = step(0.001, raw) * (1.0 - smoothstep(0.55, 1.0, life));
    vec3 crashOrigin = vec3(aOrigin.x * 0.42, aOrigin.y, aOrigin.z);
    pos = crashOrigin + aVel.xyz * raw + vec3(0.0, -7.2 * raw * raw, 0.0);
    vel = aVel.xyz + vec3(0.0, -14.4 * raw, 0.0);
  } else {
    // Ascending celebratory embers along outer rails
    float cycle = uStill > 0.5 ? fract(aOrigin.w) : fract(aOrigin.w + uElapsed * 0.58);
    t = cycle;
    vFade = smoothstep(0.0, 0.12, t) * (1.0 - smoothstep(0.72, 1.0, t));
    float sway = sin(t * 6.2831 + aOrigin.w * 19.0) * 0.55;
    pos = vec3(aOrigin.x + sway, 0.15 + t * 9.5, aOrigin.z + aVel.z * t * 0.4);
    vel = vec3(0.0, 6.0, 0.0);
  }
  vec3 dir = normalize(vel + vec3(0.0001, 0.001, 0.0));
  vec3 side = normalize(cross(dir, vec3(0.0, 0.0, 1.0)) + vec3(0.001, 0.0, 0.0));
  float len = aVel.w * (uMode < 0.5 ? 2.6 : 1.7);
  float wid = aVel.w * 0.34;
  vec3 world = pos + side * (position.x * wid) + dir * (position.y * len);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(world, 1.0);
}`;

export const CINEMATIC_EMBER_FRAGMENT = `precision highp float;
in vec2 vUv;
in float vFade;
in float vSeed;

uniform vec3 uPrimary;
uniform vec3 uSecondary;
uniform float uGain;
uniform float uOutputSrgb;

out vec4 outColor;
${LINEAR_TO_SRGB_GLSL}

void main() {
  if (vFade <= 0.004 || uGain <= 0.004) discard;
  vec2 d = (vUv - 0.5) * 2.0;
  float core = exp(-dot(d, d) * 6.0);
  float glow = exp(-dot(d, d) * 2.2) * 0.42;
  float shape = (core + glow) * vFade;
  if (shape <= 0.006) discard;
  vec3 col = mix(uPrimary, uSecondary, fract(vSeed * 5.73));
  col = mix(col, vec3(1.0), clamp(core * 0.55, 0.0, 0.6));
  vec3 lit = col * (shape * uGain);
  if (uOutputSrgb > 0.5) {
    vec3 s = linearToSrgb(lit);
    outColor = vec4(s, clamp(max(s.r, max(s.g, s.b)), 0.0, 1.0));
  } else {
    outColor = vec4(lit, 1.0);
  }
}`;

interface DualPlane {
  sceneMesh: THREE.Mesh;
  bloomMesh: THREE.Mesh;
  sceneMat: THREE.RawShaderMaterial;
  bloomMat: THREE.RawShaderMaterial;
}

function makeMat(
  vertexShader: string,
  fragmentShader: string,
  uniforms: Record<string, THREE.IUniform>,
  additive = true,
): THREE.RawShaderMaterial {
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader,
    fragmentShader,
    uniforms,
    transparent: true,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    depthWrite: false,
    depthTest: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
}

function hash01(i: number, salt: number): number {
  const v = Math.sin((i + 1) * 127.1 + salt * 311.7) * 43758.5453123;
  return v - Math.floor(v);
}

function buildShatterGeometry(halfW: number, trackLength: number): THREE.InstancedBufferGeometry {
  // Angular 3D beveled shard triangle
  const basePos = new Float32Array([
    -0.55, -0.35, 0.0,
     0.65, -0.25, 0.08,
    -0.05,  0.70, -0.06,
  ]);
  const baseUv = new Float32Array([0, 0, 1, 0, 0, 1]);

  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(basePos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(baseUv, 2));

  const origins = new Float32Array(SHATTER_SHARD_COUNT * 4);
  const vels = new Float32Array(SHATTER_SHARD_COUNT * 4);
  const spins = new Float32Array(SHATTER_SHARD_COUNT * 4);

  for (let i = 0; i < SHATTER_SHARD_COUNT; i++) {
    const u = hash01(i, 1);
    const v = hash01(i, 2);
    const x = (u * 2 - 1) * (halfW * 0.95);
    const z = -(v * trackLength * 0.72) + 0.3;
    const delay = 0.02 + v * 0.24;
    origins[i * 4 + 0] = x;
    origins[i * 4 + 1] = 0.06 + hash01(i, 3) * 0.12;
    origins[i * 4 + 2] = z;
    origins[i * 4 + 3] = delay;

    const sidePush = (x >= 0 ? 1 : -1) * (0.8 + hash01(i, 4) * 2.6);
    vels[i * 4 + 0] = sidePush;
    vels[i * 4 + 1] = 1.6 + hash01(i, 5) * 3.8;
    vels[i * 4 + 2] = (hash01(i, 6) - 0.5) * 2.2;
    vels[i * 4 + 3] = 0.34 + hash01(i, 7) * 0.52;

    spins[i * 4 + 0] = (hash01(i, 8) - 0.5) * 9.0;
    spins[i * 4 + 1] = (hash01(i, 9) - 0.5) * 7.5;
    spins[i * 4 + 2] = (hash01(i, 10) - 0.5) * 10.5;
    spins[i * 4 + 3] = hash01(i, 11);
  }

  geo.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(origins, 4));
  geo.setAttribute('aVel', new THREE.InstancedBufferAttribute(vels, 4));
  geo.setAttribute('aSpin', new THREE.InstancedBufferAttribute(spins, 4));
  geo.instanceCount = SHATTER_SHARD_COUNT;
  return geo;
}

function buildEmberGeometry(halfW: number, trackLength: number): THREE.InstancedBufferGeometry {
  const basePos = new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]);
  const baseUv = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(basePos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(baseUv, 2));
  geo.setIndex([0, 1, 2, 0, 2, 3]);

  const origins = new Float32Array(CINEMATIC_EMBER_COUNT * 4);
  const vels = new Float32Array(CINEMATIC_EMBER_COUNT * 4);

  for (let i = 0; i < CINEMATIC_EMBER_COUNT; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const u = hash01(i, 21);
    const v = hash01(i, 22);
    // Placed along the outer rails so celebratory embers never cross the note highway
    const x = side * (halfW + 1.35 + u * 3.8);
    const z = -(2.5 + v * (trackLength * 0.72));
    origins[i * 4 + 0] = x;
    origins[i * 4 + 1] = 0.25 + hash01(i, 23) * 0.4;
    origins[i * 4 + 2] = z;
    origins[i * 4 + 3] = hash01(i, 24);

    vels[i * 4 + 0] = side * (1.2 + hash01(i, 25) * 4.2);
    vels[i * 4 + 1] = 2.8 + hash01(i, 26) * 5.2;
    vels[i * 4 + 2] = (hash01(i, 27) - 0.5) * 3.0;
    vels[i * 4 + 3] = 0.22 + hash01(i, 28) * 0.26;
  }

  geo.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(origins, 4));
  geo.setAttribute('aVel', new THREE.InstancedBufferAttribute(vels, 4));
  geo.instanceCount = CINEMATIC_EMBER_COUNT;
  return geo;
}

export interface CinematicFxOptions {
  trackWidth: number;
  trackLength: number;
  reducedFlash: boolean;
  still: boolean;
}

export class CinematicFx3D {
  readonly sceneGroup = new THREE.Group();
  readonly bloomGroup = new THREE.Group();

  private readonly halfW: number;
  private readonly trackLength: number;
  private readonly emblems: EmblemTextureSet;
  private reducedFlash: boolean;
  private still: boolean;

  private readonly wingGeo: THREE.PlaneGeometry;
  private readonly crestGeo: THREE.PlaneGeometry;
  private readonly haloGeo: THREE.PlaneGeometry;
  private readonly shatterGeo: THREE.InstancedBufferGeometry;
  private readonly emberGeo: THREE.InstancedBufferGeometry;

  private readonly milestoneWings: readonly [DualPlane, DualPlane];
  private readonly outerCrests: readonly [DualPlane, DualPlane];
  private readonly centerCrest: DualPlane;
  private readonly shockHalo: DualPlane;
  private readonly shatterSceneMesh: THREE.Mesh;
  private readonly shatterBloomMesh: THREE.Mesh;
  private readonly shatterSceneMat: THREE.RawShaderMaterial;
  private readonly shatterBloomMat: THREE.RawShaderMaterial;
  private readonly emberSceneMesh: THREE.Mesh;
  private readonly emberBloomMesh: THREE.Mesh;
  private readonly emberSceneMat: THREE.RawShaderMaterial;
  private readonly emberBloomMat: THREE.RawShaderMaterial;

  private milestoneStartMs = -Infinity;
  private milestoneLastTriggerMs = -Infinity;
  private milestoneTier: MilestoneTier = 1;

  private feverShockStartMs = -Infinity;
  private feverShockLastTriggerMs = -Infinity;
  private feverShockTier: FeverStageTier = 1;

  private readonly priColor = new THREE.Color(0x37e2ff);
  private readonly secColor = new THREE.Color(0x7a5cff);

  private lastStats: CinematicFxStats = {
    active: false,
    milestoneActive: false,
    milestoneTier: 0,
    feverShockActive: false,
    feverTier: 0,
    introActive: false,
    endingKind: 'none',
    shatterActive: false,
    shardCount: SHATTER_SHARD_COUNT,
    emberCount: CINEMATIC_EMBER_COUNT,
  };

  constructor(options: CinematicFxOptions, vfx: VfxTextureSet, emblems: EmblemTextureSet) {
    this.halfW = options.trackWidth / 2;
    this.trackLength = options.trackLength;
    this.emblems = emblems;
    this.reducedFlash = options.reducedFlash;
    this.still = options.still;

    this.sceneGroup.visible = false;
    this.bloomGroup.visible = false;

    const makeDual = (
      geo: THREE.BufferGeometry,
      frag: string,
      makeUniforms: (srgb: number) => Record<string, THREE.IUniform>,
      renderOrder: number,
    ): DualPlane => {
      const sceneMat = makeMat(BASIC_VERTEX, frag, makeUniforms(1), true);
      const bloomMat = makeMat(BASIC_VERTEX, frag, makeUniforms(0), true);
      const sceneMesh = new THREE.Mesh(geo, sceneMat);
      const bloomMesh = new THREE.Mesh(geo, bloomMat);
      sceneMesh.renderOrder = renderOrder;
      bloomMesh.renderOrder = renderOrder;
      sceneMesh.frustumCulled = false;
      bloomMesh.frustumCulled = false;
      sceneMesh.visible = false;
      bloomMesh.visible = false;
      this.sceneGroup.add(sceneMesh);
      this.bloomGroup.add(bloomMesh);
      return { sceneMesh, bloomMesh, sceneMat, bloomMat };
    };

    // 1) Twin outer-flank combo milestone wings (strictly outside track highway & fully inside viewport, renderOrder = -1.1)
    this.wingGeo = new THREE.PlaneGeometry(7.6, 4.6);
    const wingL = makeDual(
      this.wingGeo,
      MILESTONE_WING_FRAGMENT,
      (srgb) => ({
        uFlowTex: { value: vfx.flow },
        uPrimary: { value: new THREE.Color(0x37e2ff) },
        uSecondary: { value: new THREE.Color(0x2a7fff) },
        uProgress: { value: 0 },
        uTime: { value: 0 },
        uGain: { value: 0 },
        uOutputSrgb: { value: srgb },
      }),
      -1.1,
    );
    const wingR = makeDual(
      this.wingGeo,
      MILESTONE_WING_FRAGMENT,
      (srgb) => ({
        uFlowTex: { value: vfx.flow },
        uPrimary: { value: new THREE.Color(0x37e2ff) },
        uSecondary: { value: new THREE.Color(0x2a7fff) },
        uProgress: { value: 0 },
        uTime: { value: 0 },
        uGain: { value: 0 },
        uOutputSrgb: { value: srgb },
      }),
      -1.1,
    );
    wingL.sceneMesh.position.set(-(this.halfW + 6.6), 0.75, -18);
    wingL.sceneMesh.rotation.set(-0.22, 0, 0);
    wingL.sceneMesh.scale.x = -1; // Mirror outward to the left
    wingL.bloomMesh.position.copy(wingL.sceneMesh.position);
    wingL.bloomMesh.rotation.copy(wingL.sceneMesh.rotation);
    wingL.bloomMesh.scale.copy(wingL.sceneMesh.scale);

    wingR.sceneMesh.position.set(this.halfW + 6.6, 0.75, -18);
    wingR.sceneMesh.rotation.set(-0.22, 0, 0);
    wingR.bloomMesh.position.copy(wingR.sceneMesh.position);
    wingR.bloomMesh.rotation.copy(wingR.sceneMesh.rotation);
    this.milestoneWings = [wingL, wingR];

    // 2) Twin outer floating holographic emblem crests (FEVER x2..x5 & milestone crests, unclipped in open side sky)
    this.crestGeo = new THREE.PlaneGeometry(4.8, 4.8);
    const makeCrestUniforms = (srgb: number) => ({
      uEmblemTex: { value: emblems.fever },
      uRingTex: { value: vfx.ring },
      uPrimary: { value: new THREE.Color(0x37e2ff) },
      uSecondary: { value: new THREE.Color(0x7a5cff) },
      uTime: { value: 0 },
      uGlint: { value: -0.4 },
      uRingMix: { value: 0 },
      uGain: { value: 0 },
      uOutputSrgb: { value: srgb },
    });
    const crestL = makeDual(this.crestGeo, EMBLEM_CREST_FRAGMENT, makeCrestUniforms, -1.12);
    const crestR = makeDual(this.crestGeo, EMBLEM_CREST_FRAGMENT, makeCrestUniforms, -1.12);
    crestL.sceneMesh.position.set(-(this.halfW + 7.1), 1.05, -18);
    crestL.sceneMesh.rotation.set(-0.28, 0.14, 0);
    crestL.bloomMesh.position.copy(crestL.sceneMesh.position);
    crestL.bloomMesh.rotation.copy(crestL.sceneMesh.rotation);
    crestR.sceneMesh.position.set(this.halfW + 7.1, 1.05, -18);
    crestR.sceneMesh.rotation.set(-0.28, -0.14, 0);
    crestR.bloomMesh.position.copy(crestR.sceneMesh.position);
    crestR.bloomMesh.rotation.copy(crestR.sceneMesh.rotation);
    this.outerCrests = [crestL, crestR];

    // 3) Ceremonial central crest (used ONLY during endings/TRACK CRASH — above darkened ending shade 2.6, below shatter 4.6)
    this.centerCrest = makeDual(this.crestGeo, EMBLEM_CREST_FRAGMENT, makeCrestUniforms, 3.2);
    this.centerCrest.sceneMesh.position.set(0, 0.45, -13.5);
    this.centerCrest.sceneMesh.rotation.set(-0.42, 0, 0);
    this.centerCrest.bloomMesh.position.copy(this.centerCrest.sceneMesh.position);
    this.centerCrest.bloomMesh.rotation.copy(this.centerCrest.sceneMesh.rotation);

    // 4) Hollow outer-corridor shockwave halo (FEVER activation & Intro power-up, masked strictly outside track lanes)
    this.haloGeo = new THREE.PlaneGeometry(18, 16);
    this.shockHalo = makeDual(
      this.haloGeo,
      SHOCK_HALO_FRAGMENT,
      (srgb) => ({
        uRingTex: { value: vfx.ring },
        uPrimary: { value: new THREE.Color(0x37e2ff) },
        uSecondary: { value: new THREE.Color(0xa855ff) },
        uProgress: { value: 0 },
        uGain: { value: 0 },
        uOutputSrgb: { value: srgb },
      }),
      -1.15,
    );
    this.shockHalo.sceneMesh.position.set(0, 0.6, -21);
    this.shockHalo.sceneMesh.rotation.set(-0.22, 0, 0);
    this.shockHalo.bloomMesh.position.copy(this.shockHalo.sceneMesh.position);
    this.shockHalo.bloomMesh.rotation.copy(this.shockHalo.sceneMesh.rotation);

    // 5) TRACK CRASH 64 GPU-instanced tumbling 3D shards (normal blended obsidian + glowing rim; additive bloom rim)
    this.shatterGeo = buildShatterGeometry(this.halfW, this.trackLength);
    this.shatterSceneMat = makeMat(
      SHATTER_SHARD_VERTEX,
      SHATTER_SHARD_FRAGMENT,
      {
        uCrashSec: { value: 0 },
        uStill: { value: options.still ? 1 : 0 },
        uEdgeColor: { value: new THREE.Color(0xff5288) },
        uAccentColor: { value: new THREE.Color(0x9a62ff) },
        uGain: { value: 1 },
        uOutputSrgb: { value: 1 },
        uBloomPass: { value: 0 },
      },
      false,
    );
    this.shatterBloomMat = makeMat(
      SHATTER_SHARD_VERTEX,
      SHATTER_SHARD_FRAGMENT,
      {
        uCrashSec: { value: 0 },
        uStill: { value: options.still ? 1 : 0 },
        uEdgeColor: { value: new THREE.Color(0xff5288) },
        uAccentColor: { value: new THREE.Color(0x9a62ff) },
        uGain: { value: 1 },
        uOutputSrgb: { value: 0 },
        uBloomPass: { value: 1 },
      },
      true,
    );
    this.shatterSceneMesh = new THREE.Mesh(this.shatterGeo, this.shatterSceneMat);
    this.shatterSceneMesh.renderOrder = 4.6;
    this.shatterSceneMesh.frustumCulled = false;
    this.shatterSceneMesh.visible = false;
    this.shatterBloomMesh = new THREE.Mesh(this.shatterGeo, this.shatterBloomMat);
    this.shatterBloomMesh.renderOrder = 4.6;
    this.shatterBloomMesh.frustumCulled = false;
    this.shatterBloomMesh.visible = false;
    this.sceneGroup.add(this.shatterSceneMesh);
    this.bloomGroup.add(this.shatterBloomMesh);

    // 6) 48 GPU-instanced 3D embers/sparks (TRACK CRASH electrical sparks + CLEAR/FC/AP outer rail ascending embers)
    this.emberGeo = buildEmberGeometry(this.halfW, this.trackLength);
    this.emberSceneMat = makeMat(
      CINEMATIC_EMBER_VERTEX,
      CINEMATIC_EMBER_FRAGMENT,
      {
        uElapsed: { value: 0 },
        uMode: { value: 0 },
        uStill: { value: options.still ? 1 : 0 },
        uPrimary: { value: new THREE.Color(0xffb84d) },
        uSecondary: { value: new THREE.Color(0x37e2ff) },
        uGain: { value: 0 },
        uOutputSrgb: { value: 1 },
      },
      true,
    );
    this.emberBloomMat = makeMat(
      CINEMATIC_EMBER_VERTEX,
      CINEMATIC_EMBER_FRAGMENT,
      {
        uElapsed: { value: 0 },
        uMode: { value: 0 },
        uStill: { value: options.still ? 1 : 0 },
        uPrimary: { value: new THREE.Color(0xffb84d) },
        uSecondary: { value: new THREE.Color(0x37e2ff) },
        uGain: { value: 0 },
        uOutputSrgb: { value: 0 },
      },
      true,
    );
    this.emberSceneMesh = new THREE.Mesh(this.emberGeo, this.emberSceneMat);
    this.emberSceneMesh.renderOrder = 4.8;
    this.emberSceneMesh.frustumCulled = false;
    this.emberSceneMesh.visible = false;
    this.emberBloomMesh = new THREE.Mesh(this.emberGeo, this.emberBloomMat);
    this.emberBloomMesh.renderOrder = 4.8;
    this.emberBloomMesh.frustumCulled = false;
    this.emberBloomMesh.visible = false;
    this.sceneGroup.add(this.emberSceneMesh);
    this.bloomGroup.add(this.emberBloomMesh);
  }

  get stats(): CinematicFxStats {
    return this.lastStats;
  }

  setReducedFlash(on: boolean): void {
    this.reducedFlash = on;
  }

  setStill(on: boolean): void {
    this.still = on;
    const v = on ? 1 : 0;
    this.shatterSceneMat.uniforms.uStill.value = v;
    this.shatterBloomMat.uniforms.uStill.value = v;
    this.emberSceneMat.uniforms.uStill.value = v;
    this.emberBloomMat.uniforms.uStill.value = v;
  }

  /** Fires an outer-arena 3D light burst for a crossed combo milestone (WCAG cooldown-guarded >= 600ms). */
  triggerMilestone(milestone: number, perfNow: number): boolean {
    if (this.still) return false;
    if (perfNow - this.milestoneLastTriggerMs < BURST_COOLDOWN_MS) return false;
    this.milestoneTier = milestoneTierOf(milestone);
    this.milestoneStartMs = perfNow;
    this.milestoneLastTriggerMs = perfNow;
    return true;
  }

  /** Fires a 3D hollow shockwave on FEVER activation / multiplier upgrade (WCAG cooldown-guarded >= 600ms). */
  triggerFeverShock(tier: FeverStageTier, perfNow: number): boolean {
    if (tier <= 0 || this.still) return false;
    if (perfNow - this.feverShockLastTriggerMs < FEVER_SHOCK_COOLDOWN_MS) return false;
    this.feverShockTier = tier;
    this.feverShockStartMs = perfNow;
    this.feverShockLastTriggerMs = perfNow;
    return true;
  }

  reset(): void {
    this.milestoneStartMs = -Infinity;
    this.milestoneLastTriggerMs = -Infinity;
    this.feverShockStartMs = -Infinity;
    this.feverShockLastTriggerMs = -Infinity;
    this.sceneGroup.visible = false;
    this.bloomGroup.visible = false;
    this.lastStats = {
      active: false,
      milestoneActive: false,
      milestoneTier: 0,
      feverShockActive: false,
      feverTier: 0,
      introActive: false,
      endingKind: 'none',
      shatterActive: false,
      shardCount: SHATTER_SHARD_COUNT,
      emberCount: CINEMATIC_EMBER_COUNT,
    };
  }

  update(
    perfNow: number,
    feverTier: FeverStageTier,
    stage: StageFrame | undefined,
    ending: EndingCinematicState | null | undefined,
    hdrActive: boolean,
    emissiveScale: number,
    quality: FxQuality = 'high',
    stageGameplayFx = true,
  ): void {
    const tSec = this.still ? 0 : perfNow / 1000;
    const bloomMult = hdrActive ? emissiveScale * (this.reducedFlash ? 0.25 : 1.0) : 0;
    const lowTier = quality === 'low' || !hdrActive;
    const rfScale = this.reducedFlash ? 0.25 : 1.0;

    // 1) Active combo milestone outer wing wave (disabled when 스테이지 연출 is off)
    const msAge = perfNow - this.milestoneStartMs;
    const milestoneActive = stageGameplayFx && !this.still && msAge >= 0 && msAge < BURST_DURATION_MS;
    const msP = milestoneActive ? msAge / BURST_DURATION_MS : 0;

    // 2) Active FEVER activation shockwave & persistent outer crests (disabled when 스테이지 연출 is off)
    const effFeverTier: FeverStageTier = stageGameplayFx ? feverTier : 0;
    const fvAge = perfNow - this.feverShockStartMs;
    const feverShockActive = stageGameplayFx && !this.still && fvAge >= 0 && fvAge < FEVER_SHOCK_DURATION_MS;
    const fvP = feverShockActive ? fvAge / FEVER_SHOCK_DURATION_MS : 0;

    // 3) Intro power-up convergence (only while lanes/judge line are lighting up at song start & 스테이지 연출 on)
    let introEnergy = 0;
    if (stageGameplayFx && stage && stage.crack <= 0 && (!ending || ending.kind === 'none')) {
      let maxFlare = 0;
      for (let i = 0; i < stage.flare.length; i++) if (stage.flare[i] > maxFlare) maxFlare = stage.flare[i];
      if (stage.line < 0.995 || maxFlare > 0.02) {
        introEnergy = Math.min(1, maxFlare * 0.85 + (1 - stage.line) * 0.55);
      }
    }
    const introActive = introEnergy > 0.01;

    // 4) Ending & TRACK CRASH cinematics (ALWAYS preserved even when 스테이지 연출 is off)
    const endingKind: EndingCinematicKind = ending?.kind ?? 'none';
    const endSec = Math.max(0, (ending?.elapsedMs ?? 0) / 1000);
    const shatterActive = Boolean((stage && stage.crack > 0.004) || endingKind === 'crashed');
    const celebrateActive = endingKind === 'clear' || endingKind === 'hard' || endingKind === 'maxcombo' || endingKind === 'perfect';

    // Hide all children first, then enable strictly active rigs (guarantees 0 draw calls when idle!)
    for (const w of this.milestoneWings) w.sceneMesh.visible = w.bloomMesh.visible = false;
    for (const c of this.outerCrests) c.sceneMesh.visible = c.bloomMesh.visible = false;
    this.centerCrest.sceneMesh.visible = this.centerCrest.bloomMesh.visible = false;
    this.shockHalo.sceneMesh.visible = this.shockHalo.bloomMesh.visible = false;
    this.shatterSceneMesh.visible = this.shatterBloomMesh.visible = false;
    this.emberSceneMesh.visible = this.emberBloomMesh.visible = false;

    const anyActive = milestoneActive || feverShockActive || effFeverTier > 0 || introActive || shatterActive || celebrateActive;
    this.sceneGroup.visible = anyActive;
    this.bloomGroup.visible = anyActive && bloomMult > 0.005;

    this.lastStats = {
      active: anyActive,
      milestoneActive,
      milestoneTier: milestoneActive ? this.milestoneTier : 0,
      feverShockActive,
      feverTier: effFeverTier,
      introActive,
      endingKind,
      shatterActive,
      shardCount: lowTier ? 32 : SHATTER_SHARD_COUNT,
      emberCount: lowTier ? 24 : CINEMATIC_EMBER_COUNT,
    };

    if (!anyActive) return;

    // ── A) Combo Milestone Twin Outer Wings ──
    const overlapDamp = milestoneActive && feverShockActive ? 0.62 : 1.0;
    if (milestoneActive) {
      const [pHex, sHex] = MILESTONE_PALETTE[this.milestoneTier];
      this.priColor.setHex(pHex);
      this.secColor.setHex(sHex);
      const tierScale = 0.72 + this.milestoneTier * 0.08;
      const sceneGain = 0.38 * tierScale * rfScale * overlapDamp;
      const bloomGain = 0.28 * tierScale * bloomMult * overlapDamp;
      for (const w of this.milestoneWings) {
        w.sceneMesh.visible = true;
        w.bloomMesh.visible = bloomMult > 0.005;
        for (const [mat, gain] of [
          [w.sceneMat, sceneGain],
          [w.bloomMat, bloomGain],
        ] as const) {
          mat.uniforms.uPrimary.value.copy(this.priColor);
          mat.uniforms.uSecondary.value.copy(this.secColor);
          mat.uniforms.uProgress.value = msP;
          mat.uniforms.uTime.value = tSec;
          mat.uniforms.uGain.value = gain;
        }
      }
    }

    // ── B) Twin Outer Holographic Emblem Crests (FEVER x2..x5 persistent evolution OR milestone crest) ──
    if (effFeverTier > 0 || milestoneActive) {
      const useMilestone = milestoneActive && effFeverTier === 0;
      const tex = useMilestone ? this.emblems.milestone : this.emblems.fever;
      const spec = FEVER_STAGE_SPECS[effFeverTier];
      const [pHex, sHex] = useMilestone ? MILESTONE_PALETTE[this.milestoneTier] : [spec.primaryHex, spec.secondaryHex];
      this.priColor.setHex(pHex);
      this.secColor.setHex(sHex);

      // Slow harmonic drift on x5 (<= 0.12 Hz, zero WCAG flashes!)
      if (effFeverTier === 4 && !this.still && !this.reducedFlash) {
        this.priColor.offsetHSL((tSec * 0.08) % 1, 0, 0);
        this.secColor.offsetHSL((tSec * 0.08 + 0.25) % 1, 0, 0);
      }

      const env = useMilestone ? Math.sin(msP * Math.PI) : 0.65 + 0.12 * effFeverTier;
      const scale = useMilestone ? 0.82 + msP * 0.28 : spec.crestScale * 0.92;
      const hoverY = this.still ? 1.05 : 1.05 + Math.sin(tSec * 1.1) * 0.16;
      const glint = this.still ? 0.5 : ((tSec * 0.45) % 1.8) - 0.4;
      const sceneGain = (useMilestone ? 0.42 : 0.30 + 0.055 * effFeverTier) * env * rfScale;
      const bloomGain = sceneGain * 0.52 * bloomMult;

      for (let i = 0; i < 2; i++) {
        const c = this.outerCrests[i];
        const side = i === 0 ? -1 : 1;
        c.sceneMesh.visible = true;
        c.bloomMesh.visible = bloomMult > 0.005;
        c.sceneMesh.position.set(side * (this.halfW + 7.1), hoverY, -18);
        c.sceneMesh.scale.set(side * scale, scale, 1);
        c.bloomMesh.position.copy(c.sceneMesh.position);
        c.bloomMesh.scale.copy(c.sceneMesh.scale);
        for (const [mat, gain] of [
          [c.sceneMat, sceneGain],
          [c.bloomMat, bloomGain],
        ] as const) {
          mat.uniforms.uEmblemTex.value = tex;
          mat.uniforms.uPrimary.value.copy(this.priColor);
          mat.uniforms.uSecondary.value.copy(this.secColor);
          mat.uniforms.uTime.value = tSec;
          mat.uniforms.uGlint.value = glint;
          mat.uniforms.uRingMix.value = useMilestone ? 0.35 : 0;
          mat.uniforms.uGain.value = gain;
        }
      }
    }

    // ── C) Hollow Shockwave Halo (FEVER activation OR Intro power-up) ──
    if (feverShockActive || introActive) {
      const isFever = feverShockActive;
      const p = isFever ? fvP : Math.min(1, Math.max(0, stage ? stage.line : 0.5));
      const spec = FEVER_STAGE_SPECS[isFever ? this.feverShockTier : 1];
      this.priColor.setHex(spec.primaryHex);
      this.secColor.setHex(spec.secondaryHex);

      const s = isFever ? 0.85 + p * 0.9 : 1.15 - p * 0.3;
      const sceneGain = (isFever ? 0.40 * overlapDamp : 0.4 * introEnergy) * rfScale;
      const bloomGain = sceneGain * 0.56 * bloomMult;

      this.shockHalo.sceneMesh.visible = true;
      this.shockHalo.bloomMesh.visible = bloomMult > 0.005;
      this.shockHalo.sceneMesh.scale.set(s, s, 1);
      this.shockHalo.bloomMesh.scale.set(s, s, 1);
      for (const [mat, gain] of [
        [this.shockHalo.sceneMat, sceneGain],
        [this.shockHalo.bloomMat, bloomGain],
      ] as const) {
        mat.uniforms.uPrimary.value.copy(this.priColor);
        mat.uniforms.uSecondary.value.copy(this.secColor);
        mat.uniforms.uProgress.value = isFever ? p : Math.max(0.18, 1 - p * 0.75);
        mat.uniforms.uGain.value = gain;
      }
    }

    // ── D) Ceremonial Central Horizon Crest (Intro / Clear / FC / ALL PERFECT / TRACK CRASH ONLY) ──
    if (celebrateActive || shatterActive) {
      const isCrash = shatterActive;
      const tex = isCrash ? this.emblems.crash : this.emblems.clear;
      if (isCrash) {
        this.priColor.setHex(0xff5288);
        this.secColor.setHex(0x8c52ff);
      } else if (endingKind === 'perfect') {
        this.priColor.setHex(0x52f2ff);
        this.secColor.setHex(0xffd86b);
        if (!this.still && !this.reducedFlash) this.priColor.offsetHSL((tSec * 0.1) % 1, 0, 0);
      } else if (endingKind === 'maxcombo') {
        this.priColor.setHex(0xffd24c);
        this.secColor.setHex(0xfff4c2);
      } else if (endingKind === 'hard') {
        this.priColor.setHex(0xc468ff);
        this.secColor.setHex(0x52e0ff);
      } else {
        this.priColor.setHex(0x37e2ff);
        this.secColor.setHex(0x7be0ff);
      }

      const introFade = Math.min(1, endSec / 0.35 + (stage ? stage.crack : 0));
      const scale = isCrash
        ? 1.15 + (this.still ? 0.08 : Math.min(0.26, endSec * 0.25))
        : (endingKind === 'perfect' ? 1.38 : endingKind === 'maxcombo' ? 1.26 : 1.12) * (0.88 + 0.12 * introFade);
      const rotZ = this.still || isCrash ? 0 : endSec * (endingKind === 'perfect' ? 0.16 : 0.08);
      const glint = this.still ? 0.5 : ((endSec * 0.65) % 1.8) - 0.4;
      const baseGain = isCrash ? 0.54 : endingKind === 'perfect' ? 0.62 : endingKind === 'maxcombo' ? 0.56 : 0.46;
      const sceneGain = baseGain * introFade * rfScale;
      const bloomGain = sceneGain * 0.58 * bloomMult;

      this.centerCrest.sceneMesh.visible = true;
      this.centerCrest.bloomMesh.visible = bloomMult > 0.005;
      this.centerCrest.sceneMesh.position.set(0, 0.45, -13.5);
      this.centerCrest.sceneMesh.scale.set(scale, scale, 1);
      this.centerCrest.sceneMesh.rotation.set(-0.42, 0, rotZ);
      this.centerCrest.bloomMesh.position.copy(this.centerCrest.sceneMesh.position);
      this.centerCrest.bloomMesh.scale.copy(this.centerCrest.sceneMesh.scale);
      this.centerCrest.bloomMesh.rotation.copy(this.centerCrest.sceneMesh.rotation);
      for (const [mat, gain] of [
        [this.centerCrest.sceneMat, sceneGain],
        [this.centerCrest.bloomMat, bloomGain],
      ] as const) {
        mat.uniforms.uEmblemTex.value = tex;
        mat.uniforms.uPrimary.value.copy(this.priColor);
        mat.uniforms.uSecondary.value.copy(this.secColor);
        mat.uniforms.uTime.value = tSec;
        mat.uniforms.uGlint.value = glint;
        mat.uniforms.uRingMix.value = endingKind === 'perfect' || endingKind === 'maxcombo' ? 0.42 : 0.15;
        mat.uniforms.uGain.value = gain;
      }
    }

    // ── E) TRACK CRASH 3D Tumbling Shatter Shards ──
    if (shatterActive) {
      this.shatterGeo.instanceCount = lowTier ? 32 : SHATTER_SHARD_COUNT;
      const crashSec = endingKind === 'crashed' ? endSec : Math.max(0.08, (stage?.crack ?? 0.2) * 0.6);
      const sceneGain = 0.85 * (this.reducedFlash ? 0.35 : 1.0);
      const bloomGain = 0.72 * bloomMult;

      this.shatterSceneMesh.visible = true;
      this.shatterBloomMesh.visible = bloomMult > 0.005;
      this.shatterSceneMat.uniforms.uCrashSec.value = crashSec;
      this.shatterSceneMat.uniforms.uGain.value = sceneGain;
      this.shatterBloomMat.uniforms.uCrashSec.value = crashSec;
      this.shatterBloomMat.uniforms.uGain.value = bloomGain;
    }

    // ── F) GPU-Instanced 3D Sparks (TRACK CRASH) or Ascending Celebratory Embers (CLEAR / FC / AP) ──
    if (shatterActive || celebrateActive) {
      this.emberGeo.instanceCount = lowTier ? 24 : CINEMATIC_EMBER_COUNT;
      const isCrash = shatterActive;
      if (isCrash) {
        this.priColor.setHex(0xff9a44);
        this.secColor.setHex(0x46e8ff);
      } else if (endingKind === 'perfect') {
        this.priColor.setHex(0x4ef2ff);
        this.secColor.setHex(0xffd86b);
      } else if (endingKind === 'maxcombo') {
        this.priColor.setHex(0xffd24c);
        this.secColor.setHex(0xfff2b2);
      } else {
        this.priColor.setHex(0x37e2ff);
        this.secColor.setHex(0xc488ff);
      }
      const elapsed = isCrash ? (endingKind === 'crashed' ? endSec : Math.max(0.05, (stage?.crack ?? 0.2) * 0.5)) : endSec;
      const sceneGain = (isCrash ? 0.82 : endingKind === 'perfect' ? 0.76 : 0.64) * rfScale;
      const bloomGain = sceneGain * 0.88 * bloomMult;

      this.emberSceneMesh.visible = true;
      this.emberBloomMesh.visible = bloomMult > 0.005;
      for (const [mat, gain] of [
        [this.emberSceneMat, sceneGain],
        [this.emberBloomMat, bloomGain],
      ] as const) {
        mat.uniforms.uElapsed.value = elapsed;
        mat.uniforms.uMode.value = isCrash ? 0 : 1;
        mat.uniforms.uPrimary.value.copy(this.priColor);
        mat.uniforms.uSecondary.value.copy(this.secColor);
        mat.uniforms.uGain.value = gain;
      }
    }
  }

  dispose(): void {
    this.wingGeo.dispose();
    this.crestGeo.dispose();
    this.haloGeo.dispose();
    this.shatterGeo.dispose();
    this.emberGeo.dispose();
    for (const d of [...this.milestoneWings, ...this.outerCrests, this.centerCrest, this.shockHalo]) {
      d.sceneMat.dispose();
      d.bloomMat.dispose();
    }
    this.shatterSceneMat.dispose();
    this.shatterBloomMat.dispose();
    this.emberSceneMat.dispose();
    this.emberBloomMat.dispose();
  }
}
