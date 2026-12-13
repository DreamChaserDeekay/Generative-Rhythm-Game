import * as THREE from 'three';
import { cameraConfig, keyModes } from '../src/engine/config';
import { ScrollModel } from '../src/engine/scroll';
import type { SessionNote } from '../src/engine/session';
import { TempoMap } from '../src/engine/tempo';
import { context2d, drawingCanvas, paintCanvas } from '../src/render/paintCanvas';
import { PostPipeline } from '../src/render/postFx';
import { BASE_SKIN, laneColorsFor } from '../src/render/skins';
import { StageBackdropPass } from '../src/render/stageBackdropPass';
import { TrackRenderer } from '../src/render/TrackRenderer';
import { restState, type StageState } from '../src/stage/sample';

export interface SwatchCheck {
  name: string;
  sdr: [number, number, number];
  hdrOpaque: [number, number, number];
  hdrTransparent: [number, number, number];
  maxDiffOpaque: number;
  maxDiffTransparent: number;
}

export interface PostFxProbeResult {
  swatches: SwatchCheck[];
  judgeLineMaxShift1080p: number;
  backdropShockwaveDiff: number;
  sdrHalo: [number, number, number, number];
  hdrHalo: [number, number, number, number];
  transHalo: [number, number, number, number];
  transEmpty: [number, number, number, number];
  maxRbDiff: number;
  borderLeft: [number, number, number, number];
  borderRight: [number, number, number, number];
  interior: [number, number, number, number];
  backdropResHigh: string;
  backdropResUltra: string;
  backdropResMedium: string;
  bloomPng: string;
  fxPng: string;
}

export interface SameFrameCompareResult {
  noteMaxDiff: number;
  noteMeanDiff: number;
  gearMaxDiff: number;
  gearMeanDiff: number;
  judgeBloomLift: number;
  hdrPng: string;
  sdrPng: string;
}

function readCanvas(canvas: HTMLCanvasElement, w: number, h: number): Uint8ClampedArray {
  const copy = paintCanvas();
  copy.width = w;
  copy.height = h;
  const g = context2d(copy);
  g.drawImage(canvas, 0, 0, w, h);
  return g.getImageData(0, 0, w, h).data;
}

function pxAt(buf: Uint8ClampedArray, w: number, x: number, y: number): [number, number, number, number] {
  const i = (Math.round(y) * w + Math.round(x)) * 4;
  return [buf[i], buf[i + 1], buf[i + 2], buf[i + 3]];
}

/**
 * Comprehensive GPU pixel verification harness for Phase 1 Split-Pass HDR Pipeline (E2E only).
 * Verifies:
 *   1. Exact 1:1 SDR color & alpha-blending fidelity on all 6 benchmark swatches (opaque & transparent modes).
 *   2. Judge-line stability (<= 1px at 1080p) across 0..400ms of drop shockwave while backdrop visibly refracts.
 *   3. Strict Selective Dual-Kawase Bloom (0 bleed on SDR notes, vivid halo on HDR emitters & transparent BGA).
 *   4. Edge-safe Radial Chromatic Aberration (zero black edge bands).
 *   5. `backdropMaxPx` target resolution cap enforcement across ultra/high/medium.
 */
export function runPostFxProbe(): PostFxProbeResult {
  const W = 640;
  const H = 360;
  const canvas = drawingCanvas();
  canvas.width = W;
  canvas.height = H;
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(W, H, false);
  renderer.autoClear = false;

  const post = new PostPipeline(renderer, { quality: 'ultra', force: true });
  post.resize(W, H, 1);
  post.warm(renderer);

  const cam = new THREE.OrthographicCamera(-W / 2, W / 2, H / 2, -H / 2, -10, 10);

  // ── 1) All 6 SDR Color & sRGB Alpha-Blending Swatches (Direct SDR vs Split-Pass HDR Opaque vs Transparent) ──
  const swatchScene = new THREE.Scene();
  const swW = 80;
  const swH = 120;
  const swGeo = new THREE.PlaneGeometry(swW, swH);
  const swMats: THREE.Material[] = [];
  const addQuad = (x: number, color: number, opacity = 1, z = 0) => {
    const m = new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, depthWrite: false });
    swMats.push(m);
    const mesh = new THREE.Mesh(swGeo, m);
    mesh.position.set(x, 0, z);
    swatchScene.add(mesh);
  };
  const xs = [-250, -150, -50, 50, 150, 250];
  const names = ['white 255', 'cyan #37e2ff', 'yellow #ffd633', 'grey128 + black50%', 'grey128 + black75%', 'dark38 + white30%'];
  addQuad(xs[0], 0xffffff, 1, 0);
  addQuad(xs[1], 0x37e2ff, 1, 0);
  addQuad(xs[2], 0xffd633, 1, 0);
  addQuad(xs[3], 0x808080, 1, 0);
  addQuad(xs[3], 0x000000, 0.5, 1);
  addQuad(xs[4], 0x808080, 1, 0);
  addQuad(xs[4], 0x000000, 0.75, 1);
  addQuad(xs[5], 0x262626, 1, 0);
  addQuad(xs[5], 0xffffff, 0.3, 1);

  const emptyBloom = new THREE.Scene();
  // Pure SDR direct
  renderer.setRenderTarget(null);
  renderer.setClearColor(0x000000, 1);
  renderer.clear();
  renderer.render(swatchScene, cam);
  const sdrBuf = readCanvas(canvas, W, H);

  // Split-pass HDR opaque backdrop (black backdrop) + direct SDR scene + empty bloom
  const neutralParams = (opaqueBackdrop: boolean) => ({
    stage: null,
    washColor: [0.22, 0.89, 1] as const,
    centerX: 0.5,
    centerY: 0.5,
    opaqueBackdrop,
    reducedFlash: false,
    still: false,
    cssHeight: H,
    perfNow: 1000,
    moving: false,
  });
  post.beginBackdrop(renderer);
  renderer.setRenderTarget(null);
  renderer.setClearColor(0x000000, 1);
  renderer.clear();
  post.presentBackdrop(renderer, neutralParams(true));
  renderer.render(swatchScene, cam);
  if (post.beginBloom(renderer, true)) {
    renderer.render(emptyBloom, cam);
    post.finishBloom(renderer, neutralParams(true));
  }
  const hdrOpaqueBuf = readCanvas(canvas, W, H);

  // Split-pass HDR transparent BGA mode + direct SDR scene + empty bloom
  renderer.setRenderTarget(null);
  renderer.setClearColor(0x000000, 0);
  renderer.clear();
  renderer.render(swatchScene, cam);
  if (post.beginBloom(renderer, false)) {
    renderer.render(emptyBloom, cam);
    post.finishBloom(renderer, neutralParams(false));
  }
  const hdrTransBuf = readCanvas(canvas, W, H);

  const swatches: SwatchCheck[] = xs.map((x, idx) => {
    const sx = W / 2 + x;
    const s = pxAt(sdrBuf, W, sx, H / 2);
    const o = pxAt(hdrOpaqueBuf, W, sx, H / 2);
    const t = pxAt(hdrTransBuf, W, sx, H / 2);
    return {
      name: names[idx],
      sdr: [s[0], s[1], s[2]],
      hdrOpaque: [o[0], o[1], o[2]],
      hdrTransparent: [t[0], t[1], t[2]],
      maxDiffOpaque: Math.max(Math.abs(s[0] - o[0]), Math.abs(s[1] - o[1]), Math.abs(s[2] - o[2])),
      maxDiffTransparent: Math.max(Math.abs(s[0] - t[0]), Math.abs(s[1] - t[1]), Math.abs(s[2] - t[2])),
    };
  });

  // ── 2) Drop Shockwave Judge-Line Stability (0..400ms at 1080p scale) + Backdrop Refraction Proof ──
  const backdrop = new StageBackdropPass({ coverUrl: null, seed: 7, brightness: 1, reducedFlash: false, still: false });
  backdrop.setCenter(0.5, 0.08);
  const judgeScene = new THREE.Scene();
  const judgeYScreen = Math.round(H * 0.72); // exact judgeLineY = 72%
  const judgeWorldY = H / 2 - judgeYScreen;
  const judgeBarGeo = new THREE.PlaneGeometry(W * 0.5, 4);
  const judgeBarMat = new THREE.MeshBasicMaterial({ color: 0xff2b3b, toneMapped: false });
  const judgeBar = new THREE.Mesh(judgeBarGeo, judgeBarMat);
  judgeBar.position.set(0, judgeWorldY, 1);
  judgeScene.add(judgeBar);

  const measureJudgeCentroid = (buf: Uint8ClampedArray): number => {
    let sumY = 0;
    let sumW = 0;
    for (let y = judgeYScreen - 20; y <= judgeYScreen + 20; y++) {
      const [r, g, b] = pxAt(buf, W, W / 2, y);
      // Red channel excess isolates the red judge bar cleanly from any backdrop color
      const w = Math.max(0, r - Math.max(g, b) - 80);
      sumY += y * w;
      sumW += w;
    }
    return sumW > 0 ? sumY / sumW : NaN;
  };

  const renderDropAt = (ms: number): Uint8ClampedArray => {
    // Drop burst envelope matches show.ts dropHit (720ms burst)
    const p = ms <= 0 ? 0 : Math.min(1, ms / 720);
    const burst = ms <= 0 ? 0 : 1 - (1 - p) ** 2;
    const burstLight = ms <= 0 ? 0 : (1 - p) ** 1.4;
    const state: StageState = {
      ...restState(),
      backdrop: 'prism',
      backdropFrom: 'prism',
      glow: 0.85,
      burst,
      burstLight,
    };
    const params = {
      stage: state,
      washColor: [0.22, 0.89, 1] as const,
      centerX: 0.5,
      centerY: 0.92,
      opaqueBackdrop: true,
      reducedFlash: false,
      still: false,
      cssHeight: H,
      perfNow: 1000,
      moving: false,
    };
    post.beginBackdrop(renderer);
    backdrop.render(renderer, state, W / H, 1000, false, 1.0);
    renderer.setRenderTarget(null);
    renderer.setClearColor(0x000000, 1);
    renderer.clear();
    post.presentBackdrop(renderer, params);
    renderer.render(judgeScene, cam);
    return readCanvas(canvas, W, H);
  };

  const baseDropBuf = renderDropAt(0);
  const baseCentroid = measureJudgeCentroid(baseDropBuf);
  let judgeLineMaxShift1080p = 0;
  let backdropShockwaveDiff = 0;
  for (const ms of [80, 120, 160, 240, 320, 400]) {
    const buf = renderDropAt(ms);
    const shiftPx = Math.abs(measureJudgeCentroid(buf) - baseCentroid) * (1080 / H);
    judgeLineMaxShift1080p = Math.max(judgeLineMaxShift1080p, shiftPx);
    if (ms === 120) {
      // Sample backdrop ring outside the judge bar (left flank, y = H * 0.45) to verify shockwave refracts backdrop
      for (let x = 24; x < 140; x += 6) {
        const a = pxAt(baseDropBuf, W, x, H * 0.45);
        const b = pxAt(buf, W, x, H * 0.45);
        backdropShockwaveDiff = Math.max(backdropShockwaveDiff, Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
      }
    }
  }

  // ── 3) Strict Selective Dual-Kawase Bloom (SDR bar left = 0 halo vs HDR emitter bar right = lush halo) ──
  const sdrBarScene = new THREE.Scene();
  const bloomBarScene = new THREE.Scene();
  const barGeo = new THREE.PlaneGeometry(76, 180);
  const sdrBarMat = new THREE.MeshBasicMaterial({ color: 0x37e2ff });
  const leftBar = new THREE.Mesh(barGeo, sdrBarMat);
  leftBar.position.set(-160, 0, 0);
  sdrBarScene.add(leftBar);

  const rightBar = new THREE.Mesh(barGeo, sdrBarMat);
  rightBar.position.set(160, 0, 0);
  sdrBarScene.add(rightBar);

  const hdrEmitMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color().setRGB(0.25, 2.0, 2.8),
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const rightEmit = new THREE.Mesh(barGeo, hdrEmitMat);
  rightEmit.position.set(160, 0, 0);
  bloomBarScene.add(rightEmit);

  const drawBloomProof = (opaque: boolean) => {
    renderer.setRenderTarget(null);
    renderer.setClearColor(0x000000, opaque ? 1 : 0);
    renderer.clear();
    renderer.render(sdrBarScene, cam);
    if (post.beginBloom(renderer, false)) {
      renderer.render(bloomBarScene, cam);
      post.finishBloom(renderer, neutralParams(opaque));
    }
    return readCanvas(canvas, W, H);
  };

  const bloomBuf = drawBloomProof(true);
  const bloomPng = canvas.toDataURL('image/png');
  const sdrHalo = pxAt(bloomBuf, W, 212, H / 2); // 14px outside SDR bar right edge
  const hdrHalo = pxAt(bloomBuf, W, 428, H / 2); // 14px outside HDR bar left edge

  const transBuf = drawBloomProof(false);
  const transHalo = pxAt(transBuf, W, 428, H / 2);
  const transEmpty = pxAt(transBuf, W, 20, 20);

  // ── 4) Edge-Safe Radial Chromatic Aberration + Backdrop Shockwave Proof ──
  const gridScene = new THREE.Scene();
  const bgGeo = new THREE.PlaneGeometry(W, H);
  const bgMat = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.22, 0.24, 0.3), toneMapped: false });
  gridScene.add(new THREE.Mesh(bgGeo, bgMat));
  const stripeGeo = new THREE.PlaneGeometry(8, H);
  const stripeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.9, 0.9, 0.9), toneMapped: false });
  for (let x = -280; x <= 280; x += 56) {
    const m = new THREE.Mesh(stripeGeo, stripeMat);
    m.position.set(x, 0, 1);
    gridScene.add(m);
  }
  const drawBackdropGrid = (chroma: number) => {
    post.beginBackdrop(renderer);
    renderer.render(gridScene, cam);
    renderer.setRenderTarget(null);
    renderer.setClearColor(0x000000, 1);
    renderer.clear();
    post.presentBackdrop(renderer, {
      stage: chroma > 0 ? { ...restState(), chroma } : null,
      washColor: [0.2, 0.85, 1],
      centerX: 0.5,
      centerY: 0.5,
      opaqueBackdrop: true,
      reducedFlash: false,
      still: false,
      cssHeight: H,
      perfNow: 1000,
      moving: false,
    });
    return readCanvas(canvas, W, H);
  };
  const gridPlain = drawBackdropGrid(0);
  const gridFx = drawBackdropGrid(14);
  const fxPng = canvas.toDataURL('image/png');

  let maxRbDiff = 0;
  for (let x = 28; x <= 56; x++) {
    const [r, , b] = pxAt(gridFx, W, x, H / 2);
    maxRbDiff = Math.max(maxRbDiff, Math.abs(r - b));
  }
  const borderLeft = pxAt(gridFx, W, 0, H / 2);
  const borderRight = pxAt(gridFx, W, W - 1, H / 2);
  const interior = pxAt(gridPlain, W, 14, H / 2);

  // ── 5) `backdropMaxPx` Target Resolution Cap Enforcement across high / ultra / medium ──
  post.setQuality('high');
  post.resize(2560, 1440, 1); // 2560x1440 physical -> must cap at 1920x1080
  const backdropResHigh = post.backdropResolution;
  post.setQuality('ultra');
  post.resize(3840, 2160, 1); // 3840x2160 physical -> must cap at 2560x1440
  const backdropResUltra = post.backdropResolution;
  post.setQuality('medium');
  post.resize(1920, 1080, 1); // 1920x1080 physical -> must cap at 1280x720
  const backdropResMedium = post.backdropResolution;

  swGeo.dispose();
  for (const m of swMats) m.dispose();
  judgeBarGeo.dispose();
  judgeBarMat.dispose();
  barGeo.dispose();
  sdrBarMat.dispose();
  hdrEmitMat.dispose();
  bgGeo.dispose();
  bgMat.dispose();
  stripeGeo.dispose();
  stripeMat.dispose();
  backdrop.dispose();
  post.dispose();
  renderer.dispose();

  return {
    swatches,
    judgeLineMaxShift1080p,
    backdropShockwaveDiff,
    sdrHalo,
    hdrHalo,
    transHalo,
    transEmpty,
    maxRbDiff,
    borderLeft,
    borderRight,
    interior,
    backdropResHigh,
    backdropResUltra,
    backdropResMedium,
    bloomPng,
    fxPng,
  };
}

/**
 * Renders the REAL TrackRenderer (actual notes, long notes, lane tints, bar lines, judge line & standard gear)
 * at the EXACT same frozen song timestamp (stageFx off / neutral) in `fxQuality: 'high'` vs `fxQuality: 'low'`
 * and measures exact pixel differences in the note field and gear panel.
 */
export function runSameFrameTrackCompare(): SameFrameCompareResult {
  const W = 1280;
  const H = 720;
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
  // Rich mix of taps & long notes spanning the visible track above the judge line (timeMs = 5000)
  const mk = (index: number, lane: number, t: number, type: 'tap' | 'hold', endT = t): SessionNote => ({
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
    mk(0, 0, 5250, 'tap'),
    mk(1, 1, 5380, 'hold', 5850),
    mk(2, 2, 5520, 'tap'),
    mk(3, 3, 5680, 'tap'),
    mk(4, 0, 5900, 'tap'),
    mk(5, 2, 5900, 'tap'),
  ];

  const renderTrack = (fxQuality: 'high' | 'low'): { pixels: Uint8ClampedArray; png: string } => {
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
      fxQuality,
      forcePostFx: true,
      covers: { sudden: 0, hidden: 0, lift: 0 },
      skin: BASE_SKIN,
      barLines: true,
      keyBeamLength: 1,
      hitEffectSize: 'normal',
      sideNotes: 'half',
      laneColors: laneColorsFor(BASE_SKIN, mode),
    });
    tr.resize(W, H);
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
    tr.render(frame, 1000);
    tr.render(frame, 1016);
    const pixels = readCanvas(canvas, W, H);
    const png = canvas.toDataURL('image/png');
    tr.dispose();
    return { pixels, png };
  };

  const hdr = renderTrack('high');
  const sdr = renderTrack('low');

  // Compare falling-note & lane field (center 360px wide, y in [80..450], well above the judge line at y ≈ 518)
  let noteMaxDiff = 0;
  let noteSum = 0;
  let noteCount = 0;
  for (let y = 80; y <= 450; y += 2) {
    for (let x = W / 2 - 180; x <= W / 2 + 180; x += 2) {
      const a = pxAt(hdr.pixels, W, x, y);
      const b = pxAt(sdr.pixels, W, x, y);
      const d = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
      noteMaxDiff = Math.max(noteMaxDiff, d);
      noteSum += d;
      noteCount++;
    }
  }

  // Compare lower gear/deck body (center 420px wide, y in [575..710], below the judge line + deck gap)
  let gearMaxDiff = 0;
  let gearSum = 0;
  let gearCount = 0;
  for (let y = 575; y <= 710; y += 2) {
    for (let x = W / 2 - 210; x <= W / 2 + 210; x += 2) {
      const a = pxAt(hdr.pixels, W, x, y);
      const b = pxAt(sdr.pixels, W, x, y);
      const d = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
      gearMaxDiff = Math.max(gearMaxDiff, d);
      gearSum += d;
      gearCount++;
    }
  }

  // Verify the judge line itself (y ≈ 518) visibly gains selective HDR neon bloom in `high` vs `low`
  let judgeBloomLift = 0;
  for (let y = 505; y <= 532; y++) {
    for (let x = W / 2 - 180; x <= W / 2 + 180; x += 8) {
      const a = pxAt(hdr.pixels, W, x, y);
      const b = pxAt(sdr.pixels, W, x, y);
      judgeBloomLift = Math.max(judgeBloomLift, a[1] - b[1], a[2] - b[2]);
    }
  }

  return {
    noteMaxDiff,
    noteMeanDiff: noteSum / Math.max(1, noteCount),
    gearMaxDiff,
    gearMeanDiff: gearSum / Math.max(1, gearCount),
    judgeBloomLift,
    hdrPng: hdr.png,
    sdrPng: sdr.png,
  };
}
