import * as THREE from 'three';
import type { AudioReactorFrame } from '../audio/audioReactor';
import type { StageDirective } from '../stage/aiDirector';
import type { StageState } from '../stage/sample';
import { FEVER_STAGE_SPECS, type FeverStageTier } from './cinematicFx';
import type { FxQuality } from './postFx';
import type { VfxTextureSet } from './vfxTextures';

/**
 * Hyper-Velocity 3D Cyber Stage (`CyberStage3D`) — Streamlined Commercial Arcade Architecture.
 *
 * Designed strictly for maximum velocity sensation, clean visual negative space, zero Rising-Sun
 * radial rays, and bit-exact note readability:
 *   1. Rail-Integrated 3-Band Audio Glow Bars (Option B): 3 sleek, low-profile longitudinal energy
 *      bars per rail (6 total: Near=Bass, Mid=Mid, Far=High) hugging immediately outside the outer
 *      track rails with smooth exponential attack/release (replaces busy 16 floating EQ pillars).
 *   2. Gear-Flank & Rail-Side 3D Slipstream Particles (GPU-Instanced, 280 streaks): aerodynamic
 *      velocity-stretched light particles roaring down both rail flanks and flaring subtly around
 *      the gear deck into the camera periphery, synced to HI_SPEED, BPM, combo & FEVER.
 *   3. Peripheral Hyper-Speed 3D Warp Streaks (GPU-Instanced, 144 beams): multi-layer Z-parallax
 *      speed streaks confined to the outer peripheral vision corridor (keeping the central track
 *      & HUD dark, clean, and >= 7:1 WCAG readable).
 *   4. Outer Track Rail High-Speed Aero Underglow & Speed Ticks: narrow rail-edge optical strips
 *      with HI_SPEED-synced speed ticks rushing past the track rails.
 *
 * Retired elements (zero geometry / zero draw calls):
 *   - 3D neon tunnel gate arches (`gates`), single-point volumetric spotlights, fan lasers,
 *     and floating 16-tower rainbow EQ stacks.
 *
 * Strict Safety & Toggle Guarantees:
 *   - Completely hidden (`visible = false`, 0 draw calls) whenever `stage === null` (`stageFx === 'off'`)
 *     OR `arenaEnabled === false` (`stageBackdrop === false`).
 *   - All outer stage HDR bloom is masked behind `trackOccluder` (`renderOrder = -0.2`) so lanes stay dark.
 *   - `prefers-reduced-motion` (`still`): hides slipstream & warp streaks, freezes rail glow & 3-band trim (0/255 diff).
 *   - `reducedFlash`: scales down particles/streaks & disables bloom spikes to stay strictly <= 11,000px WCAG window.
 */

export const CYBER_EQ_BANDS = 3; // 3 pairs = 6 rail-hugging bands (Sub/Bass, Mid, High)
export const SLIPSTREAM_PARTICLE_COUNT = 280;
export const WARP_BEAM_COUNT = 144;

export interface CyberStageStats {
  active: boolean;
  eqBandCount: number;
  slipstreamCount: number;
  warpCount: number;
  warpIntensity: number;
  slipstreamIntensity: number;
  eqMean: number;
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

// ── 1) Option B: Rail-Hugging 3-Band Longitudinal Audio Glow Bar Shader ──────────

export const CYBER_RAIL_EQ_FRAGMENT = `precision highp float;
in vec2 vUv;
in float vViewZ;

uniform vec3 uPrimary;
uniform vec3 uSecondary;
uniform vec3 uAccent;
uniform float uLevel;
uniform float uFever;
uniform float uTime;
uniform float uGain;
uniform float uSide;       // -1 = left rail, +1 = right rail
uniform float uBandMix;    // 0 = bass (near), 0.5 = mid, 1 = high (far)
uniform float uOutputSrgb;

out vec4 outColor;
${LINEAR_TO_SRGB_GLSL}

void main() {
  if (uGain <= 0.004) discard;
  // outward: 0 = flush against outer rail edge, 1 = far outward tip away from track
  float outward = uSide > 0.0 ? vUv.x : (1.0 - vUv.x);
  // Crisp inner optical rim hugging rail + smooth exponential outward feather (expands only outward)
  float reach = 0.24 + 0.72 * uLevel;
  float innerRim = exp(-pow(outward * 14.0, 2.0)) * (0.45 + 0.55 * uLevel);
  float glowBody = smoothstep(0.0, 0.06, outward) * exp(-max(0.0, outward - 0.06) * (3.6 / max(0.32, reach)));
  // Smooth end caps along segment length (vUv.y: 0..1) so the 3 rail bands look machined and seamless
  float endFade = smoothstep(0.0, 0.12, vUv.y) * smoothstep(1.0, 0.88, vUv.y);
  // Subtle longitudinal energy flow (frozen when uTime == 0 under still)
  float flow = 0.84 + 0.16 * sin(vUv.y * 9.42477 - uTime * 3.8);
  float shape = (innerRim * 1.15 + glowBody * (0.35 + 0.65 * uLevel)) * endFade * flow;
  if (shape <= 0.004) discard;

  vec3 bandCol = mix(uPrimary, uSecondary, uBandMix * 0.65);
  bandCol = mix(bandCol, uAccent, clamp(uFever * 0.45 + uLevel * 0.25, 0.0, 0.72));
  vec3 col = mix(bandCol, vec3(1.0), clamp(innerRim * 0.48 * uLevel, 0.0, 0.62));
  vec3 lit = col * shape * uGain;
  if (uOutputSrgb > 0.5) lit = linearToSrgb(lit);
  outColor = vec4(lit, 1.0);
}`;

// ── 2) GPU-Instanced Gear-Flank & Rail-Side 3D Slipstream Particles Shader ───────

export const CYBER_SLIPSTREAM_VERTEX = `precision highp float;
in vec3 position; // unit quad (-0.5..0.5, 0, -0.5..0.5)
in vec2 uv;
in vec3 aAnchor;  // x = signed rail flank X, y = elevation Y, z = initial phase 0..1
in vec3 aSpec;    // x = base length, y = width, z = speed multiplier
in vec3 aMisc;    // x = color mix (0..1), y = gear aero flare, z = seed

uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform float uScroll;
uniform float uTrackLen;
uniform float uStretch;

out vec2 vUv;
out float vAlpha;
out float vColorMix;

void main() {
  vUv = uv;
  vColorMix = aMisc.x;

  // Particle rushes from far horizon (-trackLen*1.12) past the gear deck (+6.8) toward camera
  float phase = fract(aAnchor.z + uScroll * aSpec.z);
  float zMin = -uTrackLen * 1.12;
  float zMax = 6.8;
  float z = mix(zMin, zMax, phase);

  // Aerodynamic slipstream flare as particles whip past the judge line & gear body (z > -3.5)
  float sideSign = aAnchor.x >= 0.0 ? 1.0 : -1.0;
  float nearGear = smoothstep(-3.8, 5.2, z);
  float xCenter = aAnchor.x + sideSign * aMisc.y * nearGear * (0.45 + 0.55 * uStretch);
  float yCenter = aAnchor.y + nearGear * 0.18 * (aMisc.z - 0.35);

  // Velocity stretch intensifies dramatically as particle nears the gear & as HI_SPEED/FEVER rise
  float len = aSpec.x * (0.65 + 2.35 * uStretch) * (0.7 + 0.65 * nearGear);
  float wid = aSpec.y * (0.85 + 0.35 * nearGear);

  // Build billboarded streak quad facing slightly inward toward the track/camera
  vec3 worldPos = vec3(
    xCenter + position.x * wid,
    yCenter + position.y * wid,
    z + position.z * len
  );

  float fadeIn = smoothstep(0.0, 0.14, phase);
  float fadeOut = smoothstep(1.0, 0.88, phase);
  vAlpha = fadeIn * fadeOut;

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
uniform float uOutputSrgb;

out vec4 outColor;
${LINEAR_TO_SRGB_GLSL}

void main() {
  if (uIntensity <= 0.005 || vAlpha <= 0.005) discard;
  // vUv.y: 1 = leading comet head (toward camera/gear), 0 = trailing aerodynamic tail
  float across = abs(vUv.x - 0.5) * 2.0;
  float coreW = exp(-across * across * 11.5);
  float head = exp(-pow((1.0 - vUv.y) * 5.0, 2.0));
  float tail = smoothstep(0.0, 0.88, vUv.y) * smoothstep(1.0, 0.88, vUv.y) * 0.72;
  float shape = (head * 1.15 + tail) * coreW * vAlpha;
  if (shape <= 0.004) discard;

  vec3 base = mix(uPrimary, mix(uSecondary, uAccent, 0.55), vColorMix);
  vec3 col = mix(base, vec3(1.0), clamp(head * 0.72 * coreW, 0.0, 0.82));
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

uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform float uScroll;
uniform float uTrackLen;
uniform float uStretch;

out vec2 vUv;
out float vAlpha;
out float vColorMix;

void main() {
  vUv = uv;
  vColorMix = aSpec.z;
  float speedMul = 0.72 + 0.72 * fract(aAnchor.z * 7.31);
  float phase = fract(aAnchor.z + uScroll * speedMul);
  float zMin = -uTrackLen * 1.25;
  float zMax = 6.5;
  float z = mix(zMin, zMax, phase);

  float len = aSpec.x * (0.75 + 2.15 * uStretch);
  float wid = aSpec.y;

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
  vAlpha = fadeIn * fadeOut;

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
  float core = exp(-across * across * 10.5);
  float tip = smoothstep(0.0, 0.20, vUv.y) * smoothstep(1.0, 0.76, vUv.y);
  float headHot = smoothstep(0.55, 0.92, vUv.y) * smoothstep(1.0, 0.92, vUv.y);
  float shape = core * (tip * 0.82 + headHot * 0.55) * vAlpha;
  if (shape <= 0.004) discard;

  vec3 col = mix(uPrimary, uAccent, vColorMix);
  col = mix(col, vec3(1.0), clamp(headHot * 0.65 * core, 0.0, 0.72));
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
uniform vec3 uAccent;
uniform float uTime;
uniform float uScroll;
uniform float uSubBass;
uniform float uFever;
uniform float uGain;
uniform float uTrackLen;
uniform float uSide;       // -1 = left rail, +1 = right rail
uniform float uOutputSrgb;

out vec4 outColor;
${LINEAR_TO_SRGB_GLSL}

void main() {
  if (uGain <= 0.004) discard;
  // vUv.x: 0..1 across narrow outer rail strip; outward = 0 flush against rail, 1 outer feather
  float outward = uSide > 0.0 ? vUv.x : (1.0 - vUv.x);
  float across = smoothstep(0.0, 0.14, outward) * exp(-max(0.0, outward - 0.14) * 5.2);
  // HI_SPEED-synced optical speed ticks rushing backward along the outer rail edge
  float tickPhase = fract(vUv.y * 18.0 - uScroll * 9.5);
  float speedTick = pow(smoothstep(0.0, 0.18, tickPhase) * smoothstep(0.55, 0.18, tickPhase), 2.0) * smoothstep(0.75, 0.10, outward);
  float flow = texture(uFlowTex, vec2(outward * 1.15, vUv.y * 4.5 - uScroll * 2.4)).b;
  float depthFade = smoothstep(0.0, 0.08, vUv.y) * smoothstep(1.0, 0.88, vUv.y);
  float energy = across * (0.48 + 0.34 * flow + 0.42 * speedTick + 0.30 * uSubBass) * depthFade;
  if (energy <= 0.004) discard;

  vec3 col = mix(uPrimary, uAccent, clamp(uFever * 0.55 + speedTick * 0.22, 0.0, 0.78));
  col = mix(col, vec3(1.0), clamp(speedTick * 0.45 * across, 0.0, 0.55));
  vec3 lit = col * energy * uGain;
  if (uOutputSrgb > 0.5) lit = linearToSrgb(lit);
  outColor = vec4(lit, 1.0);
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
  // Tilted slightly inward (35 deg) so horizontal ribbon stays visible from the angled track camera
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
    // Low hugging aero streams right beside the rails and gear body (y = -0.15..1.45)
    const y = -0.15 + Math.pow(hash01(i, 5.1), 1.6) * 1.6;
    const zPhase = hash01(i, 6.7);

    const len = 0.65 + hash01(i, 8.3) * 1.55;
    const wid = 0.022 + hash01(i, 9.9) * 0.030;
    const speedMul = 0.85 + hash01(i, 11.1) * 0.85;

    const colorMix = hash01(i, 13.7);
    const aeroFlare = 0.45 + hash01(i, 15.3) * 1.35;
    const seed = hash01(i, 17.9);

    anchors[i * 3] = x;
    anchors[i * 3 + 1] = y;
    anchors[i * 3 + 2] = zPhase;
    specs[i * 3] = len;
    specs[i * 3 + 1] = wid;
    specs[i * 3 + 2] = speedMul;
    misc[i * 3] = colorMix;
    misc[i * 3 + 1] = aeroFlare;
    misc[i * 3 + 2] = seed;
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

  for (let i = 0; i < WARP_BEAM_COUNT; i++) {
    // Strictly outer peripheral arcs (left & right wings + high upper arch, never blocking track or side HUD)
    const side = i % 2 === 0 ? -1 : 1;
    const rBand = hash01(i, 1.1);
    const radiusX = halfW + 4.4 + rBand * 9.4;
    const angle = (hash01(i, 2.3) - 0.22) * Math.PI * 0.72; // predominantly outer wing & upper peripheral sky
    const x = side * (radiusX * Math.max(0.58, Math.cos(angle * 0.55)));
    const y = Math.max(-0.4, Math.sin(angle) * (4.2 + rBand * 5.8) + 1.4);
    const zPhase = hash01(i, 3.7);

    const len = 1.8 + hash01(i, 5.1) * 4.0;
    const wid = 0.020 + hash01(i, 7.3) * 0.030;
    const colorMix = hash01(i, 9.7);

    anchors[i * 3] = x;
    anchors[i * 3 + 1] = y;
    anchors[i * 3 + 2] = zPhase;
    specs[i * 3] = len;
    specs[i * 3 + 1] = wid;
    specs[i * 3 + 2] = colorMix;
  }

  geo.setAttribute('aAnchor', new THREE.InstancedBufferAttribute(anchors, 3));
  geo.setAttribute('aSpec', new THREE.InstancedBufferAttribute(specs, 3));
  geo.instanceCount = WARP_BEAM_COUNT;
  return geo;
}

interface DualEntry {
  sceneMesh: THREE.Mesh;
  bloomMesh: THREE.Mesh;
  sceneMat: THREE.RawShaderMaterial;
  bloomMat: THREE.RawShaderMaterial;
}

interface RailEqEntry extends DualEntry {
  side: -1 | 1;
  bandIndex: 0 | 1 | 2;
  baseX: number;
  baseZ: number;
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

  private readonly railEqBars: RailEqEntry[] = [];
  private readonly underglows: DualEntry[] = [];
  private readonly slipSceneMesh: THREE.Mesh;
  private readonly slipBloomMesh: THREE.Mesh;
  private readonly slipSceneMat: THREE.RawShaderMaterial;
  private readonly slipBloomMat: THREE.RawShaderMaterial;
  private readonly warpSceneMesh: THREE.Mesh;
  private readonly warpBloomMesh: THREE.Mesh;
  private readonly warpSceneMat: THREE.RawShaderMaterial;
  private readonly warpBloomMat: THREE.RawShaderMaterial;

  private readonly railEqGeo: THREE.PlaneGeometry;
  private readonly slipGeo: THREE.InstancedBufferGeometry;
  private readonly warpGeo: THREE.InstancedBufferGeometry;
  private readonly railGeo: THREE.PlaneGeometry;

  private readonly reducedFlash: boolean;
  private readonly still: boolean;
  private readonly railEqBaseWidth = 0.34;

  // Smoothed 3-band EQ envelopes (fast attack, silky release -> zero jitter!)
  private readonly smoothBands = new Float32Array(CYBER_EQ_BANDS);

  // Reusable scratch colors (zero per-frame heap allocation)
  private readonly colorPrimary = new THREE.Color(0x37e2ff);
  private readonly colorSecondary = new THREE.Color(0x7a5cff);
  private readonly colorAccent = new THREE.Color(0xff3ca6);
  private readonly colorScratch = new THREE.Color();
  private readonly feverColorScratch = new THREE.Color();

  private slipScroll = 0;
  private warpScroll = 0;
  private railScroll = 0;
  private lastPerfMs = 0;
  private lastActive = false;
  private lastWarpIntensity = 0;
  private lastSlipIntensity = 0;
  private lastEqMean = 0;
  private lastArchitecture = 'velocity-corridor';
  private lastFeverTier: FeverStageTier = 0;
  private smoothFeverTier = 0;

  constructor(
    scene: THREE.Scene,
    bloomScene: THREE.Scene,
    textures: VfxTextureSet,
    options: CyberStageOptions,
  ) {
    this.reducedFlash = options.reducedFlash;
    this.still = options.still;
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

    // 1) Option B: Rail-Hugging 3-Band Audio Glow Bars (3 pairs = 6 low-profile strips flush outside rails)
    const segLen = (options.trackLength * 0.88) / CYBER_EQ_BANDS;
    this.railEqGeo = new THREE.PlaneGeometry(this.railEqBaseWidth, segLen * 0.94).rotateX(-Math.PI / 2);
    // Shift geometry pivot so X=0 sits flush against the outer rail edge (scales purely outward away from track)
    const zNearStart = -options.trackLength * 0.08;
    for (let b = 0; b < CYBER_EQ_BANDS; b++) {
      const bandIndex = b as 0 | 1 | 2;
      const zCenter = zNearStart - (b + 0.5) * segLen;
      const bandMix = b / Math.max(1, CYBER_EQ_BANDS - 1);
      for (const side of [-1, 1] as const) {
        const baseX = side * (halfW + options.railOuter + this.railEqBaseWidth * 0.5 + 0.03);
        const sMat = makeAdditiveMat(BASIC_VERTEX, CYBER_RAIL_EQ_FRAGMENT, {
          uPrimary: { value: this.colorPrimary.clone() },
          uSecondary: { value: this.colorSecondary.clone() },
          uAccent: { value: this.colorAccent.clone() },
          uLevel: { value: 0.15 },
          uFever: { value: 0 },
          uTime: { value: 0 },
          uGain: { value: 0.55 },
          uSide: { value: side },
          uBandMix: { value: bandMix },
          uOutputSrgb: { value: 1 },
        });
        const bMat = makeAdditiveMat(BASIC_VERTEX, CYBER_RAIL_EQ_FRAGMENT, {
          uPrimary: { value: this.colorPrimary.clone() },
          uSecondary: { value: this.colorSecondary.clone() },
          uAccent: { value: this.colorAccent.clone() },
          uLevel: { value: 0.15 },
          uFever: { value: 0 },
          uTime: { value: 0 },
          uGain: { value: 0.72 },
          uSide: { value: side },
          uBandMix: { value: bandMix },
          uOutputSrgb: { value: 0 },
        });
        const sMesh = new THREE.Mesh(this.railEqGeo, sMat);
        sMesh.position.set(baseX, 0.014, zCenter);
        sMesh.renderOrder = 0.45;
        const bMesh = new THREE.Mesh(this.railEqGeo, bMat);
        bMesh.position.copy(sMesh.position);
        bMesh.renderOrder = 0.45;
        this.sceneGroup.add(sMesh);
        this.bloomGroup.add(bMesh);
        this.railEqBars.push({ sceneMesh: sMesh, bloomMesh: bMesh, sceneMat: sMat, bloomMat: bMat, side, bandIndex, baseX, baseZ: zCenter });
      }
    }

    // 2) GPU-Instanced Gear-Flank & Rail-Side 3D Slipstream Particles (280 streaks rushing past the gear)
    this.slipGeo = buildSlipstreamGeometry(halfW, options.railOuter);
    this.slipSceneMat = makeAdditiveMat(CYBER_SLIPSTREAM_VERTEX, CYBER_SLIPSTREAM_FRAGMENT, {
      uScroll: { value: 0 },
      uTrackLen: { value: options.trackLength },
      uStretch: { value: 0.5 },
      uPrimary: { value: this.colorPrimary.clone() },
      uSecondary: { value: this.colorSecondary.clone() },
      uAccent: { value: this.colorAccent.clone() },
      uIntensity: { value: 0 },
      uGain: { value: 0.85 },
      uOutputSrgb: { value: 1 },
    });
    this.slipBloomMat = makeAdditiveMat(CYBER_SLIPSTREAM_VERTEX, CYBER_SLIPSTREAM_FRAGMENT, {
      uScroll: { value: 0 },
      uTrackLen: { value: options.trackLength },
      uStretch: { value: 0.5 },
      uPrimary: { value: this.colorPrimary.clone() },
      uSecondary: { value: this.colorSecondary.clone() },
      uAccent: { value: this.colorAccent.clone() },
      uIntensity: { value: 0 },
      uGain: { value: 1.05 },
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
      uPrimary: { value: this.colorPrimary.clone() },
      uAccent: { value: this.colorAccent.clone() },
      uGain: { value: 0.82 },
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

    // 4) Dual Outer Track Rail High-Speed Aero Underglow & Speed Ticks (renderOrder 0.5 strictly hugging rail rim)
    const railLen = options.trackLength + 10;
    const stripW = 0.44;
    this.railGeo = new THREE.PlaneGeometry(stripW, railLen).rotateX(-Math.PI / 2);
    for (const side of [-1, 1] as const) {
      const sMat = makeAdditiveMat(BASIC_VERTEX, CYBER_UNDERGLOW_FRAGMENT, {
        uFlowTex: { value: textures.flow },
        uPrimary: { value: this.colorPrimary.clone() },
        uAccent: { value: this.colorAccent.clone() },
        uTime: { value: 0 },
        uScroll: { value: 0 },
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
        uScroll: { value: 0 },
        uSubBass: { value: 0 },
        uFever: { value: 0 },
        uGain: { value: 0.92 },
        uTrackLen: { value: options.trackLength },
        uSide: { value: side },
        uOutputSrgb: { value: 0 },
      });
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

  get stats(): CyberStageStats {
    return {
      active: this.lastActive,
      eqBandCount: this.railEqBars.length,
      slipstreamCount: SLIPSTREAM_PARTICLE_COUNT,
      warpCount: WARP_BEAM_COUNT,
      warpIntensity: this.lastWarpIntensity,
      slipstreamIntensity: this.lastSlipIntensity,
      eqMean: this.lastEqMean,
      architecture: this.lastArchitecture,
      feverTier: this.lastFeverTier,
    };
  }

  /**
   * Updates all 4 velocity-focused 3D cyber-stage layers from real-time FFT audio, stage state, AI directive,
   * player HI_SPEED factor, and Phase 5 FEVER tier.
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
      return;
    }

    const dtSec = this.lastPerfMs > 0 ? Math.min(0.1, Math.max(0, (perfNow - this.lastPerfMs) / 1000)) : 0.016;
    this.lastPerfMs = perfNow;
    const tSec = perfNow / 1000;
    const animSec = this.still ? 0 : tSec;
    const rawSpeedFactor = Math.max(0.5, Math.min(2.2, stageSpeed));
    const speedFactor = this.reducedFlash ? Math.min(1.0, rawSpeedFactor) : rawSpeedFactor;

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
    this.slipGeo.instanceCount = maxSlip;
    this.warpGeo.instanceCount = maxWarp;

    // Resolve palette colors: blend AI Stage Director palette with song hueShift & FEVER tier evolution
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

    const tierStep = this.still ? 1 : Math.min(1, dtSec * 5.0);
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

    // Audio signals: smoothly damped 3-band energy (frozen under `still`)
    const beatPulse = this.still ? 0 : Math.max(0, Math.min(1, stage.pulse * 0.55));
    const eqSens = directive?.eqSensitivity ?? 1.0;
    const subBass = this.still ? 0 : Math.min(1, Math.max((audio?.subBass ?? 0) * eqSens, beatPulse * 0.22));
    const bass = this.still ? 0 : Math.min(1, Math.max((audio?.bass ?? 0) * eqSens, beatPulse * 0.25));
    const mid = this.still ? 0 : Math.min(1, Math.max((audio?.mid ?? 0) * eqSens, stage.glow * 0.2));
    const high = this.still ? 0 : Math.min(1, Math.max((audio?.high ?? 0) * eqSens, stage.fever * 0.3 + stage.burstLight * 0.35));

    const dimMask = Math.max(0.16, 1 - stage.dim * 0.8);
    const fever = Math.max(stage.fever, effTier > 0.01 ? 0.35 * Math.min(1, effTier) + effTier * 0.16 : 0);
    this.lastArchitecture = directive?.architecture ?? 'velocity-corridor';

    // Advance HI_SPEED-synced velocity scrolls cleanly (frozen under `still` or pause)
    const basePace = Math.max(0.45, stage.speed) * (0.65 + 0.35 * speedFactor);
    if (moving && !this.still) {
      const slipPace = (0.95 + stage.lines * 0.9 + fever * 0.65 + smoothWarpBoost * 0.8 + stage.burstLight * 0.7) * basePace;
      const warpPace = (0.85 + stage.lines * 1.15 + fever * 0.6 + smoothWarpBoost + stage.burstLight * 0.9) * basePace;
      this.slipScroll = (this.slipScroll + dtSec * slipPace) % 1;
      this.warpScroll = (this.warpScroll + dtSec * warpPace) % 1;
      this.railScroll = (this.railScroll + dtSec * (0.65 + 0.55 * speedFactor + fever * 0.35)) % 1;
    }

    // 1) Update Option B Rail-Hugging 3-Band Glow Bars (smooth exponential release -> sleek, never jittery)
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

    const eqSceneGain = (0.42 + 0.24 * stage.glow + 0.18 * fever) * dimMask * (this.reducedFlash ? 0.48 : 1);
    const eqBloomGain = Math.min(0.75, eqSceneGain * 0.68 * bloomMult);
    for (const bar of this.railEqBars) {
      const lvl = this.smoothBands[bar.bandIndex];
      const scaleX = this.still ? 1.0 : 1.0 + lvl * (this.reducedFlash ? 0.3 : 0.72);
      // Offset center outward as width expands so the inner edge stays razor-flush against the outer rail!
      const extraHalf = ((scaleX - 1.0) * this.railEqBaseWidth) * 0.5;
      const xPos = bar.baseX + bar.side * extraHalf;

      bar.sceneMesh.position.set(xPos, 0.014, bar.baseZ);
      bar.sceneMesh.scale.set(scaleX, 1, 1);
      bar.sceneMat.uniforms.uPrimary.value.copy(this.colorPrimary);
      bar.sceneMat.uniforms.uSecondary.value.copy(this.colorSecondary);
      bar.sceneMat.uniforms.uAccent.value.copy(this.colorAccent);
      bar.sceneMat.uniforms.uLevel.value = lvl;
      bar.sceneMat.uniforms.uFever.value = fever;
      bar.sceneMat.uniforms.uTime.value = animSec;
      bar.sceneMat.uniforms.uGain.value = eqSceneGain;

      bar.bloomMesh.position.copy(bar.sceneMesh.position);
      bar.bloomMesh.scale.copy(bar.sceneMesh.scale);
      bar.bloomMat.uniforms.uPrimary.value.copy(this.colorPrimary);
      bar.bloomMat.uniforms.uSecondary.value.copy(this.colorSecondary);
      bar.bloomMat.uniforms.uAccent.value.copy(this.colorAccent);
      bar.bloomMat.uniforms.uLevel.value = lvl;
      bar.bloomMat.uniforms.uFever.value = fever;
      bar.bloomMat.uniforms.uTime.value = animSec;
      bar.bloomMat.uniforms.uGain.value = eqBloomGain;
    }

    // 2) Update Gear-Flank & Rail-Side 3D Slipstream Particles (continuous aerodynamic rush past the gear)
    const dirWarp = directive?.warpIntensity ?? 0.35;
    const rawSlip = Math.max(
      0.42,
      stage.lines * 0.85,
      stage.glow * 0.65 + bass * 0.35,
      fever * 0.65 + smoothStageLift * 0.4,
      stage.burstLight * 0.85,
      dirWarp * 0.75,
    );
    const slipIntensity = this.still ? 0 : Math.min(this.reducedFlash ? 0.26 : 1.0, rawSlip * dimMask);
    this.lastSlipIntensity = slipIntensity;
    const showSlip = slipIntensity > 0.01;
    this.slipSceneMesh.visible = showSlip;
    this.slipBloomMesh.visible = showSlip && bloomMult > 0.005 && !this.reducedFlash;
    if (showSlip) {
      const slipStretch = Math.min(1.35, 0.3 + 0.35 * speedFactor + stage.lines * 0.45 + fever * 0.35 + stage.burstLight * 0.4);
      this.slipSceneMat.uniforms.uScroll.value = this.slipScroll;
      this.slipSceneMat.uniforms.uStretch.value = slipStretch;
      this.slipSceneMat.uniforms.uIntensity.value = slipIntensity;
      this.slipSceneMat.uniforms.uPrimary.value.copy(this.colorPrimary);
      this.slipSceneMat.uniforms.uSecondary.value.copy(this.colorSecondary);
      this.slipSceneMat.uniforms.uAccent.value.copy(this.colorAccent);
      this.slipSceneMat.uniforms.uGain.value = this.reducedFlash ? 0.26 : 0.48;

      this.slipBloomMat.uniforms.uScroll.value = this.slipScroll;
      this.slipBloomMat.uniforms.uStretch.value = slipStretch;
      this.slipBloomMat.uniforms.uIntensity.value = slipIntensity;
      this.slipBloomMat.uniforms.uPrimary.value.copy(this.colorPrimary);
      this.slipBloomMat.uniforms.uSecondary.value.copy(this.colorSecondary);
      this.slipBloomMat.uniforms.uAccent.value.copy(this.colorAccent);
      this.slipBloomMat.uniforms.uGain.value = Math.min(0.26, 0.22 * bloomMult);
    }

    // 3) Update Peripheral Hyper-Speed 3D Warp Streaks
    const rawWarp = Math.max(
      0.28,
      stage.lines,
      stage.burstLight * 0.85,
      fever * 0.62 + smoothStageLift * 0.45,
      dirWarp * (0.35 + 0.65 * high),
    );
    const warpIntensity = this.still ? 0 : Math.min(this.reducedFlash ? 0.24 : 1.0, rawWarp * dimMask);
    this.lastWarpIntensity = warpIntensity;
    const showWarp = warpIntensity > 0.01;
    this.warpSceneMesh.visible = showWarp;
    this.warpBloomMesh.visible = showWarp && bloomMult > 0.005 && !this.reducedFlash;
    if (showWarp) {
      const stretch = Math.min(1.4, 0.25 + 0.32 * speedFactor + stage.lines * 0.65 + fever * 0.45 + stage.burstLight * 0.5 + high * 0.3);
      this.warpSceneMat.uniforms.uScroll.value = this.warpScroll;
      this.warpSceneMat.uniforms.uIntensity.value = warpIntensity;
      this.warpSceneMat.uniforms.uStretch.value = stretch;
      this.warpSceneMat.uniforms.uPrimary.value.copy(this.colorPrimary);
      this.warpSceneMat.uniforms.uAccent.value.copy(this.colorAccent);
      this.warpSceneMat.uniforms.uGain.value = this.reducedFlash ? 0.24 : 0.44;

      this.warpBloomMat.uniforms.uScroll.value = this.warpScroll;
      this.warpBloomMat.uniforms.uIntensity.value = warpIntensity;
      this.warpBloomMat.uniforms.uStretch.value = stretch;
      this.warpBloomMat.uniforms.uPrimary.value.copy(this.colorPrimary);
      this.warpBloomMat.uniforms.uAccent.value.copy(this.colorAccent);
      this.warpBloomMat.uniforms.uGain.value = Math.min(0.24, 0.20 * bloomMult);
    }

    // 4) Update Dual Outer Track Rail High-Speed Aero Underglow & Speed Ticks
    const railGain = (0.38 + 0.24 * subBass + 0.22 * fever) * dimMask * (this.reducedFlash ? 0.48 : 1);
    const railBloomGain = Math.min(0.55, railGain * 0.46 * bloomMult);
    this.colorScratch.copy(this.colorPrimary).lerp(this.colorAccent, fever * 0.45);
    for (const ug of this.underglows) {
      ug.sceneMat.uniforms.uPrimary.value.copy(this.colorScratch);
      ug.sceneMat.uniforms.uAccent.value.copy(this.colorAccent);
      ug.sceneMat.uniforms.uTime.value = animSec;
      ug.sceneMat.uniforms.uScroll.value = this.still ? 0 : this.railScroll;
      ug.sceneMat.uniforms.uSubBass.value = subBass;
      ug.sceneMat.uniforms.uFever.value = fever;
      ug.sceneMat.uniforms.uGain.value = railGain;

      ug.bloomMat.uniforms.uPrimary.value.copy(this.colorScratch);
      ug.bloomMat.uniforms.uAccent.value.copy(this.colorAccent);
      ug.bloomMat.uniforms.uTime.value = animSec;
      ug.bloomMat.uniforms.uScroll.value = this.still ? 0 : this.railScroll;
      ug.bloomMat.uniforms.uSubBass.value = subBass;
      ug.bloomMat.uniforms.uFever.value = fever;
      ug.bloomMat.uniforms.uGain.value = railBloomGain;
    }
  }

  reset(): void {
    this.slipScroll = 0;
    this.warpScroll = 0;
    this.railScroll = 0;
    this.smoothBands.fill(0);
    this.lastPerfMs = 0;
    this.lastActive = false;
    this.lastWarpIntensity = 0;
    this.lastSlipIntensity = 0;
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
    this.railEqGeo.dispose();
    this.slipGeo.dispose();
    this.warpGeo.dispose();
    this.railGeo.dispose();
    this.slipSceneMat.dispose();
    this.slipBloomMat.dispose();
    this.warpSceneMat.dispose();
    this.warpBloomMat.dispose();
    for (const e of [...this.railEqBars, ...this.underglows]) {
      e.sceneMat.dispose();
      e.bloomMat.dispose();
    }
  }
}
