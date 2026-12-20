import { EQ_BAR_COUNT, restAudioReactorFrame, type AudioReactorFrame } from '../src/audio/audioReactor';
import { cameraConfig, keyModes } from '../src/engine/config';
import { ScrollModel } from '../src/engine/scroll';
import type { SessionNote } from '../src/engine/session';
import { TempoMap } from '../src/engine/tempo';
import { context2d, drawingCanvas } from '../src/render/paintCanvas';
import { BASE_SKIN, laneColorsFor } from '../src/render/skins';
import { TrackRenderer } from '../src/render/TrackRenderer';
import type { VfxTextureSet } from '../src/render/vfxTextures';
import { restStageDirective, type StageDirective, type VisualProfile } from '../src/stage/aiDirector';
import { restState, sampleShot, settle, shakeNoise, spinTurn, type StageState } from '../src/stage/sample';
import type { ShotCue } from '../src/stage/show';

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
  // Stage Polish & EZ2ON Native-Res Album-Cover MV metrics
  railPressPulse: number;
  railPressLift: number;
  sparseParticleDensity: number;
  denseParticleDensity: number;
  sparseOuterLum: number;
  denseOuterLum: number;
  speed1VelocityScale: number;
  speed2VelocityScale: number;
  ez2onPictureKind: string;
  ez2onDriftSharpness: number;
  ez2onPrismSharpness: number;
  ez2onKaleidoSharpness: number;
  ez2onTunnelV0Sharpness: number;
  ez2onTunnelV1Sharpness: number;
  ez2onTunnelV2Sharpness: number;
  ez2onOuterNoteContrast: number;
  ez2onInnerNoteContrast: number;
  classicalWarpIntensity: number;
  classicalSlipstreamIntensity: number;
  electronicWarpIntensity: number;
  electronicSlipstreamIntensity: number;
  groovePng: string;
  peakPng: string;
  buildWarpPng: string;
  reducedPng: string;
  railIdlePng: string;
  railRipplePng: string;
  sparseDensityPng: string;
  denseDensityPng: string;
  ez2onDriftClassicalPng: string;
  ez2onPrismPng: string;
  ez2onKaleidoPng: string;
  ez2onTunnelV0Png: string;
  ez2onTunnelV1Png: string;
  ez2onTunnelV2Png: string;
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

/** Mean horizontal+vertical luminance gradient magnitude inside a region (higher = sharper high-res detail). */
function meanEdgeSharpness(buf: Uint8ClampedArray, x0: number, y0: number, x1: number, y1: number): number {
  let sum = 0;
  let n = 0;
  for (let y = y0; y < y1 - 1; y += 2) {
    for (let x = x0; x < x1 - 1; x += 2) {
      const l = lumAt(buf, x, y);
      const dx = Math.abs(lumAt(buf, x + 1, y) - l);
      const dy = Math.abs(lumAt(buf, x, y + 1) - l);
      sum += dx + dy;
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
    extra: { keyDown?: (lane: number) => boolean; noteDensity?: number; beatPulse?: number; frames?: number; t0?: number; moving?: boolean } = {},
  ) => {
    const t0 = extra.t0 ?? 2000;
    const frames = extra.frames ?? 3;
    const frame = {
      timeMs: 5000,
      scroll,
      notes: useNotes,
      heldNote: () => null,
      keyDown: extra.keyDown ?? (() => false),
      barTimes,
      fever: { active: feverActive, multiplier: feverActive ? 4 : 1, remaining: feverActive ? 1 : 0 },
      ending,
      post: {
        state: stage,
        washColor: [0.22, 0.89, 1] as const,
        moving: extra.moving ?? true,
        audio,
        directive,
        stageArena,
        stageFxEnabled,
        stageSpeed,
        noteDensity: extra.noteDensity,
        beatPulse: extra.beatPulse,
      },
    };
    for (let i = 0; i < frames; i++) {
      tr.render(frame, t0 + i * 80);
    }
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

  // ── 6) Stage Polish v2: Key-press rail ripple, musical density particle scaling, note-speed velocity & crisp 16:9 AI backdrop ──
  const v2 = makeRenderer();
  const railBaseStage = { ...grooveStage, glow: 0.45, lines: 0.35 };
  const railBefore = renderState(v2.tr, v2.canvas, railBaseStage, makeAudio(0.35, 0), grooveDir, notes, false, true, 1.0, true, null, {
    noteDensity: 0.4,
    beatPulse: 0.1,
    t0: 3000,
    frames: 3,
  });
  // Trigger fresh key-down edges on outer lanes 0 & 3 -> continuous left/right rail ribbons shimmer & surge
  v2.tr.keyPress(0, 3300);
  v2.tr.hitEffect(0, 0x37e2ff, 3300, 'max100', true);
  v2.tr.keyPress(3, 3300);
  v2.tr.hitEffect(3, 0xff3ca6, 3300, 'max100', true);
  const railAfter = renderState(v2.tr, v2.canvas, railBaseStage, makeAudio(0.35, 0), grooveDir, notes, false, true, 1.0, true, null, {
    keyDown: (lane) => lane === 0 || lane === 3,
    noteDensity: 0.4,
    beatPulse: 0.1,
    t0: 3320,
    frames: 1,
  });
  // Measure immediate rail glow bands just outside left/right rails (avoiding the center track)
  const railBoxLum = (buf: Uint8ClampedArray) =>
    (meanLumBox(buf, 280, 260, 410, 560) + meanLumBox(buf, 870, 260, 1000, 560)) * 0.5;
  const railPressPulse = railAfter.stats.railHitPulse;
  const railPressLift = railBoxLum(railAfter.pixels) - railBoxLum(railBefore.pixels);

  // Density & note-speed velocity comparison at identical audio/stage glow
  const densityStage = { ...buildStage, glow: 0.72, lines: 0.85 };
  const sparseSnap = renderState(v2.tr, v2.canvas, densityStage, makeAudio(0.25, 0), buildDir, notes, false, true, 1.0, true, null, {
    noteDensity: 0.04,
    beatPulse: 0.0,
    t0: 4000,
    frames: 20,
  });
  const speed1VelocityScale = sparseSnap.stats.particleVelocityScale;
  const denseSnap = renderState(v2.tr, v2.canvas, densityStage, makeAudio(0.75, 0.7), buildDir, notes, false, true, 2.0, true, null, {
    noteDensity: 0.96,
    beatPulse: 0.9,
    t0: 6000,
    frames: 20,
  });
  const speed2VelocityScale = denseSnap.stats.particleVelocityScale;
  const sparseOuterLum =
    (meanLumBox(sparseSnap.pixels, 40, 60, 340, 560) + meanLumBox(sparseSnap.pixels, 940, 60, 1240, 560)) * 0.5;
  const denseOuterLum =
    (meanLumBox(denseSnap.pixels, 40, 60, 340, 560) + meanLumBox(denseSnap.pixels, 940, 60, 1240, 560)) * 0.5;
  v2.tr.dispose();

/** Rich illustrated album-cover stand-in (smooth sky/nebula + crisp architectural motifs, realistic color spectrum). */
function illustratedJacketUrl(): string {
  const c = drawingCanvas();
  c.width = 512;
  c.height = 512;
  const g = context2d(c);
  const bg = g.createLinearGradient(0, 0, 512, 512);
  bg.addColorStop(0, '#0f1c42');
  bg.addColorStop(0.45, '#3b1e5e');
  bg.addColorStop(0.75, '#194a6e');
  bg.addColorStop(1, '#0c1328');
  g.fillStyle = bg;
  g.fillRect(0, 0, 512, 512);
  // Soft atmospheric nebula pools
  for (const [cx, cy, r, col] of [
    [130, 140, 150, 'rgba(65, 224, 255, 0.45)'],
    [390, 210, 170, 'rgba(255, 76, 176, 0.42)'],
    [250, 380, 160, 'rgba(255, 206, 86, 0.35)'],
  ] as const) {
    const gr = g.createRadialGradient(cx, cy, 4, cx, cy, r);
    gr.addColorStop(0, col);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, 512, 512);
  }
  // Crisp illustrated cityscape silhouettes & bright accents (realistic mid-to-high detail)
  for (let i = 0; i < 12; i++) {
    const x = i * 44;
    const h = 110 + ((i * 67) % 190);
    g.fillStyle = i % 2 === 0 ? '#121833' : '#1e1638';
    g.fillRect(x, 512 - h, 38, h);
    g.fillStyle = i % 3 === 0 ? '#6ef2ff' : i % 3 === 1 ? '#ff8ee0' : '#ffe27a';
    for (let wy = 512 - h + 14; wy < 498; wy += 18) g.fillRect(x + 6, wy, 26, 6);
  }
  g.strokeStyle = '#9cf5ff';
  g.lineWidth = 4;
  g.beginPath();
  g.arc(256, 190, 86, 0, Math.PI * 2);
  g.stroke();
  return c.toDataURL('image/png');
}

/** Pure-backdrop outer-wing sharpness helper (zero 3D particles/rails so backdrop geometry alone is measured). */
function hideCyberParticles(tr: TrackRenderer): void {
  const cs = (tr as unknown as { cyberStage: { update: (...args: unknown[]) => void; sceneGroup: { visible: boolean }; bloomGroup: { visible: boolean } } }).cyberStage;
  cs.update = () => {
    cs.sceneGroup.visible = false;
    cs.bloomGroup.visible = false;
  };
}

  // EZ2ON native-resolution album-cover abstract MV scenes (drift/prism/kaleido/tunnel v0/v1/v2) + genre profile comparison
  // 1) Pure backdrop-only renderer (ZERO 3D particles/rails) at default brightness 0.35 on illustrated album art
  const bdOnlyCtx = makeRenderer();
  hideCyberParticles(bdOnlyCtx.tr);
  const photoCover = illustratedJacketUrl();
  const bdLoaded = new Promise<string>((res) => {
    bdOnlyCtx.tr.setBackdrop({
      coverUrl: photoCover,
      seed: 77,
      brightness: 0.35,
      reducedFlash: false,
      visualProfile: 'electronic_cyber',
      onPicture: (name) => {
        if (name === 'jacket') res(name);
      },
    });
  });
  const ez2onPictureKind = await Promise.race([bdLoaded, new Promise<string>((r) => setTimeout(() => r('timeout'), 4000))]);

  const classicalDir: StageDirective = { ...restStageDirective(), visualProfile: 'classical', warpIntensity: 0.85 };
  const electronicDir: StageDirective = { ...restStageDirective(), visualProfile: 'electronic_cyber', warpIntensity: 0.85 };
  const wingSharpness = (buf: Uint8ClampedArray) =>
    (meanEdgeSharpness(buf, 40, 100, 340, 620) + meanEdgeSharpness(buf, 940, 100, 1240, 620)) * 0.5;

  const bdDrift = renderState(
    bdOnlyCtx.tr,
    bdOnlyCtx.canvas,
    { ...restState(), backdrop: 'drift', backdropFrom: 'drift', glow: 0.62, pulse: 0.25 },
    null,
    classicalDir,
    notes,
    false,
    true,
    1.0,
    true,
    null,
    { t0: 8000, frames: 4 },
  );
  const bdPrism = renderState(
    bdOnlyCtx.tr,
    bdOnlyCtx.canvas,
    { ...restState(), backdrop: 'prism', backdropFrom: 'prism', glow: 0.72, pulse: 0.45 },
    null,
    electronicDir,
    notes,
    false,
    true,
    1.0,
    true,
    null,
    { t0: 8300, frames: 4 },
  );
  const bdKaleido = renderState(
    bdOnlyCtx.tr,
    bdOnlyCtx.canvas,
    { ...restState(), backdrop: 'kaleido', backdropFrom: 'kaleido', glow: 0.72, pulse: 0.45 },
    null,
    electronicDir,
    notes,
    false,
    true,
    1.0,
    true,
    null,
    { t0: 8600, frames: 4 },
  );
  const bdTunV0 = renderState(
    bdOnlyCtx.tr,
    bdOnlyCtx.canvas,
    { ...restState(), backdrop: 'tunnel', backdropFrom: 'tunnel', backdropVariant: 0, backdropFromVariant: 0, glow: 0.72, pulse: 0.45 },
    null,
    electronicDir,
    notes,
    false,
    true,
    1.0,
    true,
    null,
    { t0: 8900, frames: 4 },
  );
  const bdTunV1 = renderState(
    bdOnlyCtx.tr,
    bdOnlyCtx.canvas,
    { ...restState(), backdrop: 'tunnel', backdropFrom: 'tunnel', backdropVariant: 1, backdropFromVariant: 1, glow: 0.72, pulse: 0.45 },
    null,
    electronicDir,
    notes,
    false,
    true,
    1.0,
    true,
    null,
    { t0: 9200, frames: 4 },
  );
  const bdTunV2 = renderState(
    bdOnlyCtx.tr,
    bdOnlyCtx.canvas,
    { ...restState(), backdrop: 'tunnel', backdropFrom: 'tunnel', backdropVariant: 2, backdropFromVariant: 2, glow: 0.72, pulse: 0.45 },
    null,
    electronicDir,
    notes,
    false,
    true,
    1.0,
    true,
    null,
    { t0: 9500, frames: 4 },
  );

  const ez2onDriftSharpness = wingSharpness(bdDrift.pixels);
  const ez2onPrismSharpness = wingSharpness(bdPrism.pixels);
  const ez2onKaleidoSharpness = wingSharpness(bdKaleido.pixels);
  const ez2onTunnelV0Sharpness = wingSharpness(bdTunV0.pixels);
  const ez2onTunnelV1Sharpness = wingSharpness(bdTunV1.pixels);
  const ez2onTunnelV2Sharpness = wingSharpness(bdTunV2.pixels);
  bdOnlyCtx.tr.dispose();

  // 2) Full-stage classical vs electronic visual profile + note contrast verification at default brightness 0.35
  const mvCtx = makeRenderer();
  const fullLoaded = new Promise<string>((res) => {
    mvCtx.tr.setBackdrop({
      coverUrl: photoCover,
      seed: 77,
      brightness: 0.35,
      reducedFlash: false,
      visualProfile: 'electronic_cyber',
      onPicture: (name) => {
        if (name === 'jacket') res(name);
      },
    });
  });
  await Promise.race([fullLoaded, new Promise<string>((r) => setTimeout(() => r('timeout'), 4000))]);

  const driftClassicalSnap = renderState(
    mvCtx.tr,
    mvCtx.canvas,
    { ...restState(), backdrop: 'drift', backdropFrom: 'drift', glow: 0.62, pulse: 0.25, lines: 0.4 },
    makeAudio(0.45, 0),
    classicalDir,
    notes,
    false,
    true,
    1.25,
    true,
    null,
    { noteDensity: 0.55, beatPulse: 0.25, t0: 8000, frames: 6 },
  );
  const prismSnap = renderState(
    mvCtx.tr,
    mvCtx.canvas,
    { ...restState(), backdrop: 'prism', backdropFrom: 'prism', glow: 0.72, pulse: 0.45, lines: 0.65 },
    makeAudio(0.65, 0.4),
    electronicDir,
    notes,
    false,
    true,
    1.4,
    true,
    null,
    { noteDensity: 0.75, beatPulse: 0.4, t0: 8500, frames: 6 },
  );
  const kaleidoSnap = renderState(
    mvCtx.tr,
    mvCtx.canvas,
    { ...restState(), backdrop: 'kaleido', backdropFrom: 'kaleido', glow: 0.72, pulse: 0.45, lines: 0.65 },
    makeAudio(0.65, 0.4),
    electronicDir,
    notes,
    false,
    true,
    1.4,
    true,
    null,
    { noteDensity: 0.75, beatPulse: 0.4, t0: 9000, frames: 6 },
  );
  const tunnelV0Snap = renderState(
    mvCtx.tr,
    mvCtx.canvas,
    { ...restState(), backdrop: 'tunnel', backdropFrom: 'tunnel', backdropVariant: 0, backdropFromVariant: 0, glow: 0.78, pulse: 0.5, lines: 0.85 },
    makeAudio(0.75, 0.5),
    electronicDir,
    notes,
    false,
    true,
    1.4,
    true,
    null,
    { noteDensity: 0.85, beatPulse: 0.5, t0: 9500, frames: 6 },
  );
  const tunnelV1Snap = renderState(
    mvCtx.tr,
    mvCtx.canvas,
    { ...restState(), backdrop: 'tunnel', backdropFrom: 'tunnel', backdropVariant: 1, backdropFromVariant: 1, glow: 0.78, pulse: 0.5, lines: 0.85 },
    makeAudio(0.75, 0.5),
    electronicDir,
    notes,
    false,
    true,
    1.4,
    true,
    null,
    { noteDensity: 0.85, beatPulse: 0.5, t0: 9900, frames: 6 },
  );
  const tunnelV2Snap = renderState(
    mvCtx.tr,
    mvCtx.canvas,
    { ...restState(), backdrop: 'tunnel', backdropFrom: 'tunnel', backdropVariant: 2, backdropFromVariant: 2, glow: 0.78, pulse: 0.5, lines: 0.85 },
    makeAudio(0.75, 0.5),
    electronicDir,
    notes,
    false,
    true,
    1.4,
    true,
    null,
    { noteDensity: 0.85, beatPulse: 0.5, t0: 10300, frames: 6 },
  );

  const ez2onOuterC = noteContrastInBand(prismSnap.pixels, noteBare.pixels, emptyBare.pixels, 400, 535);
  const ez2onInnerC = noteContrastInBand(prismSnap.pixels, noteBare.pixels, emptyBare.pixels, 535, 640);
  mvCtx.tr.dispose();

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
    railPressPulse,
    railPressLift,
    sparseParticleDensity: sparseSnap.stats.particleDensity,
    denseParticleDensity: denseSnap.stats.particleDensity,
    sparseOuterLum,
    denseOuterLum,
    speed1VelocityScale,
    speed2VelocityScale,
    ez2onPictureKind,
    ez2onDriftSharpness,
    ez2onPrismSharpness,
    ez2onKaleidoSharpness,
    ez2onTunnelV0Sharpness,
    ez2onTunnelV1Sharpness,
    ez2onTunnelV2Sharpness,
    ez2onOuterNoteContrast: ez2onOuterC.stageRatio,
    ez2onInnerNoteContrast: ez2onInnerC.stageRatio,
    classicalWarpIntensity: driftClassicalSnap.stats.warpIntensity,
    classicalSlipstreamIntensity: driftClassicalSnap.stats.slipstreamIntensity,
    electronicWarpIntensity: tunnelV1Snap.stats.warpIntensity,
    electronicSlipstreamIntensity: tunnelV1Snap.stats.slipstreamIntensity,
    groovePng: quiet.png,
    peakPng: loud.png,
    buildWarpPng: build.png,
    reducedPng: rfSnap.png,
    railIdlePng: railBefore.png,
    railRipplePng: railAfter.png,
    sparseDensityPng: sparseSnap.png,
    denseDensityPng: denseSnap.png,
    ez2onDriftClassicalPng: driftClassicalSnap.png,
    ez2onPrismPng: prismSnap.png,
    ez2onKaleidoPng: kaleidoSnap.png,
    ez2onTunnelV0Png: tunnelV0Snap.png,
    ez2onTunnelV1Png: tunnelV1Snap.png,
    ez2onTunnelV2Png: tunnelV2Snap.png,
  };
}

export interface StageVelocityWcagCase {
  name: string;
  scene: 'drift' | 'kaleido' | 'tunnel' | 'prism';
  cover: 'colors' | 'jacket';
  jacket?: 'mixed' | 'checker';
  visualProfile?: VisualProfile;
  brightness: number;
  stageSpeed: number;
  fever: number;
  reducedFlash: boolean;
  still: boolean;
  maxConcurrentPx: number;
  maxWindow: string;
  flashesPerSec: number;
}

const LIN_LUT = new Float32Array(256);
for (let v = 0; v < 256; v++) {
  const c = v / 255;
  LIN_LUT[v] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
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

export interface StageVelocityWcagConfig {
  /** Optional camera timeline for moving-cover stress cases. */
  shots?: ShotCue[];
  name: string;
  scene: 'drift' | 'kaleido' | 'tunnel' | 'prism';
  cover: 'colors' | 'jacket';
  jacket?: 'mixed' | 'checker';
  visualProfile?: VisualProfile;
  brightness: number;
  stageSpeed: number;
  bpm?: number;
  fever?: number;
  reducedFlash?: boolean;
  still?: boolean;
  railRipples?: boolean;
  /** Director-like peak beat camera: per-beat pulse/zoom/kick & per-bar head kick/pulse/shake. */
  peakCamera?: boolean;
  /** Drop impact at t=1.2s (zoom bump + -12° kick + shake). */
  drop?: boolean;
  /** Full 360° lane spin at t=1.3s over 0.85 bar. */
  spin?: boolean;
}

const outCubic = (x: number) => 1 - (1 - Math.min(1, Math.max(0, x))) ** 3;

export const DEFAULT_BRIGHTNESS_WCAG_CONFIGS: readonly StageVelocityWcagConfig[] = [
  // Hardest stress cases first (fail-fast)
  { name: 'tun-checker-b035-s25', scene: 'tunnel', cover: 'jacket', jacket: 'checker', brightness: 0.35, stageSpeed: 2.5 },
  { name: 'tun-checker-b035-peak-s25', scene: 'tunnel', cover: 'jacket', jacket: 'checker', brightness: 0.35, stageSpeed: 2.5, peakCamera: true },
  {
    name: 'tun-checker-b035-peak-x5-ripples',
    scene: 'tunnel',
    cover: 'jacket',
    jacket: 'checker',
    brightness: 0.35,
    stageSpeed: 2.5,
    fever: 5,
    railRipples: true,
    peakCamera: true,
  },
  {
    name: 'prism-checker-b1-peak-180bpm',
    scene: 'prism',
    cover: 'jacket',
    jacket: 'checker',
    brightness: 1.0,
    stageSpeed: 2.5,
    bpm: 180,
    fever: 5,
    railRipples: true,
    peakCamera: true,
  },
  {
    name: 'rf-prism-checker-b072-peak',
    scene: 'prism',
    cover: 'jacket',
    jacket: 'checker',
    brightness: 0.72,
    stageSpeed: 2.5,
    reducedFlash: true,
    peakCamera: true,
  },
  {
    name: 'drift-classical-checker-b1-s25',
    scene: 'drift',
    cover: 'jacket',
    jacket: 'checker',
    visualProfile: 'classical',
    brightness: 1.0,
    stageSpeed: 2.5,
  },
  { name: 'rf-tun-checker-b035-s25', scene: 'tunnel', cover: 'jacket', jacket: 'checker', brightness: 0.35, stageSpeed: 2.5, reducedFlash: true },
  { name: 'tun-checker-b035-s25-x5', scene: 'tunnel', cover: 'jacket', jacket: 'checker', brightness: 0.35, stageSpeed: 2.5, fever: 5 },
  { name: 'drift-checker-b035-s25', scene: 'drift', cover: 'jacket', jacket: 'checker', brightness: 0.35, stageSpeed: 2.5 },
  { name: 'prism-checker-b035-s25', scene: 'prism', cover: 'jacket', jacket: 'checker', brightness: 0.35, stageSpeed: 2.5 },
  { name: 'kal-mixed-b035-s25', scene: 'kaleido', cover: 'jacket', jacket: 'mixed', brightness: 0.35, stageSpeed: 2.5 },
  { name: 'kal-checker-b072-s25-x5', scene: 'kaleido', cover: 'jacket', jacket: 'checker', brightness: 0.72, stageSpeed: 2.5, fever: 5 },
  { name: 'tun-checker-b035-s1', scene: 'tunnel', cover: 'jacket', jacket: 'checker', brightness: 0.35, stageSpeed: 1 },
  { name: 'tun-checker-b072-s25', scene: 'tunnel', cover: 'jacket', jacket: 'checker', brightness: 0.72, stageSpeed: 2.5 },
  { name: 'tun-checker-b1-s25', scene: 'tunnel', cover: 'jacket', jacket: 'checker', brightness: 1.0, stageSpeed: 2.5 },
  { name: 'tun-mixed-b035-s25', scene: 'tunnel', cover: 'jacket', jacket: 'mixed', brightness: 0.35, stageSpeed: 2.5 },
  { name: 'still-tun-checker-b035-s25', scene: 'tunnel', cover: 'jacket', jacket: 'checker', brightness: 0.35, stageSpeed: 2.5, still: true },
];

/**
 * Runs one WCAG 2.3.1 60fps 4s temporal flash measurement (after 1s warmup) under 150 BPM kick audio.
 */
export async function runDefaultBrightnessWcagCase(cfg: StageVelocityWcagConfig): Promise<StageVelocityWcagCase> {
  const [res] = await runDefaultBrightnessWcagGate([cfg]);
  return res;
}

/**
 * Full 17-config WCAG 2.3.1 60fps 4s temporal flash gate across default brightness (0.35),
 * elevated (0.72), and max (1.0), all 4 backdrop scenes (tunnel/drift/prism/kaleido),
 * HI_SPEED 4 (1.0) & HI_SPEED 10 (2.5), FEVER x5, reducedFlash (tunnel & prism), classical, and still.
 */
export async function runDefaultBrightnessWcagGate(
  configs: readonly StageVelocityWcagConfig[] = DEFAULT_BRIGHTNESS_WCAG_CONFIGS,
): Promise<StageVelocityWcagCase[]> {
  await ensureVfxImages();
  const mode = keyModes['4K'];
  const BPM = 150;
  const FPS = 60;
  const WARM_S = 1;
  const MEASURE_S = 4;
  const DW = W >> 1;
  const DH = H >> 1;
  const WIN_W = 170;
  const WIN_H = 128;
  const STRIDE = 8;
  const nx = Math.floor((DW - WIN_W) / STRIDE) + 1;
  const ny = Math.floor((DH - WIN_H) / STRIDE) + 1;
  const thrWcag = Math.round(WIN_W * WIN_H * 0.25);

  const timing = { offsetMs: 0, tempoMap: [{ beat: 0, bpm: BPM }], meter: [{ measure: 0, beatsPerMeasure: 4 }] };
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
  const mixedUrl = highContrastJacketUrl('mixed');
  const checkerUrl = highContrastJacketUrl('checker');

  const out = drawingCanvas();
  out.width = W;
  out.height = H;
  const g = context2d(out);
  const n = DW * DH;
  const lum = new Float32Array(n);
  const ref = new Float32Array(n);
  const dir = new Int8Array(n);
  const lastT = new Int32Array(n);
  const recent = new Uint8Array(n);
  const integ = new Uint32Array((DW + 1) * (DH + 1));
  const above = new Uint8Array(nx * ny);
  const bars = new Float32Array(EQ_BAR_COUNT);
  const audio: AudioReactorFrame = { subBass: 0, bass: 0, mid: 0, high: 0, onset: 0, energy: 0, bars };

  const results: StageVelocityWcagCase[] = [];

  for (const cfg of configs) {
    const reducedFlash = cfg.reducedFlash ?? false;
    const still = cfg.still ?? false;
    const fever = cfg.fever ?? 0;

    const canvas = drawingCanvas();
    canvas.width = W;
    canvas.height = H;
    const tr = new TrackRenderer(canvas, {
      mode,
      camera: cameraConfig.presets.SDVX,
      trackWidth: cameraConfig.trackWidth,
      trackLength: cameraConfig.trackLength,
      reducedFlash,
      still,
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

    const visualProfile: VisualProfile = cfg.visualProfile ?? 'electronic_cyber';
    const loaded = new Promise<string>((res) => {
      tr.setBackdrop({
        coverUrl: cfg.cover === 'jacket' ? (cfg.jacket === 'checker' ? checkerUrl : mixedUrl) : null,
        seed: 42,
        brightness: cfg.brightness,
        reducedFlash,
        still,
        visualProfile,
        onPicture: (name) => {
          if (cfg.cover === 'colors' || name !== 'colors') res(name);
        },
      });
    });
    const cfgDir: StageDirective = { ...restStageDirective(), visualProfile };
    tr.resize(W, H);
    attachVfx(tr);
    await Promise.race([loaded, new Promise<string>((r) => setTimeout(() => r('timeout'), 5000))]);

    lastT.fill(-1000);
    above.fill(0);
    const events: number[][] = Array.from({ length: nx * ny }, () => []);
    let maxArea = 0;
    let maxWindow = '';

    const total = (WARM_S + MEASURE_S) * FPS;
    const first = WARM_S * FPS;
    const cfgBpm = cfg.bpm ?? BPM;
    const beatMs = 60_000 / cfgBpm;
    const beatSec = 60 / cfgBpm;
    const barSec = beatSec * 4;

    for (let f = 0; f < total; f++) {
      const t = f / FPS;
      const timeMs = 5000 + t * 1000;
      const bp = (timeMs % beatMs) / beatMs;
      audio.bass = 0.95 * Math.exp(-bp * 5);
      audio.subBass = audio.bass;
      audio.mid = 0.5 + 0.3 * Math.exp(-bp * 3);
      audio.high = 0.4 + 0.4 * (bp < 0.5 ? 1 : 0);
      audio.onset = bp < 0.08 ? 1 : 0;
      audio.energy = 0.4 + 0.5 * audio.bass;
      for (let i = 0; i < EQ_BAR_COUNT; i++) bars[i] = Math.min(1, audio.bass * (1 - i * 0.08) + 0.2);

      const st = restState();
      if (cfg.shots) sampleShot(cfg.shots, t * 1000, st.shot);
      st.backdrop = cfg.scene;
      st.backdropFrom = cfg.scene;
      st.glow = 0.55;
      st.pulse = 0.25;
      st.speed = 1.1;
      if (cfg.peakCamera || cfg.drop || cfg.spin) {
        let pulse = 0;
        let zoom = 0;
        let roll = 0;
        let trauma = 0;
        let spin = 0;
        if (cfg.peakCamera) {
          const bi = Math.floor(t / beatSec);
          const db = (t - bi * beatSec) * 1000;
          pulse += 0.85 * (1 - outCubic(db / (0.6 * beatMs)));
          zoom += db < Math.min(300, 0.55 * beatMs) ? 0.06 * (1 - outCubic(db / Math.min(300, 0.55 * beatMs))) : 0;
          const km = Math.min(340, 0.7 * beatMs);
          if (db < km) roll += (bi % 2 === 0 ? 1 : -1) * 2.6 * settle(db / km);
          const hi = Math.floor(t / barSec);
          const dh = (t - hi * barSec) * 1000;
          if (dh < 380) roll += (hi % 2 === 0 ? 1 : -1) * 3.5 * settle(dh / 380);
          pulse += 1.0 * (1 - outCubic(dh / (0.8 * beatMs)));
          if (dh < 320) trauma += 0.35 * (1 - dh / 320);
        }
        if (cfg.drop) {
          const dd = (t - 1.2) * 1000;
          if (dd >= 0 && dd < 620) {
            if (dd < 400) zoom += 0.2 * (1 - outCubic(dd / 400));
            roll += -12 * settle(dd / 620);
            if (dd < 420) trauma += 0.8 * (1 - dd / 420);
          }
        }
        if (cfg.spin) {
          const ms = barSec * 1000 * 0.85;
          const ds = (t - 1.3) * 1000;
          if (ds >= 0 && ds < ms * 1.4) spin += 360 * spinTurn(ds / ms);
        }
        const shake = Math.min(1, Math.min(1, trauma) ** 2);
        st.pulse = Math.min(1.6, pulse);
        st.zoom = zoom;
        st.roll = roll + spin + 1.2 * shake * shakeNoise(t * 1000, 3);
        st.spin = spin;
        st.shake = shake;
      }

      // Stress-test rail key-press ripples at ~8.5 Hz across alternating outer lanes (isolates rail shimmer + dense particles)
      const nowPerf = 10_000 + t * 1000;
      if (cfg.railRipples && f % 7 === 0) {
        const bias = (Math.floor(f / 7) % 2 === 0 ? -0.85 : 0.85);
        (tr as unknown as { cyberStage: { triggerRailKeyPulse: (b: number, s: number, p: number) => void } }).cyberStage.triggerRailKeyPulse(
          bias,
          1.0,
          nowPerf,
        );
      }
      tr.render(
        {
          timeMs,
          scroll,
          notes: [],
          heldNote: () => null,
          keyDown: () => false,
          barTimes,
          fever: { active: fever > 0, multiplier: fever > 0 ? fever : 1, remaining: fever > 0 ? 1 : 0 },
          post: {
            state: st,
            washColor: [0.22, 0.89, 1] as const,
            moving: true,
            audio,
            directive: cfgDir,
            stageArena: true,
            stageFxEnabled: true,
            stageSpeed: cfg.stageSpeed,
            noteDensity: cfg.railRipples ? 0.95 : 0.7,
            beatPulse: Math.max(0, 1 - bp * 2.5),
          },
        },
        nowPerf,
      );
      if (f < first) continue;

      g.fillStyle = '#04060d';
      g.fillRect(0, 0, W, H);
      g.drawImage(canvas, 0, 0, W, H);
      const px = g.getImageData(0, 0, W, H).data;
      const rowBytes = W * 4;
      for (let y = 0; y < DH; y++) {
        const row0 = 2 * y * rowBytes;
        const row1 = row0 + rowBytes;
        const outRow = y * DW;
        for (let x = 0; x < DW; x++) {
          const x0 = x * 8;
          const i0 = row0 + x0;
          const i1 = i0 + 4;
          const i2 = row1 + x0;
          const i3 = i2 + 4;
          const l =
            0.2126 * LIN_LUT[px[i0]] + 0.7152 * LIN_LUT[px[i0 + 1]] + 0.0722 * LIN_LUT[px[i0 + 2]] +
            0.2126 * LIN_LUT[px[i1]] + 0.7152 * LIN_LUT[px[i1 + 1]] + 0.0722 * LIN_LUT[px[i1 + 2]] +
            0.2126 * LIN_LUT[px[i2]] + 0.7152 * LIN_LUT[px[i2 + 1]] + 0.0722 * LIN_LUT[px[i2 + 2]] +
            0.2126 * LIN_LUT[px[i3]] + 0.7152 * LIN_LUT[px[i3 + 1]] + 0.0722 * LIN_LUT[px[i3 + 2]];
          lum[outRow + x] = l / 4;
        }
      }

      const fi = f - first;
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
          const wIdx = wy * nx + wx;
          if (a > maxArea) {
            maxArea = a;
            maxWindow = `${x0 * 2},${y0 * 2}`;
          }
          if (a >= thrWcag && !above[wIdx]) {
            above[wIdx] = 1;
            events[wIdx].push(fi);
          } else if (a < thrWcag * 0.5) {
            above[wIdx] = 0;
          }
        }
      }
    }

    tr.dispose();
    let bestTransitions = 0;
    for (let wIdx = 0; wIdx < nx * ny; wIdx++) {
      const ev = events[wIdx];
      for (let i = 0; i < ev.length; i++) {
        let j = i;
        while (j + 1 < ev.length && ev[j + 1] - ev[i] < FPS) j++;
        if (j - i + 1 > bestTransitions) bestTransitions = j - i + 1;
      }
    }

    results.push({
      name: cfg.name,
      scene: cfg.scene,
      cover: cfg.cover,
      jacket: cfg.jacket,
      visualProfile,
      brightness: cfg.brightness,
      stageSpeed: cfg.stageSpeed,
      fever,
      reducedFlash,
      still,
      maxConcurrentPx: maxArea * 4,
      maxWindow,
      flashesPerSec: bestTransitions / 2,
    });
  }

  return results;
}
