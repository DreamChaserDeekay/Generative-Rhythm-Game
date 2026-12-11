import { context2d, whenRestored } from '../render/paintCanvas';
import type { StageState } from './sample';

/**
 * The stage's show as the page draws it over and under the play: what a camera cannot do. Each layer is made
 * once and then only faded and moved (opacity and transform: the browser's compositor moves them, nothing is
 * painted again while the song plays):
 *
 *   behind the lane the flash at its full light (the backdrop takes it; the lane and its notes stay readable)
 *   under the HUD   the song's colour over the picture (wash), the corners darkened (vignette), the speed
 *                   lines, the bars at the top and the bottom
 *   over it         the flash again, at FLASH_OVER of its light
 *
 * and the play's colour (the filter on the stage, which holds the backdrop and the lane: drained through a
 * build, burst on a drop, the negative and the colours pulled apart for a moment; the HUD stands outside it). The filter is set only while the look is away from
 * plain (FILTER_REST): most of a song has none.
 *
 * The colour is worked out apart from how it is shown (stageLook: three numbers), and the page's filter is only
 * one way to show it (`look: 'css'`, as it comes). A filter on the element that holds two WebGL canvases has the
 * browser put them together again each frame it is on, at a drop above all, and its colours pulled apart leave a
 * band at the left and right edges; a pass of the graphics card's own over the play's picture is to take its
 * place (the review of 2026-12-11). Whoever draws that pass asks for `look: 'none'` here and reads stageLook
 * itself: the layers then set no filter and make no SVG for one, and the backdrop is told to show all of the
 * look's colour (backdrop.ts `stageFilter: false`).
 */
export interface StageRoots {
  /** What the look's filter is put on: the backdrop and the lane together (the HUD keeps its own colours). */
  stage: HTMLElement;
  /** Where the layers behind the lane go (over the backdrop), those under the HUD, and those over it. */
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
/** How much of a flash's light lies over the lane and the HUD (all of it lies behind the lane). */
const FLASH_OVER = 0.4;
/** The most the song's colour lies over the picture, and the corners' darkening at its most. */
const WASH_MAX = 0.1;
const VIGNETTE_MAX = 0.9;
/**
 * The colour is left as it is between these (no filter); beyond them it comes in from nothing, with no step. The
 * quiet scenes' looks (an intro's 0.8, a calm stretch's 0.85) are inside: their colour is the backdrop's own to
 * take down, and a filter over the whole stage all through them would cost its pass for a difference on the lane
 * that does not show. A build, a break, an outro's end and a miss are outside.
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
 * The colour the stage's filter shows for a look's `sat`: as it is within FILTER_REST, and from there on
 * moving in from 1 so that nothing steps as the filter comes on (0.35 stays 0.35, 1.6 stays 1.6).
 */
export function filterSat(sat: number): number {
  const [lo, hi] = FILTER_REST;
  if (sat < lo) return Math.max(0, 1 - ((lo - sat) * (1 - 0.35)) / (lo - 0.35));
  if (sat > hi) return 1 + ((sat - hi) * (1.6 - 1)) / (1.6 - hi);
  return 1;
}

/** The play's colour at a moment, however it is shown. */
export interface StageLook {
  /** The colour over the backdrop and the lane together (1: as it is, 0 grey): filterSat's, plain within FILTER_REST. */
  sat: number;
  /** The picture in negative. */
  invert: boolean;
  /** How far the picture's red and blue are pulled apart (px of this screen, in half pixels; 0: not at all). */
  chroma: number;
}

/** The look of the stage `s` on a screen `height` px high, into `out` (one object, filled in again each frame). */
export function stageLook(s: Pick<StageState, 'sat' | 'invert' | 'chroma'>, height: number, out: StageLook = { sat: 1, invert: false, chroma: 0 }): StageLook {
  const sat = filterSat(s.sat);
  // (a colour within a hundredth of plain is plain: no filter comes on for it)
  out.sat = Math.abs(sat - 1) > 0.012 ? sat : 1;
  out.invert = s.invert;
  out.chroma = s.chroma > 0.4 ? Math.round(((s.chroma * height) / 1080) * 2) / 2 : 0;
  return out;
}

/** Who shows the play's colour: the page's filter on the stage (`css`), or someone else who reads stageLook (`none`). */
export type LookOwner = 'css' | 'none';

/** The speed lines, drawn once: thin light streaks from a ring round the middle out to the edges. */
function paintLines(canvas: HTMLCanvasElement): void {
  const g = context2d(canvas);
  const n = canvas.width;
  g.clearRect(0, 0, n, n);
  g.lineCap = 'round';
  // (the same streaks every time: a small generator of its own)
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

let filterIds = 0;

export class StageLayers {
  private readonly roots: StageRoots;
  private readonly wash: HTMLDivElement;
  private readonly vignette: HTMLDivElement;
  private readonly lines: HTMLCanvasElement;
  private readonly top: HTMLDivElement;
  private readonly bottom: HTMLDivElement;
  private readonly flash: HTMLDivElement;
  private readonly flashBack: HTMLDivElement;
  /** Who shows the play's colour (see the file's head). */
  readonly look: LookOwner;
  private readonly svg: SVGSVGElement | null = null;
  private readonly offsets: SVGFEOffsetElement[] = [];
  private readonly filterId: string = '';
  private readonly lookNow: StageLook = { sat: 1, invert: false, chroma: 0 };
  private colors: StageColors;
  /** What was last written (so that a value that has not changed is not written again). */
  private readonly shown = { wash: -1, vignette: -1, lines: -1, linesTurn: -1, bars: -1, flash: -1, flashTone: -1, filter: '', chroma: -1 };

  constructor(roots: StageRoots, colors: StageColors, look: LookOwner = 'css') {
    this.roots = roots;
    this.colors = colors;
    this.look = look;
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
    // (drawn again whenever the browser hands the canvas back empty: a lost graphics process)
    whenRestored(this.lines, () => paintLines(this.lines));
    roots.under.appendChild(this.lines);
    this.top = layer(roots.under, 'bar stage-bar-top');
    this.bottom = layer(roots.under, 'bar stage-bar-bottom');
    this.flash = layer(roots.over, 'flash');
    this.flashBack = layer(roots.back, 'flash');
    if (look !== 'css') return;
    // the colours pulled apart: the picture's red moved one way and its blue the other, laid back over its green
    this.filterId = `stage-chroma-${++filterIds}`;
    const NS = 'http://www.w3.org/2000/svg';
    this.svg = document.createElementNS(NS, 'svg');
    this.svg.setAttribute('class', 'stage-defs');
    this.svg.setAttribute('width', '0');
    this.svg.setAttribute('height', '0');
    this.svg.setAttribute('aria-hidden', 'true');
    const filter = document.createElementNS(NS, 'filter');
    filter.setAttribute('id', this.filterId);
    filter.setAttribute('x', '0');
    filter.setAttribute('y', '0');
    filter.setAttribute('width', '100%');
    filter.setAttribute('height', '100%');
    filter.setAttribute('color-interpolation-filters', 'sRGB');
    const channel = (values: string, result: string, shifted: boolean) => {
      const matrix = document.createElementNS(NS, 'feColorMatrix');
      matrix.setAttribute('in', 'SourceGraphic');
      matrix.setAttribute('type', 'matrix');
      matrix.setAttribute('values', values);
      matrix.setAttribute('result', shifted ? `${result}0` : result);
      filter.appendChild(matrix);
      if (!shifted) return;
      const offset = document.createElementNS(NS, 'feOffset');
      offset.setAttribute('in', `${result}0`);
      offset.setAttribute('dx', '0');
      offset.setAttribute('dy', '0');
      offset.setAttribute('result', result);
      filter.appendChild(offset);
      this.offsets.push(offset);
    };
    channel('1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0', 'r', true);
    channel('0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0', 'g', false);
    channel('0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0', 'b', true);
    const blend = (a: string, b: string, result?: string) => {
      const el = document.createElementNS(NS, 'feBlend');
      el.setAttribute('in', a);
      el.setAttribute('in2', b);
      el.setAttribute('mode', 'screen');
      if (result) el.setAttribute('result', result);
      filter.appendChild(el);
    };
    blend('r', 'g', 'rg');
    blend('rg', 'b');
    this.svg.appendChild(filter);
    roots.over.appendChild(this.svg);
  }

  /** The song's colours (its jacket's, once that is read). */
  setColors(colors: StageColors): void {
    this.colors = colors;
    this.wash.style.background = colors.main;
    this.shown.flashTone = -1;
  }

  /** Shows the stage as `s` has it. `height`: the screen's height (px), for what is measured in pixels. */
  update(s: StageState, perfNow: number, height: number): void {
    const shown = this.shown;
    const wash = clamp01(s.wash) * WASH_MAX;
    if (Math.abs(wash - shown.wash) > EPS / 4) {
      shown.wash = wash;
      this.wash.style.opacity = wash.toFixed(3);
    }
    const vignette = clamp01(s.vignette) * VIGNETTE_MAX;
    if (Math.abs(vignette - shown.vignette) > EPS) {
      shown.vignette = vignette;
      this.vignette.style.opacity = vignette.toFixed(3);
    }
    const lines = clamp01(s.lines);
    // the streaks jump to another turn many times a second, as drawn speed lines do
    const turn = lines > 0.01 ? Math.floor(perfNow / LINES_STEP_MS) : -1;
    if (Math.abs(lines - shown.lines) > EPS || turn !== shown.linesTurn) {
      shown.lines = lines;
      shown.linesTurn = turn;
      this.lines.style.opacity = (0.8 * lines).toFixed(3);
      if (turn >= 0) this.lines.style.transform = `translate(-50%, -50%) rotate(${((turn * 47) % 360).toFixed(0)}deg) scale(${(1.25 - 0.2 * lines).toFixed(3)})`;
    }
    const bars = clamp01(s.letterbox);
    if (Math.abs(bars - shown.bars) > EPS) {
      shown.bars = bars;
      this.top.style.transform = `translateY(${(-100 * (1 - bars)).toFixed(2)}%)`;
      this.bottom.style.transform = `translateY(${(100 * (1 - bars)).toFixed(2)}%)`;
    }
    const flash = clamp01(s.flash);
    if (Math.abs(flash - shown.flash) > EPS || (flash > 0 && s.flashTone !== shown.flashTone)) {
      if (s.flashTone !== shown.flashTone) {
        shown.flashTone = s.flashTone;
        const light = s.flashTone > 0.5 ? `color-mix(in srgb, ${this.colors.accent} 55%, #fff)` : '#fff';
        this.flash.style.background = light;
        this.flashBack.style.background = light;
      }
      shown.flash = flash;
      this.flashBack.style.opacity = Math.min(1, flash * 1.5).toFixed(3);
      this.flash.style.opacity = (flash * FLASH_OVER).toFixed(3);
    }
    // the play's colour: only away from plain, and only where the page's filter is what shows it
    if (this.look !== 'css') return;
    const { sat, invert, chroma } = stageLook(s, height, this.lookNow);
    let filter = '';
    if (sat !== 1) filter += `saturate(${sat.toFixed(2)}) `;
    if (invert) filter += 'invert(1) hue-rotate(180deg) ';
    if (chroma > 0) {
      filter += `url(#${this.filterId})`;
      if (chroma !== shown.chroma) {
        shown.chroma = chroma;
        this.offsets[0].setAttribute('dx', String(chroma));
        this.offsets[1].setAttribute('dx', String(-chroma));
      }
    }
    filter = filter.trim();
    if (filter !== shown.filter) {
      shown.filter = filter;
      this.roots.stage.style.filter = filter;
    }
  }

  dispose(): void {
    if (this.look === 'css') this.roots.stage.style.filter = '';
    for (const el of [this.wash, this.vignette, this.lines, this.top, this.bottom, this.flash, this.flashBack, this.svg]) el?.remove();
  }
}
