import { TempoMap } from '../engine/tempo';
import type { Chart } from '../engine/types';
import type { PracticeOptions } from './App';

/** The densest four-bar cluster, with one lead-in bar. Segment playback includes both endpoints. */
export function breakPractice(chart: Pick<Chart, 'timing' | 'notes'>, times: readonly number[], end: number) {
  if (!times.length || !chart.notes.length || !Number.isFinite(end) || end <= 0) return null;
  const tempo = new TempoMap(chart.timing);
  const points = rangePoints(tempo.barLines(end), end);
  if (points[0] > 0) points.unshift(0);
  const breaks = times.map((ms) => Math.min(end, Math.max(0, ms))).sort((a, b) => a - b);
  const width = Math.min(4, points.length - 1);
  let winner = 0, first = 0, count = 0, left = 0, right = 0;
  for (let i = 0; i + width < points.length; i++) {
    while (left < breaks.length && breaks[left] < points[i]) left++;
    const boundary = points[i + width];
    while (right < breaks.length && (breaks[right] < boundary || boundary === end)) right++;
    // For equal coverage, start near the first miss, not three empty bars before it.
    if (right - left > count || (right - left === count && left === first && count > 0)) {
      winner = i;
      first = left;
      count = right - left;
    }
  }
  let startMs = points[Math.max(0, winner - 1)];
  const focusEndMs = points[winner + width];
  let endMs = focusEndMs < end ? focusEndMs - 0.001 : focusEndMs;
  // Two sweeps include overlapping chains of holds even in an unsorted imported chart.
  const holds = chart.notes.filter((n) => n.endT != null).sort((a, b) => a.t - b.t);
  for (let i = holds.length - 1; i >= 0; i--) {
    const h = holds[i];
    if (h.t < startMs && h.endT! >= startMs) startMs = h.t;
  }
  for (const h of holds) {
    if (h.t <= endMs && h.endT! > endMs) endMs = h.endT!;
  }
  if (!chart.notes.some((n) => n.t >= startMs && n.t <= endMs)) return null;
  const practice: PracticeOptions = { startMs, endMs, loop: true, rate: 0.85 };
  return { practice, count, focusMs: points[winner], focusEndMs, bars: width };
}

/** The bar lines of a chart up to its end, and its end (a segment can stop there). */
export function rangePoints(bars: readonly number[], durationMs: number): number[] {
  const points = bars.filter((b) => b >= 0 && b < durationMs);
  return points.length > 0 ? [...points, durationMs] : [0, durationMs];
}

/** The point nearest to `ms`. */
function nearest(points: readonly number[], ms: number): number {
  let best = 0;
  for (let i = 1; i < points.length; i++) if (Math.abs(points[i] - ms) < Math.abs(points[best] - ms)) best = i;
  return best;
}

/**
 * ←→: the segment a bar on (its length kept); Shift+←→: a bar longer or shorter (its end moves, a
 * bar at least). Null where it cannot go (the chart's start or end, one bar long).
 */
export function stepRange(points: readonly number[], [startMs, endMs]: readonly [number, number], dir: 1 | -1, resize: boolean): [number, number] | null {
  const a = nearest(points, startMs);
  const b = Math.max(a + 1, nearest(points, endMs));
  const [na, nb] = resize ? [a, b + dir] : [a + dir, b + dir];
  if (na < 0 || nb >= points.length || nb <= na) return null;
  return [points[na], points[nb]];
}

/** A section as a segment: from its first bar to the next section's (or the chart's end). */
export function sectionRange(points: readonly number[], startMs: number, endMs: number): [number, number] {
  const a = nearest(points, startMs);
  const b = Math.max(a + 1, nearest(points, endMs));
  return [points[a], points[Math.min(points.length - 1, b)]];
}
