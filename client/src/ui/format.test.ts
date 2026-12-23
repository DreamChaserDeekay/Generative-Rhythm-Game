import { describe, expect, it } from 'vitest';
import { clockText, correctionText, coverText, errorKind, errorText, pointText, signedMs, speedText } from './format';

describe('the play numbers, written the same everywhere', () => {
  it('writes SPEED with two decimals and covers with one', () => {
    expect([speedText(4), speedText(4.1), speedText(4.37), speedText(10)]).toEqual(['4.00', '4.10', '4.37', '10.00']);
    expect([coverText(0.25), coverText(0.075), coverText(0), coverText(0.85)]).toEqual(['25.0%', '7.5%', '0.0%', '85.0%']);
    // in-play steps of 2.5 % add up without float noise
    expect(coverText(0.025 * 3)).toBe('7.5%');
  });

  it('writes the time left in minutes and seconds, the last second as 0:01', () => {
    expect(clockText(42_000)).toBe('0:42');
    expect(clockText(125_000)).toBe('2:05');
    expect(clockText(400)).toBe('0:01');
    expect(clockText(0)).toBe('0:00');
    expect(clockText(-300)).toBe('0:00');
  });

  it('writes a point in a song to a tenth of a second', () => {
    expect(pointText(12_340)).toBe('0:12.3');
    expect(pointText(65_300)).toBe('1:05.3');
    expect(pointText(0)).toBe('0:00.0');
    expect(pointText(-50)).toBe('0:00.0');
  });

  it('writes an offset with its sign, and the tempo corrections kept for a song', () => {
    expect([signedMs(13), signedMs(-5), signedMs(0)]).toEqual(['+13ms', '-5ms', '0ms']);
    expect(correctionText({})).toBeNull();
    expect(correctionText({ bpm: 90 })).toBe('BPM 90');
    expect(correctionText({ bpm: 87.12345, offsetShiftMs: 10 })).toBe('BPM 87.12 · 첫 박 +10ms');
    // moved there and back: the song still has a correction (the server keeps it until it is cleared)
    expect(correctionText({ offsetShiftMs: 0 })).toBe('첫 박 0ms');
  });

  it('writes a timing error in whole ms, exact under half a ms (unsigned, neither FAST nor SLOW colour)', () => {
    expect(errorText(12.4)).toBe('+12ms');
    expect(errorText(-8.6)).toBe('-9ms');
    expect(errorText(0)).toBe('0ms');
    expect(errorText(-0.3)).toBe('0ms');
    expect(errorText(0.49)).toBe('0ms');
    expect([errorText(0.5), errorText(-0.5)]).toEqual(['+1ms', '-1ms']);
    expect([errorKind(-0.3), errorKind(0), errorKind(0.7), errorKind(-41)]).toEqual(['exact', 'exact', 'slow', 'fast']);
  });
});
