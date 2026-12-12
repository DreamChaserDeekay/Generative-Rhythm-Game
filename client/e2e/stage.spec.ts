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
    const watch = () => {
      w.__flash = Math.max(w.__flash ?? 0, Number(flash?.style.opacity || 0));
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
  if (await graphicsCard(page)) {
    // the backdrop is drawn over the jacket's still field, and the jacket is not laid in the middle
    await expect(canvas).toHaveAttribute('data-stage-backdrop', 'on');
    await expect(page.locator('.play-bg > canvas.bg-stage')).toHaveCount(1);
    await expect(page.locator('.play-bg > .bg-cover-art')).toBeHidden();
    await expect(page.locator('.play-bg > canvas.bg-stage')).toHaveAttribute('data-picture', 'jacket');
  } else {
    // no graphics card: no backdrop (it would halve the lane's frames), the jacket's still field as before
    await expect(canvas).toHaveAttribute('data-stage-backdrop', 'off');
    await expect(page.locator('.play-bg > canvas.bg-stage')).toHaveCount(0);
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

test('번쩍임 줄이기: the drop’s flash is faint, and the picture is never in negative nor its colours pulled apart', async ({ page }) => {
  await startPlay(page, { reducedFlash: true, stageFx: 'high' });
  await page.evaluate(() => {
    const w = window as unknown as { __filters: Set<string> };
    w.__filters = new Set();
    const stage = document.querySelector<HTMLElement>('.play-stage')!;
    new MutationObserver(() => w.__filters.add(stage.style.filter)).observe(stage, { attributes: true, attributeFilter: ['style'] });
  });
  const flash = await brightestFlash(page, DROP_MS + 600);
  expect(flash).toBeGreaterThan(0);
  expect(flash).toBeLessThan(0.5);
  const filters = await page.evaluate(() => [...(window as unknown as { __filters: Set<string> }).__filters]);
  for (const filter of filters) expect(filter).not.toMatch(/invert|url\(/);
});

test('스테이지 연출 끔: no show, the play as it was', async ({ page }) => {
  await startPlay(page, { stageFx: 'off' });
  const canvas = page.locator('.play-canvas');
  await expect(canvas).toHaveAttribute('data-stage-fx', 'off');
  await expect(canvas).toHaveAttribute('data-stage-backdrop', 'off');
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
  const backdrop = page.locator('.play-bg > canvas.bg-stage');
  await expect(backdrop).toHaveAttribute('data-picture', /^(aurora|bokeh|crystal|ink|lasers|liquid|nebula|neon)$/, { timeout: 30_000 });
  // the picture is in the game's own files
  const name = await backdrop.getAttribute('data-picture');
  expect((await page.request.get(`/backdrops/${name}.webp`)).ok()).toBe(true);
});

test('스테이지 배경 끔: the show without its backdrop', async ({ page }) => {
  await startPlay(page, { stageBackdrop: false });
  await expect(page.locator('.play-canvas')).toHaveAttribute('data-stage-fx', 'standard');
  await expect(page.locator('.play-canvas')).toHaveAttribute('data-stage-backdrop', 'off');
  await expect(page.locator('.play-bg > canvas.bg-stage')).toHaveCount(0);
  await expect(page.locator('.play-bg > .bg-cover-art')).toBeVisible();
  await expect(page.locator('.stage-layer')).not.toHaveCount(0);
});

test('the settings have the stage’s rows, kept for the next play', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('open-settings').click();
  await settingsTab(page, 'fx');
  await expect(page.getByTestId('opt-stage-fx')).toHaveAttribute('data-value', 'standard');
  await chooseSetting(page, 'opt-stage-fx', 'high');
  await page.getByTestId('opt-stage-backdrop').focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('grg.settings.v1') ?? '{}'))).toMatchObject({ stageFx: 'high', stageBackdrop: false });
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
  // the chart's first side long note is on the left (8 s in, three beats): a filter; the next on the right (15.5 s in): a gate
  await expect(canvas).toHaveAttribute('data-fx', 'filter', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-fx', '', { timeout: 10_000 });
  await expect(canvas).toHaveAttribute('data-fx', 'gate', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-fx', '', { timeout: 10_000 });
  // a pause takes whatever is on off (here: the moment the next effect comes on), and once the play is back
  // where it stopped the note still held has its effect again, until it ends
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
  expect((await seen()).filter((fx) => fx !== '')).toEqual(['filter']);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('pause-menu')).toHaveCount(0);
  await expect.poll(async () => (await seen()).slice(before).includes('filter'), { timeout: 30_000 }).toBe(true);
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
