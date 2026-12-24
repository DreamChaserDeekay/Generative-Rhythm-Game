import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The pictures asked of the browser. */
let asked: FakeImage[] = [];

class FakeImage {
  onload: () => void = () => {};
  onerror: () => void = () => {};
  src = '';
  naturalWidth = 0;
  naturalHeight = 0;
  constructor() {
    asked.push(this);
  }
  come(side = 512): void {
    [this.naturalWidth, this.naturalHeight] = [side, side];
    this.onload();
  }
}

/** A canvas whose 2D context takes everything drawn on it. */
class FakeCanvas {
  constructor(
    public width: number,
    public height: number,
  ) {}
  getContext(): unknown {
    const plain: Record<string, unknown> = { createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }) };
    const gradient = { addColorStop: () => {} };
    return new Proxy(plain, { get: (own, name: string) => own[name] ?? (/Gradient$/.test(name) ? () => gradient : () => {}), set: () => true });
  }
}

// (what was asked for is kept for as long as the page is: each test has a page of its own)
beforeEach(() => {
  vi.resetModules();
  asked = [];
  vi.stubGlobal('OffscreenCanvas', FakeCanvas);
  vi.stubGlobal('Image', FakeImage);
});
afterEach(() => vi.unstubAllGlobals());

/** Whether each of `loads` is settled by now. */
async function done(loads: readonly Promise<unknown>[]): Promise<boolean[]> {
  const over = loads.map(() => false);
  loads.forEach((load, i) => void load.then(() => (over[i] = true)));
  await new Promise((next) => setTimeout(next, 0));
  return over;
}

describe('the pictures every track is drawn with', () => {
  it('are asked for once, whoever asks first, and one that cannot be read again the next time', async () => {
    const { picture } = await import('./pictures');
    const first = picture('/vfx/a.webp');
    expect(picture('/vfx/a.webp')).toBe(first);
    expect(asked.map((im) => im.src)).toEqual(['/vfx/a.webp']);
    asked[0].come();
    expect(await first).toBe(asked[0]);

    const lost = picture('/vfx/b.webp');
    asked[1].onerror();
    expect(await lost).toBeNull();
    // (an answer that is no picture as well)
    const empty = picture('/vfx/b.webp');
    asked[2].come(0);
    expect(await empty).toBeNull();
    void picture('/vfx/b.webp');
    expect(asked).toHaveLength(4);
  });

  it('are none where there is no page', async () => {
    vi.stubGlobal('Image', undefined);
    const { picture } = await import('./pictures');
    expect(await picture('/vfx/a.webp')).toBeNull();
  });

  it('each is told of by the effects’ textures, and settled as it is on its texture or cannot be read', async () => {
    const { createVfxTextures, VFX_URLS } = await import('./vfxTextures');
    const coming: Promise<unknown>[] = [];
    const vfx = createVfxTextures(coming);
    expect(coming).toHaveLength(4);
    expect(asked.map((im) => im.src)).toEqual(Object.values(VFX_URLS));
    expect(await done(coming)).toEqual([false, false, false, false]);
    const stand = vfx.ring.image;
    asked[0].come();
    asked[2].onerror();
    expect(await done(coming)).toEqual([true, false, true, false]);
    // the one that came is its texture's; the one that did not leaves what is drawn in its place
    expect(vfx.noise.image).toBe(asked[0]);
    expect(vfx.ring.image).toBe(stand);
  });

  it('and by the emblems’', async () => {
    const { createEmblemTextures } = await import('./emblemTextures');
    const coming: Promise<unknown>[] = [];
    const emblems = createEmblemTextures(coming);
    // (FEVER's is on the HUD's banner alone: the track has none of it)
    expect(asked.map((im) => im.src)).toEqual(['/emblems/emblem_clear.webp', '/emblems/emblem_crash.webp']);
    expect(coming).toHaveLength(2);
    asked[0].come();
    expect(await done(coming)).toEqual([true, false]);
    asked[1].onerror();
    expect(await done(coming)).toEqual([true, true]);
    expect(emblems.clear.image).toBe(asked[0]);
  });

  it('are at hand for the next track, and put nowhere once their track is gone', async () => {
    const { createVfxTextures } = await import('./vfxTextures');
    const left: Promise<unknown>[] = [];
    const gone = createVfxTextures(left);
    const stand = gone.noise.image;
    gone.dispose();
    for (const im of asked) im.come();
    expect(await done(left)).toEqual([true, true, true, true]);
    expect(gone.noise.image).toBe(stand);

    const coming: Promise<unknown>[] = [];
    const next = createVfxTextures(coming);
    expect(asked).toHaveLength(4);
    expect(await done(coming)).toEqual([true, true, true, true]);
    expect([next.noise.image, next.flow.image, next.ring.image, next.flare.image]).toEqual(asked);
  });
});
