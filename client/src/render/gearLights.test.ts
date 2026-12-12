import { describe, expect, it } from 'vitest';
import { GEAR_STYLES, paintDeck, PANEL_MARKS, type DeckMark, type DeckSpec } from './deckArt';
import { beatClock, computeGearLightOpacity, DECK_PICTURE_PX, GEAR_LIGHTS, type BeatClock } from './gearLights';

/** The rows every deck's lights lie in (deck picture px, 2048 across: the shallowest deck's picture has as many). */
const PICTURE_ROWS = 541;

/** A 2D context that takes every call and does nothing (a paint's marks are what is read). */
const nothing = new Proxy({} as Record<string | symbol, unknown>, { get: () => () => ({ addColorStop: () => undefined }), set: () => true }) as unknown as CanvasRenderingContext2D;

/** A gear's deck as the renderer paints it in code: the track's width, `room` of it on the screen, flattened `stretch` times. */
function deckSpec(room: number, stretch: number, marks: DeckMark[]): DeckSpec {
  const width = 8 * 73.65;
  return {
    width,
    room,
    depth: room + 40,
    stretch,
    lanes: (['white', 'other', 'white', 'other', 'other', 'white', 'other', 'white'] as const).map((kind, i) => ({ left: (i * width) / 8, width: width / 8, kind })),
    sides: [],
    marks,
  };
}

/** The clock at 150 BPM in 4/4 (a bar 1.6 s), `fever` on or off. */
const at = (seconds: number, fever = false): BeatClock => beatClock(seconds * 1000, Array.from({ length: 40 }, (_, b) => b * 1600), fever);

describe('the beat clock', () => {
  it('counts bars from the chart’s bar lines and four beats to each, carrying on before the first and after the last', () => {
    const bars = [0, 2000, 4000];
    expect(beatClock(1000, bars)).toMatchObject({ bar: 0.5, beat: 2 });
    expect(beatClock(3000, bars).bar).toBeCloseTo(1.5, 9);
    expect(beatClock(5000, bars).bar).toBeCloseTo(2.5, 9);
    expect(beatClock(-1000, bars).bar).toBeCloseTo(-0.5, 9);
    // bars of their own lengths
    expect(beatClock(2000, [0, 1000, 3000]).bar).toBeCloseTo(1.5, 9);
    // none: 120 BPM in 4/4
    expect(beatClock(3000, []).bar).toBeCloseTo(1.5, 9);
    expect(beatClock(0, [], true).fever).toBe(true);
    expect(beatClock(0, []).fever).toBe(false);
  });

  it('is written into the clock it is given, the same as a new one (the track asks every frame)', () => {
    const bars = [0, 2000, 4000];
    const out: BeatClock = { bar: 0, beat: 0, seconds: 0, fever: false };
    for (const [ms, fever] of [[1000, false], [-1000, true], [5000, false], [3000, true]] as const) {
      expect(beatClock(ms, bars, fever, out)).toBe(out);
      expect(out).toEqual(beatClock(ms, bars, fever));
    }
  });
});

describe.each(GEAR_STYLES.map((gear) => ({ gear })))('the $gear gear’s lights', ({ gear }) => {
  const set = GEAR_LIGHTS[gear]();

  it('lie on its deck’s picture', () => {
    expect(set.lights.length).toBeGreaterThan(0);
    for (const l of set.lights) {
      expect(l.x - l.w / 2, `${l.shape} at ${l.x}`).toBeGreaterThanOrEqual(0);
      expect(l.x + l.w / 2, `${l.shape} at ${l.x}`).toBeLessThanOrEqual(DECK_PICTURE_PX);
      expect(l.y - l.h / 2, `${l.shape} at ${l.y}`).toBeGreaterThanOrEqual(0);
      expect(l.y + l.h / 2, `${l.shape} at ${l.y}`).toBeLessThanOrEqual(PICTURE_ROWS);
    }
  });

  it('move with the bar and the beat, never past full, and under 번쩍임 줄이기 without a sudden jump', () => {
    const levels = (t: number, calm: boolean, fever: boolean) => set.lights.map((l) => l.level(at(t, fever), calm));
    let moved = false;
    for (const fever of [false, true]) {
      let calmBefore = levels(0, true, fever);
      const first = levels(0, false, fever);
      for (let t = 0; t < 6.4; t += 1 / 60) {
        const now = levels(t, false, fever);
        const calm = levels(t, true, fever);
        for (const v of [...now, ...calm]) {
          expect(v).toBeGreaterThanOrEqual(0);
          expect(v).toBeLessThanOrEqual(1);
        }
        calm.forEach((v, i) => expect(Math.abs(v - calmBefore[i]), `light ${i} at ${t.toFixed(2)} s`).toBeLessThan(0.12));
        calmBefore = calm;
        if (now.some((v, i) => Math.abs(v - first[i]) > 0.2)) moved = true;
      }
    }
    expect(moved).toBe(true);
  });

  it('find their parts on its deck drawn in code (the plane camera’s) or, a skin’s, in its panel’s picture, all but the ones that move over its picture', () => {
    const painted = Object.keys(PANEL_MARKS[gear] ?? {});
    for (const [room, stretch] of [
      [912, 3.25],
      [192, 1.25],
    ]) {
      const marks: DeckMark[] = [];
      paintDeck(gear, nothing, deckSpec(room, stretch, marks));
      const names = new Set(marks.map((m) => m.name));
      for (const l of set.lights) {
        if (l.at) continue;
        expect(l.mark, `${l.shape} at ${l.x}`).toBeDefined();
        // a part only the panel's picture has (the right row of teeth on NOIR's board)
        expect(names.has(l.mark!) || painted.includes(l.mark!), `${l.mark} at ${room}`).toBe(true);
      }
      for (const m of marks) {
        expect(m.w, m.name).toBeGreaterThan(0);
        expect(m.h, m.name).toBeGreaterThan(0);
      }
    }
  });

  it('light every part its panel’s picture marks for them, each part one light’s', () => {
    for (const name of Object.keys(PANEL_MARKS[gear] ?? {})) expect(set.lights.filter((l) => l.mark === name), name).toHaveLength(1);
  });
});

describe('Phase 7B dynamic FFT audio & FEVER gear lighting modulation', () => {
  it('boosts opacity under live FFT bass/onset + FEVER, stays calm under reducedFlash, freezes under still, and stays deterministic when paused', () => {
    const base = 0.35;
    // Paused (moving=false): strictly returns base untouched
    expect(computeGearLightOpacity(base, { bass: 0.95, onset: 0.9, feverLevel: 1, still: false, moving: false }, false, 0.9)).toBeCloseTo(base, 6);
    // Still (prefers-reduced-motion): returns calm steady value independent of base oscillations
    const s0 = computeGearLightOpacity(0.1, { bass: 0.95, onset: 0.9, feverLevel: 0, still: true, moving: true }, false, 0.9);
    const s1 = computeGearLightOpacity(0.95, { bass: 0.95, onset: 0.9, feverLevel: 0, still: true, moving: true }, false, 0.9);
    expect(s0).toBeCloseTo(s1, 6);
    expect(s0).toBeLessThanOrEqual(0.45);
    // Active live gameplay with FFT bass + FEVER x5 visibly lifts above base and stays clamped <= 1
    const liveQuiet = computeGearLightOpacity(base, { bass: 0, onset: 0, feverLevel: 0, still: false, moving: true }, false, 0);
    const liveDrop = computeGearLightOpacity(base, { bass: 0.9, onset: 0.85, feverLevel: 1.0, still: false, moving: true }, false, 0.85);
    expect(liveQuiet).toBeCloseTo(base, 6);
    expect(liveDrop).toBeGreaterThan(liveQuiet + 0.25);
    expect(liveDrop).toBeLessThanOrEqual(1);
    // reducedFlash (calm): ignores sudden onset spikes and keeps modulation gentle
    const calmNoOnset = computeGearLightOpacity(base, { bass: 0.8, onset: 0, feverLevel: 0.5, still: false, moving: true }, true, 0.5);
    const calmBigOnset = computeGearLightOpacity(base, { bass: 0.8, onset: 1.0, feverLevel: 0.5, still: false, moving: true }, true, 0.5);
    expect(calmBigOnset).toBeCloseTo(calmNoOnset, 6);
    expect(calmBigOnset).toBeLessThan(liveDrop);
  });
});
