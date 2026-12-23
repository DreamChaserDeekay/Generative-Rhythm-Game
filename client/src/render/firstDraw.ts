import * as THREE from 'three';

/**
 * What a graphics card does when a thing is first drawn, done before a play begins (TrackRenderer.prepare).
 * A renderer hands a picture over and asks for a program when something is first drawn with them, the driver
 * finishes its part of both only then, and the picture on the screen stands still for as long. In a song that
 * was its first note, its first hit and its first long note: 50 to 180 ms each time (measured 2026-12-22 on an
 * Intel UHD 770). So a play's things are all drawn once behind its loading card, and what the card still has to
 * do for them is waited for without holding the page.
 */

/** How often what is waited for is looked at again (ms). */
const LOOK_EVERY_MS = 8;

/** Waits until each of `loads` came or failed, no longer than `ms`. */
export async function settled(loads: readonly Promise<unknown>[], ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const over = new Promise<void>((done) => {
    timer = setTimeout(done, ms);
  });
  await Promise.race([Promise.allSettled(loads), over]);
  clearTimeout(timer);
}

/** Looks at `done` every few ms, the page free in between, until it holds or `ms` are over: whether it held. */
export async function until(done: () => boolean, ms: number): Promise<boolean> {
  const end = performance.now() + ms;
  while (!done()) {
    if (performance.now() >= end) return false;
    await new Promise<void>((next) => setTimeout(next, LOOK_EVERY_MS));
  }
  return true;
}

/** Waits for `n` frames of the page, no longer than `ms`: a window out of sight draws none. */
export function frames(n: number, ms: number): Promise<void> {
  const drawn = new Promise<void>((done) => {
    const next = () => (n-- > 0 ? void requestAnimationFrame(next) : done());
    next();
  });
  return settled([drawn], ms);
}

/** Whether every program `renderer` asked for is built. The driver builds them beside the page; one used sooner holds the page until it is. */
export function programsBuilt(renderer: Pick<THREE.WebGLRenderer, 'info'>): boolean {
  // (isReady only asks, it does not wait; three's types leave it out)
  return (renderer.info.programs ?? []).every((program) => (program as unknown as { isReady(): boolean }).isReady());
}

/** Marks what `gl` was given so far; the answer tells, each time it is asked, whether the graphics card is through with it. */
export function cardThrough(gl: WebGL2RenderingContext): () => boolean {
  const mark = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.flush();
  // (no mark: the context is lost, and nothing is left to wait for)
  let through = mark === null;
  return () => {
    if (!through && mark && (gl.isContextLost() || gl.getSyncParameter(mark, gl.SYNC_STATUS) === gl.SIGNALED)) {
      through = true;
      gl.deleteSync(mark);
    }
    return through;
  };
}

/**
 * Draws the whole of `scene` once into one pixel of `target` (null: the screen), what is hidden or out of view
 * too, and leaves all of it as it was. (The screen and a target need programs of their own: each scene is to be
 * drawn where it is drawn in the play.)
 */
export function drawOnce(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, target: THREE.WebGLRenderTarget | null): void {
  const were: [THREE.Object3D, boolean, boolean][] = [];
  scene.traverse((object) => {
    were.push([object, object.visible, object.frustumCulled]);
    object.visible = true;
    object.frustumCulled = false;
  });
  const cut = renderer.getScissor(new THREE.Vector4());
  if (target) {
    target.scissor.set(0, 0, 1, 1);
    target.scissorTest = true;
  }
  try {
    renderer.setRenderTarget(target);
    if (!target) {
      renderer.setScissor(0, 0, 1, 1);
      renderer.setScissorTest(true);
    }
    renderer.render(scene, camera);
  } finally {
    if (target) {
      target.scissor.set(0, 0, target.width, target.height);
      target.scissorTest = false;
    } else {
      renderer.setScissor(cut);
      renderer.setScissorTest(false);
    }
    renderer.setRenderTarget(null);
    for (const [object, visible, culled] of were) {
      object.visible = visible;
      object.frustumCulled = culled;
    }
  }
}
