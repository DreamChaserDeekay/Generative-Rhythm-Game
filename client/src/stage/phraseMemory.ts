import type { ChartSection, StemName } from '../engine/types';
import { lastAtOrBefore, type Structure } from './structure';
import { seedOf } from './show';

/** Left and right hands, eight positions each, in musical time. Values encode duration. */
export interface PhraseTrace {
  seed: number;
  slots: Float32Array;
  previous: Float32Array | null;
  lastHand: -1 | 0 | 1;
  lastStem: StemName | null;
  lastMs: number;
  holdUntil: number;
}

function makeTrace(seed: number, previous: Float32Array | null): PhraseTrace {
  return { seed, slots: new Float32Array(16), previous, lastHand: 0, lastStem: null, lastMs: -Infinity, holdUntil: -Infinity };
}

/** Driven only by successful head judgements. Previous phrases are never inferred from future notes. */
export class PhraseMemory {
  private readonly starts: number[];
  private readonly ends: number[];
  private readonly barStarts: number[];
  private readonly traces: PhraseTrace[];
  private readonly fallback: PhraseTrace;

  constructor(
    private readonly structure: Pick<Structure, 'bars' | 'tempo'>,
    sections: readonly ChartSection[] | undefined,
    private readonly laneCount: number,
    seed: number,
  ) {
    const ordered = [...(sections ?? [])].sort((a, b) => a.startBeat - b.startBeat);
    this.starts = ordered.map((s) => structure.tempo.beatToMs(s.startBeat));
    this.ends = ordered.map((s) => s.endBeat == null ? Infinity : structure.tempo.beatToMs(s.endBeat));
    this.barStarts = structure.bars.map((b) => b.t0);
    this.fallback = makeTrace(seed, null);
    const groups = new Map<string, PhraseTrace>();
    this.traces = ordered.map((s, i) => {
      const group = (s.confidence ?? 0) >= 0.55 ? s.group?.trim() : '';
      const trace = makeTrace(seedOf(seed + '/' + (group || '#' + i)), group ? groups.get(group)?.slots ?? null : null);
      if (group) groups.set(group, trace);
      return trace;
    });
  }

  sample(ms: number): PhraseTrace {
    const i = lastAtOrBefore(this.starts, ms);
    return i >= 0 && ms < this.ends[i] ? this.traces[i] : this.fallback;
  }

  hit(n: { t: number; endT: number; lane: number; src?: StemName }): void {
    const trace = this.sample(n.t);
    const bar = this.structure.bars[lastAtOrBefore(this.barStarts, n.t)];
    const beat = this.structure.tempo.msToBeat(n.t);
    const phase = (beat - (bar?.beat ?? 0)) / (bar?.beats || 4);
    const hand = n.lane < this.laneCount / 2 ? -1 : 1;
    const index = (hand < 0 ? 0 : 8) + Math.floor((phase - Math.floor(phase)) * 8 + 1e-6) % 8;
    const length = Math.max(0, this.structure.tempo.msToBeat(n.endT) - beat);
    trace.slots[index] = Math.max(trace.slots[index], Math.min(1, 0.5 + 0.25 * length));
    trace.lastHand = hand;
    trace.lastStem = n.src ?? null;
    trace.lastMs = n.t;
    if (n.endT > n.t) trace.holdUntil = Math.max(trace.holdUntil, n.endT);
  }

  /** Prefer the last performed reprise over a sparse outro. Snapshot before the next run clears it. */
  signature(): number[] | undefined {
    let latest: PhraseTrace | undefined;
    for (const trace of [...this.traces, this.fallback]) {
      if (!trace.lastHand) continue;
      if (!latest || trace.previous || (!latest.previous && trace.lastMs > latest.lastMs)) latest = trace;
    }
    if (!latest) return;
    const previous = latest.previous;
    return Array.from(latest.slots, (value, i) => Math.max(value, (previous?.[i] ?? 0) * 0.65));
  }

  reset(): void {
    for (const t of [this.fallback, ...this.traces]) {
      t.slots.fill(0);
      t.lastHand = 0;
      t.lastStem = null;
      t.lastMs = -Infinity;
      t.holdUntil = -Infinity;
    }
  }
}
