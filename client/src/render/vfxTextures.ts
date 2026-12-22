import * as THREE from 'three';
import { context2d, paintCanvas, type PaintCanvas } from './paintCanvas';
import { picture } from './pictures';

/**
 * Runtime loader & procedural canvas fallback for Phase 2 VFX texture atlases
 * (`client/public/vfx/{vfx_noise,vfx_flow,vfx_ring,vfx_flare}.webp`).
 *
 * Immediately provides valid GPU textures on frame 0 (synthesized once on offscreen PaintCanvas)
 * so shaders compile and render with zero flicker or wait, then seamlessly upgrades each texture
 * in-place once the 1K WebP asset finishes decoding.
 */

export interface VfxTextureSet {
  /** Seamless tileable RGB atlas: R=fBM plasma, G=electric caustic ridges, B=micro-sparkle grain. */
  noise: THREE.Texture;
  /** Seamless tileable RGB flowmap: RG=curl UV flow vector (0.5=neutral), B=vertical energy ribbons. */
  flow: THREE.Texture;
  /** Radial shockwave ring mask (pure black borders, crisp double blast crest + spokes). */
  ring: THREE.Texture;
  /** Horizontal anamorphic optical lens flare (Airy star core + razor-thin horizontal light blade). */
  flare: THREE.Texture;
  /** Re-uploads procedural/loaded pixels after a WebGL context loss & recovery. */
  onContextRestored(): void;
  /** Releases all GPU texture resources. */
  dispose(): void;
}

const BASE_URL = (typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL) || '/';
const VFX_BASE = `${BASE_URL.replace(/\/?$/, '/')}vfx`;
/** Where each of the set's pictures is. */
export const VFX_URLS = {
  noise: `${VFX_BASE}/vfx_noise.webp`,
  flow: `${VFX_BASE}/vfx_flow.webp`,
  ring: `${VFX_BASE}/vfx_ring.webp`,
  flare: `${VFX_BASE}/vfx_flare.webp`,
} as const;

function paintFallbackNoise(canvas: PaintCanvas): void {
  const n = 128;
  canvas.width = n;
  canvas.height = n;
  const g = context2d(canvas);
  const img = g.createImageData(n, n);
  const d = img.data;
  for (let y = 0; y < n; y++) {
    const ty = (y / n) * Math.PI * 2;
    for (let x = 0; x < n; x++) {
      const tx = (x / n) * Math.PI * 2;
      const fbm =
        0.5 +
        0.22 * Math.sin(tx * 2 + Math.cos(ty * 2)) +
        0.16 * Math.cos(ty * 3 - Math.sin(tx * 3)) +
        0.12 * Math.sin((tx + ty) * 5);
      const ridge = Math.pow(Math.abs(Math.sin(tx * 4 + Math.sin(ty * 3) * 0.8) * Math.cos(ty * 4 - Math.cos(tx * 3) * 0.8)), 0.35);
      const caustic = Math.pow(1 - ridge, 2.2);
      const spark = 0.5 + 0.5 * Math.sin(tx * 11 + ty * 7) * Math.cos(tx * 13 - ty * 9);
      const i = (y * n + x) * 4;
      d[i] = Math.round(Math.min(1, Math.max(0, fbm)) * 255);
      d[i + 1] = Math.round(Math.min(1, Math.max(0, caustic)) * 255);
      d[i + 2] = Math.round(Math.min(1, Math.max(0, spark * spark)) * 255);
      d[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
}

function paintFallbackFlow(canvas: PaintCanvas): void {
  const n = 128;
  canvas.width = n;
  canvas.height = n;
  const g = context2d(canvas);
  const img = g.createImageData(n, n);
  const d = img.data;
  for (let y = 0; y < n; y++) {
    const ty = (y / n) * Math.PI * 2;
    for (let x = 0; x < n; x++) {
      const tx = (x / n) * Math.PI * 2;
      const vx = 0.5 + 0.38 * Math.sin(ty * 2 + Math.cos(tx * 2));
      const vy = 0.5 + 0.38 * Math.cos(tx * 2 - Math.sin(ty * 2));
      const ribbon = Math.pow(0.5 + 0.5 * Math.sin(tx * 6 + Math.sin(ty * 2) * 0.7), 4);
      const i = (y * n + x) * 4;
      d[i] = Math.round(Math.min(1, Math.max(0, vx)) * 255);
      d[i + 1] = Math.round(Math.min(1, Math.max(0, vy)) * 255);
      d[i + 2] = Math.round(Math.min(1, Math.max(0, ribbon)) * 255);
      d[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
}

function paintFallbackRing(canvas: PaintCanvas): void {
  const n = 128;
  canvas.width = n;
  canvas.height = n;
  const g = context2d(canvas);
  const img = g.createImageData(n, n);
  const d = img.data;
  for (let y = 0; y < n; y++) {
    const py = ((y + 0.5) / n) * 2 - 1;
    for (let x = 0; x < n; x++) {
      const px = ((x + 0.5) / n) * 2 - 1;
      const r = Math.hypot(px, py);
      const a = Math.atan2(py, px);
      const fade = Math.max(0, Math.min(1, (0.95 - r) / 0.14));
      const border = fade * fade * (3 - 2 * fade);
      const core = Math.exp(-(((r - 0.68) / 0.05) ** 2)) * border;
      const halo = 0.65 * Math.exp(-(((r - 0.66) / 0.13) ** 2)) * border;
      const spoke = Math.pow(0.5 + 0.5 * Math.cos(a * 24), 6) * halo;
      const i = (y * n + x) * 4;
      d[i] = Math.round(Math.min(1, core) * 255);
      d[i + 1] = Math.round(Math.min(1, halo) * 255);
      d[i + 2] = Math.round(Math.min(1, core + spoke) * 255);
      d[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
}

function paintFallbackFlare(canvas: PaintCanvas): void {
  const w = 256;
  const h = 128;
  canvas.width = w;
  canvas.height = h;
  const g = context2d(canvas);
  const img = g.createImageData(w, h);
  const d = img.data;
  for (let y = 0; y < h; y++) {
    const py = ((y + 0.5) / h) * 2 - 1;
    for (let x = 0; x < w; x++) {
      const px = ((x + 0.5) / w) * 2 - 1;
      const r = Math.hypot(px * 2, py);
      const blade = Math.exp(-Math.pow(Math.abs(py) / 0.035, 1.3)) * Math.exp(-Math.pow(Math.abs(px) / 0.56, 1.8));
      const wing = 0.5 * Math.exp(-Math.pow(Math.abs(py) / 0.12, 1.4)) * Math.exp(-Math.pow(Math.abs(px) / 0.7, 2.0));
      const core = Math.exp(-Math.pow(r / 0.14, 1.5)) + 0.35 * Math.exp(-Math.pow(r / 0.36, 1.4));
      const edge = Math.max(0, Math.min(1, (0.98 - Math.abs(px)) / 0.14)) * Math.max(0, Math.min(1, (0.96 - Math.abs(py)) / 0.16));
      const v = Math.min(1, (blade + wing + core) * edge);
      const i = (y * w + x) * 4;
      d[i] = d[i + 1] = d[i + 2] = Math.round(v * 255);
      d[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
}

function makeTexture(canvas: PaintCanvas, repeat: boolean): THREE.Texture {
  const tex = new THREE.Texture(canvas);
  tex.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  // Data / luminance / flow vectors stay raw linear (no sRGB decode distortion)
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Creates a self-contained VFX texture set with instant procedural fallback and async 1K WebP upgrade.
 * Each picture on its way is added to `coming`, settled once it is on its texture or cannot be read.
 */
export function createVfxTextures(coming: Promise<unknown>[] = []): VfxTextureSet {
  const cNoise = paintCanvas();
  const cFlow = paintCanvas();
  const cRing = paintCanvas();
  const cFlare = paintCanvas();
  paintFallbackNoise(cNoise);
  paintFallbackFlow(cFlow);
  paintFallbackRing(cRing);
  paintFallbackFlare(cFlare);

  const noise = makeTexture(cNoise, true);
  const flow = makeTexture(cFlow, true);
  const ring = makeTexture(cRing, false);
  const flare = makeTexture(cFlare, false);
  const all = [noise, flow, ring, flare];
  let disposed = false;

  const upgrade = (tex: THREE.Texture, url: string) => {
    coming.push(
      picture(url).then((img) => {
        if (disposed || !img) return;
        // Release the smaller fallback texStorage2D allocation so WebGL2 creates exact 1K storage (prevents GL_INVALID_VALUE)
        tex.dispose();
        tex.image = img;
        tex.needsUpdate = true;
      }),
    );
  };

  upgrade(noise, VFX_URLS.noise);
  upgrade(flow, VFX_URLS.flow);
  upgrade(ring, VFX_URLS.ring);
  upgrade(flare, VFX_URLS.flare);

  return {
    noise,
    flow,
    ring,
    flare,
    onContextRestored() {
      if (disposed) return;
      for (const tex of all) tex.needsUpdate = true;
    },
    dispose() {
      disposed = true;
      for (const tex of all) tex.dispose();
    },
  };
}
