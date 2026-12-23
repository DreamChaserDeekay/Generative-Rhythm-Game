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
import type { VfxTextureSet } from '../src/render/vfxTextures';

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
  isolatedHit: { empty: number; opposite: number; same: number };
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
    reducedActivePillars: number;
    reducedActiveFlares: number;
  };
}

export interface SameLaneContrastRow {
  keys: string;
  ahead: number;
  after: number;
  ratio: number;
  bareRatio: number;
  lowerRatio: number;
  lowerBare: number;
}

export interface WcagFlashWindowRow {
  label: string;
  after: number;
  total: number;
  win341: number;
  win427: number;
}

export interface CoverHitPreserveRow {
  hidden: number;
  sudden: number;
  after: number;
  lifted: number;
  liftedBelow: number;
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

const VFX_KEYS = ['noise', 'flow', 'ring', 'flare'] as const;
let vfxImages: Record<(typeof VFX_KEYS)[number], HTMLImageElement> | null = null;

/**
 * Decodes the four VFX webps once, for the synchronous probes below: a renderer starts on its painted
 * fallbacks and takes the webps when they load (vfxTextures.ts upgrade()), which a synchronous probe
 * never waits for, so without this it would measure the fallbacks rather than what a play shows.
 */
export async function loadVfxImages(): Promise<boolean> {
  try {
    const entries = await Promise.all(
      VFX_KEYS.map(
        (key) =>
          new Promise<[(typeof VFX_KEYS)[number], HTMLImageElement]>((res, rej) => {
            const img = new Image();
            img.onload = () => res([key, img]);
            img.onerror = () => rej(new Error(`failed vfx_${key}.webp`));
            img.src = `/vfx/vfx_${key}.webp`;
          }),
      ),
    );
    vfxImages = Object.fromEntries(entries) as Record<(typeof VFX_KEYS)[number], HTMLImageElement>;
    return true;
  } catch {
    vfxImages = null;
    return false;
  }
}

/** Hands a new renderer the decoded webps the way upgrade() does once they load (dispose, picture, upload). */
function useVfxImages(tr: TrackRenderer): void {
  if (!vfxImages) throw new Error('loadVfxImages() first: the probe would measure the painted fallbacks');
  const set = (tr as unknown as { vfxTextures: VfxTextureSet }).vfxTextures;
  for (const key of VFX_KEYS) {
    set[key].dispose();
    set[key].image = vfxImages[key];
    set[key].needsUpdate = true;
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

  // Measure the same strike against its own pre-hit image. A lone head three lanes away
  // must not steal its impact, while the same-lane head must still get protection.
  const isolatedLift = (pending: number | null) => {
    tr.reset();
    const frame = { ...makeFrame(), notes: pending === null ? [] : [mk(0, pending, 5070)] };
    tr.render(frame, 1100);
    const before = compositeCanvas(canvas).pixels;
    tr.hitEffect(0, 0x37e2ff, 1116, 'max100');
    tr.render(frame, 1134);
    tr.render(frame, 1172);
    return lumDeltaMean(compositeCanvas(canvas).pixels, before, laneX(0) - laneW * 0.45, judgeY - 28,
      laneX(0) + laneW * 0.45, judgeY + 24).lum;
  };
  const isolatedHit = { empty: isolatedLift(null), opposite: isolatedLift(3), same: isolatedLift(0) };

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
    // Vertical 3D light pillar zone strictly ABOVE judge line (36..140 px above judgeY)
    const pillar = lumDeltaMean(snap.pixels, idle.pixels, lx1 - laneW * 0.44, judgeY - 140, lx1 + laneW * 0.44, judgeY - 36);
    // Track-clamped razor-thin horizontal anamorphic flare blade extending across neighboring lane 2
    const lxBlade = laneX(2) + laneW * 0.45;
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
  const rfStats = rfCtx.tr.vfxStats;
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
    isolatedHit,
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
      reducedActivePillars: rfStats.activePillars,
      reducedActiveFlares: rfStats.activeFlares,
    },
  };
}

const srgbToLin = (v: number): number => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

const relLumAt = (buf: Uint8ClampedArray, idx: number): number =>
  0.2126 * srgbToLin(buf[idx]) + 0.7152 * srgbToLin(buf[idx + 1]) + 0.0722 * srgbToLin(buf[idx + 2]);

function drawBlackComposite(src: HTMLCanvasElement): Uint8ClampedArray {
  const out = drawingCanvas();
  out.width = W;
  out.height = H;
  const g = context2d(out);
  g.fillStyle = '#000';
  g.fillRect(0, 0, W, H);
  g.drawImage(src, 0, 0, W, H);
  return g.getImageData(0, 0, W, H).data;
}

/**
 * How much a held key lights its lane between the judge line and the next note in it (0-255, mean over the lane),
 * at the speed of a fast player, for a white and a blue lane of 6K: without a note coming, and with one 110 ms away.
 */
export function runHeldBeamProbe(reducedFlash = false): { lane: number; ahead: number | null; lift: number }[] {
  const mode = keyModes['6K'];
  const timing = { offsetMs: 0, tempoMap: [{ beat: 0, bpm: 120 }], meter: [{ measure: 0, beatsPerMeasure: 4 }] };
  const scroll = new ScrollModel({ trackLength: cameraConfig.trackLength, visibleMs: 600, lift: 0, mode: 'time', timing, rate: 1, durationMs: 20_000 });
  const render = (lane: number, ahead: number | null, down: boolean): Uint8ClampedArray => {
    const canvas = drawingCanvas();
    canvas.width = W;
    canvas.height = H;
    const tr = new TrackRenderer(canvas, {
      mode, camera: cameraConfig.presets.SDVX, trackWidth: cameraConfig.trackWidth, trackLength: cameraConfig.trackLength,
      reducedFlash, still: false, fxQuality: 'high', forcePostFx: true, covers: { sudden: 0, hidden: 0, lift: 0 },
      skin: BASE_SKIN, barLines: false, keyBeamLength: 1, hitEffectSize: 'normal', sideNotes: 'half', laneColors: laneColorsFor(BASE_SKIN, mode),
    });
    tr.resize(W, H);
    useVfxImages(tr);
    const notes: SessionNote[] = ahead === null ? [] : [{ index: 0, lane, t: 5000 + ahead, type: 'tap', endT: 5000 + ahead, ticks: [], nextTick: 0, headDone: false, tailDone: false, broken: false }];
    const frame = {
      timeMs: 5000, scroll, notes, heldNote: () => null, keyDown: (l: number) => down && l === lane, barTimes: [],
      fever: { active: false, multiplier: 1, remaining: 0 }, post: { state: null, washColor: [0.22, 0.89, 1] as const, moving: false },
    };
    tr.render({ ...frame, keyDown: () => false }, 1000);
    if (down) tr.keyPress(lane, 1000);
    for (const t of [1016, 1033, 1050]) tr.render(frame, t);
    const px = drawBlackComposite(canvas);
    tr.dispose();
    return px;
  };
  // the middle half of the lane, from a little over the judge line's glow to well short of the note
  const [y0, y1] = [420, 480];
  return [2, 1].flatMap((lane) =>
    [null, 110].map((ahead) => {
      const [on, off] = [render(lane, ahead, true), render(lane, ahead, false)];
      let sum = 0;
      let n = 0;
      for (let y = y0; y <= y1; y++) {
        // lane edges on the 1280x720 SDVX track run straight between these two rows
        const half = 224 + ((y - 333) / (517 - 333)) * (297 - 224);
        const width = (2 * half) / 6;
        const x = W / 2 - half + (lane + 0.5) * width;
        for (let i = Math.round(x - width / 4); i <= x + width / 4; i++) {
          sum += lumAt(on, i, y) - lumAt(off, i, y);
          n++;
        }
      }
      return { lane, ahead, lift: Math.round((sum / n) * 10) / 10 };
    }),
  );
}

/**
 * Compare both edges of the same blue note 40/60/90 ms ahead of the line.
 * The idle-key reference takes three impact ages. Stacked inputs use 60 ms after a hit or release.
 */
export function runSameLaneContrastProbe(keyMode: '4K' | '6K+FX' = '4K', action: 'unpressed' | 'held' | 'release' = 'unpressed', visibleMs = 1250): SameLaneContrastRow[] {
  const held = action === 'held';
  const stacked = action !== 'unpressed';
  const mode = keyModes[keyMode];
  const lane = keyMode === '4K' ? 1 : 2;
  const timing = { offsetMs: 0, tempoMap: [{ beat: 0, bpm: 120 }], meter: [{ measure: 0, beatsPerMeasure: 4 }] };
  const tempo = new TempoMap(timing);
  const scroll = new ScrollModel({
    trackLength: cameraConfig.trackLength,
    visibleMs,
    lift: 0,
    mode: 'time',
    timing,
    rate: 1,
    durationMs: 20_000,
  });
  const barTimes = tempo.barLines(20_000);

  const renderCase = (hitLanes: number[], noteAhead: number | null, after: number): Uint8ClampedArray => {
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
    useVfxImages(tr);
    const notes: SessionNote[] =
      noteAhead === null
        ? []
        : [{ index: 0, lane, t: 5000 + noteAhead, type: 'tap', endT: 5000 + noteAhead, ticks: [], nextTick: 0, headDone: false, tailDone: false, broken: false }];
    const frame = {
      timeMs: 5000,
      scroll,
      notes,
      heldNote: () => null,
      keyDown: () => false,
      barTimes,
      fever: { active: false, multiplier: 1, remaining: 0 },
      post: { state: null, washColor: [0.22, 0.89, 1] as const, moving: false },
    };
    if (action === 'release' && hitLanes.length) {
      // Warm the actual hold body, key beam and tick FX. Release all tails, then sample the
      // following tap at the same song position as its bare reference.
      const holds: SessionNote[] = hitLanes.map((l, index) => ({
        index, lane: l, t: 4200, endT: 5000 - after, type: 'hold', ticks: [], nextTick: 0,
        headDone: true, tailDone: false, broken: false,
      }));
      const down = (l: number) => hitLanes.includes(l);
      const before = holds.concat(notes.map(n => ({ ...n, index: holds.length })));
      for (const l of hitLanes) tr.holdTick(l, 968);
      for (const t of [968, 984]) tr.render({ ...frame, timeMs: 5000 - after + t - 1000, notes: before,
        heldNote: l => down(l) ? hitLanes.indexOf(l) : null, keyDown: down }, t);
      for (const l of hitLanes) tr.releaseEffect(l, 1000);
    } else {
      tr.render(frame, 1000);
      for (const l of hitLanes) {
        if (held) tr.keyPress(l, 1000);
        tr.hitEffect(l, 0x7cf7ff, 1000, 'max100', held);
      }
    }
    const pressedFrame = { ...frame, keyDown: (l: number) => held && hitLanes.includes(l) };
    for (let t = 1016; t < 1000 + after; t += 16) {
      if (action === 'release') pressedFrame.timeMs = 5000 - after + t - 1000;
      tr.render(pressedFrame, t);
    }
    pressedFrame.timeMs = 5000;
    tr.render(pressedFrame, 1000 + after);
    const px = drawBlackComposite(canvas);
    tr.dispose();
    return px;
  };

  const meanLin = (b: Uint8ClampedArray, x0: number, x1: number, y0: number, y1: number): number => {
    let s = 0;
    let k = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        s += relLumAt(b, (y * W + x) * 4);
        k++;
      }
    }
    return s / Math.max(1, k);
  };

  const out: SameLaneContrastRow[] = [];
  const empty = renderCase([], null, 60);
  for (const ahead of [40, 60, 90]) {
    const bare = renderCase([], ahead, 60);
    let [top, bottom, left, right] = [H, 0, W, 0];
    for (let y = 150; y < 515; y++) {
      for (let x = 400; x < 760; x++) {
        if (Math.abs(lumAt(bare, x, y) - lumAt(empty, x, y)) > 30) {
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
          left = Math.min(left, x);
          right = Math.max(right, x);
        }
      }
    }
    if (right - left < 8 || top > bottom) throw new Error(`No visible note for ${keyMode} at ${ahead} ms`);
    const [fy0, fy1] = [Math.max(0, top - 12), top - 4];
    const bn = meanLin(bare, left + 3, right - 3, top, bottom);
    const bf = meanLin(bare, left + 3, right - 3, fy0, fy1);
    const wcag = (a: number, b: number) => Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 10) / 10;
    const bareRatio = wcag(bn, bf);
    const below = (px: Uint8ClampedArray) => meanLin(px, left + 3, right - 3, bottom + 4, bottom + 12);
    const lowerBare = wcag(bn, below(bare));

    const groups = keyMode === '4K' ? [[1], [1, 2], [0, 1, 2, 3]] : [[2], [0, 2], [0, 2, 5, 7]];
    for (const [idx, lanes] of groups.entries()) {
      const after = stacked ? 60 : [60, 100, 160][idx];
      const hit = renderCase(stacked ? lanes : [lane], ahead, after);
      const n = meanLin(hit, left + 3, right - 3, top, bottom);
      const f = meanLin(hit, left + 3, right - 3, fy0, fy1);
      out.push({ keys: stacked ? lanes.join('+') : 'unpressed', ahead, after, ratio: wcag(n, f), bareRatio,
        lowerRatio: wcag(n, below(hit)), lowerBare });
    }
  }
  return out;
}

/**
 * Verifies WCAG 2.3.1 10-degree field general flash area (`341x256` & `427x240` sliding windows via integral image)
 * in `reducedFlash: true` mode for both single hits and 4-lane chords across `after = 30/60/100/160ms`, and for a
 * 4-lane chord whose keys stay down with nothing else coming, when their beams show whole.
 */
export function runWcagFlashWindowProbe(): WcagFlashWindowRow[] {
  const mode = keyModes['4K'];
  const timing = { offsetMs: 0, tempoMap: [{ beat: 0, bpm: 120 }], meter: [{ measure: 0, beatsPerMeasure: 4 }] };
  const tempo = new TempoMap(timing);
  const scroll = new ScrollModel({
    trackLength: cameraConfig.trackLength,
    visibleMs: 1250,
    lift: 0,
    mode: 'time',
    timing,
    rate: 1,
    durationMs: 20_000,
  });
  const barTimes = tempo.barLines(20_000);

  const renderRf = (lanes: number[], after: number, held = false): Uint8ClampedArray => {
    const canvas = drawingCanvas();
    canvas.width = W;
    canvas.height = H;
    const tr = new TrackRenderer(canvas, {
      mode,
      camera: cameraConfig.presets.SDVX,
      trackWidth: cameraConfig.trackWidth,
      trackLength: cameraConfig.trackLength,
      reducedFlash: true,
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
    useVfxImages(tr);
    const frame = {
      timeMs: 5000,
      scroll,
      notes: [] as SessionNote[],
      heldNote: () => null,
      keyDown: (l: number) => held && lanes.includes(l),
      barTimes,
      fever: { active: false, multiplier: 1, remaining: 0 },
      post: { state: null, washColor: [0.22, 0.89, 1] as const, moving: false },
    };
    tr.render({ ...frame, keyDown: () => false }, 1000);
    for (const l of lanes) {
      if (held) tr.keyPress(l, 1000);
      tr.hitEffect(l, 0x7cf7ff, 1000, 'max100', held);
    }
    for (let t = 1016; t < 1000 + after; t += 16) tr.render(frame, t);
    tr.render(frame, 1000 + after);
    const px = drawBlackComposite(canvas);
    tr.dispose();
    return px;
  };

  const out: WcagFlashWindowRow[] = [];
  const base = renderRf([], 30);
  for (const [label, lanes, held] of [
    ['single rf', [0], false],
    ['chord4 rf', [0, 1, 2, 3], false],
    ['chord4 rf held', [0, 1, 2, 3], true],
  ] as const) {
    for (const after of [30, 60, 100, 160]) {
      const hit = renderRf([...lanes], after, held);
      const S = new Int32Array((W + 1) * (H + 1));
      let total = 0;
      for (let y = 0; y < H; y++) {
        let row = 0;
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4;
          const a = relLumAt(base, i);
          const b = relLumAt(hit, i);
          const f = b - a >= 0.1 && Math.min(a, b) < 0.8 ? 1 : 0;
          total += f;
          row += f;
          S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + row;
        }
      }
      const maxWin = (ww: number, wh: number): number => {
        let m = 0;
        for (let y = 0; y + wh <= H; y += 4) {
          for (let x = 0; x + ww <= W; x += 4) {
            const v = S[(y + wh) * (W + 1) + x + ww] - S[y * (W + 1) + x + ww] - S[(y + wh) * (W + 1) + x] + S[y * (W + 1) + x];
            if (v > m) m = v;
          }
        }
        return m;
      };
      out.push({ label, after, total, win341: maxWin(341, 256), win427: maxWin(427, 240) });
    }
  }
  return out;
}

/**
 * Verifies that enabling HIDDEN+ / SUDDEN+ lane covers preserves 3D hit VFX around & below the judge line
 * (`y >= 486`, >= 95% of uncovered lifted pixels) while naturally occluding only the covered track portion.
 */
export function runCoverHitPreserveProbe(): CoverHitPreserveRow[] {
  const mode = keyModes['4K'];
  const timing = { offsetMs: 0, tempoMap: [{ beat: 0, bpm: 120 }], meter: [{ measure: 0, beatsPerMeasure: 4 }] };
  const tempo = new TempoMap(timing);
  const scroll = new ScrollModel({
    trackLength: cameraConfig.trackLength,
    visibleMs: 1250,
    lift: 0,
    mode: 'time',
    timing,
    rate: 1,
    durationMs: 20_000,
  });
  const barTimes = tempo.barLines(20_000);

  const renderCovered = (hidden: number, sudden: number, hit: boolean, after: number): Uint8ClampedArray => {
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
      covers: { sudden, hidden, lift: 0 },
      skin: BASE_SKIN,
      barLines: false,
      keyBeamLength: 1,
      hitEffectSize: 'normal',
      sideNotes: 'half',
      laneColors: laneColorsFor(BASE_SKIN, mode),
    });
    tr.resize(W, H);
    useVfxImages(tr);
    const frame = {
      timeMs: 5000,
      scroll,
      notes: [] as SessionNote[],
      heldNote: () => null,
      keyDown: () => false,
      barTimes,
      fever: { active: false, multiplier: 1, remaining: 0 },
      post: { state: null, washColor: [0.22, 0.89, 1] as const, moving: false },
    };
    tr.render(frame, 1000);
    if (hit) tr.hitEffect(1, 0x7cf7ff, 1000, 'max100');
    for (let t = 1016; t < 1000 + after; t += 16) tr.render(frame, t);
    tr.render(frame, 1000 + after);
    const px = drawBlackComposite(canvas);
    tr.dispose();
    return px;
  };

  const out: CoverHitPreserveRow[] = [];
  for (const [hidden, sudden] of [
    [0, 0],
    [0.2, 0],
    [0, 0.3],
  ] as const) {
    for (const after of [40, 100]) {
      const base = renderCovered(hidden, sudden, false, after);
      const hitPx = renderCovered(hidden, sudden, true, after);
      let lifted = 0;
      let liftedBelow = 0;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          if (lumAt(hitPx, x, y) - lumAt(base, x, y) > 12) {
            lifted++;
            if (y >= 486) liftedBelow++;
          }
        }
      }
      out.push({ hidden, sudden, after, lifted, liftedBelow });
    }
  }
  return out;
}
