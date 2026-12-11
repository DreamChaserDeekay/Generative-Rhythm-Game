import { context2d, whenRestored } from '../render/paintCanvas';
import type { StageState } from './sample';

/**
 * The stage's DOM overlay layers: compositor-only opacity/transform elements (letterbox bars, speed lines,
 * and over-HUD flash) plus lightweight compositor CSS color grading (`saturate` / `invert hue-rotate` only
 * outside `FILTER_REST` [0.78, 1.3] — NEVER SVG `<filter>` / `url(#...)`).
 *
 * Keeping `saturate` / `invert` on `.play-stage` (which wraps both `.play-bg` and `.play-canvas`) ensures:
 *   1. BGA video / still jacket and the 3D track always desaturate/invert in sync (never mismatched).
 *   2. Fallback modes (`low` quality, software renderer, PaceWatch step-down) preserve full stage color shows.
 *   3. Normal gameplay inside `FILTER_REST` sets `filter = ''` (zero cost).
 *
 * Meanwhile radial chromatic aberration, backdrop-only shockwave refraction, behind-lane HDR flash, wash,
 * vignette, and Selective Dual-Kawase Bloom run on the GPU (render/postFx.ts & render/stageBackdropPass.ts).
 */
export interface StageRoots {
  /** Container wrapping the backdrop/BGA and lane (HUD stands outside it). */
  stage: HTMLElement;
  /** Behind the lane (used when integrated HDR backdrop is off), under the HUD, and over the HUD. */
  back: HTMLElement;
  under: HTMLElement;
  over: HTMLElement;
}

export interface StageColors {
  /** The song's colours as CSS colours: its main one and its accent. */
  main: string;
  accent: string;
}

/** How high each bar is when closed as far as it goes (a share of the screen's height). */
export const BAR_SHARE = 0.075;
/** How much of a flash's light lies over the HUD when GPU post-fx is bypassed vs active. */
const FLASH_OVER = 0.4;
const FLASH_OVER_HDR = 0.28;
/** The most the song's colour lies over the picture, and the corners' darkening at its most (fallback mode). */
const WASH_MAX = 0.1;
const VIGNETTE_MAX = 0.9;
/**
 * The colour is left as it is between these; beyond them it comes in from nothing, with no step.
 * Quiet scenes (intro 0.8, calm 0.85) stay inside so their subtle tone belongs to the backdrop alone.
 */
export const FILTER_REST = [0.78, 1.3] as const;
/** The speed lines: how many, drawn once on a canvas this size, and how often they jump to another turn (ms). */
const LINES = 110;
const LINES_PX = 720;
const LINES_STEP_MS = 55;
/** A value is written to the page only when it has changed by this much. */
const EPS = 0.004;

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/**
 * The colour the stage's look shows for `sat`: 1 within FILTER_REST, and from there moving smoothly
 * so 0.35 stays 0.35 and 1.6 stays 1.6 with no step at the threshold.
 */
export function filterSat(sat: number): number {
  const [lo, hi] = FILTER_REST;
  if (sat < lo) return Math.max(0, 1 - ((lo - sat) * (1 - 0.35)) / (lo - 0.35));
  if (sat > hi) return 1 + ((sat - hi) * (1.6 - 1)) / (1.6 - hi);
  return 1;
}

/** The play's colour & optical look at a moment, consumed by the GPU post-processing composite pass. */
export interface StageLook {
  /** Saturation over the backdrop and lane together (1: plain within FILTER_REST, 0: grey). */
  sat: number;
  /** The picture in hue-preserving negative. */
  invert: boolean;
  /** Radial chromatic aberration amount (px at this screen height, in half pixels; 0: off). */
  chroma: number;
}

/** Computes the stage look for `s` at viewport `height` px into `out` (zero per-frame allocation). */
export function stageLook(s: Pick<StageState, 'sat' | 'invert' | 'chroma'>, height: number, out: StageLook = { sat: 1, invert: false, chroma: 0 }): StageLook {
  const sat = filterSat(s.sat);
  out.sat = Math.abs(sat - 1) > 0.012 ? sat : 1;
  out.invert = s.invert;
  out.chroma = s.chroma > 0.4 ? Math.round(((s.chroma * height) / 1080) * 2) / 2 : 0;
  return out;
}

/**
 * Lightweight compositor-only CSS color filter for `.play-stage` (saturate / hue-preserving invert).
 * Returns '' inside FILTER_REST when not inverted (95%+ of gameplay) and NEVER emits SVG url(#...) filters.
 */
export function stageColorFilter(look: Pick<StageLook, 'sat' | 'invert'>, reducedFlash = false): string {
  const parts: string[] = [];
  if (look.sat !== 1) parts.push(`saturate(${look.sat.toFixed(2)})`);
  if (look.invert && !reducedFlash) parts.push('invert(1) hue-rotate(180deg)');
  return parts.join(' ');
}

/** The speed lines, drawn once: thin light streaks from a ring round the middle out to the edges. */
function paintLines(canvas: HTMLCanvasElement): void {
  const g = context2d(canvas);
  const n = canvas.width;
  g.clearRect(0, 0, n, n);
  g.lineCap = 'round';
  let seed = 0x9e3779b9;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < LINES; i++) {
    const a = (i / LINES) * Math.PI * 2 + random() * 0.05;
    const from = n * (0.27 + 0.16 * random());
    const to = n * 0.75;
    const x0 = n / 2 + Math.cos(a) * from;
    const y0 = n / 2 + Math.sin(a) * from;
    const x1 = n / 2 + Math.cos(a) * to;
    const y1 = n / 2 + Math.sin(a) * to;
    const light = g.createLinearGradient(x0, y0, x1, y1);
    const peak = 0.35 + 0.5 * random();
    light.addColorStop(0, 'rgba(255,255,255,0)');
    light.addColorStop(0.35, `rgba(255,255,255,${peak.toFixed(3)})`);
    light.addColorStop(1, `rgba(255,255,255,${(peak * 0.8).toFixed(3)})`);
    g.strokeStyle = light;
    g.lineWidth = 0.8 + 3 * random() * random();
    g.beginPath();
    g.moveTo(x0, y0);
    g.lineTo(x1, y1);
    g.stroke();
  }
}

export class StageLayers {
  private readonly stage: HTMLElement;
  private readonly wash: HTMLDivElement;
  private readonly vignette: HTMLDivElement;
  private readonly lines: HTMLCanvasElement;
  private readonly top: HTMLDivElement;
  private readonly bottom: HTMLDivElement;
  private readonly flash: HTMLDivElement;
  private readonly flashBack: HTMLDivElement;
  private readonly reducedFlash: boolean;
  private readonly look: StageLook = { sat: 1, invert: false, chroma: 0 };
  private gpuPost: boolean;
  private colors: StageColors;
  /** What was last written (so unchanged values never touch the DOM). */
  private readonly shown = { wash: -1, vignette: -1, lines: -1, linesTurn: -1, bars: -1, flash: -1, flashTone: -1 };
  private shownFilter = '';

  constructor(roots: StageRoots, colors: StageColors, gpuPost = false, reducedFlash = false) {
    this.stage = roots.stage;
    this.colors = colors;
    this.gpuPost = gpuPost;
    this.reducedFlash = reducedFlash;
    const layer = (root: HTMLElement, name: string): HTMLDivElement => {
      const el = document.createElement('div');
      el.className = `stage-layer stage-${name}`;
      root.appendChild(el);
      return el;
    };
    this.wash = layer(roots.under, 'wash');
    this.wash.style.background = colors.main;
    this.vignette = layer(roots.under, 'vignette');
    this.lines = document.createElement('canvas');
    this.lines.className = 'stage-layer stage-lines';
    this.lines.width = LINES_PX;
    this.lines.height = LINES_PX;
    paintLines(this.lines);
    whenRestored(this.lines, () => paintLines(this.lines));
    roots.under.appendChild(this.lines);
    this.top = layer(roots.under, 'bar stage-bar-top');
    this.bottom = layer(roots.under, 'bar stage-bar-bottom');
    this.flash = layer(roots.over, 'flash');
    this.flashBack = layer(roots.back, 'flash');
    this.stage.style.filter = '';
  }

  /** Switches between GPU post-processing ownership (true) and lightweight DOM fallback (false). */
  setGpuPost(active: boolean): void {
    if (active === this.gpuPost) return;
    this.gpuPost = active;
    if (active) {
      this.wash.style.opacity = '0';
      this.vignette.style.opacity = '0';
      this.flashBack.style.opacity = '0';
    }
    this.shown.wash = -1;
    this.shown.vignette = -1;
    this.shown.flash = -1;
  }

  /** The song's colours (its jacket's, once that is read). */
  setColors(colors: StageColors): void {
    this.colors = colors;
    this.wash.style.background = colors.main;
    this.shown.flashTone = -1;
  }

  /** Updates compositor layers and lightweight CSS color look (saturate/invert, zero SVG) for `s`. */
  update(s: StageState, perfNow: number, height = 720): void {
    const shown = this.shown;
    const look = stageLook(s, height, this.look);
    const filter = stageColorFilter(look, this.reducedFlash);
    if (filter !== this.shownFilter) {
      this.shownFilter = filter;
      this.stage.style.filter = filter;
    }
    // When integrated HDR backdrop owns wash, vignette & behind-lane HDR flash, skip those DOM layers
    if (!this.gpuPost) {
      const wash = clamp01(s.wash) * WASH_MAX;
      if (Math.abs(wash - shown.wash) > EPS / 4 || (wash === 0 && shown.wash !== 0)) {
        shown.wash = wash;
        this.wash.style.opacity = wash === 0 ? '0' : wash.toFixed(3);
      }
      const vignette = clamp01(s.vignette) * VIGNETTE_MAX;
      if (Math.abs(vignette - shown.vignette) > EPS || (vignette === 0 && shown.vignette !== 0)) {
        shown.vignette = vignette;
        this.vignette.style.opacity = vignette === 0 ? '0' : vignette.toFixed(3);
      }
    }
    const lines = clamp01(s.lines);
    const turn = lines > 0.01 ? Math.floor(perfNow / LINES_STEP_MS) : -1;
    if (Math.abs(lines - shown.lines) > EPS || (lines === 0 && shown.lines !== 0) || turn !== shown.linesTurn) {
      shown.lines = lines;
      shown.linesTurn = turn;
      this.lines.style.opacity = lines === 0 ? '0' : (0.8 * lines).toFixed(3);
      if (turn >= 0) this.lines.style.transform = `translate(-50%, -50%) rotate(${((turn * 47) % 360).toFixed(0)}deg) scale(${(1.25 - 0.2 * lines).toFixed(3)})`;
    }
    const bars = clamp01(s.letterbox);
    if (Math.abs(bars - shown.bars) > EPS || (bars === 0 && shown.bars !== 0)) {
      shown.bars = bars;
      this.top.style.transform = `translateY(${(-100 * (1 - bars)).toFixed(2)}%)`;
      this.bottom.style.transform = `translateY(${(100 * (1 - bars)).toFixed(2)}%)`;
    }
    const flash = clamp01(s.flash);
    if (Math.abs(flash - shown.flash) > EPS || (flash === 0 && shown.flash !== 0) || (flash > 0 && s.flashTone !== shown.flashTone)) {
      if (s.flashTone !== shown.flashTone) {
        shown.flashTone = s.flashTone;
        const light = s.flashTone > 0.5 ? `color-mix(in srgb, ${this.colors.accent} 55%, #fff)` : '#fff';
        this.flash.style.background = light;
        this.flashBack.style.background = light;
      }
      shown.flash = flash;
      this.flashBack.style.opacity = this.gpuPost || flash === 0 ? '0' : Math.min(1, flash * 1.5).toFixed(3);
      this.flash.style.opacity = flash === 0 ? '0' : (flash * (this.gpuPost ? FLASH_OVER_HDR : FLASH_OVER)).toFixed(3);
    }
  }

  dispose(): void {
    this.stage.style.filter = '';
    for (const el of [this.wash, this.vignette, this.lines, this.top, this.bottom, this.flash, this.flashBack]) el.remove();
  }
}
