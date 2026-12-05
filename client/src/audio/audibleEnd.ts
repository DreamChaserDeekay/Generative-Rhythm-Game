/** Quieter than this (−60 dBFS) a song's tail is not heard over a play: its end is where it falls under it. */
export const AUDIBLE_FLOOR = 0.001;

type Samples = Pick<AudioBuffer, 'numberOfChannels' | 'sampleRate' | 'getChannelData'>;

/**
 * Where a buffer's sound ends (s): just after its last sample louder than `floor` in any channel, 0 for
 * silence throughout. Scanned back from the end (each channel only as far back as the others' last sound),
 * so a song costs its silent tail and not its length.
 */
export function audibleEndSec(buffer: Samples, floor = AUDIBLE_FLOOR): number {
  let last = -1;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = data.length - 1; i > last; i--) {
      if (Math.abs(data[i]) > floor) {
        last = i;
        break;
      }
    }
  }
  return (last + 1) / buffer.sampleRate;
}
