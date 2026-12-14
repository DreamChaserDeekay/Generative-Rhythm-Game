import type { LaneGeom } from './layout';

/** A mask in track coordinates so half-width FX and the keys under them protect each other. */
export const MASK_LANES = 8;
export class ImpactMask {
  /** Centre, half width, approach weight. Also consumed by the instanced spark shader. */
  readonly zones = new Float32Array(3 * MASK_LANES);
  readonly impact: Float32Array;
  readonly beam: Float32Array;
  private latest = -Infinity;
  private density = 0;
  private nearest = 0;

  constructor(private readonly lanes: readonly LaneGeom[]) {
    this.impact = new Float32Array(lanes.length);
    this.beam = new Float32Array(lanes.length);
    for (const g of lanes) {
      this.zones[3 * g.index] = g.x;
      this.zones[3 * g.index + 1] = g.width / 2;
    }
  }

  begin(): void {
    this.latest = -Infinity;
    this.density = this.nearest = 0;
    this.impact.fill(0);
    this.beam.fill(0);
    for (let i = 2; i < this.zones.length; i += 3) this.zones[i] = 0;
  }

  observe(lane: number, headMs: number, pendingMs: number): void {
    // Count distinct onsets around the line, so a single large chord isn't a stream.
    if (headMs >= -360 && headMs < 190 && headMs - this.latest > 28) {
      this.latest = headMs;
      this.density += Math.min(1, (headMs + 360) / 100, (190 - headMs) / 90);
    }
    if (pendingMs >= 190) return;
    const w = Math.min(1, (190 - pendingMs) / 90);
    const slot = lane * 3 + 2;
    this.zones[slot] = Math.max(this.zones[slot], w);
    this.nearest = Math.max(this.nearest, w);
  }

  finish(): void {
    if (!this.nearest) return;
    // Wide blooms can still stack across lanes in a rapid alternating stream.
    const floor = this.nearest * Math.min(1, Math.max(0, this.density - 2));
    for (const g of this.lanes) {
      let direct = 0, adjacent = 0;
      for (const other of this.lanes) {
        const w = this.zones[other.index * 3 + 2];
        if (!w) continue;
        const gap = Math.abs(g.x - other.x) - 0.5 * (g.width + other.width);
        if (gap < -1e-5) direct = Math.max(direct, w);
        else if (gap < 1e-5) adjacent = Math.max(adjacent, w);
      }
      this.beam[g.index] = direct;
      this.impact[g.index] = Math.max(direct, floor, 0.72 * adjacent);
    }
  }

  bridge(x: number, width: number): number {
    let w = 0;
    for (const g of this.lanes) {
      if (!g.over && Math.abs(g.x - x) < width / 2 + g.width / 2) w = Math.max(w, this.impact[g.index]);
    }
    return w;
  }
}
