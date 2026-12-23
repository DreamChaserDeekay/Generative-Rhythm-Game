/** How the play's numbers are written, the same on every screen (HUD, toasts, cards, settings). */

/** A speed: 4.00, 4.10, 4.37 (two decimals: keeping the visible time moves it by 0.01). */
export const speedText = (v: number) => v.toFixed(2);

/** A cover's share: 25.0% (one decimal: in play they move by 2.5 %). */
export const coverText = (v: number) => `${(Math.round(v * 1000) / 10).toFixed(1)}%`;

/** 판정선 위치: +10%, −20%, 0% (whole percents: it moves by 1 % in the settings, 5 % in play). */
export function judgeLineText(v: number): string {
  const pct = Math.round(v * 100);
  return pct === 0 ? '0%' : `${pct > 0 ? '+' : '−'}${Math.abs(pct)}%`;
}

/** A point in a song to a tenth of a second: 1:05.3 (a practice segment's ends). */
export function pointText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 100) / 10);
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
}

/** An offset in ms with its sign: +13ms, -5ms, 0ms. */
export const signedMs = (v: number) => `${v > 0 ? '+' : ''}${v}ms`;

/** A song's tempo corrections of an earlier version: BPM 90 · 첫 박 +10ms (null: none kept). */
export function correctionText({ bpm, offsetShiftMs: shift }: { bpm?: number; offsetShiftMs?: number }): string | null {
  const parts = [...(bpm === undefined ? [] : [`BPM ${Math.round(bpm * 100) / 100}`]), ...(shift === undefined ? [] : [`첫 박 ${signedMs(shift)}`])];
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** A day as the records give it: 2026. 10. 21. (in a table of them: 26. 10. 21.) */
export const dayText = (seconds: number) => new Date(seconds * 1000).toLocaleDateString('ko-KR');
export const shortDayText = (seconds: number) => new Date(seconds * 1000).toLocaleDateString('ko-KR', { year: '2-digit', month: 'numeric', day: 'numeric' });

/** A length in minutes and seconds: 2:05 (rounded up, so the last second reads 0:01, not 0:00). */
export function clockText(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000 - 1e-6));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * A timing error in whole ms, signed (+ late, - early); under half a ms it is exact and unsigned.
 * A tenth of a ms is finer than any input reports a press.
 */
export function errorText(errorMs: number): string {
  if (Math.abs(errorMs) < 0.5) return '0ms';
  // rounded away from zero alike on both sides (-0.5 is -1, as +0.5 is +1)
  const ms = Math.sign(errorMs) * Math.round(Math.abs(errorMs));
  return `${ms > 0 ? '+' : ''}${ms}ms`;
}

/** fast / slow / exact (|error| under half a ms) for the colour of an error. */
export function errorKind(errorMs: number): 'fast' | 'slow' | 'exact' {
  if (Math.abs(errorMs) < 0.5) return 'exact';
  return errorMs < 0 ? 'fast' : 'slow';
}
