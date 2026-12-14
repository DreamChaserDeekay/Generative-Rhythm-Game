import type { StageNote } from './structure';

/** Pressure points on the song clock, so a seek, retry and replay get the same motion. */
export function readingPeaks(notes: readonly StageNote[], lanes: readonly { kind: 'key' | 'side' }[]): number[] {
  // Imported and editor charts need not be in the order the session ultimately plays them.
  if (notes.some((n, i) => i > 0 && n.t < notes[i - 1].t)) notes = [...notes].sort((a, b) => a.t - b.t);
  const times = new Set<number>();
  const lastByLane: number[] = [];
  const holds = notes.filter(n => n.endT !== undefined && n.endT > n.t).map(n => n.endT!).sort((a, b) => a - b);
  let tail = 0;
  let start = 0;
  const lastHand = [-Infinity, -Infinity];
  for (let i = 0; i < notes.length; i++) {
    const { t, lane } = notes[i];
    while (tail < holds.length && holds[tail] < t - 120) tail++;
    while (start < i && notes[start].t < t - 500) start++;
    if (t - lastByLane[lane] <= 165) {
      times.add(lastByLane[lane]);
      times.add(t);
    }
    lastByLane[lane] = t;
    // In odd modes the middle key is playable with either hand. Do not assume a hand for it.
    const side = 2 * lane - (lanes.length - 1);
    if (side !== 0) {
      const hand = side < 0 ? 0 : 1;
      const other = lastHand[1 - hand];
      if (t - other <= 35) {
        times.add(other);
        times.add(t);
      }
      lastHand[hand] = t;
    }
    if (i - start >= 4) {
      times.add(notes[start].t);
      times.add(t);
    }
    if ((i >= 2 && t - notes[i - 2].t <= 35) ||
        (lanes[lane]?.kind === 'side' && holds[tail] <= t + 120)) times.add(t);
  }
  return [...times].sort((a, b) => a - b);
}

/** Ease in over 500ms, stay steady through the note and recover over 500ms. */
export function readingWeight(peaks: readonly number[], t: number): number {
  let lo = 0, hi = peaks.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (peaks[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  const distance = Math.min((peaks[lo] ?? Infinity) - t, t - (peaks[lo - 1] ?? -Infinity));
  const x = Math.min(1, Math.max(0, (distance - 260) / 500));
  return 1 - x * x * (3 - 2 * x);
}
