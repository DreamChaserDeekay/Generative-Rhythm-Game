import { cameraConfig, keyModes } from '../src/engine/config';
import { ScrollModel } from '../src/engine/scroll';
import type { SessionNote } from '../src/engine/session';
import { TempoMap } from '../src/engine/tempo';
import type { HitGrade } from '../src/render/hitVfx';
import { context2d, drawingCanvas } from '../src/render/paintCanvas';
import { GRADE_COLORS } from '../src/render/palette';
import { BASE_SKIN, laneColorsFor } from '../src/render/skins';
import { SPARK_CAPACITY } from '../src/render/sparkField';
import { TrackRenderer } from '../src/render/TrackRenderer';

export interface GradeSampleMetrics {
  impactLift: number;
  pillarLift: number;
  flareSpanLift: number;
  deltaR: number;
  deltaG: number;
  deltaB: number;
  emittedSparks: number;
  activeShockwaves: number;
  activePillars: number;
  activeFlares: number;
  png: string;
}

export interface HitVfxProbeResult {
  judgeY: number;
  trackLeftX: number;
  trackRightX: number;
  vfxAssetsLoaded: boolean;
  max100: GradeSampleMetrics;
  max90: GradeSampleMetrics;
  good: GradeSampleMetrics;
  miss: GradeSampleMetrics;
  chord: {
    lastChordCount: number;
    activeFlares: number;
    gapLaneLift: number;
    singleLaneGapLift: number;
    noteContrastAboveJudge: number;
    png: string;
  };
  sparkStress: {
    capacity: number;
    emittedTotal: number;
    activeAfterBurst: boolean;
  };
  keyBeam: {
    pressedLift: number;
    unpressedDiff: number;
    underSuddenLift: number;
    png: string;
  };
  judgeRipple: {
    remoteLaneLift: number;
    judgeLineVerticalShiftPx: number;
    activeRipples: boolean;
  };
  safety: {
    offEmittedSparks: number;
    offActiveEffects: number;
    offMaxPixelDiff: number;
    reducedImpactLift: number;
  };
}

const W = 1280;
const H = 720;
const BG_HEX = '#060a14';

function compositeCanvas(src: HTMLCanvasElement): { pixels: Uint8ClampedArray; png: string } {
  const out = drawingCanvas();
  out.width = W;
  out.height = H;
  const g = context2d(out);
  g.fillStyle = BG_HEX;
  g.fillRect(0, 0, W, H);
  g.drawImage(src, 0, 0, W, H);
  return {
    pixels: g.getImageData(0, 0, W, H).data,
    png: out.toDataURL('image/png'),
  };
}

function lumDeltaMean(
  cur: Uint8ClampedArray,
  base: Uint8ClampedArray,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): { lum: number; r: number; g: number; b: number } {
  const lx = Math.max(0, Math.round(x0));
  const rx = Math.min(W - 1, Math.round(x1));
  const ty = Math.max(0, Math.round(y0));
  const by = Math.min(H - 1, Math.round(y1));
  let sumL = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let n = 0;
  for (let y = ty; y <= by; y++) {
    for (let x = lx; x <= rx; x++) {
      const i = (y * W + x) * 4;
      const dr = cur[i] - base[i];
      const dg = cur[i + 1] - base[i + 1];
      const db = cur[i + 2] - base[i + 2];
      sumR += dr;
      sumG += dg;
      sumB += db;
      sumL += 0.2126 * dr + 0.7152 * dg + 0.0722 * db;
      n++;
    }
  }
  const d = Math.max(1, n);
  return { lum: sumL / d, r: sumR / d, g: sumG / d, b: sumB / d };
}

function lumAt(buf: Uint8ClampedArray, x: number, y: number): number {
  const i = (Math.round(y) * W + Math.round(x)) * 4;
  return 0.2126 * buf[i] + 0.7152 * buf[i + 1] + 0.0722 * buf[i + 2];
}

function findJudgeLineGeometry(idle: Uint8ClampedArray): { judgeY: number; leftX: number; rightX: number } {
  let bestY = Math.round(H * 0.72);
  let bestSum = -1;
  for (let y = 470; y <= 565; y++) {
    let sum = 0;
    for (let x = W / 2 - 140; x <= W / 2 + 140; x += 2) sum += lumAt(idle, x, y);
    if (sum > bestSum) {
      bestSum = sum;
      bestY = y;
    }
  }
  let leftX = W / 2 - 160;
  let rightX = W / 2 + 160;
  for (let x = W / 2 - 300; x <= W / 2; x++) {
    if (lumAt(idle, x, bestY) > 55) {
      leftX = x;
      break;
    }
  }
  for (let x = W / 2 + 300; x >= W / 2; x--) {
    if (lumAt(idle, x, bestY) > 55) {
      rightX = x;
      break;
    }
  }
  return { judgeY: bestY, leftX, rightX };
}

function judgeVerticalCentroid(buf: Uint8ClampedArray, cx: number, judgeY: number): number {
  let num = 0;
  let den = 0;
  for (let y = judgeY - 14; y <= judgeY + 14; y++) {
    let row = 0;
    for (let x = cx - 18; x <= cx + 18; x++) row += Math.max(0, lumAt(buf, x, y) - 22);
    num += y * row;
    den += row;
  }
  return den > 1 ? num / den : judgeY;
}

async function preloadVfxWebps(): Promise<boolean> {
  const urls = ['/vfx/vfx_noise.webp', '/vfx/vfx_flow.webp', '/vfx/vfx_ring.webp', '/vfx/vfx_flare.webp'];
  try {
    await Promise.all(
      urls.map(
        (u) =>
          new Promise<void>((res, rej) => {
            const img = new Image();
            img.onload = () => res();
            img.onerror = () => rej(new Error(`failed ${u}`));
            img.src = u;
          }),
      ),
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Full GPU pixel & telemetry verification harness for Phase 2 commercial VFX (E2E only).
 * Drives the real `TrackRenderer` under forced HDR split-pass (`fxQuality: 'high'`, `forcePostFx: true`).
 */
export async function runHitVfxProbe(): Promise<HitVfxProbeResult> {
  const vfxAssetsLoaded = await preloadVfxWebps();
  const mode = keyModes['4K'];
  const timing = { offsetMs: 0, tempoMap: [{ beat: 0, bpm: 140 }], meter: [{ measure: 0, beatsPerMeasure: 4 }] };
  const tempo = new TempoMap(timing);
  const scroll = new ScrollModel({
    trackLength: cameraConfig.trackLength,
    visibleMs: 1150,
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

  // Rich descending chart with a note sitting 85ms above judge line in lane 2 for chord readability verification
  const notes: SessionNote[] = [
    mk(0, 2, 5085, 'tap'),
    mk(1, 0, 5210, 'tap'),
    mk(2, 1, 5290, 'hold', 5720),
    mk(3, 3, 5360, 'tap'),
    mk(4, 2, 5540, 'tap'),
    mk(5, 0, 5690, 'tap'),
    mk(6, 3, 5690, 'tap'),
  ];

  const makeRenderer = (overrides: { hitEffectSize?: 'off' | 'normal'; reducedFlash?: boolean } = {}) => {
    const canvas = drawingCanvas();
    canvas.width = W;
    canvas.height = H;
    const tr = new TrackRenderer(canvas, {
      mode,
      camera: cameraConfig.presets.SDVX,
      trackWidth: cameraConfig.trackWidth,
      trackLength: cameraConfig.trackLength,
      reducedFlash: overrides.reducedFlash ?? false,
      still: false,
      fxQuality: 'high',
      forcePostFx: true,
      covers: { sudden: 0, hidden: 0, lift: 0 },
      skin: BASE_SKIN,
      barLines: true,
      keyBeamLength: 1,
      hitEffectSize: overrides.hitEffectSize ?? 'normal',
      sideNotes: 'half',
      laneColors: laneColorsFor(BASE_SKIN, mode),
    });
    tr.resize(W, H);
    return { canvas, tr };
  };

  const { canvas, tr } = makeRenderer();
  // Give async vfxTextures Image.onload callbacks a tick to swap in the 1K WebPs
  await new Promise((r) => setTimeout(r, 120));

  let pressedLanes = new Set<number>();
  const makeFrame = () => ({
    timeMs: 5000,
    scroll,
    notes,
    heldNote: () => null,
    keyDown: (l: number) => pressedLanes.has(l),
    barTimes,
    fever: { active: false, multiplier: 1, remaining: 0 },
    post: { state: null, washColor: [0.22, 0.89, 1] as const, moving: false },
  });

  // ── 0) Baseline idle frame (zero active hits/beams) ──
  tr.render(makeFrame(), 1000);
  tr.render(makeFrame(), 1016);
  const idle = compositeCanvas(canvas);
  const { judgeY, leftX, rightX } = findJudgeLineGeometry(idle.pixels);
  const laneW = (rightX - leftX) / 4;
  const laneX = (l: number) => leftX + (l + 0.5) * laneW;

  // ── 1) Judgement-Grade Visual Differentiation: MAX 100% / MAX 90% / GOOD / MISS ──
  const sampleGrade = (grade: HitGrade, color: number, t0: number): GradeSampleMetrics => {
    tr.reset();
    pressedLanes = new Set();
    tr.render(makeFrame(), t0 - 16);
    const beforeSparks = tr.vfxStats.emittedSparks;
    if (grade === 'miss') tr.missEffect(1, t0);
    else tr.hitEffect(1, color, t0, grade);

    // Sample peak visual impact at +56ms (sparks arcing in 3D space, pillar risen, optical blade gleaming)
    tr.render(makeFrame(), t0 + 18);
    tr.render(makeFrame(), t0 + 56);
    const snap = compositeCanvas(canvas);
    const st = tr.vfxStats;

    const lx1 = laneX(1);
    const impact = lumDeltaMean(snap.pixels, idle.pixels, lx1 - laneW * 0.45, judgeY - 28, lx1 + laneW * 0.45, judgeY + 24);
    // Vertical 3D light pillar zone strictly ABOVE judge line (55..185 px above judgeY)
    const pillar = lumDeltaMean(snap.pixels, idle.pixels, lx1 - laneW * 0.38, judgeY - 185, lx1 + laneW * 0.38, judgeY - 55);
    // Razor-thin horizontal anamorphic flare blade extending across neighboring lanes 2..3
    const lxBlade = laneX(2) + laneW * 0.75;
    const flareSpan = lumDeltaMean(snap.pixels, idle.pixels, lxBlade - laneW * 0.35, judgeY - 6, lxBlade + laneW * 0.35, judgeY + 6);

    return {
      impactLift: impact.lum,
      pillarLift: pillar.lum,
      flareSpanLift: flareSpan.lum,
      deltaR: impact.r,
      deltaG: impact.g,
      deltaB: impact.b,
      emittedSparks: st.emittedSparks - beforeSparks,
      activeShockwaves: st.activeShockwaves,
      activePillars: st.activePillars,
      activeFlares: st.activeFlares,
      png: snap.png,
    };
  };

  const max100 = sampleGrade('max100', GRADE_COLORS['g-max'] ?? 0x37e2ff, 2000);
  const max90 = sampleGrade('max90', GRADE_COLORS['g-high'] ?? 0x4dff9b, 3000);
  const good = sampleGrade('good', GRADE_COLORS['g-mid'] ?? 0xffd633, 4000);
  const miss = sampleGrade('miss', GRADE_COLORS['g-break'] ?? 0xff2848, 5000);

  // Measure single-lane hit spillover onto lane 2 gap (for chord amplification comparison)
  tr.reset();
  tr.render(makeFrame(), 5984);
  tr.hitEffect(0, 0x37e2ff, 6000, 'max100');
  tr.render(makeFrame(), 6044);
  const singleSnap = compositeCanvas(canvas);
  const singleLaneGapLift = lumDeltaMean(
    singleSnap.pixels,
    idle.pixels,
    laneX(2) - laneW * 0.35,
    judgeY - 16,
    laneX(2) + laneW * 0.35,
    judgeY + 16,
  ).lum;

  // ── 2) 3-Lane Simultaneous Chord Amplification + Note Readability Above Judge Line ──
  tr.reset();
  pressedLanes = new Set([0, 1, 3]);
  tr.render(makeFrame(), 6984);
  tr.hitEffect(0, 0x37e2ff, 7000, 'max100');
  tr.hitEffect(1, 0x37e2ff, 7004, 'max100');
  tr.hitEffect(3, 0x37e2ff, 7008, 'max100');
  tr.render(makeFrame(), 7024);
  tr.render(makeFrame(), 7058);
  const chordSnap = compositeCanvas(canvas);
  const chordStats = tr.vfxStats;
  const gapLaneLift = lumDeltaMean(
    chordSnap.pixels,
    idle.pixels,
    laneX(2) - laneW * 0.35,
    judgeY - 16,
    laneX(2) + laneW * 0.35,
    judgeY + 16,
  ).lum;

  // Find the bright falling note in lane 2 (85ms ahead, sitting above judgeY) and check contrast vs lane floor directly above it
  const l2x = laneX(2);
  let notePeakLum = 0;
  let notePeakY = judgeY - 70;
  for (let y = judgeY - 130; y <= judgeY - 35; y++) {
    const l = lumAt(chordSnap.pixels, l2x, y);
    if (l > notePeakLum) {
      notePeakLum = l;
      notePeakY = y;
    }
  }
  const floorAboveNoteLum = lumAt(chordSnap.pixels, l2x, notePeakY - 26);
  const noteContrastAboveJudge = notePeakLum - floorAboveNoteLum;

  // ── 3) 1,024+ GPU Instanced Spark Ring-Buffer Wrap Stress Test ──
  tr.reset();
  pressedLanes = new Set();
  const stressBase = tr.vfxStats.emittedSparks;
  for (let i = 0; i < 50; i++) {
    tr.hitEffect(i % 4, 0x37e2ff, 8000 + i * 10, 'max100');
  }
  tr.render(makeFrame(), 8520);
  const sparkStress = {
    capacity: SPARK_CAPACITY,
    emittedTotal: tr.vfxStats.emittedSparks - stressBase,
    activeAfterBurst: tr.vfxStats.activeSparks,
  };

  // ── 4) Multi-Layer GLSL Shader Key Beams + SUDDEN+ World-Z Clipping ──
  tr.reset();
  pressedLanes = new Set([0, 2]);
  tr.render(makeFrame(), 10000);
  tr.render(makeFrame(), 10040);
  tr.render(makeFrame(), 10080);
  tr.render(makeFrame(), 10120);
  const beamSnap = compositeCanvas(canvas);
  const pressedLift = lumDeltaMean(
    beamSnap.pixels,
    idle.pixels,
    laneX(0) - laneW * 0.25,
    judgeY - 200,
    laneX(0) + laneW * 0.25,
    judgeY - 40,
  ).lum;
  const unpressedDiff = Math.abs(
    lumDeltaMean(beamSnap.pixels, idle.pixels, laneX(1) - laneW * 0.25, judgeY - 200, laneX(1) + laneW * 0.25, judgeY - 40).lum,
  );

  // Enable SUDDEN+ 55% and confirm upper beam region is cleanly clipped out by uClipFarZ
  tr.setCovers({ sudden: 0.55, hidden: 0, lift: 0 });
  tr.render(makeFrame(), 10160);
  const suddenBeamSnap = compositeCanvas(canvas);
  tr.reset();
  pressedLanes = new Set();
  tr.render(makeFrame(), 10200);
  const suddenIdleSnap = compositeCanvas(canvas);
  const underSuddenLift = Math.abs(
    lumDeltaMean(
      suddenBeamSnap.pixels,
      suddenIdleSnap.pixels,
      laneX(0) - laneW * 0.2,
      140,
      laneX(0) + laneW * 0.2,
      230,
    ).lum,
  );
  tr.setCovers({ sudden: 0, hidden: 0, lift: 0 });

  // ── 5) Judge-Line Localized Plasma Ripple Wave Propagation & 0px Vertical Shift ──
  tr.reset();
  pressedLanes = new Set();
  tr.render(makeFrame(), 11984);
  const idleCentroid = judgeVerticalCentroid(idle.pixels, laneX(2), judgeY);
  tr.hitEffect(0, 0x37e2ff, 12000, 'max100');
  // At +220ms: the horizontal flare (210ms) has finished, while the plasma ripple (420ms, 1.95 widths/s) sweeps cleanly across lane 2!
  tr.render(makeFrame(), 12100);
  tr.render(makeFrame(), 12220);
  const rippleSnap = compositeCanvas(canvas);
  const rippleRemoteLift = lumDeltaMean(
    rippleSnap.pixels,
    idle.pixels,
    laneX(2) - laneW * 0.35,
    judgeY - 12,
    laneX(2) + laneW * 0.35,
    judgeY + 12,
  ).lum;
  const rippleCentroid = judgeVerticalCentroid(rippleSnap.pixels, laneX(2), judgeY);
  const judgeLineVerticalShiftPx = Math.abs(rippleCentroid - idleCentroid);
  const activeRipples = tr.vfxStats.activeRipples;

  tr.dispose();

  // ── 6) Safety: hitEffectSize='off' emits nothing & reducedFlash attenuates peak impact ──
  const offCtx = makeRenderer({ hitEffectSize: 'off' });
  offCtx.tr.render(makeFrame(), 1000);
  offCtx.tr.render(makeFrame(), 1016);
  const offIdle = compositeCanvas(offCtx.canvas);
  offCtx.tr.hitEffect(1, 0x37e2ff, 2000, 'max100');
  offCtx.tr.render(makeFrame(), 2044);
  const offAfter = compositeCanvas(offCtx.canvas);
  let offMaxPixelDiff = 0;
  for (let i = 0; i < offIdle.pixels.length; i += 4) {
    const d = Math.max(
      Math.abs(offAfter.pixels[i] - offIdle.pixels[i]),
      Math.abs(offAfter.pixels[i + 1] - offIdle.pixels[i + 1]),
      Math.abs(offAfter.pixels[i + 2] - offIdle.pixels[i + 2]),
    );
    if (d > offMaxPixelDiff) offMaxPixelDiff = d;
  }
  const offStats = offCtx.tr.vfxStats;
  offCtx.tr.dispose();

  const rfCtx = makeRenderer({ reducedFlash: true });
  rfCtx.tr.render(makeFrame(), 1000);
  rfCtx.tr.render(makeFrame(), 1016);
  const rfIdle = compositeCanvas(rfCtx.canvas);
  rfCtx.tr.hitEffect(1, 0x37e2ff, 2000, 'max100');
  rfCtx.tr.render(makeFrame(), 2016);
  rfCtx.tr.render(makeFrame(), 2044);
  const rfAfter = compositeCanvas(rfCtx.canvas);
  const reducedImpactLift = lumDeltaMean(
    rfAfter.pixels,
    rfIdle.pixels,
    laneX(1) - laneW * 0.45,
    judgeY - 28,
    laneX(1) + laneW * 0.45,
    judgeY + 24,
  ).lum;
  rfCtx.tr.dispose();

  return {
    judgeY,
    trackLeftX: leftX,
    trackRightX: rightX,
    vfxAssetsLoaded,
    max100,
    max90,
    good,
    miss,
    chord: {
      lastChordCount: chordStats.lastChordCount,
      activeFlares: chordStats.activeFlares,
      gapLaneLift,
      singleLaneGapLift,
      noteContrastAboveJudge,
      png: chordSnap.png,
    },
    sparkStress,
    keyBeam: {
      pressedLift,
      unpressedDiff,
      underSuddenLift,
      png: beamSnap.png,
    },
    judgeRipple: {
      remoteLaneLift: rippleRemoteLift,
      judgeLineVerticalShiftPx,
      activeRipples,
    },
    safety: {
      offEmittedSparks: offStats.emittedSparks,
      offActiveEffects: offStats.activeShockwaves + offStats.activePillars + offStats.activeFlares + offStats.rippleCount,
      offMaxPixelDiff,
      reducedImpactLift,
    },
  };
}
