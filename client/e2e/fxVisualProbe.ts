import type { FxVisual } from '../src/audio/fxRack';
import { cameraConfig, keyModes } from '../src/engine/config';
import { ScrollModel } from '../src/engine/scroll';
import type { SessionNote } from '../src/engine/session';
import { TempoMap } from '../src/engine/tempo';
import { context2d, drawingCanvas } from '../src/render/paintCanvas';
import { BASE_SKIN, laneColorsFor } from '../src/render/skins';
import { TrackRenderer } from '../src/render/TrackRenderer';
import type { VfxTextureSet } from '../src/render/vfxTextures';
import { restState, type StageState } from '../src/stage/sample';

export interface FxVisualProbeResult {
  idleActive: boolean;
  roundtripMaxDiff: number;
  lpfLeftLift: number;
  lpfRightLift: number;
  retriggerRightLift: number;
  dualLeftLift: number;
  dualRightLift: number;
  echoTailActive: boolean;
  judgeShiftPx1080: number;
  outerLaneNoteContrast: number;
  innerLaneNoteContrast: number;
  bareOuterNoteContrast: number;
  bareInnerNoteContrast: number;
  gate10HzMaxWindowPx: number;
  gate10HzFlashesPerSec: number;
  retrigger10HzMaxWindowPx: number;
  retrigger10HzFlashesPerSec: number;
  reducedFlashGlitchMaxDiff: number;
  stillFlankChangedPx: number;
  bareFlankChangedPx: number;
  lpfPng: string;
  dualRetriggerPng: string;
  bitcrushGatePng: string;
  tapeStopPng: string;
  reducedPng: string;
}

const W = 1280;
const H = 720;
const VFX_KEYS = ['noise', 'flow', 'ring', 'flare'] as const;

let cachedVfx: Record<(typeof VFX_KEYS)[number], HTMLImageElement> | null = null;

async function ensureVfxImages(): Promise<void> {
  if (cachedVfx) return;
  const entries = await Promise.all(
    VFX_KEYS.map(
      (k) =>
        new Promise<[(typeof VFX_KEYS)[number], HTMLImageElement]>((res, rej) => {
          const img = new Image();
          img.onload = () => res([k, img]);
          img.onerror = () => rej(new Error(`failed vfx_${k}.webp`));
          img.src = `/vfx/vfx_${k}.webp`;
        }),
    ),
  );
  cachedVfx = Object.fromEntries(entries) as Record<(typeof VFX_KEYS)[number], HTMLImageElement>;
}

function attachVfx(tr: TrackRenderer): void {
  if (!cachedVfx) return;
  const set = (tr as unknown as { vfxTextures: VfxTextureSet }).vfxTextures;
  for (const k of VFX_KEYS) {
    set[k].dispose();
    set[k].image = cachedVfx[k];
    set[k].needsUpdate = true;
  }
}

function compositeDark(src: HTMLCanvasElement): { pixels: Uint8ClampedArray; png: string } {
  const out = drawingCanvas();
  out.width = W;
  out.height = H;
  const g = context2d(out);
  g.fillStyle = '#04060d';
  g.fillRect(0, 0, W, H);
  g.drawImage(src, 0, 0, W, H);
  return { pixels: g.getImageData(0, 0, W, H).data, png: out.toDataURL('image/png') };
}

const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  LIN[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

const relLumAt = (buf: Uint8ClampedArray, idx: number): number =>
  0.2126 * LIN[buf[idx]] + 0.7152 * LIN[buf[idx + 1]] + 0.0722 * LIN[buf[idx + 2]];

const lumAt = (buf: Uint8ClampedArray, x: number, y: number): number => {
  const i = (Math.round(y) * W + Math.round(x)) * 4;
  return 0.2126 * buf[i] + 0.7152 * buf[i + 1] + 0.0722 * buf[i + 2];
};

function meanLumBox(buf: Uint8ClampedArray, x0: number, y0: number, x1: number, y1: number): number {
  let sum = 0;
  let n = 0;
  for (let y = y0; y <= y1; y += 2) {
    for (let x = x0; x <= x1; x += 2) {
      sum += lumAt(buf, x, y);
      n++;
    }
  }
  return sum / Math.max(1, n);
}

/** Finds vertical centroid of the judge line inside the center track band (x 520..760, y 470..565). */
function judgeLineCentroidY(px: Uint8ClampedArray): number {
  let wSum = 0;
  let ySum = 0;
  for (let y = 470; y <= 565; y++) {
    let row = 0;
    for (let x = 520; x <= 760; x += 2) {
      const i = (y * W + x) * 4;
      // Judge line is bright cyan/white across the track
      const l = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
      if (l > 115) row += l;
    }
    wSum += row;
    ySum += row * y;
  }
  return wSum > 0 ? ySum / wSum : -1;
}

function noteContrastInBand(
  stagePx: Uint8ClampedArray,
  noteBarePx: Uint8ClampedArray,
  emptyPx: Uint8ClampedArray,
  xMin: number,
  xMax: number,
): { stageRatio: number; bareRatio: number } {
  let [top, bottom, left, right] = [H, 0, W, 0];
  for (let y = 250; y < 460; y++) {
    for (let x = xMin; x <= xMax; x++) {
      if (Math.abs(lumAt(noteBarePx, x, y) - lumAt(emptyPx, x, y)) > 35) {
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
        left = Math.min(left, x);
        right = Math.max(right, x);
      }
    }
  }
  const meanLin = (b: Uint8ClampedArray, y0: number, y1: number): number => {
    let s = 0;
    let k = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = left + 3; x <= right - 3; x++) {
        s += relLumAt(b, (y * W + x) * 4);
        k++;
      }
    }
    return s / Math.max(1, k);
  };
  const [fy0, fy1] = [Math.max(0, top - 12), top - 4];
  const wcag = (a: number, b: number) => Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 10) / 10;
  return {
    stageRatio: wcag(meanLin(stagePx, top, bottom), meanLin(stagePx, fy0, fy1)),
    bareRatio: wcag(meanLin(noteBarePx, top, bottom), meanLin(noteBarePx, fy0, fy1)),
  };
}

function blankFx(partial: Partial<FxVisual> = {}): FxVisual {
  return {
    kinds: [],
    lowpass: 0,
    highpass: 0,
    gate: 0,
    retrigger: 0,
    slice: -1,
    slicePhase: 0,
    sweep: 0,
    bitcrush: 0,
    echo: 0,
    sidechain: 0,
    tapeStop: 0,
    ...partial,
  };
}

/**
 * Measures WCAG 2.3.1 341x256 window flash rate over 2 seconds (60fps, 120 frames) for high-rate FX (`gate` / `retrigger`).
 */
function measureWcagWindowFlashes(
  renderFrame: (f: number) => Uint8ClampedArray,
  frames = 60, // 2 seconds at 30fps (150 BPM 10 Hz toggles cleanly sampled every 33ms)
  fps = 30,
): { maxWindowPx: number; flashesPerSec: number } {
  const DW = W >> 1;
  const DH = H >> 1;
  const n = DW * DH;
  const WIN_W = Math.round(341 / 2);
  const WIN_H = Math.round(256 / 2);
  const STRIDE = 16;
  const nx = Math.floor((DW - WIN_W) / STRIDE) + 1;
  const ny = Math.floor((DH - WIN_H) / STRIDE) + 1;
  const wcagThr = Math.round((341 * 256 * 0.25) / 4); // downsampled 2x2 cells

  const lum = new Float32Array(n);
  const ref = new Float32Array(n);
  const dir = new Int8Array(n);
  const lastT = new Int32Array(n).fill(-99);
  const recent = new Uint8Array(n);
  const integ = new Int32Array((DW + 1) * (DH + 1));
  const above = new Uint8Array(nx * ny);
  const events: number[][] = Array.from({ length: nx * ny }, () => []);
  let maxWindowCells = 0;

  for (let f = 0; f < frames; f++) {
    const px = renderFrame(f);
    for (let y = 0; y < DH; y++) {
      for (let x = 0; x < DW; x++) {
        let l = 0;
        for (const [ox, oy] of [
          [0, 0],
          [1, 0],
          [0, 1],
          [1, 1],
        ] as const) {
          const i = ((2 * y + oy) * W + 2 * x + ox) * 4;
          l += 0.2126 * LIN[px[i]] + 0.7152 * LIN[px[i + 1]] + 0.0722 * LIN[px[i + 2]];
        }
        lum[y * DW + x] = l / 4;
      }
    }
    for (let p = 0; p < n; p++) {
      const L = lum[p];
      if (f === 0) {
        ref[p] = L;
        dir[p] = 0;
        continue;
      }
      if (dir[p] >= 0) {
        if (L > ref[p]) ref[p] = L;
        else if (ref[p] - L >= 0.1 && L < 0.8) {
          dir[p] = -1;
          ref[p] = L;
          lastT[p] = f;
        }
      }
      if (dir[p] < 0 && lastT[p] !== f) {
        if (L < ref[p]) ref[p] = L;
        else if (L - ref[p] >= 0.1 && ref[p] < 0.8) {
          dir[p] = 1;
          ref[p] = L;
          lastT[p] = f;
        }
      }
      recent[p] = f - lastT[p] <= 1 ? 1 : 0;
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
        if (a > maxWindowCells) maxWindowCells = a;
        const w = wy * nx + wx;
        if (a >= wcagThr && !above[w]) {
          above[w] = 1;
          events[w].push(f);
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
      while (j < ev.length && ev[j] - ev[i] < fps) j++;
      if (j - i > maxTransPerSec) maxTransPerSec = j - i;
    }
  }
  return { maxWindowPx: maxWindowCells * 4, flashesPerSec: maxTransPerSec / 2 };
}

export async function runFxVisualProbe(): Promise<FxVisualProbeResult> {
  await ensureVfxImages();
  const mode = keyModes['4K'];
  const timing = { offsetMs: 0, tempoMap: [{ beat: 0, bpm: 150 }], meter: [{ measure: 0, beatsPerMeasure: 4 }] };
  const tempo = new TempoMap(timing);
  const scroll = new ScrollModel({
    trackLength: cameraConfig.trackLength,
    visibleMs: 1200,
    lift: 0,
    mode: 'time',
    timing,
    rate: 1,
    durationMs: 20_000,
  });
  const barTimes = tempo.barLines(20_000);
  const mk = (index: number, lane: number, t: number, type: 'tap' | 'hold' = 'tap', endT = t): SessionNote => ({
    index,
    lane,
    t,
    type,
    endT,
    ticks: [],
    nextTick: 0,
    headDone: false,
    tailDone: false,
    broken: false,
  });
  const notes: SessionNote[] = [
    mk(0, 0, 5140, 'tap'),
    mk(1, 1, 5210, 'tap'),
    mk(2, 2, 5350, 'hold', 5750),
    mk(3, 3, 5500, 'tap'),
  ];

  const makeRenderer = (opts: { reducedFlash?: boolean; still?: boolean } = {}) => {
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
    tr.setBackdrop({
      coverUrl: null,
      seed: 42,
      brightness: 0.72,
      reducedFlash: opts.reducedFlash ?? false,
    });
    tr.resize(W, H);
    attachVfx(tr);
    return { canvas, tr };
  };

  const activeStage: StageState = {
    ...restState(),
    backdrop: 'tunnel',
    backdropFrom: 'tunnel',
    glow: 0.55,
    pulse: 0.25,
    speed: 1.1,
  };

  const renderShot = (
    tr: TrackRenderer,
    canvas: HTMLCanvasElement,
    stage: StageState | null,
    fx: FxVisual | null,
    useNotes: SessionNote[],
    perfMs = 3000,
  ) => {
    const frame = {
      timeMs: 5000,
      scroll,
      notes: useNotes,
      heldNote: () => null,
      keyDown: () => false,
      barTimes,
      fever: { active: false, multiplier: 1, remaining: 0 },
      post: { state: stage, washColor: [0.22, 0.89, 1] as const, moving: true, fx },
    };
    tr.render(frame, perfMs);
    return { ...compositeDark(canvas), stats: tr.fxVisualStats };
  };

  // ── 1) Idle baseline (stage = null, fx = null) ──
  const main = makeRenderer();
  const emptyBare = renderShot(main.tr, main.canvas, null, null, [], 1000);
  const noteBare = renderShot(main.tr, main.canvas, null, null, notes, 1000);
  const idleActive = noteBare.stats.active;
  const bareJudgeY = judgeLineCentroidY(noteBare.pixels);

  // Measure left/right rail-adjacent bands (left rail outer ribbon x 240..420, right rail outer ribbon x 860..1040, y 160..540)
  const bareLeftRib = meanLumBox(noteBare.pixels, 240, 160, 420, 540);
  const bareRightRib = meanLumBox(noteBare.pixels, 860, 160, 1040, 540);

  // ── 2) Individual & dual FX shots on stage = null (isolating exact 3D ribbon + arc lift) ──
  const lpfFx = blankFx({ kinds: ['filter'], lowpass: 0.92 });
  const lpfNoBg = renderShot(main.tr, main.canvas, null, lpfFx, notes, 2200);
  const lpfLeftLift = meanLumBox(lpfNoBg.pixels, 240, 160, 420, 540) - bareLeftRib;
  const lpfRightLift = meanLumBox(lpfNoBg.pixels, 860, 160, 1040, 540) - bareRightRib;

  const retFx = blankFx({ kinds: ['retrigger'], retrigger: 1, slice: 3, slicePhase: 0.25 });
  const retNoBg = renderShot(main.tr, main.canvas, null, retFx, notes, 2400);
  const retriggerRightLift = meanLumBox(retNoBg.pixels, 860, 160, 1040, 540) - bareRightRib;

  const dualFx = blankFx({ kinds: ['filter', 'retrigger'], lowpass: 0.9, retrigger: 1, slice: 2, slicePhase: 0.2 });
  const dualNoBg = renderShot(main.tr, main.canvas, null, dualFx, notes, 2600);
  const dualLeftLift = meanLumBox(dualNoBg.pixels, 240, 160, 420, 540) - bareLeftRib;
  const dualRightLift = meanLumBox(dualNoBg.pixels, 860, 160, 1040, 540) - bareRightRib;

  // Echo tail (hold released, kinds empty, echo = 0.45)
  const echoTail = renderShot(main.tr, main.canvas, null, blankFx({ echo: 0.45 }), notes, 2800);
  const echoTailActive = echoTail.stats.active && echoTail.stats.rightKind === 'echo';

  // Full-screen roundtrip check at identical perfMs (fx on -> fx null restores exact bare pixels <= 1/255)
  const afterOff = renderShot(main.tr, main.canvas, null, null, notes, 1000);
  let roundtripMaxDiff = 0;
  for (let i = 0; i < noteBare.pixels.length; i += 4) {
    roundtripMaxDiff = Math.max(
      roundtripMaxDiff,
      Math.abs(noteBare.pixels[i] - afterOff.pixels[i]),
      Math.abs(noteBare.pixels[i + 1] - afterOff.pixels[i + 1]),
      Math.abs(noteBare.pixels[i + 2] - afterOff.pixels[i + 2]),
    );
  }

  // ── 3) Backdrop-integrated showcase shots + judge-line stability + oncoming note readability ──
  // Warm up house backdrop image load briefly so backdrop shots have full texture
  await new Promise((r) => setTimeout(r, 150));
  const lpfShot = renderShot(main.tr, main.canvas, activeStage, lpfFx, notes, 3200);
  const dualShot = renderShot(main.tr, main.canvas, activeStage, dualFx, notes, 3400);
  const bitGateFx = blankFx({ kinds: ['bitcrush', 'gate'], bitcrush: 1, gate: 1 });
  const bitGateShot = renderShot(main.tr, main.canvas, activeStage, bitGateFx, notes, 3600);
  const tapeFx = blankFx({ kinds: ['tapestop'], tapeStop: 0.85 });
  const tapeShot = renderShot(main.tr, main.canvas, activeStage, tapeFx, notes, 3800);

  // Judge line vertical displacement across LPF + Dual Retrigger + TapeStop (must be < 1px @1080p)
  const shiftsPx1080 = [lpfShot, dualShot, tapeShot].map((s) => Math.abs(judgeLineCentroidY(s.pixels) - bareJudgeY) * 1.5);
  const judgeShiftPx1080 = Math.max(...shiftsPx1080);

  // Oncoming note WCAG contrast on BOTH outer lane 0 (next to left FX ribbon) & inner lane 1 during dual LPF+Retrigger!
  const outerC = noteContrastInBand(dualShot.pixels, noteBare.pixels, emptyBare.pixels, 400, 535);
  const innerC = noteContrastInBand(dualShot.pixels, noteBare.pixels, emptyBare.pixels, 535, 640);

  // ── 4) WCAG 2.3.1 High-Rate Temporal Safety: 10 Hz Gate & 10 Hz Retrigger over 2s on active stage ──
  const gateWcag = measureWcagWindowFlashes((f) => {
    const tSec = f / 30;
    const gateOn = Math.floor(tSec * 20) % 2; // 10 Hz fast gate toggle!
    const fx = blankFx({ kinds: ['gate'], gate: gateOn });
    return renderShot(main.tr, main.canvas, activeStage, fx, notes, 5000 + f * 33.33).pixels;
  });

  const retWcag = measureWcagWindowFlashes((f) => {
    const tSec = f / 30;
    const slice = Math.floor(tSec * 10); // 10 Hz retrigger beat-slicing!
    const slicePhase = (tSec * 10) % 1;
    const fx = blankFx({ kinds: ['retrigger'], retrigger: 1, slice, slicePhase });
    return renderShot(main.tr, main.canvas, activeStage, fx, notes, 8000 + f * 33.33).pixels;
  });

  main.tr.dispose();

  // ── 5) reducedFlash safety: gate 0 vs 1 and retrigger slice 0 vs 5 produce 0/255 glitch/strobe diff ──
  const rfCtx = makeRenderer({ reducedFlash: true });
  await new Promise((r) => setTimeout(r, 120));
  const rfA = renderShot(
    rfCtx.tr,
    rfCtx.canvas,
    activeStage,
    blankFx({ kinds: ['filter', 'retrigger', 'gate'], lowpass: 0.7, retrigger: 1, slice: 0, slicePhase: 0.1, gate: 0 }),
    notes,
    4000,
  );
  const rfB = renderShot(
    rfCtx.tr,
    rfCtx.canvas,
    activeStage,
    blankFx({ kinds: ['filter', 'retrigger', 'gate'], lowpass: 0.7, retrigger: 1, slice: 5, slicePhase: 0.85, gate: 1 }),
    notes,
    4000,
  );
  let reducedFlashGlitchMaxDiff = 0;
  for (let i = 0; i < rfA.pixels.length; i += 4) {
    reducedFlashGlitchMaxDiff = Math.max(
      reducedFlashGlitchMaxDiff,
      Math.abs(rfA.pixels[i] - rfB.pixels[i]),
      Math.abs(rfA.pixels[i + 1] - rfB.pixels[i + 1]),
      Math.abs(rfA.pixels[i + 2] - rfB.pixels[i + 2]),
    );
  }
  rfCtx.tr.dispose();

  // ── 6) still (prefers-reduced-motion) safety: 250ms apart with contrasting FX oscillations keeps flanks frozen ──
  const stillCtx = makeRenderer({ still: true });
  const stillFxA = blankFx({
    kinds: ['phaser', 'retrigger', 'gate'],
    sweep: 0.95,
    retrigger: 1,
    slice: 0,
    slicePhase: 0.1,
    gate: 0,
    sidechain: 0.75,
  });
  const stillFxB = blankFx({
    kinds: ['phaser', 'retrigger', 'gate'],
    sweep: -0.95,
    retrigger: 1,
    slice: 5,
    slicePhase: 0.85,
    gate: 1,
    sidechain: 0.05,
  });
  const stillA = renderShot(stillCtx.tr, stillCtx.canvas, activeStage, stillFxA, notes, 2000);
  const stillB = renderShot(stillCtx.tr, stillCtx.canvas, activeStage, stillFxB, notes, 2250);
  const bareStillA = renderShot(stillCtx.tr, stillCtx.canvas, null, null, notes, 2000);
  const bareStillB = renderShot(stillCtx.tr, stillCtx.canvas, null, null, notes, 2250);
  const countOuterChanged = (a: Uint8ClampedArray, b: Uint8ClampedArray): number => {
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
  stillCtx.tr.dispose();

  return {
    idleActive,
    roundtripMaxDiff,
    lpfLeftLift,
    lpfRightLift,
    retriggerRightLift,
    dualLeftLift,
    dualRightLift,
    echoTailActive,
    judgeShiftPx1080,
    outerLaneNoteContrast: outerC.stageRatio,
    innerLaneNoteContrast: innerC.stageRatio,
    bareOuterNoteContrast: outerC.bareRatio,
    bareInnerNoteContrast: innerC.bareRatio,
    gate10HzMaxWindowPx: gateWcag.maxWindowPx,
    gate10HzFlashesPerSec: gateWcag.flashesPerSec,
    retrigger10HzMaxWindowPx: retWcag.maxWindowPx,
    retrigger10HzFlashesPerSec: retWcag.flashesPerSec,
    reducedFlashGlitchMaxDiff,
    stillFlankChangedPx,
    bareFlankChangedPx,
    lpfPng: lpfShot.png,
    dualRetriggerPng: dualShot.png,
    bitcrushGatePng: bitGateShot.png,
    tapeStopPng: tapeShot.png,
    reducedPng: rfA.png,
  };
}

export interface HighContrastWcagCase {
  name: string;
  jacket: 'mixed' | 'checker';
  scene: 'kaleido' | 'tunnel';
  kind: 'none' | 'retrigger' | 'gate' | 'sidechain';
  bpm: number;
  stepBeats: number;
  maxWindowPx: number;
  flashesPerSec: number;
}

/** Builds a high-contrast data-URL cover ('mixed' = bold text/blocks/stripes; 'checker' = 32px op-art checkerboard + discs). */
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
 * Full 60fps x 4s (+ 1s warm-up) WCAG 2.3.1 worst-case regression probe on high-contrast jackets at `brightness = 1.0`.
 */
export async function runHighContrastFxWcagRegression(): Promise<HighContrastWcagCase[]> {
  await ensureVfxImages();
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
  const GATE_ON = 0.5;
  const DUCK_LOW = 0.22;
  const DUCK_HOLD = 0.08;
  const DUCK_BACK = 0.2;

  const specs: Array<{
    name: string;
    jacket: 'mixed' | 'checker';
    scene: 'kaleido' | 'tunnel';
    kind: 'none' | 'retrigger' | 'gate' | 'sidechain';
    bpm: number;
    stepBeats: number;
  }> = [
    { name: 'mixed-kaleido-none', jacket: 'mixed', scene: 'kaleido', kind: 'none', bpm: 150, stepBeats: 0.25 },
    { name: 'mixed-kaleido-retrigger-150', jacket: 'mixed', scene: 'kaleido', kind: 'retrigger', bpm: 150, stepBeats: 0.25 },
    { name: 'mixed-kaleido-retrigger-200', jacket: 'mixed', scene: 'kaleido', kind: 'retrigger', bpm: 200, stepBeats: 0.25 },
    { name: 'checker-kaleido-none', jacket: 'checker', scene: 'kaleido', kind: 'none', bpm: 150, stepBeats: 0.25 },
    { name: 'checker-kaleido-gate-10hz', jacket: 'checker', scene: 'kaleido', kind: 'gate', bpm: 150, stepBeats: 0.25 },
    { name: 'checker-kaleido-sidechain-200', jacket: 'checker', scene: 'kaleido', kind: 'sidechain', bpm: 200, stepBeats: 1.0 },
    { name: 'checker-tunnel-none', jacket: 'checker', scene: 'tunnel', kind: 'none', bpm: 150, stepBeats: 0.25 },
    { name: 'checker-tunnel-retrigger-150', jacket: 'checker', scene: 'tunnel', kind: 'retrigger', bpm: 150, stepBeats: 0.25 },
    { name: 'checker-tunnel-retrigger-200', jacket: 'checker', scene: 'tunnel', kind: 'retrigger', bpm: 200, stepBeats: 0.25 },
  ];

  const jackets = {
    mixed: highContrastJacketUrl('mixed'),
    checker: highContrastJacketUrl('checker'),
  };

  const results: HighContrastWcagCase[] = [];
  // Read back directly at the 2x-downsampled 640x360 measurement grid (1280x720 WebGL render -> 640x360 box-scaled readback)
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

  // Reuse a single WebGL2 TrackRenderer across all 9 cases; re-upload backdrop only when jacket changes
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
  attachVfx(tr);

  let loadedJacket: 'mixed' | 'checker' | null = null;

  for (const spec of specs) {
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

    const timing = { offsetMs: 0, tempoMap: [{ beat: 0, bpm: spec.bpm }], meter: [{ measure: 0, beatsPerMeasure: 4 }] };
    const tempo = new TempoMap(timing);
    const scroll = new ScrollModel({
      trackLength: cameraConfig.trackLength,
      visibleMs: 1200,
      lift: 0,
      mode: 'time',
      timing,
      rate: 1,
      durationMs: 60_000,
    });
    const barTimes = tempo.barLines(60_000);

    const st: StageState = {
      ...restState(),
      backdrop: spec.scene,
      backdropFrom: spec.scene,
      glow: 0.55,
      pulse: 0.25,
      speed: 1.1,
    };
    const fx = blankFx();
    const stepMs = (60_000 / spec.bpm) * spec.stepBeats;
    const measureFrames = MEASURE_S * FPS; // exact 60fps x 4s = 240 measured frames

    lastT.fill(-99);
    above.fill(0);
    const events: number[][] = Array.from({ length: nx * ny }, () => []);
    let maxWindowCells = 0;

    // 1-second backdrop flow warm-up in 10 x 100ms steps (identical StageBackdropPass flow advance)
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
          post: { state: st, washColor: [0.22, 0.89, 1] as const, moving: true, fx },
        },
        10_000 + w * 100,
      );
    }

    for (let fi = 0; fi < measureFrames; fi++) {
      const tMs = WARM_S * 1000 + (fi / FPS) * 1000;
      fx.kinds.length = 0;
      fx.gate = 0;
      fx.retrigger = 0;
      fx.slice = -1;
      fx.slicePhase = 0;
      fx.sidechain = 0;
      if (spec.kind !== 'none') {
        fx.kinds.push(spec.kind);
        const phase = (tMs % stepMs) / stepMs;
        if (spec.kind === 'gate') fx.gate = phase >= GATE_ON ? 1 : 0;
        else if (spec.kind === 'retrigger') {
          fx.retrigger = 1;
          fx.slice = Math.floor(tMs / stepMs);
          fx.slicePhase = phase;
        } else if (spec.kind === 'sidechain') {
          fx.sidechain = (1 - DUCK_LOW) * (phase < DUCK_HOLD ? 1 : Math.exp(-(phase - DUCK_HOLD) / DUCK_BACK));
        }
      }
      tr.render(
        {
          timeMs: 5000 + tMs,
          scroll,
          notes: [],
          heldNote: () => null,
          keyDown: () => false,
          barTimes,
          fever: { active: false, multiplier: 1, remaining: 0 },
          post: { state: st, washColor: [0.22, 0.89, 1] as const, moving: true, fx },
        },
        10_000 + tMs,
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
          if (a > maxWindowCells) maxWindowCells = a;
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
    results.push({ ...spec, maxWindowPx: maxWindowCells * 4, flashesPerSec: maxTransPerSec / 2 });
  }
  tr.dispose();
  return results;
}
