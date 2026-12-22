import * as THREE from 'three';
import { jacketFeatures, jacketMotionRisk, materialOf, materials, packedPois, type JacketFeatures, type StageMaterial } from '../stage/jacketForm';
import { JACKET_ART, packShots, SHOT_FLOATS } from '../stage/jacketArt';
import { WING_ART } from './wingArt';
import { backdropBrightness, backdropRoll } from '../stage/backdrop';
import { filterSat } from '../stage/layers';
import { cssColor, paletteOf, seededPalette, turnHue, type Palette } from '../stage/palette';
import type { StageState } from '../stage/sample';
import { BACKDROPS } from '../stage/show';
import { VISUAL_PROFILE_SPECS, type VisualProfile } from '../stage/visualProfile';
import { context2d, paintCanvas, type PaintCanvas } from './paintCanvas';
import { shockwaveParams } from './postFx';

/**
 * Renders the song's jacket and behind-lane drop flash in TrackRenderer's
 * WebGL2 HDR target. Only contours centered on the lane cross the artwork.
 */

export interface BackdropPassOptions {
  genre?: string | null;
  /** Song jacket URL (null or failed load stays on deterministic dark seeded-palette gradient). */
  coverUrl: string | null;
  /** Deterministic song seed (fallback palette colors, starting phase, procedural geometry layout). */
  seed: number;
  /** User background brightness setting (0..1). */
  brightness: number;
  /** Whether 번쩍임 줄이기 is active (scales HDR burst/flash emissive boosts down and disables shockwave). */
  reducedFlash: boolean;
  /** Whether 동작 줄이기 (prefers-reduced-motion) is active (freezes backdrop motion & disables shockwave). */
  still?: boolean;
  /** Genre/mood visual direction profile (defaults to 'electronic_cyber'). */
  visualProfile?: VisualProfile;
  /** Notified immediately with seeded palette and again once jacket loads. */
  onPalette?: (palette: Palette) => void;
  /** Notified whenever the displayed source name changes ('colors' -> 'jacket'). */
  onPicture?: (name: string) => void;
}

const PICTURE_PX = 1024;
const SWATCH_PX = 48;
const CENTER_REACH = 1.5;

const BACKDROP_VERTEX = `in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

/**
 * Linear-HDR integrated backdrop fragment shader (GLSL 300 es via RawShaderMaterial glslVersion: THREE.GLSL3).
 */
export const INTEGRATED_BACKDROP_FRAGMENT = `precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uTex;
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
uniform float uZoom;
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
uniform float uProfile;
uniform float uRibFlow;

const float PI = 3.14159265;


// Analytical 1px-sharp native-resolution line mask via screen-space derivatives
float aaLine(float d, float halfWidth) {
  float w = max(fwidth(d), 0.0012);
  return 1.0 - smoothstep(halfWidth - w, halfWidth + w, abs(d));
}

// Analytical regular N-gon perimeter SDF (concentric geometric frames, zero radial center spokes)
float sdPolygon(vec2 p, float sides, float radius, float rot) {
  float a = atan(p.y, p.x) + rot;
  float seg = 2.0 * PI / sides;
  float d = cos(floor(0.5 + a / seg) * seg - a) * length(p);
  return d - radius;
}

vec3 srgbToLinear(vec3 c) {
  c = max(c, vec3(0.0));
  vec3 lo = c / 12.92;
  vec3 hi = pow((c + 0.055) / 1.055, vec3(2.4));
  return mix(lo, hi, step(vec3(0.04045), c));
}

// Hue rotation in HSV (matches palette.ts turnHue & backdrop.ts turned())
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

${JACKET_ART}
${WING_ART}

// ── Scene 0: DRIFT — Lyrical / Atmospheric MV shaped by jacket geometry & genre visual world
vec3 drift(vec2 p, float t) {
  float hiBright = smoothstep(0.72, 1.0, uBright);
  float aniso = uForm2.x;
  float mono = smoothstep(0.18, 0.06, uChroma);
  // Note: flow speed is already integrated smoothly by StageBackdropPass (profSpec.flowMul),
  // so using t directly guarantees zero position pop if uProfile updates mid-track.
  float ts = t;

  // Deep velvety album-cover atmospheric field tilted gently by cover dominant orientation
  float coverTilt = 0.16 * sin(uForm.x) * (0.4 + 0.6 * aniso);
  vec2 q = vec2(p.x + p.y * coverTilt, p.y) * 0.26;
  q += 0.12 * vec2(sin(q.y * 2.1 + ts * 0.16), cos(q.x * 1.9 - ts * 0.13));
  vec3 c = pic(q + 0.5 + vec2(ts * 0.005, 0.0), 4.6 + 0.8 * hiBright + 0.8 * uReducedFlash) * 0.84;

  // Dual soft album-palette aurora wells anchored around the cover's bright centroid (uForm.zw)
  vec2 wellAnchor = (uForm.zw - 0.5) * vec2(0.55, 0.30);
  vec2 a = wellAnchor + vec2(0.75 * sin(ts * 0.09 + 1.0), 0.38 * cos(ts * 0.11));
  vec2 b = -wellAnchor * 0.6 + vec2(0.75 * sin(ts * 0.07 + 3.0), 0.38 * cos(ts * 0.06 + 2.0));
  vec3 colA = mix(uColA, vec3(0.72, 0.78, 0.86), mono * 0.55);
  vec3 colB = mix(uColB, vec3(0.55, 0.62, 0.72), mono * 0.55);
  // Warm amber film atmosphere for Jazz (brass); tranquil water-silver for Classical (water)
  if (uMaterial == 1) {
    colA = mix(colA, vec3(1.0, 0.70, 0.36), 0.40);
    colB = mix(colB, vec3(0.82, 0.42, 0.24), 0.32);
  } else if (uMaterial == 0) {
    colA = mix(colA, vec3(0.78, 0.88, 1.0), 0.24);
  } else if (uMaterial == 3) {
    // City Pop horizon glow along the lower skyline
    float cityHorizon = exp(-pow((p.y + 0.16) * 5.2, 2.0));
    c += mix(uColC, vec3(1.0, 0.44, 0.80), 0.45) * cityHorizon * 0.24;
  }
  c += colA * 0.20 * exp(-2.2 * dot(p - a, p - a));
  c += colB * 0.18 * exp(-2.5 * dot(p - b, p - b));

  return c;
}

// Only the complete polygons around the lane remain over the panorama.
vec3 chorusOutline(vec2 p, float t, float v) {
  float aniso = uForm2.x;
  float n = (uForm2.y > 0.72 ? 8.0 : 6.0) + 2.0 * mod(v, 2.0);
  float spinDir = mod(v, 2.0) < 0.5 ? 1.0 : -1.0;
  float coverPhase = uForm.x * 0.5;
  float hiBright = smoothstep(0.72, 1.0, uBright);

  // Crisp native-resolution concentric geometric polygons (perimeter outlines only; ZERO radial center spokes)
  float beatBreath = 0.010 * uPulse * (1.0 - uReducedFlash) * (1.0 - hiBright);
  float dPoly1 = sdPolygon(p, n, 0.34 + beatBreath, coverPhase + t * 0.06 * spinDir);
  float dPoly2 = sdPolygon(p, n, 0.47 - beatBreath * 0.7, coverPhase - t * 0.045 * spinDir + PI / n);
  float polyLine = aaLine(dPoly1, 0.0026) * 0.95 + aaLine(dPoly2, 0.0024) * 0.85;
  float geoGain = (1.0 - 0.62 * hiBright) * (1.0 - 0.55 * uReducedFlash);
  vec3 geoCol = mix(uColC, vec3(1.0), 0.36);
  return 0.20 * geoCol * polyLine * mix(0.78, 1.12, aniso) * geoGain * (0.58 + 0.42 * uPulse + 0.25 * uFever);
}

// ── Scene 2: TUNNEL — Flow.D Cybernetic Tunnel shaped by jacket anisotropy/symmetry & genre world
vec3 tunnel(vec2 p, float t, float v, out vec3 emissive) {
  float aniso = uForm2.x;
  float sym = uForm2.y;
  float kind = mod(v, 3.0);
  // Blend variant with jacket geometry: highly straight covers favor crisp octagon/diamond; curved favor circular/hex
  float sides = kind < 0.5
    ? (aniso > 0.68 ? 8.0 : 0.0)
    : (kind < 1.5 ? (sym > 0.76 ? 8.0 : 6.0) : 4.0);
  float a = atan(p.y, p.x);
  float rEuclid = max(length(p), 1e-3);
  float rPoly = rEuclid;
  float seg = 2.0 * PI / 6.0;
  float rotOff = uForm.x * 0.35 + t * 0.028;
  float k = mod(a + rotOff, seg) - seg * 0.5;
  if (sides > 0.5) {
    seg = 2.0 * PI / sides;
    k = mod(a + rotOff, seg) - seg * 0.5;
    rPoly = max(rEuclid * cos(k) / cos(seg * 0.5), 1e-3);
  }
  // WCAG 2.3.1 safety: base cover wall keeps exact safe LOD (2.1 + 1.6*log2(1+depth) + 2.8*hiBright) & constant scroll (0.22 / 0.12);
  // razor-sharp 1080p Flow.D circular/hexagonal/octagonal/diamond ribs use perspective log(rPoly) spacing spanning both outer wings.
  float depth = 0.3 / rEuclid;
  float hiBright = smoothstep(0.72, 1.0, uBright);
  vec2 uv = vec2(a / PI, depth * 0.35 + t * mix(0.22, 0.12, hiBright));
  vec3 c = pic(uv, 2.1 + 1.6 * log2(1.0 + depth) + 2.8 * hiBright + 1.1 * uReducedFlash);
  float fog = smoothstep(0.04, 0.56, rEuclid);
  c *= fog;

  // Perspective log(rPoly) rib spacing: guarantees 4-6 crisp advancing wireframe ribs across BOTH left & right wings (rPoly 0.14..1.72)
  float ringSpeed = mix(1.0, 1.22, clamp((uSpeed - 1.0) / 0.85, 0.0, 1.0));
  float logR = -log(max(rPoly, 0.04));
  float ringPhase = logR * 12.6 - uRibFlow * mix(3.2, 1.6, hiBright) * mix(ringSpeed, 1.0, hiBright);
  float ringMask = smoothstep(0.08, 0.22, rPoly) * smoothstep(1.78, 1.08, rPoly);
  float ribSin = sin(ringPhase * 0.5);
  float ribAA = min(0.095, max(fwidth(ribSin) * 1.55, 0.026));
  float sharpRib = (1.0 - smoothstep(0.0, ribAA, abs(ribSin))) * ringMask;

  // Crisp corner/orbital node glints riding on each rib vertex (strictly clipped to rib intersections; zero spokes)
  float cornerHit = exp(-pow(abs(abs(k) - seg * 0.5) * 24.0, 2.0));
  float cornerGlint = sharpRib * cornerHit * (uMaterial == 6 ? 0.92 : 0.78);

  // Boosted low/default-brightness rib clarity (bright at b=0.35, safely damped as hiBright -> 1.0 for WCAG)
  float ribPulse = min(uPulse, 0.85);
  float ribScale = mix(1.22, 0.24, hiBright) * (1.0 - 0.72 * uReducedFlash);
  float portal = exp(-rEuclid * 8.5);
  vec3 ribCol = mix(uColC, vec3(1.0), 0.36);
  emissive =
    ribCol * sharpRib * 0.94 * ribScale * fog * (0.72 + 0.45 * ribPulse + 0.25 * uFever) +
    mix(uColA, vec3(1.0), 0.55) * cornerGlint * ribScale * fog * (0.75 + 0.40 * ribPulse) +
    mix(uColA, vec3(1.0), 0.45) * portal * (0.42 + 0.52 * ribPulse);
  return c;
}

vec3 sceneSample(int s, vec2 p, float t, float v, vec3 art, vec3 glow, out vec3 emissive) {
  emissive = vec3(0.0);
  vec3 color;
  if (s == 1 || s == 3) {
    color = art;
    emissive = glow;
    if (s == 1) emissive += chorusOutline(p, t, v);
  } else if (s == 2) color = tunnel(p, t, v, emissive);
  else color = drift(p, t);
  return color;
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
  p /= 1.0 + 0.5 * uZoom + 0.032 * min(uPulse, 1.0);

  // Both sides of a scene change share the same full-screen camera.
  int sceneB = uCuts[2].w > 0.5 ? 3 : uSceneB;
  vec3 art = vec3(0.0), glow = vec3(0.0);
  if (sceneB == 1 || sceneB == 3 || (uMix < 0.999 && (uSceneA == 1 || uSceneA == 3))) {
    art = jacketDirectorView(glow);
  }
  vec3 emB = vec3(0.0);
  vec3 c = sceneSample(sceneB, p, uFlow, uVariant, art, glow, emB);
  vec3 em = emB;
  if (uMix < 0.999) {
    vec3 emA = vec3(0.0);
    vec3 cA = sceneSample(uSceneA, p, uFlow, uVariantA, art, glow, emA);
    c = mix(cA, c, uMix);
    em = mix(emA, emB, uMix);
  }

  // Monochrome jacket restraint: preserve crisp film-like luminance contrast with single accent hue
  float monoCover = smoothstep(0.18, 0.06, uChroma);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, uSat * mix(1.0, 0.38, monoCover));
  c = hueTurn(c, uHue);
  em = max(hueTurn(em, uHue), vec3(0.0));

  float pulseSafe = min(uPulse, 1.0);
  float energy = (0.42 + 0.95 * uGlow) * (1.0 + 0.14 * pulseSafe) * (1.0 - uDim);
  c *= energy;
  em *= (0.45 + 0.72 * uGlow) * (1.0 - uDim);

  // Soft shoulder on the base picture so bright jackets never glare under falling notes
  c /= 1.0 + 0.70 * max(c.r, max(c.g, c.b));

  // Edge shade and lane-flank contrast channel (keeps center track readable >= 7:1, pushes detail to wings)
  vec2 e = vUv - 0.5;
  float edgeShade = 1.0 - 0.85 * dot(e, e);
  float sideLift = 0.55 + 0.45 * smoothstep(0.16, 0.46, abs(vUv.x - uCenter.x));
  c *= edgeShade * sideLift;
  em *= (0.65 + 0.35 * sideLift);

  vec3 linear = srgbToLinear(max(c, vec3(0.0))) * uBright;
  vec3 hdrEmissive = srgbToLinear(max(em, vec3(0.0))) * (0.45 + 0.55 * uBright) * uHdrScale;

  // FEVER raises the side lighting without drawing vertical bars.
  if (uFever > 0.001) {
    float wing = smoothstep(0.14, 0.48, abs(vUv.x - uCenter.x));
    float feverProf = mix(0.45, 1.0, smoothstep(0.0, 2.0, uProfile));
    hdrEmissive += srgbToLinear(uColC) * (0.035 * uFever * wing * feverProf * uHdrScale);
  }

  // Ambient velocity-synced thin concentric rings across non-tunnel scenes (suppressed for serene classical/jazz)
  float isTunnel = mix(uSceneA == 2 ? 1.0 : 0.0, uSceneB == 2 ? 1.0 : 0.0, uMix);
  float profileRing = smoothstep(0.6, 2.1, uProfile);
  if (isTunnel < 0.98 && profileRing > 0.01) {
    float rAmb = max(length(p), 0.06);
    float hiBrightAmb = smoothstep(0.72, 1.0, uBright);
    float ambRingSpeed = mix(1.0, 1.30, clamp((uSpeed - 1.0) / 0.85, 0.0, 1.0));
    float ambDepth = 0.32 / rAmb;
    float ambSin = sin((ambDepth * 6.4 - uRibFlow * mix(3.6, 2.0, hiBrightAmb) * mix(ambRingSpeed, 1.0, hiBrightAmb)) * 0.5);
    float ambRing = 1.0 - smoothstep(0.0, max(fwidth(ambSin) * 1.7, 0.055), abs(ambSin));
    float ambMask = smoothstep(0.14, 0.32, rAmb) * smoothstep(0.88, 0.38, rAmb) * (1.0 - isTunnel);
    float ambGain = (0.20 + 0.24 * uPulse + 0.22 * uFever) * (1.0 - uDim) * (1.0 - hiBrightAmb) * (1.0 - uReducedFlash) * profileRing;
    hdrEmissive += srgbToLinear(mix(uColC, uColA, 0.35)) * (ambRing * ambMask * ambGain * 0.58 * uHdrScale);
  }

  // Drop burst: crisp concentric expanding shockwave ring crest (zero radial sunburst/spoke rays)
  if (uBurstLight > 0.001) {
    float r = length(p);
    float front = 0.14 + 1.65 * uBurst;
    float crest = exp(-pow((r - front) * 11.0, 2.0)) * smoothstep(0.08, 0.26, r);
    float secondCrest = exp(-pow((r - max(0.08, front - 0.26)) * 13.0, 2.0)) * smoothstep(0.08, 0.24, r) * 0.44;
    vec3 burstCol = srgbToLinear(mix(uColC, vec3(1.0), 0.48));
    hdrEmissive += burstCol * uBurstLight * ((crest + secondCrest) * 0.92 + 0.48 * shockRing) * uHdrScale;
  }

  // Behind-lane drop flash: lights up the entire stage behind the track and blooms softly around rails
  if (uFlash > 0.001) {
    vec3 flashCol = uFlashTone > 0.5 ? srgbToLinear(mix(vec3(1.0), uColC, 0.55)) : vec3(1.0);
    hdrEmissive += flashCol * (uFlash * 1.15 * uHdrScale);
  }

  linear += srgbToLinear(wingLight(vUv)) * uBright * (1.0 - uDim);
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
  private readonly options: BackdropPassOptions;
  private palette: Palette;
  private flow: number;
  private ribFlow: number;
  private ribDirection = 1;
  private openL = 1;
  private openR = 1;
  private closing = 0;
  private repriseMix = 0;
  private firstHitHand: -1 | 0 | 1 = 0;
  private jacketFeat: JacketFeatures = {
    angle: 0,
    space: 0.5,
    x: 0.5,
    y: 0.5,
    anisotropy: 0.35,
    symmetry: 0.5,
    contrast: 0.5,
    complexity: 0.4,
    chroma: 0.6,
  };
  private readonly blankMarks = new Float32Array(16);
  private lastPerf = NaN;
  private centerX = 0.5;
  private centerY = 0.9;
  private pictureTurn = 0;
  private pictureName = 'colors';
  private visualProfile: VisualProfile;
  private disposed = false;
  /** Settled once the album cover is on the texture or cannot be had (at once without one). */
  readonly pictured: Promise<void>;

  constructor(options: BackdropPassOptions) {
    this.options = options;
    this.visualProfile = options.visualProfile ?? 'electronic_cyber';
    this.picture = paintCanvas();
    this.picture.width = PICTURE_PX;
    this.picture.height = PICTURE_PX;
    this.palette = seededPalette(options.seed);
    paintFallbackColors(this.picture, this.palette, options.seed);
    options.onPalette?.(this.palette);
    options.onPicture?.('colors');
    this.flow = (options.seed % 1000) / 10;
    this.ribFlow = this.flow;

    this.texture = new THREE.CanvasTexture(this.picture as HTMLCanvasElement);
    this.texture.wrapS = THREE.MirroredRepeatWrapping;
    this.texture.wrapT = THREE.MirroredRepeatWrapping;
    this.texture.minFilter = THREE.LinearMipmapLinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.generateMipmaps = true;
    // Shader handles exact sRGB->Linear after HSV turn so texture stays raw sRGB bytes
    this.texture.colorSpace = THREE.NoColorSpace;
    this.texture.needsUpdate = true;

    this.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const { main, second, accent } = this.palette;
    this.material = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: BACKDROP_VERTEX,
      fragmentShader: INTEGRATED_BACKDROP_FRAGMENT,
      uniforms: {
        uTex: { value: this.texture },
        uPois: { value: packedPois() },
        uCuts: { value: new Float32Array(SHOT_FLOATS) },
        uLens: { value: new THREE.Vector4(0, options.reducedFlash ? 1 : 0, options.still ? 1 : 0, 0) },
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
        uZoom: { value: 0 },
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
        uProfile: { value: VISUAL_PROFILE_SPECS[this.visualProfile].shaderIndex },
        uForm: { value: new THREE.Vector4(0, 0.5, 0.5, 0.5) },
        uForm2: { value: new THREE.Vector4(0.35, 0.5, 0.5, 0.4) },
        uChroma: { value: 0.6 },
        uMaterial: { value: 0 },
        uRibFlow: { value: this.ribFlow },
        uPerformance: { value: new THREE.Vector4() },
        uPhrase: { value: new THREE.Vector4(0, 1, 1, 0) },
        uPhraseMeta: { value: new THREE.Vector4() },
        uMarks: { value: this.blankMarks },
        uEchoes: { value: this.blankMarks },
      },
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    const mesh = new THREE.Mesh(this.geometry, this.material);
    mesh.frustumCulled = false;
    this.scene.add(mesh);

    this.pictured = new Promise((done) => {
      if (options.coverUrl) this.loadPicture(options.coverUrl, 0, 'jacket', done);
      else done();
    });
  }

  get colors(): Palette {
    return this.palette;
  }

  get pictureKind(): string {
    return this.pictureName;
  }

  get materialName(): StageMaterial {
    return materialOf(this.options.genre, this.visualProfile);
  }

  get materialIndex(): number {
    return materials.indexOf(this.materialName);
  }

  get features(): Readonly<JacketFeatures> {
    return this.jacketFeat;
  }

  /** Updates the genre visual profile dynamically (e.g. once server stage-script classification resolves). */
  setVisualProfile(profile: VisualProfile): void {
    this.visualProfile = profile;
  }

  /** Marks texture for re-upload after a WebGL context loss/adoption recovery. */
  onContextRestored(): void {
    this.texture.needsUpdate = true;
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
    visualProfile?: VisualProfile,
  ): void {
    if (this.disposed) return;
    if (visualProfile) this.visualProfile = visualProfile;
    const profSpec = VISUAL_PROFILE_SPECS[this.visualProfile];
    const firstFrame = Number.isNaN(this.lastPerf);
    const since = firstFrame ? 0 : Math.max(0, perfNow - this.lastPerf);
    const dt = Math.min(100, since);
    this.lastPerf = perfNow;
    const clampedSpeed = Math.max(0.55, Math.min(1.85, speedScale));
    const flowScale = Math.max(0.04, 1 - Math.min(1, Math.max(0, tapeStop)) * 0.96);
    if (moving && !this.options.still) {
      const delta = (dt / 1000) * s.speed * flowScale * profSpec.flowMul;
      this.flow += delta;
      // Integrate signed velocity so a build-to-drop reversal never resets the ring phase.
      const direction = s.sceneKind === 'peak' ? -1 : 1;
      this.ribDirection += (direction - this.ribDirection) * (1 - Math.exp(-dt / 130));
      this.ribFlow += delta * this.ribDirection;
    }

    const u = this.material.uniforms;
    const { main, second, accent } = this.palette;
    u.uColA.value.set(main[0], main[1], main[2]);
    u.uColB.value.set(second[0], second[1], second[2]);
    u.uColC.value.set(accent[0], accent[1], accent[2]);
    u.uAspect.value = Math.max(0.1, aspect);
    u.uFlow.value = this.flow;
    u.uRibFlow.value = this.ribFlow;
    u.uMaterial.value = this.materialIndex;
    const trace = this.options.still ? undefined : s.phrase;
    // The ending uses the same performance history as the result card.
    const finale = this.options.still ? undefined : s.finale;
    const marks = finale?.slots ?? trace?.slots ?? this.blankMarks;
    const echoes = finale ? this.blankMarks : trace?.previous ?? this.blankMarks;
    const age = trace ? Math.max(0, (s.songMs ?? 0) - trace.lastMs) : Infinity;
    const attack = Math.exp(-age / 240) * (this.options.reducedFlash ? 0.22 : 1);
    u.uMarks.value = marks;
    u.uEchoes.value = echoes;

    // Phase 5 smooth section choreography:
    // - Intro opens gracefully starting from the first-hit hand's wing
    // - Returning choruses recall the previous performance through the lighting
    // - Outro settles into the dominant stem tint
    let activeSlots = 0;
    let hasEcho = false;
    if (trace) {
      for (let i = 0; i < 16; i++) {
        if (marks[i] > 0.02) activeSlots++;
        if (echoes[i] > 0.02) hasEcho = true;
      }
      if (this.firstHitHand === 0) this.firstHitHand = trace.firstHand;
    }
    const introClosed = s.sceneKind === 'intro' && trace !== undefined && trace.lastHand === 0 && this.firstHitHand === 0;
    const targetOpenL = introClosed ? 0 : 1;
    const targetOpenR = introClosed ? 0 : 1;
    const targetClosing = s.sceneKind === 'outro' ? 1 : s.sceneKind === 'break' ? 0.35 : 0;
    const targetReprise = hasEcho ? 1 : 0;
    if (this.options.still || !moving || firstFrame) {
      this.openL = targetOpenL;
      this.openR = targetOpenR;
      this.closing = targetClosing;
      this.repriseMix = targetReprise;
    } else {
      const leadLeft = this.firstHitHand <= 0;
      const tauL = targetOpenL > this.openL ? (leadLeft ? 240 : 520) : 280;
      const tauR = targetOpenR > this.openR ? (leadLeft ? 520 : 240) : 280;
      this.openL += (targetOpenL - this.openL) * (1 - Math.exp(-dt / tauL));
      this.openR += (targetOpenR - this.openR) * (1 - Math.exp(-dt / tauR));
      this.closing += (targetClosing - this.closing) * (1 - Math.exp(-dt / 380));
      this.repriseMix += (targetReprise - this.repriseMix) * (1 - Math.exp(-dt / 320));
    }

    u.uPhrase.value.set(
      ((finale?.seed ?? trace?.seed ?? this.options.seed) % 997) * 0.0063,
      this.openL,
      this.openR,
      this.closing,
    );
    const stem = finale?.dominantStem;
    u.uPhraseMeta.value.set(
      trace?.lastHand ?? 0,
      this.repriseMix,
      activeSlots / 16,
      stem === 'bass' ? -1 : stem === 'drums' ? -0.5 : stem === 'vocals' ? 1 : stem === 'other' ? 0.5 : 0,
    );
    u.uPerformance.value.set(
      trace?.lastStem === 'drums' || trace?.lastStem === 'other' ? attack : 0,
      trace?.lastStem === 'bass' ? attack : 0,
      trace?.lastStem === 'vocals' ? attack : 0,
      trace && trace.holdUntil > (s.songMs ?? 0) ? 1 : 0,
    );
    packShots(u.uCuts.value, s.shot, !!this.options.still, this.options.reducedFlash);
    u.uPulse.value = this.options.still ? 0 : s.pulse;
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
    u.uZoom.value = s.zoom;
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
    u.uProfile.value = profSpec.shaderIndex;

    const prevClip = renderer.localClippingEnabled;
    renderer.localClippingEnabled = false;
    renderer.render(this.scene, this.camera);
    renderer.localClippingEnabled = prevClip;
  }

  private loadPicture(url: string, turn: number, name: string, done: () => void): void {
    if (typeof Image === 'undefined') return done();
    const image = new Image();
    image.decoding = 'async';
    image.crossOrigin = 'anonymous';
    // If cover fails to load or is unreadable, retain the deterministic dark seeded-palette gradient ('colors').
    image.onerror = () => done();
    image.onload = () => {
      done();
      if (this.disposed) return;
      if (image.naturalWidth === 0 || image.naturalHeight === 0) return;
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
        return;
      }
      const g = context2d(this.picture);
      g.globalAlpha = 1;
      g.drawImage(image, sx, sy, side, side, 0, 0, PICTURE_PX, PICTURE_PX);
      this.pictureTurn = (((turn % 360) + 360) % 360) / 360;
      turnHue(colors, turn);
      const feat = jacketFeatures(colors, SWATCH_PX);
      this.jacketFeat = feat;
      this.material.uniforms.uPois.value = packedPois(colors, SWATCH_PX);
      this.material.uniforms.uLens.value.x = feat.angle;
      this.material.uniforms.uLens.value.w = jacketMotionRisk(feat);
      this.material.uniforms.uForm.value.set(feat.angle, feat.space, feat.x, feat.y);
      this.material.uniforms.uForm2.value.set(feat.anisotropy, feat.symmetry, feat.contrast, feat.complexity);
      this.material.uniforms.uChroma.value = feat.chroma;
      this.palette = paletteOf(colors, this.options.seed);
      this.texture.needsUpdate = true;
      this.options.onPalette?.(this.palette);
      this.pictureName = name;
      this.options.onPicture?.(name);
    };
    image.src = url;
  }

  /** Resets interactive choreography state on song retry or practice loop restart. */
  resetChoreography(): void {
    this.flow = (this.options.seed % 1000) / 10;
    this.ribFlow = this.flow;
    this.ribDirection = 1;
    this.openL = 1;
    this.openR = 1;
    this.closing = 0;
    this.repriseMix = 0;
    this.firstHitHand = 0;
    this.lastPerf = NaN;
    const u = this.material.uniforms;
    u.uMarks.value = u.uEchoes.value = this.blankMarks;
    u.uPerformance.value.set(0, 0, 0, 0);
    u.uPhrase.value.set(0, 1, 1, 0);
    u.uPhraseMeta.value.set(0, 0, 0, 0);
  }

  dispose(): void {
    this.disposed = true;
    this.texture.dispose();
    this.material.dispose();
    this.geometry.dispose();
  }
}
