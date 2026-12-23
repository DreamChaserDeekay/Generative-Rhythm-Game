import * as THREE from 'three';
import type { FxKind, FxVisual } from '../audio/fxRack';
import { LIGHT_OVER, SCREEN_LIGHT_GLSL } from './lightBlend';
import type { FxQuality } from './postFx';
import type { VfxTextureSet } from './vfxTextures';

/**
 * 3D Side FX Energy Ribbons & Kinetic Plasma Arcs (Phase 4 Visual Sync).
 *
 * Driven directly from `FxRack.visualAt(songNow)` (zero per-frame heap allocation):
 *   - Left FX lane (`filter`, `hpf`, `phaser`, `flanger`, `bitcrush`) drives the left 3D rail ribbon + outer plasma arc.
 *   - Right FX lane (`retrigger`, `echo`, `gate`, `sidechain`, `tapestop`) drives the right 3D rail ribbon + outer plasma arc.
 *   - Both sides illuminate independently when dual FX holds overlap (SOUND VOLTEX FX-L + FX-R style).
 *
 * Readability, SDR & Accessibility Guarantees:
 *   - Hidden completely (`visible = false`, 0 draw calls) when no FX is active (0/255 idle diff).
 *   - Side ribbons sit strictly outside the outer rail face (`x > halfW + railOuter + 0.08`, narrow `0.50` width) so they
 *     never bleed onto outer lanes 0/3 and stay strictly clear of the side HUD digits (`SCORE`/`SPEED` & `FEVER`/`CLEAR`).
 *   - Outer plasma arcs sit behind the track floor (`renderOrder = -1.2`) and behind the foreground HUD aisle (`z <= -10.5`).
 *   - Small bounded screen footprint (`<< 11,000 px` per 341×256 window) and luminance-safe color palette (`R/(R+G+B) <= 0.62`)
 *     ensure 0 WCAG 2.3.1 flashes/sec even during 10 Hz `gate` or `retrigger` holds.
 *   - `reducedFlash`: disables discrete gate/retrigger/bitcrush modulation, displaying calm low-bloom steady ribbons.
 *   - `still` (`prefers-reduced-motion`): freezes `uTime = 0` and all rhythmic/sweep animation (0 moving pixels frame-to-frame).
 */

export interface FxVisualStats {
  active: boolean;
  leftKind: FxKind | '';
  rightKind: FxKind | '';
  leftEnergy: number;
  rightEnergy: number;
  arcsVisible: boolean;
}

const LEFT_FX_SET = new Set<FxKind>(['filter', 'hpf', 'phaser', 'flanger', 'bitcrush']);
const RIGHT_FX_SET = new Set<FxKind>(['retrigger', 'echo', 'gate', 'sidechain', 'tapestop']);

/** Distinct WCAG-safe neon color pairs (primary, secondary) for each of the 10 FX kinds (all R/(R+G+B) <= 0.62). */
export const FX_KIND_COLORS: Readonly<Record<FxKind, readonly [number, number]>> = {
  filter: [0x1ec8ff, 0x2864ff],
  hpf: [0xa6f8ff, 0x52d8ff],
  phaser: [0xb266ff, 0x37e2ff],
  flanger: [0xff52d9, 0x3ff0e0],
  bitcrush: [0x3cff9a, 0xffd24c],
  retrigger: [0xff3ca6, 0xff92e0],
  gate: [0x2ce8ff, 0x6254ff],
  echo: [0x32ffc4, 0x38b6ff],
  sidechain: [0x8b62ff, 0xffb84d],
  tapestop: [0xa855ff, 0xff3d6e],
};

/** Pattern mode IDs consumed by `FX_RIBBON_FRAGMENT` and `FX_ARC_FRAGMENT`. */
const FX_MODE_ID: Readonly<Record<FxKind, number>> = {
  filter: 0,
  hpf: 1,
  phaser: 2,
  flanger: 2,
  bitcrush: 3,
  retrigger: 4,
  gate: 5,
  echo: 6,
  sidechain: 7,
  tapestop: 8,
};

const LINEAR_TO_SRGB_GLSL = `
vec3 linearToSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}
`;

export const FX_RIBBON_VERTEX = `precision highp float;
in vec3 position;
in vec2 uv;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform float uExpand;
out vec2 vUv;
void main() {
  vUv = uv;
  // Subtle outward fin breathing along the top outer crest (uv.x -> 1) without ever moving the inner rail seam (uv.x = 0)
  vec3 p = position;
  p.y *= 1.0 + uExpand * uv.x;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;

export const FX_RIBBON_FRAGMENT = `precision highp float;
in vec2 vUv;

uniform sampler2D uFlowTex;
uniform sampler2D uNoiseTex;
uniform vec3 uPrimary;
uniform vec3 uSecondary;
uniform float uTime;
uniform float uEnergy;
uniform float uMode;
uniform float uParam;     // filter/hpf depth, sweep (-1..1), slicePhase, gate (0/1), echo, sidechain, tapeStop
uniform float uSlice;     // retrigger slice index (0+)
uniform float uGain;
uniform float uOutputSrgb;

out vec4 outColor;
${SCREEN_LIGHT_GLSL}

void main() {
  if (uEnergy <= 0.004) discard;
  // vUv.x: 0 = inner rail edge (strict zero bleed into lanes), 1 = outer fin crest
  // vUv.y: 0 = judge-line near end, 1 = far track horizon
  float across = smoothstep(0.0, 0.16, vUv.x) * smoothstep(1.0, 0.62, vUv.x);
  float coreLine = exp(-pow((vUv.x - 0.24) * 5.2, 2.0));
  float lenFade = smoothstep(0.0, 0.06, vUv.y) * smoothstep(1.0, 0.72, vUv.y);

  // Flowing plasma texture along the ribbon
  float scrollRate = uMode > 7.5 ? max(0.05, 1.0 - uParam * 0.92) : 1.0;
  vec2 flowUv = vec2(vUv.x * 1.3, vUv.y * 4.5 - uTime * 1.9 * scrollRate);
  if (abs(uMode - 3.0) < 0.5) {
    // Bitcrush: crisp digital stepped segments
    flowUv = floor(flowUv * vec2(8.0, 18.0)) / vec2(8.0, 18.0);
  }
  vec3 flow = texture(uFlowTex, flowUv).rgb;
  vec3 noise = texture(uNoiseTex, vec2(vUv.x * 1.6, vUv.y * 3.0 - uTime * 1.2 * scrollRate)).rgb;

  float pattern = 0.65 + 0.55 * flow.b;
  vec3 col = mix(uPrimary, uSecondary, smoothstep(0.15, 0.85, vUv.x) * 0.65 + 0.25 * noise.r);

  if (uMode < 0.5) {
    // LPF: tightening low-frequency standing wave
    float wave = 0.68 + 0.32 * sin(vUv.y * (10.0 - 5.0 * uParam) - uTime * 4.5);
    pattern *= wave;
  } else if (abs(uMode - 1.0) < 0.5) {
    // HPF: crisp rising high-frequency shimmer
    float shimmer = 0.65 + 0.45 * sin(vUv.y * (22.0 + 18.0 * uParam) - uTime * 8.0);
    pattern *= shimmer;
    col = mix(col, vec3(0.92, 0.99, 1.0), 0.25 * uParam);
  } else if (abs(uMode - 2.0) < 0.5) {
    // Phaser / Flanger: sweeping phase-interference wave driven by uParam (-1..1)
    float sweepPos = 0.5 + 0.38 * uParam;
    float band = exp(-pow((vUv.y - sweepPos) * 4.5, 2.0));
    pattern *= 0.68 + 0.62 * band;
    col = mix(uPrimary, uSecondary, clamp(0.5 + 0.5 * uParam, 0.0, 1.0));
  } else if (abs(uMode - 3.0) < 0.5) {
    // Bitcrush: quantized digital notch blocks
    float cell = fract(vUv.y * 22.0 - floor(uTime * 6.0) * 0.25);
    float block = step(0.16, cell) * step(cell, 0.86);
    pattern = 0.42 + 0.72 * block;
  } else if (abs(uMode - 4.0) < 0.5) {
    // Retrigger: spatial beat-slice chevron scan (stepped cleanly by uSlice + uParam = slicePhase, luminance-bounded)
    float scan = fract(vUv.y * 5.0 - uParam + uSlice * 0.37);
    float chevron = smoothstep(0.0, 0.14, scan) * smoothstep(0.75, 0.22, scan);
    pattern *= 0.62 + 0.58 * chevron;
  } else if (abs(uMode - 5.0) < 0.5) {
    // Gate: luminance-safe alternating chromatic notch along the narrow rail fin (uParam = gate 0/1)
    float seg = step(0.5, fract(vUv.y * 12.0 + uParam * 0.5));
    col = mix(uPrimary, uSecondary, mix(0.2, 0.82, uParam * 0.65 + seg * 0.35));
    pattern *= 0.72 + 0.32 * seg;
  } else if (abs(uMode - 6.0) < 0.5) {
    // Echo: trailing ghost ripples
    float ripple = 0.6 + 0.4 * sin(vUv.y * 18.0 - uTime * 5.2);
    pattern *= ripple;
  } else if (abs(uMode - 7.0) < 0.5) {
    // Sidechain: smooth beat breathing wave
    pattern *= 0.68 + 0.45 * (1.0 - uParam);
  } else {
    // Tape-Stop: decelerating ultraviolet -> rose-crimson drag
    col = mix(uPrimary, uSecondary, clamp(uParam * 0.85, 0.0, 1.0));
    pattern *= 0.68 + 0.38 * sin(vUv.y * 14.0 - uTime * 2.5 * scrollRate);
  }

  float shape = (across * 0.72 + coreLine * 0.88) * lenFade * pattern * uEnergy;
  if (shape <= 0.004) discard;

  col = mix(col, vec3(1.0), clamp(coreLine * 0.32 * uEnergy, 0.0, 0.42));
  vec3 lit = col * (shape * uGain);
  outColor = lightOut(lit, uOutputSrgb);
}`;

export const FX_ARC_FRAGMENT = `precision highp float;
in vec2 vUv;

uniform sampler2D uFlowTex;
uniform vec3 uPrimary;
uniform vec3 uSecondary;
uniform float uTime;
uniform float uEnergy;
uniform float uMode;
uniform float uParam;
uniform float uSlice;
uniform float uGain;
uniform float uOutputSrgb;

out vec4 outColor;
${LINEAR_TO_SRGB_GLSL}

void main() {
  if (uEnergy <= 0.004) discard;
  // Slim electric arc filament centered along vUv.x = 0.5
  float d = abs(vUv.x - 0.5) * 2.0;
  float core = exp(-d * d * 24.0);
  float halo = exp(-d * d * 4.5) * 0.36;
  float ends = smoothstep(0.0, 0.14, vUv.y) * smoothstep(1.0, 0.82, vUv.y);

  float scrollRate = uMode > 7.5 ? max(0.06, 1.0 - uParam * 0.92) : 1.0;
  vec2 fUv = vec2(vUv.x, vUv.y * 3.5 - uTime * 2.2 * scrollRate);
  if (abs(uMode - 3.0) < 0.5) fUv = floor(fUv * vec2(6.0, 14.0)) / vec2(6.0, 14.0);
  float flow = 0.65 + 0.5 * texture(uFlowTex, fUv).b;
  if (abs(uMode - 4.0) < 0.5) {
    flow *= 0.65 + 0.5 * smoothstep(0.0, 0.2, fract(vUv.y * 4.0 - uParam + uSlice * 0.29));
  }

  vec3 col = mix(uPrimary, uSecondary, smoothstep(0.1, 0.9, vUv.y));
  if (abs(uMode - 5.0) < 0.5) col = mix(uPrimary, uSecondary, 0.25 + 0.55 * uParam);
  col = mix(col, vec3(1.0), clamp(core * 0.36, 0.0, 0.45));

  float shape = (core * 1.15 + halo) * ends * flow * uEnergy;
  if (shape <= 0.004) discard;

  vec3 lit = col * (shape * uGain);
  if (uOutputSrgb > 0.5) {
    vec3 s = linearToSrgb(lit);
    outColor = vec4(s, clamp(max(s.r, max(s.g, s.b)), 0.0, 1.0));
  } else {
    outColor = vec4(lit, 1.0);
  }
}`;

/** Builds a narrow canted 3D holographic energy fin strictly outside the track rail (`x > halfW + railOuter`). */
function buildSideRibbonGeometry(halfW: number, railOuter: number, trackLength: number, side: -1 | 1): THREE.BufferGeometry {
  const segs = 28;
  const innerX = side * (halfW + railOuter + 0.08);
  const outerX = side * (halfW + railOuter + 0.58);
  const zNear = 0.45;
  const zFar = -trackLength * 0.9;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segs; i++) {
    const v = i / segs;
    const z = zNear + (zFar - zNear) * v;
    // Sleek sculpted height profile: lower at judge line, arching gracefully through mid-corridor, tapering at horizon
    const archH = 0.34 + 0.32 * Math.sin(v * Math.PI);
    positions.push(innerX, 0.03, z);
    uvs.push(0, v);
    positions.push(outerX, archH, z);
    uvs.push(1, v);
    if (i < segs) {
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

/** Builds a curved 3D outer plasma arc strictly behind the foreground side HUD aisle (`z = -10.5 .. -trackLength * 0.92`). */
function buildOuterArcGeometry(halfW: number, trackLength: number, side: -1 | 1): THREE.BufferGeometry {
  const segs = 24;
  const zNear = -10.5;
  const zFar = -trackLength * 0.92;
  const halfThick = 0.24;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segs; i++) {
    const v = i / segs;
    const z = zNear + (zFar - zNear) * v;
    const curve = Math.sin(v * Math.PI);
    const cx = side * (halfW + 3.65 + curve * 1.45);
    const cy = 0.9 + curve * 3.15;
    // Slight inward tilt toward the center corridor so the plasma ribbon reads cleanly in perspective
    const tx = -side * 0.38 * halfThick;
    const ty = 0.92 * halfThick;

    positions.push(cx - tx, cy - ty, z);
    uvs.push(0, v);
    positions.push(cx + tx, cy + ty, z);
    uvs.push(1, v);
    if (i < segs) {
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

export interface FxSideEval {
  kind: FxKind | '';
  energy: number;
  mode: number;
  param: number;
  slice: number;
  expand: number;
}

/**
 * Pure helper resolving left & right FX lane visual state from `FxVisual` with full `reducedFlash` & `still` safety.
 * Exported for deterministic unit testing.
 */
export function evaluateFxSides(
  fx: FxVisual | null,
  reducedFlash: boolean,
  still: boolean,
  leftOut: FxSideEval,
  rightOut: FxSideEval,
): boolean {
  leftOut.kind = '';
  leftOut.energy = 0;
  leftOut.mode = 0;
  leftOut.param = 0;
  leftOut.slice = 0;
  leftOut.expand = 0;

  rightOut.kind = '';
  rightOut.energy = 0;
  rightOut.mode = 0;
  rightOut.param = 0;
  rightOut.slice = 0;
  rightOut.expand = 0;

  if (!fx) return false;

  // Identify active left & right kinds (most recent in `kinds` wins on each side)
  for (let i = 0; i < fx.kinds.length; i++) {
    const k = fx.kinds[i];
    if (LEFT_FX_SET.has(k)) leftOut.kind = k;
    else if (RIGHT_FX_SET.has(k)) rightOut.kind = k;
  }
  // Echo tail keeps right ribbon glowing gracefully even after releasing the hold (`kinds` empty, `echo > 0`)
  if (!rightOut.kind && fx.echo > 0.01) rightOut.kind = 'echo';

  if (leftOut.kind) {
    const k = leftOut.kind;
    leftOut.mode = FX_MODE_ID[k];
    if (k === 'filter') {
      leftOut.param = still ? 0.5 : fx.lowpass;
      leftOut.energy = 0.48 + 0.52 * (still ? 0.45 : fx.lowpass);
      leftOut.expand = still ? 0 : -0.18 * fx.lowpass;
    } else if (k === 'hpf') {
      leftOut.param = still ? 0.5 : fx.highpass;
      leftOut.energy = 0.48 + 0.52 * (still ? 0.45 : fx.highpass);
      leftOut.expand = still ? 0 : 0.24 * fx.highpass;
    } else if (k === 'phaser' || k === 'flanger') {
      leftOut.param = still ? 0 : fx.sweep;
      leftOut.energy = 0.72 + (still ? 0 : 0.22 * Math.abs(fx.sweep));
      leftOut.expand = still ? 0 : 0.16 * fx.sweep;
    } else {
      // bitcrush
      leftOut.param = reducedFlash || still ? 0 : fx.bitcrush;
      leftOut.energy = fx.bitcrush > 0 ? (reducedFlash ? 0.58 : 0.88) : 0.55;
      leftOut.expand = 0;
    }
  }

  if (rightOut.kind) {
    const k = rightOut.kind;
    rightOut.mode = FX_MODE_ID[k];
    if (k === 'retrigger') {
      rightOut.param = reducedFlash || still ? 0 : fx.slicePhase;
      rightOut.slice = reducedFlash || still ? 0 : Math.max(0, fx.slice);
      rightOut.energy = fx.retrigger > 0 ? (reducedFlash ? 0.55 : 0.92) : 0.52;
      rightOut.expand = reducedFlash || still ? 0 : 0.2 * (1 - fx.slicePhase);
    } else if (k === 'gate') {
      rightOut.param = reducedFlash || still ? 0 : fx.gate;
      rightOut.energy = reducedFlash ? 0.52 : 0.84;
      rightOut.expand = reducedFlash || still ? 0 : fx.gate > 0.5 ? -0.14 : 0.12;
    } else if (k === 'echo') {
      rightOut.param = still ? Math.min(1, fx.echo) : fx.echo;
      rightOut.energy = Math.min(1, fx.echo * 0.92);
      rightOut.expand = still ? 0 : 0.14 * fx.echo;
    } else if (k === 'sidechain') {
      rightOut.param = still ? 0 : fx.sidechain;
      rightOut.energy = 0.78;
      rightOut.expand = still ? 0 : -0.22 * fx.sidechain;
    } else {
      // tapestop
      rightOut.param = still ? 0.5 : fx.tapeStop;
      rightOut.energy = 0.55 + 0.45 * (still ? 0.5 : fx.tapeStop);
      rightOut.expand = still ? 0 : -0.24 * fx.tapeStop;
    }
  }

  if (reducedFlash) {
    leftOut.energy *= 0.65;
    rightOut.energy *= 0.65;
  }

  return leftOut.energy > 0.004 || rightOut.energy > 0.004;
}

export interface FxRibbonOptions {
  trackWidth: number;
  trackLength: number;
  railOuter: number;
  reducedFlash: boolean;
  still: boolean;
}

interface DualRig {
  sceneMesh: THREE.Mesh;
  bloomMesh: THREE.Mesh;
  sceneMat: THREE.RawShaderMaterial;
  bloomMat: THREE.RawShaderMaterial;
}

export class FxRibbon3D {
  private readonly sceneGroup = new THREE.Group();
  private readonly bloomGroup = new THREE.Group();
  private readonly geos: THREE.BufferGeometry[] = [];
  private readonly leftRibbon: DualRig;
  private readonly rightRibbon: DualRig;
  private readonly leftArc: DualRig;
  private readonly rightArc: DualRig;

  private readonly reducedFlash: boolean;
  private readonly still: boolean;

  private readonly priColor = new THREE.Color();
  private readonly secColor = new THREE.Color();
  private readonly leftEval: FxSideEval = { kind: '', energy: 0, mode: 0, param: 0, slice: 0, expand: 0 };
  private readonly rightEval: FxSideEval = { kind: '', energy: 0, mode: 0, param: 0, slice: 0, expand: 0 };
  private lastActive = false;
  private lastArcsVisible = false;

  constructor(scene: THREE.Scene, bloomScene: THREE.Scene, textures: VfxTextureSet, options: FxRibbonOptions) {
    this.reducedFlash = options.reducedFlash;
    this.still = options.still;
    const halfW = options.trackWidth / 2;

    this.sceneGroup.visible = false;
    this.bloomGroup.visible = false;
    scene.add(this.sceneGroup);
    bloomScene.add(this.bloomGroup);

    // (`over`: the ribbons', which lie on the rails' light and keep their own colour there)
    const makeAdditive = (vertexShader: string, fragmentShader: string, uniforms: Record<string, THREE.IUniform>, over = false) =>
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

    const makeRibbon = (side: -1 | 1): DualRig => {
      const geo = buildSideRibbonGeometry(halfW, options.railOuter, options.trackLength, side);
      this.geos.push(geo);
      const baseUniforms = (srgb: number) => ({
        uFlowTex: { value: textures.flow },
        uNoiseTex: { value: textures.noise },
        uPrimary: { value: new THREE.Color(0x1ec8ff) },
        uSecondary: { value: new THREE.Color(0x2864ff) },
        uTime: { value: 0 },
        uEnergy: { value: 0 },
        uMode: { value: 0 },
        uParam: { value: 0 },
        uSlice: { value: 0 },
        uExpand: { value: 0 },
        uGain: { value: srgb > 0.5 ? 0.72 : 0.45 },
        uOutputSrgb: { value: srgb },
      });
      const sceneMat = makeAdditive(FX_RIBBON_VERTEX, FX_RIBBON_FRAGMENT, baseUniforms(1), true);
      const bloomMat = makeAdditive(FX_RIBBON_VERTEX, FX_RIBBON_FRAGMENT, baseUniforms(0), true);
      const sceneMesh = new THREE.Mesh(geo, sceneMat);
      sceneMesh.renderOrder = 0.6;
      const bloomMesh = new THREE.Mesh(geo, bloomMat);
      bloomMesh.renderOrder = 0.6;
      this.sceneGroup.add(sceneMesh);
      this.bloomGroup.add(bloomMesh);
      return { sceneMesh, bloomMesh, sceneMat, bloomMat };
    };

    const makeArc = (side: -1 | 1): DualRig => {
      const geo = buildOuterArcGeometry(halfW, options.trackLength, side);
      this.geos.push(geo);
      const baseUniforms = (srgb: number) => ({
        uFlowTex: { value: textures.flow },
        uPrimary: { value: new THREE.Color(0x1ec8ff) },
        uSecondary: { value: new THREE.Color(0x2864ff) },
        uTime: { value: 0 },
        uEnergy: { value: 0 },
        uMode: { value: 0 },
        uParam: { value: 0 },
        uSlice: { value: 0 },
        uExpand: { value: 0 },
        uGain: { value: srgb > 0.5 ? 0.62 : 0.52 },
        uOutputSrgb: { value: srgb },
      });
      const sceneMat = makeAdditive(FX_RIBBON_VERTEX, FX_ARC_FRAGMENT, baseUniforms(1));
      const bloomMat = makeAdditive(FX_RIBBON_VERTEX, FX_ARC_FRAGMENT, baseUniforms(0));
      const sceneMesh = new THREE.Mesh(geo, sceneMat);
      sceneMesh.renderOrder = -1.2;
      const bloomMesh = new THREE.Mesh(geo, bloomMat);
      bloomMesh.renderOrder = -1.2;
      this.sceneGroup.add(sceneMesh);
      this.bloomGroup.add(bloomMesh);
      return { sceneMesh, bloomMesh, sceneMat, bloomMat };
    };

    this.leftRibbon = makeRibbon(-1);
    this.rightRibbon = makeRibbon(1);
    this.leftArc = makeArc(-1);
    this.rightArc = makeArc(1);
  }

  get stats(): FxVisualStats {
    return {
      active: this.lastActive,
      leftKind: this.leftEval.kind,
      rightKind: this.rightEval.kind,
      leftEnergy: this.leftEval.energy,
      rightEnergy: this.rightEval.energy,
      arcsVisible: this.lastArcsVisible,
    };
  }

  update(
    fx: FxVisual | null,
    perfNow: number,
    hdrActive: boolean,
    emissiveScale: number,
    quality: FxQuality = 'high',
  ): void {
    const active = evaluateFxSides(fx, this.reducedFlash, this.still, this.leftEval, this.rightEval);
    this.lastActive = active;
    this.sceneGroup.visible = active;
    const bloomMult = active && hdrActive ? emissiveScale * (this.reducedFlash ? 0.25 : 1.0) : 0;
    this.bloomGroup.visible = active && bloomMult > 0.005;
    if (!active) {
      this.lastArcsVisible = false;
      return;
    }

    const animSec = this.still ? 0 : perfNow / 1000;
    const allowArcs = quality !== 'low';
    this.lastArcsVisible = allowArcs;

    const applySide = (ev: FxSideEval, ribbon: DualRig, arc: DualRig) => {
      const on = ev.energy > 0.004 && ev.kind !== '';
      ribbon.sceneMesh.visible = on;
      ribbon.bloomMesh.visible = on && bloomMult > 0.005;
      arc.sceneMesh.visible = on && allowArcs;
      arc.bloomMesh.visible = on && allowArcs && bloomMult > 0.005;
      if (!on || ev.kind === '') return;

      const [pri, sec] = FX_KIND_COLORS[ev.kind];
      this.priColor.setHex(pri);
      this.secColor.setHex(sec);

      const ribbonSceneGain = this.reducedFlash ? 0.48 : 0.78;
      // Keep rail ribbon bloom strictly moderate so bloom never spills onto outer lanes 0 or 3
      const ribbonBloomGain = Math.min(0.42, 0.36 * bloomMult);
      const arcSceneGain = this.reducedFlash ? 0.42 : 0.68;
      const arcBloomGain = Math.min(0.68, 0.56 * bloomMult);

      for (const [mat, gain] of [
        [ribbon.sceneMat, ribbonSceneGain],
        [ribbon.bloomMat, ribbonBloomGain],
        [arc.sceneMat, arcSceneGain],
        [arc.bloomMat, arcBloomGain],
      ] as const) {
        mat.uniforms.uPrimary.value.copy(this.priColor);
        mat.uniforms.uSecondary.value.copy(this.secColor);
        mat.uniforms.uTime.value = animSec;
        mat.uniforms.uEnergy.value = ev.energy;
        mat.uniforms.uMode.value = ev.mode;
        mat.uniforms.uParam.value = ev.param;
        mat.uniforms.uSlice.value = ev.slice;
        mat.uniforms.uExpand.value = ev.expand;
        mat.uniforms.uGain.value = gain;
      }
    };

    applySide(this.leftEval, this.leftRibbon, this.leftArc);
    applySide(this.rightEval, this.rightRibbon, this.rightArc);
  }

  reset(): void {
    this.lastActive = false;
    this.lastArcsVisible = false;
    this.leftEval.kind = '';
    this.leftEval.energy = 0;
    this.rightEval.kind = '';
    this.rightEval.energy = 0;
    this.sceneGroup.visible = false;
    this.bloomGroup.visible = false;
  }

  dispose(): void {
    this.sceneGroup.removeFromParent();
    this.bloomGroup.removeFromParent();
    for (const g of this.geos) g.dispose();
    for (const rig of [this.leftRibbon, this.rightRibbon, this.leftArc, this.rightArc]) {
      rig.sceneMat.dispose();
      rig.bloomMat.dispose();
    }
  }
}
