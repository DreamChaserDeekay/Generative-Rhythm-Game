import * as THREE from 'three';
import type { VfxTextureSet } from './vfxTextures';

/**
 * Multi-Layer GLSL 300 es Shader Key Beam Material (Phase 2).
 *
 * Replaces flat 4x128 gradient quads with a 4-layer arcade cyber light beam:
 *   1. Sharp white-hot base ignition hugging the judge line (vUv.y = 0).
 *   2. Luminous side rail edge filaments framing the pressed lane while keeping the lane center
 *      clean and translucent so descending notes (renderOrder 4 > 2.5) stay razor sharp.
 *   3. Inner plasma filament core pulsing gently with press intensity.
 *   4. Upward-streaming flowmap-warped energy caustics (`vfx_flow` + `vfx_noise`) & subtle cyber scanlines.
 *
 * Respects SUDDEN+ and HIDDEN+ via explicit world-Z clip uniforms (`uClipFarZ`, `uClipNearZ`).
 */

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

out vec4 outColor;

vec3 linearToSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}

void main() {
  // Enforce SUDDEN+ (far) and HIDDEN+ (near) clipping planes identically to MeshBasicMaterial
  if (vWorldZ < uClipFarZ || vWorldZ > uClipNearZ) discard;
  if (uLevel <= 0.005) discard;

  // On flatGeometry (PlaneGeometry rotated -PI/2 around X): vUv.y == 0 at judge line, 1 at far end
  float dist = clamp(vUv.y, 0.0, 1.0);
  float cx = abs(vUv.x - 0.5) * 2.0; // 0 at lane center .. 1 at lane edges

  // Vertical taper: strong at judge line, smooth exponential fade toward far end (0 at dist=1)
  float lengthEnv = pow(1.0 - dist, 1.55) * smoothstep(1.0, 0.86, dist);
  float baseIgnition = exp(-dist * 10.5) * smoothstep(1.0, 0.72, cx);

  // Edge rails + slender center filament (keeps mid-lane translucent for falling note contrast)
  float edgeRail = smoothstep(0.62, 0.9, cx) * smoothstep(1.0, 0.93, cx);
  float centerCore = exp(-pow(cx / 0.34, 2.0)) * (uIsSide > 0.5 ? 0.35 : 0.58);
  float bodyFill = smoothstep(1.0, 0.75, cx) * 0.24;

  // Upward-flowing flowmap caustics & subtle high-tech scanlines
  float flowRate = uReducedFlash > 0.5 ? 0.65 : 2.35;
  vec2 flowUv = vec2(vUv.x * (uIsSide > 0.5 ? 2.4 : 1.15) + uLaneSeed, dist * 1.45 - uTime * flowRate);
  vec3 flow = texture(uFlowTex, flowUv).rgb;
  vec2 warp = (flow.rg - 0.5) * 0.14;
  vec3 noise = texture(uNoiseTex, vec2(vUv.x * 1.5 + uLaneSeed * 1.7, dist * 2.1 - uTime * (flowRate * 1.25)) + warp).rgb;

  float energyTex = 0.52 + 0.58 * flow.b + 0.38 * noise.g;
  float scanline = uReducedFlash > 0.5 ? 1.0 : (0.91 + 0.09 * sin(dist * 72.0 - uTime * 22.0 + uLaneSeed * 6.28));

  float structure = (bodyFill + centerCore * energyTex + edgeRail * (0.95 + 0.45 * noise.g)) * lengthEnv * scanline;
  float intensity = (structure + baseIgnition * 0.92) * uLevel;
  // Keep the contact point and edge filaments, leave the next note a dark floor.
  intensity *= mix(0.105 + 0.19 * smoothstep(0.125, 0.22, dist), 0.58, smoothstep(0.87, 0.99, cx))
             + 0.30 * exp(-dist * 80.0);
  if (intensity <= 0.004) discard;

  float hot = clamp((baseIgnition * 0.72 + edgeRail * 0.28 * (1.0 - dist)) * (1.0 - 0.4 * uReducedFlash), 0.0, 0.85);
  vec3 col = mix(uColor, vec3(1.0), hot);
  vec3 srgb = linearToSrgb(col * intensity);
  outColor = vec4(srgb, clamp(max(srgb.r, max(srgb.g, srgb.b)), 0.0, 1.0));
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
  };
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: KEY_BEAM_VERTEX,
    fragmentShader: KEY_BEAM_FRAGMENT,
    uniforms,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
}
