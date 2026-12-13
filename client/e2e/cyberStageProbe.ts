import { EQ_BAR_COUNT, restAudioReactorFrame, type AudioReactorFrame } from '../src/audio/audioReactor';
import { cameraConfig, keyModes } from '../src/engine/config';
import { ScrollModel } from '../src/engine/scroll';
import type { SessionNote } from '../src/engine/session';
import { TempoMap } from '../src/engine/tempo';
import { context2d, drawingCanvas } from '../src/render/paintCanvas';
import { BASE_SKIN, laneColorsFor } from '../src/render/skins';
import { TrackRenderer } from '../src/render/TrackRenderer';
import type { VfxTextureSet } from '../src/render/vfxTextures';
import { restStageDirective, type StageDirective } from '../src/stage/aiDirector';
import { restState, type StageState } from '../src/stage/sample';

export interface CyberStageProbeResult {
  idleActive: boolean;
  idleMaxDiff: number;
  roundtripMaxDiff: number;
  backdropOffActive: boolean;
  backdropOffMaxDiff: number;
  stageOffGameplayActive: boolean;
  stageOffEndingActive: boolean;
  quietFlankLum: number;
  loudFlankLum: number;
  loudLeftFlankLift: number;
  loudRightFlankLift: number;
  quietEqMean: number;
  loudEqMean: number;
  buildWarpIntensity: number;
  buildSlipstreamIntensity: number;
  outerLaneNoteContrast: number;
  innerLaneNoteContrast: number;
  bareOuterNoteContrast: number;
  bareInnerNoteContrast: number;
  bareFeverOuterNoteContrast: number;
  bareFeverInnerNoteContrast: number;
  peakNoFeverOuterNoteContrast: number;
  peakNoFeverInnerNoteContrast: number;
  reducedWarpIntensity: number;
  reducedSlipstreamIntensity: number;
  peakSlipstreamIntensity: number;
  stillWarpIntensity: number;
  stillFlankChangedPx: number;
  bareFlankChangedPx: number;
  groovePng: string;
  peakPng: string;
  buildWarpPng: string;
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

const srgbToLin = (v: number): number => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

const relLumAt = (buf: Uint8ClampedArray, idx: number): number =>
  0.2126 * srgbToLin(buf[idx]) + 0.7152 * srgbToLin(buf[idx + 1]) + 0.0722 * srgbToLin(buf[idx + 2]);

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

function noteContrastInBand(
  stagePx: Uint8ClampedArray,
  noteBarePx: Uint8ClampedArray,
  emptyPx: Uint8ClampedArray,
  xMin: number,
  xMax: number,
): { stageRatio: number; bareRatio: number } {
  // Search lower-mid highway (y 250..460) to isolate the single nearest oncoming note in this lane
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

function makeAudio(level: number, onset = 0): AudioReactorFrame {
  const a = restAudioReactorFrame();
  a.subBass = level;
  a.bass = level;
  a.mid = level * 0.92;
  a.high = level * 0.95;
  a.onset = onset;
  a.energy = level;
  for (let i = 0; i < EQ_BAR_COUNT; i++) {
    a.bars[i] = Math.min(1, level * (0.85 + 0.15 * Math.sin(i * 0.9 + 0.5)));
  }
  return a;
}

/**
 * Full GPU pixel & readability verification harness for Phase 3 Outer-Track 3D Cyber Stage & 3D Warp Beams.
 */
export async function runCyberStageProbe(): Promise<CyberStageProbeResult> {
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
    mk(4, 0, 5660, 'tap'),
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
    tr.resize(W, H);
    attachVfx(tr);
    return { canvas, tr };
  };

  const renderState = (
    tr: TrackRenderer,
    canvas: HTMLCanvasElement,
    stage: StageState | null,
    audio: AudioReactorFrame | null,
    directive: StageDirective | null,
    useNotes: SessionNote[],
    feverActive = false,
    stageArena = stage !== null,
    stageSpeed = 1.25,
    stageFxEnabled = stage !== null,
    ending: { kind: 'none' | 'clear' | 'hard' | 'maxcombo' | 'perfect' | 'failed' | 'crashed'; elapsedMs: number } | null = null,
  ) => {
    const frame = {
      timeMs: 5000,
      scroll,
      notes: useNotes,
      heldNote: () => null,
      keyDown: () => false,
      barTimes,
      fever: { active: feverActive, multiplier: feverActive ? 4 : 1, remaining: feverActive ? 1 : 0 },
      ending,
      post: {
        state: stage,
        washColor: [0.22, 0.89, 1] as const,
        moving: true,
        audio,
        directive,
        stageArena,
        stageFxEnabled,
        stageSpeed,
      },
    };
    tr.render(frame, 2000);
    tr.render(frame, 2120);
    tr.render(frame, 2240);
    return { ...compositeDark(canvas), stats: tr.cyberStageStats, cinStats: tr.cinematicStats };
  };

  // ── 1) Idle / Stage-Off baseline (post.state = null -> cyberStage hidden, 0/255 diff) ──
  const main = makeRenderer();
  const emptyBare = renderState(main.tr, main.canvas, null, null, null, []);
  const noteBare = renderState(main.tr, main.canvas, null, null, null, notes);
  const noteBareFever = renderState(main.tr, main.canvas, null, null, null, notes, true);
  const idleActive = noteBare.stats.active;

  // Verify both outer flanks clear of the angled track deck stay pure dark background (#04060d) when stage is off
  let idleMaxDiff = 0;
  for (let y = 80; y <= 520; y += 4) {
    for (const [x0, x1] of [
      [40, 220],
      [1060, 1240],
    ] as const) {
      for (let x = x0; x <= x1; x += 4) {
        const i = (y * W + x) * 4;
        idleMaxDiff = Math.max(
          idleMaxDiff,
          Math.abs(noteBare.pixels[i] - 4),
          Math.abs(noteBare.pixels[i + 1] - 6),
          Math.abs(noteBare.pixels[i + 2] - 13),
        );
      }
    }
  }

  // ── 2) Groove / Quiet FFT baseline ──
  const grooveStage = restState();
  grooveStage.glow = 0.45;
  grooveStage.pulse = 0.2;
  const grooveDir: StageDirective = {
    ...restStageDirective(),
    architecture: 'cyber-cathedral',
    laserPattern: 'sweep',
    spotlightMood: 'ambient',
    laserIntensity: 0.35,
    warpIntensity: 0.08,
  };
  const quiet = renderState(main.tr, main.canvas, grooveStage, makeAudio(0.06, 0), grooveDir, notes, false);

  // ── 3) Peak + Loud 4-Band FFT + FEVER + 3D Warp Beams ──
  const peakStage = restState();
  peakStage.glow = 1.0;
  peakStage.pulse = 0.9;
  peakStage.fever = 1.0;
  peakStage.burstLight = 0.75;
  peakStage.lines = 0.65;
  const peakDir: StageDirective = {
    ...restStageDirective(),
    architecture: 'cyber-cathedral',
    laserPattern: 'cross',
    spotlightMood: 'rave',
    laserIntensity: 0.95,
    warpIntensity: 0.85,
    primaryHex: 0x37e2ff,
    secondaryHex: 0x8b5cff,
    accentHex: 0xff3ca6,
  };
  const loud = renderState(main.tr, main.canvas, peakStage, makeAudio(0.95, 0.9), peakDir, notes, true);
  const loudNoFever = renderState(main.tr, main.canvas, peakStage, makeAudio(0.95, 0.9), peakDir, notes, false);

  // Measure outer flanks (left: x 40..360, right: x 920..1240, y 60..600)
  const quietFlankLum =
    (meanLumBox(quiet.pixels, 40, 60, 360, 600) + meanLumBox(quiet.pixels, 920, 60, 1240, 600)) * 0.5;
  const loudLeft = meanLumBox(loud.pixels, 40, 60, 360, 600);
  const loudRight = meanLumBox(loud.pixels, 920, 60, 1240, 600);
  const bareLeft = meanLumBox(noteBare.pixels, 40, 60, 360, 600);
  const bareRight = meanLumBox(noteBare.pixels, 920, 60, 1240, 600);
  const loudFlankLum = (loudLeft + loudRight) * 0.5;

  // Check oncoming note WCAG contrast on BOTH outer lane 0 (next to rail underglow) AND inner lane 1:
  // compare CyberStage ON vs CyberStage OFF under identical FEVER settings (both FEVER=false and FEVER=true)
  const outerC = noteContrastInBand(loud.pixels, noteBare.pixels, emptyBare.pixels, 400, 535);
  const innerC = noteContrastInBand(loud.pixels, noteBare.pixels, emptyBare.pixels, 535, 640);
  const bareFeverOuterC = noteContrastInBand(noteBareFever.pixels, noteBare.pixels, emptyBare.pixels, 400, 535);
  const bareFeverInnerC = noteContrastInBand(noteBareFever.pixels, noteBare.pixels, emptyBare.pixels, 535, 640);
  const noFeverOuterC = noteContrastInBand(loudNoFever.pixels, noteBare.pixels, emptyBare.pixels, 400, 535);
  const noFeverInnerC = noteContrastInBand(loudNoFever.pixels, noteBare.pixels, emptyBare.pixels, 535, 640);

  // ── 4) Buildup: converging spotlights + strong 3D Warp Speed Beams (replacing 2D .stage-lines) ──
  const buildStage = restState();
  buildStage.glow = 0.75;
  buildStage.lines = 0.95;
  buildStage.speed = 1.6;
  const buildDir: StageDirective = {
    ...restStageDirective(),
    architecture: 'neon-tunnel',
    laserPattern: 'fan',
    spotlightMood: 'converge',
    laserIntensity: 0.65,
    warpIntensity: 0.95,
    primaryHex: 0x3ef2ff,
    secondaryHex: 0xff4fd8,
    accentHex: 0xffe066,
  };
  const build = renderState(main.tr, main.canvas, buildStage, makeAudio(0.65, 0.5), buildDir, notes, false, true, 1.5);

  // Full-screen 1280x720 roundtrip check: settle Phase 7B gear-light FFT smoother, then verify stage off restores exact bare frame (<= 1/255)
  for (let s = 0; s < 8; s++) renderState(main.tr, main.canvas, null, null, null, notes, false, false, 1.0, false, null);
  const afterOff = renderState(main.tr, main.canvas, null, null, null, notes, false, false, 1.0, false, null);
  let roundtripMaxDiff = 0;
  for (let i = 0; i < noteBare.pixels.length; i += 4) {
    roundtripMaxDiff = Math.max(
      roundtripMaxDiff,
      Math.abs(noteBare.pixels[i] - afterOff.pixels[i]),
      Math.abs(noteBare.pixels[i + 1] - afterOff.pixels[i + 1]),
      Math.abs(noteBare.pixels[i + 2] - afterOff.pixels[i + 2]),
    );
  }

  // Master stageArena=false (스테이지 배경 끔) hides 3D cyberStage completely even while StageState is non-null
  const backdropOff = renderState(main.tr, main.canvas, peakStage, makeAudio(0.95, 0.9), peakDir, notes, false, false, 1.25, true);
  const backdropOffActive = backdropOff.stats.active;
  let backdropOffMaxDiff = 0;
  for (let y = 80; y <= 520; y += 2) {
    for (const [x0, x1] of [
      [40, 220],
      [1060, 1240],
    ] as const) {
      for (let x = x0; x <= x1; x += 2) {
        const i = (y * W + x) * 4;
        backdropOffMaxDiff = Math.max(
          backdropOffMaxDiff,
          Math.abs(noteBare.pixels[i] - backdropOff.pixels[i]),
          Math.abs(noteBare.pixels[i + 1] - backdropOff.pixels[i + 1]),
          Math.abs(noteBare.pixels[i + 2] - backdropOff.pixels[i + 2]),
        );
      }
    }
  }
  // Master stageFx=off suppresses gameplay milestone/FEVER cinematics while preserving song-end cinematics
  main.tr.triggerComboMilestone(200, 2100);
  main.tr.triggerFeverShock(4, 2100);
  const stageOffGameplay = renderState(main.tr, main.canvas, null, null, null, notes, true, false, 1.0, false, null);
  const stageOffGameplayActive = stageOffGameplay.cinStats.active;
  const stageOffEnding = renderState(main.tr, main.canvas, null, null, null, notes, false, false, 1.0, false, { kind: 'perfect', elapsedMs: 360 });
  const stageOffEndingActive = stageOffEnding.cinStats.active && stageOffEnding.cinStats.endingKind === 'perfect';
  main.tr.dispose();

  // ── 5) reducedFlash & still safety ──
  const rfCtx = makeRenderer({ reducedFlash: true });
  const rfSnap = renderState(rfCtx.tr, rfCtx.canvas, peakStage, makeAudio(0.95, 0.9), peakDir, notes, true);
  rfCtx.tr.dispose();

  const stillCtx = makeRenderer({ still: true });
  const stillStageA = { ...peakStage, pulse: 0.9, lines: 0.95 };
  const stillStageB = { ...peakStage, pulse: 0.1, lines: 0.95 };
  const stillSnap = renderState(stillCtx.tr, stillCtx.canvas, stillStageA, makeAudio(0.95, 0.9), peakDir, notes, true);
  // Render a second frame 250ms later with contrasting beat pulse & FFT audio under `still` (prefers-reduced-motion)
  const stillFrameB = {
    timeMs: 5000,
    scroll,
    notes,
    heldNote: () => null,
    keyDown: () => false,
    barTimes,
    fever: { active: true, multiplier: 4, remaining: 1 },
    post: { state: stillStageB, washColor: [0.22, 0.89, 1] as const, moving: true, audio: makeAudio(0.15, 0), directive: peakDir },
  };
  stillCtx.tr.render(stillFrameB, 2490);
  const stillLater = compositeDark(stillCtx.canvas);
  // Compare against a bare (stage-off) 250ms interval under the same `still` renderer
  const bareA = renderState(stillCtx.tr, stillCtx.canvas, null, null, null, notes, true);
  stillCtx.tr.render(
    { ...stillFrameB, post: { state: null, washColor: [0.22, 0.89, 1] as const, moving: true, audio: null, directive: null } },
    2490,
  );
  const bareB = compositeDark(stillCtx.canvas);
  const countOuterChanged = (a: Uint8ClampedArray, b: Uint8ClampedArray): number => {
    let moved = 0;
    for (let y = 0; y < H; y++) {
      for (const [x0, x1] of [
        [0, 340],
        [940, W - 1],
      ] as const) {
        for (let x = x0; x <= x1; x++) {
          const i = (y * W + x) * 4;
          if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 6) moved++;
        }
      }
    }
    return moved;
  };
  const stillFlankChangedPx = countOuterChanged(stillSnap.pixels, stillLater.pixels);
  const bareFlankChangedPx = countOuterChanged(bareA.pixels, bareB.pixels);
  stillCtx.tr.dispose();

  return {
    idleActive,
    idleMaxDiff,
    roundtripMaxDiff,
    backdropOffActive,
    backdropOffMaxDiff,
    stageOffGameplayActive,
    stageOffEndingActive,
    quietFlankLum,
    loudFlankLum,
    loudLeftFlankLift: loudLeft - bareLeft,
    loudRightFlankLift: loudRight - bareRight,
    quietEqMean: quiet.stats.eqMean,
    loudEqMean: loud.stats.eqMean,
    buildWarpIntensity: build.stats.warpIntensity,
    buildSlipstreamIntensity: build.stats.slipstreamIntensity,
    outerLaneNoteContrast: outerC.stageRatio,
    innerLaneNoteContrast: innerC.stageRatio,
    bareOuterNoteContrast: outerC.bareRatio,
    bareInnerNoteContrast: innerC.bareRatio,
    bareFeverOuterNoteContrast: bareFeverOuterC.stageRatio,
    bareFeverInnerNoteContrast: bareFeverInnerC.stageRatio,
    peakNoFeverOuterNoteContrast: noFeverOuterC.stageRatio,
    peakNoFeverInnerNoteContrast: noFeverInnerC.stageRatio,
    reducedWarpIntensity: rfSnap.stats.warpIntensity,
    reducedSlipstreamIntensity: rfSnap.stats.slipstreamIntensity,
    peakSlipstreamIntensity: loud.stats.slipstreamIntensity,
    stillWarpIntensity: stillSnap.stats.warpIntensity,
    stillFlankChangedPx,
    bareFlankChangedPx,
    groovePng: quiet.png,
    peakPng: loud.png,
    buildWarpPng: build.png,
    reducedPng: rfSnap.png,
  };
}
