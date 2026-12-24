import { smoothstep } from './frameMath';
import { lastAtOrBefore } from './structure';
import { eased, LEAN_RELEASE_MS, NEUTRAL, PUSH_RELEASE_MS, reachOf, TRACKS, type BackdropScene, type Hit, type Key, type ShotCue, type Show, type TrackName } from './show';

// (a move's ease is the show's own, which cuts moves short by it: handed on from here as before)
export { eased };

export interface ShotState {
  current: Readonly<ShotCue>;
  previous: Readonly<ShotCue>;
  /** How much of its time the shot has had, and how much of its move it has made (0..1). */
  progress: number;
  phase: number;
  blend: number;
  whipAmt: number;
}

const REST_SHOT: Readonly<ShotCue> = Object.freeze({
  t0: 0, t1: 0, mode: 0, poiFrom: 5, poiTo: 5, zoomFrom: 1.55, zoomTo: 1.55,
  tiltX: 0, tiltY: 0, angleDeg: 0, grade: 0, transMs: 0, whip: false, whipDirX: 1, whipDirY: 0,
});

/** How much of its move a shot has made `t` into the song: bar by bar where it goes with the bars (ShotCue.steps), else eased in and out. */
function shotPhase(cue: Readonly<ShotCue>, t: number, progress: number): number {
  const { steps, surge = 0 } = cue;
  if (!steps) return smoothstep(0, 1, progress);
  let i = steps.length - 1;
  while (i > 0 && steps[i].t > t) i--;
  const from = steps[i], to = steps[i + 1];
  if (!to) return from.at;
  const x = clamp01((t - from.t) / (to.t - from.t));
  // (off on the bar line and there by the middle of the bar, going on slowly from then on: never still, never back)
  return from.at + (to.at - from.at) * ((1 - surge) * x + surge * outCubic(Math.min(1, 2 * x)));
}

/** Reuse the state's two references and the immutable cues. Hold the outgoing
 * shot at its endpoint while dissolving, even after a backward seek. */
export function sampleShot(shots: readonly ShotCue[], t: number, out: ShotState): void {
  let lo = 0, hi = shots.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (shots[mid].t0 <= t) lo = mid + 1;
    else hi = mid;
  }
  const cur = shots[lo - 1] ?? REST_SHOT;
  const prev = shots[lo - 2];
  out.current = cur;
  out.previous = prev ?? cur;
  out.progress = cur.t1 > cur.t0 ? clamp01((t - cur.t0) / (cur.t1 - cur.t0)) : 0.5;
  out.phase = shotPhase(cur, t, out.progress);
  // A gap is a non-jacket scene. Its own backdrop crossfade handles the cut.
  out.blend = prev && prev.t1 === cur.t0 && cur.transMs > 0 ? clamp01((t - cur.t0) / Math.min(cur.transMs, cur.t1 - cur.t0)) : 1;
  out.whipAmt = cur.whip && out.blend < 1 ? Math.sin(out.blend * Math.PI) : 0;
}

/**
 * A show read at a song time: what the stage is to look like at that moment, from the show alone (no memory
 * of the moment before: a pause, a loop or a seek shows the same). The camera's numbers are in the show's
 * own units (see show.ts); the director scales and bounds them for the screen (director.ts).
 */
export interface StageState {
  shot: ShotState;
  phrase?: import('./phraseMemory').PhraseTrace;
  finale?: import('./phraseMemory').Motif;
  songMs?: number;
  sceneKind?: import('./structure').SceneKind | '';
  // ── the camera (about the judge line, which stays put)
  /** How much closer the view is (0 as set; + closer). */
  zoom: number;
  /** The lane's lean (degrees), without a spin's turn. */
  roll: number;
  /**
   * A spin's turn (degrees): whole turns, so whatever scales the lean leaves it alone (a turn scaled is not a
   * whole one: the lane would end askew and jump level).
   */
  spin: number;
  /** The part of `zoom` that is held (the scene's own, without the moment's hits). */
  zoomHeld: number;
  /** The camera down toward the lane (degrees). */
  pitch: number;
  /** The picture moved by a shake: shares of the screen's height. */
  shiftX: number;
  shiftY: number;
  // ── the look held
  sat: number;
  hue: number;
  vignette: number;
  letterbox: number;
  lines: number;
  dim: number;
  wash: number;
  speed: number;
  glow: number;
  // ── the moment's
  /** Light over the picture (0..1), and how much of it is the song's colour (0 white .. 1). */
  flash: number;
  flashTone: number;
  /** The burst out of the lane's far end: how far out it has run (0..1) and how bright it is (0: none). */
  burst: number;
  burstLight: number;
  /** The colours pulled apart (px at 1080 high). */
  chroma: number;
  /** The backdrop's beat (0..). */
  pulse: number;
  /** The picture in negative. */
  invert: boolean;
  /** How hard the picture shakes (0..1). */
  shake: number;
  /** FEVER as the play has it (0..1; the director's: the show itself knows nothing of it). */
  fever: number;
  // ── the backdrop
  backdrop: BackdropScene;
  /** The one it is coming from, and how far it has come (1: there). */
  backdropFrom: BackdropScene;
  backdropMix: number;
  /** Which of a scene's variants the backdrop is, and which the one it is coming from was. */
  backdropVariant: number;
  backdropFromVariant: number;
}

export function restState(): StageState {
  return {
    shot: { current: REST_SHOT, previous: REST_SHOT, progress: 0.5, phase: 0.5, blend: 1, whipAmt: 0 },
    zoom: 0,
    roll: 0,
    spin: 0,
    zoomHeld: 0,
    pitch: 0,
    shiftX: 0,
    shiftY: 0,
    sat: 1,
    hue: 0,
    vignette: 0,
    letterbox: 0,
    lines: 0,
    dim: 0,
    wash: 0,
    speed: 1,
    glow: NEUTRAL.glow,
    flash: 0,
    flashTone: 0,
    burst: 0,
    burstLight: 0,
    chroma: 0,
    pulse: 0,
    invert: false,
    shake: 0,
    fever: 0,
    backdrop: 'drift',
    backdropFrom: 'drift',
    backdropMix: 1,
    backdropVariant: 0,
    backdropFromVariant: 0,
  };
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const outCubic = (x: number) => 1 - (1 - x) ** 3;

/** A track's value at `t`: its first key's before it (the look a song starts in), the last one's after. */
export function trackAt(keys: readonly Key[], t: number, rest: number): number {
  if (keys.length === 0) return rest;
  let lo = 0;
  let hi = keys.length - 1;
  let at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid].t <= t) {
      at = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (at < 0) return keys[0].ease === 'step' ? keys[0].v : rest;
  const from = keys[at];
  const to = keys[at + 1];
  if (!to || to.ease === 'step' || to.ease === undefined || to.t <= from.t) return from.v;
  return from.v + (to.v - from.v) * eased(to.ease, (t - from.t) / (to.t - from.t));
}

/** What is thrown and settles: all of it at once, through nothing a third of the way, a little the other way, and still at the end. */
export function settle(x: number): number {
  if (x <= 0) return 1;
  if (x >= 1) return 0;
  return Math.exp(-4.5 * x) * Math.cos(1.5 * Math.PI * x);
}

/** A turn right round: there by four fifths of its time, then a little past and back. */
export function spinTurn(x: number): number {
  if (x <= 0) return 0;
  const there = outCubic(Math.min(1, x / 0.8));
  if (x <= 0.8) return there;
  const y = (x - 0.8) / 0.6;
  return y >= 1 ? 1 : 1 + (12 / 360) * Math.exp(-5 * y) * Math.sin(2 * Math.PI * y);
}

/** Smooth noise in -1..1 for a shake (about 20 times a second), the same at the same time. */
export function shakeNoise(t: number, which: number): number {
  const p = which * 1.7;
  return 0.6 * Math.sin(t * 0.1257 + p * 2.1) + 0.4 * Math.sin(t * 0.0817 + p * 3.3 + 1.3);
}

/** How far the picture moves at a full shake (shares of the screen's height) and how far it turns (degrees). */
const SHAKE_X = 0.012;
const SHAKE_Y = 0.009;
const SHAKE_ROLL = 1.2;
/** How much of a shake a tension that stays is. */
const TREMOR = 0.3;
/** A lean is there in this long (ms), or half its time if that is shorter. */
const LEAN_ATTACK_MS = 380;

const hitStarts = new WeakMap<Show, number[]>();
const cueStarts = new WeakMap<Show, number[]>();

/** Reads `show` at `t` (song ms) into `out` (made once and filled in again each frame). */
export function sampleShow(show: Show, t: number, out: StageState): StageState {
  sampleShot(show.shots, t, out.shot);
  for (const track of TRACKS) {
    const v = trackAt(show.tracks[track], t, NEUTRAL[track]);
    if (track !== 'tremor') (out as unknown as Record<TrackName, number>)[track] = v;
  }
  const tremor = trackAt(show.tracks.tremor, t, 0);
  const zoomHeld = out.zoom;
  let zoom = zoomHeld;
  let roll = out.roll;
  let spin = 0;
  let trauma = 0;
  let flash = 0;
  let tone = 0;
  let burst = 0;
  let burstLight = 0;
  let chroma = 0;
  let pulse = 0;
  let invert = false;

  let starts = hitStarts.get(show);
  if (!starts) hitStarts.set(show, (starts = show.hits.map((h) => h.t)));
  for (let i = lastAtOrBefore(starts, t); i >= 0; i--) {
    const h: Hit = show.hits[i];
    const dt = t - h.t;
    if (dt > show.reachMs) break;
    if (dt >= reachOf(h)) continue;
    const x = dt / h.ms;
    switch (h.kind) {
      case 'bump':
        zoom += h.a * (1 - outCubic(x));
        break;
      case 'punch':
        zoom -= h.a * settle(x);
        break;
      case 'push':
        zoom += x <= 1 ? h.a * x * x : h.a * (1 - outCubic((dt - h.ms) / PUSH_RELEASE_MS));
        break;
      case 'kick':
        roll += (h.dir ?? 1) * h.a * settle(x);
        break;
      case 'lean': {
        const attack = Math.min(LEAN_ATTACK_MS, h.ms / 2);
        const share = dt < attack ? eased('inOut', dt / attack) : dt <= h.ms ? 1 : 1 - eased('inOut', (dt - h.ms) / LEAN_RELEASE_MS);
        roll += (h.dir ?? 1) * h.a * share;
        break;
      }
      case 'spin':
        // (a whole turn is where it began: once it has left the hits still showing, nothing is added and the picture is the same)
        spin += (h.dir ?? 1) * 360 * h.a * spinTurn(x);
        break;
      case 'shake':
        trauma += h.a * (1 - x);
        break;
      case 'flash': {
        const f = h.a * (1 - x) * (1 - x);
        if (f > flash) {
          flash = f;
          tone = h.tone ?? 0;
        }
        break;
      }
      case 'burst': {
        const light = h.a * (1 - x);
        if (light > burstLight) {
          burstLight = light;
          burst = outCubic(x);
        }
        break;
      }
      case 'chroma':
        chroma += h.a * (1 - outCubic(x));
        break;
      case 'pulse':
        pulse += h.a * (1 - outCubic(x));
        break;
      case 'invert':
        invert = true;
        break;
    }
  }
  const shake = Math.min(1, Math.min(1, trauma) ** 2 + TREMOR * tremor);
  out.zoom = zoom;
  out.zoomHeld = zoomHeld;
  out.roll = roll + SHAKE_ROLL * shake * shakeNoise(t, 3);
  out.spin = spin;
  out.shiftX = SHAKE_X * shake * shakeNoise(t, 1);
  out.shiftY = SHAKE_Y * shake * shakeNoise(t, 2);
  out.shake = shake;
  out.flash = Math.min(1, flash);
  out.flashTone = tone;
  out.burst = burst;
  out.burstLight = Math.min(1, burstLight);
  out.chroma = chroma;
  out.pulse = Math.min(1.6, pulse);
  out.invert = invert;

  let cues = cueStarts.get(show);
  if (!cues) cueStarts.set(show, (cues = show.backdrops.map((c) => c.t)));
  const at = Math.max(0, lastAtOrBefore(cues, t));
  const cue = show.backdrops[at];
  if (cue) {
    const before = show.backdrops[at - 1];
    out.backdrop = cue.scene;
    out.backdropVariant = cue.variant;
    out.backdropFrom = before ? before.scene : cue.scene;
    out.backdropFromVariant = before ? before.variant : cue.variant;
    out.backdropMix = before && cue.fadeMs > 0 ? clamp01((t - cue.t) / cue.fadeMs) : 1;
  }
  return out;
}
