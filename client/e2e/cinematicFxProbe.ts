import { cameraConfig, keyModes } from '../src/engine/config';
import { ScrollModel } from '../src/engine/scroll';
import type { SessionNote } from '../src/engine/session';
import { TempoMap } from '../src/engine/tempo';
import type { EndingCinematicState } from '../src/render/cinematicFx';
import type { EmblemTextureSet } from '../src/render/emblemTextures';
import { context2d, drawingCanvas } from '../src/render/paintCanvas';
import { BASE_SKIN, laneColorsFor } from '../src/render/skins';
import { litFrame, type StageFrame } from '../src/render/stageFx';
import { TrackRenderer, type FeverFrame } from '../src/render/TrackRenderer';
import type { VfxTextureSet } from '../src/render/vfxTextures';
import { restState, type StageState } from '../src/stage/sample';

const W = 1280;
const H = 720;

const LIN = new Float32Array(256);
for (let v = 0; v < 256; v++) {
  const c = v / 255;
  LIN[v] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

const relLum = (r: number, g: number, b: number) => 0.2126 * LIN[r] + 0.7152 * LIN[g] + 0.0722 * LIN[b];

let decodedVfx: Record<'noise' | 'flow' | 'ring' | 'flare', HTMLImageElement> | null = null;
let decodedEmblems: Record<'fever' | 'milestone' | 'clear' | 'crash', HTMLImageElement> | null = null;

function decodeImg(url: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error(`failed to load ${url}`));
    img.src = url;
  });
}

export async function loadPhase5Images(): Promise<{ vfxCount: number; emblemCount: number }> {
  if (!decodedVfx) {
    const keys = ['noise', 'flow', 'ring', 'flare'] as const;
    const imgs = await Promise.all(keys.map((k) => decodeImg(`/vfx/vfx_${k}.webp`)));
    decodedVfx = { noise: imgs[0], flow: imgs[1], ring: imgs[2], flare: imgs[3] };
  }
  if (!decodedEmblems) {
    const keys = ['fever', 'milestone', 'clear', 'crash'] as const;
    const imgs = await Promise.all(keys.map((k) => decodeImg(`/emblems/emblem_${k}.webp`)));
    decodedEmblems = { fever: imgs[0], milestone: imgs[1], clear: imgs[2], crash: imgs[3] };
  }
  const vfxCount = Object.values(decodedVfx).filter((im) => im.naturalWidth > 0).length;
  const emblemCount = Object.values(decodedEmblems).filter((im) => im.naturalWidth > 0).length;
  return { vfxCount, emblemCount };
}

function attachDecodedTextures(tr: TrackRenderer): void {
  if (decodedVfx) {
    const set = (tr as unknown as { vfxTextures: VfxTextureSet }).vfxTextures;
    for (const k of ['noise', 'flow', 'ring', 'flare'] as const) {
      set[k].dispose();
      set[k].image = decodedVfx[k];
      set[k].needsUpdate = true;
    }
  }
  if (decodedEmblems) {
    const eset = (tr as unknown as { emblemTextures: EmblemTextureSet }).emblemTextures;
    for (const k of ['fever', 'milestone', 'clear', 'crash'] as const) {
      eset[k].dispose();
      eset[k].image = decodedEmblems[k];
      eset[k].needsUpdate = true;
    }
  }
}

function makeNotes(timeMs: number): SessionNote[] {
  const mk = (index: number, lane: number, t: number): SessionNote => ({
    index,
    lane,
    t,
    type: 'tap',
    endT: t,
    ticks: [],
    nextTick: 0,
    headDone: false,
    tailDone: false,
    broken: false,
  });
  return [
    mk(0, 0, timeMs + 140),
    mk(1, 1, timeMs + 140),
    mk(2, 2, timeMs + 280),
    mk(3, 3, timeMs + 280),
  ];
}

function captureFrame(canvas: HTMLCanvasElement): { pixels: Uint8ClampedArray; png: string } {
  const out = drawingCanvas();
  out.width = W;
  out.height = H;
  const g = context2d(out);
  g.fillStyle = '#04060d';
  g.fillRect(0, 0, W, H);
  g.drawImage(canvas, 0, 0, W, H);
  return { pixels: g.getImageData(0, 0, W, H).data, png: out.toDataURL('image/png') };
}

function meanLumaRect(px: Uint8ClampedArray, x0: number, y0: number, x1: number, y1: number): number {
  let sum = 0;
  let cnt = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = (y * W + x) * 4;
      sum += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
      cnt++;
    }
  }
  return sum / Math.max(1, cnt);
}

function meanRgbDiffRect(a: Uint8ClampedArray, b: Uint8ClampedArray, x0: number, y0: number, x1: number, y1: number): number {
  let sum = 0;
  let cnt = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = (y * W + x) * 4;
      sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
      cnt++;
    }
  }
  return sum / Math.max(1, cnt * 3);
}

function maxAbsDiff(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let m = 0;
  for (let i = 0; i < a.length; i += 4) {
    const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
    if (d > m) m = d;
  }
  return m;
}

function judgeLineCentroidY(px: Uint8ClampedArray): number {
  let weighted = 0;
  let total = 0;
  for (let y = 515; y <= 595; y++) {
    for (let x = 520; x <= 760; x += 2) {
      const i = (y * W + x) * 4;
      const lum = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
      if (lum > 110) {
        weighted += y * lum;
        total += lum;
      }
    }
  }
  return total > 0 ? weighted / total : 555;
}

function noteContrastAtLane(barePx: Uint8ClampedArray, testPx: Uint8ClampedArray, laneX: number): { bareRatio: number; testRatio: number } {
  let noteY = 475;
  let bestL = -1;
  for (let y = 415; y <= 515; y++) {
    const i = (y * W + laneX) * 4;
    const l = relLum(barePx[i], barePx[i + 1], barePx[i + 2]);
    if (l > bestL) {
      bestL = l;
      noteY = y;
    }
  }
  const sampleBand = (px: Uint8ClampedArray, cy: number) => {
    let sum = 0;
    let cnt = 0;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -12; dx <= 12; dx += 2) {
        const i = ((cy + dy) * W + (laneX + dx)) * 4;
        sum += relLum(px[i], px[i + 1], px[i + 2]);
        cnt++;
      }
    }
    return sum / Math.max(1, cnt);
  };
  const ratio = (px: Uint8ClampedArray) => {
    const nL = sampleBand(px, noteY);
    const fL = sampleBand(px, Math.max(360, noteY - 26));
    return (Math.max(nL, fL) + 0.05) / (Math.min(nL, fL) + 0.05);
  };
  return { bareRatio: ratio(barePx), testRatio: ratio(testPx) };
}

function maxChangedWindowPx(a: Uint8ClampedArray, b: Uint8ClampedArray, winW: number, winH: number): number {
  const dw = W >> 1;
  const dh = H >> 1;
  const wHalf = Math.round(winW / 2);
  const hHalf = Math.round(winH / 2);
  const integ = new Int32Array((dw + 1) * (dh + 1));
  for (let y = 0; y < dh; y++) {
    let row = 0;
    for (let x = 0; x < dw; x++) {
      const i = ((y * 2) * W + x * 2) * 4;
      const la = relLum(a[i], a[i + 1], a[i + 2]);
      const lb = relLum(b[i], b[i + 1], b[i + 2]);
      const dark = Math.min(la, lb);
      if (Math.abs(la - lb) >= 0.1 && dark < 0.8) row++;
      integ[(y + 1) * (dw + 1) + x + 1] = integ[y * (dw + 1) + x + 1] + row;
    }
  }
  let best = 0;
  for (let y0 = 0; y0 + hHalf <= dh; y0 += 4) {
    for (let x0 = 0; x0 + wHalf <= dw; x0 += 4) {
      const s =
        integ[(y0 + hHalf) * (dw + 1) + x0 + wHalf] -
        integ[y0 * (dw + 1) + x0 + wHalf] -
        integ[(y0 + hHalf) * (dw + 1) + x0] +
        integ[y0 * (dw + 1) + x0];
      if (s > best) best = s;
    }
  }
  return best * 4;
}

export interface CinematicProbeResult {
  vfxCount: number;
  emblemCount: number;
  idleActive: boolean;
  roundtripMaxDiff: number;
  milestoneOuterLift: number;
  feverX2VsX5FlankDiff: number;
  feverTiersSeen: string[];
  outerLaneContrastPeak: number;
  innerLaneContrastPeak: number;
  judgeShiftPx1080: number;
  introActive: boolean;
  introFlankLift: number;
  perfectEndingDiff: number;
  crashShatterDiff: number;
  reducedFlashWin341Px: number;
  reducedFlashWin427Px: number;
  stillFlankChangedPx: number;
  bareFlankChangedPx: number;
  stillCrashDiff: number;
  milestonePng: string;
  feverX2Png: string;
  feverX5Png: string;
  introPng: string;
  perfectPng: string;
  crashPng: string;
  reducedPng: string;
}

export async function runCinematicProbe(): Promise<CinematicProbeResult> {
  const { vfxCount, emblemCount } = await loadPhase5Images();
  const mode = keyModes['4K'];
  const timing = { offsetMs: 0, tempoMap: [{ beat: 0, bpm: 150 }], meter: [{ measure: 0, beatsPerMeasure: 4 }] };
  const tempo = new TempoMap(timing);
  const scroll = new ScrollModel({ trackLength: cameraConfig.trackLength, visibleMs: 1200, lift: 0, mode: 'time', timing, rate: 1, durationMs: 60_000 });
  const barTimes = tempo.barLines(60_000);
  const notes = makeNotes(5000);

  const makeCtx = (opts: { reducedFlash?: boolean; still?: boolean } = {}) => {
    const canvas = drawingCanvas();
    canvas.width = W;
    canvas.height = H;
    const tr = new TrackRenderer(canvas, {
      mode,
      camera: cameraConfig.presets.SDVX,
      trackWidth: cameraConfig.trackWidth,
      trackLength: cameraConfig.trackLength,
      reducedFlash: opts.reducedFlash ?? false,
      still: opts.still ?? false,
      fxQuality: 'high',
      forcePostFx: true,
      covers: { sudden: 0, hidden: 0, lift: 0 },
      skin: BASE_SKIN,
      barLines: false,
      keyBeamLength: 1,
      hitEffectSize: 'normal',
      sideNotes: 'half',
      laneColors: laneColorsFor(BASE_SKIN, mode),
    });
    tr.resize(W, H);
    attachDecodedTextures(tr);
    return { canvas, tr };
  };

  const baseStage: StageState = {
    ...restState(),
    backdrop: 'kaleido',
    backdropFrom: 'kaleido',
    glow: 0.48,
    pulse: 0.25,
    speed: 1.0,
  };

  const renderShot = (
    tr: TrackRenderer,
    canvas: HTMLCanvasElement,
    cfg: {
      stageState?: StageState | null;
      fever?: FeverFrame;
      stage?: StageFrame;
      ending?: EndingCinematicState | null;
      withNotes?: boolean;
      perfNow: number;
    },
  ) => {
    tr.render(
      {
        timeMs: 5000,
        scroll,
        notes: cfg.withNotes ? notes : [],
        heldNote: () => null,
        keyDown: () => false,
        barTimes,
        fever: cfg.fever ?? { active: false, multiplier: 1, remaining: 0 },
        stage: cfg.stage,
        ending: cfg.ending ?? null,
        post: cfg.stageState ? { state: cfg.stageState, washColor: [0.22, 0.89, 1], moving: true } : undefined,
      },
      cfg.perfNow,
    );
    return captureFrame(canvas);
  };

  const ctx = makeCtx();
  const idleShot = renderShot(ctx.tr, ctx.canvas, { stageState: null, withNotes: true, perfNow: 1000 });
  const idleActive = ctx.tr.cinematicStats.active;
  const bareJudgeY = judgeLineCentroidY(idleShot.pixels);

  // Active stage baseline (no milestone, no FEVER)
  const stageBase = renderShot(ctx.tr, ctx.canvas, { stageState: baseStage, withNotes: true, perfNow: 1500 });

  // 1) 500-combo milestone outer light burst
  ctx.tr.triggerComboMilestone(500, 2000);
  const milestoneShot = renderShot(ctx.tr, ctx.canvas, { stageState: baseStage, withNotes: true, perfNow: 2180 });
  const milestoneOuterLift =
    (meanLumaRect(milestoneShot.pixels, 40, 80, 380, 420) + meanLumaRect(milestoneShot.pixels, 900, 80, 1240, 420)) * 0.5 -
    (meanLumaRect(stageBase.pixels, 40, 80, 380, 420) + meanLumaRect(stageBase.pixels, 900, 80, 1240, 420)) * 0.5;

  // 2) FEVER activation shockwave + x2 -> x3 -> x4 -> x5 stage evolution
  const feverTiersSeen: string[] = [];
  ctx.tr.triggerFeverShock(2, 3000);
  const feverX2Shot = renderShot(ctx.tr, ctx.canvas, {
    stageState: { ...baseStage, fever: 0.7 },
    fever: { active: true, multiplier: 2, remaining: 0.9 },
    withNotes: true,
    perfNow: 3180,
  });
  feverTiersSeen.push(ctx.canvas.dataset.feverTier ?? '');

  renderShot(ctx.tr, ctx.canvas, {
    stageState: { ...baseStage, fever: 0.85 },
    fever: { active: true, multiplier: 3, remaining: 0.85 },
    withNotes: true,
    perfNow: 3800,
  });
  feverTiersSeen.push(ctx.canvas.dataset.feverTier ?? '');

  renderShot(ctx.tr, ctx.canvas, {
    stageState: { ...baseStage, fever: 0.92 },
    fever: { active: true, multiplier: 4, remaining: 0.8 },
    withNotes: true,
    perfNow: 4400,
  });
  feverTiersSeen.push(ctx.canvas.dataset.feverTier ?? '');

  // Peak stress frame: FEVER x5 + simultaneous 1000-combo milestone burst + shockwave!
  ctx.tr.triggerComboMilestone(1000, 5000);
  ctx.tr.triggerFeverShock(5, 5000);
  const feverX5Shot = renderShot(ctx.tr, ctx.canvas, {
    stageState: { ...baseStage, fever: 1.0, glow: 0.85 },
    fever: { active: true, multiplier: 5, remaining: 0.95 },
    withNotes: true,
    perfNow: 5180,
  });
  feverTiersSeen.push(ctx.canvas.dataset.feverTier ?? '');

  const feverX2VsX5FlankDiff =
    (meanRgbDiffRect(feverX2Shot.pixels, feverX5Shot.pixels, 40, 40, 390, 440) +
      meanRgbDiffRect(feverX2Shot.pixels, feverX5Shot.pixels, 890, 40, 1240, 440)) *
    0.5;

  // Oncoming note WCAG contrast on BOTH outer lane 0 (x≈516) and inner lane 1 (x≈598) + judge-line stability at peak
  const outerC = noteContrastAtLane(idleShot.pixels, feverX5Shot.pixels, 516);
  const innerC = noteContrastAtLane(idleShot.pixels, feverX5Shot.pixels, 598);
  const judgeShiftPx1080 = Math.abs(judgeLineCentroidY(feverX5Shot.pixels) - bareJudgeY) * (1080 / H);

  // 3) Intro power-up convergence
  ctx.tr.reset();
  const introStageFrame: StageFrame = { dark: [0.3, 0, 0, 0.3], flare: [0.9, 0.65, 0.65, 0.9], line: 0.55, drop: [0, 0, 0, 0], crack: 0 };
  const introShot = renderShot(ctx.tr, ctx.canvas, { stageState: baseStage, stage: introStageFrame, perfNow: 6000 });
  const introActive = ctx.tr.cinematicStats.introActive;
  const introFlankLift =
    (meanLumaRect(introShot.pixels, 80, 60, 420, 400) + meanLumaRect(introShot.pixels, 860, 60, 1200, 400)) * 0.5 -
    (meanLumaRect(stageBase.pixels, 80, 60, 420, 400) + meanLumaRect(stageBase.pixels, 860, 60, 1200, 400)) * 0.5;

  // 4) ALL PERFECT ceremonial finale (Gemini emblem_clear + ascending embers)
  ctx.tr.reset();
  const calmEndBase = renderShot(ctx.tr, ctx.canvas, { stageState: baseStage, stage: litFrame(4), perfNow: 7000 });
  const perfectShot = renderShot(ctx.tr, ctx.canvas, {
    stageState: { ...baseStage, glow: 0.72 },
    stage: { dark: [0.75, 0.75, 0.75, 0.75], flare: [0, 0, 0, 0], line: 0.05, drop: [0, 0, 0, 0], crack: 0 },
    ending: { kind: 'perfect', elapsedMs: 650 },
    perfNow: 7200,
  });
  const perfectEndingDiff = meanRgbDiffRect(calmEndBase.pixels, perfectShot.pixels, 180, 20, 1100, 440);

  // 5) TRACK CRASH 3D shatter + electrical sparks + Gemini emblem_crash
  ctx.tr.reset();
  const crashStageFrame: StageFrame = {
    dark: [0.9, 0.4, 1.0, 0.6],
    flare: [0, 0, 0, 0],
    line: 0.25,
    drop: [0.42, 0.16, 0.58, 0.28],
    crack: 0.9,
  };
  const crashShot = renderShot(ctx.tr, ctx.canvas, {
    stageState: { ...baseStage, dim: 0.4 },
    stage: crashStageFrame,
    ending: { kind: 'crashed', elapsedMs: 420 },
    perfNow: 8200,
  });
  const crashShatterDiff = meanRgbDiffRect(calmEndBase.pixels, crashShot.pixels, 240, 40, 1040, 560);

  // 6) Full on -> off roundtrip exactness (<= 1/255)
  ctx.tr.reset();
  const afterReset = renderShot(ctx.tr, ctx.canvas, { stageState: null, withNotes: true, perfNow: 9000 });
  const roundtripMaxDiff = maxAbsDiff(idleShot.pixels, afterReset.pixels);
  ctx.tr.dispose();

  // 7) reducedFlash WCAG 10-deg window safety (simultaneous FEVER x5 shock + 1000-combo milestone)
  const rfCtx = makeCtx({ reducedFlash: true });
  const rfBase = renderShot(rfCtx.tr, rfCtx.canvas, { stageState: baseStage, withNotes: true, perfNow: 1000 });
  rfCtx.tr.triggerComboMilestone(1000, 2000);
  rfCtx.tr.triggerFeverShock(5, 2000);
  const rfPeak = renderShot(rfCtx.tr, rfCtx.canvas, {
    stageState: { ...baseStage, fever: 0.9 },
    fever: { active: true, multiplier: 5, remaining: 0.9 },
    withNotes: true,
    perfNow: 2180,
  });
  const reducedFlashWin341Px = maxChangedWindowPx(rfBase.pixels, rfPeak.pixels, 341, 256);
  const reducedFlashWin427Px = maxChangedWindowPx(rfBase.pixels, rfPeak.pixels, 427, 240);
  rfCtx.tr.dispose();

  // 8) still (prefers-reduced-motion) freeze check (FEVER x5 + milestone + TRACK CRASH 250ms apart)
  const stillCtx = makeCtx({ still: true });
  stillCtx.tr.triggerComboMilestone(1000, 2000);
  stillCtx.tr.triggerFeverShock(5, 2000);
  const stillA = renderShot(stillCtx.tr, stillCtx.canvas, {
    stageState: { ...baseStage, fever: 1 },
    fever: { active: true, multiplier: 5, remaining: 0.8 },
    withNotes: true,
    perfNow: 2100,
  });
  const stillB = renderShot(stillCtx.tr, stillCtx.canvas, {
    stageState: { ...baseStage, fever: 1 },
    fever: { active: true, multiplier: 5, remaining: 0.7 },
    withNotes: true,
    perfNow: 2350,
  });
  const bareStillA = renderShot(stillCtx.tr, stillCtx.canvas, { stageState: null, withNotes: true, perfNow: 2100 });
  const bareStillB = renderShot(stillCtx.tr, stillCtx.canvas, { stageState: null, withNotes: true, perfNow: 2350 });
  const countOuterChanged = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
    let moved = 0;
    for (let y = 0; y < H; y++) {
      for (const [x0, x1] of [
        [0, 360],
        [920, W - 1],
      ] as const) {
        for (let x = x0; x <= x1; x++) {
          const i = (y * W + x) * 4;
          if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 6) moved++;
        }
      }
    }
    return moved;
  };
  const stillFlankChangedPx = countOuterChanged(stillA.pixels, stillB.pixels);
  const bareFlankChangedPx = countOuterChanged(bareStillA.pixels, bareStillB.pixels);

  // TRACK CRASH under still must freeze shards completely (0 pixel diff across 250ms)
  const stillCrashA = renderShot(stillCtx.tr, stillCtx.canvas, {
    stageState: baseStage,
    stage: crashStageFrame,
    ending: { kind: 'crashed', elapsedMs: 300 },
    perfNow: 3000,
  });
  const stillCrashB = renderShot(stillCtx.tr, stillCtx.canvas, {
    stageState: baseStage,
    stage: crashStageFrame,
    ending: { kind: 'crashed', elapsedMs: 550 },
    perfNow: 3250,
  });
  const stillCrashDiff = maxAbsDiff(stillCrashA.pixels, stillCrashB.pixels);
  stillCtx.tr.dispose();

  return {
    vfxCount,
    emblemCount,
    idleActive,
    roundtripMaxDiff,
    milestoneOuterLift,
    feverX2VsX5FlankDiff,
    feverTiersSeen,
    outerLaneContrastPeak: outerC.testRatio,
    innerLaneContrastPeak: innerC.testRatio,
    judgeShiftPx1080,
    introActive,
    introFlankLift,
    perfectEndingDiff,
    crashShatterDiff,
    reducedFlashWin341Px,
    reducedFlashWin427Px,
    stillFlankChangedPx,
    bareFlankChangedPx,
    stillCrashDiff,
    milestonePng: milestoneShot.png,
    feverX2Png: feverX2Shot.png,
    feverX5Png: feverX5Shot.png,
    introPng: introShot.png,
    perfectPng: perfectShot.png,
    crashPng: crashShot.png,
    reducedPng: rfPeak.png,
  };
}

export interface Phase5WcagCase {
  name: string;
  jacket: 'mixed' | 'checker';
  scene: 'kaleido' | 'tunnel';
  mode: 'none' | 'milestone-fever' | 'crash' | 'perfect';
  maxWindowPx: number;
  maxFrame: number;
  maxWindow: string;
  flashesPerSec: number;
}

function highContrastJacketUrl(style: 'mixed' | 'checker'): string {
  const c = drawingCanvas();
  c.width = 512;
  c.height = 512;
  const g = context2d(c);
  g.fillStyle = '#05050a';
  g.fillRect(0, 0, 512, 512);
  if (style === 'checker') {
    g.fillStyle = '#f4f4f4';
    for (let y = 0; y < 512; y += 32) {
      for (let x = (y / 32) % 2 === 0 ? 0 : 32; x < 512; x += 64) g.fillRect(x, y, 32, 32);
    }
    for (const [cx, cy, r, col] of [
      [140, 150, 60, '#ff2d55'],
      [360, 330, 80, '#30d5ff'],
      [380, 110, 40, '#ffd60a'],
    ] as const) {
      g.fillStyle = col;
      g.beginPath();
      g.arc(cx, cy, r, 0, Math.PI * 2);
      g.fill();
    }
    return c.toDataURL('image/png');
  }
  const colors = ['#ff2d55', '#ffd60a', '#30d5ff', '#ffffff', '#7a5cff'];
  for (let i = 0; i < 14; i++) {
    g.fillStyle = colors[i % colors.length];
    g.fillRect((i * 97) % 470, (i * 61) % 470, 40 + ((i * 37) % 90), 18 + ((i * 53) % 70));
  }
  g.fillStyle = '#ffffff';
  for (let y = 0; y < 512; y += 12) g.fillRect(0, y, 512, 4);
  g.font = 'bold 150px sans-serif';
  g.fillStyle = '#ffffff';
  g.fillText('GRG', 40, 320);
  g.strokeStyle = '#000000';
  g.lineWidth = 10;
  g.strokeText('GRG', 40, 320);
  return c.toDataURL('image/png');
}

/**
 * Full 60fps x 4s (+ 1s warm-up) WCAG 2.3.1 worst-case regression probe on high-contrast jackets (`mixed` & `checker`)
 * at `brightness: 1.0`, testing Phase 5 milestone bursts, FEVER x2..x5 shockwaves, ALL PERFECT, and TRACK CRASH.
 */
export async function runPhase5HighContrastWcagRegression(onlyName?: string): Promise<Phase5WcagCase[]> {
  await loadPhase5Images();
  const mode = keyModes['4K'];
  const FPS = 60;
  const WARM_S = 1;
  const MEASURE_S = 4;
  const DW = W >> 1;
  const DH = H >> 1;
  const n = DW * DH;
  const WIN_W = 170;
  const WIN_H = 128;
  const STRIDE = 8;
  const nx = Math.floor((DW - WIN_W) / STRIDE) + 1;
  const ny = Math.floor((DH - WIN_H) / STRIDE) + 1;
  const wcagThr = Math.round((341 * 256 * 0.25) / 4);

  const specs: Array<{ name: string; jacket: 'mixed' | 'checker'; scene: 'kaleido' | 'tunnel'; mode: Phase5WcagCase['mode'] }> = [
    { name: 'mixed-kaleido-none', jacket: 'mixed', scene: 'kaleido', mode: 'none' },
    { name: 'mixed-kaleido-milestone-fever', jacket: 'mixed', scene: 'kaleido', mode: 'milestone-fever' },
    { name: 'checker-kaleido-none', jacket: 'checker', scene: 'kaleido', mode: 'none' },
    { name: 'checker-kaleido-crash', jacket: 'checker', scene: 'kaleido', mode: 'crash' },
    { name: 'checker-kaleido-perfect', jacket: 'checker', scene: 'kaleido', mode: 'perfect' },
    { name: 'checker-tunnel-none', jacket: 'checker', scene: 'tunnel', mode: 'none' },
    { name: 'checker-tunnel-milestone-fever', jacket: 'checker', scene: 'tunnel', mode: 'milestone-fever' },
  ];

  const jackets = { mixed: highContrastJacketUrl('mixed'), checker: highContrastJacketUrl('checker') };
  const timing = { offsetMs: 0, tempoMap: [{ beat: 0, bpm: 150 }], meter: [{ measure: 0, beatsPerMeasure: 4 }] };
  const tempo = new TempoMap(timing);
  const scroll = new ScrollModel({ trackLength: cameraConfig.trackLength, visibleMs: 1200, lift: 0, mode: 'time', timing, rate: 1, durationMs: 60_000 });
  const barTimes = tempo.barLines(60_000);

  const out = drawingCanvas();
  out.width = DW;
  out.height = DH;
  const g = context2d(out);
  g.imageSmoothingEnabled = true;

  const lum = new Float32Array(n);
  const ref = new Float32Array(n);
  const dir = new Int8Array(n);
  const lastT = new Int32Array(n);
  const recent = new Uint8Array(n);
  const integ = new Int32Array((DW + 1) * (DH + 1));
  const above = new Uint8Array(nx * ny);

  const canvas = drawingCanvas();
  canvas.width = W;
  canvas.height = H;
  const tr = new TrackRenderer(canvas, {
    mode,
    camera: cameraConfig.presets.SDVX,
    trackWidth: cameraConfig.trackWidth,
    trackLength: cameraConfig.trackLength,
    reducedFlash: false,
    still: false,
    fxQuality: 'high',
    forcePostFx: true,
    covers: { sudden: 0, hidden: 0, lift: 0 },
    skin: BASE_SKIN,
    barLines: false,
    keyBeamLength: 1,
    hitEffectSize: 'normal',
    sideNotes: 'half',
    laneColors: laneColorsFor(BASE_SKIN, mode),
  });
  tr.resize(W, H);
  attachDecodedTextures(tr);

  let loadedJacket: 'mixed' | 'checker' | null = null;
  const results: Phase5WcagCase[] = [];

  for (const spec of specs) {
    if (onlyName && spec.name !== onlyName) continue;
    tr.reset();
    if (loadedJacket !== spec.jacket) {
      const picLoaded = new Promise<void>((res) => {
        tr.setBackdrop({
          coverUrl: jackets[spec.jacket],
          seed: 42,
          brightness: 1.0,
          reducedFlash: false,
          still: false,
          onPicture: (name) => {
            if (name !== 'colors') res();
          },
        });
      });
      await Promise.race([picLoaded, new Promise<void>((r) => setTimeout(r, 4000))]);
      loadedJacket = spec.jacket;
    }

    const st: StageState = {
      ...restState(),
      backdrop: spec.scene,
      backdropFrom: spec.scene,
      glow: 0.55,
      pulse: 0.25,
      speed: 1.1,
    };

    lastT.fill(-99);
    above.fill(0);
    const events: number[][] = Array.from({ length: nx * ny }, () => []);
    let maxWindowCells = 0;
    let maxFrame = -1;
    let maxWindow = '';

    // 1-second backdrop warm-up in 10 x 100ms steps
    for (let w = 0; w < 10; w++) {
      tr.render(
        {
          timeMs: 5000 + w * 100,
          scroll,
          notes: [],
          heldNote: () => null,
          keyDown: () => false,
          barTimes,
          fever: { active: false, multiplier: 1, remaining: 0 },
          post: { state: st, washColor: [0.22, 0.89, 1], moving: true },
        },
        10_000 + w * 100,
      );
    }

    const measureFrames = MEASURE_S * FPS;
    for (let fi = 0; fi < measureFrames; fi++) {
      const tMs = WARM_S * 1000 + (fi / FPS) * 1000;
      const perfNow = 10_000 + tMs;
      let fever: FeverFrame = { active: false, multiplier: 1, remaining: 0 };
      let stageFrame: StageFrame | undefined = undefined;
      let ending: EndingCinematicState | null = null;

      if (spec.mode === 'milestone-fever') {
        const mult = Math.min(5, 2 + Math.floor(fi / 60));
        fever = { active: true, multiplier: mult, remaining: 1 - (fi % 60) / 60 };
        // Stress worst-case rapid milestone & FEVER shock triggers every 40 frames (667ms)
        if (fi % 40 === 0) tr.triggerComboMilestone(1000, perfNow);
        if (fi % 60 === 0) tr.triggerFeverShock(mult, perfNow);
      } else if (spec.mode === 'crash') {
        const elapsed = (fi / FPS) * 1000;
        const crack = Math.min(1, elapsed / 220);
        const drop = [0, 1, 2, 3].map((k) => Math.min(1, Math.max(0, (elapsed - 260 - k * 110) / 600) ** 2));
        stageFrame = { dark: drop.map((d) => (d > 0 ? 1 : 0.2 * crack)), flare: [0, 0, 0, 0], line: Math.max(0, 1 - elapsed / 600), drop, crack };
        ending = { kind: 'crashed', elapsedMs: elapsed };
      } else if (spec.mode === 'perfect') {
        const elapsed = (fi / FPS) * 1000;
        stageFrame = { dark: [0.75, 0.75, 0.75, 0.75], flare: [0, 0, 0, 0], line: 0, drop: [0, 0, 0, 0], crack: 0 };
        ending = { kind: 'perfect', elapsedMs: elapsed };
      }

      tr.render(
        {
          timeMs: 5000 + tMs,
          scroll,
          notes: [],
          heldNote: () => null,
          keyDown: () => false,
          barTimes,
          fever,
          stage: stageFrame,
          ending,
          post: { state: st, washColor: [0.22, 0.89, 1], moving: true },
        },
        perfNow,
      );

      g.fillStyle = '#04060d';
      g.fillRect(0, 0, DW, DH);
      g.drawImage(canvas, 0, 0, DW, DH);
      const px = g.getImageData(0, 0, DW, DH).data;
      for (let p = 0; p < n; p++) {
        const i = p * 4;
        lum[p] = 0.2126 * LIN[px[i]] + 0.7152 * LIN[px[i + 1]] + 0.0722 * LIN[px[i + 2]];
      }
      for (let p = 0; p < n; p++) {
        const L = lum[p];
        if (fi === 0) {
          ref[p] = L;
          dir[p] = 0;
          continue;
        }
        if (dir[p] >= 0) {
          if (L > ref[p]) ref[p] = L;
          else if (ref[p] - L >= 0.1 && L < 0.8) {
            dir[p] = -1;
            ref[p] = L;
            lastT[p] = fi;
          }
        }
        if (dir[p] < 0 && lastT[p] !== fi) {
          if (L < ref[p]) ref[p] = L;
          else if (L - ref[p] >= 0.1 && ref[p] < 0.8) {
            dir[p] = 1;
            ref[p] = L;
            lastT[p] = fi;
          }
        }
        recent[p] = fi - lastT[p] <= 2 ? 1 : 0;
      }
      integ.fill(0);
      for (let y = 0; y < DH; y++) {
        let row = 0;
        for (let x = 0; x < DW; x++) {
          row += recent[y * DW + x];
          integ[(y + 1) * (DW + 1) + x + 1] = integ[y * (DW + 1) + x + 1] + row;
        }
      }
      for (let wy = 0; wy < ny; wy++) {
        for (let wx = 0; wx < nx; wx++) {
          const x0 = wx * STRIDE;
          const y0 = wy * STRIDE;
          const a =
            integ[(y0 + WIN_H) * (DW + 1) + x0 + WIN_W] -
            integ[y0 * (DW + 1) + x0 + WIN_W] -
            integ[(y0 + WIN_H) * (DW + 1) + x0] +
            integ[y0 * (DW + 1) + x0];
          if (a > maxWindowCells) {
            maxWindowCells = a;
            maxFrame = fi;
            maxWindow = `${x0 * 2},${y0 * 2}`;
          }
          const w = wy * nx + wx;
          if (a >= wcagThr && !above[w]) {
            above[w] = 1;
            events[w].push(fi);
          } else if (a < wcagThr * 0.5) {
            above[w] = 0;
          }
        }
      }
    }

    let maxTransPerSec = 0;
    for (const ev of events) {
      for (let i = 0; i < ev.length; i++) {
        let j = i;
        while (j < ev.length && ev[j] - ev[i] < FPS) j++;
        if (j - i > maxTransPerSec) maxTransPerSec = j - i;
      }
    }
    results.push({ ...spec, maxWindowPx: maxWindowCells * 4, maxFrame, maxWindow, flashesPerSec: maxTransPerSec / 2 });
  }

  tr.dispose();
  return results;
}
