import { describe, expect, it } from 'vitest';
import { eased, restState, sampleShow, settle, shakeNoise, spinTurn, trackAt } from './sample';
import { packShots, SHOT_FLOATS } from './jacketArt';
import { NEUTRAL, themeOf, TRACKS, type Hit, type Key, type Show, type TrackName } from './show';

/** A show of these tracks and hits alone. */
function show(hits: Hit[], tracks: Partial<Record<TrackName, Key[]>> = {}): Show {
  return {
    level: 'standard',
    theme: themeOf(1),
    shots: [],
    tracks: { ...(Object.fromEntries(TRACKS.map((t) => [t, [] as Key[]])) as Record<TrackName, Key[]>), ...tracks },
    hits: [...hits].sort((a, b) => a.t - b.t),
    backdrops: [
      { t: 0, scene: 'drift', fadeMs: 0, variant: 0 },
      { t: 4000, scene: 'tunnel', fadeMs: 1000, variant: 1 },
    ],
    reachMs: 4000,
    held: { roll: 0, zoom: 0, pitch: 0 },
  };
}
const at = (s: Show, t: number) => sampleShow(s, t, restState());

it('reuses the shot state across seeks and packs stable camera endpoints', () => {
  const s = show([]);
  const state = restState();
  const ref = state.shot;
  const first = { ...ref.current, t0: 100, t1: 4100 };
  const second = { ...first, t0: 4100, t1: 8100, mode: 5 as const, whip: true, transMs: 160 };
  s.shots = [first, second];
  const sample = (t: number) => sampleShow(s, t, state).shot;
  expect(sample(4180)).toMatchObject({ current: second, previous: first, blend: 0.5, progress: 0.02, whipAmt: 1 });
  const data = new Float32Array(SHOT_FLOATS);
  packShots(data, ref, true, false);
  expect([data[3], data[24], data[25]]).toEqual([0.5, 1, 0]);
  packShots(data, ref, false, true);
  expect(data[25]).toBe(0);
  packShots(data, {
    ...ref, current: { ...second, framing: 'chorusIn' }, previous: { ...first, framing: 'chorusOut' },
  }, false, false);
  expect([data[11], data[23]]).toEqual([-1, -2]);
  expect(sample(8200).progress).toBe(1);
  expect(sample(-1)).toEqual(restState().shot);
  expect(sample(4180)).toBe(ref);
  expect(ref).toEqual(at(s, 4180).shot);
  expect(ref.current).toBe(second);
  expect(ref.previous).toBe(first);
});

it('moves a shot in one sweep, or on by the bars it is given: off on each bar line, never still, never back', () => {
  const s = show([]);
  const ref = restState().shot.current;
  const plain = { ...ref, t0: 0, t1: 8000 };
  const steps = [{ t: 0, at: 0 }, { t: 2000, at: 0.3 }, { t: 4000, at: 0.5 }, { t: 6000, at: 0.8 }, { t: 8000, at: 1 }];
  const phase = (cue: typeof plain, t: number) => {
    s.shots = [cue];
    return at(s, t).shot.phase;
  };
  expect([0, 2000, 4000, 8000].map((t) => phase(plain, t))).toEqual([0, 0.15625, 0.5, 1]);
  for (const surge of [0, 0.62]) {
    const cue = { ...plain, steps, surge };
    expect(steps.map((x) => +phase(cue, x.t).toFixed(9))).toEqual([0, 0.3, 0.5, 0.8, 1]);
    for (let t = 20; t <= 8000; t += 20) expect(phase(cue, t)).toBeGreaterThan(phase(cue, t - 20));
    // how much of a bar's step is made in its first beat, and by its middle
    const [first, half] = [2500, 3000].map((t) => (phase(cue, t) - 0.3) / 0.2);
    if (surge > 0) expect(first).toBeGreaterThan(0.6);
    else expect(first).toBeCloseTo(0.25, 9);
    expect(half).toBeCloseTo(0.5 + surge / 2, 9);
  }
  // the camera is where it was as the bar turns: no jump on the line
  expect(phase({ ...plain, steps, surge: 0.62 }, 4000.01) - phase({ ...plain, steps, surge: 0.62 }, 3999.99)).toBeLessThan(0.001);
});

describe('a track', () => {
  const keys: Key[] = [
    { t: 1000, v: 2, ease: 'step' },
    { t: 2000, v: 2, ease: 'step' },
    { t: 3000, v: 4, ease: 'linear' },
    { t: 5000, v: 0, ease: 'step' },
  ];

  it('holds a value until the next key, moves to a key by its ease, and steps at a step', () => {
    expect(trackAt(keys, 1500, 9)).toBe(2);
    expect(trackAt(keys, 2500, 9)).toBe(3);
    expect(trackAt(keys, 3000, 9)).toBe(4);
    expect(trackAt(keys, 4999, 9)).toBe(4);
    expect(trackAt(keys, 5000, 9)).toBe(0);
    expect(trackAt(keys, 99_999, 9)).toBe(0);
  });

  it('has its first look before its first key (a song starts in it), and its rest with no key', () => {
    expect(trackAt(keys, -5000, 9)).toBe(2);
    expect(trackAt([], 0, 9)).toBe(9);
    // a track that begins with a move starts from its rest
    expect(trackAt([{ t: 1000, v: 1, ease: 'linear' }], -1, 9)).toBe(9);
  });

  it('eases from 0 to 1 whatever the ease', () => {
    for (const ease of ['linear', 'in', 'out', 'inOut', 'inCubic', 'outCubic', 'inExpo', 'outExpo'] as const) {
      expect(eased(ease, 0), ease).toBeCloseTo(0, 6);
      expect(eased(ease, 1), ease).toBeCloseTo(1, 6);
      expect(eased(ease, 0.5), ease).toBeGreaterThan(0);
      expect(eased(ease, 0.5), ease).toBeLessThan(1);
    }
    expect(eased('step', 0.99)).toBe(0);
    expect(eased('out', 0.5)).toBeGreaterThan(eased('in', 0.5));
  });
});

describe('a hit', () => {
  it('a bump jumps closer at once and is back by its time', () => {
    const s = show([{ t: 1000, kind: 'bump', a: 0.1, ms: 200 }]);
    expect(at(s, 999).zoom).toBe(0);
    expect(at(s, 1000).zoom).toBeCloseTo(0.1, 6);
    expect(at(s, 1100).zoom).toBeLessThan(0.02);
    expect(at(s, 1200).zoom).toBe(0);
  });

  it('a punch throws the view wide and settles, a little past and back', () => {
    const s = show([{ t: 0, kind: 'punch', a: 0.2, ms: 600 }]);
    expect(at(s, 0).zoom).toBeCloseTo(-0.2, 6);
    expect(at(s, 360).zoom).toBeGreaterThan(0);
    expect(at(s, 360).zoom).toBeLessThan(0.03);
    expect(at(s, 600).zoom).toBe(0);
    expect(settle(0)).toBe(1);
    expect(settle(1)).toBe(0);
    expect(settle(1 / 3)).toBeCloseTo(0, 6);
  });

  it('a push draws in over its time and lets go after', () => {
    const s = show([{ t: 0, kind: 'push', a: 0.06, ms: 1000 }]);
    expect(at(s, 500).zoom).toBeCloseTo(0.015, 6);
    expect(at(s, 1000).zoom).toBeCloseTo(0.06, 6);
    expect(at(s, 1100).zoom).toBeLessThan(0.03);
    expect(at(s, 1300).zoom).toBe(0);
  });

  it('a kick snaps the lane over, its way, and settles level', () => {
    const s = show([{ t: 0, kind: 'kick', a: 5, ms: 400, dir: -1 }]);
    expect(at(s, 0).roll).toBeCloseTo(-5, 6);
    expect(Math.abs(at(s, 250).roll)).toBeLessThan(0.6);
    expect(at(s, 400).roll).toBe(0);
  });

  it('a lean comes on, holds while its note is held, and comes back', () => {
    const s = show([{ t: 0, kind: 'lean', a: 4, ms: 2000, dir: 1 }]);
    expect(at(s, 100).roll).toBeLessThan(2);
    expect(at(s, 1000).roll).toBeCloseTo(4, 6);
    expect(at(s, 2000).roll).toBeCloseTo(4, 6);
    expect(at(s, 2200).roll).toBeLessThan(3);
    expect(at(s, 2500).roll).toBe(0);
  });

  it('a spin turns the lane right round: a whole turn when it is done, the same picture as before it', () => {
    const s = show([{ t: 0, kind: 'spin', a: 1, ms: 1000, dir: 1 }]);
    expect(at(s, 400).spin).toBeGreaterThan(150);
    expect(at(s, 1399).spin).toBeCloseTo(360, 0);
    // past its time it adds nothing: the same picture as a whole turn
    expect(at(s, 1401).spin).toBe(0);
    // it is told apart from the lane's lean (a lean is scaled by the settings, a turn is whole or not at all)
    expect(at(s, 400).roll).toBe(0);
    const both = show([
      { t: 0, kind: 'spin', a: 1, ms: 1000, dir: -1 },
      { t: 0, kind: 'lean', a: 4, ms: 2000, dir: 1 },
    ]);
    expect(at(both, 1000).roll).toBeCloseTo(4, 6);
    expect(at(both, 1000).spin).toBeLessThan(-350);
    expect(spinTurn(0)).toBe(0);
    expect(spinTurn(0.8)).toBeCloseTo(1, 6);
    expect(spinTurn(2)).toBe(1);
  });

  it('a shake moves the picture less and less, and a flash, a burst and the colours pass', () => {
    const s = show([
      { t: 0, kind: 'shake', a: 1, ms: 400 },
      { t: 0, kind: 'flash', a: 0.5, ms: 400, tone: 1 },
      { t: 0, kind: 'burst', a: 1, ms: 400 },
      { t: 0, kind: 'chroma', a: 8, ms: 200 },
      { t: 0, kind: 'invert', a: 1, ms: 60 },
    ]);
    const [a, b, c] = [at(s, 0), at(s, 200), at(s, 400)];
    expect(a.shake).toBe(1);
    expect(b.shake).toBeCloseTo(0.25, 6);
    expect(Math.abs(b.shiftX) + Math.abs(b.shiftY)).toBeLessThanOrEqual(0.25 * 0.021 + 1e-9);
    expect([c.shake, c.shiftX, c.shiftY]).toEqual([0, 0, 0]);
    expect([a.flash, a.flashTone]).toEqual([0.5, 1]);
    expect(b.flash).toBeCloseTo(0.125, 6);
    expect(c.flash).toBe(0);
    expect(a.burstLight).toBe(1);
    expect(b.burst).toBeGreaterThan(a.burst);
    expect(a.chroma).toBe(8);
    expect(at(s, 200).chroma).toBe(0);
    expect([a.invert, at(s, 59).invert, at(s, 60).invert]).toEqual([true, true, false]);
  });

  it('the noise of a shake stays within its bounds', () => {
    for (let t = 0; t < 3000; t += 7) for (const which of [1, 2, 3]) expect(Math.abs(shakeNoise(t, which))).toBeLessThanOrEqual(1);
  });
});

describe('a show read at a time', () => {
  it('is the same picture at the same time, whatever was read before', () => {
    const s = show(
      [
        { t: 500, kind: 'bump', a: 0.05, ms: 300 },
        { t: 900, kind: 'kick', a: 4, ms: 400, dir: 1 },
        { t: 1000, kind: 'shake', a: 0.6, ms: 500 },
        { t: 1000, kind: 'pulse', a: 1, ms: 400 },
      ],
      { sat: [{ t: 0, v: 1, ease: 'step' }, { t: 2000, v: 0.4, ease: 'in' }], zoom: [{ t: 0, v: 0, ease: 'step' }, { t: 2000, v: 0.1, ease: 'inCubic' }] },
    );
    const once = { ...at(s, 1100) };
    const state = restState();
    for (const t of [3000, 0, 1900, 1100]) sampleShow(s, t, state);
    expect(state).toEqual(once);
  });

  it('rests at the tracks’ rest values with nothing planned', () => {
    const rest = at(show([]), 1234);
    for (const track of TRACKS) if (track !== 'tremor') expect((rest as unknown as Record<string, number>)[track], track).toBe(NEUTRAL[track]);
    expect([rest.flash, rest.pulse, rest.shake, rest.invert]).toEqual([0, 0, 0, false]);
  });

  it('cuts or fades to the backdrop the show calls for', () => {
    const s = show([]);
    expect([at(s, -100).backdrop, at(s, 100).backdropMix]).toEqual(['drift', 1]);
    const fading = at(s, 4250);
    expect([fading.backdrop, fading.backdropFrom, fading.backdropVariant]).toEqual(['tunnel', 'drift', 1]);
    expect(fading.backdropMix).toBeCloseTo(0.25, 6);
    expect(at(s, 6000).backdropMix).toBe(1);
    // the one it comes from is drawn as it was: its own variant (a peak's, kept by the scene after it)
    expect(fading.backdropFromVariant).toBe(0);
    const after: Show = { ...s, backdrops: [...s.backdrops, { t: 9000, scene: 'drift', fadeMs: 2000, variant: 1 }] };
    const leaving = at(after, 9500);
    expect([leaving.backdrop, leaving.backdropFrom, leaving.backdropVariant, leaving.backdropFromVariant]).toEqual(['drift', 'tunnel', 1, 1]);
    expect([at(s, 100).backdropVariant, at(s, 100).backdropFromVariant]).toEqual([0, 0]);
  });

  it('a tension that stays shakes the picture a little', () => {
    const s = show([], { tremor: [{ t: 0, v: 1, ease: 'step' }] });
    expect(at(s, 500).shake).toBeCloseTo(0.3, 6);
  });
});
