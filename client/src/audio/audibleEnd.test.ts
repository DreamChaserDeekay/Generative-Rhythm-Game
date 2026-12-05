import { describe, expect, it } from 'vitest';
import { AUDIBLE_FLOOR, audibleEndSec } from './audibleEnd';

/** A buffer of `seconds` at 1000 samples a second, each channel's samples set by `fill`. */
function buffer(seconds: number, fill: ((data: Float32Array) => void)[]) {
  const channels = fill.map((f) => {
    const data = new Float32Array(seconds * 1000);
    f(data);
    return data;
  });
  return { numberOfChannels: channels.length, sampleRate: 1000, getChannelData: (c: number) => channels[c] };
}

describe('audible end', () => {
  it('ends a song where its sound does, not where its file does', () => {
    // 10 s of file, sound up to 6.5 s, then silence
    const song = buffer(10, [(d) => d.fill(0.3, 0, 6500)]);
    expect(audibleEndSec(song)).toBe(6.5);
  });

  it('counts a quiet tail as heard down to −60 dB, and a quieter one as not', () => {
    const song = buffer(10, [
      (d) => {
        d.fill(0.5, 0, 4000);
        // a fade's last stretch, still heard
        d.fill(AUDIBLE_FLOOR * 2, 4000, 7000);
        // and under the floor (dither, an encoder's noise)
        d.fill(AUDIBLE_FLOOR / 2, 7000, 10000);
      },
    ]);
    expect(audibleEndSec(song)).toBe(7);
  });

  it('takes the channel heard longest, and negative samples as loud as positive ones', () => {
    const song = buffer(5, [(d) => d.fill(0.4, 0, 2000), (d) => d.fill(-0.4, 0, 3200)]);
    expect(audibleEndSec(song)).toBe(3.2);
  });

  it('is 0 for a silent buffer, and the whole of one heard to its last sample', () => {
    expect(audibleEndSec(buffer(3, [() => {}]))).toBe(0);
    expect(audibleEndSec(buffer(3, [(d) => d.fill(0.2)]))).toBe(3);
  });
});
