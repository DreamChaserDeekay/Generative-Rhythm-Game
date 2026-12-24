import * as THREE from 'three';
import { jacketFeatures, jacketMotionRisk, jacketPale, materialOf, materials, packedPois, type JacketFeatures, type StageMaterial } from '../stage/jacketForm';
import { clamp, gradeMatrix, mix, smoothstep, srgbToLinear, turnMatrix } from '../stage/frameMath';
import { JACKET_ART, packPrint, packShots, PRINT_FLOATS, SHOT_FLOATS, type PrintView } from '../stage/jacketArt';
import { packWings, WING_ART, type WingState } from './wingArt';
import { backdropBrightness, backdropRoll } from '../stage/backdrop';
import { filterSat } from '../stage/layers';
import { cssColor, paletteOf, seededPalette, type Palette, type Rgb } from '../stage/palette';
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

/** What a scene's picture is drawn with, from the show's light and shade: about 1 in a verse once the play is warm. */
export function sceneLight(s: Pick<StageState, 'glow' | 'dim'>): number {
  return (0.42 + 0.95 * s.glow) * (1 - clamp(s.dim, 0, 1));
}

/**
 * How much of FEVER's own light the backdrop has: all of it in a verse or a chorus, less where the show goes dark
 * with the song. It goes by the square, as the light of the picture under it does (near enough).
 */
export function feverLight(s: Pick<StageState, 'glow' | 'dim' | 'fever'>): number {
  return s.fever * Math.min(1, sceneLight(s)) ** 2;
}

/** Four vec4s per scene (uScene): the one in view, then the one it is coming from. */
export const SCENE_FLOATS = 16;

/** What a scene's shapes depend on besides its variant. */
export interface SceneView {
  flow: number;
  ribFlow: number;
  pulse: number;
  fever: number;
  /** 배경 밝기 as the shader has it (backdropBrightness). */
  bright: number;
  /** The scroll speed's share in the ribs' pace. */
  speed: number;
  reduced: boolean;
  /** jacketForm's materials, by index. */
  material: number;
  /** How far a cover that flickers in motion holds its scenes back (jacketMotionRisk: 0..1). */
  risk: number;
  jacket: Readonly<JacketFeatures>;
  colors: Readonly<Palette>;
}

const WHITE: Rgb = [1, 1, 1];
// The drift's wells of light: what a colourless jacket's are drawn to, then those of Jazz (brass) and Classical (water).
const SILVER: Rgb = [0.72, 0.78, 0.86];
const SLATE: Rgb = [0.55, 0.62, 0.72];
const AMBER: Rgb = [1, 0.70, 0.36];
const EMBER: Rgb = [0.82, 0.42, 0.24];
const WATER: Rgb = [0.78, 0.88, 1];
/** `from` toward `to` by `share`, times `gain`, into three floats of `out`. */
function tinted(out: Float32Array, at: number, from: Rgb, to: Rgb, share: number, gain: number): void {
  for (let i = 0; i < 3; i++) out[at + i] = mix(from[i], to[i], share) * gain;
}

/** `from` toward `to` by `share` as light, times `gain`. */
function lit(out: THREE.Vector3 | THREE.Vector4, from: Rgb, to: Rgb, share: number, gain: number): void {
  out.x = srgbToLinear(mix(from[0], to[0], share)) * gain;
  out.y = srgbToLinear(mix(from[1], to[1], share)) * gain;
  out.z = srgbToLinear(mix(from[2], to[2], share)) * gain;
}

/** How far the tunnel's wall is lifted beside the lanes (the print's ink curve of jacketArt, further): none of it on a bright backdrop, for a cover that flickers in motion or under 번쩍임 줄이기. */
const TUNNEL_LIFT = 1.8;
/** How much brighter the picture is on a beat, and the most a beat a note was hit on counts for: 번쩍임 줄이기 and a pale cover have the hit's part left out. */
const BEAT_LIGHT = 0.2;
const BEAT_LIGHT_REDUCED = 0.14;
const BEAT_MOST = 1.5;

/** A tunnel's or a ring's pace: a faster scroll brings it on, a bright backdrop holds it back (WCAG 2.3.1). */
const paced = (speed: number, most: number, high: number) => mix(mix(1, most, clamp((speed - 1) / 0.85, 0, 1)), 1, high);

/** All of a scene (show.ts BACKDROPS, by index) that is the same at every pixel of a frame, into the four vec4s from `at`. */
export function packScene(out: Float32Array, at: number, scene: number, variant: number, v: Readonly<SceneView>): void {
  const { flow, jacket, colors, pulse, fever } = v;
  const high = smoothstep(0.72, 1, v.bright);
  const reduced = v.reduced ? 1 : 0;
  const straight = jacket.anisotropy;
  out.fill(0, at, at + SCENE_FLOATS);
  if (scene === 1) {
    // Contours around the lane: a corner's angle, the two turns, the two radii and their colour.
    const n = (jacket.symmetry > 0.72 ? 8 : 6) + 2 * (variant % 2);
    const spin = variant % 2 < 0.5 ? 1 : -1;
    const breath = 0.010 * pulse * (1 - reduced) * (1 - high);
    out[at] = 2 * Math.PI / n;
    out[at + 1] = jacket.angle * 0.5 + flow * 0.06 * spin;
    out[at + 2] = jacket.angle * 0.5 - flow * 0.045 * spin + Math.PI / n;
    out[at + 3] = 0.34 + breath;
    out[at + 7] = 0.47 - breath * 0.7;
    tinted(out, at + 4, colors.accent, WHITE, 0.36,
      0.20 * mix(0.78, 1.12, straight) * (1 - 0.62 * high) * (1 - 0.55 * reduced) * (0.58 + 0.42 * pulse + 0.25 * fever));
  } else if (scene === 2) {
    // Blend variant with jacket geometry: highly straight covers favor crisp octagon/diamond; curved favor circular/hex
    const kind = variant % 3;
    const sides = kind < 0.5 ? (straight > 0.68 ? 8 : 0) : kind < 1.5 ? (jacket.symmetry > 0.76 ? 8 : 6) : 4;
    const seg = 2 * Math.PI / (sides || 6);
    out[at] = seg;
    out[at + 1] = jacket.angle * 0.35 + flow * 0.028;
    out[at + 2] = sides ? Math.cos(seg * 0.5) : 0;
    // WCAG 2.3.1 safety: the wall keeps a constant scroll (0.22 / 0.12) and its LOD floor, whatever the scroll speed,
    // and a cover that flickers in motion is held back as a bright backdrop is
    const held = Math.max(high, v.risk);
    out[at + 3] = flow * mix(0.22, 0.12, held);
    out[at + 7] = 2.1 + 2.8 * held + 1.1 * reduced;
    out[at + 11] = v.ribFlow * mix(3.2, 1.6, high) * paced(v.speed, 1.22, high);
    // Boosted low/default-brightness rib clarity (bright at b=0.35, safely damped as high -> 1.0 for WCAG)
    const beat = Math.min(pulse, mix(1.3, 0.85, Math.max(high, reduced)));
    const clear = mix(1.22, 0.24, high) * (1 - 0.72 * reduced);
    tinted(out, at + 4, colors.accent, WHITE, 0.36, 0.94 * clear * (0.72 + 0.45 * beat + 0.25 * fever));
    tinted(out, at + 8, colors.main, WHITE, 0.55, (v.material === 6 ? 0.92 : 0.78) * clear * (0.75 + 0.40 * beat));
    tinted(out, at + 12, colors.main, WHITE, 0.45, 0.42 + 0.52 * beat);
    // The wall's own light, toward the sides: a chorus's picture is no darker than the verse's before it.
    out[at + 15] = TUNNEL_LIFT * (1 - held) * (1 - reduced);
  } else if (scene === 0) {
    // The field tilted gently by the cover's dominant orientation, and two wells of its colours round its bright centroid.
    // (the flow already has the profile's pace in it, so a profile that changes mid-track moves nothing)
    out[at] = 0.16 * Math.sin(jacket.angle) * (0.4 + 0.6 * straight);
    out[at + 1] = flow;
    out[at + 2] = 4.6 + 0.8 * high + 0.8 * reduced;
    // City Pop horizon glow along the lower skyline
    out[at + 3] = v.material === 3 ? 0.24 : 0;
    const x = (jacket.x - 0.5) * 0.55, y = (jacket.y - 0.5) * 0.30;
    out[at + 4] = x + 0.75 * Math.sin(flow * 0.09 + 1);
    out[at + 5] = y + 0.38 * Math.cos(flow * 0.11);
    out[at + 6] = -0.6 * x + 0.75 * Math.sin(flow * 0.07 + 3);
    out[at + 7] = -0.6 * y + 0.38 * Math.cos(flow * 0.06 + 2);
    const grey = smoothstep(0.18, 0.06, jacket.chroma) * 0.55;
    const brass = v.material === 1;
    const near = brass ? AMBER : WATER;
    const nearShare = brass ? 0.40 : v.material === 0 ? 0.24 : 0;
    for (let i = 0; i < 3; i++) {
      out[at + 8 + i] = mix(mix(colors.main[i], SILVER[i], grey), near[i], nearShare) * 0.20;
      out[at + 12 + i] = mix(mix(colors.second[i], SLATE[i], grey), EMBER[i], brass ? 0.32 : 0) * 0.18;
    }
  }
}

/**
 * Linear-HDR integrated backdrop fragment shader (GLSL 300 es via RawShaderMaterial glslVersion: THREE.GLSL3).
 * Whatever is the same at every pixel of a frame is worked out once in StageBackdropPass.render, not here.
 */
export const INTEGRATED_BACKDROP_FRAGMENT = `precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uTex;
uniform vec3 uColA;
uniform vec3 uColC;
uniform float uAspect;
uniform float uBright;
uniform int uSceneA;
uniform int uSceneB;
uniform float uMix;
uniform vec4 uScene[8];    // packScene: the scene in view, then the one it is coming from
uniform vec2 uCenter;
uniform mat2 uTurn;        // the screen round uCenter onto the scenes: the lane's lean and the zoom
uniform mat3 uGrade;       // saturation, hue turn and energy of the picture
uniform mat3 uGlowGrade;   // hue turn and energy of what shines
uniform float uGlowLight;
uniform vec3 uFeverLight;
uniform vec4 uRing;        // colour as light, phase
uniform float uBurstLight;
uniform vec3 uBurstColor;
uniform vec2 uBurstFront;  // radius of the first and the second crest
uniform vec3 uFlashLight;
uniform float uShockRadius;
uniform float uShockAmp;
uniform float uWingBright;

const float PI = 3.14159265;


// Analytical 1px-sharp native-resolution line mask via screen-space derivatives
float aaLine(float d, float halfWidth) {
  float w = max(fwidth(d), 0.0012);
  return 1.0 - smoothstep(halfWidth - w, halfWidth + w, abs(d));
}

// Analytical regular N-gon perimeter SDF (concentric geometric frames, zero radial center spokes)
float sdPolygon(vec2 p, float seg, float radius, float rot) {
  float a = atan(p.y, p.x) + rot;
  float d = cos(floor(0.5 + a / seg) * seg - a) * length(p);
  return d - radius;
}

vec3 srgbToLinear(vec3 c) {
  c = max(c, vec3(0.0));
  vec3 lo = c / 12.92;
  vec3 hi = pow((c + 0.055) / 1.055, vec3(2.4));
  return mix(lo, hi, step(vec3(0.04045), c));
}

vec3 pic(vec2 uv, float lod) {
  return textureLod(uTex, uv, lod).rgb;
}

${JACKET_ART}
${WING_ART}

// ── Scene 0: DRIFT — Lyrical / Atmospheric MV shaped by jacket geometry & genre visual world
vec3 drift(vec2 p, int at) {
  vec4 field = uScene[at], wells = uScene[at + 1];
  float t = field.y;
  // Deep velvety album-cover atmospheric field
  vec2 q = vec2(p.x + p.y * field.x, p.y) * 0.26;
  q += 0.12 * vec2(sin(q.y * 2.1 + t * 0.16), cos(q.x * 1.9 - t * 0.13));
  vec3 c = pic(q + 0.5 + vec2(t * 0.005, 0.0), field.z) * 0.84;
  if (field.w > 0.0) {
    float skyline = (p.y + 0.16) * 5.2;
    c += mix(uColC, vec3(1.0, 0.44, 0.80), 0.45) * (field.w * exp(-skyline * skyline));
  }
  vec2 a = p - wells.xy, b = p - wells.zw;
  c += uScene[at + 2].rgb * exp(-2.2 * dot(a, a));
  c += uScene[at + 3].rgb * exp(-2.5 * dot(b, b));
  return c;
}

// Only the complete polygons around the lane remain over the panorama.
vec3 chorusOutline(vec2 p, int at) {
  vec4 shape = uScene[at], color = uScene[at + 1];
  // Crisp native-resolution concentric geometric polygons (perimeter outlines only; ZERO radial center spokes)
  float dPoly1 = sdPolygon(p, shape.x, shape.w, shape.y);
  float dPoly2 = sdPolygon(p, shape.x, color.w, shape.z);
  return color.rgb * (aaLine(dPoly1, 0.0026) * 0.95 + aaLine(dPoly2, 0.0024) * 0.85);
}

// ── Scene 2: TUNNEL — Flow.D Cybernetic Tunnel shaped by jacket anisotropy/symmetry & genre world
vec3 tunnel(vec2 p, int at, out vec3 emissive) {
  vec4 wall = uScene[at], ribs = uScene[at + 1], nodes = uScene[at + 2];
  float a = atan(p.y, p.x);
  float rEuclid = max(length(p), 1e-3);
  float seg = wall.x;
  float k = mod(a + wall.y, seg) - seg * 0.5;
  // (wall.z: 0 for a round tunnel)
  float rPoly = wall.z > 0.0 ? max(rEuclid * cos(k) / wall.z, 1e-3) : rEuclid;
  // razor-sharp 1080p Flow.D circular/hexagonal/octagonal/diamond ribs use perspective log(rPoly) spacing spanning both outer wings.
  float depth = 0.3 / rEuclid;
  vec3 c = pic(vec2(a / PI, depth * 0.35 + wall.w), ribs.w + 1.6 * log2(1.0 + depth));
  float fog = smoothstep(0.04, 0.56, rEuclid);
  c *= fog;
  c += c * (1.0 - min(c, 1.0)) * (uScene[at + 3].w * smoothstep(0.12, 0.40, abs(vUv.x - uCenter.x)));

  // Perspective log(rPoly) rib spacing: guarantees 4-6 crisp advancing wireframe ribs across BOTH left & right wings (rPoly 0.14..1.72)
  float logR = -log(max(rPoly, 0.04));
  float ringMask = smoothstep(0.08, 0.22, rPoly) * smoothstep(1.78, 1.08, rPoly);
  float ribSin = sin((logR * 12.6 - nodes.w) * 0.5);
  float ribAA = min(0.095, max(fwidth(ribSin) * 1.55, 0.026));
  float sharpRib = (1.0 - smoothstep(0.0, ribAA, abs(ribSin))) * ringMask;

  // Crisp corner/orbital node glints riding on each rib vertex (strictly clipped to rib intersections; zero spokes)
  float corner = (abs(k) - seg * 0.5) * 24.0;
  emissive = (ribs.rgb + nodes.rgb * exp(-corner * corner)) * (sharpRib * fog) + uScene[at + 3].rgb * exp(-rEuclid * 8.5);
  return c;
}

vec3 sceneSample(int s, vec2 p, int at, vec3 art, vec3 glow, out vec3 emissive) {
  emissive = vec3(0.0);
  vec3 color;
  if (s == 1 || s == 3) {
    color = art;
    emissive = glow;
    if (s == 1) emissive += chorusOutline(p, at);
  } else if (s == 2) color = tunnel(p, at, emissive);
  else color = drift(p, at);
  return color;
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
  vec2 p = uTurn * (uv - uCenter);

  // Both sides of a scene change share the same full-screen camera.
  vec3 art = vec3(0.0), glow = vec3(0.0);
  if (uSceneB == 1 || uSceneB == 3 || (uMix < 0.999 && (uSceneA == 1 || uSceneA == 3))) {
    art = jacketDirectorView(glow);
  }
  vec3 em = vec3(0.0);
  vec3 c = sceneSample(uSceneB, p, 0, art, glow, em);
  if (uMix < 0.999) {
    vec3 emA = vec3(0.0);
    vec3 cA = sceneSample(uSceneA, p, 4, art, glow, emA);
    c = mix(cA, c, uMix);
    em = mix(emA, em, uMix);
  }
  c = uGrade * c;

  // Soft shoulder on the base picture so bright jackets never glare under falling notes
  c /= 1.0 + 0.70 * max(c.r, max(c.g, c.b));

  // Edge shade and lane-flank contrast channel (keeps center track readable >= 7:1, pushes detail to wings)
  vec2 e = vUv - 0.5;
  float aside = abs(vUv.x - uCenter.x);
  float sideLift = 0.55 + 0.45 * smoothstep(0.16, 0.46, aside);
  vec3 linear = srgbToLinear(c * ((1.0 - 0.85 * dot(e, e)) * sideLift)) * uBright;
  if (em.r + em.g + em.b > 0.0) {
    linear += srgbToLinear(uGlowGrade * em * (0.65 + 0.35 * sideLift)) * uGlowLight;
  }

  // FEVER raises the side lighting without drawing vertical bars.
  linear += uFeverLight * smoothstep(0.14, 0.48, aside);

  // Ambient velocity-synced thin concentric rings across non-tunnel scenes (suppressed for serene classical/jazz)
  if (uRing.r + uRing.g + uRing.b > 0.0) {
    float rAmb = max(length(p), 0.06);
    float ambSin = sin((0.32 / rAmb * 6.4 - uRing.w) * 0.5);
    float ambRing = 1.0 - smoothstep(0.0, max(fwidth(ambSin) * 1.7, 0.055), abs(ambSin));
    float ambMask = smoothstep(0.14, 0.32, rAmb) * smoothstep(0.88, 0.38, rAmb);
    linear += uRing.rgb * (ambRing * ambMask);
  }

  // Drop burst: crisp concentric expanding shockwave ring crest (zero radial sunburst/spoke rays)
  if (uBurstLight > 0.001) {
    float r = length(p);
    float first = (r - uBurstFront.x) * 11.0, second = (r - uBurstFront.y) * 13.0;
    float crest = exp(-first * first) * smoothstep(0.08, 0.26, r);
    float secondCrest = exp(-second * second) * smoothstep(0.08, 0.24, r) * 0.44;
    linear += uBurstColor * (uBurstLight * ((crest + secondCrest) * 0.92 + 0.48 * shockRing));
  }

  // Behind-lane drop flash: lights up the entire stage behind the track and blooms softly around rails
  linear += uFlashLight;

  // The side lighting begins 0.16 from the screen's middle.
  float wing = smoothstep(0.16, 0.45, abs(e.x));
  if (wing > 0.0) linear += srgbToLinear(wingLight(vUv) * wing) * uWingBright;
  outColor = vec4(max(linear, vec3(0.0)), 1.0);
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
  private readonly cuts = new Float32Array(SHOT_FLOATS);
  private readonly print: PrintView;
  private readonly sceneView: SceneView;
  private readonly wings: WingState = {
    material: 0, openL: 1, openR: 1, closing: 0, hand: 0, attack: 0, voice: 0, active: 0, stem: 0, bright: 1, reduced: false,
  };
  private lastPerf = NaN;
  private centerX = 0.5;
  private centerY = 0.9;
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
    const { main, accent } = this.palette;
    const bright = backdropBrightness(options.brightness);
    const { reducedFlash: reduced } = options;
    this.print = { aspect: 16 / 9, roll: 0, pulse: 0, bright, pois: packedPois(), angle: 0, risk: 0, pale: 0, reduced, still: !!options.still };
    this.sceneView = {
      flow: this.flow, ribFlow: this.ribFlow, pulse: 0, fever: 0, bright, speed: 1, reduced, material: 0, risk: 0, jacket: this.jacketFeat, colors: this.palette,
    };
    this.material = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: BACKDROP_VERTEX,
      fragmentShader: INTEGRATED_BACKDROP_FRAGMENT,
      uniforms: {
        uTex: { value: this.texture },
        uPrint: { value: new Float32Array(PRINT_FLOATS) },
        uScene: { value: new Float32Array(2 * SCENE_FLOATS) },
        uColA: { value: new THREE.Vector3(main[0], main[1], main[2]) },
        uColC: { value: new THREE.Vector3(accent[0], accent[1], accent[2]) },
        uAspect: { value: 16 / 9 },
        uBright: { value: bright },
        uSceneA: { value: 0 },
        uSceneB: { value: 0 },
        uMix: { value: 1 },
        uCenter: { value: new THREE.Vector2(this.centerX, this.centerY) },
        uTurn: { value: new Float32Array(4) },
        uGrade: { value: new Float32Array(9) },
        uGlowGrade: { value: new Float32Array(9) },
        uGlowLight: { value: 1 },
        uFeverLight: { value: new THREE.Vector3() },
        uRing: { value: new THREE.Vector4() },
        uBurstLight: { value: 0 },
        uBurstColor: { value: new THREE.Vector3() },
        uBurstFront: { value: new THREE.Vector2() },
        uFlashLight: { value: new THREE.Vector3() },
        uShockRadius: { value: 0 },
        uShockAmp: { value: 0 },
        uWingBright: { value: 1 },
        uWingLight: { value: new Float32Array(4) },
        uWingA: { value: new Float32Array(3) },
        uWingB: { value: new Float32Array(3) },
        uPhrase: { value: new THREE.Vector2() },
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
      if (options.coverUrl) this.loadPicture(options.coverUrl, 'jacket', done);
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
    u.uColC.value.set(accent[0], accent[1], accent[2]);
    u.uAspect.value = Math.max(0.1, aspect);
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

    const reduced = this.options.reducedFlash;
    const pulse = this.options.still ? 0 : s.pulse;
    const bright = backdropBrightness(this.options.brightness);
    const dim = clamp(s.dim, 0, 1);
    const fever = feverLight(s);
    const high = smoothstep(0.72, 1, bright);
    const stem = finale?.dominantStem;
    const struck = trace?.lastStem;
    const wings = this.wings;
    wings.material = this.materialIndex;
    wings.openL = this.openL;
    wings.openR = this.openR;
    wings.closing = this.closing;
    wings.hand = trace?.lastHand ?? 0;
    wings.attack = struck === 'drums' || struck === 'other' || struck === 'bass' ? attack : 0;
    wings.voice = (struck === 'vocals' ? attack : 0) + (trace && trace.holdUntil > (s.songMs ?? 0) ? 0.5 : 0);
    wings.active = activeSlots / 16;
    wings.stem = stem === 'bass' ? -1 : stem === 'drums' ? -0.5 : stem === 'vocals' ? 1 : stem === 'other' ? 0.5 : 0;
    wings.bright = bright;
    wings.reduced = reduced;
    packWings(u.uWingLight.value, u.uWingA.value, u.uWingB.value, main, second, wings);
    u.uWingBright.value = bright * (1 - dim);
    u.uPhrase.value.set(((finale?.seed ?? trace?.seed ?? this.options.seed) % 997) * 0.0063, this.repriseMix);

    const roll = backdropRoll(s.roll, s.spin);
    packShots(this.cuts, s.shot, !!this.options.still, reduced);
    this.print.aspect = u.uAspect.value;
    this.print.roll = roll;
    this.print.pulse = pulse;
    this.print.bright = bright;
    packPrint(u.uPrint.value, this.cuts, this.print);
    u.uCenter.value.set(this.centerX, this.centerY);
    // (the point read is turned by +roll, which shows the backdrop leaning with the lane)
    const beat = Math.min(pulse, reduced ? 1 : mix(BEAT_MOST, 1, this.print.pale));
    turnMatrix(u.uTurn.value, 0, roll, u.uAspect.value, 1 / (1 + 0.5 * s.zoom + 0.032 * beat));

    const from = BACKDROPS.indexOf(s.backdropFrom);
    const to = BACKDROPS.indexOf(s.backdrop);
    const speed = this.options.still ? 1 : reduced ? Math.min(clampedSpeed, 1) : clampedSpeed;
    const view = this.sceneView;
    view.flow = this.flow;
    view.ribFlow = this.ribFlow;
    view.pulse = pulse;
    view.fever = fever;
    view.bright = bright;
    view.speed = speed;
    view.material = wings.material;
    view.risk = this.print.risk;
    view.jacket = this.jacketFeat;
    view.colors = this.palette;
    // (a wide outro shot takes the whole stage)
    u.uSceneB.value = this.cuts[11] > 0.5 ? 3 : to;
    u.uSceneA.value = from;
    u.uMix.value = s.backdropMix;
    packScene(u.uScene.value, 0, u.uSceneB.value, s.backdropVariant, view);
    if (s.backdropMix < 0.999) packScene(u.uScene.value, SCENE_FLOATS, from, s.backdropFromVariant, view);

    // Monochrome jacket restraint: preserve crisp film-like luminance contrast with single accent hue.
    // Composite pass applies filterSat(s.sat); backdrop handles the inner quiet-scene share so both compose to s.sat
    const mono = smoothstep(0.18, 0.06, this.jacketFeat.chroma);
    const sat = Math.min(2, s.sat / Math.max(0.05, filterSat(s.sat))) * mix(1, 0.38, mono);
    const hue = (s.hue * Math.PI) / 180;
    gradeMatrix(u.uGrade.value, sat, hue, sceneLight(s) * (1 + mix(reduced ? BEAT_LIGHT_REDUCED : BEAT_LIGHT, BEAT_LIGHT_REDUCED, Math.max(high, this.print.pale)) * beat));
    gradeMatrix(u.uGlowGrade.value, 1, hue, (0.45 + 0.72 * s.glow) * (1 - dim));

    const hdr = Math.max(0.4, emissiveScale) * (reduced ? 0.5 : 1.0);
    u.uBright.value = bright;
    u.uGlowLight.value = (0.45 + 0.55 * bright) * hdr;
    const profile = profSpec.shaderIndex;
    lit(u.uFeverLight.value, accent, accent, 0, fever > 0.001 ? 0.035 * fever * mix(0.45, 1, smoothstep(0, 2, profile)) * hdr : 0);
    // The rings between the scenes' own light: none in a tunnel, nor for serene classical / jazz.
    const isTunnel = mix(from === 2 ? 1 : 0, to === 2 ? 1 : 0, s.backdropMix);
    const ringed = smoothstep(0.6, 2.1, profile);
    lit(u.uRing.value, accent, main, 0.35, isTunnel < 0.98 && ringed > 0.01
      ? (0.20 + 0.24 * pulse + 0.22 * fever) * (1 - dim) * (1 - high) * (reduced ? 0 : 1) * ringed * (1 - isTunnel) * 0.58 * hdr : 0);
    u.uRing.value.w = this.ribFlow * mix(3.6, 2.0, high) * paced(speed, 1.30, high);
    const front = 0.14 + 1.65 * s.burst;
    u.uBurstLight.value = s.burstLight;
    u.uBurstFront.value.set(front, Math.max(0.08, front - 0.26));
    lit(u.uBurstColor.value, accent, WHITE, 0.48, hdr);
    const flash = clamp(s.flash, 0, 1);
    lit(u.uFlashLight.value, WHITE, accent, s.flashTone > 0.5 ? 0.55 : 0, flash > 0.001 ? flash * 1.15 * hdr : 0);
    const shock = shockwaveParams(s, reduced, this.options.still ?? false);
    u.uShockRadius.value = shock.radius;
    u.uShockAmp.value = shock.amp;

    const prevClip = renderer.localClippingEnabled;
    renderer.localClippingEnabled = false;
    renderer.render(this.scene, this.camera);
    renderer.localClippingEnabled = prevClip;
  }

  private loadPicture(url: string, name: string, done: () => void): void {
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
      const feat = jacketFeatures(colors, SWATCH_PX);
      this.jacketFeat = feat;
      this.print.pois = packedPois(colors, SWATCH_PX);
      this.print.angle = feat.angle;
      this.print.risk = jacketMotionRisk(feat);
      this.print.pale = jacketPale(colors);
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
  }

  dispose(): void {
    this.disposed = true;
    this.texture.dispose();
    this.material.dispose();
    this.geometry.dispose();
  }
}
