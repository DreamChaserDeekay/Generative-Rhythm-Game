import { expect, test } from '@playwright/test';

// FX 사운드 as it sounds (src/audio/fxRack.ts, src/audio/fxCore.ts): the rack is run in the browser's own Web Audio,
// off line (rendered to a buffer faster than real time), and what comes out is measured. The unit tests say what
// the rack asks of the audio; this says what the audio then does.

interface Rendered {
  /** The level (RMS) of the output over each stretch asked for. */
  rms: number[];
  /** The share of each stretch's energy that is the high tone's. */
  high: number[];
  /** The largest step between two samples as the effect comes on and as it goes (a click would be one). */
  step: number;
  /** How alike the output is to itself one slice later, over the retrigger (1: the same). */
  repeat: number;
  /** The level of the high tone alone over each stretch asked for (0.25 as the song has it). */
  top: number[];
  /** The level of the low tone (300 Hz) alone over each stretch asked for. */
  low: number[];
  /** The level of a 2 kHz tone over each stretch (none in the song: what a bitcrush folds the 6 kHz one down to). */
  fold: number[];
  /** Zero crossings a second over each stretch (the pitch, roughly). */
  crossings: number[];
  /** How far the output is from the song as it is over each stretch (RMS of the difference, against the song's level). */
  off: number[];
  /** The largest difference between the output and the song as it is, anywhere. */
  maxOff: number;
}

type Kind = 'filter' | 'hpf' | 'phaser' | 'flanger' | 'bitcrush' | 'gate' | 'retrigger' | 'echo' | 'sidechain' | 'tapestop';

interface RenderOptions {
  /** When the cue is caught (s; 0.5 as it comes). */
  engageAt?: number;
  /** The song's high tone (Hz; 6 kHz as it comes). */
  highHz?: number;
  /** The note's end (s; 2.5 as it comes) and its step (ms; a gate's 250, others' 125 as it comes). */
  endAt?: number;
  stepMs?: number;
  /** With the worklet (src/audio/fxCore.ts). */
  core?: boolean;
  /** The high tone plays as a keysound (a second source into the rack) and the rack has no song buffer. */
  keysound?: boolean;
  /** The song is the low tone alone in two bursts (0.5–0.6 s and 1.8–1.9 s), silent between. */
  bursts?: boolean;
}

/**
 * A song of two tones (300 Hz and 6 kHz, each at 0.25) goes through the rack for 3 s; `kind`'s cue (none: no
 * effect at all) runs from 0.5 s to its end, is caught at 0.5 s and let go of at `releaseAt` (s). Measured over
 * `spans` (s).
 */
async function render(page: import('@playwright/test').Page, kind: Kind | null, releaseAt: number, spans: [number, number][], options: RenderOptions = {}): Promise<Rendered> {
  await page.goto('/');
  return page.evaluate(
    async ({ kind, releaseAt, spans, engageAt, highHz, endAt, stepMs, core, keysound, bursts }) => {
      const { FxRack } = (await import('/src/audio/fxRack.ts' as string)) as typeof import('../src/audio/fxRack');
      const fxCore = (await import('/src/audio/fxCore.ts' as string)) as typeof import('../src/audio/fxCore');
      // (a slice of 125 ms is a whole number of samples at this rate)
      const RATE = 48_000;
      const ctx = new OfflineAudioContext(1, 3 * RATE, RATE);
      const lowAt = (i: number) => {
        const t = i / RATE;
        return bursts && !((t >= 0.5 && t < 0.6) || (t >= 1.8 && t < 1.9)) ? 0 : 0.25 * Math.sin((2 * Math.PI * 300 * i) / RATE);
      };
      const highAt = (i: number) => (bursts ? 0 : 0.25 * Math.sin((2 * Math.PI * highHz * i) / RATE));
      // the song: a buffer of the two tones (or of the low one, the high one a keysound beside it), played from the
      // context's start (song time 0 at context time 0)
      const buffer = ctx.createBuffer(1, 3 * RATE, RATE);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = lowAt(i) + (keysound ? 0 : highAt(i));
      if (core && !(await fxCore.loadFxCore(ctx))) throw new Error('no worklet');
      const rack = new FxRack(
        ctx,
        { contextTimeForSong: (ms) => ms / 1000, songBuffer: keysound ? null : buffer, songPlacement: { originMs: 0, rate: 1 } },
        core ? fxCore.createFxCore(ctx) : null,
      );
      const sources = [buffer];
      if (keysound) {
        const key = ctx.createBuffer(1, 3 * RATE, RATE);
        const k = key.getChannelData(0);
        for (let i = 0; i < k.length; i++) k[i] = highAt(i);
        sources.push(key);
      }
      for (const b of sources) {
        const source = ctx.createBufferSource();
        source.buffer = b;
        source.connect(rack.input);
        source.start(0);
      }
      rack.output.connect(ctx.destination);
      if (kind) {
        const cue = { note: 1, kind, t0: 500, t1: endAt * 1000, stepMs: stepMs ?? (kind === 'gate' ? 250 : 125) };
        void ctx.suspend(engageAt).then(() => {
          rack.engage(cue);
          void ctx.resume();
        });
        void ctx.suspend(releaseAt).then(() => {
          rack.release(1);
          void ctx.resume();
        });
      }
      const out = (await ctx.startRendering()).getChannelData(0);
      const dry = (i: number) => lowAt(i) + highAt(i);
      const range = (from: number, to: number) => [Math.round(from * RATE), Math.round(to * RATE)];
      const tone = (hz: number, from: number, to: number) => {
        // the level of one tone over a stretch (Goertzel)
        const [a, b] = range(from, to);
        const w = (2 * Math.PI * hz) / RATE;
        let re = 0;
        let im = 0;
        for (let i = a; i < b; i++) {
          re += out[i] * Math.cos(w * i);
          im += out[i] * Math.sin(w * i);
        }
        return (2 * Math.hypot(re, im)) / (b - a);
      };
      const rms = spans.map(([from, to]) => {
        let sum = 0;
        const [a, b] = range(from, to);
        for (let i = a; i < b; i++) sum += out[i] * out[i];
        return Math.sqrt(sum / (b - a));
      });
      const high = spans.map(([from, to]) => {
        const [lo, hi] = [tone(300, from, to), tone(highHz, from, to)];
        return hi / Math.max(1e-9, lo + hi);
      });
      const top = spans.map(([from, to]) => tone(highHz, from, to));
      const low = spans.map(([from, to]) => tone(300, from, to));
      const fold = spans.map(([from, to]) => tone(2000, from, to));
      const crossings = spans.map(([from, to]) => {
        const [a, b] = range(from, to);
        let n = 0;
        for (let i = a + 1; i < b; i++) if (out[i - 1] < 0 !== out[i] < 0) n++;
        return n / (to - from);
      });
      const dryRms = Math.sqrt(2 * 0.25 * 0.25 * 0.5);
      const off = spans.map(([from, to]) => {
        let sum = 0;
        const [a, b] = range(from, to);
        for (let i = a; i < b; i++) sum += (out[i] - dry(i)) ** 2;
        return Math.sqrt(sum / (b - a)) / dryRms;
      });
      let maxOff = 0;
      for (let i = 0; i < out.length; i++) maxOff = Math.max(maxOff, Math.abs(out[i] - Math.fround(dry(i))));
      // the largest step from 5 ms before the effect comes on to 50 ms after, and the same about its going
      let step = 0;
      for (const at of [engageAt, releaseAt]) {
        for (let i = Math.round((at - 0.005) * RATE); i < Math.round((at + 0.05) * RATE); i++) step = Math.max(step, Math.abs(out[i] - out[i - 1]));
      }
      // how alike the output is to itself one slice (125 ms) later, from 0.75 s to 1.75 s
      const lag = Math.round(0.125 * RATE);
      let same = 0;
      let power = 0;
      for (let i = Math.round(0.75 * RATE); i < Math.round(1.75 * RATE); i++) {
        same += out[i] * out[i + lag];
        power += out[i] * out[i];
      }
      return { rms, high, step, repeat: same / Math.max(1e-9, power), top, low, fold, crossings, off, maxOff };
    },
    {
      kind,
      releaseAt,
      spans,
      engageAt: options.engageAt ?? 0.5,
      highHz: options.highHz ?? 6000,
      endAt: options.endAt ?? 2.5,
      stepMs: options.stepMs ?? null,
      core: options.core ?? false,
      keysound: options.keysound ?? false,
      bursts: options.bursts ?? false,
    },
  );
}

/** The song as it is: the two tones at 0.25 each. */
const DRY_RMS = Math.sqrt(2 * (0.25 * 0.25) * 0.5);
/** The largest step between two samples of the song as it is (the 6 kHz tone's and the 300 Hz one's together). */
const DRY_STEP = 0.25 * 2 * Math.sin((Math.PI * 6000) / 48_000) + 0.25 * 2 * Math.sin((Math.PI * 300) / 48_000);

test('a filter closes the song’s top over the note and opens it again; before and after, the song is as it is', async ({ page }) => {
  const r = await render(page, 'filter', 2.5, [
    [0.1, 0.4],
    [1.4, 1.6],
    [2.8, 2.98],
  ]);
  // before: both tones, at the song's own level
  expect(r.rms[0]).toBeCloseTo(DRY_RMS, 2);
  expect(r.high[0]).toBeCloseTo(0.5, 1);
  // at the note's middle the high tone is all but gone (the filter is down at 480 Hz), the low one there
  expect(r.high[1]).toBeLessThan(0.03);
  expect(r.rms[1]).toBeGreaterThan(0.12);
  // after: as before
  expect(r.rms[2]).toBeCloseTo(DRY_RMS, 2);
  expect(r.high[2]).toBeCloseTo(0.5, 1);
  // and nothing clicks on the way in or out
  expect(r.step).toBeLessThan(DRY_STEP * 1.15);
});

test('a filter let go of early gives the song back at once', async ({ page }) => {
  const r = await render(page, 'filter', 1.5, [[1.7, 2.4]]);
  expect(r.rms[0]).toBeCloseTo(DRY_RMS, 2);
  expect(r.high[0]).toBeCloseTo(0.5, 1);
});

test('a gate chops the song on the note’s grid: sounding for the first half of each step, silent for the second', async ({ page }) => {
  // steps of 250 ms from 0.5 s: on 0.500–0.625, off 0.625–0.750, on 0.750–0.875 …
  const r = await render(page, 'gate', 2.5, [
    [0.52, 0.61],
    [0.65, 0.74],
    [0.77, 0.86],
    [0.9, 0.99],
    [2.8, 2.98],
  ]);
  expect(r.rms[0]).toBeGreaterThan(0.9 * DRY_RMS);
  expect(r.rms[1]).toBeLessThan(0.02 * DRY_RMS);
  expect(r.rms[2]).toBeGreaterThan(0.9 * DRY_RMS);
  expect(r.rms[3]).toBeLessThan(0.02 * DRY_RMS);
  // after the note the song is whole again
  expect(r.rms[4]).toBeCloseTo(DRY_RMS, 2);
  // nor does the gate as it comes on and goes
  expect(r.step).toBeLessThan(DRY_STEP * 1.15);
});

test('a gate with no filter on chops the song as it is: its very top is not touched by the filter', async ({ page }) => {
  // a song whose high tone is at 15 kHz, where the filter, open, is not nothing (its resonance at 18 kHz): a gate
  // alone takes the song past the filter. Whole stretches of the tone's periods, inside the first and third steps' sounding halves.
  const r = await render(page, 'gate', 2.5, [[0.1, 0.4], [0.54, 0.6], [0.79, 0.85]], { highHz: 15_000 });
  expect(r.top[0]).toBeCloseTo(0.25, 3);
  expect(r.top[1]).toBeCloseTo(0.25, 2);
  expect(r.top[2]).toBeCloseTo(0.25, 2);
  expect(Math.abs(r.top[2] - r.top[0])).toBeLessThan(0.0025);
});

test('a filter joined past its note’s middle (held through a pause) is on for the rest of the note', async ({ page }) => {
  // the note runs from 0.5 s to 2.5 s (its middle at 1.5 s); it is joined at 1.8 s with the filter open, as a
  // pause leaves it. The song's top is then closed down within a moment, and opens with the note's own sweep.
  const r = await render(page, 'filter', 2.5, [[1.6, 1.78], [1.9, 2.0], [2.8, 2.98]], { engageAt: 1.8 });
  expect(r.high[0]).toBeCloseTo(0.5, 1);
  expect(r.high[1]).toBeLessThan(0.2);
  expect(r.rms[1]).toBeGreaterThan(0.12);
  // after the note the song is whole again
  expect(r.rms[2]).toBeCloseTo(DRY_RMS, 2);
  expect(r.high[2]).toBeCloseTo(0.5, 1);
  // and nothing clicks as the filter comes down: its corner goes over the high tone within the moment, and lifts
  // it by its resonance as it does (2.4 dB at the corner: a peak of 1.42), and by no more than that
  expect(r.step).toBeGreaterThan(DRY_STEP);
  expect(r.step).toBeLessThan(DRY_STEP * 1.42 * 1.05);
});

test('a retrigger repeats the slice at the note’s start, and the song comes back after it', async ({ page }) => {
  const r = await render(page, 'retrigger', 2.5, [
    [0.51, 0.58],
    [0.6, 0.62],
    [2.8, 2.98],
  ]);
  // each slice (125 ms) sounds for its first seven tenths, then a gap
  expect(r.rms[0]).toBeGreaterThan(0.85 * DRY_RMS);
  expect(r.rms[1]).toBeLessThan(0.05 * DRY_RMS);
  // the same slice over and over: the output is like itself one slice later
  expect(r.repeat).toBeGreaterThan(0.97);
  expect(r.rms[2]).toBeCloseTo(DRY_RMS, 2);
  expect(r.step).toBeLessThan(DRY_STEP * 1.15);
});

test('with no effect on, the music goes through the rack and its worklet as it is, sample for sample', async ({ page }) => {
  const r = await render(page, null, 2.5, [[0.1, 2.9]], { core: true });
  expect(r.maxOff).toBe(0);
});

test('a high-pass takes the song’s bottom away as it rises to the note’s end, and gives it back there at once', async ({ page }) => {
  const r = await render(page, 'hpf', 2.6, [
    [0.1, 0.4],
    [0.55, 0.75],
    [2.3, 2.48],
    [2.65, 2.95],
  ]);
  expect(r.low[0]).toBeCloseTo(0.25, 2);
  // near its start the high-pass is still under the low tone
  expect(r.low[1]).toBeGreaterThan(0.2);
  // near its end the low tone is all but gone, the high one there
  expect(r.low[2]).toBeLessThan(0.03);
  expect(r.top[2]).toBeGreaterThan(0.2);
  // and the song whole again after the note's end
  expect(r.low[3]).toBeCloseTo(0.25, 2);
  expect(r.rms[3]).toBeCloseTo(DRY_RMS, 2);
  expect(r.step).toBeLessThan(DRY_STEP * 1.15);
});

/** Fifty-millisecond stretches from `from` (s), `n` of them. */
const stretches = (from: number, n: number) => Array.from({ length: n }, (_, k) => [from + k * 0.05, from + (k + 1) * 0.05] as [number, number]);

test('a phaser sweeps notches through the song over its note, and the song is as it is after', async ({ page }) => {
  // a sweep every 500 ms: the high tone's level through one sweep, in ten stretches
  const r = await render(page, 'phaser', 2.5, [...stretches(1.0, 10), [2.65, 2.95]], { stepMs: 500 });
  const tops = r.top.slice(0, 10);
  expect(Math.min(...tops)).toBeLessThan(0.6 * 0.25);
  expect(Math.max(...tops)).toBeGreaterThan(0.8 * 0.25);
  expect(r.off[10]).toBeLessThan(0.001);
  expect(r.step).toBeLessThan(DRY_STEP * 1.15);
});

test('a flanger sweeps a comb through the song over its note, and the song is as it is after', async ({ page }) => {
  // a sweep every second: the low tone's level through one sweep, in twenty stretches
  const r = await render(page, 'flanger', 2.5, [...stretches(1.0, 20), [2.65, 2.95]], { stepMs: 1000 });
  // (half the song beside itself a few ms later: the low tone gone where that is half its period, whole where it is all of it)
  const lows = r.low.slice(0, 20);
  expect(Math.min(...lows)).toBeLessThan(0.1);
  expect(Math.max(...lows)).toBeGreaterThan(0.22);
  expect(r.off[20]).toBeLessThan(0.001);
  expect(r.step).toBeLessThan(DRY_STEP * 1.15);
});

test('an echo repeats what comes in over its note three quarters of a beat later, each repeat lower, and takes nothing in after it', async ({ page }) => {
  // the song: the low tone at 0.5–0.6 s and at 1.8–1.9 s, silent between and after; the echo's note from 0.5 s to
  // 0.75 s, a repeat 375 ms after what came in
  const r = await render(
    page,
    'echo',
    0.75,
    [
      [0.51, 0.59],
      [0.885, 0.965],
      [1.26, 1.34],
      [2.185, 2.265],
    ],
    { bursts: true, endAt: 0.75, stepMs: 375 },
  );
  expect(r.low[0]).toBeCloseTo(0.25, 2);
  // the first repeat at 0.6 of the song's level, the next at 0.45 of that
  expect(r.low[1]).toBeCloseTo(0.25 * 0.6, 2);
  expect(r.low[2]).toBeCloseTo(0.25 * 0.6 * 0.45, 2);
  // the second burst came after the note: nothing of it repeats
  expect(r.low[3]).toBeLessThan(0.005);
});

test('a sidechain pumps the song down on every beat of its note and lets it back up through the beat', async ({ page }) => {
  // a beat of 500 ms from 0.5 s
  const r = await render(
    page,
    'sidechain',
    2.5,
    [
      [1.01, 1.035],
      [1.35, 1.48],
      [1.51, 1.535],
      [1.85, 1.98],
      [2.65, 2.95],
    ],
    { stepMs: 500 },
  );
  expect(r.rms[0]).toBeLessThan(0.35 * DRY_RMS);
  expect(r.rms[1]).toBeGreaterThan(0.9 * DRY_RMS);
  expect(r.rms[2]).toBeLessThan(0.35 * DRY_RMS);
  expect(r.rms[3]).toBeGreaterThan(0.9 * DRY_RMS);
  expect(r.rms[4]).toBeCloseTo(DRY_RMS, 2);
  expect(r.step).toBeLessThan(DRY_STEP * 1.15);
});

test('with the worklet a retrigger repeats the music itself, its keysounds with it: no song buffer needed', async ({ page }) => {
  // the high tone is a keysound beside the song, the rack has no buffer of the song
  const r = await render(
    page,
    'retrigger',
    2.5,
    [
      [0.51, 0.58],
      [0.6, 0.62],
      [0.76, 0.83],
      [2.8, 2.98],
    ],
    { core: true, keysound: true },
  );
  expect(r.rms[0]).toBeGreaterThan(0.85 * DRY_RMS);
  expect(r.rms[1]).toBeLessThan(0.05 * DRY_RMS);
  // the keysound's tone in the repeats as in the song
  expect(r.top[2]).toBeGreaterThan(0.2);
  expect(r.repeat).toBeGreaterThan(0.97);
  expect(r.rms[3]).toBeCloseTo(DRY_RMS, 2);
  expect(r.step).toBeLessThan(DRY_STEP * 1.15);
});

test('a tape stop runs the music down, slower and lower, to a stop, silent until the note’s end, and the music is back there', async ({ page }) => {
  // tones of 300 Hz and 1 kHz, to a stop over 1.2 s from 0.5 s; the note ends at 2.5 s
  const r = await render(
    page,
    'tapestop',
    2.5,
    [
      [0.5, 0.6],
      [1.05, 1.15],
      [1.75, 2.45],
      [2.6, 2.95],
    ],
    { core: true, stepMs: 1200, highHz: 1000 },
  );
  // at about half speed by 1.1 s: half the pitch
  const pitch = r.crossings[1] / r.crossings[0];
  expect(pitch).toBeGreaterThan(0.42);
  expect(pitch).toBeLessThan(0.62);
  expect(r.rms[2]).toBeLessThan(0.001);
  expect(r.rms[3]).toBeCloseTo(DRY_RMS, 2);
  expect(r.step).toBeLessThan(DRY_STEP * 1.15);
});

test('a bitcrush folds the song’s top down and steps its level while it is on, and gives the song back as it is', async ({ page }) => {
  const r = await render(
    page,
    'bitcrush',
    1.5,
    [
      [0.1, 0.4],
      [0.6, 1.4],
      [1.6, 2.9],
    ],
    { core: true },
  );
  // the 6 kHz tone held at 8 kHz comes out at 2 kHz as well
  expect(r.fold[0]).toBeLessThan(0.002);
  expect(r.fold[1]).toBeGreaterThan(0.03);
  expect(r.off[1]).toBeGreaterThan(0.2);
  expect(r.fold[2]).toBeLessThan(0.002);
  expect(r.off[2]).toBeLessThan(0.001);
});
