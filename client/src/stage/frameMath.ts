/** The shaders' own functions, for what a backdrop works out once a frame instead of at every pixel. */
export const mix = (a: number, b: number, t: number): number => a * (1 - t) + b * t;
export const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

export function smoothstep(from: number, to: number, x: number): number {
  const t = clamp((x - from) / (to - from), 0, 1);
  return t * t * (3 - 2 * t);
}

/** One sRGB channel (0..1) as light. */
export const srgbToLinear = (c: number): number => (c < 0.04045 ? Math.max(0, c) / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

const LUMA = [0.2126, 0.7152, 0.0722] as const;

/** A turn by `roll` (radians, as backdrop.ts readAt has it) of a point in shares of a screen `aspect` as wide as high, times `scale`: a mat2 by its columns, from `at`. */
export function turnMatrix(out: Float32Array, at: number, roll: number, aspect: number, scale: number): void {
  const cos = Math.cos(roll) * scale, sin = Math.sin(roll) * scale;
  out[at] = cos * aspect;
  out[at + 1] = sin * aspect;
  out[at + 2] = -sin;
  out[at + 3] = cos;
}

/** Saturation, a hue turn (radians, round the grey axis) and a gain as one mat3, by its columns. */
export function gradeMatrix(out: Float32Array, sat: number, hue: number, gain: number): void {
  const cos = Math.cos(hue);
  const even = (1 - cos) / 3;
  const turn = Math.sin(hue) / Math.sqrt(3);
  for (let from = 0; from < 3; from++) {
    for (let to = 0; to < 3; to++) {
      const hued = even + (to === from ? cos : (to - from + 3) % 3 === 1 ? turn : -turn);
      out[3 * from + to] = gain * ((1 - sat) * LUMA[from] + sat * hued);
    }
  }
}
