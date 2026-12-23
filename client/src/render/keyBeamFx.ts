import * as THREE from 'three';
import type { SessionNote } from '../engine/session';
import { LIGHT_OVER, SCREEN_LIGHT_GLSL } from './lightBlend';
import type { VfxTextureSet } from './vfxTextures';

/**
 * Multi-Layer GLSL 300 es Shader Key Beam Material (Phase 2).
 *
 * Replaces flat 4x128 gradient quads with a 4-layer arcade cyber light beam:
 *   1. A base glow at the judge line (vUv.y = 0), held back right over it so that a hit's own light stands out.
 *   2. Luminous side rail edge filaments framing the pressed lane.
 *   3. A filled body with an inner plasma filament core pulsing gently with press intensity.
 *   4. Upward-streaming flowmap-warped energy caustics (`vfx_flow` + `vfx_noise`) & subtle cyber scanlines.
 *
 * The column is bright over its whole length and goes dark only around the notes coming down in it (`uGaps`,
 * beamGaps): dimming all of it whenever a note was near left nothing of the beam to see in a stream, and a bright
 * floor right behind a note hides the note's edges.
 *
 * Respects SUDDEN+ and HIDDEN+ via explicit world-Z clip uniforms (`uClipFarZ`, `uClipNearZ`).
 */

/** How many notes one beam goes dark around; the last gap takes in all that come after it. */
export const BEAM_GAPS = 6;

/** Track units from a note's middle: the beam is out up to the first and whole again from the second. */
const GAP_REACH = [1.1, 2.9] as const;

/**
 * With 번쩍임 줄이기, the most light a beam gives (relative luminance as emitted; laid over the lane it brightens the
 * screen by well under 0.1). WCAG 2.3.1 counts a change of 0.1 and up as part of a flash, and four beams going on and
 * off together would be one over more of the screen than it allows.
 */
const CALM_LIGHT = 0.15;

/** The light a beam of a lane colour this bright (relative luminance) or darker gives whole. */
const FULL_BEAM_LUMINANCE = 0.5;

/**
 * How strongly a lane colour's beam is lit: white and pale lanes less, as they look brighter at the same light than a
 * coloured one, so that every lane's beam looks about as bright.
 */
export function beamGain(color: THREE.Color): number {
  const y = 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
  return Math.min(1, Math.sqrt(FULL_BEAM_LUMINANCE / Math.max(y, 1e-3)));
}

/**
 * Where a beam goes dark: the notes still to be played in the lanes it lies under (`over`), each as the z of its near
 * and far ends. A long note is kept clear whole until it is struck, and then only where it is to be let go. `notes`
 * are in order of time, looked at from `first`; `farZ` is the beam's far end. The gaps left over lie out of reach.
 */
export function beamGaps(
  notes: readonly Readonly<Pick<SessionNote, 'lane' | 't' | 'endT' | 'type' | 'headDone' | 'tailDone' | 'broken'>>[],
  first: number,
  over: readonly boolean[],
  z: (t: number) => number,
  farZ: number,
  out: readonly THREE.Vector2[],
): void {
  const end = farZ - GAP_REACH[1];
  let k = 0;
  for (let i = first; i < notes.length; i++) {
    const n = notes[i];
    const head = z(n.t);
    if (head < end) break;
    if (!over[n.lane] || n.broken || n.tailDone || (n.headDone && n.type === 'tap')) continue;
    const far = n.type === 'tap' ? head : z(n.endT);
    const near = n.headDone ? far : head;
    if (near < end) continue;
    if (k < out.length) out[k++].set(near, far);
    else out[k - 1].set(Math.max(out[k - 1].x, near), Math.min(out[k - 1].y, far));
  }
  for (; k < out.length; k++) out[k].set(-1e4, -1e4);
}

export const KEY_BEAM_VERTEX = `precision highp float;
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

export const KEY_BEAM_FRAGMENT = `precision highp float;
in vec2 vUv;
in float vWorldZ;

uniform sampler2D uFlowTex;
uniform sampler2D uNoiseTex;
uniform vec3 uColor;
uniform float uLevel;
uniform float uTime;
uniform float uLaneSeed;
uniform float uReducedFlash;
uniform float uIsSide;
uniform float uClipFarZ;
uniform float uClipNearZ;
uniform float uGain;
uniform vec2 uGaps[${BEAM_GAPS}];

out vec4 outColor;

${SCREEN_LIGHT_GLSL}
void main() {
  // Enforce SUDDEN+ (far) and HIDDEN+ (near) clipping planes identically to MeshBasicMaterial
  if (vWorldZ < uClipFarZ || vWorldZ > uClipNearZ) discard;
  if (uLevel <= 0.005) discard;

  // On flatGeometry (PlaneGeometry rotated -PI/2 around X): vUv.y == 0 at judge line, 1 at far end
  float dist = clamp(vUv.y, 0.0, 1.0);
  float cx = abs(vUv.x - 0.5) * 2.0; // 0 at lane center .. 1 at lane edges

  // Vertical taper: strong at judge line, smooth fade toward far end (0 at dist=1)
  float lengthEnv = pow(1.0 - dist, 1.1) * smoothstep(1.0, 0.86, dist);
  float baseIgnition = exp(-dist * 10.5) * smoothstep(1.0, 0.72, cx);

  // Edge rails + center filament over a filled body
  float edgeRail = smoothstep(0.62, 0.9, cx) * smoothstep(1.0, 0.93, cx);
  float centerCore = exp(-pow(cx / 0.34, 2.0)) * (uIsSide > 0.5 ? 0.35 : 0.58);
  float bodyFill = smoothstep(1.0, 0.75, cx) * 0.45;

  // Upward-flowing flowmap caustics & subtle high-tech scanlines
  float flowRate = uReducedFlash > 0.5 ? 0.65 : 2.35;
  vec2 flowUv = vec2(vUv.x * (uIsSide > 0.5 ? 2.4 : 1.15) + uLaneSeed, dist * 1.45 - uTime * flowRate);
  vec3 flow = texture(uFlowTex, flowUv).rgb;
  vec2 warp = (flow.rg - 0.5) * 0.14;
  vec3 noise = texture(uNoiseTex, vec2(vUv.x * 1.5 + uLaneSeed * 1.7, dist * 2.1 - uTime * (flowRate * 1.25)) + warp).rgb;

  float energyTex = 0.52 + 0.58 * flow.b + 0.38 * noise.g;
  float scanline = uReducedFlash > 0.5 ? 1.0 : (0.91 + 0.09 * sin(dist * 72.0 - uTime * 22.0 + uLaneSeed * 6.28));

  float structure = (bodyFill + centerCore * energyTex + edgeRail * (0.95 + 0.45 * noise.g)) * lengthEnv * scanline;
  float intensity = (structure * 1.95 + baseIgnition * 0.8) * uLevel * uGain;
  // Leave the judge line to the hit's own light.
  intensity *= mix(0.65, 1.0, smoothstep(0.0, 0.16, dist));
  // Leave the notes coming down in the lane a dark floor (the edge filaments keep a trace, so the lane still reads as pressed).
  float gap = 0.0;
  for (int i = 0; i < ${BEAM_GAPS}; i++) {
    float off = max(max(uGaps[i].y - vWorldZ, vWorldZ - uGaps[i].x), 0.0);
    gap = max(gap, 1.0 - smoothstep(${GAP_REACH[0].toFixed(1)}, ${GAP_REACH[1].toFixed(1)}, off));
  }
  intensity *= 1.0 - gap * mix(1.0, 0.8, smoothstep(0.8, 0.95, cx));
  if (intensity <= 0.004) discard;

  float hot = clamp((baseIgnition * 0.3 + edgeRail * 0.20 * (1.0 - dist)) * (1.0 - 0.4 * uReducedFlash), 0.0, 0.5);
  vec3 lit = mix(uColor, vec3(1.0), hot) * intensity;
  if (uReducedFlash > 0.5) {
    float y = max(dot(lit, vec3(0.2126, 0.7152, 0.0722)), 1e-4);
    lit *= ${CALM_LIGHT.toFixed(2)} * (1.0 - exp(-y / ${CALM_LIGHT.toFixed(2)})) / y;
  }
  outColor = lightOut(lit, 1.0);
}`;

export interface KeyBeamMaterialUniforms {
  uFlowTex: { value: THREE.Texture };
  uNoiseTex: { value: THREE.Texture };
  uColor: { value: THREE.Color };
  uLevel: { value: number };
  uTime: { value: number };
  uLaneSeed: { value: number };
  uReducedFlash: { value: number };
  uIsSide: { value: number };
  uClipFarZ: { value: number };
  uClipNearZ: { value: number };
  uGain: { value: number };
  uGaps: { value: THREE.Vector2[] };
}

/** Gives a lane's beam another colour, as strong as that colour takes. */
export function tintKeyBeam(material: THREE.RawShaderMaterial, colorHex: number): void {
  const color = material.uniforms.uColor.value as THREE.Color;
  color.setHex(colorHex);
  material.uniforms.uGain.value = beamGain(color);
}

/** Creates a multi-layer GLSL 300 es key beam shader material for a single lane. */
export function createKeyBeamMaterial(
  textures: VfxTextureSet,
  colorHex: number,
  laneIndex: number,
  isSide: boolean,
  reducedFlash: boolean,
): THREE.RawShaderMaterial {
  const uniforms: Record<string, THREE.IUniform> = {
    uFlowTex: { value: textures.flow },
    uNoiseTex: { value: textures.noise },
    uColor: { value: new THREE.Color(colorHex) },
    uLevel: { value: 0 },
    uTime: { value: 0 },
    uLaneSeed: { value: ((laneIndex * 0.371) % 1 + 1) % 1 },
    uReducedFlash: { value: reducedFlash ? 1 : 0 },
    uIsSide: { value: isSide ? 1 : 0 },
    uClipFarZ: { value: -1e4 },
    uClipNearZ: { value: 1e4 },
    uGain: { value: beamGain(new THREE.Color(colorHex)) },
    uGaps: { value: Array.from({ length: BEAM_GAPS }, () => new THREE.Vector2(-1e4, -1e4)) },
  };
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: KEY_BEAM_VERTEX,
    fragmentShader: KEY_BEAM_FRAGMENT,
    uniforms,
    transparent: true,
    ...LIGHT_OVER,
    depthWrite: false,
    toneMapped: false,
  });
}
