import { describe, expect, it } from 'vitest';
import { FILTER_LOW_HZ, FILTER_OPEN_HZ, FxRack, planFx, type FxCue, type FxNote, type FxSong } from './fxRack';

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

  it('takes twice as long a part of a fast beat: no chop too short to hear', () => {
    // a beat of 240 ms: a quarter of it (60 ms) is too short, so a half
    const cues = planFx([{ index: 0, lane: 5, t: 1000, endT: 1300 }, { index: 1, lane: 5, t: 2000, endT: 3000 }], fx6, () => 240);
    expect([cues.get(0)!.kind, cues.get(0)!.stepMs]).toEqual(['retrigger', 120]);
    expect([cues.get(1)!.kind, cues.get(1)!.stepMs]).toEqual(['gate', 240]);
  });
});

/** An AudioParam that writes down what it is asked. */
class Param {
  readonly calls: [string, ...number[]][] = [];
  constructor(public value: number) {}
  cancelScheduledValues(t: number) {
    this.calls.push(['cancel', t]);
  }
  setValueAtTime(v: number, t: number) {
    this.calls.push(['set', v, t]);
  }
  setTargetAtTime(v: number, t: number, k: number) {
    this.calls.push(['target', v, t, k]);
  }
  exponentialRampToValueAtTime(v: number, t: number) {
    this.calls.push(['ramp', v, t]);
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
  const inner = r as unknown as { main: Gain; dry: Gain; wet: Gain; filter: Filter; gate: Gain };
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
    r.engage(cue('filter', 1000, 3000), 1000);
    expect(r.names).toBe('filter');
    expect([dry.gain.heading, wet.gain.heading]).toEqual([0, 1]);
    const ramps = filter.frequency.calls.filter((c) => c[0] === 'ramp');
    expect(ramps).toEqual([
      ['ramp', FILTER_LOW_HZ, 12],
      ['ramp', FILTER_OPEN_HZ, 13],
    ]);
    ctx.currentTime = 12.4;
    r.release(1000);
    expect([dry.gain.heading, wet.gain.heading]).toEqual([1, 0]);
    expect(filter.frequency.heading).toBe(FILTER_OPEN_HZ);
    expect(r.names).toBe('');
  });

  it('a gate: chops on the note’s own grid, however late it is caught', () => {
    const { ctx, r, gate, wet } = rack();
    // caught 60 ms into a note that starts at 2 s (steps of 250 ms: on for the first half of each)
    ctx.currentTime = 12.06;
    r.engage(cue('gate', 2000, 3000), 2060);
    expect(wet.gain.heading).toBe(1);
    // up now (the first step's first half), down at 2.125 s, up at 2.25 s, … to the note's end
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
    ]);
    ctx.currentTime = 12.5;
    r.release(2000);
    expect(gate.gain.heading).toBe(1);
    expect(wet.gain.heading).toBe(0);
  });

  it('a retrigger: the slice at the note’s start repeated from a second source, the song itself turned down', () => {
    const { ctx, r, main, dry } = rack();
    ctx.currentTime = 14.03;
    r.engage(cue('retrigger', 4000, 4500, 125), 4030);
    const [loop] = ctx.sources;
    expect([loop.loop, loop.loopStart, loop.loopEnd]).toEqual([true, 4, 4.125]);
    // joined 30 ms into the slice, where it would be by now
    expect(loop.started![0]).toBe(14.03);
    expect(loop.started![1]).toBeCloseTo(4.03, 9);
    expect(main.gain.heading).toBe(0);
    // (the song stays on its own path: a retrigger is no filter)
    expect(dry.gain.heading).toBe(1);
    ctx.currentTime = 14.3;
    r.release(4000);
    expect(main.gain.heading).toBe(1);
    expect(loop.stopped[loop.stopped.length - 1]).toBeCloseTo(14.33, 9);
  });

  it('keeps one effect on while another goes: a filter stays under a gate let go of', () => {
    const { ctx, r, wet, gate, filter } = rack();
    ctx.currentTime = 11;
    r.engage(cue('filter', 1000, 5000), 1000);
    r.engage(cue('gate', 1001, 5000), 1001);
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

  it('does nothing for a note already over, one caught twice, or a retrigger with no audio', () => {
    const { ctx, r } = rack(null);
    ctx.currentTime = 20;
    r.engage(cue('gate', 1000, 2000), 2500);
    expect(r.names).toBe('');
    r.engage(cue('retrigger', 9000, 9500, 125), 9000);
    expect([r.names, ctx.sources.length]).toEqual(['', 0]);
    r.engage(cue('gate', 9000, 12_000), 9000);
    r.engage(cue('gate', 9000, 12_000), 9100);
    expect(r.names).toBe('gate');
    r.release(12345);
    expect(r.names).toBe('gate');
  });
});
