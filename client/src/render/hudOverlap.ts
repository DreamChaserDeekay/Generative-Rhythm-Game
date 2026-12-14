import type { LaneGeom } from './layout';

/** Two bands of text in the plane of the notes, measured up from the judgement line. */
export class HudOverlap {
  judge = 0;
  combo = 0;
  private masks = new Map<number, string>();
  private judgeAt = 0;
  private judgeHalf = 0;
  private comboAt = 0;
  private comboHalf = 0;

  layout(judgeAt: number, judgeHalf: number, comboAt: number, comboHalf: number): void {
    this.judgeAt = judgeAt;
    this.judgeHalf = judgeHalf;
    this.comboAt = comboAt;
    this.comboHalf = comboHalf;
    this.masks.clear();
  }

  begin(): void {
    this.judge = this.combo = 0;
  }

  note(lane: number, from: number, to: number): void {
    if (to <= from) return;
    if (from < this.judgeAt + this.judgeHalf && to > this.judgeAt - this.judgeHalf) this.judge |= 1 << lane;
    if (from < this.comboAt + this.comboHalf && to > this.comboAt - this.comboHalf) this.combo |= 1 << lane;
  }

  /** A feathered stripe per occupied span, centred on the track even as the label changes width.
   * Adjacent keys and overlaid FX share a stripe. No DOM measurements during playback. */
  mask(bits: number, lanes: readonly LaneGeom[], unit: number): string {
    if (!bits) return '';
    const cached = this.masks.get(bits);
    if (cached) return cached;
    const spans = lanes.filter(g => bits & (1 << g.index))
      .map(g => ({ l: (g.x - g.width / 2) * unit, r: (g.x + g.width / 2) * unit }))
      .sort((a, b) => a.l - b.l);
    const stops: string[] = [];
    const at = (x: number) => `calc(50% ${x < 0 ? '-' : '+'} ${Math.abs(Math.round(x))}px)`;
    for (let i = 0; i < spans.length; i++) {
      const span = spans[i];
      while (i + 1 < spans.length && spans[i + 1].l <= span.r + 0.5) span.r = Math.max(span.r, spans[++i].r);
      stops.push(`#000 ${at(span.l - 6)}`, `#000a ${at(span.l + 6)}`, `#000a ${at(span.r - 6)}`, `#000 ${at(span.r + 6)}`);
    }
    const mask = `linear-gradient(to right, ${stops.join(', ')})`;
    this.masks.set(bits, mask);
    return mask;
  }
}
