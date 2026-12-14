import { expect, test } from '@playwright/test';
import { autoplay } from './songSelect';
import { pickStageSong, serveStageCharts, stageSong } from './stageSong';

test('one recorded 6K+FX run keeps its judgements and score across low, high and reduced-flash rendering', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('/');
  const { original, runs } = await page.evaluate(async () => {
    const probe = await import('/e2e/playReplayProbe.ts' as string) as typeof import('./playReplayProbe');
    return probe.replayWithGraphics();
  });
  expect(errors).toEqual([]);
  expect(original.breaks).toBe(1);
  expect(original.score).toBeGreaterThan(0);
  expect(runs).toHaveLength(3);
  for (const run of runs) expect(run).toEqual(original);
});

// Unlike sync-auto this runs a regular play, including both side cards and the moving gear.
test('wide gear: level readouts avoid the track and song plate on resize', async ({ page }) => {
  test.setTimeout(150_000);
  const song = await stageSong(page);
  const width = 1.4;
  const { offsetMs, tempoMap } = song.analysis.timing;
  const beat = (ms: number) => (ms - offsetMs) * tempoMap[0].bpm / 60_000;
  await serveStageCharts(page, song, { noEffects: true, alter: ({ notes }) => {
    const end = notes.findIndex(n => n.t >= 16_000);
    // A hold crosses the left half of both labels, followed by a rest.
    notes.splice(0, end,
      { lane: 2, type: 'tap', t: 12_000, beat: beat(12_000) },
      { lane: 1, type: 'hold', t: 12_000, beat: beat(12_000), endT: 13_500, endBeat: beat(13_500) });
  } });
  await page.addInitScript((laneWidthScale) => localStorage.setItem('grg.settings.v1', JSON.stringify({
    lastKeyMode: '4K', lastDifficulty: 'HARD', stageFx: 'standard', laneWidthScale, judgeCounter: true, pacemaker: '95',
  })), width);
  await pickStageSong(page, '4K', 'HARD');
  await page.evaluate(async () => {
    const { AudioEngine } = await import('/src/audio/AudioEngine.ts' as string);
    AudioEngine.prototype.songTimeAtPerf = () => Number(document.body.dataset.songMs ?? 12_000);
  });
  await autoplay(page);
  await expect(page.locator('.hud.playing-compact .hud-readouts')).toBeVisible({ timeout: 40_000 });
  const labels = page.locator('.hud-judge-text, .hud-combo-num');
  const masked = () => labels.evaluateAll(els => els.map(el => getComputedStyle(el).maskImage.includes('linear-gradient')));
  await expect.poll(masked).toEqual([true, true]);
  const sizes = [[1280, 720], [1024, 768], [960, 540], [1920, 1080]];
  for (const [w, h] of sizes) {
    await page.setViewportSize({ width: w, height: h });
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const stats = await page.evaluate(async (scale) => {
      const { HUD_UNIT } = await import('/src/render/TrackRenderer.ts' as string);
      const box = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
      const matrix = new DOMMatrix(getComputedStyle(document.querySelector('.hud-plane')!).transform);
      const edge = (x: number, row: number) => {
        const y = (row * (matrix.m14 * x + matrix.m44) - matrix.m12 * x - matrix.m42) / (matrix.m22 - row * matrix.m24);
        const p = matrix.transformPoint({ x, y });
        return p.x / p.w;
      };
      const half = 4 * scale * HUD_UNIT;
      const l = box('.hud-readouts'), r = box('.hud-meter');
      const left = Math.min(edge(-half, l.top), edge(-half, l.bottom)) - l.right;
      const right = r.left - Math.max(edge(half, r.top), edge(half, r.bottom));
      return { left, right, clearance: l.top - box('.hud-info').bottom, rate: box('.hud-rate').height,
        maxCombo: document.querySelector('.hud-max-combo')?.getBoundingClientRect().height ?? 0,
        fits: l.left >= 0 && r.right <= innerWidth && r.top >= 0 && l.bottom <= innerHeight,
      };
    }, width);
    console.log('HUD', w, h, JSON.stringify(stats));
    await page.screenshot({ path: `test-results/readouts-${w}.png` });
    expect.soft(stats.fits).toBe(true);
    expect.soft(stats.left).toBeGreaterThan(16);
    expect.soft(stats.right).toBeGreaterThan(16);
    expect.soft(stats.clearance).toBeGreaterThan(4);
    expect.soft(stats.rate).toBeGreaterThanOrEqual(14);
    expect.soft(stats.maxCombo).toBeGreaterThanOrEqual(14);
  }
  await page.evaluate(() => { document.body.dataset.songMs = '14000'; });
  await expect.poll(masked).toEqual([false, false]);
});
