import type { JudgeEvent } from '../engine/session';
import type { ChartSection, StemName } from '../engine/types';
import { lastAtOrBefore, type Structure } from './structure';
import { seedOf } from './show';

type Hand = -1 | 0 | 1;
type Note = { t: number; endT: number; lane: number; src?: StemName };

export interface Motif {
  seed: number;
  slots: Float32Array;
  dominantStem: StemName | null;
}

/** Eight bar positions per hand. Only confident repetitions share a reference. */
export interface PhraseTrace extends Motif {
  previous: Float32Array | null;
  occurrence: number;
  /** Mean judgement percent as a fraction, including misses and tails. */
  accuracy: number | null;
  firstHand: Hand;
  lastHand: Hand;
  lastStem: StemName | null;
  lastMs: number;
  holdUntil: number;
}

interface Group {
  count: number;
  anchor: number;
}

interface SectionTrace extends PhraseTrace {
  group?: Group;
  peak: boolean;
  outro: boolean;
  counts: Record<StemName, number>;
  judged: number;
  total: number;
  filled: number;
}

function makeTrace(seed: number, label = '', group?: Group): SectionTrace {
  return {
    seed, group, peak: label === 'chorus' || label === 'drop', outro: label === 'outro',
    slots: new Float32Array(16), previous: null, occurrence: group ? ++group.count : 1,
    firstHand: 0, lastHand: 0, lastStem: null, lastMs: -Infinity, holdUntil: -Infinity,
    dominantStem: null, counts: { drums: 0, bass: 0, vocals: 0, other: 0 },
    accuracy: null, judged: 0, total: 0, filled: 0,
  };
}

export class PhraseMemory {
  private readonly starts: number[];
  private readonly ends: number[];
  private readonly barStarts: number[];
  private readonly traces: SectionTrace[];
  private readonly fallback: SectionTrace;
  private readonly holds: Float64Array;
  private holdUntil = -Infinity;
  private firstHand: Hand = 0;
  private readonly motif: Motif = { seed: 0, slots: new Float32Array(16), dominantStem: null };
  private dirty = true;
  private hasMotif = false;

  constructor(
    private readonly structure: Pick<Structure, 'bars' | 'tempo'>,
    sections: readonly ChartSection[] | undefined,
    private readonly laneCount: number,
    seed: number,
  ) {
    const ordered = [...(sections ?? [])].sort((a, b) => a.startBeat - b.startBeat);
    this.starts = ordered.map(s => structure.tempo.beatToMs(s.startBeat));
    this.ends = ordered.map(s => s.endBeat == null ? Infinity : structure.tempo.beatToMs(s.endBeat));
    this.barStarts = structure.bars.map(b => b.t0);
    this.holds = new Float64Array(laneCount).fill(-Infinity);
    this.fallback = makeTrace(seed);
    const groups = new Map<string, Group>();
    this.traces = ordered.map((s, i) => {
      const key = (s.confidence ?? 0) >= 0.55 ? s.group?.trim() : '';
      if (key && !groups.has(key)) groups.set(key, { count: 0, anchor: i });
      return makeTrace(seedOf(seed + '/' + (key || '#' + i)), s.label, key ? groups.get(key) : undefined);
    });
  }

  private index(ms: number): number {
    const i = lastAtOrBefore(this.starts, ms);
    return i >= 0 && ms < this.ends[i] ? i : -1;
  }

  private reference(trace: SectionTrace): SectionTrace | undefined {
    const first = trace.group && this.traces[trace.group.anchor];
    return first && first.occurrence < trace.occurrence ? first : undefined;
  }

  sample(ms: number): PhraseTrace {
    const trace = this.traces[this.index(ms)] ?? this.fallback;
    trace.previous = this.reference(trace)?.slots ?? null;
    trace.firstHand = this.firstHand;
    trace.holdUntil = this.holdUntil;
    return trace;
  }

  /** Record the judgement stream in session order, independent of when frames are rendered.
   * Untimed FX misses are scored MAX 1% by the engine. They are not played inputs. */
  judge(n: Note, event: Pick<JudgeEvent, 'kind' | 'percent' | 'isBreak' | 'errorMs' | 'timeMs'>): void {
    const i = this.index(n.t);
    const trace = this.traces[i] ?? this.fallback;
    trace.total += event.isBreak ? 0 : event.percent;
    trace.judged++;
    trace.accuracy = trace.total / (100 * trace.judged);
    this.dirty = true;
    if (event.kind === 'tail') {
      if (this.holds[n.lane] === n.endT) {
        this.mark(trace, n, Math.min(n.endT, event.timeMs));
        this.holds[n.lane] = -Infinity;
        this.holdUntil = Math.max(...this.holds);
      }
    } else if (!event.isBreak && event.errorMs !== null) {
      this.addHead(i, trace, n, n.t);
    }
  }

  /** A complete hit supplied without a separate tail judgement. */
  hit(n: Note): void {
    const i = this.index(n.t);
    this.addHead(i, this.traces[i] ?? this.fallback, n, n.endT);
    this.dirty = true;
  }

  /** A live hold starts as a tap. Its tail extends that same mark by the duration actually held. */
  private addHead(i: number, trace: SectionTrace, n: Note, performedEnd: number): void {
    const group = trace.group;
    if (group && (!this.traces[group.anchor].filled || i < group.anchor)) group.anchor = i;
    this.mark(trace, n, performedEnd);
    trace.lastHand = n.lane < this.laneCount / 2 ? -1 : 1;
    this.firstHand ||= trace.lastHand;
    trace.lastStem = n.src ?? null;
    trace.lastMs = n.t;
    if (n.src) {
      const count = ++trace.counts[n.src];
      if (!trace.dominantStem || count > trace.counts[trace.dominantStem]) trace.dominantStem = n.src;
    }
    if (n.endT > n.t) {
      this.holds[n.lane] = n.endT;
      this.holdUntil = Math.max(this.holdUntil, n.endT);
    }
  }

  private mark(trace: SectionTrace, n: Note, end: number): void {
    const bar = this.structure.bars[lastAtOrBefore(this.barStarts, n.t)];
    const beat = this.structure.tempo.msToBeat(n.t);
    const phase = (beat - (bar?.beat ?? 0)) / (bar?.beats || 4);
    const index = (n.lane < this.laneCount / 2 ? 0 : 8) + Math.floor((phase - Math.floor(phase)) * 8 + 1e-6) % 8;
    const length = Math.max(0, this.structure.tempo.msToBeat(end) - beat);
    if (!trace.slots[index]) trace.filled++;
    trace.slots[index] = Math.max(trace.slots[index], Math.min(1, 0.5 + 0.25 * length));
  }

  /** Prefer a performed chorus/drop, then ordinary sections, then an outro. Within each
   * category take the last performed reprise or, lacking one, the most complete pattern. */
  private compare(a: SectionTrace, b: SectionTrace): number {
    if (a.peak !== b.peak) return a.peak ? 1 : -1;
    if (a.outro !== b.outro) return a.outro ? -1 : 1;
    const repeat = !!this.reference(a)?.filled;
    if (repeat !== !!this.reference(b)?.filled) return repeat ? 1 : -1;
    if (repeat) return a.lastMs - b.lastMs;
    return a.filled - b.filled || (a.accuracy ?? 0) - (b.accuracy ?? 0) || a.lastMs - b.lastMs;
  }

  /** Shared by the closing stage and result card. No scan or allocation on unchanged frames. */
  finale(): Motif | undefined {
    if (!this.dirty) return this.hasMotif ? this.motif : undefined;
    let best = this.fallback.filled ? this.fallback : undefined;
    for (const trace of this.traces) {
      if (trace.filled && (!best || this.compare(trace, best) > 0)) best = trace;
    }
    this.dirty = false;
    this.hasMotif = !!best;
    if (!best) return;
    const previous = this.reference(best);
    this.motif.seed = best.seed;
    this.motif.dominantStem = best.dominantStem ?? previous?.dominantStem ?? null;
    for (let i = 0; i < 16; i++) {
      this.motif.slots[i] = Math.max(best.slots[i], (previous?.slots[i] ?? 0) * 0.65);
    }
    return this.motif;
  }

  signature(): number[] | undefined {
    const motif = this.finale();
    return motif && Array.from(motif.slots);
  }

  reset(): void {
    this.holds.fill(-Infinity);
    this.holdUntil = -Infinity;
    this.firstHand = 0;
    this.dirty = true;
    this.motif.slots.fill(0);
    for (const [i, t] of [...this.traces, this.fallback].entries()) {
      if (t.group && t.occurrence === 1) t.group.anchor = i;
      t.slots.fill(0);
      t.previous = null;
      t.firstHand = t.lastHand = 0;
      t.lastStem = t.dominantStem = null;
      t.lastMs = t.holdUntil = -Infinity;
      t.accuracy = null;
      t.total = t.judged = t.filled = 0;
      t.counts.drums = t.counts.bass = t.counts.vocals = t.counts.other = 0;
    }
  }
}
