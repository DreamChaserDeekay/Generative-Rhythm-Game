import { describe, expect, it } from 'vitest';
import type { ModeRecord } from '../api/client';
import { REPLAY_VERSION, ReplayOp, type ReplayData } from '../engine/replay';
import type { Chart } from '../engine/types';
import { comparePlay, drillFor, Passages, recoverProgress, RecoveryTracker, summarizePlay } from './playProgress';

function makeChart(withSections = true): Chart {
  return {
    formatVersion: 1,
    meta: {
      chartId: 'c-progress-test',
      audioHash: 'hash',
      title: 'Growth Song',
      artist: 'Tester',
      keyMode: '4K',
      lanes: ['D', 'F', 'J', 'K'],
      difficulty: 'HARD',
      level: 10,
      songId: 's-1',
      durationMs: 12_000,
    },
    timing: { offsetMs: 0, tempoMap: [{ beat: 0, bpm: 120 }], meter: [{ measure: 0, beatsPerMeasure: 4 }] },
    sections: withSections
      ? [
          { startBeat: 0, endBeat: 8, label: 'intro', energy: 0.2 },
          { startBeat: 8, endBeat: 16, label: 'chorus', group: 'A', energy: 0.9 },
          { startBeat: 16, endBeat: 24, label: 'chorus', group: 'A', energy: 1.0 },
        ]
      : undefined,
    notes: [
      { beat: 2, t: 1000, lane: 0, type: 'tap' },
      { beat: 4, t: 2000, lane: 1, type: 'tap' },
      { beat: 9, t: 4500, lane: 0, type: 'tap' },
      { beat: 11, t: 5500, lane: 2, type: 'hold', endBeat: 13, endT: 6500 },
      { beat: 18, t: 9000, lane: 1, type: 'tap' },
      { beat: 20, t: 10_000, lane: 3, type: 'tap' },
    ],
  };
}

describe('Phase 8 playProgress: passages, drill summary, replay recovery, growth comparison & in-play recovery tracker', () => {
  it('labels duplicate sections ordinally, counts hold tails, and excludes unplayed sections after failure', () => {
    const chart = makeChart(true);
    const full = summarizePlay(chart, {
      failedAtMs: null,
      judgements: [
        { noteMs: 1000, percent: 100 },
        { noteMs: 2000, percent: 100 },
        { noteMs: 4500, percent: 0 },
        { noteMs: 5500, percent: 100 },
        { noteMs: 6500, percent: 0 },
        { noteMs: 9000, percent: 100 },
        { noteMs: 10_000, percent: 100 },
      ],
    });
    expect(full.passages.rows.map((r) => r.name)).toEqual(['인트로', '첫 번째 후렴', '두 번째 후렴']);
    expect(full.sections).toEqual({ '0-4000': 0, '4000-8000': 2, '8000-12000': 0 });

    // Failed mid-song: second chorus never judged, must not be marked clean (0)
    const failed = summarizePlay(chart, {
      failedAtMs: 5800,
      judgements: [
        { noteMs: 1000, percent: 100 },
        { noteMs: 2000, percent: 100 },
        { noteMs: 4500, percent: 0 },
        { noteMs: 5500, percent: 0 },
      ],
    });
    expect(failed.sections).toEqual({ '0-4000': 0, '4000-8000': 2 });
    expect(failed.sections['8000-12000']).toBeUndefined();

    // Without sections, falls back to 4-bar time windows
    const noSec = new Passages(makeChart(false));
    expect(noSec.rows.length).toBeGreaterThan(0);
    expect(noSec.rows[0].name).toMatch(/^\d+:\d{2}–\d+:\d{2}$/);
  });

  it('names the weakest passage and counts FAST/SLOW errors inside the drill window', () => {
    const chart = makeChart(true);
    const marks = [
      { noteMs: 1000, percent: 100 },
      { noteMs: 2000, percent: 100 },
      { noteMs: 4500, percent: 0 },
      { noteMs: 5500, percent: 90, timing: 'fast' as const },
      { noteMs: 6500, percent: 0 },
      { noteMs: 9000, percent: 80, timing: 'slow' as const },
      { noteMs: 10_000, percent: 100 },
    ];
    const passages = new Passages(chart);
    const drill = drillFor(chart, marks, passages);
    expect(drill).not.toBeNull();
    expect(drill!.name).toBe('첫 번째 후렴');
    expect(drill!.count).toBe(2);
    expect(drill!.fast).toBe(1);
    expect(drill!.slow).toBe(1);
    expect(drill!.practice.rate).toBe(0.85);
    expect(drill!.practice.loop).toBe(true);
  });

  it('surfaces first clean chorus (preferring chorus over non-chorus) and compares breaks against previous best', () => {
    const chart = makeChart(true);
    const cleanRun = summarizePlay(chart, {
      failedAtMs: null,
      judgements: [
        { noteMs: 1000, percent: 100 },
        { noteMs: 2000, percent: 100 },
        { noteMs: 4500, percent: 100 },
        { noteMs: 5500, percent: 100 },
        { noteMs: 6500, percent: 100 },
        { noteMs: 9000, percent: 100 },
        { noteMs: 10_000, percent: 100 },
      ],
    });
    const prev: ModeRecord = {
      score: 780_000,
      rate: 78.5,
      lamp: 'CLEAR',
      maxCombo: 4,
      minBreaks: 3,
      plays: 2,
      bestScoreId: 10,
      hasReplay: true,
      progress: {
        tracked: 2,
        bestBreaks: 3,
        bestFailedAtMs: null,
        bestSections: { '0-4000': 1, '4000-8000': 2, '8000-12000': 0 },
        sectionMin: { '0-4000': 1, '4000-8000': 2, '8000-12000': 0 },
      },
    };
    const growth = comparePlay(cleanRun, { breaks: 0, rate: 100, failedAtMs: null }, prev);
    expect(growth).toEqual({
      first: '첫 번째 후렴',
      change: { name: '첫 번째 후렴', before: 2, now: 0 },
      rateDelta: 21.5,
      breaksDelta: -3,
    });

    // If earlier untracked plays exist (tracked < plays), never claim a false "first clean"
    const partialPrev: ModeRecord = {
      ...prev,
      plays: 4,
      progress: { ...prev.progress!, tracked: 2 },
    };
    const partialGrowth = comparePlay(cleanRun, { breaks: 0, rate: 100, failedAtMs: null }, partialPrev);
    expect(partialGrowth?.first).toBeUndefined();
    expect(partialGrowth?.change).toEqual({ name: '첫 번째 후렴', before: 2, now: 0 });
  });

  it('reconstructs missing section history from a score-matching replay and rejects mismatched replays', () => {
    const chart = makeChart(true);
    // Perfect tap on intro & second chorus, miss first chorus (flat [op, lane, ms] triples)
    const log: ReplayData['log'] = [
      ReplayOp.Press, 0, 1000, ReplayOp.Release, 0, 1040,
      ReplayOp.Press, 1, 2000, ReplayOp.Release, 1, 2040,
      ReplayOp.Update, 0, 8000,
      ReplayOp.Press, 1, 9000, ReplayOp.Release, 1, 9040,
      ReplayOp.Press, 3, 10_000, ReplayOp.Release, 3, 10_040,
      ReplayOp.Update, 0, 12_500,
    ];
    const replay: ReplayData = {
      version: REPLAY_VERSION,
      chartId: chart.meta.chartId,
      songId: 's-1',
      recordedAt: 1,
      settings: { judgementMode: 'NORMAL', ruleset: 'RESPECT', gaugeType: 'ASSIST_EASY', fever: 'OFF', placement: 'OFF', placementSeed: 1, hiSpeed: 4 },
      log,
      result: { score: 0, rate: 0, maxCombo: 0, lamp: 'CLEAR' },
    };
    const modeBase: ModeRecord = {
      score: 571_429,
      rate: 57.14,
      lamp: 'CLEAR',
      maxCombo: 2,
      minBreaks: 3,
      plays: 1,
      bestScoreId: 1,
      hasReplay: true,
    };
    // Wrong score -> rejected
    expect(recoverProgress(chart, { ...modeBase, score: 123_456 }, replay)).toBeUndefined();
    // Exact score -> recovers sectionBreaks (4/7 judgements = 571429)
    const recovered = recoverProgress(chart, modeBase, replay);
    expect(recovered).toBeDefined();
    expect(recovered?.bestSections).toEqual({ '0-4000': 0, '4000-8000': 3, '8000-12000': 0 });
    expect(recovered?.tracked).toBe(1);
  });

  it('announces clean recovery in-play once a previously missed or failed passage ends without BREAKs', () => {
    const chart = makeChart(true);
    const tracker = new RecoveryTracker(chart, {
      tracked: 1,
      bestBreaks: 2,
      bestFailedAtMs: null,
      bestSections: { '0-4000': 0, '4000-8000': 2, '8000-12000': 0 },
      sectionMin: { '0-4000': 0, '4000-8000': 2, '8000-12000': 0 },
    });
    // Intro clean (was already 0) -> no announcement
    tracker.judge(1000, false);
    tracker.judge(2000, false);
    expect(tracker.advance(4050)).toBeUndefined();
    // First chorus clean (previously 2 BREAKs) -> announces after end of passage
    tracker.judge(4500, false);
    tracker.judge(5500, false);
    tracker.judge(6500, false);
    expect(tracker.advance(7900)).toBeUndefined();
    expect(tracker.advance(8050)).toBe('첫 번째 후렴');
    // Does not repeat on subsequent frames
    expect(tracker.advance(8500)).toBeUndefined();
  });
});
