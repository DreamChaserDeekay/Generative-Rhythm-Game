import { describe, expect, it } from 'vitest';
import { backdropBrightness, PaceWatch, tooSlow } from './backdrop';

describe('how the backdrop is drawn', () => {
  it('steps down for frames that come slowly, by the screen’s own pace: a screen of 30 pictures a second is not a slow one', () => {
    // a screen of 60 or more: frames 28 ms apart and over are slow
    expect(tooSlow(17, 16.7)).toBe(false);
    expect(tooSlow(27)).toBe(false);
    expect(tooSlow(33.3, 16.7)).toBe(true);
    expect(tooSlow(33.3, 6.9)).toBe(true);
    // a screen of 30 (no frame has ever come sooner than 33 ms): its own pace is not slow, half of it is
    expect(tooSlow(33.4, 33.3)).toBe(false);
    expect(tooSlow(45, 33.3)).toBe(false);
    expect(tooSlow(52, 33.3)).toBe(true);
    // (no pace known yet: the plain limit)
    expect(tooSlow(30, 0)).toBe(true);
  });

  /** Frames `gaps` apart one after another from `t`: when the watch first says to step down (ms from the start), or -1. */
  function watched(watch: PaceWatch, gaps: number[], t = 0): { at: number; end: number } {
    let at = -1;
    for (const gap of gaps) {
      t += gap;
      if (watch.frame(gap, t) && at < 0) at = t;
    }
    return { at, end: t };
  }
  const run = (gap: number, forMs: number) => Array.from({ length: Math.round(forMs / gap) }, () => gap);

  it('watches the frames: steps down once they have been slow for two seconds, not for one long frame', () => {
    // a play at 60 a second all through: never
    expect(watched(new PaceWatch(), run(16.7, 20_000)).at).toBe(-1);
    // one frame of 300 ms among them: never
    expect(watched(new PaceWatch(), [...run(16.7, 3000), 300, ...run(16.7, 5000)]).at).toBe(-1);
    // at 60, then 30 a second: after two seconds of it (and the moment its mean takes to get there)
    const slowed = watched(new PaceWatch(), [...run(16.7, 3000), ...run(33.3, 6000)]);
    expect(slowed.at).toBeGreaterThan(3000 + 2000);
    expect(slowed.at).toBeLessThan(3000 + 3200);
    // a screen of 30 a second from the first frame: its own pace, never slow; at half of it, it is
    expect(watched(new PaceWatch(), run(33.3, 20_000)).at).toBe(-1);
    expect(watched(new PaceWatch(), [...run(33.3, 3000), ...run(66.6, 6000)]).at).toBeGreaterThan(5000);
  });

  it('starts over after a step down: the next comes after two more seconds of slow frames, not at once', () => {
    const watch = new PaceWatch();
    const first = watched(watch, [...run(16.7, 1000), ...run(40, 4000)]);
    expect(first.at).toBeGreaterThan(0);
    watch.again();
    const more = watched(watch, run(40, 1500), first.end);
    expect(more.at).toBe(-1);
    expect(watched(watch, run(40, 1500), more.end).at).toBeGreaterThan(more.end);
  });

  it('is brighter than 배경 밝기 says, and never darker for a brighter setting', () => {
    let last = -1;
    for (let v = 0; v <= 1.0001; v += 0.05) {
      const b = backdropBrightness(v);
      expect(b).toBeGreaterThanOrEqual(Math.min(1, v) - 1e-9);
      expect(b).toBeGreaterThanOrEqual(last);
      last = b;
    }
    expect(backdropBrightness(1)).toBeCloseTo(1, 9);
    expect(backdropBrightness(0)).toBe(0);
  });
});
