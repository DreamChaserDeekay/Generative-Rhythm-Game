import { context2d, paintCanvas, type PaintCanvas } from '../render/paintCanvas';
import { filterSat } from './layers';
import { cssColor, paletteOf, seededPalette, turnHue, type Palette } from './palette';
import type { StageState } from './sample';
import { BACKDROPS } from './show';

/**
 * The stage's backdrop: a moving picture behind the lane, made of the song's own jacket, in the scene the show
 * calls for (show.ts BackdropScene). Every song has its own (its jacket's picture and colours), and it moves
 * with the music: it flows at the pace the show sets, beats with the beat, dims for a breath before a drop,
 * leans a little with the lane. A drop throws light out of the lane's far end, along the lane's own lines
 * (the backdrop is drawn round that point, so the light sits with the lane however the camera has it).
 * A song with no jacket (or whose jacket fails to load) keeps its deterministic dark seeded-palette
 * gradient ('colors'). The turn is the graphics card's (uPicTurn: the picture is handed over as it is,
 * and each reading of it is turned), not a pass over the picture's pixels as the play starts.
 *
 *   drift    the jacket's colours as a soft field, flowing slowly, two slow lights in the song's colours
 *   kaleido  the jacket folded round the lane's far end, turning
 *   tunnel   the jacket as the walls of a tunnel the lane flies through, rings of light coming up it
 *   prism    the jacket in slanted panes of glass, sliding past each other, their colours apart on the beat
 *
 * Drawn with WebGL on a small canvas of its own, stretched over the screen (a backdrop is soft: it needs no
 * more than BACKDROP_PX across, and costs the graphics card a fraction of what the lane does). One program,
 * one picture, one triangle a frame. A browser without WebGL 2 has no backdrop (`ok` false): the jacket's
 * still field stays, as before. After a loss of the graphics the canvas sets itself up again when its context
 * is given back.
 *
 * It never costs the lane its frames. Where the frames come slowly (PaceWatch) it is drawn smaller and less often
 * (QUALITIES), and where its smallest is still too much it goes: the jacket's still field is the background again
 * for the rest of the play (`onOff`). The next play of this run of the app begins a step better than the last one
 * ended, not at its best again. Where the browser draws without a graphics card there is none at all (a second
 * picture drawn by the processor halves the lane's frames however small it is): `ok` is false from the start.
 */
export interface BackdropOptions {
  /** The jacket (null: stays on deterministic seeded-palette gradient). */
  coverUrl: string | null;
  /** The song's number: its colours where the jacket gives none, and where its backdrop starts. */
  seed: number;
  /** 배경 밝기 (0..1). */
  brightness: number;
  /** Told the song's colours once its jacket is read (and at once, from its number, before that). */
  onPalette?: (palette: Palette) => void;
  /** Told when it has had to go (the frames stayed slow at its smallest, or there is no graphics card): it draws no more. */
  onOff?: () => void;
  /**
   * Drawn whatever the frames' pace, and without a graphics card too (at its smallest there): for a look at it by
   * itself (the tests, a capture). A play never asks for this.
   */
  always?: boolean;
  /**
   * false: nothing over the backdrop takes the colour up or down (the page's filter on the stage: layers.ts
   * StageLayers' `look`), so the backdrop shows all of the look's colour itself. As it comes, the filter has its
   * share (filterSat) and the backdrop the rest.
   */
  stageFilter?: boolean;
}

/** The canvas is this many pixels across at most, and the jacket's picture this many a side. */
export const BACKDROP_PX = 1920;
const PICTURE_PX = 1024;
/** The palette is read off a copy of the jacket this small. */
const SWATCH_PX = 24;
/** How much of the lane's lean the backdrop takes. */
const LEAN_SHARE = 0.6;
/** How the backdrop is drawn, from its best down: how many pixels across at most, and every how many frames. */
export const QUALITIES = [
  { px: BACKDROP_PX, every: 1 },
  { px: 640, every: 2 },
  { px: 384, every: 3 },
] as const;
/** Frames this far apart (ms, on average) for this long (ms) take the backdrop down a step. */
const SLOW_GAP_MS = 28;
const SLOW_FOR_MS = 2000;
/** A renderer by one of these names draws without a graphics card. */
const SOFTWARE = /swiftshader|llvmpipe|software|basic render/i;

/**
 * Whether frames `gapMs` apart on average are too slow for the backdrop as it is drawn. `paceMs`: the shortest
 * gap between two frames the play has had, which is the screen's own pace (a screen of 30 pictures a second gives
 * no frame sooner than 33 ms: frames at its pace are not slow ones, and a smaller backdrop would not bring more).
 */
export function tooSlow(gapMs: number, paceMs = 0): boolean {
  return gapMs > Math.max(SLOW_GAP_MS, PACE_SHARE * paceMs);
}
/** Frames count as slow from this many times the screen's own pace. */
const PACE_SHARE = 1.5;
/** A gap shorter than this (ms) is two frames handed over together, not the screen's pace. */
const PACE_MIN_MS = 4;

/** The frames' pace as a play goes: their mean gap, the screen's own pace, and since when they have been slow. */
export class PaceWatch {
  private gap = 16;
  private pace = Infinity;
  private slowSince = NaN;

  /**
   * A frame `sinceMs` after the one before it, at `perfNow`. True once the frames have been too slow for
   * SLOW_FOR_MS: the backdrop is to step down (and the watch starts over for the step it is at then).
   */
  frame(sinceMs: number, perfNow: number): boolean {
    this.gap += (sinceMs - this.gap) * 0.05;
    if (sinceMs >= PACE_MIN_MS && sinceMs < this.pace) this.pace = sinceMs;
    if (!tooSlow(this.gap, Number.isFinite(this.pace) ? this.pace : 0)) this.slowSince = NaN;
    else if (Number.isNaN(this.slowSince)) this.slowSince = perfNow;
    else if (perfNow - this.slowSince >= SLOW_FOR_MS) {
      this.slowSince = NaN;
      return true;
    }
    return false;
  }

  /** The watch starts over (the backdrop is drawn another way from here). */
  again(): void {
    this.slowSince = NaN;
  }
}

/** Not drawn at all: one past the last of QUALITIES. */
const OFF = QUALITIES.length;
/** How the last backdrop of this run of the app was drawn as it ended (an index of QUALITIES, or OFF). */
let ended = 0;
/** For the tests: as a run of the app that has drawn no backdrop yet. */
export function forgetBackdropPace(): void {
  ended = 0;
}

const VERTEX = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

/** The backdrop's fragment shader (told for the tests: its turn is held to readAt, and readAt to the lane's). */
export const BACKDROP_FRAGMENT = `#version 300 es
precision highp float;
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

const float PI = 3.14159265;

float hash(float n) { return fract(sin(n * 127.1 + uSeed * 31.7) * 43758.5453); }
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx + uSeed * 13.7) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
float aaLine(float d, float halfWidth) {
  float w = max(fwidth(d), 0.0012);
  return 1.0 - smoothstep(halfWidth - w, halfWidth + w, abs(d));
}
float sdHex(vec2 p, float r) {
  const vec3 k = vec3(-0.866025404, 0.5, 0.577350269);
  p = abs(p);
  p -= 2.0 * min(dot(k.xy, p), 0.0) * k.xy;
  p -= vec2(clamp(p.x, -k.z * r, k.z * r), r);
  return length(p) * sign(p.y);
}
float sdPolygon(vec2 p, float sides, float radius, float rot) {
  float a = atan(p.y, p.x) + rot;
  float seg = 2.0 * PI / sides;
  float d = cos(floor(0.5 + a / seg) * seg - a) * length(p);
  return d - radius;
}
// a colour of the picture with its hue turned uPicTurn of the way round, as bright and as vivid as it was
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
// (all reads route through pic() for consistent hue turn and explicit LOD control)
vec3 pic(vec2 uv, float lod) { return turned(textureLod(uTex, uv, lod).rgb); }

vec3 drift(vec2 p, float t) {
  float hiBright = smoothstep(0.72, 1.0, uBright);
  vec2 q = p * 0.26;
  q += 0.12 * vec2(sin(q.y * 2.1 + t * 0.16), cos(q.x * 1.9 - t * 0.13));
  vec3 c = pic(q + 0.5 + vec2(t * 0.005, 0.0), 4.6 + 0.8 * hiBright) * 0.84;
  vec2 a = vec2(0.85 * sin(t * 0.09 + 1.0), 0.42 * cos(t * 0.11));
  vec2 b = vec2(0.85 * sin(t * 0.07 + 3.0), 0.42 * cos(t * 0.06 + 2.0));
  c += uColA * 0.20 * exp(-2.2 * dot(p - a, p - a));
  c += uColB * 0.18 * exp(-2.5 * dot(p - b, p - b));
  float wingMask = smoothstep(0.10, 0.58, abs(p.x));
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float ph = fi * 2.15 + uSeed * 6.283;
    float yRibbon = (fi - 1.0) * 0.24 + 0.15 * sin(p.x * (1.75 + 0.42 * fi) + t * (0.14 + 0.035 * fi) + ph);
    float d = p.y - yRibbon;
    c += mix(uColA, uColC, 0.52) * (exp(-abs(d) * (8.5 + 2.5 * fi)) * 0.14 + aaLine(d, 0.0020) * (0.20 + 0.30 * wingMask) * (1.0 - 0.55 * hiBright));
  }
  vec2 bp = p * 2.25 + vec2(t * 0.018, -t * 0.034);
  vec2 id = floor(bp);
  vec2 local = fract(bp) - 0.5;
  vec2 rnd = hash22(id);
  if (rnd.x > 0.46) {
    float hd = sdHex(local - (rnd - 0.5) * 0.42, mix(0.11, 0.22, rnd.y));
    float fill = (1.0 - smoothstep(-0.012, 0.014, hd)) * 0.18;
    float rim = aaLine(hd, 0.0065) * 0.42 * (1.0 - 0.55 * hiBright);
    c += mix(uColC, vec3(1.0), 0.35) * (fill + rim) * (0.45 + 0.55 * wingMask);
  }
  return c;
}

vec3 kaleido(vec2 p, float t, float v) {
  float n = 6.0 + 2.0 * mod(v, 2.0);
  float r = length(p);
  float spinDir = mod(v, 2.0) < 0.5 ? 1.0 : -1.0;
  float aRaw = atan(p.y, p.x);
  float a = aRaw + t * 0.036 * spinDir;
  float seg = PI / n;
  a = abs(mod(a, 2.0 * seg) - seg);
  vec2 q = r * vec2(cos(a), sin(a));
  q = q * (0.42 + 0.025 * sin(t * 0.20)) + vec2(0.37 + t * 0.010, 0.21 + t * 0.006);
  float hiBright = smoothstep(0.72, 1.0, uBright);
  vec3 c = pic(q, 2.0 + 2.0 * smoothstep(0.25, 1.45, r) + 2.4 * hiBright);
  float dPoly1 = sdPolygon(p, n, 0.34, t * 0.06 * spinDir);
  float dPoly2 = sdPolygon(p, n, 0.62, -t * 0.045 * spinDir + PI / n);
  float polyLine = aaLine(dPoly1, 0.0026) * 0.45 + aaLine(dPoly2, 0.0024) * 0.38;
  c += mix(uColC, vec3(1.0), 0.35) * polyLine * (1.0 - 0.6 * hiBright);
  c *= 0.55 + 0.45 * smoothstep(0.0, 0.24, r);
  return c;
}

vec3 tunnel(vec2 p, float t, float v) {
  float kind = mod(v, 3.0);
  float sides = kind < 0.5 ? 0.0 : (kind < 1.5 ? 6.0 : 4.0);
  float a = atan(p.y, p.x);
  float rEuclid = max(length(p), 1e-3);
  float rPoly = rEuclid;
  if (sides > 0.5) {
    float seg = 2.0 * PI / sides;
    float k = mod(a + t * 0.028, seg) - seg * 0.5;
    rPoly = max(rEuclid * cos(k) / cos(seg * 0.5), 1e-3);
  }
  float depth = 0.3 / rEuclid;
  float polyDepth = 0.3 / rPoly;
  // WCAG 2.3.1 safety margin: constant develop scroll cadence (0.22 / 0.12) & uniform Euclidean mip LOD
  float hiBright = smoothstep(0.72, 1.0, uBright);
  vec2 uv = vec2(a / PI, depth * 0.35 + t * mix(0.22, 0.12, hiBright));
  vec3 c = pic(uv, 3.25 + 1.6 * log2(1.0 + depth) + 2.2 * hiBright);
  float fog = smoothstep(0.04, 0.56, rEuclid);
  c *= fog;
  // Crisp native 1080p polygonal architectural wireframe ribs coming up the tunnel
  float ringPhase = polyDepth * 7.0 - t * mix(4.0, 2.0, hiBright);
  float ringMask = smoothstep(0.08, 0.25, rPoly) * smoothstep(0.96, 0.42, rPoly);
  float ribSin = sin(ringPhase * 0.5);
  float ribLine = (1.0 - smoothstep(0.0, min(0.11, max(fwidth(ribSin) * 1.35, 0.028)), abs(ribSin))) * ringMask * mix(1.0, 0.18, hiBright);
  c += mix(uColC, vec3(1.0), 0.24) * ribLine * 0.38 * fog * (0.58 + 0.60 * uPulse);
  c += mix(uColA, vec3(1.0), 0.45) * exp(-rEuclid * 8.5) * (0.4 + 0.6 * uPulse);
  return c;
}

vec3 prism(vec2 p, float t, float v) {
  float hiBright = smoothstep(0.72, 1.0, uBright);
  float slant1 = mod(v, 2.0) < 0.5 ? 0.42 : -0.42;
  float slant2 = -slant1 * 1.55;
  float x1 = p.x + p.y * slant1;
  float id1 = floor(x1 / 0.28);
  float f1 = fract(x1 / 0.28);
  float x2 = p.y * 0.82 + p.x * slant2;
  float id2 = floor(x2 / 0.48);
  float f2 = fract(x2 / 0.48);
  float h = hash(id1 * 1.37 + id2 * 19.13);
  float h2 = hash(id1 * 7.11 - id2 * 5.31);
  float dir = mod(id1 + id2, 2.0) < 0.5 ? 1.0 : -1.0;
  vec2 uv = vec2(p.x * 0.44 + 0.5, p.y * 0.44 + 0.5) + vec2((h - 0.5) * 0.42, (h2 - 0.5) * 0.36) + vec2(0.0, dir * t * mix(0.013, 0.006, hiBright) * (0.55 + 0.65 * h));
  float pLod = 1.65 + 2.15 * hiBright;
  float dEdge1 = min(f1, 1.0 - f1);
  float dEdge2 = min(f2, 1.0 - f2);
  float bevel = min(1.0, aaLine(dEdge1, 0.009) + aaLine(dEdge2, 0.0065) * 0.72);
  float edgeFade = smoothstep(0.0, 0.032, dEdge1) * smoothstep(0.0, 0.026, dEdge2);
  float split = (0.0018 + 0.0055 * uPulse) * (0.35 + 0.65 * (1.0 - edgeFade));
  vec3 c = vec3(pic(uv + vec2(split, 0.0), pLod).r, pic(uv, pLod).g, pic(uv - vec2(split, 0.0), pLod).b);
  c *= 0.62 + 0.38 * edgeFade;
  c *= 0.72 + 0.42 * h;
  c += mix(uColC, vec3(1.0), 0.42) * bevel * 0.34 * (1.0 - 0.58 * hiBright);
  return c;
}

vec3 scene(int s, vec2 p, float t, float v) {
  if (s == 1) return kaleido(p, t, v);
  if (s == 2) return tunnel(p, t, v);
  if (s == 3) return prism(p, t, v);
  return drift(p, t);
}

vec3 hueTurn(vec3 c, float a) {
  const vec3 k = vec3(0.57735);
  float ca = cos(a);
  float sa = sin(a);
  return c * ca + cross(k, c) * sa + k * dot(k, c) * (1.0 - ca);
}

void main() {
  // from the lane's far end, as wide as high; leaning with the lane, and a little closer on the beat
  vec2 p = (vUv - uCenter) * vec2(uAspect, 1.0);
  // (uRoll is clockwise on the screen, as the lane's: the picture is read turned the other way, which shows it
  // turned that way. A mat2 is given by its columns: this one is [cr -sr; sr cr], a turn of +uRoll with y up.)
  float cr = cos(uRoll);
  float sr = sin(uRoll);
  p = mat2(cr, sr, -sr, cr) * p;
  p /= 1.0 + 0.5 * uZoom + 0.035 * uPulse;
  vec3 c = scene(uSceneB, p, uFlow, uVariant);
  if (uMix < 0.999) c = mix(scene(uSceneA, p, uFlow, uVariantA), c, uMix);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, uSat);
  c = hueTurn(c, uHue);
  c *= (0.42 + 0.95 * uGlow) * (1.0 + 0.2 * uPulse) * (1.0 - uDim);
  // FEVER: streaks of light going up at the screen's sides
  if (uFever > 0.001) {
    float col = floor(vUv.x * 46.0);
    float h = hash(col + 11.0);
    float y = fract(vUv.y * (0.5 + 0.7 * h) - uFlow * (0.12 + 0.3 * h) + h * 7.0);
    float streak = smoothstep(0.82, 1.0, 1.0 - abs(fract(vUv.x * 46.0) - 0.5) * 2.0) * smoothstep(0.0, 0.25, y) * smoothstep(1.0, 0.55, y) * step(0.55, h);
    c += mix(uColC, vec3(1.0), 0.35) * streak * 0.5 * uFever * smoothstep(0.12, 0.42, abs(vUv.x - uCenter.x));
  }
  // a bright jacket does not glare: what is light is brought down, its colour kept
  c /= 1.0 + 0.7 * max(c.r, max(c.g, c.b));
  vec2 e = vUv - 0.5;
  c *= 1.0 - 0.9 * dot(e, e);
  // darker beside the lane, where the score and the gauge lie on it: the light is at the screen's sides
  c *= 0.55 + 0.45 * smoothstep(0.16, 0.46, abs(vUv.x - uCenter.x));
  // Drop burst: crisp concentric expanding ring crest (zero radial sunburst/spoke rays)
  if (uBurstLight > 0.001) {
    float r = length(p);
    float front = 0.14 + 1.65 * uBurst;
    float crest = exp(-pow((r - front) * 8.5, 2.0)) * smoothstep(0.08, 0.26, r);
    float secondCrest = exp(-pow((r - max(0.08, front - 0.26)) * 10.5, 2.0)) * smoothstep(0.08, 0.24, r) * 0.45;
    c += mix(uColC, vec3(1.0), 0.5) * uBurstLight * (0.95 * (crest + secondCrest));
  }
  c *= uBright;
  c += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
  outColor = vec4(max(c, 0.0), 1.0);
}`;

const UNIFORMS = ['uTex', 'uColA', 'uColB', 'uColC', 'uAspect', 'uFlow', 'uPulse', 'uGlow', 'uSat', 'uHue', 'uDim', 'uBright', 'uSceneA', 'uSceneB', 'uMix', 'uVariant', 'uVariantA', 'uCenter', 'uRoll', 'uZoom', 'uSeed', 'uFever', 'uBurst', 'uBurstLight', 'uPicTurn'] as const;
type Uniform = (typeof UNIFORMS)[number];

/** How bright the backdrop is for 배경 밝기: nothing at 0, all of it at 1, and more than its share between (a backdrop at a third reads as a third of the jacket's still field did). */
export function backdropBrightness(setting: number): number {
  return Math.min(1, Math.max(0, setting)) ** 0.4;
}

/**
 * How far the backdrop is turned (radians, clockwise on the screen as the lane's lean is: show.ts `roll`) for a
 * stage whose lane leans `roll` degrees, `spin` of them a spin's: a share of the lean, and the whole of a spin (a
 * turn is whole or it ends askew).
 */
export function backdropRoll(roll: number, spin: number): number {
  return (((roll - spin) * LEAN_SHARE + spin) * Math.PI) / 180;
}

/**
 * Where a point the picture is read at lies once the backdrop is turned `roll` (radians, clockwise on the screen):
 * the shader's own turn of its reading point, x to the right and y up. A point of the picture then shows turned
 * the other way round from this, which is clockwise: with the lane.
 */
export function readAt(x: number, y: number, roll: number): [number, number] {
  const c = Math.cos(roll);
  const s = Math.sin(roll);
  return [c * x - s * y, s * x + c * y];
}

/** The lane's far end is taken to be no further off the screen than this (shares of its width and height) either way. */
const CENTER_REACH = 1.5;

/** A picture for a song without a jacket: soft lights in its colours on a dark ground. */
function paintColors(picture: PaintCanvas, palette: Palette, seed: number): void {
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
    const c = cssColor(colors[i % 3]);
    light.addColorStop(0, c);
    light.addColorStop(1, 'rgba(0,0,0,0)');
    g.globalAlpha = 0.35 + 0.4 * random();
    g.fillStyle = light;
    g.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  g.globalAlpha = 1;
}

export class StageBackdrop {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private texture: WebGLTexture | null = null;
  private buffer: WebGLBuffer | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private readonly at = {} as Record<Uniform, WebGLUniformLocation | null>;
  /** The jacket (or the house picture) as the backdrop reads it (kept: it is handed to the graphics card again after a loss). */
  private readonly picture: PaintCanvas;
  private palette: Palette;
  private readonly options: BackdropOptions;
  private flow: number;
  private lastPerf = NaN;
  private centerX = 0.5;
  private centerY = 0.9;
  /** How far round the picture's colours are turned as it is drawn (0..1 of the wheel: a house picture's, by its song). */
  private pictureTurn = 0;
  private disposed = false;
  /** How it is drawn (an index of QUALITIES; OFF: no more), the frames since it was last drawn, and the frames' pace. */
  private quality = 0;
  private skipped = 0;
  private readonly watch = new PaceWatch();
  /** Whether the browser draws without a graphics card. */
  private software = false;
  private boxWidth = 0;
  private boxHeight = 0;

  constructor(options: BackdropOptions) {
    this.options = options;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'bg-stage';
    this.canvas.width = BACKDROP_PX;
    this.canvas.height = Math.round((BACKDROP_PX * 9) / 16);
    this.picture = paintCanvas();
    this.picture.width = PICTURE_PX;
    this.picture.height = PICTURE_PX;
    this.palette = seededPalette(options.seed);
    paintColors(this.picture, this.palette, options.seed);
    options.onPalette?.(this.palette);
    // (each song's backdrop starts somewhere of its own)
    this.flow = (options.seed % 1000) / 10;
    this.canvas.addEventListener('webglcontextlost', this.onLost);
    this.canvas.addEventListener('webglcontextrestored', this.onRestored);
    this.setUp();
    // which picture it is made of (data-picture): the song's colours until its jacket is read
    this.canvas.dataset.picture = 'colors';
    if (options.coverUrl) this.loadPicture(options.coverUrl, 0, 'jacket');
  }

  /** Whether there is a backdrop to draw (WebGL 2, its program built, and not one that has had to go). */
  get ok(): boolean {
    return this.gl !== null && this.program !== null && this.quality < OFF;
  }

  /** The song's colours (its picture's once that is read). */
  get colors(): Palette {
    return this.palette;
  }

  private readonly onLost = (e: Event): void => {
    e.preventDefault();
    this.gl = null;
    this.program = null;
    this.texture = null;
  };

  private readonly onRestored = (): void => {
    if (!this.disposed) this.setUp();
  };

  private setUp(): void {
    const gl = this.canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
    if (!gl) return;
    const compile = (type: number, source: string): WebGLShader | null => {
      const shader = gl.createShader(type);
      if (!shader) return null;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        console.warn(`stage backdrop: ${gl.getShaderInfoLog(shader) ?? 'shader failed'}`);
        gl.deleteShader(shader);
        return null;
      }
      return shader;
    };
    const vs = compile(gl.VERTEX_SHADER, VERTEX);
    const fs = compile(gl.FRAGMENT_SHADER, BACKDROP_FRAGMENT);
    const program = gl.createProgram();
    if (!vs || !fs || !program) return;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.bindAttribLocation(program, 0, 'aPos');
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.warn(`stage backdrop: ${gl.getProgramInfoLog(program) ?? 'program failed'}`);
      return;
    }
    for (const name of UNIFORMS) this.at[name] = gl.getUniformLocation(program, name);
    // one triangle over the whole canvas
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    this.buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.texture = gl.createTexture();
    this.gl = gl;
    this.program = program;
    // a step better than the last play's ended; none where the browser draws without a graphics card
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
    this.software = SOFTWARE.test(renderer);
    const { always } = this.options;
    if (this.quality < OFF) this.setQuality(this.software ? (always ? QUALITIES.length - 1 : OFF) : always ? 0 : Math.max(0, Math.min(QUALITIES.length - 1, ended - 1)));
    this.upload();
  }

  /** The picture handed to the graphics card (again when the jacket has loaded, and after a loss). */
  private upload(): void {
    const gl = this.gl;
    if (!gl || !this.texture) return;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.picture as TexImageSource);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT);
  }

  /**
   * The picture the backdrop is made of, read from `url` (the song's jacket). A jacket that fails to load
   * or cannot be read keeps the deterministic seeded-palette gradient ('colors').
   */
  private loadPicture(url: string, turn: number, name: string): void {
    const image = new Image();
    image.decoding = 'async';
    // (asked for as a picture the page may read: one from elsewhere that may not be is refused here, not drawn
    // and then refused the graphics card, which would leave the backdrop without a picture)
    image.crossOrigin = 'anonymous';
    image.onerror = () => {};
    image.onload = () => {
      if (this.disposed) return;
      if (image.naturalWidth === 0 || image.naturalHeight === 0) return;
      // the picture's middle square, and its colours off a small copy of it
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
        // (a picture the page may not read after all: keep seeded colors)
        return;
      }
      const g = context2d(this.picture);
      g.globalAlpha = 1;
      g.drawImage(image, sx, sy, side, side, 0, 0, PICTURE_PX, PICTURE_PX);
      // (the whole picture's colours are turned as it is drawn: uPicTurn. The few of the swatch here, for the song's colours.)
      this.pictureTurn = (((turn % 360) + 360) % 360) / 360;
      turnHue(colors, turn);
      this.palette = paletteOf(colors, this.options.seed);
      this.options.onPalette?.(this.palette);
      this.canvas.dataset.picture = name;
      this.upload();
    };
    image.src = url;
  }

  /** Where the lane's far end is on the screen (shares of its width and height, 0 left / top): what the backdrop is drawn round. */
  setCenter(x: number, y: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    // (told every frame as the camera moves: a far end thrown far off the screen, by a turn right round, stays within reach)
    this.centerX = Math.min(1 + CENTER_REACH, Math.max(-CENTER_REACH, x));
    this.centerY = 1 - Math.min(1 + CENTER_REACH, Math.max(-CENTER_REACH, y));
  }

  /** The canvas as large as its box needs (no more than its quality's pixels across), in the box's shape. */
  resize(cssWidth: number, cssHeight: number): void {
    if (!(cssWidth > 0) || !(cssHeight > 0)) return;
    this.boxWidth = cssWidth;
    this.boxHeight = cssHeight;
    if (this.quality >= OFF) return;
    const width = Math.round(Math.min(QUALITIES[this.quality].px, cssWidth));
    const height = Math.max(1, Math.round((width * cssHeight) / cssWidth));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
      // (a canvas given a new size is empty: it is drawn on the very next frame, whatever its turn)
      this.skipped = Number.MAX_SAFE_INTEGER - 1;
    }
  }

  private setQuality(quality: number): void {
    const was = this.quality;
    this.quality = Math.min(OFF, Math.max(0, quality));
    this.canvas.dataset.quality = this.quality >= OFF ? 'off' : String(this.quality);
    this.watch.again();
    if (this.quality >= OFF) {
      // it goes: nothing more is drawn, and the jacket's still field shows in its place
      this.canvas.style.display = 'none';
      if (was < OFF) this.options.onOff?.();
    } else if (this.boxWidth > 0) this.resize(this.boxWidth, this.boxHeight);
  }

  /** Draws the backdrop as the stage has it; `moving`: whether the song goes on (it stands still with a pause). */
  draw(s: StageState, perfNow: number, moving: boolean): void {
    const gl = this.gl;
    if (!gl || !this.program || this.quality >= OFF) return;
    const since = Number.isNaN(this.lastPerf) ? 0 : Math.max(0, perfNow - this.lastPerf);
    const dt = Math.min(100, since);
    this.lastPerf = perfNow;
    if (moving) this.flow += (dt / 1000) * s.speed;
    // the frames' pace while the song goes on: slow for long enough, the backdrop steps down (and from its smallest, goes)
    if (!this.options.always && moving && since > 0 && since < 1000 && this.watch.frame(since, perfNow)) {
      this.setQuality(this.quality + 1);
      if (this.quality >= OFF) return;
    }
    // (drawn every so many frames: between them the picture last drawn stays)
    if (++this.skipped < QUALITIES[this.quality].every) return;
    this.skipped = 0;
    const at = this.at;
    const { main, second, accent } = this.palette;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(at.uTex, 0);
    gl.uniform3f(at.uColA, main[0], main[1], main[2]);
    gl.uniform3f(at.uColB, second[0], second[1], second[2]);
    gl.uniform3f(at.uColC, accent[0], accent[1], accent[2]);
    gl.uniform1f(at.uAspect, this.canvas.width / this.canvas.height);
    gl.uniform1f(at.uFlow, this.flow);
    gl.uniform1f(at.uPulse, s.pulse);
    gl.uniform1f(at.uGlow, s.glow);
    // (the stage's own filter takes the colour down too: the two together come to the look's)
    gl.uniform1f(at.uSat, Math.min(2, this.options.stageFilter === false ? s.sat : s.sat / Math.max(0.05, filterSat(s.sat))));
    gl.uniform1f(at.uHue, (s.hue * Math.PI) / 180);
    gl.uniform1f(at.uDim, Math.min(1, Math.max(0, s.dim)));
    gl.uniform1f(at.uBright, backdropBrightness(this.options.brightness));
    gl.uniform1i(at.uSceneA, BACKDROPS.indexOf(s.backdropFrom));
    gl.uniform1i(at.uSceneB, BACKDROPS.indexOf(s.backdrop));
    gl.uniform1f(at.uMix, s.backdropMix);
    gl.uniform1f(at.uVariant, s.backdropVariant);
    gl.uniform1f(at.uVariantA, s.backdropFromVariant);
    gl.uniform2f(at.uCenter, this.centerX, this.centerY);
    // (it leans a share of the lane's lean, and turns the whole of a spin with it: a turn is whole or it ends askew)
    gl.uniform1f(at.uRoll, backdropRoll(s.roll, s.spin));
    gl.uniform1f(at.uZoom, s.zoom);
    gl.uniform1f(at.uSeed, (this.options.seed % 997) / 997);
    gl.uniform1f(at.uFever, s.fever);
    gl.uniform1f(at.uBurst, s.burst);
    gl.uniform1f(at.uBurstLight, s.burstLight);
    gl.uniform1f(at.uPicTurn, this.pictureTurn);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose(): void {
    // (how it ended is where the next begins from: a graphics card's, in a play)
    if (!this.disposed && this.gl && !this.software && !this.options.always) ended = this.quality;
    this.disposed = true;
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    // the graphics card's share is given back at once, not when the page's memory is next swept
    this.gl?.getExtension('WEBGL_lose_context')?.loseContext();
    this.gl = null;
    this.program = null;
    this.canvas.remove();
  }
}
