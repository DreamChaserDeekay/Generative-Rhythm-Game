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

test('Phase 1 HDR split-pass pipeline: live gameplay HDR + Selective Bloom + capped Integrated Backdrop (?forcePostFx=1)', async ({ page }) => {
  mkdirSync(SHOTS, { recursive: true });
  const glErrors = watchWebGlErrors(page);
  await startPlay(page, { fxQuality: 'high', stageFx: 'high', stageBackdrop: true }, '/?forcePostFx=1');
  const canvas = page.locator('.play-canvas');

  // Single unified WebGL2 canvas: zero legacy SVG filter, zero second bg-stage canvas, crisp native backdrop (<= 1920px at high)
  await expect(canvas).toHaveAttribute('data-post-fx', 'hdr');
  await expect(canvas).toHaveAttribute('data-fx-quality', 'high');
  await expect(canvas).toHaveAttribute('data-stage-backdrop', 'on');
  await expect(canvas).toHaveAttribute('data-stage-picture', 'jacket', { timeout: 20_000 });
  await expect(canvas).toHaveAttribute('data-backdrop-px', /^(\d+)x(\d+)$/);
  const bp = await canvas.getAttribute('data-backdrop-px');
  const bpW = Number(bp?.split('x')[0] ?? 0);
  expect(bpW, `backdrop width ${bp}`).toBeGreaterThanOrEqual(1280);
  expect(bpW, `backdrop width ${bp}`).toBeLessThanOrEqual(1920);

  await expect(page.locator('svg.stage-defs')).toHaveCount(0);
  await expect(page.locator('.play-bg > canvas.bg-stage')).toHaveCount(0);
  await expect(page.locator('.play-bg > .bg-cover-art')).toBeHidden();

  // Synchronous MutationObserver records every rendered frame's GPU flash/chroma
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

  // Intro frame capture
  await songAt(page, 1000);
  await expect(canvas).toHaveAttribute('data-stage-scene', 'intro');
  await page.screenshot({ path: `${SHOTS}/01-play-hdr-intro.png` });

  // Exact drop peak onset capture (backdrop-only shockwave + HDR god-rays + selective bloom)
  await expect(canvas).toHaveAttribute('data-stage-scene', 'peak', { timeout: 30_000 });
  await page.screenshot({ path: `${SHOTS}/02-play-hdr-drop.png` });

  await songAt(page, DROP_MS + 600);
  const telemetry = await page.evaluate(() => {
    const w = window as unknown as { __drop?: { maxFlash: number; maxChroma: number; obs: MutationObserver } };
    w.__drop?.obs.disconnect();
    return { maxFlash: w.__drop?.maxFlash ?? 0, maxChroma: w.__drop?.maxChroma ?? 0 };
  });
  expect(telemetry.maxFlash, JSON.stringify(telemetry)).toBeGreaterThan(0.02);

  // Mid-chorus active play capture
  await songAt(page, DROP_MS + 3200);
  await page.screenshot({ path: `${SHOTS}/03-play-hdr-chorus.png` });
  await expect(page.locator('svg.stage-defs')).toHaveCount(0);
  expect(glErrors, glErrors.join('\n')).toEqual([]);
});

test('Phase 1 low quality fallback bypasses HDR while preserving CSS stage colour look (zero SVG)', async ({ page }) => {
  const glErrors = watchWebGlErrors(page);
  await startPlay(page, { fxQuality: 'low', stageFx: 'high', stageBackdrop: true }, '/?forcePostFx=1');
  const canvas = page.locator('.play-canvas');
  await expect(canvas).toHaveAttribute('data-post-fx', 'off');
  await expect(canvas).toHaveAttribute('data-fx-quality', 'low');
  await expect(canvas).toHaveAttribute('data-stage-backdrop', 'off');
  await expect(page.locator('svg.stage-defs')).toHaveCount(0);
  await expect(page.locator('.play-bg > .bg-cover-art')).toBeVisible();

  // Verify fallback mode still applies lightweight compositor CSS saturate during buildup/drop (never SVG url())
  await page.evaluate(() => {
    const w = window as unknown as { __fallbackFilters: string[]; __fbObs: MutationObserver };
    w.__fallbackFilters = [];
    const stage = document.querySelector<HTMLElement>('.play-stage')!;
    const obs = new MutationObserver(() => {
      if (stage.style.filter) w.__fallbackFilters.push(stage.style.filter);
    });
    w.__fbObs = obs;
    obs.observe(stage, { attributes: true, attributeFilter: ['style'] });
  });
  await songAt(page, DROP_MS + 500);
  const filters = await page.evaluate(() => {
    const w = window as unknown as { __fallbackFilters: string[]; __fbObs: MutationObserver };
    w.__fbObs.disconnect();
    return w.__fallbackFilters;
  });
  expect(filters.some((f) => /saturate\(/.test(f)), JSON.stringify(filters)).toBe(true);
  for (const f of filters) expect(f).not.toContain('url(');
  expect(glErrors, glErrors.join('\n')).toEqual([]);
});

test('Phase 1 reducedFlash suppresses GPU chromatic aberration, invert, and shockwave even under forced HDR', async ({ page }) => {
  const glErrors = watchWebGlErrors(page);
  await startPlay(page, { fxQuality: 'high', stageFx: 'high', reducedFlash: true }, '/?forcePostFx=1');
  const canvas = page.locator('.play-canvas');
  await expect(canvas).toHaveAttribute('data-post-fx', 'hdr');

  await page.evaluate(() => {
    const w = window as unknown as { __rf?: { maxChroma: number; anyInvert: boolean; maxFlash: number; obs: MutationObserver; stageObs: MutationObserver } };
    const el = document.querySelector<HTMLElement>('.play-canvas')!;
    const stage = document.querySelector<HTMLElement>('.play-stage')!;
    const state = { maxChroma: 0, anyInvert: false, maxFlash: 0 };
    const obs = new MutationObserver(() => {
      state.maxChroma = Math.max(state.maxChroma, Number(el.dataset.postChroma || 0));
      if (el.dataset.postInvert === '1') state.anyInvert = true;
      state.maxFlash = Math.max(state.maxFlash, Number(el.dataset.stageFlash || 0));
    });
    const stageObs = new MutationObserver(() => {
      if (/invert|url\(/.test(stage.style.filter)) state.anyInvert = true;
    });
    obs.observe(el, { attributes: true, attributeFilter: ['data-post-chroma', 'data-post-invert', 'data-stage-flash'] });
    stageObs.observe(stage, { attributes: true, attributeFilter: ['style'] });
    w.__rf = { ...state, obs, stageObs };
    Object.defineProperty(w, '__rfState', { value: state, configurable: true });
  });
  await songAt(page, DROP_MS + 650);
  const rf = await page.evaluate(() => {
    const w = window as unknown as {
      __rf?: { obs: MutationObserver; stageObs: MutationObserver };
      __rfState?: { maxChroma: number; anyInvert: boolean; maxFlash: number };
    };
    w.__rf?.obs.disconnect();
    w.__rf?.stageObs.disconnect();
    return w.__rfState ?? { maxChroma: 0, anyInvert: false, maxFlash: 0 };
  });
  expect(rf.maxChroma).toBe(0);
  expect(rf.anyInvert).toBe(false);
  expect(rf.maxFlash).toBeLessThan(0.5);
  await expect(page.locator('svg.stage-defs')).toHaveCount(0);
  expect(glErrors, glErrors.join('\n')).toEqual([]);
});

test('Phase 1 exact same-frame TrackRenderer A/B comparison: 1:1 SDR note & gear fidelity (<= 2/255) + selective judge bloom', async ({ page }) => {
  mkdirSync(SHOTS, { recursive: true });
  const glErrors = watchWebGlErrors(page);
  await page.goto('/');

  const cmp = await page.evaluate(async () => {
    const { runSameFrameTrackCompare } = (await import('/e2e/postFxProbe.ts' as string)) as typeof import('./postFxProbe');
    return runSameFrameTrackCompare();
  });

  expect(glErrors, glErrors.join('\n')).toEqual([]);
  writeFileSync(`${SHOTS}/04a-same-frame-hdr-high.png`, Buffer.from(cmp.hdrPng.split(',')[1], 'base64'));
  writeFileSync(`${SHOTS}/04b-same-frame-sdr-low.png`, Buffer.from(cmp.sdrPng.split(',')[1], 'base64'));

  // P1-2 verification: notes and gear body at the exact same frozen song timestamp match SDR within <= 2/255
  expect(cmp.noteMaxDiff, `note diff: max=${cmp.noteMaxDiff}, mean=${cmp.noteMeanDiff}`).toBeLessThanOrEqual(2);
  expect(cmp.gearMaxDiff, `gear diff: max=${cmp.gearMaxDiff}, mean=${cmp.gearMeanDiff}`).toBeLessThanOrEqual(2);
  // Meanwhile the judge line itself visibly gains selective HDR Dual-Kawase neon glow in `high` vs `low`
  expect(cmp.judgeBloomLift, `judge bloom lift=${cmp.judgeBloomLift}`).toBeGreaterThan(10);
});

test('Phase 1 GPU pixel proof: 6 SDR swatches (<= 1/255), drop shockwave judge-line stability (< 1px @1080p), Selective Bloom, Radial CA & backdropMaxPx', async ({ page }) => {
  mkdirSync(SHOTS, { recursive: true });
  const glErrors = watchWebGlErrors(page);
  await page.goto('/');

  const result = await page.evaluate(async () => {
    const { runPostFxProbe } = (await import('/e2e/postFxProbe.ts' as string)) as typeof import('./postFxProbe');
    return runPostFxProbe();
  });

  expect(glErrors, glErrors.join('\n')).toEqual([]);
  writeFileSync(`${SHOTS}/05-selective-bloom-vs-sdr.png`, Buffer.from(result.bloomPng.split(',')[1], 'base64'));
  writeFileSync(`${SHOTS}/06-radial-ca-and-backdrop.png`, Buffer.from(result.fxPng.split(',')[1], 'base64'));

  // P1-2: All 6 benchmark SDR color & sRGB alpha-blending swatches match direct SDR within <= 1/255 (opaque & transparent)
  for (const sw of result.swatches) {
    expect(sw.maxDiffOpaque, `${sw.name} opaque: sdr=${sw.sdr} hdr=${sw.hdrOpaque}`).toBeLessThanOrEqual(1);
    expect(sw.maxDiffTransparent, `${sw.name} transparent: sdr=${sw.sdr} hdr=${sw.hdrTransparent}`).toBeLessThanOrEqual(1);
  }

  // P1-1: Drop shockwave (0..400ms) moves the judge line by strictly < 1px at 1080p while visibly refracting the backdrop
  expect(result.judgeLineMaxShift1080p, `judge shift @1080p=${result.judgeLineMaxShift1080p}`).toBeLessThan(1);
  expect(result.backdropShockwaveDiff, `backdrop shockwave diff=${result.backdropShockwaveDiff}`).toBeGreaterThan(10);

  // Selective Bloom: SDR bar throws 0 glow bleed; HDR emitter bar throws vivid Dual-Kawase glow
  expect(Math.max(result.sdrHalo[0], result.sdrHalo[1], result.sdrHalo[2]), JSON.stringify(result.sdrHalo)).toBeLessThanOrEqual(1);
  expect(Math.max(result.hdrHalo[0], result.hdrHalo[1], result.hdrHalo[2]), JSON.stringify(result.hdrHalo)).toBeGreaterThan(25);

  // Transparent BGA mode: bloom halo over alpha=0 keeps vivid straight RGBA color & smooth semi-transparent alpha
  expect(result.transHalo[2], JSON.stringify(result.transHalo)).toBeGreaterThan(140);
  expect(result.transHalo[3], JSON.stringify(result.transHalo)).toBeGreaterThan(20);
  expect(result.transHalo[3], JSON.stringify(result.transHalo)).toBeLessThan(250);
  expect(result.transEmpty[3], JSON.stringify(result.transEmpty)).toBeLessThanOrEqual(2);

  // Edge-safe Radial Chromatic Aberration: strong R-B channel split near edges with ZERO black border bands
  expect(result.maxRbDiff).toBeGreaterThan(25);
  expect(result.borderLeft[2]).toBeGreaterThan(result.interior[2] * 0.75);
  expect(result.borderRight[2]).toBeGreaterThan(result.interior[2] * 0.75);

  // High-res `backdropMaxPx` caps backdrop RT dimensions cleanly across quality tiers (1080p/1440p/720p)
  expect(result.backdropResHigh).toBe('1920x1080');
  expect(result.backdropResUltra).toBe('2560x1440');
  expect(result.backdropResMedium).toBe('1280x720');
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
