import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFxCore, FX_CORE, FxCoreDsp, fxCoreLoaded, fxCoreSource, loadFxCore, type FxCoreCommand } from './fxCore';

/** A low rate keeps the numbers small: a frame is 1/8 ms. */
const RATE = 8000;
const BLOCK = 128;
/** The music: a tone with a slow wobble under it, so no two nearby frames are alike. */
const music = (f: number) => 0.5 * Math.sin(f * 0.37) + 0.2 * Math.sin(f * 0.011);

/**
 * Runs `dsp` from frame 0 for `frames`, block by block, on `music` (or `input`), with each command laid as its
 * frame comes (`at`: the frame it arrives at). Returns both output channels.
 */
function run(dsp: FxCoreDsp, frames: number, commands: [at: number, FxCoreCommand][] = [], input: (f: number) => number = music) {
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  const queue = [...commands].sort((a, b) => a[0] - b[0]);
  for (let at = 0; at < frames; at += BLOCK) {
    while (queue.length > 0 && queue[0][0] <= at) dsp.command(queue.shift()![1], at);
    const inp = Float32Array.from({ length: BLOCK }, (_, i) => input(at + i));
    const out = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
    dsp.process([inp], out, at);
    left.set(out[0].subarray(0, Math.min(BLOCK, frames - at)), at);
    right.set(out[1].subarray(0, Math.min(BLOCK, frames - at)), at);
  }
  return { left, right };
}

const s = (frames: number) => frames / RATE;

describe('the worklet’s effects', () => {
  it('lets the music through as it is, sample for sample, with no effect on and with one still to come', () => {
    const { left, right } = run(new FxCoreDsp(RATE), 4096, [[0, { type: 'retrigger', id: 1, from: s(5000), to: s(6000), step: s(400), on: 0.7 }]]);
    for (let f = 0; f < 4096; f++) {
      expect(left[f]).toBe(Math.fround(music(f)));
      expect(right[f]).toBe(left[f]);
    }
  });

  it('a retrigger repeats the slice at its note’s start, the first 70% of each repeat, to its end, and gives the music back there', () => {
    const from = 1024;
    const step = 400;
    const { left } = run(new FxCoreDsp(RATE), 4096, [[0, { type: 'retrigger', id: 1, from: s(from), to: s(from + 5 * step), step: s(step), on: 0.7 }]]);
    // the first time through, the slice is the music itself
    expect(left[from + 100]).toBeCloseTo(music(from + 100), 2);
    for (const k of [1, 2, 4]) {
      // each repeat: the slice again, well into its sounding part
      for (const j of [100, 200, 250]) expect(left[from + k * step + j]).toBeCloseTo(music(from + j), 2);
      // and silent at the end of it
      expect(Math.abs(left[from + k * step + 390])).toBeLessThan(0.01);
    }
    // the music back after the note's end
    for (const f of [from + 5 * step + 200, 4000]) expect(left[f]).toBeCloseTo(music(f), 3);
  });

  it('a retrigger caught late takes the part of its slice already played from what it kept', () => {
    const from = 1024;
    const step = 400;
    // laid 300 frames after the note's start
    const { left } = run(new FxCoreDsp(RATE), 3072, [[1324, { type: 'retrigger', id: 1, from: s(from), to: s(from + 4 * step), step: s(step), on: 0.7 }]]);
    // (from 100 frames into a repeat: its chop is all the way up again by then)
    for (const j of [100, 150, 250]) expect(left[from + 2 * step + j]).toBeCloseTo(music(from + j), 2);
  });

  it('a tape stop slows the music to a stop over its run-down, lower as it goes, and is silent after it until its note’s end', () => {
    const from = 1024;
    const runFrames = 1600;
    const to = from + 2400;
    const { left } = run(new FxCoreDsp(RATE), 4096, [[0, { type: 'tapestop', id: 1, from: s(from), to: s(to), run: s(runFrames) }]]);
    // half way down: at half speed, the tape has played 3/8 of the run-down
    const half = from + runFrames / 2;
    const pos = from + (3 * runFrames) / 8;
    expect(left[half]).toBeCloseTo(music(pos), 2);
    // where it is slower than 40% of its speed its level falls with it: at 20%, half the level
    const slow = from + Math.round(0.8 * runFrames);
    const at = slow - from;
    expect(left[slow]).toBeCloseTo(0.5 * music(from + at - (at * at) / (2 * runFrames)), 2);
    // stopped: silence until the note's end, then the music back as it is by then
    for (const f of [from + runFrames + 50, to - 10]) expect(Math.abs(left[f])).toBeLessThan(0.001);
    expect(left[to + 200]).toBeCloseTo(music(to + 200), 3);
  });

  it('a bitcrush holds the music a few frames at a time, in steps of level', () => {
    const from = 1024;
    // held at 2 kHz (4 frames), in 4 bits (steps of 1/8)
    const { left } = run(new FxCoreDsp(RATE), 2048, [[0, { type: 'bitcrush', id: 1, from: s(from), to: s(1800), hz: 2000, bits: 4 }]]);
    for (let f = from + 400; f < from + 600; f++) {
      const start = f - (f % 4);
      expect(left[f]).toBeCloseTo(Math.round(music(start) * 8) / 8, 3);
    }
  });

  it('lets an effect go at once as it is let go of, and the music is as it was', () => {
    const dsp = new FxCoreDsp(RATE);
    const { left } = run(dsp, 4096, [
      [0, { type: 'bitcrush', id: 1, from: s(1024), to: s(4000), hz: 2000, bits: 4 }],
      [1536, { type: 'release', id: 1 }],
    ]);
    for (let f = 1536 + 200; f < 4096; f++) expect(left[f]).toBe(Math.fround(music(f)));
    // and nothing is left of it
    expect(dsp.kinds).toEqual([]);
  });

  it('lets everything go on releaseAll', () => {
    const dsp = new FxCoreDsp(RATE);
    run(dsp, 1024, [
      [0, { type: 'tapestop', id: 1, from: s(100), to: s(5000), run: s(1000) }],
      [0, { type: 'bitcrush', id: 2, from: s(100), to: s(5000), hz: 2000, bits: 4 }],
    ]);
    expect(dsp.kinds).toEqual(['tapestop', 'bitcrush']);
    const { left } = run(dsp, 2048, [[1024, { type: 'releaseAll' }]]);
    for (let f = 1024 + 200; f < 2048; f++) expect(left[f]).toBe(Math.fround(music(f)));
    expect(dsp.kinds).toEqual([]);
  });

  it('plays one channel coming in on both sides, and silence where nothing comes in', () => {
    const dsp = new FxCoreDsp(RATE);
    const out = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
    dsp.process([Float32Array.from({ length: BLOCK }, (_, i) => music(i))], out, 0);
    expect(Array.from(out[1])).toEqual(Array.from(out[0]));
    dsp.process([], out, BLOCK);
    expect(out[0].every((x) => x === 0) && out[1].every((x) => x === 0)).toBe(true);
  });
});

describe('the worklet’s module', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is FxCoreDsp’s own source with nothing outside it: run as a module it registers a processor that plays the same', () => {
    let registered: { name: string; processor: new () => { port: { onmessage: (e: { data: unknown }) => void }; process: (i: Float32Array[][], o: Float32Array[][]) => boolean } } | null = null;
    vi.stubGlobal(
      'AudioWorkletProcessor',
      class {
        port = { onmessage: null as unknown };
      },
    );
    vi.stubGlobal('registerProcessor', (name: string, processor: never) => {
      registered = { name, processor };
    });
    vi.stubGlobal('sampleRate', RATE);
    vi.stubGlobal('currentFrame', 0);
    new Function(fxCoreSource())();
    expect(registered!.name).toBe(FX_CORE);
    const processor = new registered!.processor();
    const command: FxCoreCommand = { type: 'retrigger', id: 1, from: s(256), to: s(1024), step: s(200), on: 0.7 };
    processor.port.onmessage({ data: command });
    const dsp = new FxCoreDsp(RATE);
    dsp.command(command, 0);
    for (let at = 0; at < 1024; at += BLOCK) {
      vi.stubGlobal('currentFrame', at);
      const inp = Float32Array.from({ length: BLOCK }, (_, i) => music(at + i));
      const a = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
      const b = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
      expect(processor.process([[inp]], [a])).toBe(true);
      dsp.process([inp], b, at);
      expect(Array.from(a[0])).toEqual(Array.from(b[0]));
    }
    // a play's end: its processor ends with it
    processor.port.onmessage({ data: { type: 'dispose' } });
    expect(processor.process([[]], [[new Float32Array(BLOCK), new Float32Array(BLOCK)]])).toBe(false);
  });

  it('is added to a context once, and a worklet is made only once it is there', async () => {
    const added: string[] = [];
    const made: unknown[][] = [];
    vi.stubGlobal(
      'AudioWorkletNode',
      class {
        readonly port = { postMessage: () => undefined };
        constructor(...args: unknown[]) {
          made.push(args);
        }
        disconnect() {}
      },
    );
    const ctx = { audioWorklet: { addModule: async (url: string) => void added.push(url) } } as unknown as BaseAudioContext;
    expect(createFxCore(ctx)).toBeNull();
    const first = loadFxCore(ctx);
    expect(loadFxCore(ctx)).toBe(first);
    expect(await first).toBe(true);
    expect(added).toHaveLength(1);
    expect(fxCoreLoaded(ctx)).toBe(true);
    const core = createFxCore(ctx);
    expect(core).not.toBeNull();
    expect(made[0].slice(1)).toEqual([FX_CORE, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] }]);
  });

  it('is not there where the context has no AudioWorklet, or refuses the module: FX 사운드 then uses Web Audio’s own nodes', async () => {
    vi.stubGlobal('AudioWorkletNode', class {});
    expect(await loadFxCore({} as BaseAudioContext)).toBe(false);
    const refusing = { audioWorklet: { addModule: () => Promise.reject(new Error('refused')) } } as unknown as BaseAudioContext;
    expect(await loadFxCore(refusing)).toBe(false);
    expect([fxCoreLoaded(refusing), createFxCore(refusing)]).toEqual([false, null]);
  });
});
