import * as THREE from 'three';
import { backdropBrightness, backdropRoll } from '../stage/backdrop';
import { housePicture } from '../stage/housePictures';
import { filterSat } from '../stage/layers';
import { cssColor, paletteOf, seededPalette, turnHue, type Palette } from '../stage/palette';
import type { StageState } from '../stage/sample';
import { BACKDROPS } from '../stage/show';
import { context2d, paintCanvas, type PaintCanvas } from './paintCanvas';
import { shockwaveParams } from './postFx';

/**
 * Integrated HDR Stage Backdrop Pass (Phase 1).
 *
 * Renders the song's moving stage backdrop (drift / kaleido / tunnel / prism) AND behind-lane drop flash
 * directly inside TrackRenderer's single WebGL2 HDR render target — eliminating the second WebGL2 canvas
 * and context while allowing backdrop light rays, tunnel rings, FEVER side curtains, and drop flashes to
 * emit true linear HDR (>1.0) values into the unified Selective Dual-Kawase Bloom pass.
 *
 * Reuses the exact rotation convention (clockwise mat2(cr, sr, -sr, cr)), GPU HSV hue turn (uPicTurn),
 * house picture fallback on jacket failure, and vanishing-point tracking (uCenter) established in Phase 0.
 */

export interface BackdropPassOptions {
  /** Song jacket URL (null: picks a deterministic house picture by `seed`). */
  coverUrl: string | null;
  /** Optional high-resolution 16:9 AI-generated panoramic stage artwork URL (falls back seamlessly on 204/error). */
  artworkUrl?: string | null;
  /** Deterministic song seed (fallback colors, house picture choice, starting phase). */
  seed: number;
  /** User background brightness setting (0..1). */
  brightness: number;
  /** Whether 번쩍임 줄이기 is active (scales HDR burst/flash emissive boosts down and disables shockwave). */
  reducedFlash: boolean;
  /** Whether 동작 줄이기 (prefers-reduced-motion) is active (disables backdrop shockwave refraction). */
  still?: boolean;
  /** Notified immediately with seeded palette and again once jacket/house picture loads. */
  onPalette?: (palette: Palette) => void;
  /** Notified whenever the displayed source name changes ('colors' -> 'jacket' | house name | 'ai-artwork'). */
  onPicture?: (name: string) => void;
}

const PICTURE_PX = 1024;
const ARTWORK_MAX_W = 1920;
const ARTWORK_MAX_H = 1080;
const SWATCH_PX = 24;
const CENTER_REACH = 1.5;

/** Maximum AI panoramic artwork tilt (±3° in radians); keeps horizon composed and corner-safe. */
export const MAX_ARTWORK_ROLL_RAD = (3 * Math.PI) / 180;
const ARTWORK_LEAN_SHARE = 0.22;

/**
 * Artwork-only camera lean in radians: strips out full 360° lane spins (`s.spin`) so non-tiling
 * panoramic 16:9 AI artwork never rotates partway and snaps back to 0° when a spin finishes,
 * while clamping lean strictly within ±3°.
 */
export function artworkRoll(rollDeg: number, spinDeg: number): number {
  const leanDeg = (rollDeg - spinDeg) * ARTWORK_LEAN_SHARE;
  const rad = (leanDeg * Math.PI) / 180;
  return Math.max(-MAX_ARTWORK_ROLL_RAD, Math.min(MAX_ARTWORK_ROLL_RAD, rad));
}

const BACKDROP_VERTEX = `in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

/**
 * Linear-HDR integrated backdrop fragment shader (GLSL 300 es via RawShaderMaterial glslVersion: THREE.GLSL3).
 * Base art stays softly balanced (0.04..0.72 linear) so falling notes keep razor-sharp contrast;
 * active light accents (tunnel rings, vanishing portal, FEVER curtains, drop god-rays, behind-lane flash)
 * emit linear HDR >1.0 so they bloom organically with the 3D track.
 */
export const INTEGRATED_BACKDROP_FRAGMENT = `precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uTex;
uniform sampler2D uArtworkTex;
uniform float uArtworkMix;
uniform float uArtworkAspect;
uniform vec3 uColA;
uniform vec3 uColB;
uniform vec3 uColC;
uniform float uAspect;
uniform float uFlow;
uniform float uPulse;
uniform float uGlow;
uniform float uSat;
uniform float uHue;
uniform float uDim;
uniform float uBright;
uniform int uSceneA;
uniform int uSceneB;
uniform float uMix;
uniform float uVariant;
uniform float uVariantA;
uniform vec2 uCenter;
uniform float uRoll;
uniform float uArtRoll;
uniform float uZoom;
uniform float uArtZoom;
uniform float uSeed;
uniform float uFever;
uniform float uBurst;
uniform float uBurstLight;
uniform float uPicTurn;
uniform float uFlash;
uniform float uFlashTone;
uniform float uHdrScale;
uniform float uShockRadius;
uniform float uShockAmp;
uniform float uSpeed;
uniform float uReducedFlash;

const float PI = 3.14159265;

float hash(float n) { return fract(sin(n * 127.1 + uSeed) * 43758.5453); }

vec3 srgbToLinear(vec3 c) {
  c = max(c, vec3(0.0));
  vec3 lo = c / 12.92;
  vec3 hi = pow((c + 0.055) / 1.055, vec3(2.4));
  return mix(lo, hi, step(vec3(0.04045), c));
}

// Hue rotation in HSV (matches palette.ts turnHue & Phase 0 backdrop.ts turned())
vec3 turned(vec3 c) {
  if (uPicTurn == 0.0) return c;
  vec4 k = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, k.wz), vec4(c.gb, k.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  float h = abs(q.z + (q.w - q.y) / (6.0 * d + 1e-10));
  float s = d / (q.x + 1e-10);
  vec3 rgb = clamp(abs(fract(h + uPicTurn + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0) - 1.0, 0.0, 1.0);
  return q.x * mix(vec3(1.0), rgb, s);
}

vec3 pic(vec2 uv, float lod) {
  return turned(textureLod(uTex, uv, lod).rgb);
}

vec3 drift(vec2 p, float t) {
  vec2 q = p * 0.28;
  q += 0.16 * vec2(sin(q.y * 2.3 + t * 0.21), cos(q.x * 2.1 - t * 0.17));
  q += 0.07 * vec2(sin(q.y * 5.1 - t * 0.13 + 1.7), cos(q.x * 4.7 + t * 0.19 + 0.4));
  // +1.0 mip compensation for 1024px PICTURE_PX (parity with 512px/4.4 spatial softness)
  vec3 c = pic(q + 0.5 + vec2(t * 0.008, 0.0), 5.4);
  vec2 a = vec2(0.9 * sin(t * 0.11 + 1.0), 0.45 * cos(t * 0.13));
  vec2 b = vec2(0.9 * sin(t * 0.09 + 3.0), 0.45 * cos(t * 0.07 + 2.0));
  c += uColA * 0.26 * exp(-2.2 * dot(p - a, p - a));
  c += uColB * 0.22 * exp(-2.6 * dot(p - b, p - b));
  return c;
}

vec3 kaleido(vec2 p, float t, float v, out vec3 emissive) {
  float n = 5.0 + 2.0 * mod(v, 3.0);
  float r = length(p);
  float a = atan(p.y, p.x) + t * 0.045 * (mod(v, 2.0) < 0.5 ? 1.0 : -1.0);
  float seg = PI / n;
  a = abs(mod(a, 2.0 * seg) - seg);
  vec2 q = r * vec2(cos(a), sin(a));
  q = q * (0.42 + 0.03 * sin(t * 0.23)) + vec2(0.37 + t * 0.012, 0.21 + t * 0.008);
  // +1.0 mip compensation for 1024px PICTURE_PX + high-brightness WCAG 2.3.1 guard
  float hiBright = smoothstep(0.72, 1.0, uBright);
  vec3 c = pic(q, 2.2 + 2.2 * smoothstep(0.25, 1.45, r) + 2.4 * hiBright);
  c *= 0.55 + 0.45 * smoothstep(0.0, 0.25, r);
  // Zero radial fold spokes; subtle concentric velocity rings handled uniformly below
  emissive = vec3(0.0);
  return c;
}

vec3 tunnel(vec2 p, float t, float v, out vec3 emissive) {
  float kind = mod(v, 3.0);
  float sides = kind < 0.5 ? 0.0 : (kind < 1.5 ? 6.0 : 4.0);
  float a = atan(p.y, p.x);
  float r = length(p);
  if (sides > 0.5) {
    float seg = 2.0 * PI / sides;
    float k = mod(a + t * 0.03, seg) - seg * 0.5;
    r *= cos(k) / cos(seg * 0.5);
  }
  r = max(r, 1e-3);
  float depth = 0.3 / r;
  // WCAG 2.3.1 safety: picture scroll stays at constant develop cadence (0.22 / 0.12) without HI_SPEED scaling,
  // with +1.0 mip compensation for 1024px PICTURE_PX; speed sensation is carried by thin expanding rings & 3D streaks.
  float hiBright = smoothstep(0.72, 1.0, uBright);
  vec2 uv = vec2(a / PI, depth * 0.35 + t * mix(0.22, 0.12, hiBright));
  vec3 c = pic(uv, 2.1 + 1.6 * log2(1.0 + depth) + 2.8 * hiBright);
  float fog = smoothstep(0.04, 0.56, r);
  c *= fog;
  // Crisp thin velocity-synced expanding rings (foreground taper prevents wide corner floods)
  float ringSpeed = mix(1.0, 1.32, clamp((uSpeed - 1.0) / 0.85, 0.0, 1.0));
  float ringPhase = depth * 7.0 - t * mix(4.0, 2.0, hiBright) * mix(ringSpeed, 1.0, hiBright);
  float ringMask = smoothstep(0.06, 0.24, r) * smoothstep(1.20, 0.50, r);
  float ringPrimary = pow(0.5 + 0.5 * sin(ringPhase), 22.0);
  float ringEcho = pow(0.5 + 0.5 * sin(ringPhase + 1.15), 28.0) * 0.35;
  float ring = (ringPrimary + ringEcho) * ringMask * mix(1.0, 0.18, hiBright) * (1.0 - 0.72 * uReducedFlash);
  float portal = exp(-r * 8.5);
  emissive = uColC * ring * 1.05 * fog * (0.6 + 0.8 * uPulse + 0.32 * uFever) + mix(uColA, vec3(1.0), 0.45) * portal * (0.45 + 0.65 * uPulse);
  return c;
}

vec3 prism(vec2 p, float t, float v, out vec3 emissive) {
  float slant = mod(v, 2.0) < 0.5 ? 0.42 : -0.42;
  float x = p.x + p.y * slant;
  float w = 0.26;
  float id = floor(x / w);
  float f = fract(x / w);
  float h = hash(id);
  float dir = mod(id, 2.0) < 0.5 ? 1.0 : -1.0;
  vec2 uv = vec2(p.x * 0.42 + h * 3.7, p.y * 0.42 + dir * t * (0.035 + 0.05 * h)) * (0.8 + 0.5 * h);
  float hiBright = smoothstep(0.72, 1.0, uBright);
  // +1.0 mip compensation for 1024px PICTURE_PX (geometric pane edges stay razor-sharp at native 1080p/1440p)
  float pLod = 3.2 + 1.2 * hiBright;
  float split = 0.002 + 0.006 * uPulse;
  vec3 c = vec3(pic(uv + vec2(split, 0.0), pLod).r, pic(uv, pLod).g, pic(uv - vec2(split, 0.0), pLod).b);
  float edge = smoothstep(0.0, 0.045, f) * smoothstep(1.0, 0.955, f);
  c *= 0.5 + 0.5 * edge;
  c *= 0.65 + 0.55 * h;
  emissive = uColC * (1.0 - edge) * (0.55 + 0.55 * uPulse);
  return c;
}

vec3 sceneSample(int s, vec2 p, float t, float v, out vec3 emissive) {
  emissive = vec3(0.0);
  if (s == 1) return kaleido(p, t, v, emissive);
  if (s == 2) return tunnel(p, t, v, emissive);
  if (s == 3) return prism(p, t, v, emissive);
  return drift(p, t);
}

vec3 hueTurn(vec3 c, float a) {
  const vec3 k = vec3(0.57735027);
  float ca = cos(a);
  float sa = sin(a);
  return c * ca + cross(k, c) * sa + k * dot(k, c) * (1.0 - ca);
}

void main() {
  // Backdrop-only radial shockwave refraction from the lane's far vanishing point (never warps 3D track/judge line)
  vec2 uv = vUv;
  float shockRing = 0.0;
  if (uShockAmp > 0.0002) {
    vec2 fromCenter = (uv - uCenter) * vec2(uAspect, 1.0);
    float dist = length(fromCenter);
    float band = exp(-pow((dist - uShockRadius) / 0.12, 2.0));
    vec2 dir = dist > 1e-4 ? fromCenter / dist : vec2(0.0);
    uv -= (dir * vec2(1.0 / uAspect, 1.0)) * (uShockAmp * band);
    uv = clamp(uv, vec2(0.001), vec2(0.999));
    shockRing = band * smoothstep(0.04, 0.16, dist);
  }

  vec2 p = (uv - uCenter) * vec2(uAspect, 1.0);
  // Column-major mat2: rotates reading point CCW by uRoll -> shows backdrop rotated CW with the lane.
  float cr = cos(uRoll);
  float sr = sin(uRoll);
  p = mat2(cr, sr, -sr, cr) * p;
  p /= 1.0 + 0.5 * uZoom + 0.035 * uPulse;

  vec3 emB = vec3(0.0);
  vec3 c = sceneSample(uSceneB, p, uFlow, uVariant, emB);
  vec3 em = emB;
  if (uMix < 0.999) {
    vec3 emA = vec3(0.0);
    vec3 cA = sceneSample(uSceneA, p, uFlow, uVariantA, emA);
    c = mix(cA, c, uMix);
    em = mix(emA, emB, uMix);
  }

  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, uSat);
  c = hueTurn(c, uHue);
  em = max(hueTurn(em, uHue), vec3(0.0));

  float energy = (0.42 + 0.95 * uGlow) * (1.0 + 0.2 * uPulse) * (1.0 - uDim);
  c *= energy;
  em *= (0.45 + 0.75 * uGlow) * (1.0 - uDim);

  // Soft shoulder on the base picture so bright jackets never glare under falling notes
  c /= 1.0 + 0.7 * max(c.r, max(c.g, c.b));

  // Edge shade and lane-flank contrast channel (keeps center track readable, pushes energy to wings)
  vec2 e = vUv - 0.5;
  float edgeShade = 1.0 - 0.85 * dot(e, e);
  float sideLift = 0.55 + 0.45 * smoothstep(0.16, 0.46, abs(vUv.x - uCenter.x));
  c *= edgeShade * sideLift;
  em *= (0.65 + 0.35 * sideLift);

  // Convert base art & emissive accents into linear HDR light
  // When a crisp 16:9 AI-generated panoramic stage artwork is loaded, sample it at native LOD 0.0 (zero blur)
  // with aspect-preserving cover fit, spin-excluded ±3° lean clamp, corner-safe overscan, and center readability shading.
  if (uArtworkMix > 0.001) {
    vec2 artUv = uv - 0.5;
    float aspectRatio = uAspect / max(uArtworkAspect, 0.1);
    if (aspectRatio > 1.0) artUv.y /= aspectRatio;
    else artUv.x *= aspectRatio;
    // Spin-excluded lane lean clamped strictly within ±3° (never snaps at spin end), aspect-compensated for zero shear
    float artRoll = clamp(uArtRoll, -0.05236, 0.05236);
    float acr = cos(artRoll);
    float asr = sin(artRoll);
    vec2 rot = vec2(artUv.x * uArtworkAspect, artUv.y);
    rot = mat2(acr, asr, -asr, acr) * rot;
    artUv = vec2(rot.x / uArtworkAspect, rot.y);
    // Corner-safe overscan >= cos(theta) + max(A, 1/A) * sin(theta) (~1.092 at 16:9 ±3° -> min 1.10);
    // damped uArtZoom eliminates per-beat zoom jitter on crisp 1080p artwork for WCAG 2.3.1 safety.
    float minOverscan = max(1.10, abs(acr) + max(uArtworkAspect, 1.0 / max(uArtworkAspect, 0.1)) * abs(asr) + 0.01);
    float artScale = minOverscan + 0.045 * clamp(uArtZoom, 0.0, 1.0) * (1.0 - uReducedFlash);
    artUv = clamp(artUv / artScale + 0.5, vec2(0.001), vec2(0.999));
    vec3 art = textureLod(uArtworkTex, artUv, 0.0).rgb;
    float artL = dot(art, vec3(0.2126, 0.7152, 0.0722));
    art = mix(vec3(artL), art, mix(1.0, uSat, 0.75));
    art = max(hueTurn(art, uHue * 0.25), vec3(0.0));
    float hiBrightArt = smoothstep(0.65, 1.0, uBright);
    float artPulse = 0.018 * min(1.0, uPulse) * (1.0 - uReducedFlash) * (1.0 - hiBrightArt);
    float artEnergy = (0.86 + 0.18 * uGlow) * (1.0 + artPulse) * (1.0 - uDim * 0.85);
    art *= artEnergy;
    art /= 1.0 + 0.16 * max(art.r, max(art.g, art.b));
    float artVignette = 1.0 - 0.32 * dot(e, e);
    float artSide = 0.56 + 0.44 * smoothstep(0.14, 0.44, abs(vUv.x - uCenter.x));
    art *= artVignette * artSide;
    c = mix(c, art, uArtworkMix);
    em *= (1.0 - uArtworkMix * 0.88);
  }

  vec3 linear = srgbToLinear(max(c, vec3(0.0))) * uBright;
  vec3 hdrEmissive = srgbToLinear(max(em, vec3(0.0))) * (0.45 + 0.55 * uBright) * uHdrScale;

  // FEVER: luminous HDR neon light curtains rising along screen wings
  if (uFever > 0.001) {
    float col = floor(vUv.x * 48.0);
    float h = hash(col + 11.0);
    float y = fract(vUv.y * (0.5 + 0.7 * h) - uFlow * (0.14 + 0.34 * h) + h * 7.0);
    float streak = smoothstep(0.8, 1.0, 1.0 - abs(fract(vUv.x * 48.0) - 0.5) * 2.0) * smoothstep(0.0, 0.22, y) * smoothstep(1.0, 0.52, y) * step(0.52, h);
    float wing = smoothstep(0.14, 0.44, abs(vUv.x - uCenter.x));
    vec3 feverCol = srgbToLinear(mix(uColC, vec3(1.0), 0.35));
    hdrEmissive += feverCol * streak * (1.45 * uFever * wing * uHdrScale);
  }

  // Ambient velocity-synced thin concentric warp rings across non-tunnel scenes (tight corridor taper prevents wide corner floods)
  float isTunnel = mix(uSceneA == 2 ? 1.0 : 0.0, uSceneB == 2 ? 1.0 : 0.0, uMix);
  if (isTunnel < 0.98) {
    float rAmb = max(length(p), 0.06);
    float hiBrightAmb = smoothstep(0.72, 1.0, uBright);
    float ambRingSpeed = mix(1.0, 1.30, clamp((uSpeed - 1.0) / 0.85, 0.0, 1.0));
    float ambDepth = 0.32 / rAmb;
    float ambRing = pow(0.5 + 0.5 * sin(ambDepth * 6.4 - uFlow * mix(3.6, 2.0, hiBrightAmb) * mix(ambRingSpeed, 1.0, hiBrightAmb)), 34.0);
    float ambMask = smoothstep(0.14, 0.32, rAmb) * smoothstep(0.88, 0.38, rAmb) * (1.0 - isTunnel);
    float ambGain = (0.24 + 0.28 * uPulse + 0.26 * uFever) * (1.0 - uDim) * (1.0 - hiBrightAmb) * (1.0 - uReducedFlash) * (1.0 - uArtworkMix * 0.55);
    hdrEmissive += srgbToLinear(mix(uColC, uColA, 0.35)) * (ambRing * ambMask * ambGain * 0.62 * uHdrScale);
  }

  // Drop burst: crisp concentric expanding shockwave ring crest (zero radial sunburst/spoke rays)
  if (uBurstLight > 0.001) {
    float r = length(p);
    float front = 0.14 + 1.65 * uBurst;
    float crest = exp(-pow((r - front) * 8.5, 2.0)) * smoothstep(0.08, 0.26, r);
    float secondCrest = exp(-pow((r - max(0.08, front - 0.26)) * 10.5, 2.0)) * smoothstep(0.08, 0.24, r) * 0.48;
    vec3 burstCol = srgbToLinear(mix(uColC, vec3(1.0), 0.48));
    hdrEmissive += burstCol * uBurstLight * ((crest + secondCrest) * 1.45 + 0.95 * shockRing) * uHdrScale;
  }

  // Behind-lane drop flash: lights up the entire stage behind the track and blooms softly around rails
  if (uFlash > 0.001) {
    vec3 flashCol = uFlashTone > 0.5 ? srgbToLinear(mix(vec3(1.0), uColC, 0.55)) : vec3(1.0);
    hdrEmissive += flashCol * (uFlash * 1.65 * uHdrScale);
  }

  outColor = vec4(max(linear + hdrEmissive, vec3(0.0)), 1.0);
}`;

function paintFallbackColors(picture: PaintCanvas, palette: Palette, seed: number): void {
  const g = context2d(picture);
  const n = picture.width;
  g.fillStyle = '#0b0c12';
  g.fillRect(0, 0, n, n);
  let s = seed >>> 0 || 1;
  const random = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  const colors = [palette.main, palette.second, palette.accent];
  for (let i = 0; i < 14; i++) {
    const x = random() * n;
    const y = random() * n;
    const r = n * (0.12 + 0.25 * random());
    const light = g.createRadialGradient(x, y, 0, x, y, r);
    light.addColorStop(0, cssColor(colors[i % 3]));
    light.addColorStop(1, 'rgba(0,0,0,0)');
    g.globalAlpha = 0.35 + 0.4 * random();
    g.fillStyle = light;
    g.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  g.globalAlpha = 1;
}

/**
 * Fullscreen Three.js background scene pass rendered inside TrackRenderer's HDR pipeline.
 */
export class StageBackdropPass {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly geometry = new THREE.BufferGeometry();
  private readonly material: THREE.RawShaderMaterial;
  private readonly texture: THREE.CanvasTexture;
  private readonly picture: PaintCanvas;
  private readonly artworkPlaceholder: THREE.DataTexture;
  private artworkTexture: THREE.CanvasTexture | null = null;
  private artworkAbort: AbortController | null = null;
  private artworkReady = false;
  private artworkMix = 0;
  private artworkAspect = 16 / 9;
  private artRollSmooth = 0;
  private artZoomSmooth = 0;
  private readonly options: BackdropPassOptions;
  private palette: Palette;
  private flow: number;
  private lastPerf = NaN;
  private centerX = 0.5;
  private centerY = 0.9;
  private pictureTurn = 0;
  private pictureName = 'colors';
  private disposed = false;

  constructor(options: BackdropPassOptions) {
    this.options = options;
    this.picture = paintCanvas();
    this.picture.width = PICTURE_PX;
    this.picture.height = PICTURE_PX;
    this.palette = seededPalette(options.seed);
    paintFallbackColors(this.picture, this.palette, options.seed);
    options.onPalette?.(this.palette);
    options.onPicture?.('colors');
    this.flow = (options.seed % 1000) / 10;

    this.texture = new THREE.CanvasTexture(this.picture as HTMLCanvasElement);
    this.texture.wrapS = THREE.MirroredRepeatWrapping;
    this.texture.wrapT = THREE.MirroredRepeatWrapping;
    this.texture.minFilter = THREE.LinearMipmapLinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.generateMipmaps = true;
    // Shader handles exact sRGB->Linear after HSV turn so texture stays raw sRGB bytes
    this.texture.colorSpace = THREE.NoColorSpace;
    this.texture.needsUpdate = true;

    this.artworkPlaceholder = new THREE.DataTexture(new Uint8Array([11, 12, 18, 255]), 1, 1);
    this.artworkPlaceholder.colorSpace = THREE.NoColorSpace;
    this.artworkPlaceholder.needsUpdate = true;

    this.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const { main, second, accent } = this.palette;
    this.material = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: BACKDROP_VERTEX,
      fragmentShader: INTEGRATED_BACKDROP_FRAGMENT,
      uniforms: {
        uTex: { value: this.texture },
        uArtworkTex: { value: this.artworkPlaceholder },
        uArtworkMix: { value: 0 },
        uArtworkAspect: { value: this.artworkAspect },
        uColA: { value: new THREE.Vector3(main[0], main[1], main[2]) },
        uColB: { value: new THREE.Vector3(second[0], second[1], second[2]) },
        uColC: { value: new THREE.Vector3(accent[0], accent[1], accent[2]) },
        uAspect: { value: 16 / 9 },
        uFlow: { value: this.flow },
        uPulse: { value: 0 },
        uGlow: { value: 0.3 },
        uSat: { value: 1 },
        uHue: { value: 0 },
        uDim: { value: 0 },
        uBright: { value: backdropBrightness(options.brightness) },
        uSceneA: { value: 0 },
        uSceneB: { value: 0 },
        uMix: { value: 1 },
        uVariant: { value: 0 },
        uVariantA: { value: 0 },
        uCenter: { value: new THREE.Vector2(this.centerX, this.centerY) },
        uRoll: { value: 0 },
        uArtRoll: { value: 0 },
        uZoom: { value: 0 },
        uArtZoom: { value: 0 },
        uSeed: { value: (options.seed % 997) / 997 },
        uFever: { value: 0 },
        uBurst: { value: 0 },
        uBurstLight: { value: 0 },
        uPicTurn: { value: 0 },
        uFlash: { value: 0 },
        uFlashTone: { value: 0 },
        uHdrScale: { value: options.reducedFlash ? 0.55 : 1.0 },
        uShockRadius: { value: 0 },
        uShockAmp: { value: 0 },
        uSpeed: { value: 1.0 },
        uReducedFlash: { value: options.reducedFlash ? 1 : 0 },
      },
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    const mesh = new THREE.Mesh(this.geometry, this.material);
    mesh.frustumCulled = false;
    this.scene.add(mesh);

    if (options.coverUrl) this.loadPicture(options.coverUrl, 0, 'jacket');
    else {
      const house = housePicture(options.seed);
      this.loadPicture(house.url, house.turn, house.name);
    }
    if (options.artworkUrl) void this.loadArtwork(options.artworkUrl);
  }

  get colors(): Palette {
    return this.palette;
  }

  get pictureKind(): string {
    return this.pictureName;
  }

  /** Marks texture for re-upload after a WebGL context loss/adoption recovery. */
  onContextRestored(): void {
    this.texture.needsUpdate = true;
    this.artworkPlaceholder.needsUpdate = true;
    if (this.artworkTexture) this.artworkTexture.needsUpdate = true;
  }

  /** Sets the lane's far vanishing point in CSS screen shares (0 left / top). */
  setCenter(x: number, y: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    this.centerX = Math.min(1 + CENTER_REACH, Math.max(-CENTER_REACH, x));
    this.centerY = 1 - Math.min(1 + CENTER_REACH, Math.max(-CENTER_REACH, y));
  }

  /** Updates uniforms for this frame and renders directly into the active HDR target. */
  render(
    renderer: THREE.WebGLRenderer,
    s: StageState,
    aspect: number,
    perfNow: number,
    moving: boolean,
    emissiveScale: number,
    tapeStop = 0,
    speedScale = 1,
  ): void {
    if (this.disposed) return;
    const since = Number.isNaN(this.lastPerf) ? 0 : Math.max(0, perfNow - this.lastPerf);
    const dt = Math.min(100, since);
    this.lastPerf = perfNow;
    const clampedSpeed = Math.max(0.55, Math.min(1.85, speedScale));
    const flowScale = Math.max(0.04, 1 - Math.min(1, Math.max(0, tapeStop)) * 0.96);
    if (moving && !this.options.still) this.flow += (dt / 1000) * s.speed * flowScale;
    if (this.artworkReady) {
      if (this.options.still || !moving || since === 0) this.artworkMix = 1;
      else this.artworkMix = Math.min(1, this.artworkMix + dt / 450);
    }

    const u = this.material.uniforms;
    u.uArtworkMix.value = this.artworkMix;
    u.uArtworkAspect.value = this.artworkAspect;
    const { main, second, accent } = this.palette;
    u.uColA.value.set(main[0], main[1], main[2]);
    u.uColB.value.set(second[0], second[1], second[2]);
    u.uColC.value.set(accent[0], accent[1], accent[2]);
    u.uAspect.value = Math.max(0.1, aspect);
    u.uFlow.value = this.flow;
    u.uPulse.value = s.pulse;
    u.uGlow.value = s.glow;
    // Composite pass applies filterSat(s.sat); backdrop handles the inner quiet-scene share so both compose to s.sat
    u.uSat.value = Math.min(2, s.sat / Math.max(0.05, filterSat(s.sat)));
    u.uHue.value = (s.hue * Math.PI) / 180;
    u.uDim.value = Math.min(1, Math.max(0, s.dim));
    u.uBright.value = backdropBrightness(this.options.brightness);
    u.uSceneA.value = BACKDROPS.indexOf(s.backdropFrom);
    u.uSceneB.value = BACKDROPS.indexOf(s.backdrop);
    u.uMix.value = s.backdropMix;
    u.uVariant.value = s.backdropVariant;
    u.uVariantA.value = s.backdropFromVariant;
    u.uCenter.value.set(this.centerX, this.centerY);
    u.uRoll.value = backdropRoll(s.roll, s.spin);
    const targetArtRoll = this.options.still || this.options.reducedFlash ? 0 : artworkRoll(s.roll, s.spin);
    const targetArtZoom = this.options.still || this.options.reducedFlash ? 0 : Math.max(0, Math.min(1, s.zoom));
    if (this.options.still || this.options.reducedFlash) {
      this.artRollSmooth = 0;
      this.artZoomSmooth = 0;
    } else if (!moving || since === 0) {
      this.artRollSmooth = targetArtRoll;
      this.artZoomSmooth = targetArtZoom;
    } else {
      // Cinematic low-pass inertia (~0.4s) damps 180 BPM beat-kick jitter on sharp 1080p art while tracking sustained leans
      const artAlpha = Math.min(1, (dt / 1000) * 2.2);
      this.artRollSmooth += (targetArtRoll - this.artRollSmooth) * artAlpha;
      this.artZoomSmooth += (targetArtZoom - this.artZoomSmooth) * artAlpha;
    }
    u.uArtRoll.value = this.artRollSmooth;
    u.uZoom.value = s.zoom;
    u.uArtZoom.value = this.artZoomSmooth;
    u.uFever.value = s.fever;
    u.uBurst.value = s.burst;
    u.uBurstLight.value = s.burstLight;
    u.uPicTurn.value = this.pictureTurn;
    u.uFlash.value = Math.min(1, Math.max(0, s.flash));
    u.uFlashTone.value = s.flashTone;
    u.uHdrScale.value = Math.max(0.4, emissiveScale) * (this.options.reducedFlash ? 0.5 : 1.0);
    const shock = shockwaveParams(s, this.options.reducedFlash, this.options.still ?? false);
    u.uShockRadius.value = shock.radius;
    u.uShockAmp.value = shock.amp;
    u.uSpeed.value = this.options.still ? 1.0 : this.options.reducedFlash ? Math.min(clampedSpeed, 1.0) : clampedSpeed;
    u.uReducedFlash.value = this.options.reducedFlash ? 1 : 0;

    const prevClip = renderer.localClippingEnabled;
    renderer.localClippingEnabled = false;
    renderer.render(this.scene, this.camera);
    renderer.localClippingEnabled = prevClip;
  }

  private loadPicture(url: string, turn: number, name: string): void {
    if (typeof Image === 'undefined') return;
    const image = new Image();
    image.decoding = 'async';
    image.crossOrigin = 'anonymous';
    const fallbackToHouse = () => {
      if (this.disposed || name !== 'jacket') return;
      const house = housePicture(this.options.seed);
      this.loadPicture(house.url, house.turn, house.name);
    };
    image.onerror = fallbackToHouse;
    image.onload = () => {
      if (this.disposed) return;
      if (image.naturalWidth === 0 || image.naturalHeight === 0) return fallbackToHouse();
      const side = Math.min(image.naturalWidth, image.naturalHeight);
      const sx = (image.naturalWidth - side) / 2;
      const sy = (image.naturalHeight - side) / 2;
      const swatch = paintCanvas();
      swatch.width = SWATCH_PX;
      swatch.height = SWATCH_PX;
      const small = context2d(swatch);
      small.drawImage(image, sx, sy, side, side, 0, 0, SWATCH_PX, SWATCH_PX);
      let colors: Uint8ClampedArray;
      try {
        colors = small.getImageData(0, 0, SWATCH_PX, SWATCH_PX).data;
      } catch {
        return fallbackToHouse();
      }
      const g = context2d(this.picture);
      g.globalAlpha = 1;
      g.drawImage(image, sx, sy, side, side, 0, 0, PICTURE_PX, PICTURE_PX);
      this.pictureTurn = (((turn % 360) + 360) % 360) / 360;
      turnHue(colors, turn);
      this.palette = paletteOf(colors, this.options.seed);
      this.texture.needsUpdate = true;
      this.options.onPalette?.(this.palette);
      if (!this.artworkReady) {
        this.pictureName = name;
        this.options.onPicture?.(name);
      }
    };
    image.src = url;
  }

  private async loadArtwork(url: string): Promise<void> {
    if (typeof fetch === 'undefined' || typeof Image === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      return;
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this.artworkAbort = controller;
    let objUrl: string | null = null;
    try {
      const res = await fetch(url, controller ? { signal: controller.signal } : undefined);
      if (this.disposed || !res.ok || res.status !== 200) return;
      const contentType = res.headers.get('content-type') ?? '';
      if (!contentType.startsWith('image/')) return;
      const blob = await res.blob();
      if (this.disposed || blob.size === 0) return;
      objUrl = URL.createObjectURL(blob);
      const image = await new Promise<HTMLImageElement | null>((resolve) => {
        const img = new Image();
        img.decoding = 'async';
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = objUrl!;
      });
      if (this.disposed || !image || image.naturalWidth === 0 || image.naturalHeight === 0) return;

      const scale = Math.min(1, ARTWORK_MAX_W / image.naturalWidth, ARTWORK_MAX_H / image.naturalHeight);
      const w = Math.max(1, Math.round(image.naturalWidth * scale));
      const h = Math.max(1, Math.round(image.naturalHeight * scale));
      const canvas = paintCanvas();
      canvas.width = w;
      canvas.height = h;
      const g = context2d(canvas);
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.drawImage(image, 0, 0, w, h);

      // If no jacket palette has been extracted yet (e.g., artwork-only probe), derive palette from the artwork
      if (this.pictureName === 'colors') {
        const swatch = paintCanvas();
        swatch.width = SWATCH_PX;
        swatch.height = SWATCH_PX;
        const small = context2d(swatch);
        small.drawImage(image, 0, 0, image.naturalWidth, image.naturalHeight, 0, 0, SWATCH_PX, SWATCH_PX);
        try {
          const colors = small.getImageData(0, 0, SWATCH_PX, SWATCH_PX).data;
          this.palette = paletteOf(colors, this.options.seed);
          this.options.onPalette?.(this.palette);
        } catch {
          // ignore readback failure
        }
      }

      this.artworkTexture?.dispose();
      const tex = new THREE.CanvasTexture(canvas as HTMLCanvasElement);
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      // Native LOD 0.0 linear sampling with mipmaps disabled for crisp 1080p panoramic artwork
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      tex.colorSpace = THREE.NoColorSpace;
      tex.needsUpdate = true;

      this.artworkTexture = tex;
      this.artworkAspect = image.naturalWidth / image.naturalHeight;
      this.artworkReady = true;
      this.material.uniforms.uArtworkTex.value = tex;
      this.material.uniforms.uArtworkAspect.value = this.artworkAspect;
      this.pictureName = 'ai-artwork';
      this.options.onPicture?.('ai-artwork');
    } catch {
      // Offline, aborted, or unavailable: procedural jacket/house backdrop continues seamlessly
    } finally {
      if (objUrl) URL.revokeObjectURL(objUrl);
      if (this.artworkAbort === controller) this.artworkAbort = null;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.artworkAbort?.abort();
    this.artworkAbort = null;
    this.texture.dispose();
    this.artworkTexture?.dispose();
    this.artworkTexture = null;
    this.artworkPlaceholder.dispose();
    this.material.dispose();
    this.geometry.dispose();
  }
}
