import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardThrough, drawOnce, frames, programsBuilt, settled, until } from './firstDraw';

/** A renderer that only notes what is asked of it, and what of the scene would be drawn at each render. */
function notingRenderer(onRender: () => void = () => {}) {
  const log: string[] = [];
  const drawn: { name: string; visible: boolean; culled: boolean }[][] = [];
  let cut = new THREE.Vector4(0, 0, 1280, 720);
  const four = (v: THREE.Vector4) => `${v.x},${v.y},${v.z},${v.w}`;
  const renderer = {
    getScissor: (into: THREE.Vector4) => into.copy(cut),
    setScissor: (x: THREE.Vector4 | number, y = 0, w = 0, h = 0) => {
      cut = typeof x === 'number' ? new THREE.Vector4(x, y, w, h) : x.clone();
      log.push(`scissor ${four(cut)}`);
    },
    setScissorTest: (on: boolean) => log.push(`scissorTest ${on}`),
    setRenderTarget: (target: THREE.WebGLRenderTarget | null) => log.push(target ? `target ${four(target.scissor)} ${target.scissorTest}` : 'screen'),
    render: (scene: THREE.Scene) => {
      const seen: { name: string; visible: boolean; culled: boolean }[] = [];
      scene.traverse((o) => seen.push({ name: o.name, visible: o.visible, culled: o.frustumCulled }));
      drawn.push(seen);
      log.push('render');
      onRender();
    },
  };
  return { renderer: renderer as unknown as THREE.WebGLRenderer, log, drawn };
}

/** A shown thing, a hidden group with a thing in it, and one never culled. */
function stage() {
  const scene = new THREE.Scene();
  const named = <T extends THREE.Object3D>(object: T, name: string): T => Object.assign(object, { name });
  const shown = named(new THREE.Mesh(), 'shown');
  const pool = named(new THREE.Group(), 'pool');
  pool.visible = false;
  const pooled = named(new THREE.Mesh(), 'pooled');
  pool.add(pooled);
  const wide = named(new THREE.Mesh(), 'wide');
  wide.frustumCulled = false;
  scene.add(shown, pool, wide);
  const state = () => [scene, shown, pool, pooled, wide].map((o) => [o.visible, o.frustumCulled]);
  return { scene, state };
}

describe('what a play waits for before it starts', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('waits for every picture, one that cannot be read too, and no longer than it is told', async () => {
    const over = vi.fn();
    let came = () => {};
    void settled([Promise.reject(new Error('no such file')), new Promise<void>((done) => (came = done))], 4000).then(over);
    await vi.advanceTimersByTimeAsync(1000);
    expect(over).not.toHaveBeenCalled();
    came();
    await vi.advanceTimersByTimeAsync(0);
    expect(over).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    const late = vi.fn();
    void settled([new Promise(() => {})], 4000).then(late);
    await vi.advanceTimersByTimeAsync(3999);
    expect(late).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(late).toHaveBeenCalledTimes(1);
  });

  it('looks again every few milliseconds until it holds, and tells when it did not in time', async () => {
    const at = performance.now();
    const held = vi.fn();
    void until(() => performance.now() - at >= 100, 15_000).then(held);
    await vi.advanceTimersByTimeAsync(90);
    expect(held).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20);
    expect(held).toHaveBeenCalledWith(true);
    // at once, without a timer, where it holds already
    await expect(until(() => true, 1000)).resolves.toBe(true);

    const gaveUp = vi.fn();
    void until(() => false, 1000).then(gaveUp);
    await vi.advanceTimersByTimeAsync(980);
    expect(gaveUp).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(40);
    expect(gaveUp).toHaveBeenCalledWith(false);
  });

  it('counts the page’s frames, and does not wait for those of a window out of sight', async () => {
    let drawn = 0;
    vi.stubGlobal('requestAnimationFrame', (next: () => void) => setTimeout(() => (drawn++, next()), 16));
    const over = vi.fn();
    void frames(5, 500).then(over);
    await vi.advanceTimersByTimeAsync(4 * 16);
    expect([drawn, over.mock.calls.length]).toEqual([4, 0]);
    await vi.advanceTimersByTimeAsync(16);
    expect([drawn, over.mock.calls.length]).toEqual([5, 1]);

    vi.stubGlobal('requestAnimationFrame', () => 0);
    const unseen = vi.fn();
    void frames(5, 500).then(unseen);
    await vi.advanceTimersByTimeAsync(499);
    expect(unseen).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(unseen).toHaveBeenCalledTimes(1);
  });

  it('the programs are built once each of them says so', () => {
    const ready = [true, false];
    const programs = ready.map((_, i) => ({ isReady: () => ready[i] }));
    const renderer = { info: { programs } } as unknown as THREE.WebGLRenderer;
    expect(programsBuilt(renderer)).toBe(false);
    ready[1] = true;
    expect(programsBuilt(renderer)).toBe(true);
    // (none asked for: nothing to wait for)
    expect(programsBuilt({ info: { programs: null } } as unknown as THREE.WebGLRenderer)).toBe(true);
  });

  it('the graphics card is through when it says so, its mark let go of once, and a lost one is not waited for', () => {
    const card = (mark: object | null) => {
      const gl = {
        SYNC_GPU_COMMANDS_COMPLETE: 1,
        SYNC_STATUS: 2,
        SIGNALED: 3,
        UNSIGNALED: 4,
        signaled: false,
        lost: false,
        fenceSync: vi.fn(() => mark),
        flush: vi.fn(),
        deleteSync: vi.fn(),
        isContextLost: () => gl.lost,
        getSyncParameter: () => (gl.signaled ? 3 : 4),
      };
      return gl;
    };
    const gl = card({});
    const through = cardThrough(gl as unknown as WebGL2RenderingContext);
    // (without the flush the mark may never reach the graphics card)
    expect(gl.flush).toHaveBeenCalledTimes(1);
    expect(through()).toBe(false);
    gl.signaled = true;
    expect([through(), through()]).toEqual([true, true]);
    expect(gl.deleteSync).toHaveBeenCalledTimes(1);

    const gone = card({});
    const goneThrough = cardThrough(gone as unknown as WebGL2RenderingContext);
    gone.lost = true;
    expect(goneThrough()).toBe(true);
    expect(cardThrough(card(null) as unknown as WebGL2RenderingContext)()).toBe(true);
  });
});

describe('drawing everything once', () => {
  it('draws what is hidden or out of view too, into one pixel of the screen, and leaves the scene as it was', () => {
    const { scene, state } = stage();
    const before = state();
    const { renderer, log, drawn } = notingRenderer();
    drawOnce(renderer, scene, new THREE.PerspectiveCamera(), null);
    expect(drawn).toHaveLength(1);
    expect(drawn[0].map((o) => o.name)).toEqual(['', 'shown', 'pool', 'pooled', 'wide']);
    for (const o of drawn[0]) expect([o.visible, o.culled], o.name).toEqual([true, false]);
    expect(state()).toEqual(before);
    expect(log).toEqual(['screen', 'scissor 0,0,1,1', 'scissorTest true', 'render', 'scissor 0,0,1280,720', 'scissorTest false', 'screen']);
  });

  it('draws into one pixel of a target, which is whole again after it, and goes back to the screen', () => {
    const { scene } = stage();
    const target = new THREE.WebGLRenderTarget(960, 540);
    const { renderer, log } = notingRenderer();
    drawOnce(renderer, scene, new THREE.PerspectiveCamera(), target);
    // (a target's own scissor is read as it is set)
    expect(log).toEqual(['target 0,0,1,1 true', 'render', 'screen']);
    expect([target.scissor.toArray(), target.scissorTest]).toEqual([[0, 0, 960, 540], false]);
    target.dispose();
  });

  it('puts everything back where the drawing fails', () => {
    const { scene, state } = stage();
    const before = state();
    const { renderer, log } = notingRenderer(() => {
      throw new Error('lost');
    });
    expect(() => drawOnce(renderer, scene, new THREE.PerspectiveCamera(), null)).toThrow('lost');
    expect(state()).toEqual(before);
    expect(log.slice(-3)).toEqual(['scissor 0,0,1280,720', 'scissorTest false', 'screen']);
  });
});
