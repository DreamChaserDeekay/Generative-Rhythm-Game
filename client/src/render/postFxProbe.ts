import * as THREE from 'three';
import { context2d, drawingCanvas, paintCanvas } from './paintCanvas';
import { PostPipeline } from './postFx';
import { restState, type StageState } from '../stage/sample';

export interface PostFxProbeResult {
  sdrHalo: [number, number, number, number];
  hdrHalo: [number, number, number, number];
  sdrCenter: [number, number, number, number];
  hdrCenter: [number, number, number, number];
  transHalo: [number, number, number, number];
  transEmpty: [number, number, number, number];
  maxRbDiff: number;
  borderLeft: [number, number, number, number];
  borderRight: [number, number, number, number];
  interior: [number, number, number, number];
  ringDiff: number;
  centerDiff: number;
  bloomPng: string;
  fxPng: string;
}

/**
 * E2E-only GPU pixel verification harness for Phase 1 PostPipeline.
 * Never imported by production code (0 bytes in bundle).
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

  const readPixels = (): Uint8ClampedArray => {
    const copy = paintCanvas();
    copy.width = W;
    copy.height = H;
    const g = context2d(copy);
    g.drawImage(canvas, 0, 0);
    return g.getImageData(0, 0, W, H).data;
  };
  const pxAt = (buf: Uint8ClampedArray, x: number, y: number): [number, number, number, number] => {
    const i = (Math.round(y) * W + Math.round(x)) * 4;
    return [buf[i], buf[i + 1], buf[i + 2], buf[i + 3]];
  };

  // --- Scene A: SDR cyan bar on left (0.72 linear = SDR note) vs HDR cyan bar on right (3.0 linear = HDR judge/hit) ---
  const scene = new THREE.Scene();
  const cam = new THREE.OrthographicCamera(-W / 2, W / 2, H / 2, -H / 2, -10, 10);
  const barGeo = new THREE.PlaneGeometry(76, 180);

  const sdrMat = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.05, 0.55, 0.72), toneMapped: false });
  const sdrMesh = new THREE.Mesh(barGeo, sdrMat);
  sdrMesh.position.set(-160, 0, 0);
  scene.add(sdrMesh);

  const hdrMat = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.25, 2.2, 3.0), toneMapped: false });
  const hdrMesh = new THREE.Mesh(barGeo, hdrMat);
  hdrMesh.position.set(160, 0, 0);
  scene.add(hdrMesh);

  const drawWith = (stage: StageState | null, opaqueBackdrop: boolean) => {
    post.beginScene(renderer, opaqueBackdrop);
    renderer.render(scene, cam);
    post.finishScene(renderer, {
      stage,
      washColor: [0.15, 0.85, 1],
      centerX: 0.5,
      centerY: 0.5,
      opaqueBackdrop,
      reducedFlash: false,
      still: false,
      cssHeight: H,
      perfNow: 1000,
      moving: false,
    });
    return readPixels();
  };

  // 1) Selective Dual-Kawase Bloom test (opaque dark background)
  const bloomBuf = drawWith(null, true);
  const bloomPng = canvas.toDataURL('image/png');
  // Left SDR bar spans x in [122..198]; check 14px outside its right edge (x = 212)
  const sdrHalo = pxAt(bloomBuf, 212, H / 2);
  // Right HDR bar spans x in [442..518]; check 14px outside its left edge (x = 428)
  const hdrHalo = pxAt(bloomBuf, 428, H / 2);
  // Center of SDR bar keeps exact linear->sRGB identity
  const sdrCenter = pxAt(bloomBuf, 160, H / 2);
  // Center of HDR bar rolls off cleanly to bright luminous cyan-white
  const hdrCenter = pxAt(bloomBuf, 480, H / 2);

  // 2) Transparent BGA mode (opaqueBackdrop: false): bloom halo over alpha=0 stays visible with valid premultiplied alpha
  const transBuf = drawWith(null, false);
  const transHalo = pxAt(transBuf, 428, H / 2);
  const transEmpty = pxAt(transBuf, 20, 20);

  // 3) Edge-safe Radial Chromatic Aberration + Shockwave test (grid scene filling full frame including edges)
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

  const drawGrid = (stage: StageState | null) => {
    post.beginScene(renderer, true);
    renderer.render(gridScene, cam);
    post.finishScene(renderer, {
      stage,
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
    return readPixels();
  };

  const gridPlain = drawGrid(null);
  const caStage: StageState = { ...restState(), chroma: 14, burst: 0.35, burstLight: 1.0 };
  const gridFx = drawGrid(caStage);
  const fxPng = canvas.toDataURL('image/png');

  let maxRbDiff = 0;
  for (let x = 28; x <= 56; x++) {
    const [r, , b] = pxAt(gridFx, x, H / 2);
    maxRbDiff = Math.max(maxRbDiff, Math.abs(r - b));
  }
  const borderLeft = pxAt(gridFx, 0, H / 2);
  const borderRight = pxAt(gridFx, W - 1, H / 2);
  const interior = pxAt(gridPlain, 14, H / 2);

  const shockOnly = drawGrid({ ...restState(), chroma: 0, burst: 0.32, burstLight: 1.0 });
  let ringDiff = 0;
  for (let x = 170; x <= 260; x++) {
    const a = pxAt(gridPlain, x, H / 2);
    const b = pxAt(shockOnly, x, H / 2);
    ringDiff = Math.max(ringDiff, Math.abs(a[0] - b[0]));
  }
  const centerPlain = pxAt(gridPlain, W / 2, H / 2);
  const centerShock = pxAt(shockOnly, W / 2, H / 2);

  barGeo.dispose();
  sdrMat.dispose();
  hdrMat.dispose();
  bgGeo.dispose();
  bgMat.dispose();
  stripeGeo.dispose();
  stripeMat.dispose();
  post.dispose();
  renderer.dispose();

  return {
    sdrHalo,
    hdrHalo,
    sdrCenter,
    hdrCenter,
    transHalo,
    transEmpty,
    maxRbDiff,
    borderLeft,
    borderRight,
    interior,
    ringDiff,
    centerDiff: Math.abs(centerPlain[0] - centerShock[0]),
    bloomPng,
    fxPng,
  };
}
