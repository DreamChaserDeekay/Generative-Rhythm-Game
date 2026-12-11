import { expect, test } from '@playwright/test';

// FX 사운드 as it sounds (src/audio/fxRack.ts): the rack is run in the browser's own Web Audio, off line (rendered
// to a buffer faster than real time), and what comes out is measured. The unit tests say what the rack asks of
// the audio; this says what the audio then does.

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
}

/** When the cue is caught (s; 0.5 as it comes) and the song's high tone (Hz; 6 kHz as it comes). */
interface RenderOptions {
  engageAt?: number;
  highHz?: number;
}

/**
 * A song of two tones (300 Hz and 6 kHz, each at 0.25) goes through the rack for 3 s; `kind`'s cue is caught at
 * 0.5 s and let go of at `releaseAt` (s). Measured over `spans` (s).
 */
async function render(page: import('@playwright/test').Page, kind: 'filter' | 'gate' | 'retrigger', releaseAt: number, spans: [number, number][], options: RenderOptions = {}): Promise<Rendered> {
  await page.goto('/');
  return page.evaluate(
    async ({ kind, releaseAt, spans, engageAt, highHz }) => {
      const { FxRack } = (await import('/src/audio/fxRack.ts' as string)) as typeof import('../src/audio/fxRack');
      // (a slice of 125 ms is a whole number of samples at this rate)
      const RATE = 48_000;
      const ctx = new OfflineAudioContext(1, 3 * RATE, RATE);
      // the song: a buffer of the two tones, played from the context's start (song time 0 at context time 0)
      const buffer = ctx.createBuffer(1, 3 * RATE, RATE);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = 0.25 * Math.sin((2 * Math.PI * 300 * i) / RATE) + 0.25 * Math.sin((2 * Math.PI * highHz * i) / RATE);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const rack = new FxRack(ctx, { contextTimeForSong: (ms) => ms / 1000, songBuffer: buffer, songPlacement: { originMs: 0, rate: 1 } });
      source.connect(rack.input);
      rack.output.connect(ctx.destination);
      source.start(0);
      const cue = { note: 1, kind, t0: 500, t1: 2500, stepMs: kind === 'gate' ? 250 : 125 };
      void ctx.suspend(engageAt).then(() => {
        rack.engage(cue);
        void ctx.resume();
      });
      void ctx.suspend(releaseAt).then(() => {
        rack.release(1);
        void ctx.resume();
      });
      const out = (await ctx.startRendering()).getChannelData(0);
      const tone = (hz: number, from: number, to: number) => {
        // the level of one tone over a stretch (Goertzel)
        const [a, b] = [Math.round(from * RATE), Math.round(to * RATE)];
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
        const [a, b] = [Math.round(from * RATE), Math.round(to * RATE)];
        for (let i = a; i < b; i++) sum += out[i] * out[i];
        return Math.sqrt(sum / (b - a));
      });
      const high = spans.map(([from, to]) => {
        const [lo, hi] = [tone(300, from, to), tone(highHz, from, to)];
        return hi / Math.max(1e-9, lo + hi);
      });
      const top = spans.map(([from, to]) => tone(highHz, from, to));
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
      return { rms, high, step, repeat: same / Math.max(1e-9, power), top };
    },
    { kind, releaseAt, spans, engageAt: options.engageAt ?? 0.5, highHz: options.highHz ?? 6000 },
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
