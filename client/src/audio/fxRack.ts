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
 * The effects' path is the song through the filter or past it, then through the gate:
 *
 *   input ─ main ─┬─ dry ────────────────────────────┬─ output
 *                 ├─ filter ─ filtered ─┬─ gate ─ wet ─┤
 *                 └─ unfiltered ────────┘             │
 *   a retrigger's slice ──────────────────────────────┘
 *
 * A gate with no filter on takes the song past the filter (`unfiltered`): the filter open is not nothing (its
 * resonance lifts the very top of the song), and a gate is to chop the song as it is.
 *
 * Where the song goes (`route`) is worked out from the effects on, whole, each time one comes on or goes: what
 * was laid for later is taken off and laid again. Each effect's own part of it (a retrigger's song turned down
 * from its note's start to its end) is then right whatever came on or went in between: one effect caught early
 * while another is let go leaves nothing behind that comes true later.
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
/** A filter joined past its note's middle (held through a pause) comes down to where its sweep is by then over this (s). */
const FILTER_JOIN_S = 0.06;
/** The song goes over to the filter and back past it with this time constant (s): the filter's own opening as it is let go. */
const FILTER_OPEN_S = 0.012;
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

/**
 * Where a filter's sweep is at song time `songMs` of its note (Hz): open at its start, down at its middle, open
 * again at its end, even in pitch on the way (before the note and after it: open).
 */
export function sweepHz(cue: Pick<FxCue, 't0' | 't1'>, songMs: number): number {
  const mid = (cue.t0 + cue.t1) / 2;
  if (!(cue.t1 > cue.t0) || songMs <= cue.t0 || songMs >= cue.t1) return FILTER_OPEN_HZ;
  const x = songMs < mid ? (songMs - cue.t0) / (mid - cue.t0) : (cue.t1 - songMs) / (cue.t1 - mid);
  return FILTER_OPEN_HZ * (FILTER_LOW_HZ / FILTER_OPEN_HZ) ** x;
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
  /** The song through the filter, and past it (one of the two at full: see the file's head). */
  private readonly filtered: GainNode;
  private readonly unfiltered: GainNode;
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
    this.filtered = ctx.createGain();
    this.filtered.gain.value = 0;
    this.unfiltered = ctx.createGain();
    this.gate = ctx.createGain();
    this.input.connect(this.main);
    this.main.connect(this.dry);
    this.dry.connect(this.output);
    this.main.connect(this.filter);
    this.filter.connect(this.filtered);
    this.filtered.connect(this.gate);
    this.main.connect(this.unfiltered);
    this.unfiltered.connect(this.gate);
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

  /**
   * Where the song goes, from now on, for the effects that are on: over to the effects' path (a filter or a gate)
   * or back to its own, through the filter or past it, and turned down under each retrigger from its note's start
   * to its end. All of it is laid anew (what was laid for later is taken off first), so it holds whatever was
   * caught early or let go since it was last laid.
   */
  private route(): void {
    const now = this.ctx.currentTime;
    const filter = this.count('filter') > 0;
    const wet = filter || this.count('gate') > 0;
    for (const gain of [this.wet, this.dry, this.filtered, this.unfiltered, this.main]) gain.gain.cancelScheduledValues(now);
    this.wet.gain.setTargetAtTime(wet ? 1 : 0, now, FADE_S);
    this.dry.gain.setTargetAtTime(wet ? 0 : 1, now, FADE_S);
    // (past the filter as it opens, at its opening's pace: the two are the same sound by then)
    this.filtered.gain.setTargetAtTime(filter ? 1 : 0, now, filter ? FADE_S : FILTER_OPEN_S);
    this.unfiltered.gain.setTargetAtTime(filter ? 0 : 1, now, filter ? FADE_S : FILTER_OPEN_S);
    // the song itself: down under a retrigger from its note's start (now, where that is past) to its end, held on
    // or not (a release is only known a moment after the end: the beat after the note keeps its start)
    const loops = [...this.active.values()].filter((a) => a.loop).map((a) => [Math.max(now, this.song.contextTimeForSong(a.cue.t0)), Math.max(now, this.song.contextTimeForSong(a.cue.t1))] as const);
    loops.sort((a, b) => a[0] - b[0]);
    if (!loops.some(([from]) => from <= now)) this.main.gain.setTargetAtTime(1, now, FADE_S);
    let until = -Infinity;
    for (const [from, to] of loops) {
      // (one that starts under another still on has the song down already, and only holds it down for longer)
      if (from >= until) this.main.gain.setTargetAtTime(0, from, FADE_S);
      until = Math.max(until, to);
    }
    // (up again at each end that no other retrigger is still on over)
    for (const [, to] of loops) if (!loops.some(([from, end]) => from <= to && end > to)) this.main.gain.setTargetAtTime(1, to, FADE_S);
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
    if (cue.kind === 'filter') {
      // down to the note's middle and up again to its end (in pitch: an even sweep to the ear)
      const f = this.filter.frequency;
      const mid = (cue.t0 + cue.t1) / 2;
      // (from where it is: read before what was laid on it is taken off, as release() reads it. With that taken
      // off first, a browser that works the value out from what is laid gives the one it began from.)
      const held = Math.max(FILTER_LOW_HZ, f.value);
      f.cancelScheduledValues(now);
      f.setValueAtTime(held, now);
      let open = Math.max(at(cue.t1), at(mid) + 0.01);
      if (songNow < mid) f.exponentialRampToValueAtTime(FILTER_LOW_HZ, at(mid));
      else {
        // joined past its middle (a note held through a pause: the pause opened the filter): down, quickly, to
        // where its sweep is by then, and up with it from there. Without this it would go from open to open:
        // the rest of the note with no effect at all. (With less of the note left than that takes, it stays open.)
        const joinMs = songNow + FILTER_JOIN_S * 1000 * song.songPlacement.rate;
        if (joinMs < cue.t1) {
          f.exponentialRampToValueAtTime(sweepHz(cue, joinMs), now + FILTER_JOIN_S);
          open = Math.max(open, now + FILTER_JOIN_S + 0.01);
        }
      }
      f.exponentialRampToValueAtTime(FILTER_OPEN_HZ, open);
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
      const into = songNow > cue.t0 ? (songNow - cue.t0) % cue.stepMs : 0;
      loop.start(at(cue.t0), first + into / 1000 / placement.rate);
      loop.stop(end + 0.05);
      // (once it has stopped, the slice and its envelope are taken off the output: nothing of a retrigger stays connected)
      loop.onended = () => {
        loop.disconnect();
        slice.disconnect();
      };
      this.steps(slice.gain, cue, songNow, RETRIGGER_ON, at, 0, FADE_S);
      // the note's end is the slice's, held on or not
      slice.gain.setTargetAtTime(0, end, EDGE_S);
      entry.loop = loop;
      entry.slice = slice;
    }
    this.active.set(cue.note, entry);
    this.route();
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
      f.setTargetAtTime(FILTER_OPEN_HZ, now, FILTER_OPEN_S);
    } else if (cue.kind === 'gate' && this.count('gate') === 0) {
      this.gate.gain.cancelScheduledValues(now);
      this.gate.gain.setTargetAtTime(1, now, EDGE_S);
    } else if (entry.loop && entry.slice) {
      entry.slice.gain.cancelScheduledValues(now);
      entry.slice.gain.setTargetAtTime(0, now, EDGE_S);
      try {
        entry.loop.stop(now + 0.03);
      } catch {
        // already stopped
      }
    }
    this.route();
  }

  /** Every effect off (a pause, the play's end). */
  releaseAll(): void {
    for (const note of [...this.active.keys()]) this.release(note);
  }

  dispose(): void {
    this.releaseAll();
    for (const node of [this.input, this.main, this.dry, this.wet, this.filter, this.filtered, this.unfiltered, this.gate, this.output]) node.disconnect();
  }
}
