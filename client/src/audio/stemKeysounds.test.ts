import { describe, expect, it } from 'vitest';
import type { StemName } from '../engine/types';
import { emptyPressNote, keysoundStems, planStemKeysounds, scheduleStemCut, StemKeysoundVoices, stemKeysoundLabel } from './stemKeysounds';

const OPTIONS = { stemShare: 0.1, maxSliceMs: 4000, chordMs: 30, fadeMs: 3, ghostMs: 300 };

function notes(spec: [number, StemName | undefined][]) {
  return spec.map(([t, src]) => ({ t, src }));
}

describe('stem keysounds', () => {
  it('uses the active melody instrument without changing the saved note or cutting off the other voice', () => {
    const list = notes([[0, 'other'], [200, 'other'], [200, 'other'], [300, 'bass'], [400, 'other'], [600, 'other']]);
    const route = { melody: 'ggppgo', hopMs: 100 };
    const plan = planStemKeysounds(list, 800, ['bass', 'other', 'guitar', 'piano'], OPTIONS, route)!;
    expect(plan.stems).toEqual(['bass', 'other', 'guitar', 'piano']);
    expect(plan.ranges.guitar).toEqual([[0, 800]]);
    expect(plan.ranges.piano).toEqual([[200, 800]]);
    expect(plan.ranges.other).toEqual([[600, 800]]);
    expect(plan.noteSlice[1]).toBe(plan.noteSlice[2]);
    expect(list.map((n) => n.src)).toEqual(['other', 'other', 'other', 'bass', 'other', 'other']);
    const normal = planStemKeysounds(list, 800, ['bass', 'other'], OPTIONS)!;
    expect(normal.stems).toEqual(['bass', 'other']);
    expect(normal.ranges.other).toEqual([[0, 800]]);
  });

  it('keysounds the stems enough notes follow', () => {
    const list = notes([
      ...Array.from({ length: 10 }, (_, i): [number, StemName] => [i * 100, 'vocals']),
      ...Array.from({ length: 6 }, (_, i): [number, StemName] => [i * 100 + 50, 'drums']),
      [2000, 'bass'],
      [2100, undefined],
      [2200, undefined],
      [2300, undefined],
    ]);
    expect(keysoundStems(list, OPTIONS)).toEqual(['drums', 'vocals']);
  });

  it('slices each stem from note to note, shares chords and caps long gaps', () => {
    const list = notes([
      [1000, 'vocals'],
      [1500, 'vocals'],
      [1510, 'vocals'],
      [2500, 'vocals'],
      [9000, 'vocals'],
      [3000, 'drums'],
      [3500, undefined],
      [12000, 'vocals'],
    ]);
    const plan = planStemKeysounds(list, 10000, ['vocals', 'drums'], OPTIONS)!;
    expect(plan.stems).toEqual(['drums', 'vocals']);
    const slice = (i: number) => {
      const s = plan.noteSlice[i];
      return s === null ? null : [plan.slices[s].stem, plan.slices[s].startMs, plan.slices[s].endMs];
    };
    expect(slice(0)).toEqual(['vocals', 1000, 1500]);
    expect(slice(1)).toEqual(['vocals', 1500, 2500]);
    expect(plan.noteSlice[2]).toBe(plan.noteSlice[1]);
    expect(slice(3)).toEqual(['vocals', 2500, 6500]);
    expect(slice(4)).toEqual(['vocals', 9000, 10000]);
    expect(slice(5)).toEqual(['drums', 3000, 7000]);
    expect(slice(6)).toBeNull();
    expect(slice(7)).toBeNull(); // after the end of the song
    expect(plan.ranges.vocals).toEqual([
      [1000, 6500],
      [9000, 10000],
    ]);
    expect(plan.ranges.drums).toEqual([[3000, 7000]]);
    expect(stemKeysoundLabel(plan)).toBe('키음 드럼·보컬');
  });

  it('ends a slice with its own sound and leaves the rest of the stem in the background', () => {
    // generator 0.9.51: srcEnd is where the note's sound ends (the stem's next sound)
    const list = [
      { t: 1000, src: 'other' as StemName, srcEnd: 1250 },
      { t: 2000, src: 'other' as StemName, srcEnd: 2125 },
      { t: 2010, src: 'other' as StemName, srcEnd: 2400 }, // the same chord: the later end
      { t: 3000, src: 'other' as StemName, srcEnd: 3600 }, // past the next note: the next note wins
      { t: 3500, src: 'other' as StemName },
      { t: 6000, src: 'drums' as StemName, srcEnd: 6200 },
    ];
    const plan = planStemKeysounds(list, 10000, ['other', 'drums'], OPTIONS)!;
    const slice = (i: number) => {
      const s = plan.noteSlice[i];
      return s === null ? null : [plan.slices[s].startMs, plan.slices[s].endMs];
    };
    expect(slice(0)).toEqual([1000, 1250]);
    expect(slice(1)).toEqual([2000, 2400]);
    expect(plan.noteSlice[2]).toBe(plan.noteSlice[1]);
    expect(slice(3)).toEqual([3000, 3500]);
    expect(slice(4)).toEqual([3500, 7500]); // no srcEnd (an older chart): note to note, at most maxSliceMs
    expect(slice(5)).toEqual([6000, 6200]);
    // between the slices the stem plays in the background
    expect(plan.ranges.other).toEqual([
      [1000, 1250],
      [2000, 2400],
      [3000, 7500],
    ]);
    expect(plan.ranges.drums).toEqual([[6000, 6200]]);
  });

  it('leaves stems that were not loaded, and charts without sources, in the background', () => {
    const list = notes([
      [1000, 'vocals'],
      [2000, 'drums'],
    ]);
    const plan = planStemKeysounds(list, 5000, ['drums'], OPTIONS)!;
    expect(plan.stems).toEqual(['drums']);
    expect(plan.noteSlice).toEqual([null, 0]);
    expect(planStemKeysounds(notes([[1000, undefined]]), 5000, ['drums'], OPTIONS)).toBeNull();
  });

  it("picks the lane's next note for an empty press, or its last one", () => {
    const times = [500, 1500, 2500, 3500];
    const lane = [0, 2, 3]; // indices of this lane's notes
    const timeOf = (i: number) => times[i];
    expect(emptyPressNote(lane, timeOf, 0)).toBe(0);
    expect(emptyPressNote(lane, timeOf, 600)).toBe(2);
    expect(emptyPressNote(lane, timeOf, 2500)).toBe(2);
    expect(emptyPressNote(lane, timeOf, 9000)).toBe(3);
    expect(emptyPressNote([], timeOf, 100)).toBeNull();
  });

  it('plays the start of a slice over the song on an empty press, without cutting the stem', () => {
    const ctx = new FakeContext();
    const plan = planStemKeysounds(notes([[1000, 'drums'], [2000, 'drums']]), 5000, ['drums'], OPTIONS)!;
    const buffers = new Map([['drums' as StemName, { duration: 5 } as AudioBuffer]]);
    const voices = new StemKeysoundVoices(ctx as unknown as BaseAudioContext, {} as AudioNode, plan, buffers, { originMs: 0, rate: 1 }, OPTIONS);
    voices.play(0, 1.0); // the first note is hit: its slice plays from 1 s
    voices.ghost(1, 1.2); // an empty press: 0.3 s of the next note's slice
    const [hit, ghost] = ctx.sources;
    expect(ghost.started).toEqual([1.2, 2, 0.3]);
    expect(hit.stoppedAt).toBeNull(); // the song's drums play on
    voices.ghost(1, 1.3); // mashing the key: the new ghost replaces the last one
    expect(ghost.stoppedAt).toBeCloseTo(1.303, 6);
    expect(ctx.sources[2].started).toEqual([1.3, 2, 0.3]);
    expect(hit.stoppedAt).toBeNull();
  });
});

/** Records what the voices schedule, without Web Audio. */
class FakeContext {
  currentTime = 0;
  readonly sources: FakeSource[] = [];

  createBufferSource(): FakeSource {
    const src = new FakeSource();
    this.sources.push(src);
    return src;
  }

  createGain() {
    const gain = { setValueAtTime() {}, linearRampToValueAtTime() {}, cancelAndHoldAtTime() {} };
    return { gain, connect() {}, disconnect() {} };
  }
}

class FakeSource {
  buffer: unknown = null;
  started: [number, number, number] | null = null;
  stoppedAt: number | null = null;
  onended: (() => void) | null = null;
  connect(): void {}
  start(at: number, offset: number, duration: number): void {
    this.started = [at, offset, duration];
  }
  stop(at = 0): void {
    this.stoppedAt = at;
  }
}

describe('the stem cut', () => {
  it('schedules no change before the run is heard: a range a fade from the start ramps from there', () => {
    const events: [string, number, number][] = [];
    const param = {
      setValueAtTime: (v: number, t: number) => events.push(['set', v, t]),
      linearRampToValueAtTime: (v: number, t: number) => events.push(['ramp', v, t]),
    } as unknown as AudioParam;
    // heard from context time 10 s at song 1000 ms; fades of 40 ms
    const at = 10;
    const ctxAt = (ms: number) => at + (ms - 1000) / 1000;
    // a range starting 20 ms in (within a fade), then one ending 10 ms in
    scheduleStemCut(param, [[1020, 1500]], 1000, at, ctxAt, 0.04);
    scheduleStemCut(param, [[500, 1010]], 1000, at, ctxAt, 0.04);
    expect(events.every(([, , t]) => t >= at)).toBe(true);
    expect(events.slice(0, 5)).toEqual([
      ['set', 0, 10],
      ['set', 0, 10],
      ['ramp', -1, expect.closeTo(10.02, 9)],
      ['set', -1, expect.closeTo(10.46, 9)],
      ['ramp', 0, expect.closeTo(10.5, 9)],
    ]);
    expect(events.slice(5)).toEqual([
      ['set', -1, 10],
      ['set', -1, 10],
      ['ramp', 0, expect.closeTo(10.01, 9)],
    ]);
  });
});
