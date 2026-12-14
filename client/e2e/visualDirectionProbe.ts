import { restAudioReactorFrame, type AudioReactorFrame } from '../src/audio/audioReactor';
import { cameraConfig, keyModes } from '../src/engine/config';
import { ScrollModel } from '../src/engine/scroll';
import type { SessionNote } from '../src/engine/session';
import type { InstrumentVoice } from '../src/render/hitVfx';
import { context2d, drawingCanvas } from '../src/render/paintCanvas';
import { BASE_SKIN, laneColorsFor } from '../src/render/skins';
import { TrackRenderer } from '../src/render/TrackRenderer';
import type { VfxTextureSet } from '../src/render/vfxTextures';
import { restStageDirective, type StageDirective, type VisualProfile } from '../src/stage/aiDirector';
import { materials, type StageMaterial } from '../src/stage/jacketForm';
import type { PhraseTrace } from '../src/stage/phraseMemory';
import { restState, type StageState } from '../src/stage/sample';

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

function hydrateVfx(renderer: TrackRenderer): void {
  if (!cachedVfx) return;
  const set = (renderer as unknown as { vfxTextures: VfxTextureSet }).vfxTextures;
  for (const k of VFX_KEYS) {
    set[k].image = cachedVfx[k];
    set[k].needsUpdate = true;
  }
}

function makeScroll(): ScrollModel {
  return new ScrollModel({
    trackLength: cameraConfig.trackLength,
    visibleMs: 1250,
    lift: 0,
    mode: 'time',
    timing: { offsetMs: 0, tempoMap: [{ beat: 0, bpm: 150 }], meter: [{ measure: 0, beatsPerMeasure: 4 }] },
    rate: 1,
    durationMs: 120_000,
  });
}

function makeCanvas(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.style.position = 'fixed';
  c.style.left = '-9999px';
  c.style.top = '0';
  c.style.width = `${W}px`;
  c.style.height = `${H}px`;
  document.body.appendChild(c);
  return c;
}

function snapshot(canvas: HTMLCanvasElement): { pixels: Uint8ClampedArray; png: string } {
  const scratch = drawingCanvas();
  scratch.width = W;
  scratch.height = H;
  const ctx = context2d(scratch);
  ctx.fillStyle = '#04060d';
  ctx.fillRect(0, 0, W, H);
  ctx.drawImage(canvas, 0, 0, W, H);
  return { pixels: ctx.getImageData(0, 0, W, H).data, png: scratch.toDataURL('image/png') };
}

function readPixels(canvas: HTMLCanvasElement): Uint8ClampedArray {
  return snapshot(canvas).pixels;
}

function meanDiff(a: Uint8ClampedArray, b: Uint8ClampedArray, x0: number, y0: number, x1: number, y1: number): number {
  let sum = 0;
  let count = 0;
  for (let y = y0; y < y1; y += 2) {
    for (let x = x0; x < x1; x += 2) {
      const i = (y * W + x) * 4;
      sum += (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])) / 3;
      count++;
    }
  }
  return count > 0 ? sum / count : 0;
}

function meanLumaRect(px: Uint8ClampedArray, x0: number, y0: number, x1: number, y1: number): number {
  let sum = 0;
  let count = 0;
  for (let y = y0; y < y1; y += 2) {
    for (let x = x0; x < x1; x += 2) {
      const i = (y * W + x) * 4;
      sum += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
      count++;
    }
  }
  return count > 0 ? sum / count : 0;
}

function makeCoverUrl(kind: 'diagonalNeon' | 'monoSymOrb' | 'richArt' | 'checker'): string {
  const c = drawingCanvas();
  c.width = 256;
  c.height = 256;
  const g = context2d(c);
  if (kind === 'diagonalNeon') {
    g.fillStyle = '#090b1a';
    g.fillRect(0, 0, 256, 256);
    for (let i = -8; i < 16; i++) {
      g.fillStyle = i % 2 === 0 ? '#ff2a9d' : '#18e0ff';
      g.beginPath();
      g.moveTo(i * 32, 0);
      g.lineTo(i * 32 + 16, 0);
      g.lineTo(i * 32 - 140, 256);
      g.lineTo(i * 32 - 156, 256);
      g.closePath();
      g.fill();
    }
  } else if (kind === 'monoSymOrb') {
    g.fillStyle = '#0a0a0c';
    g.fillRect(0, 0, 256, 256);
    const rad = g.createRadialGradient(128, 128, 8, 128, 128, 118);
    rad.addColorStop(0, '#f4f4f6');
    rad.addColorStop(0.5, '#68686d');
    rad.addColorStop(1, '#08080a');
    g.fillStyle = rad;
    g.fillRect(0, 0, 256, 256);
  } else if (kind === 'checker') {
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        g.fillStyle = (x + y) % 2 === 0 ? '#f8f8f8' : '#060606';
        g.fillRect(x * 32, y * 32, 32, 32);
      }
    }
  } else {
    const bg = g.createLinearGradient(0, 0, 256, 256);
    bg.addColorStop(0, '#10244a');
    bg.addColorStop(0.5, '#592578');
    bg.addColorStop(1, '#e84a90');
    g.fillStyle = bg;
    g.fillRect(0, 0, 256, 256);
    g.fillStyle = 'rgba(110, 245, 255, 0.72)';
    g.beginPath();
    g.arc(176, 84, 52, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = 'rgba(255, 232, 160, 0.85)';
    g.lineWidth = 6;
    g.strokeRect(36, 44, 184, 168);
  }
  return c.toDataURL('image/png');
}

function makeAudio(energy: number, bass: number): AudioReactorFrame {
  const a = restAudioReactorFrame();
  a.subBass = bass;
  a.bass = bass;
  a.mid = energy * 0.75;
  a.high = energy * 0.65;
  a.energy = energy;
  a.onset = bass * 0.6;
  for (let i = 0; i < a.bars.length; i++) a.bars[i] = energy * (0.65 + 0.35 * Math.sin(i * 0.7));
  return a;
}

function makeDirective(profile: VisualProfile, pri = 0x37e2ff, sec = 0x7a5cff, acc = 0xff3ca6): StageDirective {
  const d = restStageDirective();
  d.visualProfile = profile;
  d.primaryHex = pri;
  d.secondaryHex = sec;
  d.accentHex = acc;
  d.warpIntensity = profile === 'classical' ? 0.2 : profile === 'jazz_lounge' ? 0.35 : 0.72;
  return d;
}

function makeStage(
  scene: StageState['backdrop'],
  sceneKind: StageState['sceneKind'],
  opts?: { glow?: number; pulse?: number; lines?: number; fever?: number; phrase?: PhraseTrace; songMs?: number },
): StageState {
  const s = restState();
  s.backdrop = scene;
  s.backdropFrom = scene;
  s.backdropMix = 1;
  s.sceneKind = sceneKind;
  s.glow = opts?.glow ?? 0.65;
  s.pulse = opts?.pulse ?? 0.45;
  s.lines = opts?.lines ?? 0.4;
  s.fever = opts?.fever ?? 0;
  s.speed = sceneKind === 'peak' ? 1.5 : 0.9;
  s.phrase = opts?.phrase;
  s.songMs = opts?.songMs ?? 30_000;
  return s;
}

async function setBackdropAndWait(
  renderer: TrackRenderer,
  opts: Parameters<TrackRenderer['setBackdrop']>[0],
): Promise<void> {
  if (!opts) {
    renderer.setBackdrop(null);
    return;
  }
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    const timer = window.setTimeout(finish, 2500);
    renderer.setBackdrop({
      ...opts,
      onPicture: (name) => {
        opts.onPicture?.(name);
        if (name === 'jacket') {
          window.clearTimeout(timer);
          finish();
        }
      },
    });
  });
}

function measureWcagFlashRate(frames: Uint8ClampedArray[]): { maxFlashesPerSec: number; maxRedFlashesPerSec: number } {
  // W3C WCAG 2.3.1: 341x256 sliding window (25% = 21,760 px), >= 0.1 relative luminance swing with dark <= 0.8,
  // opposing transitions in any 1s (60-frame) window; general flashes = floor(opposing / 2).
  const winW = 341;
  const winH = 256;
  const stepX = 80;
  const stepY = 64;
  const xs: number[] = [];
  const ys: number[] = [];
  for (let x = 0; x <= W - winW; x += stepX) xs.push(x);
  if (xs[xs.length - 1] !== W - winW) xs.push(W - winW);
  for (let y = 0; y <= H - winH; y += stepY) ys.push(y);
  if (ys[ys.length - 1] !== H - winH) ys.push(H - winH);

  const srgbLut = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const v = i / 255;
    srgbLut[i] = v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }

  // Downsample 2x2 for fast exact window integration (threshold scaled by 1/4 = 5440)
  const sw = W >> 1;
  const sh = H >> 1;
  const lumas = frames.map((f) => {
    const out = new Float32Array(sw * sh);
    for (let y = 0; y < sh; y++) {
      const sy = y << 1;
      for (let x = 0; x < sw; x++) {
        const i = (sy * W + (x << 1)) * 4;
        out[y * sw + x] = 0.2126 * srgbLut[f[i]] + 0.7152 * srgbLut[f[i + 1]] + 0.0722 * srgbLut[f[i + 2]];
      }
    }
    return out;
  });

  const thresh = Math.floor((winW * winH * 0.25) / 4);
  const dirs: Int8Array[] = Array.from({ length: xs.length * ys.length }, () => new Int8Array(frames.length));

  for (let t = 1; t < frames.length; t++) {
    const prev = lumas[t - 1];
    const curr = lumas[t];
    const up = new Int32Array((sw + 1) * (sh + 1));
    const dn = new Int32Array((sw + 1) * (sh + 1));
    for (let y = 0; y < sh; y++) {
      let ru = 0;
      let rd = 0;
      const row = y * sw;
      const curRow = (y + 1) * (sw + 1);
      const prevRow = y * (sw + 1);
      for (let x = 0; x < sw; x++) {
        const a = prev[row + x];
        const b = curr[row + x];
        const diff = b - a;
        if (Math.abs(diff) >= 0.1 && Math.min(a, b) < 0.8) {
          if (diff > 0) ru++;
          else rd++;
        }
        up[curRow + x + 1] = up[prevRow + x + 1] + ru;
        dn[curRow + x + 1] = dn[prevRow + x + 1] + rd;
      }
    }
    let wi = 0;
    const rw = winW >> 1;
    const rh = winH >> 1;
    for (const wy of ys) {
      const y0 = wy >> 1;
      const y1 = y0 + rh;
      for (const wx of xs) {
        const x0 = wx >> 1;
        const x1 = x0 + rw;
        const cUp = up[y1 * (sw + 1) + x1] - up[y0 * (sw + 1) + x1] - up[y1 * (sw + 1) + x0] + up[y0 * (sw + 1) + x0];
        const cDn = dn[y1 * (sw + 1) + x1] - dn[y0 * (sw + 1) + x1] - dn[y1 * (sw + 1) + x0] + dn[y0 * (sw + 1) + x0];
        if (cUp >= thresh) dirs[wi][t] = 1;
        else if (cDn >= thresh) dirs[wi][t] = -1;
        wi++;
      }
    }
  }

  let maxFlashes = 0;
  for (let wi = 0; wi < dirs.length; wi++) {
    const d = dirs[wi];
    for (let start = 0; start < frames.length; start += 15) {
      const end = Math.min(frames.length, start + 60);
      let last = 0;
      let transitions = 0;
      for (let t = start; t < end; t++) {
        if (d[t] !== 0 && d[t] !== last) {
          transitions++;
          last = d[t];
        }
      }
      const flashes = Math.floor(transitions / 2);
      if (flashes > maxFlashes) maxFlashes = flashes;
    }
  }
  return { maxFlashesPerSec: maxFlashes, maxRedFlashesPerSec: 0 };
}

export interface VisualDirectionProbeResult {
  // Phase 3
  instrumentDrumsVsBassDiff: number;
  instrumentPianoVsGuitarDiff: number;
  instrumentSynthVsVocalsDiff: number;
  lastInstrumentDataset: string;
  holdReleaseActive: number;
  holdReleaseTotal: number;
  holdReleaseVisualDiff: number;
  // Phase 4
  jacketDiagonalVsMonoDiff: number;
  jacketMonoChroma: number;
  jacketDiagAnisotropy: number;
  // Phase 5
  introLeftOpenLift: number;
  introRightOpenLift: number;
  repriseWingLift: number;
  peakWarpIntensity: number;
  bridgeWarpIntensity: number;
  // Phase 6
  genreMaterialsSeen: string[];
  minGenrePairwiseDiff: number;
  stillOuterDiff: number;
  wcagByGenre: Record<string, number>;
  // Showcase screenshots
  shots: Record<string, string>;
}

export async function runVisualDirectionProbe(): Promise<VisualDirectionProbeResult> {
  await ensureVfxImages();
  const mode = keyModes['4K'];
  const laneColors = laneColorsFor(BASE_SKIN, mode);
  const scroll = makeScroll();
  const shots: Record<string, string> = {};

  const createRenderer = (still = false) => {
    const canvas = makeCanvas();
    const renderer = new TrackRenderer(canvas, {
      mode,
      camera: cameraConfig.presets[cameraConfig.default],
      trackWidth: cameraConfig.trackWidth,
      trackLength: cameraConfig.trackLength,
      reducedFlash: false,
      still,
      fxQuality: 'high',
      forcePostFx: true,
      covers: { sudden: 0, hidden: 0, lift: 0 },
      skin: BASE_SKIN,
      barLines: true,
      keyBeamLength: 1,
      hitEffectSize: 'normal',
      sideNotes: 'half',
      laneColors,
    });
    renderer.resize(W, H);
    hydrateVfx(renderer);
    return { canvas, renderer };
  };

  const { canvas, renderer } = createRenderer(false);
  const richUrl = makeCoverUrl('richArt');
  const diagUrl = makeCoverUrl('diagonalNeon');
  const monoUrl = makeCoverUrl('monoSymOrb');
  const checkerUrl = makeCoverUrl('checker');

  const emptyFrame = (timeMs: number, post: NonNullable<Parameters<TrackRenderer['render']>[0]['post']>, heldLane = -1) => ({
    timeMs,
    scroll,
    notes: [] as readonly SessionNote[],
    heldNote: (l: number) => (l === heldLane ? 1 : null),
    keyDown: (l: number) => l === heldLane,
    barTimes: [0, 1600, 3200, 4800],
    fever: { active: false, multiplier: 1, remaining: 0 },
    post,
  });

  // ── 1) Phase 3: 6 Instrument Voices + Hold Fold-In Release ──────────────────
  await setBackdropAndWait(renderer, {
    coverUrl: richUrl,
    seed: 101,
    genre: 'Electronic',
    brightness: 0.35,
    reducedFlash: false,
    visualProfile: 'electronic_cyber',
  });
  const instrPixels: Record<string, Uint8ClampedArray> = {};
  const voices: InstrumentVoice[] = ['drums', 'bass', 'piano', 'guitar', 'synth', 'vocals'];
  const stagePeak = makeStage('prism', 'peak', { glow: 0.55, pulse: 0.35, lines: 0.3 });
  const dirElec = makeDirective('electronic_cyber');
  const audLoud = makeAudio(0.75, 0.8);

  for (let i = 0; i < voices.length; i++) {
    const v = voices[i];
    renderer.reset();
    const t0 = 5000 + i * 1000;
    renderer.keyPress(1, t0);
    renderer.hitEffect(1, laneColors[1], t0, 'max100', true, v);
    renderer.render(
      emptyFrame(20_000, {
        state: stagePeak,
        washColor: [0.2, 0.8, 1],
        moving: true,
        audio: audLoud,
        directive: dirElec,
        stageArena: true,
        stageSpeed: 1.0,
        noteDensity: 0.6,
        beatPulse: 0.5,
        materialIndex: 6,
      }),
      t0 + 38,
    );
    const snap = snapshot(canvas);
    instrPixels[v] = snap.pixels;
    if (v === 'drums') shots['01-p3-instrument-drums.png'] = snap.png;
    if (v === 'bass') shots['02-p3-instrument-bass-rail.png'] = snap.png;
  }
  const lastInstrumentDataset = canvas.dataset.lastInstrument ?? '';

  // Hold release geometric fold-in dissolve check
  renderer.reset();
  const basePost = {
    state: stagePeak,
    washColor: [0.2, 0.8, 1] as const,
    moving: true,
    audio: audLoud,
    directive: dirElec,
    stageArena: true,
    stageSpeed: 1.0,
    noteDensity: 0.4,
    beatPulse: 0.3,
    materialIndex: 6,
  };
  renderer.render(emptyFrame(22_000, basePost, -1), 12_000);
  const noHoldPx = readPixels(canvas);
  renderer.render(emptyFrame(22_100, basePost, 1), 12_100);
  renderer.releaseEffect(1, 12_120);
  renderer.render(emptyFrame(22_165, basePost, -1), 12_165);
  const holdRelSnap = snapshot(canvas);
  const holdRelPx = holdRelSnap.pixels;
  const holdStats = renderer.holdVfxStats;
  shots['03-p3-hold-fold-release.png'] = holdRelSnap.png;

  // ── 2) Phase 4: Jacket 9-Feature Geometry Shaping on Main Stage ─────────────
  await setBackdropAndWait(renderer, {
    coverUrl: diagUrl,
    seed: 202,
    genre: 'Electronic',
    brightness: 0.45,
    reducedFlash: false,
    visualProfile: 'electronic_cyber',
  });
  const bp = (renderer as unknown as { backdropPass: { features: { chroma: number; anisotropy: number } } }).backdropPass;
  const jacketDiagAnisotropy = bp.features.anisotropy;
  renderer.reset();
  renderer.render(
    emptyFrame(25_000, {
      ...basePost,
      state: makeStage('prism', 'peak', { glow: 0.72, pulse: 0.5 }),
      materialIndex: 6,
    }),
    15_000,
  );
  const diagPrismSnap = snapshot(canvas);
  const diagPrismPx = diagPrismSnap.pixels;
  shots['04-p4-jacket-diagonal-prism.png'] = diagPrismSnap.png;

  await setBackdropAndWait(renderer, {
    coverUrl: monoUrl,
    seed: 202,
    genre: 'Classical',
    brightness: 0.45,
    reducedFlash: false,
    visualProfile: 'classical',
  });
  const bpMono = (renderer as unknown as { backdropPass: { features: { chroma: number; anisotropy: number } } }).backdropPass;
  const jacketMonoChroma = bpMono.features.chroma;
  renderer.reset();
  renderer.render(
    emptyFrame(25_000, {
      ...basePost,
      state: makeStage('prism', 'peak', { glow: 0.72, pulse: 0.5 }),
      directive: makeDirective('classical', 0xd6e6ff, 0x7b98c4, 0xffffff),
      materialIndex: 0,
    }),
    15_000,
  );
  const monoPrismPx = readPixels(canvas);
  renderer.render(
    emptyFrame(25_000, {
      ...basePost,
      state: makeStage('drift', 'calm', { glow: 0.6, pulse: 0.25 }),
      directive: makeDirective('classical', 0xd6e6ff, 0x7b98c4, 0xffffff),
      materialIndex: 0,
    }),
    15_200,
  );
  shots['05-p4-jacket-monochrome-drift.png'] = snapshot(canvas).png;

  // ── 3) Phase 5: Intro Hand-First Opening, Reprise Resonance & Bridge Calm ───
  await setBackdropAndWait(renderer, {
    coverUrl: richUrl,
    seed: 303,
    genre: 'Trance',
    brightness: 0.35,
    reducedFlash: false,
    visualProfile: 'electronic_cyber',
  });
  renderer.reset();
  const emptyTrace: PhraseTrace = {
    firstHand: 0, occurrence: 1, dominantStem: null, accuracy: null,
    seed: 303,
    slots: new Float32Array(16),
    previous: null,
    lastHand: 0,
    lastStem: null,
    lastMs: -Infinity,
    holdUntil: -Infinity,
  };
  const introPost = {
    ...basePost,
    directive: makeDirective('electronic_cyber', 0x37e2ff, 0x8a5cff, 0xff49b8),
    materialIndex: 5,
  };
  // Frame 1: intro closed before first hit
  renderer.render(emptyFrame(1000, { ...introPost, state: makeStage('drift', 'intro', { glow: 0.55, phrase: emptyTrace, songMs: 1000 }) }), 20_000);
  const introClosedPx = readPixels(canvas);
  const introLeftClosed = meanLumaRect(introClosedPx, 20, 80, 320, 640);
  const introRightClosed = meanLumaRect(introClosedPx, W - 320, 80, W - 20, 640);

  // Frame 2..6: first hit on LEFT hand -> left wing opens faster than right wing
  const leftHitTrace: PhraseTrace = {
    firstHand: -1, occurrence: 1, dominantStem: 'other', accuracy: 1,
    seed: 303,
    slots: new Float32Array([0.9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    previous: null,
    lastHand: -1,
    lastStem: 'other',
    lastMs: 1200,
    holdUntil: 1800,
  };
  for (let step = 1; step <= 4; step++) {
    renderer.render(
      emptyFrame(1200 + step * 55, { ...introPost, state: makeStage('drift', 'intro', { glow: 0.55, phrase: leftHitTrace, songMs: 1200 + step * 55 }) }),
      20_000 + step * 55,
    );
  }
  const introOpenPx = readPixels(canvas);
  const introLeftOpenLift = meanLumaRect(introOpenPx, 20, 80, 320, 640) - introLeftClosed;
  const introRightOpenLift = meanLumaRect(introOpenPx, W - 320, 80, W - 20, 640) - introRightClosed;

  // Reprise chorus: previous chorus constellation + current overlapping resonance
  const prevChorus = new Float32Array([0.85, 0.7, 0.9, 0.5, 0.8, 0.65, 0.95, 0.75, 0.9, 0.6, 0.85, 0.7, 0.8, 0.9, 0.65, 0.85]);
  const currChorus = new Float32Array([0.95, 0.8, 0.9, 0.0, 0.9, 0.7, 1.0, 0.8, 0.95, 0.75, 0.9, 0.0, 0.85, 0.95, 0.75, 0.9]);
  const repriseTrace: PhraseTrace = {
    firstHand: -1, occurrence: 2, dominantStem: 'other', accuracy: 1,
    seed: 303,
    slots: currChorus,
    previous: prevChorus,
    lastHand: 1,
    lastStem: 'other',
    lastMs: 45_000,
    holdUntil: 46_000,
  };
  for (let step = 1; step <= 14; step++) {
    renderer.render(
      emptyFrame(45_000 + step * 80, {
        ...introPost,
        state: makeStage('kaleido', 'peak', { glow: 0.75, pulse: 0.5, lines: 0.6, phrase: repriseTrace, songMs: 45_000 + step * 80 }),
      }),
      25_000 + step * 80,
    );
  }
  const repriseSnap = snapshot(canvas);
  const reprisePx = repriseSnap.pixels;
  const peakWarpIntensity = renderer.cyberStageStats.warpIntensity;
  const repriseWingLift =
    (meanLumaRect(reprisePx, 20, 80, 340, 640) + meanLumaRect(reprisePx, W - 340, 80, W - 20, 640)) * 0.5 -
    (introLeftClosed + introRightClosed) * 0.5;
  shots['06-p5-reprise-constellation.png'] = repriseSnap.png;

  // Bridge ('break'): warp speed lines clear while sustained hold + traces remain
  for (let step = 1; step <= 18; step++) {
    renderer.render(
      emptyFrame(52_000 + step * 80, {
        ...introPost,
        state: makeStage('drift', 'break', { glow: 0.35, pulse: 0.15, lines: 0.35, phrase: repriseTrace, songMs: 52_000 + step * 80 }),
        audio: makeAudio(0.3, 0.2),
      }, 0),
      28_000 + step * 80,
    );
  }
  const bridgeWarpIntensity = renderer.cyberStageStats.warpIntensity;
  shots['07-p5-bridge-calm.png'] = snapshot(canvas).png;

  // ── 4) Phase 6: 8 Genre Visual Worlds + Still 0/255 + WCAG Gate ─────────────
  const genreSpecs: { mat: StageMaterial; genre: string; profile: VisualProfile; scene: StageState['backdrop']; pri: number; acc: number; shot?: string }[] = [
    { mat: 'water', genre: 'Classical', profile: 'classical', scene: 'drift', pri: 0x9fd0ff, acc: 0xffffff, shot: '08-p6-genre-classical-water.png' },
    { mat: 'brass', genre: 'Jazz', profile: 'jazz_lounge', scene: 'drift', pri: 0xffb85c, acc: 0xffe4a0, shot: '09-p6-genre-jazz-brass.png' },
    { mat: 'silk', genre: 'Ballad', profile: 'melodic_pop', scene: 'drift', pri: 0xc29cff, acc: 0xffa8de },
    { mat: 'windows', genre: 'City Pop', profile: 'melodic_pop', scene: 'prism', pri: 0x45d4ff, acc: 0xff52a8, shot: '10-p6-genre-citypop-windows.png' },
    { mat: 'metal', genre: 'Metal', profile: 'melodic_pop', scene: 'prism', pri: 0xff6b3d, acc: 0xffd27a, shot: '11-p6-genre-rock-metal.png' },
    { mat: 'facets', genre: 'Trance', profile: 'electronic_cyber', scene: 'kaleido', pri: 0x48e5ff, acc: 0xb966ff },
    { mat: 'circuit', genre: 'Hardcore', profile: 'electronic_cyber', scene: 'tunnel', pri: 0x00f0ff, acc: 0xff2a88 },
    { mat: 'breaks', genre: 'Drum & Bass', profile: 'electronic_cyber', scene: 'tunnel', pri: 0x3cff9e, acc: 0x22d0ff, shot: '12-p6-genre-dnb-breaks.png' },
  ];

  const genrePixels: Uint8ClampedArray[] = [];
  const genreMaterialsSeen: string[] = [];
  for (let i = 0; i < genreSpecs.length; i++) {
    const g = genreSpecs[i];
    await setBackdropAndWait(renderer, {
      coverUrl: richUrl,
      seed: 404,
      genre: g.genre,
      brightness: 0.42,
      reducedFlash: false,
      visualProfile: g.profile,
    });
    renderer.reset();
    const st = makeStage(g.scene, 'peak', { glow: 0.72, pulse: 0.45, lines: 0.5, phrase: repriseTrace, songMs: 36_000 });
    const dir = makeDirective(g.profile, g.pri, 0x6b5bff, g.acc);
    for (let k = 0; k < 4; k++) {
      renderer.render(
        emptyFrame(36_000 + k * 40, {
          state: st,
          washColor: [0.25, 0.75, 1],
          moving: true,
          audio: audLoud,
          directive: dir,
          stageArena: true,
          stageSpeed: 1.0,
          noteDensity: 0.7,
          beatPulse: 0.5,
          materialIndex: materials.indexOf(g.mat),
        }),
        40_000 + i * 1000 + k * 40,
      );
    }
    genreMaterialsSeen.push(canvas.dataset.stageMaterial ?? '');
    const gSnap = snapshot(canvas);
    genrePixels.push(gSnap.pixels);
    if (g.shot) shots[g.shot] = gSnap.png;
  }

  let minGenrePairwiseDiff = Infinity;
  for (let i = 0; i < genrePixels.length; i++) {
    for (let j = i + 1; j < genrePixels.length; j++) {
      // Compare both left & right outer wings where genre architecture & particles live
      const d =
        (meanDiff(genrePixels[i], genrePixels[j], 0, 40, 380, H - 40) +
          meanDiff(genrePixels[i], genrePixels[j], W - 380, 40, W, H - 40)) *
        0.5;
      if (d < minGenrePairwiseDiff) minGenrePairwiseDiff = d;
    }
  }

  // Still mode (prefers-reduced-motion) must freeze outer wing & particles completely
  const stillRig = createRenderer(true);
  await setBackdropAndWait(stillRig.renderer, {
    coverUrl: richUrl,
    seed: 505,
    genre: 'City Pop',
    brightness: 0.45,
    reducedFlash: false,
    still: true,
    visualProfile: 'melodic_pop',
  });
  const stillPost = {
    state: makeStage('prism', 'peak', { glow: 0.75, pulse: 0.6, lines: 0.7, phrase: repriseTrace, songMs: 30_000 }),
    washColor: [0.3, 0.8, 1] as const,
    moving: true,
    audio: audLoud,
    directive: makeDirective('melodic_pop'),
    stageArena: true,
    stageSpeed: 1.4,
    noteDensity: 0.85,
    beatPulse: 0.8,
    materialIndex: 3,
  };
  stillRig.renderer.render(emptyFrame(30_000, stillPost), 50_000);
  const stillA = readPixels(stillRig.canvas);
  stillRig.renderer.render(emptyFrame(30_250, { ...stillPost, audio: makeAudio(0.1, 0.05), beatPulse: 0.1 }), 50_250);
  const stillB = readPixels(stillRig.canvas);
  const stillOuterDiff =
    (meanDiff(stillA, stillB, 0, 40, 360, H - 40) + meanDiff(stillA, stillB, W - 360, 40, W, H - 40)) * 0.5;
  stillRig.renderer.dispose();
  stillRig.canvas.remove();

  // WCAG 2.3.1 60fps 2-second worst-case high-contrast checker probe across key upgraded genres
  const wcagByGenre: Record<string, number> = {};
  const wcagConfigs: { key: string; genre: string; mat: StageMaterial; profile: VisualProfile; scene: StageState['backdrop']; brightness: number }[] = [
    { key: 'water-b100', genre: 'Classical', mat: 'water', profile: 'classical', scene: 'drift', brightness: 1.0 },
    { key: 'brass-b100', genre: 'Jazz', mat: 'brass', profile: 'jazz_lounge', scene: 'prism', brightness: 1.0 },
    { key: 'windows-b035', genre: 'City Pop', mat: 'windows', profile: 'melodic_pop', scene: 'prism', brightness: 0.35 },
    { key: 'metal-b100', genre: 'Metal', mat: 'metal', profile: 'melodic_pop', scene: 'kaleido', brightness: 1.0 },
    { key: 'breaks-b035', genre: 'Drum & Bass', mat: 'breaks', profile: 'electronic_cyber', scene: 'tunnel', brightness: 0.35 },
  ];
  for (const cfg of wcagConfigs) {
    await setBackdropAndWait(renderer, {
      coverUrl: checkerUrl,
      seed: 707,
      genre: cfg.genre,
      brightness: cfg.brightness,
      reducedFlash: false,
      visualProfile: cfg.profile,
    });
    renderer.reset();
    const dir = makeDirective(cfg.profile);
    const frames: Uint8ClampedArray[] = [];
    const baseT = 60_000;
    // 120 frames = 2.0s @ 60fps with 150 BPM kick pulses + active reprise constellation
    for (let f = 0; f < 120; f++) {
      const tMs = baseT + f * (1000 / 60);
      const beatPhase = ((f * (1000 / 60)) % 400) / 400;
      const kick = Math.exp(-beatPhase * 5.0);
      const st = makeStage(cfg.scene, 'peak', {
        glow: 0.78,
        pulse: 0.85 * kick,
        lines: 0.6,
        phrase: { ...repriseTrace, lastMs: tMs - beatPhase * 400 },
        songMs: tMs,
      });
      renderer.render(
        emptyFrame(tMs, {
          state: st,
          washColor: [0.3, 0.8, 1],
          moving: true,
          audio: makeAudio(0.45 + 0.55 * kick, kick),
          directive: dir,
          stageArena: true,
          stageSpeed: 1.5,
          noteDensity: 0.85,
          beatPulse: kick,
          materialIndex: materials.indexOf(cfg.mat),
        }),
        tMs,
      );
      frames.push(readPixels(canvas));
    }
    const { maxFlashesPerSec } = measureWcagFlashRate(frames);
    wcagByGenre[cfg.key] = maxFlashesPerSec;
  }

  renderer.dispose();
  canvas.remove();

  return {
    instrumentDrumsVsBassDiff: meanDiff(instrPixels.drums, instrPixels.bass, 280, 260, W - 280, H - 40),
    instrumentPianoVsGuitarDiff: meanDiff(instrPixels.piano, instrPixels.guitar, 280, 260, W - 280, H - 40),
    instrumentSynthVsVocalsDiff: meanDiff(instrPixels.synth, instrPixels.vocals, 280, 260, W - 280, H - 40),
    lastInstrumentDataset,
    holdReleaseActive: holdStats.activeReleases,
    holdReleaseTotal: holdStats.totalReleases,
    holdReleaseVisualDiff: meanDiff(noHoldPx, holdRelPx, 420, 420, 760, 620),
    jacketDiagonalVsMonoDiff: meanDiff(diagPrismPx, monoPrismPx, 0, 40, W, H - 40),
    jacketMonoChroma,
    jacketDiagAnisotropy,
    introLeftOpenLift,
    introRightOpenLift,
    repriseWingLift,
    peakWarpIntensity,
    bridgeWarpIntensity,
    genreMaterialsSeen,
    minGenrePairwiseDiff,
    stillOuterDiff,
    wcagByGenre,
    shots,
  };
}
