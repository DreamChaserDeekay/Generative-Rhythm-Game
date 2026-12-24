import type { Chart } from '../engine/types';
import type { CameraPoseFx } from '../render/cameraFx';
import { restState, sampleShow, type StageState } from './sample';
import { eased, planShow, seedOf, type Hit, type Show, type StageLevel } from './show';
import { lastAtOrBefore, structureOf, type SceneKind, type Structure, type StructureInput } from './structure';
import type { VisualProfile } from './visualProfile';
import { readingPeaks, readingWeight } from './reading';
import { PhraseMemory } from './phraseMemory';
import type { SongSound } from './sound';

/**
 * The stage's director for one play: the chart's show (show.ts) read on the song's clock each frame, with what
 * the play itself adds to it, and bounded by the player's settings.
 *
 * The show is the song's and the same every time. The play answers it:
 * - a run of hits warms the stage (its heat: the backdrop's light and the colour rise with the combo), and a
 *   miss takes the heat away at once, drains the colour for a moment and stills the camera;
 * - FEVER lifts the light and the colour while it lasts;
 * - a note hit on one of the show's beats strikes that beat harder.
 * Nothing here is judged or scored: the heat only shows what the combo already says.
 *
 * Settings: 스테이지 연출 (off, or one of the show's three levels), 카메라 연출 (how far the camera moves: the
 * show's moves are made for its default, CAMERA_DEFAULT, and scaled from there; at 0 the camera does not move
 * and the light alone plays), 번쩍임 줄이기 (the show is planned with fainter light, and the camera moves half
 * as far, as the chart's own cues do) and the system's 동작 줄이기 (no camera at all).
 */
export interface StageSettings {
  spectacle?: boolean;
  level: StageLevel;
  /** 카메라 연출 (0..1). */
  camera: number;
  reducedFlash: boolean;
  /** 동작 줄이기 (prefers-reduced-motion). */
  still: boolean;
  /** Genre/mood visual direction profile (defaults to 'electronic_cyber'). */
  visualProfile?: VisualProfile;
}

/** 카메라 연출 as it comes: the show's camera moves are made for this, and scaled by the setting over it. */
export const CAMERA_DEFAULT = 0.6;
/** The most the settings scale the camera by, and the bounds its pose is kept in whatever the show and the settings say. */
const CAMERA_SCALE_MAX = 1.7;
const ZOOM_MIN = -0.5;
const ZOOM_MAX = 0.62;
const PITCH_MIN = -9;
const PITCH_MAX = 14;
/** A combo this long has the stage at its full heat, and the heat comes and goes with these half-lives (ms). */
const HEAT_COMBO = 80;
const HEAT_RISE_MS = 500;
const HEAT_FALL_MS = 180;
/**
 * After a miss the lane is levelled, the moment's moves are damped and the colour is drained: all of it in over
 * MISS_IN_MS (never in one frame: the picture does not jump as the lane has to be read) and out over MISS_MS, and
 * what is left of each at its most. The scene's own view (how close, how far down) is not touched. A miss while
 * the one before it is still felt goes on from how much of that is left, up to all of it again: a run of misses
 * (a stream let go) holds the picture still, and does not throw it back to the full show for a frame at each.
 */
const MISS_IN_MS = 80;
const MISS_MS = 420;
const MISS_CAMERA = 0.35;
const MISS_SAT = 0.5;
/** The lane spins (스테이지 연출 강하게) only where the camera moves this much of what the show was made for. */
const SPIN_FROM = 0.75;
/** FEVER comes in and goes out over this (ms). */
const FEVER_MS = 300;
/** A note this close to a beat of the backdrop is on it (ms), and hit adds this much of that beat to it. */
const STRIKE_MS = 45;
const STRIKE = 0.55;

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const smooth = (x: number) => x * x * (3 - 2 * x);
const DEG = Math.PI / 180;

/** What a chart's lanes are: the keys and the side notes' (config/keymodes.json's kinds). */
export type LaneKinds = readonly { kind: 'key' | 'side' }[];

export class StageDirector {
  structure: Structure;
  show: Show;
  visualProfile: VisualProfile;
  /** The stage as of the last frame() (one object, filled in again each frame). */
  readonly state: StageState = restState();
  readonly phrases: PhraseMemory;
  /** How warm the play has the stage (0..1), and how much of FEVER is on (0..1). */
  heat = 0;
  fever = 0;
  private readonly cameraScale: number;
  private readonly settings: StageSettings;
  private readonly showSeed: number;
  private readonly peaks: number[];
  private readonly input: StructureInput;
  private combo = 0;
  private feverOn = false;
  private missAt = -Infinity;
  /** How much of the miss before it was still felt as the last one came (0..1): where its coming in starts from. */
  private missFrom = 0;
  private lastPerf = NaN;
  private readonly pose: CameraPoseFx = { roll: 0, fovScale: 1, pitch: 0, shiftX: 0, shiftY: 0 };
  private sceneStarts: number[] = [];
  /** The show's beats in time order, and the last one a note was hit on (the frame's clock). */
  private beats: Hit[] = [];
  private struck: { at: number; a: number; ms: number } | null = null;

  constructor(chart: Pick<Chart, 'notes' | 'timing' | 'sections' | 'meta'>, lanes: LaneKinds, durationMs: number, settings: StageSettings) {
    this.settings = settings;
    this.showSeed = seedOf(chart.meta.songId || chart.meta.chartId);
    this.peaks = settings.spectacle ? [] : readingPeaks(chart.notes, lanes);
    this.visualProfile = settings.visualProfile ?? 'electronic_cyber';
    this.input = { notes: chart.notes, lanes, timing: chart.timing, sections: chart.sections, durationMs };
    this.structure = structureOf(this.input);
    this.phrases = new PhraseMemory(this.structure, chart.sections, lanes.length, this.showSeed);
    this.cameraScale = settings.still ? 0 : clamp(settings.camera / CAMERA_DEFAULT, 0, CAMERA_SCALE_MAX) * (settings.reducedFlash ? 0.5 : 1);
    this.show = this.plan(this.structure);
  }

  /** The show of the song as `structure` has it: the same for the same chart, sound and settings. */
  private plan(structure: Structure): Show {
    const { settings } = this;
    const show = planShow(structure, {
      level: settings.level,
      seed: this.showSeed,
      reducedFlash: settings.reducedFlash,
      // (a spin is a whole turn or none: a camera turned well down gets the moves the lower levels have in its place)
      spins: this.cameraScale >= SPIN_FROM,
      visualProfile: this.visualProfile,
    });
    this.sceneStarts = structure.scenes.map((x) => x.t0);
    this.beats = show.hits.filter((h) => h.kind === 'pulse');
    return show;
  }

  /** Re-plans the show deterministically when server analysis refines the song's genre visual profile. */
  setVisualProfile(profile: VisualProfile): void {
    if (profile === this.visualProfile) return;
    this.visualProfile = profile;
    this.show = this.plan(this.structure);
  }

  /** Re-plans the show by the song as it sounds, once its analysis is at hand (before the song starts: PlayController.prepare). */
  setSound(sound: SongSound): void {
    const structure = structureOf({ ...this.input, sound });
    this.show = this.plan(structure);
    this.structure = structure;
  }

  /** The kind of scene the song is in at `songMs` (its first before it starts; '' with none). */
  sceneAt(songMs: number): SceneKind | '' {
    const { scenes } = this.structure;
    return scenes[Math.max(0, lastAtOrBefore(this.sceneStarts, songMs))]?.kind ?? '';
  }

  /** The play's combo as it stands (a hit, a long note's tick), or 0 with `missed` at a miss. */
  onCombo(combo: number, missed: boolean, perfNow: number): void {
    this.combo = missed ? 0 : combo;
    if (!missed) return;
    this.missFrom = this.missFelt(perfNow);
    this.missAt = perfNow;
  }

  /** How much of the last miss is felt at `perfNow` (from what was left of the one before, to 1 over MISS_IN_MS, to 0 over MISS_MS). */
  private missFelt(perfNow: number): number {
    const since = perfNow - this.missAt;
    if (since < MISS_IN_MS) return this.missFrom + (1 - this.missFrom) * smooth(clamp(since / MISS_IN_MS, 0, 1));
    return clamp(1 - (since - MISS_IN_MS) / MISS_MS, 0, 1);
  }

  /** A note hit: one on a beat of the show strikes it harder, from the moment it is hit (`noteMs`: the note's own song ms). */
  onHit(noteMs: number, perfNow: number): void {
    if (this.settings.reducedFlash) return;
    let lo = 0;
    let hi = this.beats.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.beats[mid].t < noteMs - STRIKE_MS) lo = mid + 1;
      else hi = mid;
    }
    let on: Hit | undefined;
    for (; lo < this.beats.length && this.beats[lo].t <= noteMs + STRIKE_MS; lo++) if (!on || this.beats[lo].a > on.a) on = this.beats[lo];
    if (on) this.struck = { at: perfNow, a: STRIKE * on.a, ms: on.ms };
  }

  onFever(active: boolean): void {
    this.feverOn = active;
  }

  /** A new run of the same chart (a retry, a practice loop's next round): the play's own part starts over. */
  reset(): void {
    this.phrases.reset();
    this.state.phrase = this.state.finale = undefined;
    this.combo = 0;
    this.heat = 0;
    this.fever = 0;
    this.feverOn = false;
    this.missAt = -Infinity;
    this.missFrom = 0;
    this.lastPerf = NaN;
    this.struck = null;
  }

  /**
   * The stage at song time `songMs` (`perfNow`: the frame's own clock, for what the play adds). `live` false:
   * the show alone, as a play that has ended or failed leaves it.
   */
  frame(songMs: number, perfNow: number, live = true): StageState {
    const s = sampleShow(this.show, songMs, this.state);
    s.phrase = this.phrases.sample(songMs);
    s.songMs = songMs;
    s.sceneKind = this.sceneAt(songMs);
    s.finale = s.sceneKind === 'outro' ? this.phrases.finale() : undefined;
    const dt = Number.isNaN(this.lastPerf) ? 0 : clamp(perfNow - this.lastPerf, 0, 100);
    this.lastPerf = perfNow;
    const target = live ? clamp(this.combo / HEAT_COMBO, 0, 1) : 0;
    this.heat += (target - this.heat) * (1 - 2 ** (-dt / (target > this.heat ? HEAT_RISE_MS : HEAT_FALL_MS)));
    this.fever = clamp(this.fever + ((live && this.feverOn ? 1 : -1) * dt) / FEVER_MS, 0, 1);
    // a miss: how much of it is felt (0 .. 1 over MISS_IN_MS .. 0 over MISS_MS; a miss on a miss from what was left)
    const miss = this.missFelt(perfNow);
    const warm = Math.max(this.heat, this.fever);
    s.glow = clamp(s.glow + 0.16 * this.heat + 0.2 * this.fever, 0, 1);
    s.sat = Math.max(0, (s.sat + 0.1 * warm) * (1 - (1 - MISS_SAT) * miss));
    s.pulse *= 0.75 + 0.25 * warm + 0.2 * this.fever;
    if (this.struck) {
      const { at, a, ms } = this.struck;
      s.pulse += a * (1 - eased('outCubic', (perfNow - at) / ms));
    }
    s.fever = this.fever;
    // the camera, scaled for the settings and kept in its bounds; after a miss the lane is levelled and the
    // moment's moves damped (the scene's own view stays: nothing of the picture's size jumps), and a spin is a
    // whole turn whatever the scale
    const k = this.cameraScale;
    const calm = 1 - (1 - MISS_CAMERA) * miss;
    s.zoom = clamp((s.zoomHeld + (s.zoom - s.zoomHeld) * calm) * k, ZOOM_MIN, ZOOM_MAX);
    s.zoomHeld = clamp(s.zoomHeld * k, ZOOM_MIN, ZOOM_MAX);
    s.roll = s.roll * k * calm + s.spin;
    s.pitch = clamp(s.pitch * k, PITCH_MIN, PITCH_MAX);
    s.shiftX *= k * calm;
    s.shiftY *= k * calm;
    const protect = readingWeight(this.peaks, songMs);
    // Never damp a fraction of a full spin: the end must still match its start.
    const lean = s.roll - s.spin;
    s.roll += (clamp(lean, -0.85, 0.85) - lean) * protect;
    s.zoom *= 1 - 0.8 * protect;
    s.pitch *= 1 - 0.8 * protect;
    s.shiftX *= 1 - protect;
    s.shiftY *= 1 - protect;
    return s;
  }

  /** The camera's pose for the stage as of the last frame(), to be added to the play's own (a start's, an end's). */
  cameraPose(): CameraPoseFx {
    const s = this.state;
    this.pose.roll = s.roll * DEG;
    this.pose.fovScale = Math.exp(-s.zoom);
    this.pose.pitch = s.pitch * DEG;
    this.pose.shiftX = s.shiftX;
    this.pose.shiftY = s.shiftY;
    return this.pose;
  }

  /**
   * The most the show holds the camera at for a stretch (not a moment's hit): what the HUD keeps clear of. The
   * lean is the one that brings the gear toward the song's plate at the top left (the negative one, as
   * render/cameraFx.ts's own held pose has it): the show leans both ways as far.
   */
  heldPose(): CameraPoseFx {
    const k = this.cameraScale;
    const { held } = this.show;
    return { roll: -(held.roll * k * DEG) || 0, fovScale: Math.exp(-clamp(held.zoom * k, 0, ZOOM_MAX)), pitch: clamp(held.pitch * k, 0, PITCH_MAX) * DEG };
  }

  get moves(): boolean {
    return this.cameraScale > 0;
  }
}
