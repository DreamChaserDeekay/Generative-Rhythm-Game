import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { autoplay, settingsTab } from './songSelect';
import { pickStageSong, serveStageCharts, songAt, stageSong, watchSources, type StageChartOptions } from './stageSong';

const SHOTS = 'test-results/phase1-shots';

const earlyDrop: StageChartOptions = {
  alter: (chart) => {
    chart.sections = [
      { startBeat: 0, endBeat: 24, label: 'intro', group: 'A', energy: 0.1 },
      { startBeat: 24, endBeat: 88, label: 'chorus', group: 'B', energy: 1 },
      { startBeat: 88, endBeat: 290, label: 'verse', group: 'C', energy: 0.5 },
    ];
  },
};
const DROP_MS = 11_750;

function watchWebGlErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (msg) => {
    const text = msg.text();
    if (/THREE\.WebGL|Shader Error|GL_INVALID|INVALID_FRAMEBUFFER|WebGL.*error/i.test(text)) errors.push(text);
  });
  page.on('pageerror', (err) => errors.push(String(err)));
  return errors;
}

async function startPlay(page: Page, settings: Record<string, unknown>, url = '/'): Promise<void> {
  const song = await stageSong(page);
  await watchSources(page);
  await serveStageCharts(page, song, earlyDrop);
  await page.addInitScript((v) => localStorage.setItem('grg.settings.v1', JSON.stringify(v)), {
    lastKeyMode: '4K',
    lastDifficulty: 'HARD',
    ...settings,
  });
  await pickStageSong(page, '4K', 'HARD', url);
  await autoplay(page);
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });
}

test('Phase 1 HDR unified pipeline: live gameplay HDR + Selective Dual-Kawase Bloom + Integrated Backdrop (?forcePostFx=1)', async ({ page }) => {
  mkdirSync(SHOTS, { recursive: true });
  const glErrors = watchWebGlErrors(page);
  await startPlay(page, { fxQuality: 'high', stageFx: 'high', stageBackdrop: true }, '/?forcePostFx=1');
  const canvas = page.locator('.play-canvas');

  // Single unified WebGL2 HDR canvas: zero legacy SVG filter, zero second bg-stage canvas
  await expect(canvas).toHaveAttribute('data-post-fx', 'hdr');
  await expect(canvas).toHaveAttribute('data-fx-quality', 'high');
  await expect(canvas).toHaveAttribute('data-stage-backdrop', 'on');
  await expect(canvas).toHaveAttribute('data-stage-picture', 'jacket', { timeout: 20_000 });
  await expect(page.locator('svg.stage-defs')).toHaveCount(0);
  await expect(page.locator('.play-bg > canvas.bg-stage')).toHaveCount(0);
  await expect(page.locator('.play-bg > .bg-cover-art')).toBeHidden();
  await expect(page.locator('.play-stage')).toHaveCSS('filter', 'none');

  // Attach synchronous MutationObserver BEFORE any screenshot so every rendered frame's GPU flash/chroma is captured
  await page.evaluate(() => {
    const w = window as unknown as { __drop?: { maxFlash: number; maxChroma: number; obs: MutationObserver } };
    const el = document.querySelector<HTMLElement>('.play-canvas')!;
    const record = () => {
      w.__drop!.maxFlash = Math.max(w.__drop!.maxFlash, Number(el.dataset.stageFlash || 0));
      w.__drop!.maxChroma = Math.max(w.__drop!.maxChroma, Number(el.dataset.postChroma || 0));
    };
    const obs = new MutationObserver(record);
    w.__drop = { maxFlash: 0, maxChroma: 0, obs };
    obs.observe(el, { attributes: true, attributeFilter: ['data-stage-flash', 'data-post-chroma'] });
    record();
  });

  // Intro frame capture (letterbox bars + subdued integrated HDR backdrop)
  await songAt(page, 1000);
  await expect(canvas).toHaveAttribute('data-stage-scene', 'intro');
  await page.screenshot({ path: `${SHOTS}/01-play-hdr-intro.png` });

  // Wait for exact drop peak onset to capture god-rays + HDR bloom + flash
  await expect(canvas).toHaveAttribute('data-stage-scene', 'peak', { timeout: 30_000 });
  await page.screenshot({ path: `${SHOTS}/02-play-hdr-drop.png` });

  await songAt(page, DROP_MS + 600);
  const telemetry = await page.evaluate(() => {
    const w = window as unknown as { __drop?: { maxFlash: number; maxChroma: number; obs: MutationObserver } };
    w.__drop?.obs.disconnect();
    return { maxFlash: w.__drop?.maxFlash ?? 0, maxChroma: w.__drop?.maxChroma ?? 0 };
  });
  expect(telemetry.maxFlash, JSON.stringify(telemetry)).toBeGreaterThan(0.05);

  // Mid-chorus active notes, beams, hits + HDR backdrop
  await songAt(page, DROP_MS + 3200);
  await page.screenshot({ path: `${SHOTS}/03-play-hdr-chorus.png` });
  await expect(page.locator('.play-stage')).toHaveCSS('filter', 'none');
  // Zero WebGL/GLSL shader compilation or framebuffer errors throughout the entire live HDR play
  expect(glErrors, glErrors.join('\n')).toEqual([]);
});

test('Phase 1 low quality preset cleanly bypasses HDR post-fx while preserving SDR note & gear fidelity', async ({ page }) => {
  mkdirSync(SHOTS, { recursive: true });
  const glErrors = watchWebGlErrors(page);
  await startPlay(page, { fxQuality: 'low', stageFx: 'high', stageBackdrop: true }, '/?forcePostFx=1');
  const canvas = page.locator('.play-canvas');
  await expect(canvas).toHaveAttribute('data-post-fx', 'off');
  await expect(canvas).toHaveAttribute('data-fx-quality', 'low');
  await expect(canvas).toHaveAttribute('data-stage-backdrop', 'off');
  await expect(page.locator('svg.stage-defs')).toHaveCount(0);
  await expect(page.locator('.play-bg > .bg-cover-art')).toBeVisible();
  await songAt(page, DROP_MS + 3200);
  await page.screenshot({ path: `${SHOTS}/04-play-sdr-low-chorus.png` });
  expect(glErrors, glErrors.join('\n')).toEqual([]);
});

test('Phase 1 reducedFlash suppresses GPU chromatic aberration, invert, and shockwave even under forced HDR', async ({ page }) => {
  const glErrors = watchWebGlErrors(page);
  await startPlay(page, { fxQuality: 'high', stageFx: 'high', reducedFlash: true }, '/?forcePostFx=1');
  const canvas = page.locator('.play-canvas');
  await expect(canvas).toHaveAttribute('data-post-fx', 'hdr');

  await page.evaluate(() => {
    const w = window as unknown as { __rf?: { maxChroma: number; anyInvert: boolean; maxFlash: number; raf: number } };
    w.__rf = { maxChroma: 0, anyInvert: false, maxFlash: 0, raf: 0 };
    const el = document.querySelector<HTMLElement>('.play-canvas')!;
    const tick = () => {
      w.__rf!.maxChroma = Math.max(w.__rf!.maxChroma, Number(el.dataset.postChroma || 0));
      if (el.dataset.postInvert === '1') w.__rf!.anyInvert = true;
      w.__rf!.maxFlash = Math.max(w.__rf!.maxFlash, Number(el.dataset.stageFlash || 0));
      w.__rf!.raf = requestAnimationFrame(tick);
    };
    tick();
  });
  await songAt(page, DROP_MS + 650);
  const rf = await page.evaluate(() => {
    const w = window as unknown as { __rf?: { maxChroma: number; anyInvert: boolean; maxFlash: number; raf: number } };
    cancelAnimationFrame(w.__rf?.raf ?? 0);
    return { maxChroma: w.__rf?.maxChroma ?? 0, anyInvert: w.__rf?.anyInvert ?? false, maxFlash: w.__rf?.maxFlash ?? 0 };
  });
  expect(rf.maxChroma).toBe(0);
  expect(rf.anyInvert).toBe(false);
  expect(rf.maxFlash).toBeLessThan(0.5);
  await expect(page.locator('svg.stage-defs')).toHaveCount(0);
  expect(glErrors, glErrors.join('\n')).toEqual([]);
});

test('Phase 1 GPU pixel verification: Selective Dual-Kawase Bloom, edge-safe Radial CA, Shockwave refraction & Transparent BGA Bloom', async ({ page }) => {
  mkdirSync(SHOTS, { recursive: true });
  const glErrors = watchWebGlErrors(page);
  await page.goto('/');

  const result = await page.evaluate(async () => {
    const { runPostFxProbe } = (await import('/src/render/postFxProbe.ts' as string)) as typeof import('../src/render/postFxProbe');
    return runPostFxProbe();
  });

  expect(glErrors, glErrors.join('\n')).toEqual([]);

  // Save visual proof sheets for inspection
  writeFileSync(`${SHOTS}/05-selective-bloom-vs-sdr.png`, Buffer.from(result.bloomPng.split(',')[1], 'base64'));
  writeFileSync(`${SHOTS}/06-radial-ca-and-shockwave.png`, Buffer.from(result.fxPng.split(',')[1], 'base64'));

  // (A) Selective Bloom: HDR bar throws bright Dual-Kawase glow halo; SDR bar stays razor-sharp (zero bleed)
  expect(Math.max(result.sdrHalo[0], result.sdrHalo[1], result.sdrHalo[2]), JSON.stringify(result.sdrHalo)).toBeLessThanOrEqual(4);
  expect(Math.max(result.hdrHalo[0], result.hdrHalo[1], result.hdrHalo[2]), JSON.stringify(result.hdrHalo)).toBeGreaterThan(22);
  // SDR note color stays accurate (linear 0.72 -> sRGB ~221, within 5 of theoretical value)
  expect(result.sdrCenter[2]).toBeGreaterThan(212);
  expect(result.sdrCenter[2]).toBeLessThan(230);
  expect(result.hdrCenter[2]).toBeGreaterThan(245);

  // (B) Transparent BGA mode: getImageData returns straight RGBA; bloom halo over alpha=0 keeps vivid RGB & smooth alpha
  expect(result.transHalo[2], JSON.stringify(result.transHalo)).toBeGreaterThan(180);
  expect(result.transHalo[3], JSON.stringify(result.transHalo)).toBeGreaterThan(20);
  expect(result.transHalo[3], JSON.stringify(result.transHalo)).toBeLessThan(250);
  expect(result.transEmpty[3], JSON.stringify(result.transEmpty)).toBeLessThanOrEqual(2);

  // (C) Edge-safe Radial Chromatic Aberration: crisp R-B channel split near edges with ZERO black border bands
  expect(result.maxRbDiff).toBeGreaterThan(25);
  expect(result.borderLeft[2]).toBeGreaterThan(result.interior[2] * 0.75);
  expect(result.borderRight[2]).toBeGreaterThan(result.interior[2] * 0.75);

  // (D) Shockwave refraction bends the expanding wave ring while keeping screen center note zone stable
  expect(result.ringDiff).toBeGreaterThan(15);
  expect(result.centerDiff).toBeLessThanOrEqual(3);
});

test('Phase 1 settings UI shows 이펙트 품질 preset under 연출·배경 tab', async ({ page }) => {
  mkdirSync(SHOTS, { recursive: true });
  await page.goto('/');
  await page.getByTestId('open-settings').click();
  await settingsTab(page, 'fx');
  await expect(page.getByTestId('opt-fx-quality')).toBeVisible();
  await expect(page.getByTestId('opt-fx-quality')).toHaveAttribute('data-value', 'high');
  await page.screenshot({ path: `${SHOTS}/07-settings-fx-quality.png` });
});
