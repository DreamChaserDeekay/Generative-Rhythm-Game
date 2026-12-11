import * as THREE from 'three';
import { PaceWatch } from '../stage/backdrop';
import { stageLook, type StageLook } from '../stage/layers';
import type { StageState } from '../stage/sample';

/**
 * Unified WebGL2 HDR + Selective Dual-Kawase Bloom + Single GPU Composite Pipeline (Phase 1).
 *
 * Replaces the old DOM/SVG filter stack (.play-stage CSS filter + SVG feColorMatrix/feOffset) with a single
 * GPU post-processing pipeline operating on a linear HalfFloat HDR render target:
 *
 *   1. Scene Pass        HDR RGBA16F (HalfFloat) render target with WebGL2 MSAA:
 *                        integrated HDR backdrop + behind-lane flash + standees + 3D track/notes/emissive VFX.
 *   2. Bright Prefilter  13-tap Karis-weighted downsample at 1/2 resolution with soft-knee threshold (~0.96),
 *                        so standard SDR notes/deck stay crisp (0 bloom) while HDR emissive lights (>1.0) glow.
 *   3. Dual-Kawase Down  3..5 mip pyramid (1/2 .. 1/32), 5-tap filter per pass.
 *   4. Dual-Kawase Up    8-tap tent upsample + progressive scatter blend for tight core + wide silky halo.
 *   5. Final Composite   Single fullscreen triangle pass to screen:
 *                        radial shockwave UV warp -> edge-clamped radial chromatic aberration ->
 *                        selective bloom blend -> highlight-only Neutral/ACES hybrid tone mapping (SDR albedo
 *                        stays 1:1 faithful; HDR >0.82 rolls off into luminous white-hot cores) ->
 *                        stage color grading (sat, hue-preserving invert, wash, vignette) -> triangular dither.
 *
 * Software renderers (SwiftShader, llvmpipe, Basic Render) and 'low' quality automatically bypass offscreen
 * passes (zero frame cost on low-end/headless machines) unless `force` is requested by tests/captures.
 */

export const FX_QUALITIES = ['ultra', 'high', 'medium', 'low'] as const;
export type FxQuality = (typeof FX_QUALITIES)[number];

export interface PostProfile {
  quality: FxQuality;
  /** Whether the offscreen HDR + Bloom + Composite pipeline runs (false: direct-to-screen SDR bypass). */
  enabled: boolean;
  /** Maximum devicePixelRatio used for the HDR scene render target. */
  maxDpr: number;
  /** Requested WebGL2 MSAA sample count on the HDR render target (clamped to MAX_SAMPLES). */
  samples: number;
  /** Number of Dual-Kawase mip levels (0 = bloom off). */
  bloomMips: number;
  /** Additive bloom blend strength at normal reducedFlash=false. */
  bloomStrength: number;
  /** Progressive scatter factor between upsample mips (0.5..0.9: higher = wider silky halo). */
  bloomScatter: number;
  /** Soft-knee luminance threshold (kept near 1.0 so SDR notes never bleed into bloom). */
  bloomThreshold: number;
  /** Soft-knee transition width above/below threshold. */
  bloomKnee: number;
  /** Multiplier applied to selective HDR emissive light sources (judge core, beams, hit bursts, backdrop rays). */
  emissiveScale: number;
  /** Maximum width (px) for the integrated backdrop texture/sampling hints. */
  backdropMaxPx: number;
}

export const FX_QUALITY_PROFILES: Readonly<Record<FxQuality, PostProfile>> = {
  ultra: {
    quality: 'ultra',
    enabled: true,
    maxDpr: 2,
    samples: 4,
    bloomMips: 5,
    bloomStrength: 0.96,
    bloomScatter: 0.78,
    bloomThreshold: 1.0,
    bloomKnee: 0.18,
    emissiveScale: 1.15,
    backdropMaxPx: 1280,
  },
  high: {
    quality: 'high',
    enabled: true,
    maxDpr: 1.5,
    samples: 4,
    bloomMips: 4,
    bloomStrength: 0.86,
    bloomScatter: 0.74,
    bloomThreshold: 1.0,
    bloomKnee: 0.18,
    emissiveScale: 1.0,
    backdropMaxPx: 960,
  },
  medium: {
    quality: 'medium',
    enabled: true,
    maxDpr: 1,
    samples: 2,
    bloomMips: 3,
    bloomStrength: 0.72,
    bloomScatter: 0.7,
    bloomThreshold: 1.02,
    bloomKnee: 0.16,
    emissiveScale: 0.9,
    backdropMaxPx: 640,
  },
  low: {
    quality: 'low',
    enabled: false,
    maxDpr: 1.5,
    samples: 0,
    bloomMips: 0,
    bloomStrength: 0,
    bloomScatter: 0,
    bloomThreshold: 1,
    bloomKnee: 0,
    emissiveScale: 0,
    backdropMaxPx: 0,
  },
};

/** Step-down order when PaceWatch detects sustained slow frames during live play. */
const QUALITY_LADDER: readonly FxQuality[] = ['ultra', 'high', 'medium', 'low'];

/** Software/CPU WebGL renderer patterns that must bypass offscreen HDR passes in live play. */
const SOFTWARE_RENDERER = /swiftshader|llvmpipe|software|basic render/i;

/** Whether `rendererName` (UNMASKED_RENDERER_WEBGL) is a CPU software rasterizer. */
export function isSoftwareRendererName(rendererName: string): boolean {
  return SOFTWARE_RENDERER.test(rendererName);
}

/** Checks the live WebGL2 context for a CPU software rasterizer. */
export function isSoftwareGl(gl: WebGLRenderingContext | WebGL2RenderingContext): boolean {
  try {
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const name = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL) ?? '') : '';
    return isSoftwareRendererName(name);
  } catch {
    return false;
  }
}

/** Whether the WebGL2 context can render to HalfFloat (RGBA16F) color attachments. */
export function supportsHalfFloatRenderTarget(gl: WebGLRenderingContext | WebGL2RenderingContext): boolean {
  if (typeof WebGL2RenderingContext === 'undefined' || !(gl instanceof WebGL2RenderingContext)) return false;
  return Boolean(gl.getExtension('EXT_color_buffer_half_float') || gl.getExtension('EXT_color_buffer_float'));
}

/** Resolves the effective post-processing profile for user settings and hardware capability. */
export function postProfileFor(quality: FxQuality, software: boolean, halfFloat: boolean, force = false): PostProfile {
  if (!halfFloat) return FX_QUALITY_PROFILES.low;
  if (software && !force) return FX_QUALITY_PROFILES.low;
  return FX_QUALITY_PROFILES[quality];
}

/** Session-wide adaptive step floor so a second play starts one tier better than where a struggling GPU ended. */
let lastEndedIndex = 0;

/** For unit/E2E tests: clears the remembered session quality step-down. */
export function forgetPostFxPace(): void {
  lastEndedIndex = 0;
}

/** Inputs to the single GPU composite pass for the current frame. */
export interface PostFrameParams {
  /** Stage show state (null when stageFx is off: clean HDR Bloom + Tone Mapping only). */
  stage: StageState | null;
  /** Song's main palette color (linear RGB 0..1) for atmospheric wash. */
  washColor: readonly [number, number, number];
  /** Track vanishing point on screen in UV coordinates (0..1 left->right, 0..1 bottom->top). */
  centerX: number;
  centerY: number;
  /** True when integrated backdrop filled the HDR buffer opaquely; false when transparent over DOM/BGA video. */
  opaqueBackdrop: boolean;
  /** Whether 번쩍임 줄이기 is active (caps bloom, kills chroma/invert/shockwave). */
  reducedFlash: boolean;
  /** Whether 동작 줄이기 (prefers-reduced-motion) is active (kills shockwave warp). */
  still: boolean;
  /** Current CSS viewport height (px), for chroma scaling matching stageLook. */
  cssHeight: number;
  /** Frame timestamp (ms) for adaptive pace watch. */
  perfNow: number;
  /** Whether gameplay is actively advancing (pace watch only steps down while running). */
  moving: boolean;
}

/** Computes radial shockwave refraction parameters from the stage's drop burst state. */
export function shockwaveParams(
  stage: Pick<StageState, 'burst' | 'burstLight'> | null,
  reducedFlash: boolean,
  still: boolean,
): { radius: number; amp: number } {
  if (!stage || reducedFlash || still || stage.burstLight <= 0.01) return { radius: 0, amp: 0 };
  // Expands cleanly from the vanishing point past the edges; strongest at drop impact, eases out fast.
  const radius = 0.08 + 1.35 * stage.burst;
  const amp = 0.022 * stage.burstLight * (1 - 0.55 * stage.burst);
  return { radius, amp };
}

/**
 * Reference JS implementation of our highlight-only Neutral/ACES hybrid tone curve (matches POST_COMPOSITE_FRAGMENT).
 * Linear identity up to `START = 0.82` so SDR notes/gears keep 100% color accuracy; above 0.82 smoothly compresses
 * HDR luminance toward 1.0 with subtle optical highlight desaturation.
 */
export function neutralHybridToneMap(r: number, g: number, b: number): [number, number, number] {
  const START = 0.82;
  const DESAT = 0.16;
  let cr = Math.max(0, r);
  let cg = Math.max(0, g);
  let cb = Math.max(0, b);
  const peak = Math.max(cr, cg, cb);
  if (peak <= START) return [cr, cg, cb];
  const d = 1 - START;
  const newPeak = 1 - (d * d) / (peak + d - START);
  const scale = newPeak / peak;
  cr *= scale;
  cg *= scale;
  cb *= scale;
  const gDesat = 1 / (DESAT * (peak - newPeak) + 1);
  return [
    newPeak + (cr - newPeak) * gDesat,
    newPeak + (cg - newPeak) * gDesat,
    newPeak + (cb - newPeak) * gDesat,
  ];
}

// ── Shared Fullscreen Triangle Vertex Shader (GLSL 300 es via RawShaderMaterial glslVersion: THREE.GLSL3) ──

const FULLSCREEN_VERTEX = `in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

// ── Pass 1: 13-Tap Karis-Weighted Selective Bright Prefilter ─────────────────────

export const BLOOM_PREFILTER_FRAGMENT = `precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uSrc;
uniform vec2 uTexel;
uniform float uThreshold;
uniform float uKnee;

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

vec3 softPrefilter(vec3 c) {
  // Clamp extreme fireflies so simultaneous chord bursts stay lustrous instead of blinding white blocks
  c = min(max(c, vec3(0.0)), vec3(6.5));
  float br = max(c.r, max(c.g, c.b));
  float knee = max(uKnee, 1e-4);
  float soft = clamp(br - uThreshold + knee, 0.0, 2.0 * knee);
  soft = (soft * soft) / (4.0 * knee);
  float contrib = max(soft, br - uThreshold) / max(br, 1e-5);
  return c * max(contrib, 0.0);
}

vec3 karisGroup(vec3 a, vec3 b, vec3 c, vec3 d) {
  vec3 avg = 0.25 * (a + b + c + d);
  return avg / (1.0 + luma(avg));
}

void main() {
  vec2 t = uTexel;
  // Jimenez 13-tap box+cross filter with Karis weighting to eliminate 1px judge-line / spark flicker
  vec3 a = softPrefilter(texture(uSrc, vUv + vec2(-2.0,  2.0) * t).rgb);
  vec3 b = softPrefilter(texture(uSrc, vUv + vec2( 0.0,  2.0) * t).rgb);
  vec3 c = softPrefilter(texture(uSrc, vUv + vec2( 2.0,  2.0) * t).rgb);
  vec3 d = softPrefilter(texture(uSrc, vUv + vec2(-1.0,  1.0) * t).rgb);
  vec3 e = softPrefilter(texture(uSrc, vUv + vec2( 1.0,  1.0) * t).rgb);
  vec3 f = softPrefilter(texture(uSrc, vUv + vec2(-2.0,  0.0) * t).rgb);
  vec3 g = softPrefilter(texture(uSrc, vUv).rgb);
  vec3 h = softPrefilter(texture(uSrc, vUv + vec2( 2.0,  0.0) * t).rgb);
  vec3 i = softPrefilter(texture(uSrc, vUv + vec2(-1.0, -1.0) * t).rgb);
  vec3 j = softPrefilter(texture(uSrc, vUv + vec2( 1.0, -1.0) * t).rgb);
  vec3 k = softPrefilter(texture(uSrc, vUv + vec2(-2.0, -2.0) * t).rgb);
  vec3 l = softPrefilter(texture(uSrc, vUv + vec2( 0.0, -2.0) * t).rgb);
  vec3 m = softPrefilter(texture(uSrc, vUv + vec2( 2.0, -2.0) * t).rgb);

  vec3 g0 = karisGroup(d, e, i, j);
  vec3 g1 = karisGroup(a, b, f, g);
  vec3 g2 = karisGroup(b, c, g, h);
  vec3 g3 = karisGroup(f, g, k, l);
  vec3 g4 = karisGroup(g, h, l, m);

  float w0 = 0.5 / (1.0 + luma(0.25 * (d + e + i + j)));
  float w1 = 0.125 / (1.0 + luma(0.25 * (a + b + f + g)));
  float w2 = 0.125 / (1.0 + luma(0.25 * (b + c + g + h)));
  float w3 = 0.125 / (1.0 + luma(0.25 * (f + g + k + l)));
  float w4 = 0.125 / (1.0 + luma(0.25 * (g + h + l + m)));

  vec3 res = (0.5 * g0 + 0.125 * (g1 + g2 + g3 + g4)) / max(w0 + w1 + w2 + w3 + w4, 1e-4);
  outColor = vec4(max(res, vec3(0.0)), 1.0);
}`;

// ── Pass 2: Dual-Kawase 5-Tap Downsample ────────────────────────────────────────

export const KAWASE_DOWN_FRAGMENT = `precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uSrc;
uniform vec2 uHalfPixel;

void main() {
  vec3 sum = texture(uSrc, vUv).rgb * 4.0;
  sum += texture(uSrc, vUv - uHalfPixel.xy).rgb;
  sum += texture(uSrc, vUv + uHalfPixel.xy).rgb;
  sum += texture(uSrc, vUv + vec2( uHalfPixel.x, -uHalfPixel.y)).rgb;
  sum += texture(uSrc, vUv + vec2(-uHalfPixel.x,  uHalfPixel.y)).rgb;
  outColor = vec4(sum * 0.125, 1.0);
}`;

// ── Pass 3: Dual-Kawase 8-Tap Tent Upsample + Progressive Mip Blend ─────────────

export const KAWASE_UP_FRAGMENT = `precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uLow;
uniform sampler2D uHigh;
uniform vec2 uHalfPixel;
uniform float uScatter;

void main() {
  vec2 hp = uHalfPixel;
  vec3 sum = texture(uLow, vUv + vec2(-hp.x * 2.0, 0.0)).rgb;
  sum += texture(uLow, vUv + vec2(-hp.x,  hp.y)).rgb * 2.0;
  sum += texture(uLow, vUv + vec2(0.0,  hp.y * 2.0)).rgb;
  sum += texture(uLow, vUv + vec2( hp.x,  hp.y)).rgb * 2.0;
  sum += texture(uLow, vUv + vec2( hp.x * 2.0, 0.0)).rgb;
  sum += texture(uLow, vUv + vec2( hp.x, -hp.y)).rgb * 2.0;
  sum += texture(uLow, vUv + vec2(0.0, -hp.y * 2.0)).rgb;
  sum += texture(uLow, vUv + vec2(-hp.x, -hp.y)).rgb * 2.0;
  vec3 blurred = sum / 12.0;
  vec3 curr = texture(uHigh, vUv).rgb;
  outColor = vec4(curr + blurred * uScatter, 1.0);
}`;

// ── Pass 4: Single Unified GPU Composite Shader ─────────────────────────────────

export const POST_COMPOSITE_FRAGMENT = `precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform vec2 uResolution;
uniform vec2 uCenter;
uniform float uBloomStrength;
uniform float uChromaPx;
uniform float uShockRadius;
uniform float uShockAmp;
uniform float uSat;
uniform float uInvert;
uniform float uWash;
uniform vec3 uWashColor;
uniform float uVignette;
uniform float uOpaque;

// Highlight-only Neutral/ACES hybrid filmic shoulder:
// Exact 1:1 identity for SDR albedo [0..0.82] (zero gear/note/floor darkening or hue shift), with C1-continuous
// compression above 0.82 and subtle optical desaturation so HDR emissives glow with white-hot cores + saturated halos.
vec3 toneMapNeutralHybrid(vec3 color) {
  const float startCompression = 0.82;
  const float desaturation = 0.16;
  color = max(color, vec3(0.0));
  float peak = max(color.r, max(color.g, color.b));
  if (peak <= startCompression) return color;
  float d = 1.0 - startCompression;
  float newPeak = 1.0 - d * d / (peak + d - startCompression);
  color *= newPeak / peak;
  float g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
  return mix(color, vec3(newPeak), g);
}

vec3 linearToSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}

// Hue-preserving invert (matches CSS invert(1) hue-rotate(180deg) in sRGB space without DOM filter cost)
vec3 hueTurn180(vec3 c) {
  const vec3 k = vec3(0.57735027);
  // cos(pi) = -1, sin(pi) = 0 -> -c + 2 * k * dot(k, c)
  return clamp(-c + 2.0 * k * dot(k, c), 0.0, 1.0);
}

// Triangular-PDF screen-space dither to eliminate 8-bit dark gradient banding
float ditherTri(vec2 fragCoord) {
  float n1 = fract(sin(dot(fragCoord, vec2(12.9898, 78.233))) * 43758.5453);
  float n2 = fract(sin(dot(fragCoord + vec2(17.13, 31.71), vec2(39.346, 11.135))) * 43758.5453);
  return (n1 + n2 - 1.0) / 255.0;
}

void main() {
  float aspect = uResolution.x / max(uResolution.y, 1.0);
  vec2 uv = vUv;

  // 1) Radial Shockwave UV Refraction (expanding optical wave from the lane's far vanishing point)
  if (uShockAmp > 0.0002) {
    vec2 fromCenter = (uv - uCenter) * vec2(aspect, 1.0);
    float dist = length(fromCenter);
    float band = exp(-pow((dist - uShockRadius) / 0.14, 2.0));
    // Attenuated near center so falling notes along the middle track stay readable
    float safe = smoothstep(0.06, 0.24, dist);
    vec2 dir = dist > 1e-4 ? fromCenter / dist : vec2(0.0);
    uv -= (dir * vec2(1.0 / aspect, 1.0)) * (uShockAmp * band * safe);
    uv = clamp(uv, vec2(0.001), vec2(0.999));
  }

  // 2) Radial Optical Chromatic Aberration (zero at screen center, quadratic toward edges; UV clamped = zero black edge bands)
  vec4 baseSample = texture(uScene, uv);
  vec3 hdr = baseSample.rgb;
  float alpha = clamp(baseSample.a, 0.0, 1.0);
  float alphaR = alpha;
  float alphaB = alpha;

  if (uChromaPx > 0.05) {
    vec2 fromMid = uv - vec2(0.5);
    float edgeWeight = 0.25 + 1.5 * dot(fromMid, fromMid);
    vec2 pxShift = (fromMid / max(length(fromMid), 0.15)) * (uChromaPx * edgeWeight) / max(uResolution, vec2(1.0));
    vec2 uvR = clamp(uv + pxShift, vec2(0.001), vec2(0.999));
    vec2 uvB = clamp(uv - pxShift, vec2(0.001), vec2(0.999));
    vec4 sR = texture(uScene, uvR);
    vec4 sB = texture(uScene, uvB);
    hdr.r = sR.r;
    hdr.b = sB.b;
    alphaR = clamp(sR.a, 0.0, 1.0);
    alphaB = clamp(sB.a, 0.0, 1.0);
  }

  // 3) Selective Dual-Kawase HDR Bloom
  vec3 bloom = vec3(0.0);
  if (uBloomStrength > 0.001) {
    bloom = texture(uBloom, uv).rgb * uBloomStrength;
  }

  // 4) Combine, Tone Map & Grade (supports both opaque integrated backdrop and transparent BGA overlay)
  if (uOpaque > 0.5) {
    vec3 combined = hdr + bloom;
    vec3 mapped = linearToSrgb(toneMapNeutralHybrid(combined));
    // Atmospheric color wash
    if (uWash > 0.001) mapped = mix(mapped, clamp(mapped + uWashColor * 0.55, 0.0, 1.0), uWash);
    // Stage saturation
    if (abs(uSat - 1.0) > 0.005) {
      float lum = dot(mapped, vec3(0.2126, 0.7152, 0.0722));
      mapped = max(mix(vec3(lum), mapped, uSat), vec3(0.0));
    }
    // Negative drop slam
    if (uInvert > 0.5) mapped = hueTurn180(1.0 - mapped);
    // Cinema vignette (soft darkening toward edges)
    if (uVignette > 0.001) {
      vec2 ve = (vUv - vec2(0.5, 0.44)) * vec2(1.18, 1.25);
      float vig = smoothstep(0.32, 1.15, length(ve));
      mapped *= 1.0 - uVignette * 0.85 * vig;
    }
    mapped = clamp(mapped + ditherTri(gl_FragCoord.xy), 0.0, 1.0);
    outColor = vec4(mapped, 1.0);
  } else {
    // Transparent canvas mode (over BGA video or still jacket):
    // Unpremultiply per channel so radial chroma fringes stay clean, then output strictly valid premultiplied
    // RGBA (outRgb <= outAlpha) so bloom halos over transparent BGA work identically on all compositors/captures.
    vec3 unpremul = vec3(
      alphaR > 0.002 ? hdr.r / alphaR : 0.0,
      alpha > 0.002 ? hdr.g / alpha : 0.0,
      alphaB > 0.002 ? hdr.b / alphaB : 0.0
    );
    vec3 graded = linearToSrgb(toneMapNeutralHybrid(unpremul));
    if (abs(uSat - 1.0) > 0.005) {
      float lum = dot(graded, vec3(0.2126, 0.7152, 0.0722));
      graded = clamp(mix(vec3(lum), graded, uSat), 0.0, 1.0);
    }
    float baseAlpha = max(alpha, max(alphaR, alphaB));
    if (uInvert > 0.5 && baseAlpha > 0.002) graded = hueTurn180(1.0 - graded);
    vec3 mappedScene = vec3(graded.r * alphaR, graded.g * alpha, graded.b * alphaB);
    vec3 mappedBloom = linearToSrgb(toneMapNeutralHybrid(bloom));
    vec3 outRgb = clamp(mappedScene + mappedBloom * (1.0 - mappedScene * 0.35), 0.0, 1.0);
    float outAlpha = clamp(max(baseAlpha, max(outRgb.r, max(outRgb.g, outRgb.b))), 0.0, 1.0);
    outColor = vec4(outRgb, outAlpha);
  }
}`;

interface PassRig {
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
  mesh: THREE.Mesh;
  material: THREE.RawShaderMaterial;
}

function makeFullscreenTriangle(): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  return geo;
}

function makePass(geometry: THREE.BufferGeometry, fragmentShader: string, uniforms: Record<string, THREE.IUniform>): PassRig {
  const material = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: FULLSCREEN_VERTEX,
    fragmentShader,
    uniforms,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(mesh);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  return { scene, camera, mesh, material };
}

export interface PostPipelineOptions {
  quality: FxQuality;
  /** True for tests/captures to force HDR post-processing even on a software renderer. */
  force?: boolean;
  /** Called whenever runtime adaptive quality steps down (including to 'low' bypass). */
  onQualityChange?: (quality: FxQuality) => void;
}

/**
 * Manages the HDR render target, Dual-Kawase bloom pyramid, and single composite pass for TrackRenderer.
 */
export class PostPipeline {
  private readonly triangle = makeFullscreenTriangle();
  private readonly prefilterPass: PassRig;
  private readonly downPass: PassRig;
  private readonly upPass: PassRig;
  private readonly compositePass: PassRig;
  private readonly options: PostPipelineOptions;
  private readonly watch = new PaceWatch();
  private readonly lookScratch: StageLook = { sat: 1, invert: false, chroma: 0 };

  private hdrTarget: THREE.WebGLRenderTarget | null = null;
  private bloomDown: THREE.WebGLRenderTarget[] = [];
  private bloomUp: THREE.WebGLRenderTarget[] = [];
  private maxSamples = 0;
  private halfFloatSupported = false;
  private software = false;
  private requestedQuality: FxQuality;
  private runtimeQuality: FxQuality;
  private cssWidth = 1;
  private cssHeight = 1;
  private dpr = 1;
  private lastPerf = NaN;
  private disposed = false;

  /** Telemetry of the last rendered frame (for data-post-* attributes & E2E verification). */
  lastChromaPx = 0;
  lastInvert = false;
  lastShockAmp = 0;

  constructor(renderer: THREE.WebGLRenderer, options: PostPipelineOptions) {
    this.options = options;
    this.requestedQuality = options.quality;
    this.runtimeQuality = options.quality;

    this.prefilterPass = makePass(this.triangle, BLOOM_PREFILTER_FRAGMENT, {
      uSrc: { value: null },
      uTexel: { value: new THREE.Vector2(1 / 640, 1 / 360) },
      uThreshold: { value: 0.96 },
      uKnee: { value: 0.35 },
    });
    this.downPass = makePass(this.triangle, KAWASE_DOWN_FRAGMENT, {
      uSrc: { value: null },
      uHalfPixel: { value: new THREE.Vector2(0.5 / 320, 0.5 / 180) },
    });
    this.upPass = makePass(this.triangle, KAWASE_UP_FRAGMENT, {
      uLow: { value: null },
      uHigh: { value: null },
      uHalfPixel: { value: new THREE.Vector2(0.5 / 320, 0.5 / 180) },
      uScatter: { value: 0.74 },
    });
    this.compositePass = makePass(this.triangle, POST_COMPOSITE_FRAGMENT, {
      uScene: { value: null },
      uBloom: { value: null },
      uResolution: { value: new THREE.Vector2(1280, 720) },
      uCenter: { value: new THREE.Vector2(0.5, 0.9) },
      uBloomStrength: { value: 0.82 },
      uChromaPx: { value: 0 },
      uShockRadius: { value: 0 },
      uShockAmp: { value: 0 },
      uSat: { value: 1 },
      uInvert: { value: 0 },
      uWash: { value: 0 },
      uWashColor: { value: new THREE.Vector3(0.22, 0.89, 1) },
      uVignette: { value: 0 },
      uOpaque: { value: 0 },
    });

    this.probeContext(renderer);
    // Start at most one tier better than where the last play ended on this hardware
    if (!this.software && !options.force && this.requestedQuality !== 'low') {
      const reqIdx = QUALITY_LADDER.indexOf(this.requestedQuality);
      const startIdx = Math.max(reqIdx, Math.min(QUALITY_LADDER.length - 1, Math.max(0, lastEndedIndex - 1)));
      this.runtimeQuality = QUALITY_LADDER[startIdx];
    }
  }

  /** Effective quality profile currently running (incorporating hardware & adaptive step-down). */
  get profile(): PostProfile {
    return postProfileFor(this.runtimeQuality, this.software, this.halfFloatSupported, this.options.force);
  }

  /** Whether the offscreen HDR + Bloom + GPU Composite pipeline is active right now. */
  get active(): boolean {
    return !this.disposed && this.profile.enabled;
  }

  /** Whether the active WebGL2 context is running on a software rasterizer. */
  get isSoftware(): boolean {
    return this.software;
  }

  /** Current status label for canvas data-post-fx telemetry. */
  get mode(): 'hdr' | 'bypass' | 'off' {
    if (this.requestedQuality === 'low') return 'off';
    return this.active ? 'hdr' : 'bypass';
  }

  /** Re-inspects capabilities on initial setup or after TrackRenderer adopts a new WebGL context. */
  rebindContext(renderer: THREE.WebGLRenderer): void {
    this.disposeTargets();
    this.probeContext(renderer);
    if (this.active && this.cssWidth > 0 && this.cssHeight > 0) this.allocateTargets();
  }

  private probeContext(renderer: THREE.WebGLRenderer): void {
    const gl = renderer.getContext();
    this.software = isSoftwareGl(gl);
    this.halfFloatSupported = supportsHalfFloatRenderTarget(gl);
    try {
      this.maxSamples = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext ? Number(gl.getParameter(gl.MAX_SAMPLES) ?? 0) : 0;
    } catch {
      this.maxSamples = 0;
    }
  }

  /** Updates the user's requested quality preset at runtime (e.g. live settings change). */
  setQuality(quality: FxQuality): void {
    if (quality === this.requestedQuality && quality === this.runtimeQuality) return;
    this.requestedQuality = quality;
    this.runtimeQuality = quality;
    this.watch.again();
    this.disposeTargets();
    if (this.active && this.cssWidth > 0 && this.cssHeight > 0) this.allocateTargets();
    this.options.onQualityChange?.(this.profile.quality);
  }

  resize(cssWidth: number, cssHeight: number, devicePixelRatio: number): void {
    this.cssWidth = Math.max(1, cssWidth);
    this.cssHeight = Math.max(1, cssHeight);
    this.dpr = Math.max(1, devicePixelRatio || 1);
    if (!this.active) {
      this.disposeTargets();
      return;
    }
    this.allocateTargets();
  }

  /** Precompiles all post-processing shader programs during TrackRenderer.warm(). */
  warm(renderer: THREE.WebGLRenderer): void {
    if (!this.active) return;
    if (!this.hdrTarget) this.allocateTargets();
    if (!this.hdrTarget) return;
    const prevClip = renderer.localClippingEnabled;
    renderer.localClippingEnabled = false;
    this.prefilterPass.material.uniforms.uSrc.value = this.hdrTarget.texture;
    renderer.compile(this.prefilterPass.scene, this.prefilterPass.camera);
    if (this.bloomDown.length > 0) {
      this.downPass.material.uniforms.uSrc.value = this.bloomDown[0].texture;
      renderer.compile(this.downPass.scene, this.downPass.camera);
      this.upPass.material.uniforms.uLow.value = this.bloomDown[0].texture;
      this.upPass.material.uniforms.uHigh.value = this.bloomDown[0].texture;
      renderer.compile(this.upPass.scene, this.upPass.camera);
    }
    this.compositePass.material.uniforms.uScene.value = this.hdrTarget.texture;
    this.compositePass.material.uniforms.uBloom.value = this.bloomUp[0]?.texture ?? this.bloomDown[0]?.texture ?? this.hdrTarget.texture;
    renderer.compile(this.compositePass.scene, this.compositePass.camera);
    renderer.localClippingEnabled = prevClip;
  }

  /** Binds and clears the linear HalfFloat HDR target before rendering the scene passes. */
  beginScene(renderer: THREE.WebGLRenderer, opaqueBackdrop: boolean): boolean {
    if (!this.active) return false;
    if (!this.hdrTarget) this.allocateTargets();
    if (!this.hdrTarget) return false;
    renderer.setRenderTarget(this.hdrTarget);
    renderer.setClearColor(0x000000, opaqueBackdrop ? 1 : 0);
    renderer.clear(true, true, false);
    return true;
  }

  /** Runs Dual-Kawase Selective Bloom and the unified GPU composite pass to the screen. */
  finishScene(renderer: THREE.WebGLRenderer, params: PostFrameParams): void {
    const profile = this.profile;
    if (!this.hdrTarget || !profile.enabled) {
      renderer.setRenderTarget(null);
      return;
    }

    // Adaptive quality step-down if live frames stay slow on real hardware
    const since = Number.isNaN(this.lastPerf) ? 0 : Math.max(0, params.perfNow - this.lastPerf);
    this.lastPerf = params.perfNow;
    if (!this.options.force && params.moving && since > 0 && since < 1000 && this.watch.frame(since, params.perfNow)) {
      const idx = QUALITY_LADDER.indexOf(this.runtimeQuality);
      if (idx >= 0 && idx + 1 < QUALITY_LADDER.length) {
        this.runtimeQuality = QUALITY_LADDER[idx + 1];
        this.watch.again();
        this.options.onQualityChange?.(this.profile.quality);
        // Reallocate for next frame; still finish presenting this frame cleanly
        queueMicrotask(() => {
          if (this.disposed) return;
          this.disposeTargets();
          if (this.active) this.allocateTargets();
        });
      }
    }

    const prevClip = renderer.localClippingEnabled;
    const prevAutoClear = renderer.autoClear;
    renderer.localClippingEnabled = false;
    renderer.autoClear = false;

    const mips = Math.min(profile.bloomMips, this.bloomDown.length);
    let bloomTex: THREE.Texture = this.hdrTarget.texture;
    const bloomEnabled = mips > 0 && profile.bloomStrength > 0.001;

    if (bloomEnabled) {
      // Pass 1: Selective Bright Prefilter (13-tap Karis-weighted)
      const pu = this.prefilterPass.material.uniforms;
      pu.uSrc.value = this.hdrTarget.texture;
      pu.uTexel.value.set(1 / this.hdrTarget.width, 1 / this.hdrTarget.height);
      pu.uThreshold.value = profile.bloomThreshold;
      pu.uKnee.value = profile.bloomKnee;
      renderer.setRenderTarget(this.bloomDown[0]);
      renderer.render(this.prefilterPass.scene, this.prefilterPass.camera);

      // Pass 2: Dual-Kawase Downsample chain
      const du = this.downPass.material.uniforms;
      for (let i = 1; i < mips; i++) {
        const src = this.bloomDown[i - 1];
        const dst = this.bloomDown[i];
        du.uSrc.value = src.texture;
        du.uHalfPixel.value.set(0.5 / src.width, 0.5 / src.height);
        renderer.setRenderTarget(dst);
        renderer.render(this.downPass.scene, this.downPass.camera);
      }

      // Pass 3: Dual-Kawase Upsample chain with progressive scatter blend
      const uu = this.upPass.material.uniforms;
      uu.uScatter.value = profile.bloomScatter;
      if (mips === 1) {
        bloomTex = this.bloomDown[0].texture;
      } else {
        let low = this.bloomDown[mips - 1];
        for (let i = mips - 2; i >= 0; i--) {
          const high = this.bloomDown[i];
          const dst = this.bloomUp[i];
          uu.uLow.value = low.texture;
          uu.uHigh.value = high.texture;
          uu.uHalfPixel.value.set(0.5 / low.width, 0.5 / low.height);
          renderer.setRenderTarget(dst);
          renderer.render(this.upPass.scene, this.upPass.camera);
          low = dst;
        }
        bloomTex = this.bloomUp[0].texture;
      }
    }

    // Pass 4: Unified GPU Final Composite to Screen
    const cu = this.compositePass.material.uniforms;
    const stage = params.stage;
    const look = stage ? stageLook(stage, params.cssHeight, this.lookScratch) : null;
    const chromaPx = look && !params.reducedFlash ? look.chroma : 0;
    const invert = Boolean(look && look.invert && !params.reducedFlash);
    const shock = shockwaveParams(stage, params.reducedFlash, params.still);
    // Stage saturation: when integrated backdrop is active, backdrop applies its share and composite applies the stage look;
    // when stage is null (stageFx off), sat stays strictly 1.0.
    const sat = look ? look.sat : 1;
    const wash = stage && params.opaqueBackdrop ? Math.min(1, Math.max(0, stage.wash)) * 0.14 : 0;
    const vignette = stage && params.opaqueBackdrop ? Math.min(1, Math.max(0, stage.vignette)) * 0.85 : 0;

    this.lastChromaPx = chromaPx;
    this.lastInvert = invert;
    this.lastShockAmp = shock.amp;

    cu.uScene.value = this.hdrTarget.texture;
    cu.uBloom.value = bloomTex;
    cu.uResolution.value.set(this.hdrTarget.width, this.hdrTarget.height);
    cu.uCenter.value.set(params.centerX, params.centerY);
    cu.uBloomStrength.value = bloomEnabled ? profile.bloomStrength * (params.reducedFlash ? 0.35 : 1) : 0;
    cu.uChromaPx.value = chromaPx;
    cu.uShockRadius.value = shock.radius;
    cu.uShockAmp.value = shock.amp;
    cu.uSat.value = sat;
    cu.uInvert.value = invert ? 1 : 0;
    cu.uWash.value = wash;
    cu.uWashColor.value.set(params.washColor[0], params.washColor[1], params.washColor[2]);
    cu.uVignette.value = vignette;
    cu.uOpaque.value = params.opaqueBackdrop ? 1 : 0;

    renderer.setRenderTarget(null);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, false, false);
    renderer.render(this.compositePass.scene, this.compositePass.camera);

    renderer.localClippingEnabled = prevClip;
    renderer.autoClear = prevAutoClear;
  }

  private allocateTargets(): void {
    const profile = this.profile;
    if (!profile.enabled) return;
    const scale = Math.min(this.dpr, profile.maxDpr);
    const width = Math.max(2, Math.round(this.cssWidth * scale));
    const height = Math.max(2, Math.round(this.cssHeight * scale));
    const samples = Math.min(profile.samples, this.maxSamples);

    if (this.hdrTarget && this.hdrTarget.width === width && this.hdrTarget.height === height && this.hdrTarget.samples === samples && this.bloomDown.length === profile.bloomMips) {
      return;
    }
    this.disposeTargets();

    this.hdrTarget = new THREE.WebGLRenderTarget(width, height, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      samples,
    });
    this.hdrTarget.texture.colorSpace = THREE.LinearSRGBColorSpace;

    let mw = Math.max(2, width >> 1);
    let mh = Math.max(2, height >> 1);
    for (let i = 0; i < profile.bloomMips; i++) {
      const opts: THREE.RenderTargetOptions = {
        type: THREE.HalfFloatType,
        format: THREE.RGBAFormat,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        stencilBuffer: false,
      };
      const down = new THREE.WebGLRenderTarget(mw, mh, opts);
      down.texture.colorSpace = THREE.LinearSRGBColorSpace;
      this.bloomDown.push(down);
      if (i < profile.bloomMips - 1) {
        const up = new THREE.WebGLRenderTarget(mw, mh, opts);
        up.texture.colorSpace = THREE.LinearSRGBColorSpace;
        this.bloomUp.push(up);
      }
      mw = Math.max(2, mw >> 1);
      mh = Math.max(2, mh >> 1);
    }
  }

  private disposeTargets(): void {
    this.hdrTarget?.dispose();
    this.hdrTarget = null;
    for (const rt of this.bloomDown) rt.dispose();
    for (const rt of this.bloomUp) rt.dispose();
    this.bloomDown.length = 0;
    this.bloomUp.length = 0;
  }

  dispose(): void {
    if (!this.disposed && !this.software && !this.options.force && this.requestedQuality !== 'low') {
      lastEndedIndex = Math.max(0, QUALITY_LADDER.indexOf(this.runtimeQuality));
    }
    this.disposed = true;
    this.disposeTargets();
    for (const pass of [this.prefilterPass, this.downPass, this.upPass, this.compositePass]) pass.material.dispose();
    this.triangle.dispose();
  }
}
