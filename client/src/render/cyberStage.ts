import * as THREE from 'three';
import { EQ_BAR_COUNT, type AudioReactorFrame } from '../audio/audioReactor';
import type { StageDirective } from '../stage/aiDirector';
import type { StageState } from '../stage/sample';
import { FEVER_STAGE_SPECS, type FeverStageTier } from './cinematicFx';
import type { FxQuality } from './postFx';
import type { VfxTextureSet } from './vfxTextures';

/**
 * Outer-Track 3D Cyber Arena Stage & 3D Warp Speed Beams (Phase 3).
 *
 * Transforms the arena outside the note highway into a SOUND VOLTEX / EZ2ON commercial concert stage:
 *   1. Perspective Neon Gate Arches  8 scrolling 3D cyber-portal ribs straddling outside the track corridor.
 *   2. Volumetric Spotlights & Lasers 6 atmospheric volumetric cones + 6 razor-sharp sweeping concert lasers.
 *   3. 3D Audio-Reactive EQ Pillars  16 symmetrical flanking 3D LED spectrum towers driven live by 8 FFT bands.
 *   4. 3D Warp Speed Beams           120 GPU-instanced 3D corridor streaks (replaces flat 2D CSS `.stage-lines`).
 *   5. Track Rail Underglow          Dual luminous flowmap strips hugging the outer edges of the track rails.
 *
 * Strict Note-Readability & SDR Preservation Guarantees:
 *   - Hidden completely (`visible = false`, 0 draw calls) whenever `stage === null` (stageFx off / idle SDR tests).
 *   - All arena geometry renders at negative `renderOrder` (-3.5 .. -1.5), strictly BEHIND the opaque track floor (0),
 *     notes (4), covers (9), and gear deck (9.05).
 *   - Inside `bloomScene`, an opaque pure-black track-corridor matte occluder renders at `renderOrder = -0.2` AFTER
 *     all 3D stage bloom (-3.5 .. -1.5) and BEFORE track emitters (>= 0), preventing stage bloom from washing out lanes.
 *   - Rail underglow renders strictly outside the outer rails with zero inward bleed (edge falloff = 0 at rail face).
 *   - Full `reducedFlash` (WCAG 2.3.1) and `still` (`prefers-reduced-motion`) safety attenuation.
 */

export const CYBER_GATE_COUNT = 8;
export const CYBER_SPOTLIGHT_PAIRS = 3;
export const CYBER_LASER_PAIRS = 3;
export const CYBER_EQ_PAIRS = EQ_BAR_COUNT;
export const WARP_BEAM_COUNT = 120;

export interface CyberStageStats {
  active: boolean;
  gateCount: number;
  spotlightCount: number;
  laserCount: number;
  eqTowerCount: number;
  warpCount: number;
  warpIntensity: number;
  laserIntensity: number;
  eqMean: number;
  architecture: string;
  feverTier: FeverStageTier;
}

// ── Shared GLSL 300 es helpers (NO inline #version: RawShaderMaterial glslVersion: GLSL3 prepends it) ──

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
uniform mat4 modelMatrix;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
out vec2 vUv;
out float vWorldZ;
void main() {
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldZ = wp.z;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

// ── 1) Perspective Neon Gate Arch Shader ───────────────────────────────────────

export const CYBER_GATE_FRAGMENT = `precision highp float;
in vec2 vUv;
in float vWorldZ;

uniform vec3 uPrimary;
uniform vec3 uSecondary;
uniform float uTime;
uniform float uBass;
uniform float uGain;
uniform float uTrackLen;
uniform float uOutputSrgb;

out vec4 outColor;
${LINEAR_TO_SRGB_GLSL}

void main() {
  // vUv.x: 0..1 across rib width; vUv.y: 0..1 along arch perimeter (0 & 1 = lower flanks, 0.5 = upper crown)
  float across = abs(vUv.x - 0.5) * 2.0;
  float core = exp(-across * across * 26.0);
  float halo = exp(-across * across * 4.5) * 0.52;

  // Traveling energy wave running from lower flanks up toward the overhead crown
  float archSym = 1.0 - abs(vUv.y - 0.5) * 2.0;
  float wave = 0.72 + 0.28 * sin(archSym * 14.0 - uTime * 5.2);
  // Subtle segmented tech notches along the rib
  float seg = 0.85 + 0.15 * smoothstep(0.1, 0.2, fract(vUv.y * 24.0));

  // Smooth depth envelope: fades softly out of the horizon (-uTrackLen * 1.18) and dissolves cleanly behind the side HUD (-9.0..-16.5)
  float farFade = smoothstep(-uTrackLen * 1.18, -uTrackLen * 0.72, vWorldZ);
  float nearFade = smoothstep(-9.0, -16.5, vWorldZ);
  float depthFade = farFade * nearFade;
  if (depthFade <= 0.004) discard;

  vec3 col = mix(uPrimary, uSecondary, smoothstep(0.15, 0.85, archSym));
  col = mix(col, vec3(1.0), clamp(core * (0.45 + 0.35 * uBass), 0.0, 0.82));

  float energy = (core * 1.35 + halo) * wave * seg * depthFade * (0.72 + 0.55 * uBass);
  vec3 lit = col * (energy * uGain);
  if (uOutputSrgb > 0.5) {
    vec3 s = linearToSrgb(lit);
    outColor = vec4(s, clamp(max(s.r, max(s.g, s.b)), 0.0, 1.0));
  } else {
    outColor = vec4(lit, 1.0);
  }
}`;

// ── 2) Volumetric Spotlight & Concert Laser Shader ─────────────────────────────

export const CYBER_BEAM_FRAGMENT = `precision highp float;
in vec2 vUv;
in float vWorldZ;

uniform sampler2D uNoiseTex;
uniform vec3 uColor;
uniform vec3 uAccent;
uniform float uTime;
uniform float uGain;
uniform float uSharpness;
uniform float uSeed;
uniform float uOutputSrgb;

out vec4 outColor;
${LINEAR_TO_SRGB_GLSL}

void main() {
  // vUv.x: 0..1 across beam cone width; vUv.y: 0 = emitter base, 1 = far tip
  float across = abs(vUv.x - 0.5) * 2.0;
  float h = vUv.y;

  // Soft Gaussian volumetric falloff (uSharpness ~ 3.5 for volumetric spotlights, ~ 34.0 for razor lasers)
  float radialCore = exp(-across * across * uSharpness);
  float radialAura = exp(-across * across * max(2.2, uSharpness * 0.16)) * 0.42;
  float edgeClamp = smoothstep(1.0, 0.72, across);

  // Atmospheric volumetric haze drift along the beam shaft
  vec2 nUv = vec2(vUv.x * 1.4 + uSeed, h * 0.9 - uTime * 0.38);
  vec3 nSample = texture(uNoiseTex, nUv).rgb;
  float haze = mix(0.68 + 0.52 * nSample.r, 0.85 + 0.25 * nSample.g, step(12.0, uSharpness));

  // Emitter hot base fading gracefully toward the far atmospheric tip
  float lenEnv = smoothstep(0.0, 0.05, h) * pow(1.0 - h, 1.45);
  float baseSpark = exp(-h * 11.0) * 0.85;
  float shape = ((radialCore + radialAura) * haze * lenEnv + radialCore * baseSpark) * edgeClamp;
  if (shape <= 0.004) discard;

  vec3 col = mix(uColor, uAccent, smoothstep(0.2, 0.9, h) * 0.45);
  col = mix(col, vec3(1.0), clamp(radialCore * (0.10 + 0.42 * step(12.0, uSharpness)), 0.0, 0.58));

  vec3 lit = col * (shape * uGain);
  if (uOutputSrgb > 0.5) {
    vec3 s = linearToSrgb(lit);
    outColor = vec4(s, clamp(max(s.r, max(s.g, s.b)), 0.0, 1.0));
  } else {
    outColor = vec4(lit, 1.0);
  }
}`;

// ── 3) 3D Audio-Reactive EQ Pillar Shader ──────────────────────────────────────

const EQ_VERTEX = `precision highp float;
in vec3 position;
in vec3 normal;
in vec2 uv;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform mat3 normalMatrix;
out vec2 vUv;
out float vHeight;
out vec3 vViewNormal;
void main() {
  vUv = uv;
  vHeight = position.y;
  vViewNormal = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

export const CYBER_EQ_FRAGMENT = `precision highp float;
in vec2 vUv;
in float vHeight;
in vec3 vViewNormal;

uniform vec3 uPrimary;
uniform vec3 uSecondary;
uniform vec3 uAccent;
uniform float uLevel;
uniform float uOnset;
uniform float uGain;
uniform float uOutputSrgb;

out vec4 outColor;
${LINEAR_TO_SRGB_GLSL}

void main() {
  float h = clamp(vHeight, 0.0, 1.0);
  // Crisp horizontal LED segments with glowing dark dividers
  float cell = fract(h * 14.0);
  float segMask = smoothstep(0.06, 0.16, cell) * smoothstep(0.96, 0.86, cell);

  // Vertical glowing Fresnel rim framing the 3D prism edges
  float ndotv = abs(vViewNormal.z);
  float rim = 0.48 + 0.65 * pow(1.0 - ndotv, 1.4);

  // Hot luminous cap only on the top LED segment of each dancing EQ bar (never whitewashing the shaft)
  float topCap = smoothstep(0.90, 0.995, h) * (0.65 + 0.45 * uOnset);
  float bodyGlow = (0.28 + 0.64 * h) * (0.35 + 0.65 * segMask);

  vec3 col = mix(uPrimary, uSecondary, smoothstep(0.15, 0.72, h));
  col = mix(col, uAccent, smoothstep(0.65, 0.98, h) * 0.78);
  col = mix(col, vec3(1.0), clamp(topCap * 0.42, 0.0, 0.48));

  float energy = (bodyGlow * rim + topCap * 0.65) * (0.38 + 0.62 * uLevel);
  vec3 lit = col * (energy * uGain);
  if (uOutputSrgb > 0.5) {
    vec3 s = linearToSrgb(lit);
    outColor = vec4(s, clamp(max(s.r, max(s.g, s.b)), 0.0, 1.0));
  } else {
    outColor = vec4(lit, 1.0);
  }
}`;

// ── 4) GPU-Instanced 3D Warp Speed Beams Shader (Replaces 2D .stage-lines) ────

export const CYBER_WARP_VERTEX = `precision highp float;
in vec3 position;
in vec2 uv;
in vec4 aAnchor; // xy = outer corridor position, z = z-phase (0..1), w = speed multiplier
in vec3 aSpec;   // x = beam length, y = beam width, z = color mix (0..1)

uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform float uScroll;
uniform float uTrackLen;
uniform float uIntensity;
uniform float uStretch;

out vec2 vUv;
out float vFade;
out float vColorMix;

void main() {
  if (uIntensity <= 0.004) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vUv = vec2(0.0);
    vFade = 0.0;
    vColorMix = 0.0;
    return;
  }

  float zSpan = uTrackLen * 1.28 - 5.5;
  float phase = fract(aAnchor.z + uScroll * aAnchor.w);
  float zCenter = -uTrackLen * 1.28 + phase * zSpan;

  float len = aSpec.x * (0.75 + 1.15 * uStretch);
  float wid = aSpec.y;

  // Radial tangent orientation around the tunnel corridor so beams always face inward cleanly
  vec2 rad = normalize(aAnchor.xy + vec2(0.0001));
  vec2 tang = vec2(-rad.y, rad.x);

  vec3 worldPos = vec3(
    aAnchor.x + tang.x * position.x * wid,
    aAnchor.y + tang.y * position.x * wid,
    zCenter + position.y * len
  );

  gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  vUv = uv;
  float depthEnv = smoothstep(0.0, 0.14, phase) * smoothstep(1.0, 0.74, phase);
  vFade = depthEnv * uIntensity;
  vColorMix = aSpec.z;
}`;

export const CYBER_WARP_FRAGMENT = `precision highp float;
in vec2 vUv;
in float vFade;
in float vColorMix;

uniform vec3 uPrimary;
uniform vec3 uAccent;
uniform float uGain;
uniform float uOutputSrgb;

out vec4 outColor;
${LINEAR_TO_SRGB_GLSL}

void main() {
  if (vFade <= 0.004) discard;
  float across = abs(vUv.x - 0.5) * 2.0;
  // Tapered needle streak: crisp leading head (vUv.y ~ 0.85), silky fading tail
  float core = exp(-across * across * 16.0);
  float tail = smoothstep(0.0, 0.78, vUv.y) * smoothstep(1.0, 0.86, vUv.y);
  float shape = core * tail;
  if (shape <= 0.004) discard;

  vec3 col = mix(uPrimary, uAccent, vColorMix);
  col = mix(col, vec3(1.0), clamp(core * 0.55 * vUv.y, 0.0, 0.85));
  vec3 lit = col * (shape * vFade * uGain);
  if (uOutputSrgb > 0.5) {
    vec3 s = linearToSrgb(lit);
    outColor = vec4(s, clamp(max(s.r, max(s.g, s.b)), 0.0, 1.0));
  } else {
    outColor = vec4(lit, 1.0);
  }
}`;

// ── 5) Outer Track Rail Underglow Shader ───────────────────────────────────────

export const CYBER_UNDERGLOW_FRAGMENT = `precision highp float;
in vec2 vUv;
in float vWorldZ;

uniform sampler2D uFlowTex;
uniform vec3 uPrimary;
uniform vec3 uAccent;
uniform float uTime;
uniform float uSubBass;
uniform float uFever;
uniform float uGain;
uniform float uTrackLen;
uniform float uSide; // -1 = left outer strip, +1 = right outer strip
uniform float uOutputSrgb;

out vec4 outColor;
${LINEAR_TO_SRGB_GLSL}

void main() {
  // Inner edge (hugging track rail) = 0, outer arena edge = 1
  float outward = uSide > 0.0 ? vUv.x : (1.0 - vUv.x);
  // Strict zero at the exact inner rail seam (outward < 0.04) so zero glow leaks onto lane floor,
  // peaking immediately outside the rail and feathering smoothly into the dark outer arena
  float across = smoothstep(0.0, 0.14, outward) * exp(-max(0.0, outward - 0.14) * 5.2);
  if (across <= 0.004) discard;

  vec2 flowUv = vec2(outward * 1.4, vUv.y * 5.0 - uTime * (1.4 + uFever * 1.1));
  vec3 flow = texture(uFlowTex, flowUv).rgb;
  float stream = 0.62 + 0.58 * flow.b;

  float farFade = smoothstep(-uTrackLen * 1.02, -uTrackLen * 0.52, vWorldZ);
  float nearFade = smoothstep(6.0, 0.5, vWorldZ);
  float shape = across * stream * farFade * nearFade * (0.65 + 0.65 * uSubBass + 0.45 * uFever);
  if (shape <= 0.004) discard;

  vec3 col = mix(uPrimary, uAccent, clamp(uFever * 0.65 + flow.b * 0.25, 0.0, 1.0));
  col = mix(col, vec3(1.0), clamp(across * 0.42 * (0.4 + uSubBass), 0.0, 0.72));
  vec3 lit = col * (shape * uGain);
  if (uOutputSrgb > 0.5) {
    vec3 s = linearToSrgb(lit);
    outColor = vec4(s, clamp(max(s.r, max(s.g, s.b)), 0.0, 1.0));
  } else {
    outColor = vec4(lit, 1.0);
  }
}`;

// ── Procedural Geometry Builders ───────────────────────────────────────────────

/**
 * Builds a symmetrical 5-segment cantilevered cyber-portal arch ribbon straddling outside `halfW`.
 * Vertex `uv.x` spans 0..1 across rib thickness; `uv.y` spans 0..1 from left base over crown to right base.
 */
function buildCyberArchGeometry(halfW: number): THREE.BufferGeometry {
  const pts: [number, number][] = [
    [-(halfW + 4.8), -0.8],
    [-(halfW + 6.4), 3.4],
    [-(halfW + 2.1), 6.5],
    [halfW + 2.1, 6.5],
    [halfW + 6.4, 3.4],
    [halfW + 4.8, -0.8],
  ];
  const halfThick = 0.25;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  // Precompute cumulative arc length for uniform uv.y
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - pts[i - 1][0];
    const dy = pts[i][1] - pts[i - 1][1];
    cum.push(cum[i - 1] + Math.hypot(dx, dy));
  }
  const totalLen = Math.max(1e-4, cum[cum.length - 1]);

  for (let i = 0; i < pts.length; i++) {
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(pts.length - 1, i + 1)];
    const tx = next[0] - prev[0];
    const ty = next[1] - prev[1];
    const tl = Math.hypot(tx, ty) || 1;
    // Outward normal in XY plane
    const nx = -ty / tl;
    const ny = tx / tl;
    const [px, py] = pts[i];
    const v = cum[i] / totalLen;

    positions.push(px - nx * halfThick, py - ny * halfThick, 0);
    uvs.push(0, v);
    positions.push(px + nx * halfThick, py + ny * halfThick, 0);
    uvs.push(1, v);

    if (i < pts.length - 1) {
      const b = i * 2;
      indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

/** Tapered beam quad anchored at y=0 (emitter) widening smoothly to y=1 (atmospheric tip). */
function buildBeamConeGeometry(baseHalfW: number, tipHalfW: number): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(
      [-baseHalfW, 0, 0, baseHalfW, 0, 0, tipHalfW, 1, 0, -tipHalfW, 1, 0],
      3,
    ),
  );
  geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  geo.computeBoundingSphere();
  return geo;
}

/** Unit 3D prism with base at y=0 and top at y=1 for audio-reactive EQ pillars. */
function buildEqPillarGeometry(): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(0.62, 1.0, 0.62);
  geo.translate(0, 0.5, 0);
  return geo;
}

/** GPU-instanced 3D outer-corridor warp speed beam field (120 streaks, zero-copy shared between scene & bloomScene). */
function buildWarpBeamGeometry(halfW: number): THREE.InstancedBufferGeometry {
  const geo = new THREE.InstancedBufferGeometry();
  geo.instanceCount = WARP_BEAM_COUNT;
  geo.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3),
  );
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
  geo.setIndex([0, 1, 2, 0, 2, 3]);

  const anchors = new Float32Array(WARP_BEAM_COUNT * 4);
  const specs = new Float32Array(WARP_BEAM_COUNT * 3);
  let seed = 0x7f4a7c15;
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);

  for (let i = 0; i < WARP_BEAM_COUNT; i++) {
    // Symmetrical left & right outer-corridor warp wings strictly clear of both note highway and side HUD aisle
    const side = i % 2 === 0 ? -1 : 1;
    const radX = halfW + 4.4 + rand() * 8.5;
    const ay = 0.8 + rand() * 8.2;
    const safeX = side * radX;

    anchors[i * 4] = safeX;
    anchors[i * 4 + 1] = ay;
    anchors[i * 4 + 2] = rand();
    anchors[i * 4 + 3] = 0.65 + rand() * 0.95;

    specs[i * 3] = 4.2 + rand() * 7.6;
    specs[i * 3 + 1] = 0.11 + rand() * 0.15;
    specs[i * 3 + 2] = rand();
  }

  geo.setAttribute('aAnchor', new THREE.InstancedBufferAttribute(anchors, 4));
  geo.setAttribute('aSpec', new THREE.InstancedBufferAttribute(specs, 3));
  return geo;
}

interface DualMeshEntry {
  sceneMesh: THREE.Mesh;
  bloomMesh: THREE.Mesh;
  sceneMat: THREE.RawShaderMaterial;
  bloomMat: THREE.RawShaderMaterial;
}

export interface CyberStageOptions {
  trackWidth: number;
  trackLength: number;
  railOuter: number;
  reducedFlash: boolean;
  still: boolean;
}

export class CyberStage3D {
  private readonly sceneGroup = new THREE.Group();
  private readonly bloomGroup = new THREE.Group();
  private readonly trackOccluder: THREE.Mesh;
  private readonly trackOccluderGeo: THREE.PlaneGeometry;
  private readonly trackOccluderMat: THREE.MeshBasicMaterial;

  private readonly archGeo: THREE.BufferGeometry;
  private readonly spotGeo: THREE.BufferGeometry;
  private readonly laserGeo: THREE.BufferGeometry;
  private readonly eqGeo: THREE.BufferGeometry;
  private readonly warpGeo: THREE.InstancedBufferGeometry;
  private readonly railGeo: THREE.PlaneGeometry;

  private readonly gates: DualMeshEntry[] = [];
  private readonly spotlights: (DualMeshEntry & { side: -1 | 1; baseX: number; baseZ: number; idx: number })[] = [];
  private readonly lasers: (DualMeshEntry & { side: -1 | 1; baseX: number; baseZ: number; idx: number })[] = [];
  private readonly eqPillars: (DualMeshEntry & { side: -1 | 1; barIndex: number; baseX: number; baseZ: number })[] = [];
  private readonly underglows: (DualMeshEntry & { side: -1 | 1 })[] = [];
  private readonly warpSceneMesh: THREE.Mesh;
  private readonly warpBloomMesh: THREE.Mesh;
  private readonly warpSceneMat: THREE.RawShaderMaterial;
  private readonly warpBloomMat: THREE.RawShaderMaterial;

  private readonly trackLength: number;
  private readonly reducedFlash: boolean;
  private readonly still: boolean;

  private readonly colorPrimary = new THREE.Color(0x37e2ff);
  private readonly colorSecondary = new THREE.Color(0x7a5cff);
  private readonly colorAccent = new THREE.Color(0xff3ca6);
  private readonly colorScratch = new THREE.Color();
  private readonly feverColorScratch = new THREE.Color();

  private gateScroll = 0;
  private warpScroll = 0;
  private lastPerfMs = 0;
  private lastActive = false;
  private lastWarpIntensity = 0;
  private lastLaserIntensity = 0;
  private lastEqMean = 0;
  private lastArchitecture = 'cyber-cathedral';
  private lastFeverTier: FeverStageTier = 0;
  private smoothFeverTier = 0;

  constructor(
    scene: THREE.Scene,
    bloomScene: THREE.Scene,
    textures: VfxTextureSet,
    options: CyberStageOptions,
  ) {
    this.trackLength = options.trackLength;
    this.reducedFlash = options.reducedFlash;
    this.still = options.still;
    const halfW = options.trackWidth / 2;

    this.sceneGroup.visible = false;
    this.bloomGroup.visible = false;
    scene.add(this.sceneGroup);
    bloomScene.add(this.bloomGroup);

    // Opaque pure-black track corridor occluder inside bloomScene (renderOrder -0.2):
    // Masks out all 3D cyber-stage HDR bloom (-3.5 .. -1.5) strictly behind the note highway so lanes stay dark!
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

    const makeAdditiveMat = (vertexShader: string, fragmentShader: string, uniforms: Record<string, THREE.IUniform>) =>
      new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader,
        fragmentShader,
        uniforms,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthTest: false,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });

    // 1) Perspective Neon Gate Arches (8)
    this.archGeo = buildCyberArchGeometry(halfW);
    for (let i = 0; i < CYBER_GATE_COUNT; i++) {
      const sMat = makeAdditiveMat(BASIC_VERTEX, CYBER_GATE_FRAGMENT, {
        uPrimary: { value: this.colorPrimary.clone() },
        uSecondary: { value: this.colorSecondary.clone() },
        uTime: { value: 0 },
        uBass: { value: 0 },
        uGain: { value: 0.48 },
        uTrackLen: { value: options.trackLength },
        uOutputSrgb: { value: 1 },
      });
      const bMat = makeAdditiveMat(BASIC_VERTEX, CYBER_GATE_FRAGMENT, {
        uPrimary: { value: this.colorPrimary.clone() },
        uSecondary: { value: this.colorSecondary.clone() },
        uTime: { value: 0 },
        uBass: { value: 0 },
        uGain: { value: 0.85 },
        uTrackLen: { value: options.trackLength },
        uOutputSrgb: { value: 0 },
      });
      const sMesh = new THREE.Mesh(this.archGeo, sMat);
      sMesh.renderOrder = -3.0;
      const bMesh = new THREE.Mesh(this.archGeo, bMat);
      bMesh.renderOrder = -3.0;
      this.sceneGroup.add(sMesh);
      this.bloomGroup.add(bMesh);
      this.gates.push({ sceneMesh: sMesh, bloomMesh: bMesh, sceneMat: sMat, bloomMat: bMat });
    }

    // 2A) Volumetric Spotlights (3 pairs = 6, anchored outside side HUD aisle)
    this.spotGeo = buildBeamConeGeometry(0.32, 3.2);
    const spotDepths = [-16.0, -26.0, -36.0];
    for (let idx = 0; idx < CYBER_SPOTLIGHT_PAIRS; idx++) {
      for (const side of [-1, 1] as const) {
        const baseX = side * (halfW + 6.0 + idx * 1.35);
        const baseZ = spotDepths[idx];
        const seedVal = idx * 0.37 + (side > 0 ? 0.5 : 0);
        const sMat = makeAdditiveMat(BASIC_VERTEX, CYBER_BEAM_FRAGMENT, {
          uNoiseTex: { value: textures.noise },
          uColor: { value: this.colorPrimary.clone() },
          uAccent: { value: this.colorSecondary.clone() },
          uTime: { value: 0 },
          uGain: { value: 0.18 },
          uSharpness: { value: 3.8 },
          uSeed: { value: seedVal },
          uOutputSrgb: { value: 1 },
        });
        const bMat = makeAdditiveMat(BASIC_VERTEX, CYBER_BEAM_FRAGMENT, {
          uNoiseTex: { value: textures.noise },
          uColor: { value: this.colorPrimary.clone() },
          uAccent: { value: this.colorSecondary.clone() },
          uTime: { value: 0 },
          uGain: { value: 0.28 },
          uSharpness: { value: 3.8 },
          uSeed: { value: seedVal },
          uOutputSrgb: { value: 0 },
        });
        const sMesh = new THREE.Mesh(this.spotGeo, sMat);
        sMesh.renderOrder = -2.8;
        const bMesh = new THREE.Mesh(this.spotGeo, bMat);
        bMesh.renderOrder = -2.8;
        this.sceneGroup.add(sMesh);
        this.bloomGroup.add(bMesh);
        this.spotlights.push({ sceneMesh: sMesh, bloomMesh: bMesh, sceneMat: sMat, bloomMat: bMat, side, baseX, baseZ, idx });
      }
    }

    // 2B) Razor-Sharp Sweeping Concert Lasers (3 pairs = 6, elevated outside side HUD aisle)
    this.laserGeo = buildBeamConeGeometry(0.08, 0.34);
    const laserDepths = [-14.0, -23.5, -33.0];
    for (let idx = 0; idx < CYBER_LASER_PAIRS; idx++) {
      for (const side of [-1, 1] as const) {
        const baseX = side * (halfW + 5.2 + idx * 1.25);
        const baseZ = laserDepths[idx];
        const seedVal = idx * 0.61 + (side > 0 ? 0.25 : 0.75);
        const sMat = makeAdditiveMat(BASIC_VERTEX, CYBER_BEAM_FRAGMENT, {
          uNoiseTex: { value: textures.noise },
          uColor: { value: this.colorAccent.clone() },
          uAccent: { value: this.colorPrimary.clone() },
          uTime: { value: 0 },
          uGain: { value: 0.38 },
          uSharpness: { value: 48.0 },
          uSeed: { value: seedVal },
          uOutputSrgb: { value: 1 },
        });
        const bMat = makeAdditiveMat(BASIC_VERTEX, CYBER_BEAM_FRAGMENT, {
          uNoiseTex: { value: textures.noise },
          uColor: { value: this.colorAccent.clone() },
          uAccent: { value: this.colorPrimary.clone() },
          uTime: { value: 0 },
          uGain: { value: 0.55 },
          uSharpness: { value: 48.0 },
          uSeed: { value: seedVal },
          uOutputSrgb: { value: 0 },
        });
        const sMesh = new THREE.Mesh(this.laserGeo, sMat);
        sMesh.renderOrder = -2.4;
        const bMesh = new THREE.Mesh(this.laserGeo, bMat);
        bMesh.renderOrder = -2.4;
        this.sceneGroup.add(sMesh);
        this.bloomGroup.add(bMesh);
        this.lasers.push({ sceneMesh: sMesh, bloomMesh: bMesh, sceneMat: sMat, bloomMat: bMat, side, baseX, baseZ, idx });
      }
    }

    // 3) 3D Audio-Reactive EQ Pillars (8 pairs = 16 towers flanking outside side HUD aisle; FrontSide avoids double-face blowout)
    this.eqGeo = buildEqPillarGeometry();
    for (let idx = 0; idx < CYBER_EQ_PAIRS; idx++) {
      const z = -8.2 - idx * ((options.trackLength * 0.72) / Math.max(1, CYBER_EQ_PAIRS - 1));
      for (const side of [-1, 1] as const) {
        const x = side * (halfW + 3.65 + idx * 0.25);
        const sMat = makeAdditiveMat(EQ_VERTEX, CYBER_EQ_FRAGMENT, {
          uPrimary: { value: this.colorPrimary.clone() },
          uSecondary: { value: this.colorSecondary.clone() },
          uAccent: { value: this.colorAccent.clone() },
          uLevel: { value: 0.2 },
          uOnset: { value: 0 },
          uGain: { value: 0.42 },
          uOutputSrgb: { value: 1 },
        });
        sMat.side = THREE.FrontSide;
        const bMat = makeAdditiveMat(EQ_VERTEX, CYBER_EQ_FRAGMENT, {
          uPrimary: { value: this.colorPrimary.clone() },
          uSecondary: { value: this.colorSecondary.clone() },
          uAccent: { value: this.colorAccent.clone() },
          uLevel: { value: 0.2 },
          uOnset: { value: 0 },
          uGain: { value: 0.35 },
          uOutputSrgb: { value: 0 },
        });
        bMat.side = THREE.FrontSide;
        const sMesh = new THREE.Mesh(this.eqGeo, sMat);
        sMesh.renderOrder = -2.0;
        const bMesh = new THREE.Mesh(this.eqGeo, bMat);
        bMesh.renderOrder = -2.0;
        this.sceneGroup.add(sMesh);
        this.bloomGroup.add(bMesh);
        this.eqPillars.push({ sceneMesh: sMesh, bloomMesh: bMesh, sceneMat: sMat, bloomMat: bMat, side, barIndex: idx, baseX: x, baseZ: z });
      }
    }

    // 4) GPU-Instanced 3D Warp Speed Beams (120 corridor streaks, replaces 2D CSS .stage-lines)
    this.warpGeo = buildWarpBeamGeometry(halfW);
    this.warpSceneMat = makeAdditiveMat(CYBER_WARP_VERTEX, CYBER_WARP_FRAGMENT, {
      uScroll: { value: 0 },
      uTrackLen: { value: options.trackLength },
      uIntensity: { value: 0 },
      uStretch: { value: 0.5 },
      uPrimary: { value: this.colorPrimary.clone() },
      uAccent: { value: this.colorAccent.clone() },
      uGain: { value: 0.72 },
      uOutputSrgb: { value: 1 },
    });
    this.warpBloomMat = makeAdditiveMat(CYBER_WARP_VERTEX, CYBER_WARP_FRAGMENT, {
      uScroll: { value: 0 },
      uTrackLen: { value: options.trackLength },
      uIntensity: { value: 0 },
      uStretch: { value: 0.5 },
      uPrimary: { value: this.colorPrimary.clone() },
      uAccent: { value: this.colorAccent.clone() },
      uGain: { value: 1.05 },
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

    // 5) Track Rail Underglow (2 narrow outer-rail glow strips, renderOrder 0.5 strictly hugging rail rim & clear of HUD)
    const railLen = options.trackLength + 10;
    const stripW = 0.48;
    this.railGeo = new THREE.PlaneGeometry(stripW, railLen).rotateX(-Math.PI / 2);
    for (const side of [-1, 1] as const) {
      const sMat = makeAdditiveMat(BASIC_VERTEX, CYBER_UNDERGLOW_FRAGMENT, {
        uFlowTex: { value: textures.flow },
        uPrimary: { value: this.colorPrimary.clone() },
        uAccent: { value: this.colorAccent.clone() },
        uTime: { value: 0 },
        uSubBass: { value: 0 },
        uFever: { value: 0 },
        uGain: { value: 0.62 },
        uTrackLen: { value: options.trackLength },
        uSide: { value: side },
        uOutputSrgb: { value: 1 },
      });
      const bMat = makeAdditiveMat(BASIC_VERTEX, CYBER_UNDERGLOW_FRAGMENT, {
        uFlowTex: { value: textures.flow },
        uPrimary: { value: this.colorPrimary.clone() },
        uAccent: { value: this.colorAccent.clone() },
        uTime: { value: 0 },
        uSubBass: { value: 0 },
        uFever: { value: 0 },
        uGain: { value: 0.95 },
        uTrackLen: { value: options.trackLength },
        uSide: { value: side },
        uOutputSrgb: { value: 0 },
      });
      const sMesh = new THREE.Mesh(this.railGeo, sMat);
      sMesh.position.set(side * (halfW + options.railOuter + stripW * 0.5 + 0.05), 0.008, -options.trackLength / 2 + 4);
      sMesh.renderOrder = 0.5;
      const bMesh = new THREE.Mesh(this.railGeo, bMat);
      bMesh.position.copy(sMesh.position);
      bMesh.renderOrder = 0.5; // Drawn AFTER trackOccluder (-0.2) so outer rails glow cleanly without entering lanes
      this.sceneGroup.add(sMesh);
      this.bloomGroup.add(bMesh);
      this.underglows.push({ sceneMesh: sMesh, bloomMesh: bMesh, sceneMat: sMat, bloomMat: bMat, side });
    }
  }

  get stats(): CyberStageStats {
    return {
      active: this.lastActive,
      gateCount: this.gates.length,
      spotlightCount: this.spotlights.length,
      laserCount: this.lasers.length,
      eqTowerCount: this.eqPillars.length,
      warpCount: WARP_BEAM_COUNT,
      warpIntensity: this.lastWarpIntensity,
      laserIntensity: this.lastLaserIntensity,
      eqMean: this.lastEqMean,
      architecture: this.lastArchitecture,
      feverTier: this.lastFeverTier,
    };
  }

  /**
   * Updates all 5 outer-track 3D cyber-stage elements from real-time FFT audio, stage state, AI directive,
   * and Phase 5 multi-stage FEVER tier (0 = off, 1..4 = x2..x5).
   * Auto-hides completely (`visible = false`) when `stage === null` so idle/off frames have 0/255 SDR diff.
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
  ): void {
    const active = stage !== null;
    this.lastActive = active;
    this.lastFeverTier = active ? feverTier : 0;
    this.sceneGroup.visible = active;
    const bloomMult = active && hdrActive ? emissiveScale * (this.reducedFlash ? 0.25 : 1.0) : 0;
    this.bloomGroup.visible = active && bloomMult > 0.005;
    if (!active || !stage) return;

    const dtSec = this.lastPerfMs > 0 ? Math.min(0.1, Math.max(0, (perfNow - this.lastPerfMs) / 1000)) : 0.016;
    this.lastPerfMs = perfNow;
    const tSec = perfNow / 1000;
    // Under prefers-reduced-motion (`still`), freeze all shader time and high-frequency audio/beat animation
    const animSec = this.still ? 0 : tSec;

    // Quality-tier geometry budget (scales down gracefully on 'low' / 'medium' or PaceWatch step-down)
    const lowTier = quality === 'low' || !hdrActive;
    const medTier = quality === 'medium';
    const maxGates = lowTier ? 4 : medTier ? 6 : CYBER_GATE_COUNT;
    const maxSpotPairs = lowTier ? 1 : medTier ? 2 : CYBER_SPOTLIGHT_PAIRS;
    const maxLaserPairs = lowTier ? 1 : medTier ? 2 : CYBER_LASER_PAIRS;
    const maxWarp = lowTier ? 48 : medTier ? 80 : WARP_BEAM_COUNT;
    this.warpGeo.instanceCount = maxWarp;

    // Resolve palette colors: blend AI Stage Director palette with song hueShift & FEVER lift
    const priHex = directive?.primaryHex ?? 0x37e2ff;
    const secHex = directive?.secondaryHex ?? 0x7a5cff;
    const accHex = directive?.accentHex ?? 0xff3ca6;
    this.colorPrimary.setHex(priHex);
    this.colorSecondary.setHex(secHex);
    this.colorAccent.setHex(accHex);
    const totalHueDeg = (stage.hue ?? 0) + (directive?.hueShift ?? 0);
    if (Math.abs(totalHueDeg) > 0.5) {
      const hShift = totalHueDeg / 360;
      this.colorPrimary.offsetHSL(hShift, 0, 0);
      this.colorSecondary.offsetHSL(hShift, 0, 0);
      this.colorAccent.offsetHSL(hShift, 0, 0);
    }

    // Phase 5 FEVER x2..x5 stage palette evolution (smooth crossfade over ~200ms to prevent 1-frame luminance snaps)
    const tierStep = this.still ? 1 : Math.min(1, dtSec * 5.0);
    this.smoothFeverTier += (feverTier - this.smoothFeverTier) * tierStep;
    const effTier = this.smoothFeverTier;
    const feverSpec = FEVER_STAGE_SPECS[feverTier];
    const loIdx = Math.min(4, Math.max(0, Math.floor(effTier))) as FeverStageTier;
    const hiIdx = Math.min(4, Math.max(0, Math.ceil(effTier))) as FeverStageTier;
    const tierFrac = effTier - loIdx;
    const loSpec = FEVER_STAGE_SPECS[loIdx];
    const hiSpec = FEVER_STAGE_SPECS[hiIdx];
    const smoothWarpBoost = loSpec.warpBoost + (hiSpec.warpBoost - loSpec.warpBoost) * tierFrac;
    const smoothStageLift = loSpec.stageLift + (hiSpec.stageLift - loSpec.stageLift) * tierFrac;
    if (effTier > 0.01) {
      const tierBlend = Math.min(0.84, 0.28 * Math.min(1, effTier) + effTier * 0.14);
      this.feverColorScratch.setHex(loSpec.primaryHex);
      if (hiIdx !== loIdx) {
        this.colorScratch.setHex(hiSpec.primaryHex);
        this.feverColorScratch.lerp(this.colorScratch, tierFrac);
      }
      this.colorPrimary.lerp(this.feverColorScratch, tierBlend);

      this.feverColorScratch.setHex(loSpec.secondaryHex);
      if (hiIdx !== loIdx) {
        this.colorScratch.setHex(hiSpec.secondaryHex);
        this.feverColorScratch.lerp(this.colorScratch, tierFrac);
      }
      this.colorSecondary.lerp(this.feverColorScratch, tierBlend);

      this.feverColorScratch.setHex(loSpec.accentHex);
      if (hiIdx !== loIdx) {
        this.colorScratch.setHex(hiSpec.accentHex);
        this.feverColorScratch.lerp(this.colorScratch, tierFrac);
      }
      this.colorAccent.lerp(this.feverColorScratch, tierBlend);

      if (feverTier === 4 && !this.still && !this.reducedFlash) {
        const drift = (animSec * 0.06) % 1;
        this.colorPrimary.offsetHSL(drift, 0, 0);
        this.colorAccent.offsetHSL((drift + 0.33) % 1, 0, 0);
      }
    }
    void feverSpec;

    // Audio signals: frozen under `still` so prefers-reduced-motion never vibrates or pulses frame-to-frame
    const beatPulse = this.still ? 0 : Math.max(0, Math.min(1, stage.pulse * 0.65));
    const eqSens = directive?.eqSensitivity ?? 1.0;
    const subBass = this.still ? 0 : Math.min(1, Math.max((audio?.subBass ?? 0) * eqSens, beatPulse * 0.26));
    const bass = this.still ? 0 : Math.min(1, Math.max((audio?.bass ?? 0) * eqSens, beatPulse * 0.3));
    const mid = this.still ? 0 : Math.min(1, Math.max((audio?.mid ?? 0) * eqSens, stage.glow * 0.22));
    const high = this.still ? 0 : Math.min(1, Math.max((audio?.high ?? 0) * eqSens, stage.fever * 0.35 + stage.burstLight * 0.4));
    const onset = this.reducedFlash || this.still ? 0 : Math.min(1, Math.max(audio?.onset ?? 0, stage.burstLight * 0.85));

    const dimMask = Math.max(0.14, 1 - stage.dim * 0.82);
    const fever = Math.max(stage.fever, effTier > 0.01 ? 0.35 * Math.min(1, effTier) + effTier * 0.16 : 0);
    const arch = directive?.architecture ?? 'cyber-cathedral';
    this.lastArchitecture = arch;

    // Advance corridor scrolls cleanly (frozen under prefers-reduced-motion or pause)
    const gateSpeed = (directive?.gateSpeed ?? 1.0) * Math.max(0.35, stage.speed) * (1 + smoothWarpBoost * 0.35);
    if (moving && !this.still) {
      this.gateScroll = (this.gateScroll + dtSec * 0.22 * gateSpeed) % 1;
      const warpSpeed = 0.72 + stage.lines * 1.1 + fever * 0.55 + smoothWarpBoost + stage.burstLight * 0.9;
      this.warpScroll = (this.warpScroll + dtSec * warpSpeed) % 1;
    }

    // 1) Update Perspective Neon Gate Arches (zSpan ends behind side HUD at -8.0)
    const zMin = -this.trackLength * 1.18;
    const zSpan = this.trackLength * 1.18 - 8.0;
    const archScaleX = arch === 'prism-grid' ? 1.12 : arch === 'neon-tunnel' ? 0.94 : 1.0;
    const archScaleY = arch === 'cyber-cathedral' ? 1.15 : arch === 'orbital-ring' ? 1.05 : 0.95;
    const gateDensity = directive?.gateDensity ?? 0.85;
    const gateSceneGain = (0.34 + 0.26 * stage.glow + 0.18 * fever + 0.12 * onset + smoothStageLift * 0.24) * dimMask * (this.reducedFlash ? 0.52 : 1);
    const gateBloomGain = Math.min(0.95, gateSceneGain * 0.85 * bloomMult);

    for (let i = 0; i < this.gates.length; i++) {
      const g = this.gates[i];
      const u = (i / this.gates.length + this.gateScroll) % 1;
      const z = zMin + u * zSpan;
      const showGate = i < maxGates && i / this.gates.length <= gateDensity + 0.12;
      const twist = arch === 'orbital-ring' && !this.still ? Math.sin(animSec * 0.65 + i * 0.7) * 0.08 : 0;
      const pulseScale = this.still ? 1 : 1 + bass * 0.045 + onset * 0.025;

      g.sceneMesh.visible = showGate;
      g.bloomMesh.visible = showGate && bloomMult > 0.005;
      if (!showGate) continue;

      g.sceneMesh.position.set(0, 0, z);
      g.sceneMesh.scale.set(archScaleX * pulseScale, archScaleY * pulseScale, 1);
      g.sceneMesh.rotation.set(0, 0, twist);
      g.sceneMat.uniforms.uPrimary.value.copy(this.colorPrimary);
      g.sceneMat.uniforms.uSecondary.value.copy(this.colorSecondary);
      g.sceneMat.uniforms.uTime.value = this.still ? 0 : animSec + i * 0.4;
      g.sceneMat.uniforms.uBass.value = bass;
      g.sceneMat.uniforms.uGain.value = gateSceneGain;

      g.bloomMesh.position.copy(g.sceneMesh.position);
      g.bloomMesh.scale.copy(g.sceneMesh.scale);
      g.bloomMesh.rotation.copy(g.sceneMesh.rotation);
      g.bloomMat.uniforms.uPrimary.value.copy(this.colorPrimary);
      g.bloomMat.uniforms.uSecondary.value.copy(this.colorSecondary);
      g.bloomMat.uniforms.uTime.value = this.still ? 0 : animSec + i * 0.4;
      g.bloomMat.uniforms.uBass.value = bass;
      g.bloomMat.uniforms.uGain.value = gateBloomGain;
    }

    // 2A) Update Volumetric Spotlights
    const mood = directive?.spotlightMood ?? 'sweep';
    const spotBaseGain = (0.10 + 0.14 * mid + 0.10 * stage.glow + 0.08 * fever) * dimMask * (this.reducedFlash ? 0.35 : 1);
    const spotBloomGain = Math.min(0.42, spotBaseGain * 0.55 * bloomMult);

    for (const sp of this.spotlights) {
      const showSpot = sp.idx < maxSpotPairs;
      sp.sceneMesh.visible = showSpot;
      sp.bloomMesh.visible = showSpot && bloomMult > 0.005;
      if (!showSpot) continue;

      let angleZ = sp.side * 0.42;
      if (!this.still && !this.reducedFlash) {
        if (mood === 'converge') angleZ = sp.side * (0.28 + 0.1 * Math.sin(animSec * 2.1 + sp.idx));
        else if (mood === 'rave') angleZ = sp.side * (0.34 + 0.34 * Math.sin(animSec * 2.6 + sp.idx * 1.25));
        else if (mood === 'sweep') angleZ = sp.side * (0.4 + 0.2 * Math.sin(animSec * 1.15 + sp.idx * 1.05));
        else angleZ = sp.side * (0.46 + 0.08 * Math.sin(animSec * 0.55 + sp.idx));
      }
      const len = 18.0 + sp.idx * 4.5 + (this.still ? 0 : mid * 4.0);
      const wid = this.still ? 0.92 : 0.92 + mid * 0.24 + fever * 0.16;

      sp.sceneMesh.position.set(sp.baseX, 0.2, sp.baseZ);
      sp.sceneMesh.rotation.set(-0.18, 0, angleZ);
      sp.sceneMesh.scale.set(wid, len, 1);
      sp.sceneMat.uniforms.uColor.value.copy(this.colorPrimary);
      sp.sceneMat.uniforms.uAccent.value.copy(this.colorSecondary);
      sp.sceneMat.uniforms.uTime.value = animSec;
      sp.sceneMat.uniforms.uGain.value = spotBaseGain;

      sp.bloomMesh.position.copy(sp.sceneMesh.position);
      sp.bloomMesh.rotation.copy(sp.sceneMesh.rotation);
      sp.bloomMesh.scale.copy(sp.sceneMesh.scale);
      sp.bloomMat.uniforms.uColor.value.copy(this.colorPrimary);
      sp.bloomMat.uniforms.uAccent.value.copy(this.colorSecondary);
      sp.bloomMat.uniforms.uTime.value = animSec;
      sp.bloomMat.uniforms.uGain.value = spotBloomGain;
    }

    // 2B) Update Sweeping Concert Lasers
    const laserDir = directive?.laserIntensity ?? 0.55;
    const laserPat = directive?.laserPattern ?? 'sweep';
    const laserEnergy =
      Math.min(1.15, laserDir * (0.32 + 0.52 * high + 0.32 * onset + 0.28 * fever + 0.35 * stage.burstLight)) *
      dimMask *
      (this.reducedFlash ? 0.18 : 1);
    this.lastLaserIntensity = laserEnergy;
    const laserBloomGain = this.reducedFlash ? 0 : Math.min(0.82, laserEnergy * 0.62 * bloomMult);

    for (const ls of this.lasers) {
      const showLaser = ls.idx < maxLaserPairs;
      ls.sceneMesh.visible = showLaser;
      ls.bloomMesh.visible = showLaser && bloomMult > 0.005 && !this.reducedFlash;
      if (!showLaser) continue;

      let angleZ = ls.side * (0.35 + ls.idx * 0.12);
      if (!this.still && !this.reducedFlash) {
        if (laserPat === 'cross') angleZ = ls.side * (0.26 + 0.36 * Math.sin(animSec * 3.1 + ls.idx * 1.4));
        else if (laserPat === 'fan') angleZ = ls.side * (0.18 + ls.idx * 0.18 + 0.14 * Math.sin(animSec * 1.9 + ls.idx));
        else if (laserPat === 'pulse') angleZ = ls.side * (0.32 + 0.12 * Math.cos(animSec * 4.0 + ls.idx * 0.9));
        else angleZ = ls.side * (0.38 + 0.26 * Math.sin(animSec * 1.7 + ls.idx * 1.1));
      }
      const len = 21.0 + ls.idx * 4.0;
      const pulseGain = laserPat === 'pulse' && !this.reducedFlash && !this.still ? laserEnergy * (0.65 + 0.45 * onset) : laserEnergy;

      ls.sceneMesh.position.set(ls.baseX, 1.4, ls.baseZ);
      ls.sceneMesh.rotation.set(-0.15, 0, angleZ);
      ls.sceneMesh.scale.set(this.still ? 1.0 : 1.0 + onset * 0.22, len, 1);
      ls.sceneMat.uniforms.uColor.value.copy(this.colorAccent);
      ls.sceneMat.uniforms.uAccent.value.copy(this.colorPrimary);
      ls.sceneMat.uniforms.uTime.value = animSec;
      ls.sceneMat.uniforms.uGain.value = pulseGain * 0.48;

      ls.bloomMesh.position.copy(ls.sceneMesh.position);
      ls.bloomMesh.rotation.copy(ls.sceneMesh.rotation);
      ls.bloomMesh.scale.copy(ls.sceneMesh.scale);
      ls.bloomMat.uniforms.uColor.value.copy(this.colorAccent);
      ls.bloomMat.uniforms.uAccent.value.copy(this.colorPrimary);
      ls.bloomMat.uniforms.uTime.value = animSec;
      ls.bloomMat.uniforms.uGain.value = laserBloomGain;
    }

    // 3) Update 16 Audio-Reactive 3D EQ Pillars (frozen architectural heights under `still`)
    let eqSum = 0;
    const eqSceneGain = (0.36 + 0.18 * stage.glow + 0.14 * fever) * dimMask * (this.reducedFlash ? 0.46 : 1);
    const eqBloomGain = Math.min(0.68, eqSceneGain * 0.62 * bloomMult);
    for (const eq of this.eqPillars) {
      const depthTaper = 0.65 + 0.45 * (eq.barIndex / Math.max(1, CYBER_EQ_PAIRS - 1));
      let level: number;
      let height: number;
      if (this.still) {
        level = 0.35;
        height = 0.6 + 0.85 * depthTaper;
      } else {
        const rawBar = audio ? audio.bars[eq.barIndex] * eqSens : 0;
        // Gentle musical floor pulse when silent so towers remain architectural; FFT audio drives full dramatic height
        const waveFloor = (0.14 + 0.16 * beatPulse) * (0.75 + 0.25 * Math.sin(animSec * 3.2 + eq.barIndex * 0.75));
        level = Math.min(1, Math.max(rawBar, waveFloor));
        const heightScale = this.reducedFlash ? 0.52 : 1.0;
        height = 0.50 + level * (2.5 + fever * 0.5) * depthTaper * heightScale;
      }
      eqSum += level;

      eq.sceneMesh.position.set(eq.baseX, -0.2, eq.baseZ);
      eq.sceneMesh.scale.set(1, height, 1);
      eq.sceneMat.uniforms.uPrimary.value.copy(this.colorPrimary);
      eq.sceneMat.uniforms.uSecondary.value.copy(this.colorSecondary);
      eq.sceneMat.uniforms.uAccent.value.copy(this.colorAccent);
      eq.sceneMat.uniforms.uLevel.value = level;
      eq.sceneMat.uniforms.uOnset.value = onset;
      eq.sceneMat.uniforms.uGain.value = eqSceneGain;

      eq.bloomMesh.position.copy(eq.sceneMesh.position);
      eq.bloomMesh.scale.copy(eq.sceneMesh.scale);
      eq.bloomMat.uniforms.uPrimary.value.copy(this.colorPrimary);
      eq.bloomMat.uniforms.uSecondary.value.copy(this.colorSecondary);
      eq.bloomMat.uniforms.uAccent.value.copy(this.colorAccent);
      eq.bloomMat.uniforms.uLevel.value = level;
      eq.bloomMat.uniforms.uOnset.value = onset;
      eq.bloomMat.uniforms.uGain.value = eqBloomGain;
    }
    this.lastEqMean = eqSum / Math.max(1, this.eqPillars.length);

    // 4) Update GPU-Instanced 3D Warp Speed Beams (replaces legacy 2D CSS .stage-lines)
    const dirWarp = directive?.warpIntensity ?? 0.25;
    const rawWarp = Math.max(stage.lines, stage.burstLight * 0.85, fever * 0.58 + smoothStageLift * 0.45, dirWarp * (0.3 + 0.7 * high));
    const warpIntensity = this.still ? 0 : Math.min(this.reducedFlash ? 0.25 : 1.0, rawWarp * dimMask);
    this.lastWarpIntensity = warpIntensity;

    const showWarp = warpIntensity > 0.01;
    this.warpSceneMesh.visible = showWarp;
    this.warpBloomMesh.visible = showWarp && bloomMult > 0.005 && !this.reducedFlash;
    if (showWarp) {
      const stretch = Math.min(1, stage.lines * 0.7 + fever * 0.45 + stage.burstLight * 0.6 + high * 0.35);
      this.warpSceneMat.uniforms.uScroll.value = this.warpScroll;
      this.warpSceneMat.uniforms.uIntensity.value = warpIntensity;
      this.warpSceneMat.uniforms.uStretch.value = stretch;
      this.warpSceneMat.uniforms.uPrimary.value.copy(this.colorPrimary);
      this.warpSceneMat.uniforms.uAccent.value.copy(this.colorAccent);
      this.warpSceneMat.uniforms.uGain.value = this.reducedFlash ? 0.34 : 0.86;

      this.warpBloomMat.uniforms.uScroll.value = this.warpScroll;
      this.warpBloomMat.uniforms.uIntensity.value = warpIntensity;
      this.warpBloomMat.uniforms.uStretch.value = stretch;
      this.warpBloomMat.uniforms.uPrimary.value.copy(this.colorPrimary);
      this.warpBloomMat.uniforms.uAccent.value.copy(this.colorAccent);
      this.warpBloomMat.uniforms.uGain.value = Math.min(0.88, 0.78 * bloomMult);
    }

    // 5) Update Dual Outer Track Rail Underglow Strips
    const railGain = (0.36 + 0.24 * subBass + 0.20 * fever + 0.15 * onset) * dimMask * (this.reducedFlash ? 0.48 : 1);
    const railBloomGain = Math.min(0.55, railGain * 0.45 * bloomMult);
    this.colorScratch.copy(this.colorPrimary).lerp(this.colorAccent, fever * 0.45);
    for (const ug of this.underglows) {
      ug.sceneMat.uniforms.uPrimary.value.copy(this.colorScratch);
      ug.sceneMat.uniforms.uAccent.value.copy(this.colorAccent);
      ug.sceneMat.uniforms.uTime.value = animSec;
      ug.sceneMat.uniforms.uSubBass.value = subBass;
      ug.sceneMat.uniforms.uFever.value = fever;
      ug.sceneMat.uniforms.uGain.value = railGain;

      ug.bloomMat.uniforms.uPrimary.value.copy(this.colorScratch);
      ug.bloomMat.uniforms.uAccent.value.copy(this.colorAccent);
      ug.bloomMat.uniforms.uTime.value = animSec;
      ug.bloomMat.uniforms.uSubBass.value = subBass;
      ug.bloomMat.uniforms.uFever.value = fever;
      ug.bloomMat.uniforms.uGain.value = railBloomGain;
    }
  }

  reset(): void {
    this.gateScroll = 0;
    this.warpScroll = 0;
    this.lastPerfMs = 0;
    this.lastActive = false;
    this.lastWarpIntensity = 0;
    this.lastLaserIntensity = 0;
    this.lastEqMean = 0;
    this.lastFeverTier = 0;
    this.smoothFeverTier = 0;
    this.sceneGroup.visible = false;
    this.bloomGroup.visible = false;
  }

  dispose(): void {
    this.sceneGroup.removeFromParent();
    this.bloomGroup.removeFromParent();
    this.trackOccluderGeo.dispose();
    this.trackOccluderMat.dispose();
    this.archGeo.dispose();
    this.spotGeo.dispose();
    this.laserGeo.dispose();
    this.eqGeo.dispose();
    this.warpGeo.dispose();
    this.railGeo.dispose();
    this.warpSceneMat.dispose();
    this.warpBloomMat.dispose();
    for (const e of [...this.gates, ...this.spotlights, ...this.lasers, ...this.eqPillars, ...this.underglows]) {
      e.sceneMat.dispose();
      e.bloomMat.dispose();
    }
  }
}
