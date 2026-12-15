import type { ModeRecord, ScoreProgress } from '../api/client';
import { ReplayPlayer, replaySession, type ReplayData } from '../engine/replay';
import type { JudgeMark, SessionResult } from '../engine/session';
import { TempoMap } from '../engine/tempo';
import type { Chart } from '../engine/types';
import { lastAtOrBefore } from '../stage/structure';
import { clockText } from './format';
import { breakPractice, rangePoints } from './practiceRange';
import { sectionLabel } from './sections';

interface Passage {
  key: string;
  name: string;
  chorus: boolean;
  start: number;
  end: number;
  expected: number;
  judged: number;
  breaks: number;
}

const ordinal = ['첫 번째', '두 번째', '세 번째', '네 번째', '다섯 번째'];
const timeRange = (a: number, b: number) => clockText(a) + '–' + clockText(b);

/** All comparisons use note time, including tails. A timeout can arrive a bar after its note. */
export class Passages {
  readonly rows: Passage[] = [];
  private readonly starts: number[];
  readonly end: number;

  constructor(chart: Chart) {
    const tempo = new TempoMap(chart.timing);
    const end = this.end = chart.notes.reduce((t, n) => Math.max(t, n.endT ?? n.t), Math.max(1, chart.meta.durationMs ?? 0));
    const add = (start: number, stop: number, name: string, chorus: boolean) => {
      if (stop <= start) return;
      const key = Math.round(start) + '-' + Math.round(stop);
      this.rows.push({ key, start, end: stop, name, chorus, expected: 0, judged: 0, breaks: 0 });
    };
    const sections = [...(chart.sections ?? [])].sort((a, b) => a.startBeat - b.startBeat);
    const counts = new Map<string, number>();
    const totals = new Map<string, number>();
    for (const s of sections) totals.set(s.label, (totals.get(s.label) ?? 0) + 1);
    sections.forEach((s, i) => {
      const n = counts.get(s.label) ?? 0;
      counts.set(s.label, n + 1);
      const prefix = totals.get(s.label) === 1 ? '' : (ordinal[n] ?? (n + 1) + '번째') + ' ';
      const until = s.endBeat ?? sections[i + 1]?.startBeat;
      add(Math.max(0, tempo.beatToMs(s.startBeat)), until == null ? end : Math.min(end, tempo.beatToMs(until)),
        prefix + sectionLabel(s.label), s.label === 'chorus');
    });
    if (!this.rows.length) {
      const points = rangePoints(tempo.barLines(end), end);
      if (points[0] > 0) points.unshift(0);
      for (let i = 0; i < points.length - 1; i += 4) {
        const until = points[Math.min(i + 4, points.length - 1)];
        add(points[i], until, timeRange(points[i], until), false);
      }
    }
    this.starts = this.rows.map(p => p.start);
    for (const n of chart.notes) {
      const head = this.at(n.t);
      if (head) head.expected++;
      if (n.type === 'hold' && n.endT != null && n.endT > n.t) {
        const tail = this.at(n.endT);
        if (tail) tail.expected++;
      }
    }
  }

  at(ms: number): Passage | undefined {
    const p = this.rows[lastAtOrBefore(this.starts, ms)];
    return p && (ms < p.end || (p.end === this.end && ms === this.end)) ? p : undefined;
  }

  judge(ms: number, missed: boolean): void {
    const row = this.at(ms);
    if (!row) return;
    row.judged++;
    if (missed) row.breaks++;
  }

  /** A stopped run can identify the failed passage, never claim an unplayed one was clean. */
  counts(failedAt: number | null): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const p of this.rows) {
      if (!p.expected || !p.judged || (failedAt !== null && p.start > failedAt)) continue;
      if (p.judged === p.expected || (failedAt !== null && p.breaks > 0)) counts[p.key] = p.breaks;
    }
    return counts;
  }
}

export function summarizePlay(chart: Chart, result: Pick<SessionResult, 'judgements' | 'failedAtMs'>) {
  const passages = new Passages(chart);
  for (const mark of result.judgements) passages.judge(mark.noteMs, mark.percent === 0);
  return { passages, sections: passages.counts(result.failedAtMs) };
}

export function drillFor(chart: Chart, marks: readonly JudgeMark[], passages: Passages) {
  const missed = marks.filter(m => m.percent === 0).map(m => m.noteMs);
  const drill = breakPractice(chart, missed, passages.end);
  if (!drill) return null;
  const votes = new Map<Passage, number>();
  let fast = 0, slow = 0;
  for (const m of marks) {
    if (m.noteMs < drill.focusMs || (m.noteMs >= drill.focusEndMs && drill.focusEndMs < passages.end)) continue;
    if (m.timing === 'fast') fast++;
    if (m.timing === 'slow') slow++;
    const row = passages.at(m.noteMs);
    if (row && !m.percent) votes.set(row, (votes.get(row) ?? 0) + 1);
  }
  const primary = [...votes].sort((a, b) => b[1] - a[1])[0]?.[0];
  const name = chart.sections?.length && primary ? primary.name : timeRange(drill.focusMs, drill.focusEndMs);
  return { ...drill, name, fast, slow };
}

/** Older scores have no section summary. Accept only a best replay that reproduces its stored score. */
export function recoverProgress(chart: Chart, mode: ModeRecord, replay: ReplayData): ScoreProgress | undefined {
  const session = replaySession(chart, replay, replay.settings.ruleset);
  if (!session) return;
  new ReplayPlayer(replay.log).feed(session, Infinity);
  const result = session.result();
  if ((!session.finished && !session.hasFailed) || result.score !== mode.score) return;
  const { sections } = summarizePlay(chart, result);
  const sectionMin = { ...mode.progress?.sectionMin };
  for (const [key, n] of Object.entries(sections)) sectionMin[key] = Math.min(sectionMin[key] ?? n, n);
  return { bestBreaks: result.breaks, bestFailedAtMs: result.failedAtMs, bestSections: sections,
    sectionMin, tracked: (mode.progress?.tracked ?? 0) + 1 };
}

export interface Growth {
  first?: string;
  change?: { name: string; before: number; now: number };
  rateDelta?: number;
  breaksDelta?: number;
}

export function comparePlay(summary: ReturnType<typeof summarizePlay>, result: Pick<SessionResult, 'breaks' | 'rate' | 'failedAtMs'>,
  previous?: ModeRecord): Growth | undefined {
  const history = previous?.progress;
  if (!history || !previous) return;
  const growth: Growth = {};
  if (result.failedAtMs === null && history.bestFailedAtMs === null) {
    growth.rateDelta = (Math.round(result.rate * 100) - Math.round(previous.rate * 100)) / 100;
    growth.breaksDelta = result.breaks - history.bestBreaks;
  }
  let first: Passage | undefined;
  // Compare the same passage with the old best, even when this run's weakest point moved.
  for (const p of summary.passages.rows) {
    const now = summary.sections[p.key];
    if (now === undefined || p.judged !== p.expected || (result.failedAtMs !== null && result.failedAtMs < p.end)) continue;
    const min = history.sectionMin[p.key];
    if (now === 0 && min > 0 && history.tracked === previous.plays &&
        (!first || (p.chorus && !first.chorus) || (p.chorus === first.chorus && min > history.sectionMin[first.key]))) first = p;
    const before = history.bestSections?.[p.key];
    if (before && (!growth.change || before > growth.change.before ||
        (before === growth.change.before && now < growth.change.now))) growth.change = { name: p.name, before, now };
  }
  if (first) growth.first = first.name;
  return growth.first || growth.change || growth.rateDelta !== undefined ? growth : undefined;
}

/** One pass over the section boundaries. No scans of the chart during a frame. */
export class RecoveryTracker {
  private readonly passages: Passages;
  private cursor = 0;
  constructor(chart: Chart, private readonly history: ScoreProgress) {
    this.passages = new Passages(chart);
  }

  judge(ms: number, missed: boolean): void {
    this.passages.judge(ms, missed);
  }

  advance(ms: number): string | undefined {
    const { rows } = this.passages;
    let clean: string | undefined;
    while (this.cursor < rows.length) {
      const p = rows[this.cursor];
      if (ms < p.end || p.judged < p.expected) break;
      this.cursor++;
      if (!p.expected || p.breaks) continue;
      const failed = this.history.bestFailedAtMs;
      if (this.history.bestSections?.[p.key] || (failed != null && this.passages.at(failed) === p)) clean = p.name;
    }
    return clean;
  }
}
