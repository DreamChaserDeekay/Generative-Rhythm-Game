import type { ShotState } from './sample';
import type { ShotCue } from './show';

/** Three vec4s per camera plus a transition. Reused by both renderers. */
export const SHOT_FLOATS = 28;

function packLens(data: Float32Array, offset: number, cue: Readonly<ShotCue>, progress: number): void {
  data[offset] = cue.mode;
  data[offset + 1] = cue.poiFrom;
  data[offset + 2] = cue.poiTo;
  data[offset + 3] = progress;
  data[offset + 4] = cue.zoomFrom;
  data[offset + 5] = cue.zoomTo;
  data[offset + 6] = cue.tiltX;
  data[offset + 7] = cue.tiltY;
  data[offset + 8] = cue.angleDeg * Math.PI / 180;
  data[offset + 9] = cue.grade;
  data[offset + 10] = cue.framing === 'build' ? 1 : 0;
  // Positive selects the wide outro in both renderers. Negative values
  // distinguish the two directions of a chorus move without extra uniforms.
  data[offset + 11] = cue.framing === 'outro' ? 1 : cue.framing === 'chorusIn' ? -1 : cue.framing === 'chorusOut' ? -2 : 0;
}

export function packShots(data: Float32Array, shot: ShotState, still: boolean, reduced: boolean): void {
  packLens(data, 0, shot.current, still ? 0.5 : shot.progress);
  packLens(data, 12, shot.previous, 1);
  data[24] = still ? 1 : shot.blend;
  data[25] = still || reduced ? 0 : shot.whipAmt;
  data[26] = shot.current.whipDirX;
  data[27] = shot.current.whipDirY;
}

/** Always project the entire viewport onto one print. The only screen-space
 * mask controls sharpness under the lane, never the UVs of the picture. */
export const JACKET_ART = `
uniform vec4 uPois[3];
uniform vec4 uCuts[7];
uniform vec4 uLens; // print angle, reduced flash, still motion, dense contrast
const vec3 PRINT_LUMA = vec3(0.2126, 0.7152, 0.0722);

vec2 subjectAt(float n) {
  vec4 pair = uPois[int(n) / 2];
  return mod(n, 2.0) < 0.5 ? pair.xy : pair.zw;
}

// A camera can briefly overshoot while panning. Do not expose mirrored
// repeats from the wrapping mode used by the tunnel and atmospheric scenes.
vec3 sampleCover(vec2 uv, float lod) {
  vec2 over = max(vec2(0.0), max(-uv, uv - 1.0));
  float fade = smoothstep(0.0, 0.14, length(over));
  vec2 bound = mix(vec2(0.001), vec2(0.075), fade);
  return pic(clamp(uv, bound, 1.0 - bound), lod + 3.8 * fade);
}

vec3 renderShot(vec2 pos, int offset, vec2 blur, float beat, float high, out vec3 hlEmit) {
  vec4 view = uCuts[offset];
  vec4 lens = uCuts[offset + 1];
  vec4 look = uCuts[offset + 2];
  int mode = int(view.x);
  float phase = smoothstep(0.0, 1.0, view.w);
  float reduced = uLens.y;
  float calm = max(reduced, uLens.z);
  float motion = (1.0 - 0.65 * calm) * (1.0 - 0.6 * high);
  float chorus = step(0.5, -look.w) * (1.0 - calm) * (1.0 - high);
  float tilt = (1.0 - phase * look.z) * motion;
  // Bank through level as the camera crosses the print. The lane stays fixed.
  float bank = clamp(look.x * 1.8, -0.22, 0.22) * (1.0 - 2.0 * phase);
  float angle = mix(look.x * tilt, bank, chorus);
  mat2 roll = mat2(cos(angle), sin(angle), -sin(angle), cos(angle));
  // The 1.30 wide endpoint fills the long axis. A larger multiplier crops
  // into it without stretching square prints on 16:9 or ultrawide screens.
  float fit = max(1.0, uAspect / 1.30);
  vec2 p = roll * pos / fit;
  float zoom = mix(lens.x, lens.y, phase);
  if (chorus > 0.0) {
    // Front-load travel after the downbeat, then settle before the next cut.
    float travel = phase * (2.0 - phase);
    float wide = max(1.38, lens.x * 0.83);
    float closeUp = clamp(lens.y * 1.18, 2.35, 2.95);
    float scale = mix(wide, closeUp, look.w < -1.5 ? 1.0 - travel : travel);
    zoom = mix(zoom, scale, chorus);
    zoom *= 1.0 + chorus * beat * (mode == 5 ? 0.026 : 0.060);
  }
  vec2 a = subjectAt(view.y), b = subjectAt(view.z);
  vec2 focus = mix(a, b, phase);
  vec2 axis = vec2(cos(uLens.x), -sin(uLens.x));
  float sweep = 0.0;

  if (mode == 1 || mode == 7) {
    p /= max(0.48, 1.0 + dot(p, lens.zw) * tilt);
  } else if (mode == 6) {
    p *= 1.0 - (0.14 + 0.04 * beat) * dot(p, p);
  } else if (mode == 5) {
    zoom *= 1.0 + 0.08 * beat;
  }

  // Frame the subject near a third so the lane does not cover the entire
  // feature. Both ends of the move use the same, continuous coordinate system.
  vec2 halfView = 0.5 * vec2(uAspect, 1.0) / (fit * zoom);
  vec2 pad = min(vec2(0.50), halfView + halfView.yx * abs(sin(angle)) + 0.004);
  float offsetX = min(view.y, view.z) >= 5.0 ? 0.0 : halfView.x * 0.59;
  vec2 start = a + vec2(a.x < 0.5 ? offsetX : -offsetX, 0.0);
  vec2 finish = b + vec2(b.x < 0.5 ? offsetX : -offsetX, 0.0);
  float track = mode == 2 ? mix(0.19, 0.81, phase) : phase;
  vec2 target = mix(clamp(start, pad, 1.0 - pad), clamp(finish, pad, 1.0 - pad), track);
  vec2 arc = vec2(cos(view.w * PI), sin(view.w * PI));
  if (mode == 3) target += arc * (0.044 * motion);
  // A short arc perpendicular to the pan. It vanishes at both shot endpoints.
  vec2 delta = b - a;
  target += vec2(-delta.y, delta.x) * (0.058 * chorus * arc.y / max(0.24, length(delta)));
  vec2 center = clamp(target, pad, 1.0 - pad);
  vec2 uv = center + p / zoom;
  if (mode == 3 || mode == 5) {
    float depth = dot(sampleCover(uv, 3.4), PRINT_LUMA) - 0.5;
    float amp = mode == 3 ? 0.032 : 0.058 * (1.0 - calm);
    // Keep the baseline short: large offsets would bend printed lettering.
    uv -= vec2(0.36 * arc.x, 0.48 * (arc.y - 0.5)) * (depth * amp * motion);
  } else if (mode == 8) {
    // The wave runs on shot time, so a seek lands on the same refraction.
    vec2 dir = vec2(0.8, 0.6);
    sweep = sin(dot(p, dir) * 3.2 - view.w * 2.0 * PI);
    uv += dir * sweep * (0.014 * motion);
  }

  float lane = 1.0 - smoothstep(0.10, 0.24, abs(vUv.x - uCenter.x));
  float lod = 0.62 + 2.0 * high + 1.2 * reduced + 0.75 * lane;
  // Filter repeated fine edges before moving them, not after composition.
  lod = max(lod, 5.65 * uLens.w);
  float light = 1.0;
  if (mode == 0 && look.w < 0.5) {
    float band = abs(dot((uv - focus) * zoom, axis));
    lod += 3.1 * smoothstep(0.14, 0.56, band) * (1.0 - look.z);
  } else if (mode == 2) {
    float spot = length((uv - focus) * zoom);
    lod += 3.0 * smoothstep(0.18, 0.62, spot);
    light = mix(1.0, 0.56, smoothstep(0.22, 0.68, spot));
  }

  vec3 ink = sampleCover(uv, lod);
  if (dot(blur, blur) > 0.00000001) {
    vec2 d = blur / zoom;
    ink = (ink * 4.0 + (sampleCover(uv + d, lod) + sampleCover(uv - d, lod)) * 2.0
      + sampleCover(uv + 2.0 * d, lod) + sampleCover(uv - 2.0 * d, lod)) * 0.1;
  }
  float l = dot(ink, PRINT_LUMA);
  vec3 col = (ink + 0.64 * ink * (1.0 - ink)) * light;
  if (mode == 7 && look.y > 0.01) {
    vec3 duo = mix(uColA * 0.22, uColC * 1.15, smoothstep(0.14, 0.86, l));
    col = mix(col, duo, look.y);
  }

  hlEmit = vec3(0.0);
  if (mode >= 4) {
    float hl = smoothstep(0.74, 0.96, l);
    if (mode == 6) {
      // A short horizontal bloom anchored to real highlights only.
      vec2 dx = vec2(0.017 / zoom, 0.0);
      vec3 neighbors = (sampleCover(uv - dx, lod + 1.6) + sampleCover(uv + dx, lod + 1.6)) * 0.5;
      hl += 0.28 * smoothstep(0.72, 0.94, dot(neighbors, PRINT_LUMA));
    }
    if (mode == 8) hl += 0.14 * pow(max(sweep, 0.0), 12.0) * l * motion;
    hlEmit = col * hl * (0.24 + 0.34 * beat) * (1.0 - 0.72 * high) * (1.0 - 0.75 * calm);
  }
  return col;
}

vec3 jacketDirectorView(out vec3 emission) {
  float high = max(uLens.w, smoothstep(0.72, 1.0, uBright));
  float calm = max(uLens.y, uLens.z);
  float beat = min(uPulse, 1.0) * (1.0 - calm) * (1.0 - high);
  float cr = cos(uRoll * (1.0 - calm));
  float sr = sin(uRoll * (1.0 - calm));
  vec2 pos = (vUv - 0.5) * vec2(uAspect, 1.0);
  pos = mat2(cr, sr, -sr, cr) * pos;

  float blend = uCuts[6].x;
  float whip = uCuts[6].y * (1.0 - high) * (1.0 - calm);
  vec2 dir = uCuts[6].zw;
  float dissolve = smoothstep(0.0, 1.0, blend);
  float weight = blend >= 0.999 ? 1.0 : mix(dissolve, smoothstep(0.42, 0.58, blend), whip);
  vec3 col = vec3(0.0);
  emission = vec3(0.0);
  // A settled shot has just one projection. The second runs only during a cut.
  for (int i = 0; i < 2; i++) {
    float share = i == 0 ? weight : 1.0 - weight;
    if (share > 0.000001) {
      vec3 glow;
      float push = i == 0 ? blend - 1.0 : blend;
      vec2 slide = dir * (push * 0.42 * whip * max(1.0, uAspect));
      col += renderShot(pos + slide, 3 * i, dir * (0.035 * whip), beat, high, glow) * share;
      emission += glow * share;
    }
    if (blend >= 0.999) break;
  }
  return col;
}
`;
