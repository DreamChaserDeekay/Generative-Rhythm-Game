import { describe, expect, it } from 'vitest';
import { FILTER_LOW_HZ, FILTER_OPEN_HZ, FxRack, planFx, sweepHz, type FxCue, type FxNote, type FxSong } from './fxRack';

const fx6 = [{ kind: 'side' as const }, ...Array.from({ length: 4 }, () => ({ kind: 'key' as const })), { kind: 'side' as const }];
const BEAT = 500;

describe('the effects of a chart', () => {
  const notes: FxNote[] = [
    { index: 0, lane: 0, t: 1000, endT: 3000 },
    { index: 1, lane: 5, t: 4000, endT: 4500 },
    { index: 2, lane: 5, t: 6000, endT: 8000 },
    { index: 3, lane: 2, t: 9000, endT: 11_000 },
    { index: 4, lane: 5, t: 12_000 },
  ];

  it('gives the left FX lane a filter, the right a retrigger for a short note and a gate for a longer one', () => {
    const cues = planFx(notes, fx6, () => BEAT);
    expect([...cues.values()].map((c) => [c.note, c.kind])).toEqual([
      [0, 'filter'],
      [1, 'retrigger'],
      [2, 'gate'],
    ]);
    // a retrigger repeats a quarter of a beat, a gate chops on the beat's halves
    expect(cues.get(1)!.stepMs).toBe(125);
    expect(cues.get(2)!.stepMs).toBe(250);
    expect([cues.get(0)!.t0, cues.get(0)!.t1]).toEqual([1000, 3000]);
  });

  it('has none for a key’s long note, a side tap, or a mode with no side lane', () => {
    const cues = planFx(notes, fx6, () => BEAT);
    expect(cues.has(3)).toBe(false);
    expect(cues.has(4)).toBe(false);
    expect(planFx(notes, Array.from({ length: 6 }, () => ({ kind: 'key' as const })), () => BEAT).size).toBe(0);
  });

  it('has no retrigger where the song’s buffer is not what is heard (keysounds cut out of it): a short note’s gate, twice as fast', () => {
    const cues = planFx(notes, fx6, () => BEAT, { retrigger: false });
    expect([...cues.values()].map((c) => [c.note, c.kind, c.stepMs])).toEqual([
      [0, 'filter', 125],
      [1, 'gate', 125],
      [2, 'gate', 250],
    ]);
  });

  it('takes twice as long a part of a fast beat: no chop too short to hear', () => {
    // a beat of 240 ms: a quarter of it (60 ms) is too short, so a half
    const cues = planFx([{ index: 0, lane: 5, t: 1000, endT: 1300 }, { index: 1, lane: 5, t: 2000, endT: 3000 }], fx6, () => 240);
    expect([cues.get(0)!.kind, cues.get(0)!.stepMs]).toEqual(['retrigger', 120]);
    expect([cues.get(1)!.kind, cues.get(1)!.stepMs]).toEqual(['gate', 240]);
  });
});

/**
 * An AudioParam that writes down what it is asked (`calls`), and keeps what is still laid on it (`laid`: what a
 * cancel takes off is gone from there, as it is from the audio's own).
 */
class Param {
  readonly calls: [string, ...number[]][] = [];
  /** What is still to come true, or has: [value, time], in the order laid. */
  laid: [number, number][] = [];
  /** What `value` reads as once what was laid has been taken off (null: as it was): a browser that works it out from what is laid. */
  afterCancel: number | null = null;
  constructor(public value: number) {}
  cancelScheduledValues(t: number) {
    this.calls.push(['cancel', t]);
    this.laid = this.laid.filter(([, at]) => at < t);
    if (this.afterCancel !== null) this.value = this.afterCancel;
  }
  setValueAtTime(v: number, t: number) {
    this.calls.push(['set', v, t]);
    this.laid.push([v, t]);
  }
  setTargetAtTime(v: number, t: number, k: number) {
    this.calls.push(['target', v, t, k]);
    this.laid.push([v, t]);
  }
  exponentialRampToValueAtTime(v: number, t: number) {
    this.calls.push(['ramp', v, t]);
    this.laid.push([v, t]);
  }
  /** Where the param ends up once all that is still laid on it has come true (the latest; of two at one time, the one laid last). */
  get settles(): number {
    let best: [number, number] | null = null;
    for (const e of this.laid) if (!best || e[1] >= best[1]) best = e;
    return best ? best[0] : this.value;
  }
  /** What is still laid from `t` on: [value, ms after the context's time 10], in time order. */
  laidFrom(t: number): [number, number][] {
    return this.laid
      .filter(([, at]) => at >= t)
      .map(([v, at]) => [v, Math.round((at - 10) * 1000)] as [number, number])
      .sort((a, b) => a[1] - b[1]);
  }
  /** Where the param is headed after all it was asked: its last target (or ramp). */
  get heading(): number {
    for (let i = this.calls.length - 1; i >= 0; i--) if (this.calls[i][0] !== 'cancel') return this.calls[i][1];
    return this.value;
  }
  targetsFrom(t: number): [number, number][] {
    return this.calls.filter((c) => c[0] === 'target' && c[2] >= t).map((c) => [c[1], c[2]] as [number, number]);
  }
}

class Node {
  readonly out: Node[] = [];
  connect(node: Node) {
    this.out.push(node);
    return node;
  }
  disconnect() {
    this.out.length = 0;
  }
}
class Gain extends Node {
  readonly gain = new Param(1);
}
class Filter extends Node {
  type = '';
  readonly frequency = new Param(350);
  readonly Q = new Param(1);
}
class Source extends Node {
  buffer: unknown = null;
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  started: number[] | null = null;
  stopped: number[] = [];
  onended: (() => void) | null = null;
  start(when: number, offset: number) {
    this.started = [when, offset];
  }
  stop(when: number) {
    this.stopped.push(when);
  }
}
class Context {
  currentTime = 10;
  readonly sources: Source[] = [];
  createGain() {
    return new Gain();
  }
  createBiquadFilter() {
    return new Filter();
  }
  createBufferSource() {
    const s = new Source();
    this.sources.push(s);
    return s;
  }
}

/** A song whose time 0 plays at context time 10: song ms / 1000 + 10. */
function rack(buffer: { duration: number } | null = { duration: 120 }) {
  const ctx = new Context();
  const song: FxSong = { contextTimeForSong: (ms) => 10 + ms / 1000, songBuffer: buffer as AudioBuffer | null, songPlacement: { originMs: 0, rate: 1 } };
  const r = new FxRack(ctx as unknown as BaseAudioContext, song);
  const inner = r as unknown as { main: Gain; dry: Gain; wet: Gain; filter: Filter; filtered: Gain; unfiltered: Gain; gate: Gain; output: Gain };
  return { ctx, r, ...inner };
}
const cue = (kind: FxCue['kind'], t0: number, t1: number, stepMs = 250): FxCue => ({ note: t0, kind, t0, t1, stepMs });

describe('the rack', () => {
  it('leaves the song as it is with no effect on: its own path at full, the effects’ path silent', () => {
    const { r, dry, wet, main, filter } = rack();
    expect([dry.gain.value, wet.gain.value, main.gain.value]).toEqual([1, 0, 1]);
    expect(filter.frequency.value).toBe(FILTER_OPEN_HZ);
    expect(r.names).toBe('');
  });

  it('a filter: the song over to the effects’ path, its top down to the note’s middle and open again at its end', () => {
    const { ctx, r, dry, wet, filter } = rack();
    // the song is at its time 0 (context time 10): the note runs from 1 s to 3 s
    ctx.currentTime = 11;
    r.engage(cue('filter', 1000, 3000));
    expect(r.names).toBe('filter');
    expect([dry.gain.heading, wet.gain.heading]).toEqual([0, 1]);
    const ramps = filter.frequency.calls.filter((c) => c[0] === 'ramp');
    expect(ramps).toEqual([
      ['ramp', FILTER_LOW_HZ, 12],
      ['ramp', FILTER_OPEN_HZ, 13],
    ]);
    // let go of on its way down (the audio has it at 2 kHz there): it opens from where it is, not from where it began
    ctx.currentTime = 12.4;
    filter.frequency.value = 2000;
    const before = filter.frequency.calls.length;
    r.release(1000);
    expect(filter.frequency.calls.slice(before)).toEqual([
      ['cancel', 12.4],
      ['set', 2000, 12.4],
      ['target', FILTER_OPEN_HZ, 12.4, 0.012],
    ]);
    expect([dry.gain.heading, wet.gain.heading]).toEqual([1, 0]);
    expect(filter.frequency.heading).toBe(FILTER_OPEN_HZ);
    expect(r.names).toBe('');
  });

  it('a gate: chops on the note’s own grid, however late it is caught', () => {
    const { ctx, r, gate, wet } = rack();
    // caught 60 ms into a note that starts at 2 s (steps of 250 ms: on for the first half of each)
    ctx.currentTime = 12.06;
    r.engage(cue('gate', 2000, 3000));
    expect(wet.gain.heading).toBe(1);
    // up now (the first step's first half), down at 2.125 s, up at 2.25 s, … and open again at the note's end,
    // held on or not (its release is known only a moment after it: the beat after the note keeps its start)
    expect(gate.gain.calls.find((c) => c[0] === 'target')).toEqual(['target', 1, 12.06, 0.002]);
    const later = gate.gain.targetsFrom(12.1).map(([v, t]) => [v, Math.round((t - 10) * 1000)]);
    expect(later).toEqual([
      [0, 2125],
      [1, 2250],
      [0, 2375],
      [1, 2500],
      [0, 2625],
      [1, 2750],
      [0, 2875],
      [1, 3000],
    ]);
    ctx.currentTime = 12.5;
    r.release(2000);
    expect(gate.gain.heading).toBe(1);
    expect(wet.gain.heading).toBe(0);
  });

  it('a retrigger: the slice at the note’s start repeated from a second source, the song itself turned down', () => {
    const { ctx, r, main, dry } = rack();
    ctx.currentTime = 14.03;
    r.engage(cue('retrigger', 4000, 4500, 125));
    const [loop] = ctx.sources;
    expect([loop.loop, loop.loopStart, loop.loopEnd]).toEqual([true, 4, 4.125]);
    // joined 30 ms into the slice, where it would be by now
    expect(loop.started![0]).toBe(14.03);
    expect(loop.started![1]).toBeCloseTo(4.03, 9);
    // the song itself down now, and back with the note's end, held on or not; the slice silent from there
    expect(main.gain.targetsFrom(14).map(([v, t]) => [v, Math.round((t - 10) * 1000)])).toEqual([
      [0, 4030],
      [1, 4500],
    ]);
    const slice = loop.out[0] as Gain;
    expect(slice.gain.targetsFrom(14.49).map(([v, t]) => [v, Math.round((t - 10) * 1000)])).toEqual([[0, 4500]]);
    expect(loop.stopped).toEqual([14.55]);
    // (the song stays on its own path: a retrigger is no filter)
    expect(dry.gain.heading).toBe(1);
    ctx.currentTime = 14.3;
    r.release(4000);
    // let go of sooner: back now (what was laid for the note's end is taken off)
    expect(main.gain.calls.slice(-2)).toEqual([
      ['cancel', 14.3],
      ['target', 1, 14.3, 0.004],
    ]);
    expect(loop.stopped[loop.stopped.length - 1]).toBeCloseTo(14.33, 9);
  });

  it('a retrigger caught a little early starts with its note: the song plays on until then, and no part of the slice comes before it', () => {
    const { ctx, r, main } = rack();
    // 40 ms before a note that starts at 4 s
    ctx.currentTime = 13.96;
    r.engage(cue('retrigger', 4000, 4500, 125));
    const [loop] = ctx.sources;
    expect(loop.started![0]).toBeCloseTo(14, 9);
    expect(loop.started![1]).toBeCloseTo(4, 9);
    expect(main.gain.targetsFrom(13).map(([v, t]) => [v, Math.round((t - 10) * 1000)])).toEqual([
      [1, 3960],
      [0, 4000],
      [1, 4500],
    ]);
    // the slice is silent until the note, and comes up with it at the pace the song goes down under it
    const slice = loop.out[0] as Gain;
    expect(slice.gain.calls.filter((c) => c[0] === 'target').slice(0, 2)).toEqual([
      ['target', 0, 13.96, 0.002],
      ['target', 1, 14, 0.004],
    ]);
    expect(main.gain.calls.find((c) => c[0] === 'target' && c[1] === 0)).toEqual(['target', 0, 14, 0.004]);
  });

  it('a gate caught a little early lets the song through until its note', () => {
    const { ctx, r, gate } = rack();
    ctx.currentTime = 11.95;
    r.engage(cue('gate', 2000, 3000));
    expect(gate.gain.calls.filter((c) => c[0] === 'target').slice(0, 3).map((c) => [c[1], Math.round((c[2] - 10) * 1000)])).toEqual([
      [1, 1950],
      [1, 2000],
      [0, 2125],
    ]);
  });

  it('is laid where the audio is rendering the song, not where the song is heard: the slice and its chops stay on one grid', () => {
    // the song's time 0 plays at context time 10; the context is at 14.03, so it is rendering 4.03 s of the song
    // (what is heard now is earlier by the output's delay: that is no part of what is laid on the audio)
    const { ctx, r } = rack();
    ctx.currentTime = 14.03;
    r.engage(cue('retrigger', 4000, 5000, 125));
    const [loop] = ctx.sources;
    const slice = loop.out[0] as Gain;
    // the loop is 30 ms into its slice at 14.03, so it wraps at 14.125, 14.25, …: where its chops open
    const wraps = [0, 1, 2].map((k) => loop.started![0] + (0.125 - (loop.started![1] - 4)) + k * 0.125);
    const opens = slice.gain.targetsFrom(14.04).filter(([v]) => v === 1).map(([, t]) => t);
    wraps.forEach((t, i) => expect(opens[i]).toBeCloseTo(t, 9));
  });

  it('keeps one effect on while another goes: a filter stays under a gate let go of', () => {
    const { ctx, r, wet, gate, filter } = rack();
    ctx.currentTime = 11;
    r.engage(cue('filter', 1000, 5000));
    r.engage(cue('gate', 1001, 5000));
    expect(r.names).toBe('filter gate');
    r.release(1001);
    expect(wet.gain.heading).toBe(1);
    expect(gate.gain.heading).toBe(1);
    // (the filter's sweep goes on: it is still on its way down or up)
    expect(filter.frequency.calls.filter((c) => c[0] === 'target')).toEqual([]);
    expect(r.names).toBe('filter');
    r.releaseAll();
    expect(wet.gain.heading).toBe(0);
    expect(r.names).toBe('');
  });

  it('a filter starts from where the audio has it, read before what was laid on it is taken off', () => {
    // (a browser that works a param's value out from what is laid on it gives, once that is taken off, the value
    // it began from: read after, a filter caught as the one before it opens would jump there)
    const { ctx, r, filter } = rack();
    ctx.currentTime = 11;
    filter.frequency.value = 3000;
    filter.frequency.afterCancel = FILTER_OPEN_HZ;
    r.engage(cue('filter', 1000, 3000));
    expect(filter.frequency.calls.slice(0, 2)).toEqual([
      ['cancel', 11],
      ['set', 3000, 11],
    ]);
  });

  it('a filter joined past its note’s middle (held through a pause) comes down to where its sweep is and opens with it: not open to open', () => {
    const { ctx, r, filter, wet } = rack();
    // a note from 1 s to 5 s (its middle at 3 s), joined at 4 s with the filter open (the pause opened it)
    ctx.currentTime = 14;
    const note = cue('filter', 1000, 5000);
    r.engage(note);
    expect(wet.gain.settles).toBe(1);
    const ramps = filter.frequency.calls.filter((c) => c[0] === 'ramp');
    expect(ramps.length).toBe(2);
    // down within a moment to where the sweep is by then (well under the open top), then open at the note's end
    expect(ramps[0][2]).toBeCloseTo(14.06, 9);
    expect(ramps[0][1]).toBeCloseTo(sweepHz(note, 4060), 6);
    expect(ramps[0][1]).toBeLessThan(4000);
    expect(ramps[0][1]).toBeGreaterThan(FILTER_LOW_HZ);
    expect(ramps[1]).toEqual(['ramp', FILTER_OPEN_HZ, 15]);
    // (joined in its last moment there is no room to come down: it is left open, and the note ends)
    const late = rack();
    late.ctx.currentTime = 14.97;
    late.r.engage(note);
    expect(late.filter.frequency.calls.filter((c) => c[0] === 'ramp').map((c) => c[1])).toEqual([FILTER_OPEN_HZ]);
  });

  it('the sweep of a filter: open at the note’s ends, down at its middle, even in pitch between', () => {
    const note = { t0: 1000, t1: 3000 };
    expect(sweepHz(note, 1000)).toBe(FILTER_OPEN_HZ);
    expect(sweepHz(note, 2000)).toBeCloseTo(FILTER_LOW_HZ, 6);
    expect(sweepHz(note, 3000)).toBe(FILTER_OPEN_HZ);
    expect(sweepHz(note, 500)).toBe(FILTER_OPEN_HZ);
    // a quarter of the way: the geometric mean of its ends, both ways
    expect(sweepHz(note, 1500)).toBeCloseTo(Math.sqrt(FILTER_OPEN_HZ * FILTER_LOW_HZ), 6);
    expect(sweepHz(note, 2500)).toBeCloseTo(sweepHz(note, 1500), 6);
  });

  it('a gate alone takes the song past the filter, and through it only while a filter is on too', () => {
    const { ctx, r, filtered, unfiltered, wet } = rack();
    expect([filtered.gain.value, unfiltered.gain.value]).toEqual([0, 1]);
    ctx.currentTime = 11;
    r.engage(cue('gate', 1000, 5000));
    expect([wet.gain.settles, filtered.gain.settles, unfiltered.gain.settles]).toEqual([1, 0, 1]);
    r.engage(cue('filter', 1001, 5000));
    expect([filtered.gain.settles, unfiltered.gain.settles]).toEqual([1, 0]);
    ctx.currentTime = 12;
    r.release(1001);
    expect([wet.gain.settles, filtered.gain.settles, unfiltered.gain.settles]).toEqual([1, 0, 1]);
  });

  it('leaves nothing laid for later that comes true after all is let go: a retrigger caught early and let go, then the filter over it', () => {
    // the filter is held; the retrigger is caught 40 ms before its note (its part of the song's path is laid for
    // the note's start), let go of at once, and the filter 10 ms later: all before that start
    const { ctx, r, wet, dry, main, filtered, unfiltered } = rack();
    ctx.currentTime = 11;
    r.engage(cue('filter', 1000, 6000));
    ctx.currentTime = 13.96;
    r.engage(cue('retrigger', 4000, 4500, 125));
    ctx.currentTime = 13.97;
    r.release(4000);
    ctx.currentTime = 13.98;
    r.release(1000);
    expect(r.names).toBe('');
    // the song on its own path, whole: now, and with nothing left to change that at the note's start or its end
    expect([wet.gain.settles, dry.gain.settles, main.gain.settles, filtered.gain.settles, unfiltered.gain.settles]).toEqual([0, 1, 1, 0, 1]);
    for (const gain of [wet, dry, main, filtered, unfiltered]) expect(gain.gain.laidFrom(13.981)).toEqual([]);
  });

  it('a filter let go of under a retrigger caught early does not turn the song down before the retrigger’s note', () => {
    const { ctx, r, main } = rack();
    ctx.currentTime = 11;
    r.engage(cue('filter', 1000, 6000));
    ctx.currentTime = 13.96;
    r.engage(cue('retrigger', 4000, 4500, 125));
    ctx.currentTime = 13.98;
    r.release(1000);
    // up until the note's start, down under it, up again at its end
    expect(main.gain.laidFrom(13.98)).toEqual([
      [1, 3980],
      [0, 4000],
      [1, 4500],
    ]);
  });

  it('a retrigger’s slice is taken off the output once it has stopped', () => {
    const { ctx, r, output } = rack();
    ctx.currentTime = 14;
    r.engage(cue('retrigger', 4000, 4500, 125));
    const [loop] = ctx.sources;
    const slice = loop.out[0] as Gain;
    expect(slice.out).toEqual([output]);
    r.release(4000);
    loop.onended?.();
    expect(loop.out).toEqual([]);
    expect(slice.out).toEqual([]);
  });

  it('does nothing for a note already over, one caught twice, or a retrigger with no audio', () => {
    const { ctx, r } = rack(null);
    ctx.currentTime = 20;
    r.engage(cue('gate', 1000, 2000));
    expect(r.names).toBe('');
    r.engage(cue('retrigger', 9000, 9500, 125));
    expect([r.names, ctx.sources.length]).toEqual(['', 0]);
    r.engage(cue('gate', 9000, 12_000));
    r.engage(cue('gate', 9000, 12_000));
    expect(r.names).toBe('gate');
    r.release(12345);
    expect(r.names).toBe('gate');
  });
});
