/**
 * FX 사운드: a side (FX) long note puts an effect on the music for as long as it is held, as Sound Voltex's FX
 * buttons do. The player plays the effect: it comes on when the long note is caught and goes the moment it is
 * let go of or missed, and the music is as it was. The rack sits on the music bus after the music's level
 * (AudioEngine.setInsert): the song and the note keysounds go through it together, so a keysounded chart is under
 * its effects as a whole. Which effect is the chart's, the same every time (planFx): by the note's lane, its
 * length, and the phrase it is in (PHRASE_BEATS), as a chart's effects change with its parts:
 *
 *   the left FX lane    a sweep: low-pass (filter), high-pass rising (hpf), phaser, flanger, or bitcrush
 *   the right FX lane   a short note: retrigger (the slice of the music at the note's start, repeated on the
 *                       beat's quarters) or echo; a longer one: gate (the music chopped on the beat's halves) or
 *                       sidechain (pumped down on every beat), and over a break (nothing else played under the
 *                       note) a tape stop
 *
 * The music is never touched while no effect is on: it passes through `dry` at its own level, and the effects'
 * paths beside it are silent. An effect crossfades over to its path (FADE_S). Everything rhythmic is laid on the
 * chart's own grid from the note's start, so an effect caught a little late still chops on the beat, and one
 * caught a little early starts with its note. The grid is the audio's own: an effect is laid where the context
 * is rendering the music, which is ahead of what is heard by the output's delay.
 *
 * The music's way through:
 *
 *   input ─ core ─ main ─┬─ dry ──────────────────────────────────┬─ mix ─┬─ modDry ───────────┬─ post ─ duck ─┬─ output
 *                        ├─ filter ─ hpf ─ filtered ─┬─ gate ─ wet ─┤       └─ phaser/flanger ─ modWet ┘       │
 *                        └─ unfiltered ──────────────┘             │                    post ─ echo ─────────┘
 *   a retrigger's slice (no worklet) ──────────────────────────────┘
 *
 * `core` is an AudioWorklet (audio/fxCore.ts) with the effects Web Audio's own nodes cannot make: the retrigger
 * (repeating the bus itself, keysounds and all), the tape stop and the bitcrush. Where there is none, a retrigger
 * plays its slice from a second source on the song's buffer while the song itself is turned down, and where the
 * buffer is not what is heard (notes play their stems' sounds as keysounds: the song plays with those sounds cut
 * out of it) a short right-FX note is a fast gate instead (planFx's `retrigger: false`).
 *
 * A gate with no filter on takes the music past the filters (`unfiltered`): the filter open is not nothing (its
 * resonance lifts the very top of the music), and a gate is to chop the music as it is.
 *
 * Where the music goes (`route`) is worked out from the effects on, whole, each time one comes on or goes: what
 * was laid for later is taken off and laid again. Each effect's own part of it (a retrigger's song turned down
 * from its note's start to its end, a phaser's half of the music from its start to its end) is then right
 * whatever came on or went in between: one effect caught early while another is let go leaves nothing behind
 * that comes true later.
 *
 * A note's end gives the music back whole on the grid too, held on or not: the release of a note held through
 * its end is only known a moment after it (and later still with a slow output), and the beat after the note
 * must not lose its start to that. An echo's repeats ring out after it (nothing new goes into them).
 *
 * What is on can be read for the screen (`visualAt`), at the song time heard.
 */
import { FxCoreDsp, type FxCore } from './fxCore';

export type FxKind = 'filter' | 'hpf' | 'phaser' | 'flanger' | 'bitcrush' | 'gate' | 'retrigger' | 'echo' | 'sidechain' | 'tapestop';

export interface FxCue {
  /** The long note (its index in the play's notes). */
  note: number;
  kind: FxKind;
  /** Song ms the note starts and ends at. */
  t0: number;
  t1: number;
  /**
   * Song ms: a gate's chop and its gap together; a retrigger's slice; a phaser's or flanger's sweep; a sidechain's
   * pump; an echo's repeat; how long a tape stop takes to come to a stop.
   */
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
/** A phrase (beats): a chart's effects change from one to the next and stay within one. */
const PHRASE_BEATS = 32;
/** A note this close before a phrase's first beat (beats) is on it: a chart's times are rounded to the ms. */
const PHRASE_SNAP_BEATS = 1 / 32;
/** The left FX lane's effect, phrase by phrase (round and round). */
const LEFT_TURN: readonly FxKind[] = ['filter', 'hpf', 'phaser', 'bitcrush', 'filter', 'hpf', 'flanger', 'bitcrush'];
/** A left note shorter than this (beats) has no time for a phaser's or a flanger's sweep: a filter instead. */
const SWEEP_FROM_BEATS = 2;
/** The right FX lane's, for a short note and for a long one, phrase by phrase. */
const RIGHT_SHORT_TURN: readonly FxKind[] = ['retrigger', 'echo'];
const RIGHT_LONG_TURN: readonly FxKind[] = ['gate', 'sidechain'];
/** A phaser's sweep, a flanger's, a sidechain's pump and an echo's repeat (beats). */
const PHASER_BEATS = 2;
const FLANGER_BEATS = 4;
const PUMP_BEATS = 1;
const ECHO_BEATS = 0.75;
/** A tape stop comes to a stop over this share of its note, in no more than TAPE_MAX_BEATS: a moment of silence, then the music back at the end. */
const TAPE_SHARE = 0.75;
const TAPE_MAX_BEATS = 4;

/** The filter: open here (Hz: nothing is heard of it), down to here at the note's middle, with this resonance. */
export const FILTER_OPEN_HZ = 18000;
export const FILTER_LOW_HZ = 480;
const FILTER_Q = 2.4;
/** The high-pass: at rest here (below what is heard), from here at the note's start up to there at its end. */
export const HPF_REST_HZ = 10;
export const HPF_FROM_HZ = 60;
export const HPF_TOP_HZ = 1600;
const HPF_Q = 1.4;
/** A filter joined past its note's middle (held through a pause) comes down to where its sweep is by then over this (s). */
const FILTER_JOIN_S = 0.06;
/** The music goes over to the filter and back past it with this time constant (s): the filter's own opening as it is let go. */
const FILTER_OPEN_S = 0.012;
/** How much of each of a retrigger's slices and of a gate's steps sounds. */
const RETRIGGER_ON = 0.7;
const GATE_ON = 0.5;
/** A phaser and a flanger take this much of the music through them (the rest goes past: the two together make the notches). */
const MOD_MIX = 0.5;
/** A phaser: six all-pass stages about PHASER_HZ, swept PHASER_CENTS up and down. */
const PHASER_STAGES = 6;
const PHASER_HZ = 900;
const PHASER_Q = 0.6;
const PHASER_CENTS = 1500;
/**
 * A flanger: a delay of FLANGER_DELAY_S swept FLANGER_DEPTH_S either way (0.5–5.5 ms: its comb from 1 kHz down to
 * 90 Hz), not fed back: a delay in a loop is never shorter than a render quantum (2.67 ms), and the sweep would
 * lose its short end.
 */
const FLANGER_DELAY_S = 0.003;
const FLANGER_DEPTH_S = 0.0025;
/** An echo: each repeat at this level of the last, its top and bottom thinned (Hz), at this level beside the music. */
export const ECHO_FEEDBACK = 0.45;
const ECHO_TONE_HZ = 3200;
const ECHO_RETURN = 0.6;
const ECHO_MAX_S = 2;
/** A sidechain pump: down to DUCK_LOW at each beat (DUCK_DOWN_S), held there for DUCK_HOLD of the beat, then back up with a time constant of DUCK_BACK of it. */
export const DUCK_LOW = 0.22;
const DUCK_DOWN_S = 0.003;
const DUCK_HOLD = 0.08;
const DUCK_BACK = 0.2;
/** A bitcrush: the music held at this rate (Hz), in this many bits. */
const CRUSH_HZ = 8000;
const CRUSH_BITS = 6;
/** A crossfade's time constant, and a chop's edge (s). */
const FADE_S = 0.004;
const EDGE_S = 0.002;

/** What planFx may use besides the lanes. */
export interface FxPlanOptions {
  /** false: no retrigger (nothing to repeat: no worklet, and the song's buffer is not what is heard): a short right-FX note is a fast gate. */
  retrigger?: boolean;
  /** The worklet's effects can be played (audio/fxCore.ts): bitcrush and tape stop. */
  core?: boolean;
  /** The song's beat at a song time: the phrase a note is in (none: every note in the first). */
  beatAt?: (t: number) => number;
}

/**
 * The effects of a chart: one for each side long note, by its lane, its length and its phrase. `beatMs`: the
 * beat's length (song ms) at a song time.
 */
export function planFx(notes: readonly FxNote[], lanes: readonly { kind: 'key' | 'side' }[], beatMs: (t: number) => number, options: FxPlanOptions = {}): Map<number, FxCue> {
  const cues = new Map<number, FxCue>();
  const starts = notes.map((n) => n.t).sort((a, b) => a - b);
  // how many notes start in [from, to)
  const firstAt = (t: number) => {
    let lo = 0;
    let hi = starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (starts[mid] < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  for (const n of notes) {
    if (n.endT === undefined || lanes[n.lane]?.kind !== 'side' || !(n.endT > n.t)) continue;
    const beat = Math.max(1, beatMs(n.t));
    const left = n.lane < lanes.length / 2;
    const quarter = beat / 4 >= STEP_MIN_MS ? beat / 4 : beat / 2;
    const beats = (n.endT - n.t) / beat;
    const long = beats >= GATE_FROM_BEATS;
    const phrase = options.beatAt ? Math.max(0, Math.floor((options.beatAt(n.t) + PHRASE_SNAP_BEATS) / PHRASE_BEATS)) : 0;
    let kind: FxKind;
    if (left) {
      kind = LEFT_TURN[phrase % LEFT_TURN.length];
      if ((kind === 'phaser' || kind === 'flanger') && beats < SWEEP_FROM_BEATS) kind = 'filter';
      if (kind === 'bitcrush' && !options.core) kind = 'filter';
    } else if (long) {
      // a break: nothing else played under the note (the note itself is the one start in it)
      const alone = firstAt(n.endT) - firstAt(n.t) === 1;
      kind = options.core && alone ? 'tapestop' : RIGHT_LONG_TURN[phrase % RIGHT_LONG_TURN.length];
    } else {
      kind = RIGHT_SHORT_TURN[phrase % RIGHT_SHORT_TURN.length];
      if (kind === 'retrigger' && options.retrigger === false) kind = 'gate';
    }
    // (a long note's gate chops on the beat's halves; a short one's, where it stands in for a retrigger, twice as fast)
    const stepMs =
      kind === 'gate'
        ? long
          ? 2 * quarter
          : quarter
        : kind === 'phaser'
          ? PHASER_BEATS * beat
          : kind === 'flanger'
            ? FLANGER_BEATS * beat
            : kind === 'sidechain'
              ? PUMP_BEATS * beat
              : kind === 'echo'
                ? ECHO_BEATS * beat
                : kind === 'tapestop'
                  ? Math.min(TAPE_SHARE * (n.endT - n.t), TAPE_MAX_BEATS * beat)
                  : quarter;
    cues.set(n.index, { note: n.index, kind, t0: n.t, t1: n.endT, stepMs });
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

/** Where a high-pass is at song time `songMs` of its note (Hz): rising from HPF_FROM_HZ to HPF_TOP_HZ, even in pitch (outside the note: at rest). */
export function riseHz(cue: Pick<FxCue, 't0' | 't1'>, songMs: number): number {
  if (!(cue.t1 > cue.t0) || songMs < cue.t0 || songMs >= cue.t1) return HPF_REST_HZ;
  return HPF_FROM_HZ * (HPF_TOP_HZ / HPF_FROM_HZ) ** ((songMs - cue.t0) / (cue.t1 - cue.t0));
}

/** What the rack needs of the music as it plays (audio/AudioEngine.ts). */
export interface FxSong {
  /** AudioContext time at which song time `songMs` plays. */
  contextTimeForSong(songMs: number): number;
  /** The song's buffer and where it sits on the song's timeline (null: no audio). */
  readonly songBuffer: AudioBuffer | null;
  readonly songPlacement: { originMs: number; rate: number };
  /**
   * Context time from which the bus carries the song as it plays from its last start (a pause's restart lays the
   * song anew on the context's time: before it, the bus held something else). None: from the beginning.
   */
  readonly playingSince?: number;
}

/** What is on, for the screen: each 0 while its effect is not on (or its note not yet begun). */
export interface FxVisual {
  /** The effects on (as `names`). */
  kinds: FxKind[];
  /** How far a low-pass is closed (0 open, 1 at FILTER_LOW_HZ), and how far a high-pass has risen (0..1). */
  lowpass: number;
  highpass: number;
  /** 1 while a gate has the music cut off. */
  gate: number;
  /** 1 while a retrigger is on; which repeat of its slice plays (0: the slice itself; -1: none) and how far into it (0..1). */
  retrigger: number;
  slice: number;
  slicePhase: number;
  /** A phaser's or a flanger's sweep (-1..1). */
  sweep: number;
  /** 1 while a bitcrush is on. */
  bitcrush: number;
  /** 1 while an echo takes the music in, then the level of its repeats as they ring out. */
  echo: number;
  /** How far a sidechain's pump has the music down now (0..1 - DUCK_LOW). */
  sidechain: number;
  /** How far a tape stop has run down (0 at speed, 1 stopped). */
  tapeStop: number;
}

interface Active {
  cue: FxCue;
  /** A retrigger's second source and its envelope (no worklet). */
  loop?: AudioBufferSourceNode;
  slice?: GainNode;
  /** A phaser's or a flanger's sweep, and its nodes from the first (fed by `mix`) on. */
  lfo?: OscillatorNode;
  nodes?: AudioNode[];
  /** Laid on the worklet. */
  core?: boolean;
}

export class FxRack {
  /** The music comes in here and goes out there. */
  readonly input: GainNode;
  readonly output: GainNode;
  private readonly ctx: BaseAudioContext;
  private readonly song: FxSong;
  private readonly core: FxCore | null;
  private readonly main: GainNode;
  private readonly dry: GainNode;
  private readonly wet: GainNode;
  private readonly filter: BiquadFilterNode;
  private readonly hpf: BiquadFilterNode;
  /** The music through the filters, and past them (one of the two at full: see the file's head). */
  private readonly filtered: GainNode;
  private readonly unfiltered: GainNode;
  private readonly gate: GainNode;
  /** Where the music, its effects' path and a retrigger's slice meet; then the music past a phaser or flanger and through it. */
  private readonly mix: GainNode;
  private readonly modDry: GainNode;
  private readonly modWet: GainNode;
  private readonly post: GainNode;
  /** A sidechain's pump. */
  private readonly duck: GainNode;
  /** An echo: what goes into it, its repeats (through its tone, back into itself), and what of them is heard. */
  private readonly echoSend: GainNode;
  private readonly echoDelay: DelayNode;
  private readonly echoTone: BiquadFilterNode;
  private readonly echoFeedback: GainNode;
  private readonly echoReturn: GainNode;
  private readonly active = new Map<number, Active>();
  /** The last echo's end (song ms) and its repeat: its tail, for the screen. */
  private echoTail: { from: number; stepMs: number } | null = null;
  private readonly visual: FxVisual = {
    kinds: [],
    lowpass: 0,
    highpass: 0,
    gate: 0,
    retrigger: 0,
    slice: -1,
    slicePhase: 0,
    sweep: 0,
    bitcrush: 0,
    echo: 0,
    sidechain: 0,
    tapeStop: 0,
  };

  /** `core`: the worklet (audio/fxCore.ts; null: none), which the rack then owns. */
  constructor(ctx: BaseAudioContext, song: FxSong, core: FxCore | null = null) {
    this.ctx = ctx;
    this.song = song;
    this.core = core;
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
    this.hpf = ctx.createBiquadFilter();
    this.hpf.type = 'highpass';
    this.hpf.frequency.value = HPF_REST_HZ;
    this.hpf.Q.value = HPF_Q;
    this.filtered = ctx.createGain();
    this.filtered.gain.value = 0;
    this.unfiltered = ctx.createGain();
    this.gate = ctx.createGain();
    this.mix = ctx.createGain();
    this.modDry = ctx.createGain();
    this.modWet = ctx.createGain();
    this.modWet.gain.value = 0;
    this.post = ctx.createGain();
    this.duck = ctx.createGain();
    this.echoSend = ctx.createGain();
    this.echoSend.gain.value = 0;
    this.echoDelay = ctx.createDelay(ECHO_MAX_S);
    this.echoTone = ctx.createBiquadFilter();
    this.echoTone.type = 'lowpass';
    this.echoTone.frequency.value = ECHO_TONE_HZ;
    this.echoFeedback = ctx.createGain();
    this.echoFeedback.gain.value = ECHO_FEEDBACK;
    this.echoReturn = ctx.createGain();
    this.echoReturn.gain.value = ECHO_RETURN;
    if (core) this.input.connect(core.node).connect(this.main);
    else this.input.connect(this.main);
    this.main.connect(this.dry);
    this.dry.connect(this.mix);
    this.main.connect(this.filter);
    this.filter.connect(this.hpf);
    this.hpf.connect(this.filtered);
    this.filtered.connect(this.gate);
    this.main.connect(this.unfiltered);
    this.unfiltered.connect(this.gate);
    this.gate.connect(this.wet);
    this.wet.connect(this.mix);
    this.mix.connect(this.modDry);
    this.modDry.connect(this.post);
    this.modWet.connect(this.post);
    this.post.connect(this.duck);
    this.duck.connect(this.output);
    this.post.connect(this.echoSend);
    this.echoSend.connect(this.echoDelay);
    this.echoDelay.connect(this.echoTone);
    this.echoTone.connect(this.echoFeedback);
    this.echoFeedback.connect(this.echoDelay);
    this.echoDelay.connect(this.echoReturn);
    this.echoReturn.connect(this.output);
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
   * Where the music goes, from now on, for the effects that are on: over to the effects' path (a filter or a gate)
   * or back to its own, through the filters or past them, and turned down under each retrigger from its note's
   * start to its end; half through a phaser or flanger from its note's start to its end. All of it is laid anew
   * (what was laid for later is taken off first), so it holds whatever was caught early or let go since it was
   * last laid.
   */
  private route(): void {
    const now = this.ctx.currentTime;
    const filter = this.count('filter') + this.count('hpf') > 0;
    const wet = filter || this.count('gate') > 0;
    for (const gain of [this.wet, this.dry, this.filtered, this.unfiltered, this.main, this.modDry, this.modWet]) gain.gain.cancelScheduledValues(now);
    this.wet.gain.setTargetAtTime(wet ? 1 : 0, now, FADE_S);
    this.dry.gain.setTargetAtTime(wet ? 0 : 1, now, FADE_S);
    // (past the filter as it opens, at its opening's pace: the two are the same sound by then)
    this.filtered.gain.setTargetAtTime(filter ? 1 : 0, now, filter ? FADE_S : FILTER_OPEN_S);
    this.unfiltered.gain.setTargetAtTime(filter ? 0 : 1, now, filter ? FADE_S : FILTER_OPEN_S);
    const at = (songMs: number) => Math.max(now, this.song.contextTimeForSong(songMs));
    // the song itself: down under a retrigger from its note's start (now, where that is past) to its end, held on
    // or not (a release is only known a moment after the end: the beat after the note keeps its start)
    const loops = [...this.active.values()].filter((a) => a.loop).map((a) => [at(a.cue.t0), at(a.cue.t1)] as const);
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
    // half the music through a phaser or flanger, from the first one's start to the last one's end
    const mods = [...this.active.values()].filter((a) => a.lfo);
    if (mods.length === 0) {
      this.modDry.gain.setTargetAtTime(1, now, FADE_S);
      this.modWet.gain.setTargetAtTime(0, now, FADE_S);
    } else {
      const from = Math.min(...mods.map((a) => at(a.cue.t0)));
      const to = Math.max(...mods.map((a) => at(a.cue.t1)));
      this.modDry.gain.setTargetAtTime(1 - MOD_MIX, from, FADE_S);
      this.modWet.gain.setTargetAtTime(MOD_MIX, from, FADE_S);
      this.modDry.gain.setTargetAtTime(1, to, FADE_S);
      this.modWet.gain.setTargetAtTime(0, to, FADE_S);
    }
  }

  /**
   * The song time the context is rendering at context time `now` (ms). What is laid on the audio is laid on this:
   * the song time heard now is behind it by the output's delay, and an effect laid by that would be off its own
   * grid by as much.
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
    } else if (cue.kind === 'hpf') {
      // up from the note's start to its end (even in pitch), then open at once: the music's bottom back on the beat after
      const f = this.hpf.frequency;
      const held = Math.max(HPF_REST_HZ, f.value);
      f.cancelScheduledValues(now);
      f.setValueAtTime(held, now);
      if (songNow < cue.t0) f.exponentialRampToValueAtTime(HPF_FROM_HZ, at(cue.t0));
      else {
        // (joined late: up, quickly, to where its rise is by then)
        const joinMs = Math.min(cue.t1, songNow + FILTER_JOIN_S * 1000 * song.songPlacement.rate);
        f.exponentialRampToValueAtTime(Math.max(held, riseHz(cue, joinMs)), Math.min(end, now + FILTER_JOIN_S));
      }
      f.exponentialRampToValueAtTime(HPF_TOP_HZ, end);
      f.setTargetAtTime(HPF_REST_HZ, end, FILTER_OPEN_S);
    } else if (cue.kind === 'gate') {
      this.steps(this.gate.gain, cue, songNow, GATE_ON, at, 1, EDGE_S);
      // the note's end opens it again, held on or not
      this.gate.gain.setTargetAtTime(1, end, EDGE_S);
    } else if (cue.kind === 'retrigger' || cue.kind === 'tapestop' || cue.kind === 'bitcrush') {
      if (this.core) {
        if (!this.layCore(cue, now)) return;
        entry.core = true;
      } else if (cue.kind === 'retrigger') {
        if (!this.layLoop(entry, songNow, at, end)) return;
      } else return;
    } else if (cue.kind === 'phaser' || cue.kind === 'flanger') {
      this.laySweep(entry, at);
    } else if (cue.kind === 'echo') {
      const d = this.echoDelay.delayTime;
      d.cancelScheduledValues(now);
      d.setValueAtTime(Math.min(ECHO_MAX_S, cue.stepMs / 1000 / song.songPlacement.rate), now);
      // (its repeats heard again, if a pause had taken them off)
      for (const [gain, level] of [
        [this.echoFeedback, ECHO_FEEDBACK],
        [this.echoReturn, ECHO_RETURN],
      ] as const) {
        gain.gain.cancelScheduledValues(now);
        gain.gain.setTargetAtTime(level, now, FADE_S);
      }
      const send = this.echoSend.gain;
      send.cancelScheduledValues(now);
      send.setTargetAtTime(1, at(cue.t0), FADE_S);
      // nothing new goes in after the note's end, held on or not; what is in it rings out
      send.setTargetAtTime(0, end, EDGE_S);
      this.echoTail = null;
    } else {
      this.pump(cue, songNow, at);
      this.duck.gain.setTargetAtTime(1, end, EDGE_S);
    }
    this.active.set(cue.note, entry);
    this.route();
  }

  /**
   * A worklet effect laid from its note's start to its end. Where the worklet does not have the music of the
   * note's start (the song laid anew since, by a pause's restart, or longer ago than it keeps), it starts from
   * where it has: a retrigger from its next slice on the note's grid. False: none of the note left.
   */
  private layCore(cue: FxCue, now: number): boolean {
    const core = this.core as FxCore;
    const { rate } = this.song.songPlacement;
    const since = Math.max(this.song.playingSince ?? -Infinity, now - FxCoreDsp.RING_SEC + 0.25);
    const kept = this.rendering(since);
    let t0 = cue.t0;
    if (t0 < kept) t0 = cue.kind === 'retrigger' ? t0 + Math.ceil((kept - t0) / cue.stepMs) * cue.stepMs : kept;
    if (t0 >= cue.t1) return false;
    const from = this.song.contextTimeForSong(t0);
    const to = this.song.contextTimeForSong(cue.t1);
    const id = cue.note;
    if (cue.kind === 'retrigger') core.post({ type: 'retrigger', id, from, to, step: cue.stepMs / 1000 / rate, on: RETRIGGER_ON });
    else if (cue.kind === 'tapestop') core.post({ type: 'tapestop', id, from, to, run: cue.stepMs / 1000 / rate });
    else core.post({ type: 'bitcrush', id, from, to, hz: CRUSH_HZ, bits: CRUSH_BITS });
    return true;
  }

  /** A retrigger with no worklet: its slice from a second source on the song's buffer. False: no audio to repeat. */
  private layLoop(entry: Active, songNow: number, at: (songMs: number) => number, end: number): boolean {
    const { cue } = entry;
    const { songBuffer: buffer, songPlacement: placement } = this.song;
    // (a play with no audio has nothing to repeat)
    if (!buffer) return false;
    const sliceSec = cue.stepMs / 1000 / placement.rate;
    const first = Math.max(0, (cue.t0 - placement.originMs) / 1000 / placement.rate);
    if (first + sliceSec >= buffer.duration) return false;
    const loop = this.ctx.createBufferSource();
    loop.buffer = buffer;
    loop.loop = true;
    loop.loopStart = first;
    loop.loopEnd = first + sliceSec;
    const slice = this.ctx.createGain();
    slice.gain.value = 0;
    loop.connect(slice);
    slice.connect(this.mix);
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
    return true;
  }

  /**
   * A phaser (all-pass stages swept up and down in pitch) or a flanger (a short delay swept):
   * its own nodes from `mix` to `modWet`, swept once every `stepMs` from its note's start. They go as its sweep
   * stops: at the note's end or as it is let go of.
   */
  private laySweep(entry: Active, at: (songMs: number) => number): void {
    const { ctx } = this;
    const { cue } = entry;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = (1000 * this.song.songPlacement.rate) / cue.stepMs;
    const depth = ctx.createGain();
    lfo.connect(depth);
    const nodes: AudioNode[] = [];
    if (cue.kind === 'phaser') {
      depth.gain.value = PHASER_CENTS;
      let into: AudioNode = this.mix;
      for (let i = 0; i < PHASER_STAGES; i++) {
        const stage = ctx.createBiquadFilter();
        stage.type = 'allpass';
        stage.frequency.value = PHASER_HZ;
        stage.Q.value = PHASER_Q;
        depth.connect(stage.detune);
        into.connect(stage);
        nodes.push(stage);
        into = stage;
      }
      into.connect(this.modWet);
    } else {
      depth.gain.value = FLANGER_DEPTH_S;
      const delay = ctx.createDelay(0.05);
      delay.delayTime.value = FLANGER_DELAY_S;
      depth.connect(delay.delayTime);
      this.mix.connect(delay);
      delay.connect(this.modWet);
      nodes.push(delay);
    }
    lfo.start(at(cue.t0));
    lfo.stop(at(cue.t1) + 0.05);
    lfo.onended = () => {
      try {
        this.mix.disconnect(nodes[0]);
      } catch {
        // (the rack disposed first: `mix` has nothing left connected, and a named disconnect throws)
      }
      for (const node of [lfo, depth, ...nodes]) node.disconnect();
    };
    entry.lfo = lfo;
    entry.nodes = nodes;
  }

  /**
   * A sidechain's pump on `duck`: down at each beat of the note's grid from `songNow` to its end, back up through
   * the rest of the beat. Before the note (caught early) it rests at 1.
   */
  private pump(cue: FxCue, songNow: number, at: (songMs: number) => number): void {
    const now = this.ctx.currentTime;
    const gain = this.duck.gain;
    const step = cue.stepMs;
    const hold = DUCK_HOLD * step;
    const back = (DUCK_BACK * step) / 1000 / this.song.songPlacement.rate;
    gain.cancelScheduledValues(now);
    const early = songNow < cue.t0;
    const first = early ? 0 : Math.floor((songNow - cue.t0) / step);
    if (early) gain.setTargetAtTime(1, now, EDGE_S);
    else gain.setTargetAtTime(songNow - (cue.t0 + first * step) < hold ? DUCK_LOW : 1, now, songNow - (cue.t0 + first * step) < hold ? DUCK_DOWN_S : back);
    for (let k = first; cue.t0 + k * step < cue.t1; k++) {
      const down = cue.t0 + k * step;
      const up = down + hold;
      if (down > songNow) gain.setTargetAtTime(DUCK_LOW, at(down), DUCK_DOWN_S);
      if (up > songNow && up < cue.t1) gain.setTargetAtTime(1, at(up), back);
    }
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

  /** The long note is let go of, missed or over: its effect goes, and the music is as it was. */
  release(note: number): void {
    const entry = this.active.get(note);
    if (!entry) return;
    this.active.delete(note);
    const now = this.ctx.currentTime;
    const { cue } = entry;
    if (entry.core) this.core?.post({ type: 'release', id: note });
    else if ((cue.kind === 'filter' || cue.kind === 'hpf') && this.count(cue.kind) === 0) {
      // (opened from where it is: with what was to come taken off, a ramp under way would fall back to the
      // value it began from, the top open in an instant under the crossfade)
      const f = (cue.kind === 'filter' ? this.filter : this.hpf).frequency;
      const held = f.value;
      f.cancelScheduledValues(now);
      f.setValueAtTime(held, now);
      f.setTargetAtTime(cue.kind === 'filter' ? FILTER_OPEN_HZ : HPF_REST_HZ, now, FILTER_OPEN_S);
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
    } else if (entry.lfo) {
      // (its nodes go once the music has crossfaded back past it)
      try {
        entry.lfo.stop(now + 0.05);
      } catch {
        // already stopped
      }
    } else if (cue.kind === 'echo' && this.count('echo') === 0) {
      this.echoSend.gain.cancelScheduledValues(now);
      this.echoSend.gain.setTargetAtTime(0, now, EDGE_S);
      this.echoTail = { from: Math.min(cue.t1, this.rendering(now)), stepMs: cue.stepMs };
    } else if (cue.kind === 'sidechain' && this.count('sidechain') === 0) {
      this.duck.gain.cancelScheduledValues(now);
      this.duck.gain.setTargetAtTime(1, now, EDGE_S);
    }
    this.route();
  }

  /** Every effect off (a pause, the play's end), and an echo's repeats silenced: the music as it is. */
  releaseAll(): void {
    for (const note of [...this.active.keys()]) this.release(note);
    const now = this.ctx.currentTime;
    for (const gain of [this.echoSend, this.echoFeedback, this.echoReturn]) {
      gain.gain.cancelScheduledValues(now);
      gain.gain.setTargetAtTime(0, now, EDGE_S);
    }
    this.echoTail = null;
    this.core?.post({ type: 'releaseAll' });
  }

  /**
   * What is on at song time `songMs` (the one heard), for the screen: worked out from the notes' grids, as the
   * audio has it then. The same object each call.
   */
  visualAt(songMs: number): FxVisual {
    const v = this.visual;
    v.kinds.length = 0;
    v.lowpass = 0;
    v.highpass = 0;
    v.gate = 0;
    v.retrigger = 0;
    v.slice = -1;
    v.slicePhase = 0;
    v.sweep = 0;
    v.bitcrush = 0;
    v.echo = 0;
    v.sidechain = 0;
    v.tapeStop = 0;
    for (const { cue } of this.active.values()) {
      v.kinds.push(cue.kind);
      if (songMs < cue.t0 || songMs >= cue.t1) continue;
      const into = songMs - cue.t0;
      const phase = (into % cue.stepMs) / cue.stepMs;
      if (cue.kind === 'filter') v.lowpass = Math.max(v.lowpass, Math.log(FILTER_OPEN_HZ / sweepHz(cue, songMs)) / Math.log(FILTER_OPEN_HZ / FILTER_LOW_HZ));
      else if (cue.kind === 'hpf') v.highpass = Math.max(v.highpass, into / (cue.t1 - cue.t0));
      else if (cue.kind === 'gate') v.gate = phase >= GATE_ON ? 1 : v.gate;
      else if (cue.kind === 'retrigger') {
        v.retrigger = 1;
        v.slice = Math.floor(into / cue.stepMs);
        v.slicePhase = phase;
      } else if (cue.kind === 'phaser' || cue.kind === 'flanger') v.sweep = Math.sin(2 * Math.PI * phase);
      else if (cue.kind === 'bitcrush') v.bitcrush = 1;
      else if (cue.kind === 'echo') v.echo = 1;
      else if (cue.kind === 'sidechain') v.sidechain = Math.max(v.sidechain, (1 - DUCK_LOW) * (phase < DUCK_HOLD ? 1 : Math.exp(-(phase - DUCK_HOLD) / DUCK_BACK)));
      else v.tapeStop = Math.min(1, into / cue.stepMs);
    }
    if (v.echo === 0 && this.echoTail && songMs > this.echoTail.from) {
      const level = ECHO_FEEDBACK ** ((songMs - this.echoTail.from) / this.echoTail.stepMs);
      v.echo = level < 0.02 ? 0 : level;
    }
    return v;
  }

  dispose(): void {
    this.releaseAll();
    for (const node of [
      this.input,
      this.main,
      this.dry,
      this.wet,
      this.filter,
      this.hpf,
      this.filtered,
      this.unfiltered,
      this.gate,
      this.mix,
      this.modDry,
      this.modWet,
      this.post,
      this.duck,
      this.echoSend,
      this.echoDelay,
      this.echoTone,
      this.echoFeedback,
      this.echoReturn,
      this.output,
    ])
      node.disconnect();
    this.core?.dispose();
  }
}
