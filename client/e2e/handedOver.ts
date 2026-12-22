import type { Page } from '@playwright/test';

/**
 * What a play still hands to the graphics card once its loading card is gone. A program built or first drawn with,
 * or a picture uploaded, while the song runs holds the picture on the screen: at the first note, the first hit and
 * the first long note it was 50 to 180 ms each on a real card. (By name; all of it empty is what a play is to be.)
 */
export interface Handed {
  /** Programs built, and those drawn with for the first time (the driver finishes its part of one only then). */
  built: string[];
  drawn: string[];
  /** Pictures uploaded (no canvas, no data). */
  pictures: string[];
}

/** Notes what each play hands over from the moment its loading card is gone: set before the page loads. */
export async function watchHandedOver(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const handed: Handed = { built: [], drawn: [], pictures: [] };
    (window as unknown as { __handed: Handed }).__handed = handed;
    const playing = () => document.querySelector('[data-testid="play-screen"]') !== null && document.querySelector('[data-testid="play-loading"]') === null;
    const names = new WeakMap<object, string>();
    const gl = WebGL2RenderingContext.prototype;
    const { shaderSource, attachShader, linkProgram, useProgram, texImage2D, texSubImage2D } = gl;
    gl.shaderSource = function (shader, source) {
      const said = (what: string) => new RegExp(`#define SHADER_${what} (\\S+)`).exec(source)?.[1] ?? '';
      names.set(shader, `${said('TYPE')} ${said('NAME')}`.trim() || 'unnamed');
      return shaderSource.call(this, shader, source);
    };
    gl.attachShader = function (program, shader) {
      names.set(program, names.get(shader) ?? 'unnamed');
      return attachShader.call(this, program, shader);
    };
    gl.linkProgram = function (program) {
      if (playing()) handed.built.push(names.get(program) ?? 'unnamed');
      return linkProgram.call(this, program);
    };
    const inUse = new WeakMap<object, object>();
    const once = new WeakSet<object>();
    gl.useProgram = function (program) {
      if (program) inUse.set(this, program);
      return useProgram.call(this, program);
    };
    for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced'] as const) {
      const draw = gl[name] as (...a: unknown[]) => void;
      gl[name] = function (this: WebGL2RenderingContext, ...args: unknown[]) {
        const program = inUse.get(this);
        if (program && !once.has(program)) {
          once.add(program);
          if (playing()) handed.drawn.push(names.get(program) ?? 'unnamed');
        }
        return draw.apply(this, args);
      };
    }
    const note = (args: unknown[]) => {
      const source = args[args.length - 1];
      if (source instanceof HTMLImageElement && playing()) handed.pictures.push(source.src);
    };
    gl.texImage2D = function (this: WebGL2RenderingContext, ...args: unknown[]) {
      note(args);
      return (texImage2D as (...a: unknown[]) => void).apply(this, args);
    } as typeof gl.texImage2D;
    gl.texSubImage2D = function (this: WebGL2RenderingContext, ...args: unknown[]) {
      note(args);
      return (texSubImage2D as (...a: unknown[]) => void).apply(this, args);
    } as typeof gl.texSubImage2D;
  });
}

/** What was handed over while a song ran, since the page was loaded. */
export const handedOver = (page: Page): Promise<Handed> => page.evaluate(() => (window as unknown as { __handed: Handed }).__handed);
