import * as THREE from 'three';
import { context2d, paintCanvas, type PaintCanvas } from './paintCanvas';
import { picture } from './pictures';

/**
 * Runtime loader & procedural canvas fallback for Phase 5 Gemini 2K emblem masks
 * (`client/public/emblems/{emblem_clear,emblem_crash}.webp`). The third, `emblem_fever.webp`, is on the HUD's
 * FEVER banner alone (a CSS mask, Hud.ts): the track draws none of it and has no texture for it.
 *
 * Immediately provides valid GPU textures on frame 0 (synthesized once on offscreen PaintCanvas)
 * so shaders compile and render with zero wait or flicker, then seamlessly upgrades each texture
 * in-place once the WebP mask finishes decoding.
 */

export type EmblemKind = 'fever' | 'clear' | 'crash';
/** The emblems the track draws. */
type TrackEmblem = Exclude<EmblemKind, 'fever'>;

export interface EmblemTextureSet {
  clear: THREE.Texture;
  crash: THREE.Texture;
  /** Re-uploads procedural/loaded pixels after a WebGL context loss & recovery. */
  onContextRestored(): void;
  /** Releases all GPU texture resources. */
  dispose(): void;
}

const BASE_URL = (typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL) || '/';
const EMBLEM_BASE = `${BASE_URL.replace(/\/?$/, '/')}emblems`;

export const EMBLEM_FILES: Readonly<Record<EmblemKind, string>> = {
  fever: 'emblem_fever.webp',
  clear: 'emblem_clear.webp',
  crash: 'emblem_crash.webp',
};

export const EMBLEM_KINDS: readonly EmblemKind[] = ['fever', 'clear', 'crash'];
const TRACK_EMBLEMS: readonly TrackEmblem[] = ['clear', 'crash'];

export function emblemUrl(kind: EmblemKind): string {
  return `${EMBLEM_BASE}/${EMBLEM_FILES[kind]}`;
}

function paintFallbackEmblem(canvas: PaintCanvas, kind: TrackEmblem): void {
  const n = 128;
  canvas.width = n;
  canvas.height = n;
  const g = context2d(canvas);
  g.clearRect(0, 0, n, n);
  g.save();
  g.translate(n / 2, n / 2);
  g.strokeStyle = '#ffffff';
  g.fillStyle = '#ffffff';
  const r = n * 0.36;

  if (kind === 'clear') {
    g.lineWidth = 4;
    g.beginPath();
    g.arc(0, 0, r * 0.85, 0, Math.PI * 2);
    g.stroke();
    g.lineWidth = 2;
    g.beginPath();
    g.arc(0, 0, r * 0.68, 0, Math.PI * 2);
    g.stroke();
    g.beginPath();
    g.moveTo(0, -r * 1.18);
    g.lineTo(r * 0.14, -r * 0.94);
    g.lineTo(0, -r * 0.72);
    g.lineTo(-r * 0.14, -r * 0.94);
    g.closePath();
    g.fill();
  } else {
    g.lineWidth = 3;
    for (let k = 0; k < 6; k++) {
      const a0 = (k * Math.PI) / 3 + 0.12;
      const a1 = ((k + 1) * Math.PI) / 3 - 0.12;
      const ox = Math.cos((a0 + a1) / 2) * r * 0.14;
      const oy = Math.sin((a0 + a1) / 2) * r * 0.14;
      g.beginPath();
      g.moveTo(ox + Math.cos(a0) * r * 0.55, oy + Math.sin(a0) * r * 0.55);
      g.lineTo(ox + Math.cos(a0) * r * 0.96, oy + Math.sin(a0) * r * 0.96);
      g.lineTo(ox + Math.cos(a1) * r * 0.96, oy + Math.sin(a1) * r * 0.96);
      g.lineTo(ox + Math.cos(a1) * r * 0.55, oy + Math.sin(a1) * r * 0.55);
      g.closePath();
      g.fill();
    }
  }
  g.restore();
}

function makeTexture(canvas: PaintCanvas): THREE.Texture {
  const tex = new THREE.CanvasTexture(canvas as HTMLCanvasElement);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  // LinearFilter avoids isotropic mip-level blur on perspective-tilted 3D emblem crests
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** The track's emblem masks. Each picture on its way is added to `coming`, settled once it is on its texture or cannot be read. */
export function createEmblemTextures(coming: Promise<unknown>[] = []): EmblemTextureSet {
  const textures = {} as Record<TrackEmblem, THREE.Texture>;
  for (const kind of TRACK_EMBLEMS) {
    const c = paintCanvas();
    paintFallbackEmblem(c, kind);
    textures[kind] = makeTexture(c);
  }
  const all = TRACK_EMBLEMS.map((k) => textures[k]);
  let disposed = false;

  for (const kind of TRACK_EMBLEMS) {
    coming.push(
      picture(emblemUrl(kind)).then((img) => {
        // (one that cannot be read: keep crisp procedural fallback silently)
        if (disposed || !img) return;
        // Dispose 128x128 fallback WebGL2 immutable storage before uploading crisp 512x512 Gemini mask
        textures[kind].dispose();
        textures[kind].image = img;
        textures[kind].needsUpdate = true;
      }),
    );
  }

  return {
    clear: textures.clear,
    crash: textures.crash,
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
