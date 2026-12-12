/**
 * FX 사운드's sample-level effects (audio/fxRack.ts): the ones Web Audio's own nodes cannot make, run on the audio
 * thread in an AudioWorklet over the whole music bus (the song and its keysounds together, after the music's level):
 *
 *   retrigger   the slice of the music at the note's start, repeated on the note's grid (the first 70% of each)
 *   tape stop   the music runs down like a tape whose motor stops, slower and lower to silence, until the note's end
 *   bitcrush    the music at a lower sample rate and in fewer steps of level
 *
 * The worklet keeps the last RING_SEC of the bus, so an effect caught a little late still starts where its note
 * does: what it needs of the music is in what was kept. A retrigger keeps its own slice as it comes, so a long
 * note repeats it for as long as it is held. With no effect on, what comes in goes out as it is, sample for sample.
 *
 * Every time comes as context seconds and is laid on the context's frames, so an effect lands where the rack laid
 * it however late its message reaches the audio thread. An effect comes on with a FADE_S crossfade from the music
 * and goes with an EDGE_S one.
 *
 * `FxCoreDsp` is all of it, in one class that refers to nothing outside itself: the worklet's code is that class's
 * own source (`fxCoreSource`), so the unit tests run the very code the audio thread does.
 */

export type FxCoreKind = 'retrigger' | 'tapestop' | 'bitcrush';

/** What the rack asks of the worklet. Times in context seconds; `id` is the long note's. */
export type FxCoreCommand =
  | { type: 'retrigger'; id: number; from: number; to: number; /** the slice (s) */ step: number; /** how much of each repeat sounds */ on: number }
  | { type: 'tapestop'; id: number; from: number; to: number; /** how long it takes to come to a stop (s) */ run: number }
  | { type: 'bitcrush'; id: number; from: number; to: number; /** the rate it holds the music at (Hz) */ hz: number; bits: number }
  | { type: 'release'; id: number }
  | { type: 'releaseAll' };

interface CoreFx {
  id: number;
  kind: FxCoreKind;
  /** Frames (since the context's start) it is on over, and the frame it was let go of at (Infinity: held). */
  from: number;
  to: number;
  release: number;
  /** How far over to the effect the music is (0..1). */
  mix: number;
  /** retrigger: the slice's length (frames), the share of it that sounds, its chop's level, the slice itself (two channels), and how much of it is taken. */
  step: number;
  on: number;
  env: number;
  slice: Float32Array[];
  taken: number;
  /** tapestop: frames to a stop. */
  run: number;
  /** bitcrush: frames each level is held for, steps of level on each side of zero, and the level held (two channels). */
  hold: number;
  levels: number;
  held: number[];
}

export class FxCoreDsp {
  /** How much of the bus is kept (s): more than a late catch, and twice the longest run-down (which falls behind by half of it). */
  static readonly RING_SEC = 4;
  static readonly MAX_RUN_SEC = 3;
  static readonly FADE_S = 0.004;
  static readonly EDGE_S = 0.002;
  /** A tape's level falls with its speed under this share of it (above: as it was). */
  static readonly TAPE_FADE = 0.4;

  readonly rate: number;
  private readonly size: number;
  private readonly ring: Float32Array[];
  /** One frame past the last written into the ring. */
  private written = 0;
  /** The effects laid, the rhythmic ones (retrigger, tape stop) before the bitcrush that sounds over them. */
  private fx: CoreFx[] = [];
  /** Per-frame steps of a one-pole glide with the FADE_S and EDGE_S time constants. */
  private readonly fade: number;
  private readonly edge: number;
  /** MAX_RUN_SEC and TAPE_FADE, read once: nothing below names the class (a bundler may rename it; see fxCoreSource). */
  private readonly maxRun: number;
  private readonly tapeFade: number;

  constructor(rate: number) {
    const k = this.constructor as typeof FxCoreDsp;
    this.rate = rate;
    this.size = Math.ceil(k.RING_SEC * rate);
    this.ring = [new Float32Array(this.size), new Float32Array(this.size)];
    this.fade = 1 - Math.exp(-1 / (k.FADE_S * rate));
    this.edge = 1 - Math.exp(-1 / (k.EDGE_S * rate));
    this.maxRun = k.MAX_RUN_SEC;
    this.tapeFade = k.TAPE_FADE;
  }

  /** The effects laid now (on, or still to come, or still going), by kind. */
  get kinds(): FxCoreKind[] {
    return this.fx.map((e) => e.kind);
  }

  /** `frame`: the context's frame as the command arrives (the next to be rendered). */
  command(c: FxCoreCommand, frame: number): void {
    if (c.type === 'releaseAll') {
      for (const e of this.fx) e.release = Math.min(e.release, frame);
      return;
    }
    if (c.type === 'release') {
      for (const e of this.fx) if (e.id === c.id) e.release = Math.min(e.release, frame);
      return;
    }
    this.fx = this.fx.filter((e) => e.id !== c.id);
    const from = Math.round(c.from * this.rate);
    const e: CoreFx = {
      id: c.id,
      kind: c.type,
      from,
      to: Math.max(from, Math.round(c.to * this.rate)),
      release: Infinity,
      mix: 0,
      step: 1,
      on: 1,
      env: 1,
      slice: [],
      taken: 0,
      run: 1,
      hold: 1,
      levels: 1,
      held: [0, 0],
    };
    if (c.type === 'retrigger') {
      e.step = Math.max(1, Math.round(c.step * this.rate));
      e.on = Math.min(1, Math.max(0, c.on));
      e.slice = [new Float32Array(e.step), new Float32Array(e.step)];
      // caught late: the part of the slice already played is in the ring
      const oldest = this.written - this.size;
      while (e.taken < e.step && from + e.taken < this.written) {
        const f = from + e.taken;
        if (f >= oldest && f >= 0) {
          e.slice[0][e.taken] = this.ring[0][f % this.size];
          e.slice[1][e.taken] = this.ring[1][f % this.size];
        }
        e.taken++;
      }
    } else if (c.type === 'tapestop') {
      e.run = Math.max(1, Math.round(Math.min(this.maxRun, c.run) * this.rate));
    } else {
      e.hold = Math.max(1, Math.round(this.rate / Math.max(1, c.hz)));
      e.levels = 2 ** (Math.max(1, Math.min(16, Math.round(c.bits))) - 1);
    }
    this.fx.push(e);
    this.fx.sort((a, b) => (a.kind === 'bitcrush' ? 1 : 0) - (b.kind === 'bitcrush' ? 1 : 0));
  }

  /**
   * One block: `input` (no channel: silence; one: both sides alike) into `output` (one or two channels), its first
   * frame `frame`.
   */
  process(input: readonly Float32Array[], output: Float32Array[], frame: number): void {
    const outL = output[0];
    const outR = output.length > 1 ? output[1] : null;
    const inL = input.length > 0 ? input[0] : null;
    const inR = input.length > 1 ? input[1] : inL;
    const size = this.size;
    const ringL = this.ring[0];
    const ringR = this.ring[1];
    const n = outL.length;
    for (let i = 0; i < n; i++) {
      const f = frame + i;
      const xl = inL ? inL[i] : 0;
      const xr = inR ? inR[i] : 0;
      const w = f % size;
      ringL[w] = xl;
      ringR[w] = xr;
      this.written = f + 1;
      let l = xl;
      let r = xr;
      for (let j = 0; j < this.fx.length; j++) {
        const e = this.fx[j];
        const into = f - e.from;
        // a retrigger's slice is taken in as it plays, whether it is heard yet or not
        if (e.kind === 'retrigger' && into >= 0 && into < e.step && into >= e.taken) {
          e.slice[0][into] = xl;
          e.slice[1][into] = xr;
          e.taken = into + 1;
        }
        const on = into >= 0 && f < e.to && f < e.release;
        e.mix += ((on ? 1 : 0) - e.mix) * (on ? this.fade : this.edge);
        if (!on && e.mix < 1e-5) {
          e.mix = 0;
          continue;
        }
        let wl = 0;
        let wr = 0;
        if (e.kind === 'retrigger') {
          const at = into < 0 ? 0 : into % e.step;
          e.env += ((at < e.on * e.step ? 1 : 0) - e.env) * this.edge;
          wl = e.env * e.slice[0][at];
          wr = e.env * e.slice[1][at];
        } else if (e.kind === 'tapestop') {
          const x = into < 0 ? 0 : into;
          if (x < e.run) {
            const speed = 1 - x / e.run;
            // where the tape is: it has played the integral of its speed since it began to slow
            const pos = e.from + x - (x * x) / (2 * e.run);
            const p0 = Math.floor(pos);
            const k = pos - p0;
            const level = speed < this.tapeFade ? speed / this.tapeFade : 1;
            const a = ((p0 % size) + size) % size;
            const b = (a + 1) % size;
            wl = level * (ringL[a] + k * (ringL[b] - ringL[a]));
            wr = level * (ringR[a] + k * (ringR[b] - ringR[a]));
          }
        } else {
          if (f % e.hold === 0 || into === 0) {
            e.held[0] = Math.round(l * e.levels) / e.levels;
            e.held[1] = Math.round(r * e.levels) / e.levels;
          }
          wl = e.held[0];
          wr = e.held[1];
        }
        l += (wl - l) * e.mix;
        r += (wr - r) * e.mix;
      }
      outL[i] = l;
      if (outR) outR[i] = r;
    }
    // what is over and silent is let go of (the list is only made anew then: nothing is allocated block by block)
    const end = frame + n;
    let over = false;
    for (let j = 0; j < this.fx.length; j++) {
      const e = this.fx[j];
      if (e.mix === 0 && (end >= e.to || end >= e.release)) over = true;
    }
    if (over) this.fx = this.fx.filter((e) => e.mix > 0 || (end < e.to && end < e.release));
  }
}

/** The worklet's processor name. */
export const FX_CORE = 'grg-fx-core';

/**
 * The worklet module's code: FxCoreDsp's own source, and a processor that feeds it the bus. A `dispose` message
 * ends the processor (its process() returns false), so a play's worklet goes with the play. (The source is taken
 * as an expression and named here: a bundler may rename or minify the class, and nothing in it names itself.)
 */
export function fxCoreSource(): string {
  return `const FxCoreDsp = (${FxCoreDsp.toString()});
class FxCoreProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.dsp = new FxCoreDsp(sampleRate);
    this.alive = true;
    this.port.onmessage = (e) => {
      if (e.data && e.data.type === 'dispose') this.alive = false;
      else this.dsp.command(e.data, currentFrame);
    };
  }
  process(inputs, outputs) {
    if (!this.alive) return false;
    this.dsp.process(inputs[0] || [], outputs[0], currentFrame);
    return true;
  }
}
registerProcessor(${JSON.stringify(FX_CORE)}, FxCoreProcessor);
`;
}

/** The worklet on a context: lays the rack's commands on it. */
export interface FxCore {
  readonly node: AudioNode;
  post(command: FxCoreCommand): void;
  /** Ends the worklet's processor and takes it out of the graph. */
  dispose(): void;
}

const loading = new WeakMap<BaseAudioContext, Promise<boolean>>();
const loaded = new WeakSet<BaseAudioContext>();

/**
 * Adds the worklet's module to `ctx` (once): true once it can be made there. False where there is no AudioWorklet
 * (or the module is refused): FX 사운드 then plays what Web Audio's own nodes make.
 */
export function loadFxCore(ctx: BaseAudioContext): Promise<boolean> {
  let done = loading.get(ctx);
  if (!done) {
    const worklet = (ctx as { audioWorklet?: AudioWorklet }).audioWorklet;
    if (!worklet || typeof AudioWorkletNode === 'undefined' || typeof Blob === 'undefined' || typeof URL.createObjectURL !== 'function') {
      done = Promise.resolve(false);
    } else {
      const url = URL.createObjectURL(new Blob([fxCoreSource()], { type: 'text/javascript' }));
      done = worklet.addModule(url).then(
        () => {
          loaded.add(ctx);
          return true;
        },
        () => false,
      );
      void done.finally(() => URL.revokeObjectURL(url));
    }
    loading.set(ctx, done);
  }
  return done;
}

/** Whether the worklet's module is on `ctx` by now. */
export function fxCoreLoaded(ctx: BaseAudioContext): boolean {
  return loaded.has(ctx);
}

/** A worklet on `ctx` (null: its module is not there, or the node could not be made). */
export function createFxCore(ctx: BaseAudioContext): FxCore | null {
  if (!fxCoreLoaded(ctx)) return null;
  try {
    const node = new AudioWorkletNode(ctx, FX_CORE, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
    return {
      node,
      post: (command) => node.port.postMessage(command),
      dispose: () => {
        node.port.postMessage({ type: 'dispose' });
        node.disconnect();
      },
    };
  } catch {
    return null;
  }
}
