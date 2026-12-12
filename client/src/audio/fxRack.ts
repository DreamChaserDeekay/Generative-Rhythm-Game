/**
 * FX 사운드: a side (FX) long note puts an effect on the song for as long as it is held, as Sound Voltex's FX
 * buttons do. The player plays the effect: it comes on when the long note is caught and goes the moment it is
 * let go of or missed, and the song is as it was. Which effect is the chart's, the same every time:
 *
 *   the left FX lane    filter: the song's top closed down and opened again over the note (a low-pass sweep)
 *   the right FX lane   a short note: retrigger (the slice of the song at the note's start, repeated on the beat's
 *                       quarters); a longer one: gate (the song chopped on the beat's halves)
 *
 * The song is never touched while no effect is on: it passes through `dry` at its own level, and the effects'
 * path beside it is silent. An effect crossfades over to that path (FADE_S); a retrigger plays its slice from a
 * second source on the same buffer while the song itself is turned down. Everything rhythmic is laid on the
 * chart's own grid from the note's start, so an effect caught a little late still chops on the beat, and one
 * caught a little early starts with its note. The grid is the audio's own: an effect is laid where the context
 * is rendering the song, which is ahead of what is heard by the output's delay.
 *
 * A note's end gives the song back whole on the grid too, held on or not: the release of a note held through
 * its end is only known a moment after it (and later still with a slow output), and the beat after the note
 * must not lose its start to that.
 *
 * A retrigger repeats the song's own buffer. Where notes play their stems' sounds as keysounds (the song then
 * plays with those sounds cut out of it), the buffer is not what is heard, so there a short right-FX note is a
 * fast gate instead (planFx's `retrigger: false`).
 */
export type FxKind = 'filter' | 'gate' | 'retrigger';

export interface FxCue {
  /** The long note (its index in the play's notes). */
  note: number;
  kind: FxKind;
  /** Song ms the note starts and ends at. */
  t0: number;
  t1: number;
  /** gate: the length of one chop and its gap together; retrigger: the slice's length (song ms). */
  stepMs: number;
}

export interface FxNote {
  index: number;
  lane: number;
  t: number;
  endT?: number;
}

/** A side long note this many beats long at least is a gate; a shorter one a retrigger. */
const GATE_FROM_BEATS = 1.5;
/** A retrigger's slice and a gate's chop are not shorter than this (ms): at a fast tempo they are twice as long a part of the beat. */
const STEP_MIN_MS = 70;
/** The filter: open here (Hz: nothing is heard of it), down to here at the note's middle, with this resonance. */
export const FILTER_OPEN_HZ = 18000;
export const FILTER_LOW_HZ = 480;
const FILTER_Q = 2.4;
/** How much of each of a retrigger's slices and of a gate's steps sounds. */
const RETRIGGER_ON = 0.7;
const GATE_ON = 0.5;
/** A crossfade's time constant, and a chop's edge (s). */
const FADE_S = 0.004;
const EDGE_S = 0.002;

/**
 * The effects of a chart: one for each side long note, by its lane and its length. `beatMs`: the beat's length
 * (song ms) at a song time.
 */
export function planFx(
  notes: readonly FxNote[],
  lanes: readonly { kind: 'key' | 'side' }[],
  beatMs: (t: number) => number,
  options: { /** false: no retrigger (the song's buffer is not what is heard): a short right-FX note is a fast gate. */ retrigger?: boolean } = {},
): Map<number, FxCue> {
  const cues = new Map<number, FxCue>();
  for (const n of notes) {
    if (n.endT === undefined || lanes[n.lane]?.kind !== 'side' || !(n.endT > n.t)) continue;
    const beat = Math.max(1, beatMs(n.t));
    const left = n.lane < lanes.length / 2;
    const quarter = beat / 4 >= STEP_MIN_MS ? beat / 4 : beat / 2;
    const long = (n.endT - n.t) / beat >= GATE_FROM_BEATS;
    const kind: FxKind = left ? 'filter' : long || options.retrigger === false ? 'gate' : 'retrigger';
    // (a long note's gate chops on the beat's halves; a short one's, where it stands in for a retrigger, twice as fast)
    cues.set(n.index, { note: n.index, kind, t0: n.t, t1: n.endT, stepMs: kind === 'gate' && long ? 2 * quarter : quarter });
  }
  return cues;
}

/** What the rack needs of the song as it plays (audio/AudioEngine.ts). */
export interface FxSong {
  /** AudioContext time at which song time `songMs` plays. */
  contextTimeForSong(songMs: number): number;
  /** The song's buffer and where it sits on the song's timeline (null: no audio). */
  readonly songBuffer: AudioBuffer | null;
  readonly songPlacement: { originMs: number; rate: number };
}

interface Active {
  cue: FxCue;
  /** A retrigger's second source and its envelope. */
  loop?: AudioBufferSourceNode;
  slice?: GainNode;
}

export class FxRack {
  /** The song comes in here and goes out there. */
  readonly input: GainNode;
  readonly output: GainNode;
  private readonly ctx: BaseAudioContext;
  private readonly song: FxSong;
  private readonly main: GainNode;
  private readonly dry: GainNode;
  private readonly wet: GainNode;
  private readonly filter: BiquadFilterNode;
  private readonly gate: GainNode;
  private readonly active = new Map<number, Active>();

  constructor(ctx: BaseAudioContext, song: FxSong) {
    this.ctx = ctx;
    this.song = song;
    this.input = ctx.createGain();
    this.output = ctx.createGain();
    this.main = ctx.createGain();
    this.dry = ctx.createGain();
    this.wet = ctx.createGain();
    this.wet.gain.value = 0;
    this.filter = ctx.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.frequency.value = FILTER_OPEN_HZ;
    this.filter.Q.value = FILTER_Q;
    this.gate = ctx.createGain();
    this.input.connect(this.main);
    this.main.connect(this.dry);
    this.dry.connect(this.output);
    this.main.connect(this.filter);
    this.filter.connect(this.gate);
    this.gate.connect(this.wet);
    this.wet.connect(this.output);
  }

  /** The effects on now, by name (in the order they came on). */
  get names(): string {
    return [...this.active.values()].map((a) => a.cue.kind).join(' ');
  }

  private count(kind: FxKind): number {
    let n = 0;
    for (const a of this.active.values()) if (a.cue.kind === kind) n++;
    return n;
  }

  /** The song over to the effects' path (a filter or a gate is on) or back to its own, and turned down under a retrigger: from `when` (the context's time). */
  private route(when: number): void {
    const wet = this.count('filter') + this.count('gate') > 0;
    const looped = this.count('retrigger') > 0;
    this.wet.gain.setTargetAtTime(wet ? 1 : 0, when, FADE_S);
    this.dry.gain.setTargetAtTime(wet ? 0 : 1, when, FADE_S);
    this.main.gain.setTargetAtTime(looped ? 0 : 1, when, FADE_S);
  }

  /**
   * The song time the context is rendering now (ms). What is laid on the audio is laid on this: the song time
   * heard now is behind it by the output's delay, and an effect laid by that would be off its own grid by as much.
   */
  private rendering(now: number): number {
    return (now - this.song.contextTimeForSong(0)) * 1000 * this.song.songPlacement.rate;
  }

  /** The long note of `cue` is caught: its effect comes on (from the note's start, if that is still to come). */
  engage(cue: FxCue): void {
    const { ctx, song } = this;
    const now = ctx.currentTime;
    const songNow = this.rendering(now);
    if (this.active.has(cue.note) || songNow >= cue.t1) return;
    const at = (songMs: number) => Math.max(now, song.contextTimeForSong(songMs));
    const end = at(cue.t1);
    const entry: Active = { cue };
    // when the song's path changes: now, or with the note where it was caught early
    let from = now;
    if (cue.kind === 'filter') {
      // down to the note's middle and up again to its end (in pitch: an even sweep to the ear)
      const f = this.filter.frequency;
      const mid = (cue.t0 + cue.t1) / 2;
      f.cancelScheduledValues(now);
      f.setValueAtTime(Math.max(FILTER_LOW_HZ, f.value), now);
      if (songNow < mid) f.exponentialRampToValueAtTime(FILTER_LOW_HZ, at(mid));
      f.exponentialRampToValueAtTime(FILTER_OPEN_HZ, Math.max(at(cue.t1), at(mid) + 0.01));
    } else if (cue.kind === 'gate') {
      this.steps(this.gate.gain, cue, songNow, GATE_ON, at, 1, EDGE_S);
      // the note's end opens it again, held on or not
      this.gate.gain.setTargetAtTime(1, end, EDGE_S);
    } else {
      const { songBuffer: buffer, songPlacement: placement } = song;
      // (a play with no audio has nothing to repeat)
      if (!buffer) return;
      const sliceSec = cue.stepMs / 1000 / placement.rate;
      const first = Math.max(0, (cue.t0 - placement.originMs) / 1000 / placement.rate);
      if (first + sliceSec >= buffer.duration) return;
      const loop = ctx.createBufferSource();
      loop.buffer = buffer;
      loop.loop = true;
      loop.loopStart = first;
      loop.loopEnd = first + sliceSec;
      const slice = ctx.createGain();
      slice.gain.value = 0;
      loop.connect(slice);
      slice.connect(this.output);
      // on the note's own grid: caught a little late, the slice is joined where it would be by now; caught a
      // little early, it starts with the note (and the song plays on until then)
      from = at(cue.t0);
      const into = songNow > cue.t0 ? (songNow - cue.t0) % cue.stepMs : 0;
      loop.start(from, first + into / 1000 / placement.rate);
      loop.stop(end + 0.05);
      this.steps(slice.gain, cue, songNow, RETRIGGER_ON, at, 0, FADE_S);
      // the note's end is the slice's, held on or not
      slice.gain.setTargetAtTime(0, end, EDGE_S);
      entry.loop = loop;
      entry.slice = slice;
    }
    this.active.set(cue.note, entry);
    this.route(from);
    // (and the song itself is back with the note's end: a retrigger let go of sooner takes this off again)
    if (entry.loop) this.main.gain.setTargetAtTime(1, end, FADE_S);
  }

  /**
   * `gain` up for the first `share` of every step of the cue from `songNow` to its end, down for the rest. Before
   * the note (caught early) it rests at `before`. `firstEdge`: the time constant of its first coming up (a
   * retrigger's slice comes up as the song under it goes down, at the same pace: the two are the same sound there,
   * and together they stay at the song's level).
   */
  private steps(gain: AudioParam, cue: FxCue, songNow: number, share: number, at: (songMs: number) => number, before: 0 | 1, firstEdge: number): void {
    const now = this.ctx.currentTime;
    gain.cancelScheduledValues(now);
    const early = songNow < cue.t0;
    const first = early ? 0 : Math.floor((songNow - cue.t0) / cue.stepMs);
    if (early) gain.setTargetAtTime(before, now, EDGE_S);
    else {
      // (the step under way: up or down by where the song is in it)
      const into = songNow - (cue.t0 + first * cue.stepMs);
      gain.setTargetAtTime(into < share * cue.stepMs ? 1 : 0, now, firstEdge);
    }
    for (let k = first; cue.t0 + k * cue.stepMs < cue.t1; k++) {
      const on = cue.t0 + k * cue.stepMs;
      const off = on + share * cue.stepMs;
      if (on > songNow) gain.setTargetAtTime(1, at(on), early && k === 0 ? firstEdge : EDGE_S);
      if (off > songNow && off < cue.t1) gain.setTargetAtTime(0, at(off), EDGE_S);
    }
  }

  /** The long note is let go of, missed or over: its effect goes, and the song is as it was. */
  release(note: number): void {
    const entry = this.active.get(note);
    if (!entry) return;
    this.active.delete(note);
    const now = this.ctx.currentTime;
    const { cue } = entry;
    if (cue.kind === 'filter' && this.count('filter') === 0) {
      // (opened from where it is: with what was to come taken off, a ramp under way would fall back to the
      // value it began from, the top open in an instant under the crossfade)
      const f = this.filter.frequency;
      const held = f.value;
      f.cancelScheduledValues(now);
      f.setValueAtTime(held, now);
      f.setTargetAtTime(FILTER_OPEN_HZ, now, 0.012);
    } else if (cue.kind === 'gate' && this.count('gate') === 0) {
      this.gate.gain.cancelScheduledValues(now);
      this.gate.gain.setTargetAtTime(1, now, EDGE_S);
    } else if (entry.loop && entry.slice) {
      entry.slice.gain.cancelScheduledValues(now);
      entry.slice.gain.setTargetAtTime(0, now, EDGE_S);
      this.main.gain.cancelScheduledValues(now);
      try {
        entry.loop.stop(now + 0.03);
      } catch {
        // already stopped
      }
    }
    this.route(now);
  }

  /** Every effect off (a pause, the play's end). */
  releaseAll(): void {
    for (const note of [...this.active.keys()]) this.release(note);
  }

  dispose(): void {
    this.releaseAll();
    for (const node of [this.input, this.main, this.dry, this.wet, this.filter, this.gate, this.output]) node.disconnect();
  }
}
