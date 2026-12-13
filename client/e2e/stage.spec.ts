import { expect, test, type Page } from '@playwright/test';
import { autoplay, chooseSetting, settingsTab } from './songSelect';
import { pickStageSong, serveStageCharts, songAt, stageSong, watchSources, type StageChartOptions } from './stageSong';

// The stage's show over a play (src/stage): the camera, the light over the screen and the backdrop, worked out
// from the song. The song is the tests' own (a synthesized one with a form), its chart made from its analysis.

/** The song's sections as the test wants them: an intro of four bars, then a chorus (its drop 8 s in). */
const earlyDrop: StageChartOptions = {
  alter: (chart) => {
    chart.sections = [
      { startBeat: 0, endBeat: 16, label: 'intro', group: 'A', energy: 0.1 },
      { startBeat: 16, endBeat: 80, label: 'chorus', group: 'B', energy: 1 },
      { startBeat: 80, endBeat: 290, label: 'verse', group: 'C', energy: 0.5 },
    ];
  },
};
const DROP_MS = 8000;

async function startPlay(page: Page, settings: Record<string, unknown>, options: StageChartOptions = earlyDrop): Promise<void> {
  const song = await stageSong(page);
  await watchSources(page);
  await serveStageCharts(page, song, options);
  await page.addInitScript((v) => localStorage.setItem('grg.settings.v1', JSON.stringify(v)), { lastKeyMode: '4K', lastDifficulty: 'HARD', ...settings });
  await pickStageSong(page, '4K', 'HARD');
  await autoplay(page);
  // (the play's screen first: the start card is not there yet either before it is)
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });
}

/**
 * Whether the browser draws with a graphics card. Without one a play has no backdrop (the jacket's still field
 * stays): what the play shows of it is asked for by this.
 */
const graphicsCard = (page: Page) =>
  page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    const renderer = gl && info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return gl !== null && !/swiftshader|llvmpipe|software|basic render/i.test(renderer);
  });

/** How far a bar is closed (0 open .. 1), from where the page has moved it. */
const barClosed = (page: Page) =>
  page.locator('.stage-bar-top').evaluate((el) => {
    const moved = /translateY\((-?[\d.]+)%\)/.exec((el as HTMLElement).style.transform);
    return moved ? 1 + Number(moved[1]) / 100 : 0;
  });

/** The most light the flash over the play shows from now until the song is `untilMs` in. */
async function brightestFlash(page: Page, untilMs: number): Promise<number> {
  await page.evaluate(() => {
    const w = window as unknown as { __flash?: number; __flashWatch?: number };
    w.__flash = 0;
    const flash = document.querySelector<HTMLElement>('.stage-back .stage-flash');
    const canvas = document.querySelector<HTMLElement>('.play-canvas');
    const watch = () => {
      const domFlash = Number(flash?.style.opacity || 0);
      const gpuFlash = Number(canvas?.dataset.stageFlash || 0);
      w.__flash = Math.max(w.__flash ?? 0, domFlash, gpuFlash);
      w.__flashWatch = requestAnimationFrame(watch);
    };
    watch();
  });
  await songAt(page, untilMs);
  return page.evaluate(() => {
    const w = window as unknown as { __flash?: number; __flashWatch?: number };
    cancelAnimationFrame(w.__flashWatch ?? 0);
    return w.__flash ?? 0;
  });
}

test('the stage puts on a show over the song: the bars of its intro, a flash on its drop, a backdrop of its jacket', async ({ page }) => {
  await startPlay(page, {});
  const canvas = page.locator('.play-canvas');
  await expect(canvas).toHaveAttribute('data-stage-fx', 'standard');
  // Phase 1: old DOM/SVG .play-stage filter and separate bg-stage canvas are completely gone
  await expect(page.locator('svg.stage-defs')).toHaveCount(0);
  await expect(page.locator('.play-stage')).toHaveCSS('filter', 'none');
  await expect(page.locator('.play-bg > canvas.bg-stage')).toHaveCount(0);
  if (await graphicsCard(page)) {
    // the backdrop is integrated directly inside the HDR WebGL2 canvas, and the still jacket is hidden
    await expect(canvas).toHaveAttribute('data-post-fx', 'hdr');
    await expect(canvas).toHaveAttribute('data-stage-backdrop', 'on');
    await expect(page.locator('.play-bg > .bg-cover-art')).toBeHidden();
    await expect(canvas).toHaveAttribute('data-stage-picture', 'jacket');
  } else {
    // no graphics card: GPU post-fx & backdrop bypass automatically, the jacket's still field stays
    await expect(canvas).toHaveAttribute('data-post-fx', 'bypass');
    await expect(canvas).toHaveAttribute('data-stage-backdrop', 'off');
    await expect(page.locator('.play-bg > .bg-cover-art')).toBeVisible();
  }
  // the intro: the bars at the top and bottom are closed
  await songAt(page, 1500);
  await expect(canvas).toHaveAttribute('data-stage-scene', 'intro');
  expect(await barClosed(page)).toBeGreaterThan(0.4);
  // the build before the drop, then the drop: a flash behind the lane (the lesser part of it over the play), and the bars open
  await expect(canvas).toHaveAttribute('data-stage-scene', 'build', { timeout: 20_000 });
  const flash = await brightestFlash(page, DROP_MS + 600);
  await expect(canvas).toHaveAttribute('data-stage-scene', 'peak');
  expect(flash).toBeGreaterThan(0.02);
  expect(await barClosed(page)).toBeLessThan(0.05);
  // (no flash is left on: a second later the screen is clear)
  await songAt(page, DROP_MS + 1800);
  await expect(page.locator('.stage-over .stage-flash')).toHaveCSS('opacity', '0');
});

/**
 * The backdrop drawn by itself (no play: a machine with no graphics card lets it go after a few seconds of one, and
 * what it draws is what is looked at here): the spread of its picture's light over the canvas (0: one flat colour)
 * and its mean (0..255), in the look of a chorus.
 */
async function drawnBackdrop(page: Page, coverUrl: string | null, seed: number): Promise<{ picture: string; spread: number; mean: number }> {
  return page.evaluate(
    async ({ coverUrl, seed }) => {
      const { StageBackdrop } = (await import('/src/stage/backdrop.ts' as string)) as typeof import('../src/stage/backdrop');
      const { restState } = (await import('/src/stage/sample.ts' as string)) as typeof import('../src/stage/sample');
      const backdrop = new StageBackdrop({ coverUrl, seed, brightness: 1, always: true });
      for (let i = 0; i < 100 && backdrop.canvas.dataset.picture === 'colors'; i++) await new Promise((r) => setTimeout(r, 50));
      backdrop.resize(640, 360);
      backdrop.setCenter(0.5, 0.06);
      const state = { ...restState(), backdrop: 'tunnel' as const, backdropFrom: 'tunnel' as const, glow: 0.9, speed: 1.8, sat: 1.25 };
      // (standing still: the frames' pace is not watched, and every few calls draw)
      for (let i = 0; i < 6; i++) backdrop.draw(state, i * 16, false);
      const copy = document.createElement('canvas');
      copy.width = 160;
      copy.height = 90;
      const g = copy.getContext('2d')!;
      g.drawImage(backdrop.canvas, 0, 0, 160, 90);
      const px = g.getImageData(0, 0, 160, 90).data;
      let sum = 0;
      let squares = 0;
      for (let i = 0; i < px.length; i += 4) {
        const light = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
        sum += light;
        squares += light * light;
      }
      const n = px.length / 4;
      const picture = backdrop.canvas.dataset.picture ?? '';
      backdrop.dispose();
      return { picture, spread: Math.sqrt(Math.max(0, squares / n - (sum / n) ** 2)), mean: sum / n };
    },
    { coverUrl, seed },
  );
}

test('the backdrop draws its picture: the jacket’s, and a house picture’s for a song with none', async ({ page }) => {
  const song = await stageSong(page);
  await page.goto('/');
  const jacket = await drawnBackdrop(page, `/api/songs/${song.id}/cover`, 7);
  expect(jacket.picture).toBe('jacket');
  // not one flat colour, and not dark: a picture
  expect(jacket.spread).toBeGreaterThan(8);
  expect(jacket.mean).toBeGreaterThan(12);
  // a song with no jacket: each number has its house picture, drawn as a picture too
  const names = new Set<string>();
  for (const seed of [0, 1, 2, 3]) {
    const house = await drawnBackdrop(page, null, seed);
    expect(house.picture).toMatch(/^(aurora|bokeh|crystal|ink|lasers|liquid|nebula|neon)$/);
    expect(house.spread, house.picture).toBeGreaterThan(8);
    expect(house.mean, house.picture).toBeGreaterThan(12);
    names.add(house.picture);
  }
  expect(names.size).toBe(4);
});

test('the backdrop turns the way the lane does: clockwise on the screen for a lean of more than nothing', async ({ page }) => {
  // (the camera turns the lane clockwise for a roll of more than nothing: src/render/cameraFx.test.ts. The backdrop
  // was drawn turned the other way: the lane leaned one way and its backdrop the other.)
  const song = await stageSong(page);
  await page.goto('/');
  const errors = await page.evaluate(async (coverUrl) => {
    const { StageBackdrop, backdropRoll } = (await import('/src/stage/backdrop.ts' as string)) as typeof import('../src/stage/backdrop');
    const { restState } = (await import('/src/stage/sample.ts' as string)) as typeof import('../src/stage/sample');
    const backdrop = new StageBackdrop({ coverUrl, seed: 7, brightness: 1, always: true });
    for (let i = 0; i < 100 && backdrop.canvas.dataset.picture === 'colors'; i++) await new Promise((r) => setTimeout(r, 50));
    // a square picture drawn round its own middle: what is laid over the picture by the screen (the corners' shade) is the same however it is turned
    backdrop.resize(360, 360);
    backdrop.setCenter(0.5, 0.5);
    const N = 120;
    const LEAN = 25;
    const shot = (roll: number): Uint8ClampedArray => {
      // the jacket in slanted panes, standing still (the song is not moving: nothing flows between the two pictures)
      const state = { ...restState(), backdrop: 'prism' as const, backdropFrom: 'prism' as const, glow: 0.9, sat: 1, roll };
      for (let i = 0; i < 6; i++) backdrop.draw(state, i * 16, false);
      const copy = document.createElement('canvas');
      copy.width = N;
      copy.height = N;
      const g = copy.getContext('2d')!;
      g.drawImage(backdrop.canvas, 0, 0, N, N);
      return g.getImageData(0, 0, N, N).data;
    };
    const level = shot(0);
    const leaned = shot(LEAN);
    const turn = backdropRoll(LEAN, 0);
    /** How far the leaned picture is from the level one turned `angle` (radians, clockwise on the screen) about the middle: the mean difference of their light over a disc. */
    const error = (angle: number): number => {
      const [c, s] = [Math.cos(angle), Math.sin(angle)];
      let sum = 0;
      let count = 0;
      for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
          const [dx, dy] = [x - (N - 1) / 2, y - (N - 1) / 2];
          if (dx * dx + dy * dy > 42 * 42) continue;
          // (y is down on the screen: a point of the level picture at p shows, turned clockwise by the angle, at
          // (px c - py s, px s + py c); so the point seen here was at this one turned back)
          const px = Math.round(dx * c + dy * s + (N - 1) / 2);
          const py = Math.round(-dx * s + dy * c + (N - 1) / 2);
          const [a, b] = [(y * N + x) * 4, (py * N + px) * 4];
          for (let k = 0; k < 3; k++) sum += Math.abs(leaned[a + k] - level[b + k]);
          count += 3;
        }
      }
      return sum / count;
    };
    backdrop.dispose();
    return { clockwise: error(turn), other: error(-turn), none: error(0), degrees: (turn * 180) / Math.PI };
  }, `/api/songs/${song.id}/cover`);
  // a share of the lane's lean, the same way round: the leaned picture is the level one turned clockwise, and
  // nothing like it turned the other way (or not turned)
  expect(errors.degrees).toBeCloseTo(15, 6);
  expect(errors.none, JSON.stringify(errors)).toBeGreaterThan(2);
  expect(errors.clockwise, JSON.stringify(errors)).toBeLessThan(0.5 * errors.other);
  expect(errors.clockwise, JSON.stringify(errors)).toBeLessThan(0.5 * errors.none);
});

test('a jacket that does not load leaves the song its house picture, and a house picture’s colours are turned as it is drawn', async ({ page }) => {
  await stageSong(page);
  await page.goto('/');
  // no such jacket, and an address that is no picture: the house picture of the song's number (3: the fourth), not the bare colours
  for (const url of ['/api/songs/no-such-song/cover', '/api/health']) {
    const drawn = await drawnBackdrop(page, url, 3);
    expect(drawn.picture, url).toBe('ink');
    expect(drawn.spread, url).toBeGreaterThan(8);
  }
  // two songs with the same house picture, one as it is (512) and one turned 60 degrees back (0): the picture's
  // colours are turned by the graphics card as it is drawn, as far as palette.ts turns the song's own colours
  const hues = await page.evaluate(async () => {
    const { StageBackdrop } = (await import('/src/stage/backdrop.ts' as string)) as typeof import('../src/stage/backdrop');
    const { restState } = (await import('/src/stage/sample.ts' as string)) as typeof import('../src/stage/sample');
    const { housePicture } = (await import('/src/stage/housePictures.ts' as string)) as typeof import('../src/stage/housePictures');
    const out: { name: string; turn: number; hue: number; vivid: number }[] = [];
    for (const seed of [512, 0]) {
      const backdrop = new StageBackdrop({ coverUrl: null, seed, brightness: 1, always: true });
      for (let i = 0; i < 100 && backdrop.canvas.dataset.picture === 'colors'; i++) await new Promise((r) => setTimeout(r, 50));
      backdrop.resize(320, 180);
      backdrop.setCenter(0.5, 0.5);
      // the picture as a soft field: its own colours, with nothing of a scene's over them
      const state = { ...restState(), backdrop: 'drift' as const, backdropFrom: 'drift' as const, glow: 0.9, sat: 1 };
      for (let i = 0; i < 6; i++) backdrop.draw(state, i * 16, false);
      const copy = document.createElement('canvas');
      copy.width = 64;
      copy.height = 36;
      const g = copy.getContext('2d')!;
      g.drawImage(backdrop.canvas, 0, 0, 64, 36);
      const px = g.getImageData(0, 0, 64, 36).data;
      let [r, gr, b] = [0, 0, 0];
      for (let i = 0; i < px.length; i += 4) {
        r += px[i];
        gr += px[i + 1];
        b += px[i + 2];
      }
      // the hue of the picture's mean colour (degrees), and how far that colour is from grey
      const [max, min] = [Math.max(r, gr, b), Math.min(r, gr, b)];
      const d = max - min || 1;
      const hue = (60 * (max === r ? ((gr - b) / d + 6) % 6 : max === gr ? (b - r) / d + 2 : (r - gr) / d + 4)) % 360;
      const { name, turn } = housePicture(seed);
      out.push({ name, turn, hue, vivid: d / max });
      backdrop.dispose();
    }
    return out;
  });
  const [plain, turned] = hues;
  expect([plain.name, plain.turn, turned.name, turned.turn]).toEqual(['aurora', 0, 'aurora', -60]);
  expect(plain.vivid, JSON.stringify(hues)).toBeGreaterThan(0.15);
  // (the turned one's hue is 60 degrees back from the plain one's, give or take what two songs' fields differ by)
  const back = (((plain.hue - turned.hue) % 360) + 360) % 360;
  expect(back, JSON.stringify(hues)).toBeGreaterThan(35);
  expect(back, JSON.stringify(hues)).toBeLessThan(85);
});

test('번쩍임 줄이기: the drop’s flash is faint, and the picture is never in negative nor its colours pulled apart', async ({ page }) => {
  await startPlay(page, { reducedFlash: true, stageFx: 'high' });
  await page.evaluate(() => {
    const w = window as unknown as { __filters: Set<string>; __chroma: number; __invert: boolean };
    w.__filters = new Set();
    w.__chroma = 0;
    w.__invert = false;
    const stage = document.querySelector<HTMLElement>('.play-stage')!;
    const canvas = document.querySelector<HTMLElement>('.play-canvas')!;
    new MutationObserver(() => w.__filters.add(stage.style.filter)).observe(stage, { attributes: true, attributeFilter: ['style'] });
    new MutationObserver(() => {
      w.__chroma = Math.max(w.__chroma, Number(canvas.dataset.postChroma || 0));
      if (canvas.dataset.postInvert === '1') w.__invert = true;
    }).observe(canvas, { attributes: true, attributeFilter: ['data-post-chroma', 'data-post-invert'] });
  });
  const flash = await brightestFlash(page, DROP_MS + 600);
  expect(flash).toBeGreaterThan(0);
  expect(flash).toBeLessThan(0.5);
  const res = await page.evaluate(() => {
    const w = window as unknown as { __filters: Set<string>; __chroma: number; __invert: boolean };
    return { filters: [...w.__filters], chroma: w.__chroma, invert: w.__invert };
  });
  for (const filter of res.filters) expect(filter).not.toMatch(/invert|url\(/);
  expect(res.chroma).toBe(0);
  expect(res.invert).toBe(false);
  await expect(page.locator('svg.stage-defs')).toHaveCount(0);
});

test('스테이지 연출 끔: no show, the play as it was', async ({ page }) => {
  await startPlay(page, { stageFx: 'off' });
  const canvas = page.locator('.play-canvas');
  await expect(canvas).toHaveAttribute('data-stage-fx', 'off');
  await expect(canvas).toHaveAttribute('data-stage-backdrop', 'off');
  await expect(canvas).toHaveAttribute('data-cyber-stage', 'off');
  await expect(page.locator('.stage-layer')).toHaveCount(0);
  await expect(page.locator('.play-bg > canvas.bg-stage')).toHaveCount(0);
  // the jacket's still field and the jacket itself, as before
  await expect(page.locator('.play-bg > .bg-cover-art')).toBeVisible();
  await songAt(page, DROP_MS + 300);
  await expect(page.locator('.play-stage')).toHaveCSS('filter', 'none');
});

test('a song with no jacket has one of the stage’s house pictures for its backdrop', async ({ page }) => {
  const song = await stageSong(page);
  // (the jacket is put back by the next test's stageSong: it uploads one where the song has none)
  expect((await page.request.delete(`/api/songs/${song.id}/cover`)).ok()).toBe(true);
  await watchSources(page);
  await serveStageCharts(page, song, earlyDrop);
  await page.addInitScript((v) => localStorage.setItem('grg.settings.v1', JSON.stringify(v)), { lastKeyMode: '4K', lastDifficulty: 'HARD' });
  await pickStageSong(page, '4K', 'HARD');
  await autoplay(page);
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });
  if (!(await graphicsCard(page))) {
    // (no graphics card: a play has no backdrop; the house pictures are drawn by themselves in the test above)
    await expect(page.locator('.play-canvas')).toHaveAttribute('data-stage-backdrop', 'off');
    return;
  }
  await expect(page.locator('.play-canvas')).toHaveAttribute('data-stage-backdrop', 'on');
  await expect(page.locator('.play-canvas')).toHaveAttribute('data-stage-picture', /^(aurora|bokeh|crystal|ink|lasers|liquid|nebula|neon)$/, { timeout: 30_000 });
  // the picture is in the game's own files
  const name = await page.locator('.play-canvas').getAttribute('data-stage-picture');
  expect((await page.request.get(`/backdrops/${name}.webp`)).ok()).toBe(true);
});

test('스테이지 배경 끔: the show without its backdrop', async ({ page }) => {
  await startPlay(page, { stageBackdrop: false });
  await expect(page.locator('.play-canvas')).toHaveAttribute('data-stage-fx', 'standard');
  await expect(page.locator('.play-canvas')).toHaveAttribute('data-stage-backdrop', 'off');
  await expect(page.locator('.play-canvas')).toHaveAttribute('data-cyber-stage', 'off');
  await expect(page.locator('.play-bg > canvas.bg-stage')).toHaveCount(0);
  await expect(page.locator('.play-bg > .bg-cover-art')).toBeVisible();
  await expect(page.locator('.stage-layer')).not.toHaveCount(0);
});

test('the settings have the stage’s rows, kept for the next play', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('open-settings').click();
  await settingsTab(page, 'fx');
  await expect(page.getByTestId('opt-fx-quality')).toHaveAttribute('data-value', 'high');
  await expect(page.getByTestId('opt-stage-fx')).toHaveAttribute('data-value', 'standard');
  await chooseSetting(page, 'opt-fx-quality', 'ultra');
  await chooseSetting(page, 'opt-stage-fx', 'high');
  await page.getByTestId('opt-stage-backdrop').focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('grg.settings.v1') ?? '{}'))).toMatchObject({ fxQuality: 'ultra', stageFx: 'high', stageBackdrop: false });
});

test('FX 사운드: a side long note puts its effect on the song while it is held, and none is left on after it', async ({ page }) => {
  const song = await stageSong(page);
  await watchSources(page);
  await serveStageCharts(page, song);
  await page.addInitScript((v) => localStorage.setItem('grg.settings.v1', JSON.stringify(v)), { lastKeyMode: '6K+FX', lastDifficulty: 'HARD' });
  await pickStageSong(page, '6K+FX', 'HARD');
  await autoplay(page);
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });
  const canvas = page.locator('.play-canvas');
  await expect(canvas).toHaveAttribute('data-fx', '');
  // the chart's side long notes come every 16 beats, three beats each, left and right in turn, and their effects
  // change with the 32-beat phrase they are in: the first on the left (beat 16, 8 s in): a filter; the next on the
  // right (beat 32, 15.5 s in, in the second phrase, key notes under it): a sidechain
  await expect(canvas).toHaveAttribute('data-fx', 'filter', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-fx', '', { timeout: 10_000 });
  await expect(canvas).toHaveAttribute('data-fx', 'sidechain', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-fx', '', { timeout: 10_000 });
  // a pause takes whatever is on off (here: the moment the next effect comes on, the left one at beat 48: a
  // high-pass), and once the play is back where it stopped the note still held has its effect again, until it ends
  await page.evaluate(() => {
    const w = window as unknown as { __fxSeen: string[] };
    w.__fxSeen = [];
    const fxCanvas = document.querySelector<HTMLElement>('.play-canvas')!;
    let paused = false;
    new MutationObserver(() => {
      const fx = fxCanvas.dataset.fx ?? '';
      w.__fxSeen.push(fx);
      if (fx !== '' && !paused) {
        paused = true;
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true, cancelable: true }));
      }
    }).observe(fxCanvas, { attributes: true, attributeFilter: ['data-fx'] });
  });
  await expect(page.getByTestId('pause-menu')).toBeVisible({ timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-fx', '');
  const seen = () => page.evaluate(() => (window as unknown as { __fxSeen: string[] }).__fxSeen);
  const before = (await seen()).length;
  expect((await seen()).filter((fx) => fx !== '')).toEqual(['hpf']);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('pause-menu')).toHaveCount(0);
  await expect.poll(async () => (await seen()).slice(before).includes('hpf'), { timeout: 30_000 }).toBe(true);
  await expect(canvas).toHaveAttribute('data-fx', '', { timeout: 10_000 });
});

test('FX 사운드 끔: no effect on the song', async ({ page }) => {
  const song = await stageSong(page);
  await watchSources(page);
  await serveStageCharts(page, song);
  await page.addInitScript((v) => localStorage.setItem('grg.settings.v1', JSON.stringify(v)), { lastKeyMode: '6K+FX', lastDifficulty: 'HARD', fxSound: false });
  await pickStageSong(page, '6K+FX', 'HARD');
  await autoplay(page);
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });
  await page.evaluate(() => {
    const w = window as unknown as { __fx: Set<string> };
    w.__fx = new Set();
    const canvas = document.querySelector<HTMLElement>('.play-canvas')!;
    new MutationObserver(() => w.__fx.add(canvas.dataset.fx ?? '')).observe(canvas, { attributes: true, attributeFilter: ['data-fx'] });
  });
  await songAt(page, 10_000);
  expect(await page.evaluate(() => [...(window as unknown as { __fx: Set<string> }).__fx].filter((x) => x !== ''))).toEqual([]);
});
