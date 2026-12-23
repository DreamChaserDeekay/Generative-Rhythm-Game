import * as THREE from 'three';
import type { FxVisual } from '../audio/fxRack';
import { PaceWatch } from '../stage/backdrop';
import { stageLook, type StageLook } from '../stage/layers';
import type { StageState } from '../stage/sample';
import { LIGHT_OVER } from './lightBlend';

/**
 * Split-Pass Unified WebGL2 HDR + Selective Dual-Kawase Bloom Pipeline (Phase 1).
 *
 * Keeps all SDR track geometry (notes, gears, floor, lane tints, bar lines, covers, standees)
 * rendering directly to the default sRGB framebuffer with native hardware MSAA and exact 1:1 sRGB
 * alpha blending (zero linear-space brightening, zero tone-mapping distortion, zero bloom bleed on
 * SDR notes/gears), while elevating light sources and the integrated backdrop to linear HalfFloat HDR:
 *
 *   1. Backdrop HDR Pass   StageBackdropPass -> `backdropTarget` (HalfFloat, capped at `backdropMaxPx`,
 *                          0x MSAA, no depth). Radial shockwave refraction runs ONLY on backdrop UVs so
 *                          the 3D judge line and notes never move (0 px displacement).
 *   2. Backdrop Present    Draws `backdropTarget` directly to screen with edge-clamped radial chromatic
 *                          aberration, highlight-only HDR rolloff (>0.88), wash, vignette & dithering.
 *   3. Direct SDR Track    Renders standees and 3D track/notes/gears directly to screen (exact sRGB).
 *   4. Selective Bloom Src Extracts strictly HDR (>1.0) backdrop light via 13-tap Karis prefilter into
 *                          1/2-res HalfFloat `bloomDown[0]`, then additively draws ONLY the dedicated
 *                          3D emissive bloom scene (`bloomScene`: judge glow/shines, active hits,
 *                          flashes, holds, flows, key beams — never notes or gears).
 *   5. Dual-Kawase Pyramid 3..5 mip 5-tap down / 8-tap tent upsample with progressive scatter blend.
 *   6. Bloom Overlay       Single fullscreen pass over screen with edge-clamped radial CA and valid premultiplied
 *                          RGBA output over transparent BGA/still-jacket layers; halos that meet keep their
 *                          colours (lightBlend.ts).
 *
 * Software renderers (SwiftShader, llvmpipe, Basic Render) and 'low' quality automatically bypass
 * offscreen passes (zero frame cost) unless `force` is requested by DEV tests/captures.
 */

export const FX_QUALITIES = ['ultra', 'high', 'medium', 'low'] as const;
export type FxQuality = (typeof FX_QUALITIES)[number];

export interface PostProfile {
  quality: FxQuality;
  /** Whether the offscreen HDR Backdrop + Selective Dual-Kawase Bloom passes run. */
  enabled: boolean;
  /** Maximum devicePixelRatio used for the 1/2-res bloom pyramid sizing. */
  maxDpr: number;
  /** Number of Dual-Kawase mip levels (0 = bloom off). */
  bloomMips: number;
  /** Bloom strength at normal reducedFlash=false. */
  bloomStrength: number;
  /** Progressive scatter factor between upsample mips (0.5..0.9: higher = wider silky halo). */
  bloomScatter: number;
  /** Strict HDR luminance threshold for backdrop prefilter (>= 1.0 so SDR never enters bloom). */
  bloomThreshold: number;
  /** Soft-knee width (0 = strict cutoff above threshold so SDR <= 1.0 emits 0 bloom). */
  bloomKnee: number;
  /** Multiplier applied to selective HDR emissive light sources (bloomScene emitters & backdrop rays). */
  emissiveScale: number;
  /** Maximum width (px) for the integrated HDR backdrop render target (enforced on allocation). */
  backdropMaxPx: number;
}

export const FX_QUALITY_PROFILES: Readonly<Record<FxQuality, PostProfile>> = {
  ultra: {
    quality: 'ultra',
    enabled: true,
    maxDpr: 2,
    bloomMips: 5,
    bloomStrength: 0.92,
    bloomScatter: 0.72,
    bloomThreshold: 1.0,
    bloomKnee: 0,
    emissiveScale: 1.15,
    backdropMaxPx: 2560,
  },
  high: {
    quality: 'high',
    enabled: true,
    maxDpr: 1.5,
    bloomMips: 4,
    bloomStrength: 0.82,
    bloomScatter: 0.68,
    bloomThreshold: 1.0,
    bloomKnee: 0,
    emissiveScale: 1.0,
    backdropMaxPx: 1920,
  },
  medium: {
    quality: 'medium',
    enabled: true,
    maxDpr: 1,
    bloomMips: 3,
    bloomStrength: 0.68,
    bloomScatter: 0.62,
    bloomThreshold: 1.0,
    bloomKnee: 0,
    emissiveScale: 0.88,
    backdropMaxPx: 1280,
  },
  low: {
    quality: 'low',
    enabled: false,
    maxDpr: 1.5,
    bloomMips: 0,
    bloomStrength: 0,
    bloomScatter: 0,
    bloomThreshold: 1.0,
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

/** Computes aspect-preserving backdrop RT dimensions capped at `maxPx` width (enforces `backdropMaxPx`). */
export function backdropTargetSize(cssWidth: number, cssHeight: number, dpr: number, maxPx: number): { width: number; height: number } {
  const rawW = Math.max(2, Math.round(cssWidth * dpr));
  const rawH = Math.max(2, Math.round(cssHeight * dpr));
  if (maxPx <= 0 || rawW <= maxPx) return { width: rawW, height: rawH };
  const scale = maxPx / rawW;
  return { width: maxPx, height: Math.max(2, Math.round(rawH * scale)) };
}

/** Session-wide adaptive step floor so a second play starts one tier better than where a struggling GPU ended. */
let lastEndedIndex = 0;

/** For unit/E2E tests: clears the remembered session quality step-down. */
export function forgetPostFxPace(): void {
  lastEndedIndex = 0;
}

/** Inputs to the GPU backdrop present and bloom overlay passes for the current frame. */
export interface PostFrameParams {
  /** Stage show state (null when stageFx is off: clean Selective HDR Bloom only). */
  stage: StageState | null;
  /** Song's main palette color (linear RGB 0..1) for atmospheric wash on the backdrop. */
  washColor: readonly [number, number, number];
  /** Track vanishing point on screen in UV coordinates (0..1 left->right, 0..1 bottom->top). */
  centerX: number;
  centerY: number;
  /** Whether 번쩍임 줄이기 is active (caps bloom, kills chroma/invert/shockwave). */
  reducedFlash: boolean;
  /** Whether 동작 줄이기 (prefers-reduced-motion) is active (kills backdrop shockwave warp). */
  still: boolean;
  /** Current CSS viewport height (px), for chroma scaling matching stageLook. */
  cssHeight: number;
  /** Frame timestamp (ms) for adaptive pace watch. */
  perfNow: number;
  /** Whether gameplay is actively advancing (pace watch only steps down while running). */
  moving: boolean;
  /** Phase 4 live FX audio visual snapshot (`fx.visualAt(songNow)`), optional. */
  fx?: FxVisual | null;
}

/** Sanitized GPU backdrop FX state computed from `FxVisual` with WCAG / `reducedFlash` / `still` guarantees. */
export interface FxScreenState {
  lowpass: number;
  highpass: number;
  tapeStop: number;
  bitcrush: number;
  sweep: number;
  sidechain: number;
  echo: number;
  gate: number;
  retrigger: number;
  slice: number;
  slicePhase: number;
  chromaBoostPx: number;
}

export function restFxScreenState(): FxScreenState {
  return {
    lowpass: 0,
    highpass: 0,
    tapeStop: 0,
    bitcrush: 0,
    sweep: 0,
    sidechain: 0,
    echo: 0,
    gate: 0,
    retrigger: 0,
    slice: 0,
    slicePhase: 0,
    chromaBoostPx: 0,
  };
}

const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);

/**
 * Maps live `FxVisual` values to backdrop-only GPU post-processing parameters (zero heap allocation).
 * Guarantees:
 *   - 0 across all fields when `fx` is null or idle (exact bit-for-bit identity).
 *   - Retrigger backdrop glitch seed is strictly rate-limited (<= 1.82 Hz via `perfNow / 550`) with steady
 *     chromatic fringe (no 10 Hz sawtooth jumps) so high-contrast jackets at brightness 1.0 stay WCAG 2.3.1 safe;
 *     exact rapid beat-slice rhythm is communicated by the small-area 3D side ribbon (`FxRibbon3D`).
 *   - `reducedFlash`: disables high-rate `gate`, `retrigger` glitch & chromatic fringe.
 *   - `still`: freezes all dynamic oscillations (`sweep`, `sidechain`, `gate`, `retrigger`) to 0 and locks continuous FX steady.
 */
export function fxScreenParams(
  fx: FxVisual | null | undefined,
  reducedFlash: boolean,
  still: boolean,
  out: FxScreenState = restFxScreenState(),
  perfNow = 0,
): FxScreenState {
  out.lowpass = 0;
  out.highpass = 0;
  out.tapeStop = 0;
  out.bitcrush = 0;
  out.sweep = 0;
  out.sidechain = 0;
  out.echo = 0;
  out.gate = 0;
  out.retrigger = 0;
  out.slice = 0;
  out.slicePhase = 0;
  out.chromaBoostPx = 0;
  if (!fx) return out;

  const hasKinds = fx.kinds.length > 0;
  if (!hasKinds && fx.echo <= 0.005) return out;

  out.lowpass = still ? (fx.lowpass > 0.05 ? 0.45 : 0) : clamp01(fx.lowpass);
  out.highpass = still ? (fx.highpass > 0.05 ? 0.45 : 0) : clamp01(fx.highpass);
  out.tapeStop = still ? (fx.tapeStop > 0.05 ? 0.5 : 0) : clamp01(fx.tapeStop);
  out.bitcrush = fx.bitcrush > 0.5 ? (reducedFlash ? 0.5 : 1) : 0;
  out.echo = still ? (fx.echo > 0.05 ? 0.4 : 0) : clamp01(fx.echo);

  if (!still) {
    out.sweep = Math.max(-1, Math.min(1, fx.sweep)) * (reducedFlash ? 0.4 : 1);
    out.sidechain = clamp01(fx.sidechain) * (reducedFlash ? 0.35 : 1);
    if (!reducedFlash) {
      out.gate = fx.gate > 0.5 ? 1 : 0;
      if (fx.retrigger > 0.5) {
        out.retrigger = 1;
        // Strictly <= 1.82 Hz stepped seed (every 550 ms) with steady envelope (zero 10 Hz sawtooth jumps)
        out.slice = Math.floor(Math.max(0, perfNow) / 550);
        out.slicePhase = 0;
      }
      // Steady chromatic fringe while retrigger is held (no per-slice sawtooth spike)
      out.chromaBoostPx = out.highpass * 1.6 + out.retrigger * 2.2 + Math.abs(out.sweep) * 1.4;
    }
  }
  return out;
}

/** Computes backdrop-only radial shockwave refraction parameters from the stage's drop burst state. */
export function shockwaveParams(
  stage: Pick<StageState, 'burst' | 'burstLight'> | null,
  reducedFlash: boolean,
  still: boolean,
): { radius: number; amp: number } {
  if (!stage || reducedFlash || still || stage.burstLight <= 0.01) return { radius: 0, amp: 0 };
  // Expands cleanly across the backdrop from the vanishing point; 3D track & judge line are never warped.
  const radius = 0.08 + 1.35 * stage.burst;
  const amp = 0.028 * stage.burstLight * (1 - 0.55 * stage.burst);
  return { radius, amp };
}

/**
 * Reference JS implementation of our highlight-only Neutral/ACES hybrid tone curve used on HDR backdrop light
 * (SDR 3D notes & gears render directly to the sRGB framebuffer and never pass through tone mapping).
 * Exact 1:1 identity up to `START = 0.88`; above 0.88 smoothly compresses HDR luminance into [0.88, 1.0).
 */
export function neutralHybridToneMap(r: number, g: number, b: number): [number, number, number] {
  const START = 0.88;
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

// ── Pass 1: 13-Tap Karis-Weighted Strict HDR Bright Prefilter (Backdrop -> Bloom Pyramid) ──

export const BLOOM_PREFILTER_FRAGMENT = `precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uSrc;
uniform vec2 uTexel;
uniform float uThreshold;
uniform float uKnee;

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

vec3 strictPrefilter(vec3 c) {
  c = min(max(c, vec3(0.0)), vec3(6.5));
  float br = max(c.r, max(c.g, c.b));
  if (uKnee <= 1e-4) {
    float excess = max(br - uThreshold, 0.0);
    return br > 1e-5 ? c * (excess / br) : vec3(0.0);
  }
  float soft = clamp(br - uThreshold + uKnee, 0.0, 2.0 * uKnee);
  soft = (soft * soft) / (4.0 * uKnee);
  float contrib = max(soft, br - uThreshold) / max(br, 1e-5);
  return c * max(contrib, 0.0);
}

vec3 karisGroup(vec3 a, vec3 b, vec3 c, vec3 d) {
  vec3 avg = 0.25 * (a + b + c + d);
  return avg / (1.0 + luma(avg));
}

void main() {
  vec2 t = uTexel;
  vec3 a = strictPrefilter(texture(uSrc, vUv + vec2(-2.0,  2.0) * t).rgb);
  vec3 b = strictPrefilter(texture(uSrc, vUv + vec2( 0.0,  2.0) * t).rgb);
  vec3 c = strictPrefilter(texture(uSrc, vUv + vec2( 2.0,  2.0) * t).rgb);
  vec3 d = strictPrefilter(texture(uSrc, vUv + vec2(-1.0,  1.0) * t).rgb);
  vec3 e = strictPrefilter(texture(uSrc, vUv + vec2( 1.0,  1.0) * t).rgb);
  vec3 f = strictPrefilter(texture(uSrc, vUv + vec2(-2.0,  0.0) * t).rgb);
  vec3 g = strictPrefilter(texture(uSrc, vUv).rgb);
  vec3 h = strictPrefilter(texture(uSrc, vUv + vec2( 2.0,  0.0) * t).rgb);
  vec3 i = strictPrefilter(texture(uSrc, vUv + vec2(-1.0, -1.0) * t).rgb);
  vec3 j = strictPrefilter(texture(uSrc, vUv + vec2( 1.0, -1.0) * t).rgb);
  vec3 k = strictPrefilter(texture(uSrc, vUv + vec2(-2.0, -2.0) * t).rgb);
  vec3 l = strictPrefilter(texture(uSrc, vUv + vec2( 0.0, -2.0) * t).rgb);
  vec3 m = strictPrefilter(texture(uSrc, vUv + vec2( 2.0, -2.0) * t).rgb);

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

// ── Pass 4: Backdrop Display Pass (Capped HDR Backdrop -> Screen, behind Direct SDR 3D Track) ──

export const BACKDROP_DISPLAY_FRAGMENT = `precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uBackdrop;
uniform sampler2D uBloom;
uniform vec2 uResolution;
uniform float uBloomStrength;
uniform float uChromaPx;
uniform float uWash;
uniform vec3 uWashColor;
uniform float uVignette;
uniform vec2 uFxCenter;
uniform vec4 uFxFilter; // x=lowpass, y=highpass, z=tapeStop, w=bitcrush
uniform vec4 uFxMod;    // x=sweep(-1..1), y=sidechain, z=echo, w=gate(0/1)
uniform vec3 uFxGlitch; // x=retrigger(0/1), y=slice, z=slicePhase

vec3 toneMapNeutralHybrid(vec3 color) {
  const float startCompression = 0.88;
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

vec3 hueShiftLumSafe(vec3 c, float angle) {
  const vec3 k = vec3(0.57735027);
  float ca = cos(angle);
  float sa = sin(angle);
  return max(vec3(0.0), c * ca + cross(k, c) * sa + k * dot(k, c) * (1.0 - ca));
}

vec3 linearToSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}

float ditherTri(vec2 fragCoord) {
  float n1 = fract(sin(dot(fragCoord, vec2(12.9898, 78.233))) * 43758.5453);
  float n2 = fract(sin(dot(fragCoord + vec2(17.13, 31.71), vec2(39.346, 11.135))) * 43758.5453);
  return (n1 + n2 - 1.0) / 255.0;
}

void main() {
  vec2 uv = vUv;
  float lowpass = uFxFilter.x;
  float highpass = uFxFilter.y;
  float tapeStop = uFxFilter.z;
  float bitcrush = uFxFilter.w;
  float sweep = uFxMod.x;
  float sidechain = uFxMod.y;
  float echo = uFxMod.z;
  float gate = uFxMod.w;
  float retrigger = uFxGlitch.x;

  // Phase 4 Backdrop-ONLY FX spatial transforms (3D track, notes & judge line render directly to screen untouched)
  float fxScale = 1.0 - 0.16 * lowpass + 0.08 * highpass - 0.055 * sidechain;
  if (abs(fxScale - 1.0) > 0.0005) {
    uv = uFxCenter + (uv - uFxCenter) * fxScale;
  }
  if (abs(sweep) > 0.005) {
    vec2 rel = uv - uFxCenter;
    float dist = length(rel);
    float ang = 0.075 * sweep * smoothstep(0.14, 0.68, dist);
    float ca = cos(ang);
    float sa = sin(ang);
    uv = uFxCenter + mat2(ca, sa, -sa, ca) * rel;
  }
  if (tapeStop > 0.005) {
    uv.y -= 0.038 * tapeStop;
  }
  if (retrigger > 0.005) {
    // WCAG 2.3.1 safe outer cyber tear-lines: sparse (1-in-7 bands => < 15% of any 341x256 window),
    // amplitude <= 0.010 UV, and seed stepped <= 1.82 Hz (zero 10 Hz sawtooth; 0 under reducedFlash/still)
    float flank = smoothstep(0.18, 0.40, abs(vUv.x - 0.5));
    float bandId = floor(vUv.y * 24.0);
    float activeBand = step(mod(bandId + mod(uFxGlitch.y * 3.0, 7.0), 7.0), 0.5);
    float dir = fract(sin(bandId * 91.7 + uFxGlitch.y * 37.3) * 43758.5453) < 0.5 ? -1.0 : 1.0;
    uv.x += dir * 0.010 * retrigger * flank * activeBand;
  }
  if (bitcrush > 0.005) {
    vec2 grid = mix(vec2(160.0, 90.0), vec2(112.0, 63.0), bitcrush);
    uv = (floor(clamp(uv, vec2(0.001), vec2(0.999)) * grid) + 0.5) / grid;
  }
  uv = clamp(uv, vec2(0.001), vec2(0.999));

  vec3 hdr = texture(uBackdrop, uv).rgb;
  if (echo > 0.005) {
    vec2 echoUv = clamp(uFxCenter + (uv - uFxCenter) * 0.91, vec2(0.001), vec2(0.999));
    hdr = mix(hdr, texture(uBackdrop, echoUv).rgb, 0.28 * echo);
  }

  // Edge-safe radial chromatic aberration on backdrop (zero at screen center, quadratic toward corners, clamped UVs)
  if (uChromaPx > 0.05) {
    vec2 fromMid = uv - vec2(0.5);
    float edgeWeight = 0.25 + 1.5 * dot(fromMid, fromMid);
    vec2 pxShift = (fromMid / max(length(fromMid), 0.15)) * (uChromaPx * edgeWeight) / max(uResolution, vec2(1.0));
    vec2 uvR = clamp(uv + pxShift, vec2(0.001), vec2(0.999));
    vec2 uvB = clamp(uv - pxShift, vec2(0.001), vec2(0.999));
    hdr.r = texture(uBackdrop, uvR).r;
    hdr.b = texture(uBackdrop, uvB).b;
  }

  // Backdrop-only Dual-Kawase HDR bloom composited strictly BEHIND the 3D track so god-rays/flashes never wash over falling notes
  if (uBloomStrength > 0.001) {
    hdr += texture(uBloom, uv).rgb * uBloomStrength;
  }

  vec3 mapped = linearToSrgb(toneMapNeutralHybrid(hdr));
  if (abs(sweep) > 0.005) {
    mapped = hueShiftLumSafe(mapped, sweep * 0.48);
  }
  if (highpass > 0.005) {
    // Crisp airy cool cyan shift (luminance-bounded)
    float y = dot(mapped, vec3(0.2126, 0.7152, 0.0722));
    mapped = mix(mapped, clamp(vec3(y * 0.88, y * 1.03, min(1.0, y * 1.12)), 0.0, 1.0), 0.28 * highpass);
  }
  if (gate > 0.005) {
    // WCAG-safe rhythmic gate sync: luminance-preserving chromatic shift on outer flanks (delta L < 0.05 even at 10 Hz)
    float flank = smoothstep(0.16, 0.44, abs(vUv.x - 0.5));
    float y = dot(mapped, vec3(0.2126, 0.7152, 0.0722));
    vec3 coolGate = clamp(vec3(y * 0.78, y * 0.97, min(1.0, y * 1.25)), 0.0, 1.0);
    mapped = mix(mapped, coolGate, flank * 0.42 * gate);
  }
  if (tapeStop > 0.005) {
    float y = dot(mapped, vec3(0.2126, 0.7152, 0.0722));
    mapped = mix(mapped, vec3(y * 0.92, y * 0.88, y * 1.04), 0.62 * tapeStop);
  }
  if (bitcrush > 0.005) {
    float steps = mix(24.0, 14.0, bitcrush);
    mapped = floor(mapped * steps + 0.5) / steps;
  }
  if (uWash > 0.001) mapped = mix(mapped, clamp(mapped + uWashColor * 0.55, 0.0, 1.0), uWash);
  float totalVig = min(1.0, uVignette + lowpass * 0.34);
  if (totalVig > 0.001) {
    vec2 ve = (vUv - vec2(0.5, 0.44)) * vec2(1.18, 1.25);
    float vig = smoothstep(0.32, 1.15, length(ve));
    mapped *= 1.0 - totalVig * 0.85 * vig;
  }
  mapped = clamp(mapped + ditherTri(gl_FragCoord.xy), 0.0, 1.0);
  outColor = vec4(mapped, 1.0);
}`;

// ── Pass 5: Selective HDR Dual-Kawase Bloom Overlay (on top of Direct SDR 3D Track) ──

export const BLOOM_OVERLAY_FRAGMENT = `precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uBloom;
uniform vec2 uResolution;
uniform float uBloomStrength;
uniform float uChromaPx;

// Smooth display-space exponential bloom rolloff:
// - Finite linear slope near 0 (no sRGB pow(x, 1/2.4) gamma blow-up on faint tails -> 0/255 bleed on SDR notes/gears).
// - Bright HDR emitters (>1.0) roll off as a whole, by their brightest channel: a halo stays the colour of its light
//   (rolled off channel by channel, every one of them reached the top and a chord's halo was white). Only light far
//   past full turns a little toward white.
vec3 toneMapBloom(vec3 c) {
  c = max(c, vec3(0.0));
  float peak = max(c.r, max(c.g, c.b));
  float rolled = 1.0 - exp(-peak * 0.92);
  float lift = smoothstep(2.0, 6.0, peak) * 0.2;
  vec3 tone = c / max(peak, 1e-4);
  // (these are screen values and the light is linear: kept as it is, its colour would show deeper than the light's own)
  tone = mix(tone, sqrt(tone), 0.5);
  return mix(tone, vec3(1.0), lift) * rolled;
}

void main() {
  if (uBloomStrength <= 0.001) {
    outColor = vec4(0.0);
    return;
  }
  vec2 uv = vUv;
  vec3 bloom = texture(uBloom, uv).rgb;
  if (uChromaPx > 0.05) {
    vec2 fromMid = uv - vec2(0.5);
    float edgeWeight = 0.25 + 1.5 * dot(fromMid, fromMid);
    vec2 pxShift = (fromMid / max(length(fromMid), 0.15)) * (uChromaPx * edgeWeight) / max(uResolution, vec2(1.0));
    vec2 uvR = clamp(uv + pxShift, vec2(0.001), vec2(0.999));
    vec2 uvB = clamp(uv - pxShift, vec2(0.001), vec2(0.999));
    bloom.r = texture(uBloom, uvR).r;
    bloom.b = texture(uBloom, uvB).b;
  }
  vec3 scaled = bloom * uBloomStrength;
  float energy = max(scaled.r, max(scaled.g, scaled.b));
  if (energy <= 1e-4) {
    outColor = vec4(0.0);
    return;
  }
  vec3 mapped = clamp(toneMapBloom(scaled), 0.0, 1.0);
  // What is behind a halo gives way to it, half as much as it is bright: halos meeting stay their colours, and a note
  // under one stays the brightest thing there. (Premultiplied: over a transparent BGA/still jacket the page's picture
  // gives way as much. An opaque screen's alpha is 1.0 before and after.)
  outColor = vec4(mapped, 0.5 * max(mapped.r, max(mapped.g, mapped.b)));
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

function makePass(
  geometry: THREE.BufferGeometry,
  fragmentShader: string,
  uniforms: Record<string, THREE.IUniform>,
  overlay = false,
): PassRig {
  const material = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: FULLSCREEN_VERTEX,
    fragmentShader,
    uniforms,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    ...(overlay ? { transparent: true, ...LIGHT_OVER } : {}),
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
  /** True for DEV tests/captures to force HDR post-processing even on a software renderer. */
  force?: boolean;
  /** Called whenever runtime adaptive quality steps down (including to 'low' bypass). */
  onQualityChange?: (quality: FxQuality) => void;
}

/**
 * Manages the capped-resolution HDR backdrop target, 1/2-res Selective Dual-Kawase bloom pyramid,
 * and additive bloom overlay while letting TrackRenderer draw SDR notes/gears directly to screen.
 */
export class PostPipeline {
  private readonly triangle = makeFullscreenTriangle();
  private readonly prefilterPass: PassRig;
  private readonly downPass: PassRig;
  private readonly upPass: PassRig;
  private readonly backdropDisplayPass: PassRig;
  private readonly bloomOverlayPass: PassRig;
  private readonly options: PostPipelineOptions;
  private readonly watch = new PaceWatch();
  private readonly lookScratch: StageLook = { sat: 1, invert: false, chroma: 0 };
  private readonly fxScratch: FxScreenState = restFxScreenState();

  private backdropTarget: THREE.WebGLRenderTarget | null = null;
  private bloomDown: THREE.WebGLRenderTarget[] = [];
  private bloomUp: THREE.WebGLRenderTarget[] = [];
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
      uThreshold: { value: 1.0 },
      uKnee: { value: 0 },
    });
    this.downPass = makePass(this.triangle, KAWASE_DOWN_FRAGMENT, {
      uSrc: { value: null },
      uHalfPixel: { value: new THREE.Vector2(0.5 / 320, 0.5 / 180) },
    });
    this.upPass = makePass(this.triangle, KAWASE_UP_FRAGMENT, {
      uLow: { value: null },
      uHigh: { value: null },
      uHalfPixel: { value: new THREE.Vector2(0.5 / 320, 0.5 / 180) },
      uScatter: { value: 0.68 },
    });
    this.backdropDisplayPass = makePass(this.triangle, BACKDROP_DISPLAY_FRAGMENT, {
      uBackdrop: { value: null },
      uBloom: { value: null },
      uResolution: { value: new THREE.Vector2(960, 540) },
      uBloomStrength: { value: 0.72 },
      uChromaPx: { value: 0 },
      uWash: { value: 0 },
      uWashColor: { value: new THREE.Vector3(0.22, 0.89, 1) },
      uVignette: { value: 0 },
      uFxCenter: { value: new THREE.Vector2(0.5, 0.9) },
      uFxFilter: { value: new THREE.Vector4(0, 0, 0, 0) },
      uFxMod: { value: new THREE.Vector4(0, 0, 0, 0) },
      uFxGlitch: { value: new THREE.Vector3(0, 0, 0) },
    });
    this.bloomOverlayPass = makePass(
      this.triangle,
      BLOOM_OVERLAY_FRAGMENT,
      {
        uBloom: { value: null },
        uResolution: { value: new THREE.Vector2(1280, 720) },
        uBloomStrength: { value: 0.82 },
        uChromaPx: { value: 0 },
      },
      true,
    );

    this.probeContext(renderer);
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

  /** Whether the offscreen HDR Backdrop + Selective Dual-Kawase Bloom pipeline is active right now. */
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

  /** Current allocated backdrop target resolution string (e.g. '960x540') for telemetry & testing. */
  get backdropResolution(): string {
    return this.backdropTarget ? `${this.backdropTarget.width}x${this.backdropTarget.height}` : '';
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
  }

  /** Updates the user's requested quality preset at runtime. */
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

  /** The targets the backdrop and the 3D bloom scene are drawn into (null without HDR, and before the first resize). */
  targets(): { backdrop: THREE.WebGLRenderTarget | null; bloom: THREE.WebGLRenderTarget | null } {
    if (this.active && !this.backdropTarget) this.allocateTargets();
    return { backdrop: this.backdropTarget, bloom: this.bloomDown[0] ?? null };
  }

  /** Precompiles all post-processing shader programs during TrackRenderer.warm(), each for where it draws: a HalfFloat target or the screen. */
  warm(renderer: THREE.WebGLRenderer): void {
    if (!this.active) return;
    if (!this.backdropTarget) this.allocateTargets();
    if (!this.backdropTarget) return;
    const prevClip = renderer.localClippingEnabled;
    renderer.localClippingEnabled = false;
    renderer.setRenderTarget(this.bloomDown[0] ?? this.backdropTarget);
    this.prefilterPass.material.uniforms.uSrc.value = this.backdropTarget.texture;
    renderer.compile(this.prefilterPass.scene, this.prefilterPass.camera);
    if (this.bloomDown.length > 0) {
      this.downPass.material.uniforms.uSrc.value = this.bloomDown[0].texture;
      renderer.compile(this.downPass.scene, this.downPass.camera);
      this.upPass.material.uniforms.uLow.value = this.bloomDown[0].texture;
      this.upPass.material.uniforms.uHigh.value = this.bloomDown[0].texture;
      renderer.compile(this.upPass.scene, this.upPass.camera);
    }
    renderer.setRenderTarget(null);
    this.backdropDisplayPass.material.uniforms.uBackdrop.value = this.backdropTarget.texture;
    this.backdropDisplayPass.material.uniforms.uBloom.value = this.bloomUp[0]?.texture ?? this.bloomDown[0]?.texture ?? this.backdropTarget.texture;
    renderer.compile(this.backdropDisplayPass.scene, this.backdropDisplayPass.camera);
    this.bloomOverlayPass.material.uniforms.uBloom.value = this.bloomUp[0]?.texture ?? this.bloomDown[0]?.texture ?? this.backdropTarget.texture;
    renderer.compile(this.bloomOverlayPass.scene, this.bloomOverlayPass.camera);
    renderer.localClippingEnabled = prevClip;
  }

  /** Runs every pass once after warm(), so that the graphics card has drawn with each program before the play (TrackRenderer.prepare). */
  drawOnce(renderer: THREE.WebGLRenderer): void {
    if (!this.active || !this.backdropTarget) return;
    const prevClip = renderer.localClippingEnabled;
    renderer.localClippingEnabled = false;
    const mips = Math.min(this.profile.bloomMips, this.bloomDown.length);
    if (mips > 0) {
      renderer.setRenderTarget(this.bloomDown[0]);
      renderer.render(this.prefilterPass.scene, this.prefilterPass.camera);
      this.runBloomPyramid(renderer, mips, this.profile.bloomScatter);
    }
    renderer.setRenderTarget(null);
    renderer.render(this.backdropDisplayPass.scene, this.backdropDisplayPass.camera);
    renderer.render(this.bloomOverlayPass.scene, this.bloomOverlayPass.camera);
    renderer.localClippingEnabled = prevClip;
  }

  /** Step 1: Binds the capped-resolution HalfFloat backdrop target (<= backdropMaxPx, 0x MSAA). */
  beginBackdrop(renderer: THREE.WebGLRenderer): boolean {
    if (!this.active) return false;
    if (!this.backdropTarget) this.allocateTargets();
    if (!this.backdropTarget) return false;
    renderer.setRenderTarget(this.backdropTarget);
    renderer.setClearColor(0x000000, 1);
    renderer.clear(true, false, false);
    return true;
  }

  /** Runs the Dual-Kawase down/up pyramid on `bloomDown[0]` and returns the final upsampled bloom texture. */
  private runBloomPyramid(renderer: THREE.WebGLRenderer, mips: number, scatter: number): THREE.Texture {
    const du = this.downPass.material.uniforms;
    for (let i = 1; i < mips; i++) {
      const src = this.bloomDown[i - 1];
      const dst = this.bloomDown[i];
      du.uSrc.value = src.texture;
      du.uHalfPixel.value.set(0.5 / src.width, 0.5 / src.height);
      renderer.setRenderTarget(dst);
      renderer.render(this.downPass.scene, this.downPass.camera);
    }
    if (mips <= 1) return this.bloomDown[0].texture;
    const uu = this.upPass.material.uniforms;
    uu.uScatter.value = scatter;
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
    return this.bloomUp[0].texture;
  }

  /**
   * Step 2: Extracts strict HDR (>1.0) backdrop light into Dual-Kawase bloom and presents the bloomed
   * backdrop directly onto the screen BEHIND the 3D track (whose floor lets only a share of it through, and
   * less of a flash: lightBlend.clearShare, keeping falling notes razor-sharp even during peak drops).
   */
  presentBackdrop(renderer: THREE.WebGLRenderer, params: PostFrameParams): void {
    if (!this.backdropTarget) return;
    const profile = this.profile;
    const prevClip = renderer.localClippingEnabled;
    const prevAutoClear = renderer.autoClear;
    renderer.localClippingEnabled = false;
    renderer.autoClear = false;

    const stage = params.stage;
    const mips = Math.min(profile.bloomMips, this.bloomDown.length);
    const backdropHasHdr =
      stage !== null &&
      (stage.burstLight > 0.001 ||
        stage.flash > 0.001 ||
        stage.fever > 0.001 ||
        stage.backdrop !== 'drift' ||
        stage.backdropFrom !== 'drift');
    let bloomTex: THREE.Texture = this.backdropTarget.texture;
    let bloomStrength = 0;
    if (backdropHasHdr && mips > 0 && profile.bloomStrength > 0.001) {
      const pu = this.prefilterPass.material.uniforms;
      pu.uSrc.value = this.backdropTarget.texture;
      pu.uTexel.value.set(1 / this.backdropTarget.width, 1 / this.backdropTarget.height);
      pu.uThreshold.value = profile.bloomThreshold;
      pu.uKnee.value = profile.bloomKnee;
      renderer.setRenderTarget(this.bloomDown[0]);
      renderer.render(this.prefilterPass.scene, this.prefilterPass.camera);
      bloomTex = this.runBloomPyramid(renderer, mips, profile.bloomScatter);
      bloomStrength = profile.bloomStrength * 0.85 * (params.reducedFlash ? 0.35 : 1);
    }

    const look = stage ? stageLook(stage, params.cssHeight, this.lookScratch) : null;
    const fxState = fxScreenParams(params.fx, params.reducedFlash, params.still, this.fxScratch, params.perfNow);
    const chromaPx = !params.reducedFlash ? (look ? look.chroma : 0) + fxState.chromaBoostPx : 0;
    const wash = stage ? Math.min(1, Math.max(0, stage.wash)) * 0.14 : 0;
    const vignette = stage ? Math.min(1, Math.max(0, stage.vignette)) * 0.85 : 0;

    const u = this.backdropDisplayPass.material.uniforms;
    u.uBackdrop.value = this.backdropTarget.texture;
    u.uBloom.value = bloomTex;
    u.uResolution.value.set(this.cssWidth * this.dpr, this.cssHeight * this.dpr);
    u.uBloomStrength.value = bloomStrength;
    u.uChromaPx.value = chromaPx;
    u.uWash.value = wash;
    u.uWashColor.value.set(params.washColor[0], params.washColor[1], params.washColor[2]);
    u.uVignette.value = vignette;
    u.uFxCenter.value.set(params.centerX, params.centerY);
    u.uFxFilter.value.set(fxState.lowpass, fxState.highpass, fxState.tapeStop, fxState.bitcrush);
    u.uFxMod.value.set(fxState.sweep, fxState.sidechain, fxState.echo, fxState.gate);
    u.uFxGlitch.value.set(fxState.retrigger, fxState.slice, fxState.slicePhase);

    renderer.setRenderTarget(null);
    renderer.setClearColor(0x000000, 1);
    renderer.clear(true, true, false);
    renderer.render(this.backdropDisplayPass.scene, this.backdropDisplayPass.camera);
    renderer.localClippingEnabled = prevClip;
    renderer.autoClear = prevAutoClear;
  }

  /**
   * Step 4: Clears 1/2-res `bloomDown[0]` to 0 and binds it for `TrackRenderer`'s dedicated 3D
   * `bloomScene` (reusing the same bloom pyramid targets after backdrop presentation).
   */
  beginBloom(renderer: THREE.WebGLRenderer, _hasBackdrop = false): boolean {
    const profile = this.profile;
    if (!this.active || profile.bloomMips <= 0 || profile.bloomStrength <= 0.001) return false;
    if (this.bloomDown.length === 0) this.allocateTargets();
    if (this.bloomDown.length === 0) return false;
    renderer.setRenderTarget(this.bloomDown[0]);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, false, false);
    return true;
  }

  /** Step 5 & 6: Runs Dual-Kawase pyramid on `bloomDown[0]` and blends 3D track HDR bloom additively over screen. */
  finishBloom(renderer: THREE.WebGLRenderer, params: PostFrameParams): void {
    const profile = this.profile;
    const mips = Math.min(profile.bloomMips, this.bloomDown.length);
    if (!profile.enabled || mips <= 0) {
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

    const bloomTex = this.runBloomPyramid(renderer, mips, profile.bloomScatter);

    // HDR Bloom Overlay onto default screen framebuffer (never clears direct SDR 3D track!)
    const stage = params.stage;
    const look = stage ? stageLook(stage, params.cssHeight, this.lookScratch) : null;
    const fxState = fxScreenParams(params.fx, params.reducedFlash, params.still, this.fxScratch, params.perfNow);
    const chromaPx = !params.reducedFlash ? (look ? look.chroma : 0) + fxState.chromaBoostPx * 0.5 : 0;
    const invert = Boolean(look && look.invert && !params.reducedFlash);
    const shock = shockwaveParams(stage, params.reducedFlash, params.still);

    this.lastChromaPx = chromaPx;
    this.lastInvert = invert;
    this.lastShockAmp = shock.amp;

    const ou = this.bloomOverlayPass.material.uniforms;
    ou.uBloom.value = bloomTex;
    ou.uResolution.value.set(this.cssWidth * this.dpr, this.cssHeight * this.dpr);
    ou.uBloomStrength.value = profile.bloomStrength * (params.reducedFlash ? 0.35 : 1);
    ou.uChromaPx.value = chromaPx;

    renderer.setRenderTarget(null);
    renderer.render(this.bloomOverlayPass.scene, this.bloomOverlayPass.camera);

    renderer.localClippingEnabled = prevClip;
    renderer.autoClear = prevAutoClear;
  }

  private allocateTargets(): void {
    const profile = this.profile;
    if (!profile.enabled) return;
    const scale = Math.min(this.dpr, profile.maxDpr);
    const bgSize = backdropTargetSize(this.cssWidth, this.cssHeight, scale, profile.backdropMaxPx);
    const bloomBaseW = Math.max(2, Math.round(this.cssWidth * scale) >> 1);
    const bloomBaseH = Math.max(2, Math.round(this.cssHeight * scale) >> 1);

    if (
      this.backdropTarget &&
      this.backdropTarget.width === bgSize.width &&
      this.backdropTarget.height === bgSize.height &&
      this.bloomDown.length === profile.bloomMips &&
      this.bloomDown[0]?.width === bloomBaseW &&
      this.bloomDown[0]?.height === bloomBaseH
    ) {
      return;
    }
    this.disposeTargets();

    const rtOpts: THREE.RenderTargetOptions = {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    };

    this.backdropTarget = new THREE.WebGLRenderTarget(bgSize.width, bgSize.height, rtOpts);
    this.backdropTarget.texture.colorSpace = THREE.LinearSRGBColorSpace;

    let mw = bloomBaseW;
    let mh = bloomBaseH;
    for (let i = 0; i < profile.bloomMips; i++) {
      const down = new THREE.WebGLRenderTarget(mw, mh, rtOpts);
      down.texture.colorSpace = THREE.LinearSRGBColorSpace;
      this.bloomDown.push(down);
      if (i < profile.bloomMips - 1) {
        const up = new THREE.WebGLRenderTarget(mw, mh, rtOpts);
        up.texture.colorSpace = THREE.LinearSRGBColorSpace;
        this.bloomUp.push(up);
      }
      mw = Math.max(2, mw >> 1);
      mh = Math.max(2, mh >> 1);
    }
  }

  private disposeTargets(): void {
    this.backdropTarget?.dispose();
    this.backdropTarget = null;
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
    for (const pass of [this.prefilterPass, this.downPass, this.upPass, this.backdropDisplayPass, this.bloomOverlayPass]) {
      pass.material.dispose();
    }
    this.triangle.dispose();
  }
}
