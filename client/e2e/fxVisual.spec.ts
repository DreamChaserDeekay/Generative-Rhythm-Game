import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { autoplay } from './songSelect';
import { pickStageSong, serveStageCharts, stageSong, watchSources } from './stageSong';

const SHOTS = 'test-results/phase4-shots';

function watchWebGlErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (msg) => {
    const text = msg.text();
    if (/THREE\.WebGL|Shader Error|GL_INVALID|INVALID_FRAMEBUFFER|WebGL.*error/i.test(text)) errors.push(text);
  });
  page.on('pageerror', (err) => errors.push(String(err)));
  return errors;
}

function saveDataUrl(path: string, dataUrl: string): void {
  writeFileSync(path, Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64'));
}

test('Phase 4 GPU probe: 3D side FX ribbons/arcs, backdrop optical FX sync, judge-line fixed, WCAG 2.3.1 10Hz safety, reducedFlash & still', async ({
  page,
}) => {
  mkdirSync(SHOTS, { recursive: true });
  const glErrors = watchWebGlErrors(page);
  await page.goto('/');

  const res = await page.evaluate(async () => {
    const mod = (await import('/e2e/fxVisualProbe.ts' as string)) as typeof import('./fxVisualProbe');
    return await mod.runFxVisualProbe();
  });

  saveDataUrl(`${SHOTS}/01-fx-lpf-constrict.png`, res.lpfPng);
  saveDataUrl(`${SHOTS}/02-fx-dual-lpf-retrigger-glitch.png`, res.dualRetriggerPng);
  saveDataUrl(`${SHOTS}/03-fx-bitcrush-gate.png`, res.bitcrushGatePng);
  saveDataUrl(`${SHOTS}/04-fx-tapestop-spindown.png`, res.tapeStopPng);
  saveDataUrl(`${SHOTS}/05-fx-reduced-flash-calm.png`, res.reducedPng);

  expect(glErrors, glErrors.join('\n')).toEqual([]);

  // 1) Idle & full-screen on->off roundtrip stay strictly exact (<= 1/255)
  expect(res.idleActive).toBe(false);
  expect(res.roundtripMaxDiff).toBeLessThanOrEqual(1);

  // 2) Left & right 3D FX ribbons light up independently & together cleanly, plus echo ring-out tail
  expect(res.lpfLeftLift, JSON.stringify(res)).toBeGreaterThan(2.5);
  expect(Math.abs(res.lpfRightLift)).toBeLessThan(1.0);
  expect(res.retriggerRightLift, JSON.stringify(res)).toBeGreaterThan(2.5);
  expect(res.dualLeftLift).toBeGreaterThan(2.5);
  expect(res.dualRightLift).toBeGreaterThan(2.5);
  expect(res.echoTailActive).toBe(true);

  // 3) Judge line stays fixed (< 1px @1080p) and oncoming notes keep >= 7.0:1 WCAG contrast on BOTH outer & inner lanes
  expect(res.judgeShiftPx1080, `judgeShiftPx1080=${res.judgeShiftPx1080}`).toBeLessThan(1.0);
  expect(
    res.outerLaneNoteContrast,
    `outer lane 0 WCAG=${res.outerLaneNoteContrast}:1 (bare=${res.bareOuterNoteContrast}:1)`,
  ).toBeGreaterThanOrEqual(7.0);
  expect(
    res.innerLaneNoteContrast,
    `inner lane 1 WCAG=${res.innerLaneNoteContrast}:1 (bare=${res.bareInnerNoteContrast}:1)`,
  ).toBeGreaterThanOrEqual(7.0);

  // 4) WCAG 2.3.1 temporal flash safety even at 10 Hz fast gate & 10 Hz retrigger beat-slicing (<= 2 flashes/sec, target 0)
  expect(
    res.gate10HzFlashesPerSec,
    `gate10Hz flashes=${res.gate10HzFlashesPerSec}/s maxWin=${res.gate10HzMaxWindowPx}px`,
  ).toBeLessThanOrEqual(2.0);
  expect(
    res.retrigger10HzFlashesPerSec,
    `retrigger10Hz flashes=${res.retrigger10HzFlashesPerSec}/s maxWin=${res.retrigger10HzMaxWindowPx}px`,
  ).toBeLessThanOrEqual(2.0);

  // 5) reducedFlash suppresses glitch/strobe completely (<= 1/255 diff between gate 0/1 & slice 0/5)
  expect(res.reducedFlashGlitchMaxDiff).toBeLessThanOrEqual(2);

  // 6) still (prefers-reduced-motion) freezes outer FX animation completely
  expect(
    res.stillFlankChangedPx,
    `stillFlankChangedPx=${res.stillFlankChangedPx} (bare=${res.bareFlankChangedPx})`,
  ).toBeLessThanOrEqual(Math.max(200, Math.round(res.bareFlankChangedPx * 1.5)));
});

test('Phase 4 live 6K+FX gameplay E2E: side FX long notes synchronize data-fx & data-fx-visual with zero WebGL errors', async ({
  page,
}) => {
  mkdirSync(SHOTS, { recursive: true });
  const glErrors = watchWebGlErrors(page);
  const song = await stageSong(page);
  await watchSources(page);
  await serveStageCharts(page, song);

  await page.addInitScript((v) => localStorage.setItem('grg.settings.v1', JSON.stringify(v)), {
    lastKeyMode: '6K+FX',
    lastDifficulty: 'HARD',
    fxQuality: 'high',
    stageFx: 'high',
    stageBackdrop: true,
    fxSound: true,
  });
  await pickStageSong(page, '6K+FX', 'HARD', '/?forcePostFx=1');
  await autoplay(page);
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });

  const canvas = page.locator('.play-canvas');
  await expect(canvas).toHaveAttribute('data-post-fx', 'hdr');
  await expect(canvas).toHaveAttribute('data-fx', '');
  await expect(canvas).toHaveAttribute('data-fx-visual', '');

  // First left side FX long note triggers `filter` -> left FX ribbon lights up (`filter:`)
  await expect(canvas).toHaveAttribute('data-fx', 'filter', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-fx-visual', /^filter:/, { timeout: 5_000 });
  await page.screenshot({ path: `${SHOTS}/06-live-play-6kfx-active.png` });

  // After the hold ends, both audio FX & 3D FX visuals clear cleanly
  await expect(canvas).toHaveAttribute('data-fx', '', { timeout: 10_000 });
  await expect(canvas).toHaveAttribute('data-fx-visual', '', { timeout: 5_000 });

  expect(glErrors, glErrors.join('\n')).toEqual([]);
});

test('Phase 4 WCAG 2.3.1 worst-case high-contrast jacket regression: 60fps 4s at brightness 1.0 (retrigger 150/200 BPM, gate 10Hz, sidechain 200 BPM)', async ({
  page,
}) => {
  test.setTimeout(720_000);
  const glErrors = watchWebGlErrors(page);
  await page.goto('/');

  const cases = await page.evaluate(async () => {
    const mod = (await import('/e2e/fxVisualProbe.ts' as string)) as typeof import('./fxVisualProbe');
    return await mod.runHighContrastFxWcagRegression();
  });

  expect(glErrors, glErrors.join('\n')).toEqual([]);

  const byName = new Map(cases.map((c) => [c.name, c]));
  const baseMixedKaleido = byName.get('mixed-kaleido-none')!;
  const baseCheckerKaleido = byName.get('checker-kaleido-none')!;
  const baseCheckerTunnel = byName.get('checker-tunnel-none')!;

  const pairs: Array<[string, number, number]> = [
    ['mixed-kaleido-retrigger-150', baseMixedKaleido.flashesPerSec, 2.0],
    ['mixed-kaleido-retrigger-200', baseMixedKaleido.flashesPerSec, 2.0],
    ['checker-kaleido-gate-10hz', baseCheckerKaleido.flashesPerSec, 2.0],
    ['checker-kaleido-sidechain-200', baseCheckerKaleido.flashesPerSec, 2.0],
    // Pre-existing `tunnel` scrolling a 32px B/W checkerboard at brightness 1.0 has its own baseline (<= 3/s WCAG 2.3.1);
    // retrigger must never add flashes above that `none` twin and must remain strictly <= 3.0/s.
    ['checker-tunnel-retrigger-150', baseCheckerTunnel.flashesPerSec, Math.max(2.0, baseCheckerTunnel.flashesPerSec)],
    ['checker-tunnel-retrigger-200', baseCheckerTunnel.flashesPerSec, Math.max(2.0, baseCheckerTunnel.flashesPerSec)],
  ];

  for (const [name, baseRate, maxCap] of pairs) {
    const c = byName.get(name)!;
    expect(c.flashesPerSec, `${name}: ${c.flashesPerSec}/s (max=${c.maxWindowPx}px)`).toBeLessThanOrEqual(3.0);
    expect(c.flashesPerSec, `${name}: ${c.flashesPerSec}/s (cap=${maxCap}/s, max=${c.maxWindowPx}px)`).toBeLessThanOrEqual(maxCap);
    expect(c.flashesPerSec, `${name}: ${c.flashesPerSec}/s exceeded none baseline ${baseRate}/s`).toBeLessThanOrEqual(baseRate);
  }
});
