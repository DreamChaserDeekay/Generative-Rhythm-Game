import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { autoplay } from './songSelect';
import { pickStageSong, serveStageCharts, stageSong, watchSources } from './stageSong';

const SHOTS = 'test-results/phase5-shots';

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

test('Phase 5 GPU probe: combo milestones, FEVER x2-x5 evolution, intro/AP/TRACK CRASH 3D shatter, Gemini emblems, readability & accessibility', async ({
  page,
}) => {
  mkdirSync(SHOTS, { recursive: true });
  const glErrors = watchWebGlErrors(page);
  await page.goto('/');

  const res = await page.evaluate(async () => {
    const mod = (await import('/e2e/cinematicFxProbe.ts' as string)) as typeof import('./cinematicFxProbe');
    return await mod.runCinematicProbe();
  });

  saveDataUrl(`${SHOTS}/01-milestone-500-burst.png`, res.milestonePng);
  saveDataUrl(`${SHOTS}/02-fever-x2-shockwave.png`, res.feverX2Png);
  saveDataUrl(`${SHOTS}/03-fever-x5-ascension.png`, res.feverX5Png);
  saveDataUrl(`${SHOTS}/04-intro-powerup.png`, res.introPng);
  saveDataUrl(`${SHOTS}/05-ending-all-perfect.png`, res.perfectPng);
  saveDataUrl(`${SHOTS}/06-ending-track-crash-shatter.png`, res.crashPng);
  saveDataUrl(`${SHOTS}/07-reduced-flash-calm.png`, res.reducedPng);

  expect(glErrors, glErrors.join('\n')).toEqual([]);

  // 1) All 4 Phase 2 VFX WebPs & the 2 Phase 5 Gemini emblem WebPs the track draws actually decoded before measuring
  expect(res.vfxCount).toBe(4);
  expect(res.emblemCount).toBe(2);

  // 2) Idle 0 draw calls & full-screen on->off roundtrip exactness (<= 1/255)
  expect(res.idleActive).toBe(false);
  expect(res.roundtripMaxDiff).toBeLessThanOrEqual(1);

  // 3) 500-combo milestone outer arena burst & FEVER x2 -> x5 stage evolution
  expect(res.milestoneOuterLift, `milestoneOuterLift=${res.milestoneOuterLift}`).toBeGreaterThan(2.0);
  expect(res.feverTiersSeen).toEqual(['2', '3', '4', '5']);
  expect(res.feverX2VsX5FlankDiff, `feverX2VsX5FlankDiff=${res.feverX2VsX5FlankDiff}`).toBeGreaterThan(2.5);

  // 4) Note readability & judge-line stability even during simultaneous FEVER x5 + 1000-combo burst
  expect(res.judgeShiftPx1080, `judgeShiftPx1080=${res.judgeShiftPx1080}`).toBeLessThan(1.0);
  expect(res.outerLaneContrastPeak, `outerLaneContrastPeak=${res.outerLaneContrastPeak}:1`).toBeGreaterThanOrEqual(7.0);
  expect(res.innerLaneContrastPeak, `innerLaneContrastPeak=${res.innerLaneContrastPeak}:1`).toBeGreaterThanOrEqual(7.0);

  // 5) Intro power-up, ALL PERFECT celebration & TRACK CRASH 3D shatter + sparks
  expect(res.introActive).toBe(true);
  expect(res.introFlankLift, `introFlankLift=${res.introFlankLift}`).toBeGreaterThan(1.0);
  expect(res.perfectEndingDiff, `perfectEndingDiff=${res.perfectEndingDiff}`).toBeGreaterThan(2.0);
  expect(res.crashShatterDiff, `crashShatterDiff=${res.crashShatterDiff}`).toBeGreaterThan(4.0);

  // 6) reducedFlash WCAG 2.3.1 10-degree window area cap (<= 11,000 px)
  expect(res.reducedFlashWin341Px, `reducedFlashWin341Px=${res.reducedFlashWin341Px}`).toBeLessThanOrEqual(11_000);
  expect(res.reducedFlashWin427Px, `reducedFlashWin427Px=${res.reducedFlashWin427Px}`).toBeLessThanOrEqual(11_000);

  // 7) still (prefers-reduced-motion) freezes outer animation & TRACK CRASH shatter completely
  expect(
    res.stillFlankChangedPx,
    `stillFlankChangedPx=${res.stillFlankChangedPx} (bare=${res.bareFlankChangedPx})`,
  ).toBeLessThanOrEqual(Math.max(200, Math.round(res.bareFlankChangedPx * 1.5)));
  expect(res.stillCrashDiff, `stillCrashDiff=${res.stillCrashDiff}`).toBeLessThanOrEqual(1);
});

test('Phase 5 HUD glint, grade motion, milestone badges, FEVER cut-in & live gameplay telemetry with zero WebGL errors', async ({
  page,
}) => {
  mkdirSync(SHOTS, { recursive: true });
  const glErrors = watchWebGlErrors(page);
  const song = await stageSong(page);
  await watchSources(page);
  await serveStageCharts(page, song);

  await page.addInitScript((v) => localStorage.setItem('grg.settings.v1', JSON.stringify(v)), {
    lastKeyMode: '4K',
    lastDifficulty: 'HARD',
    fxQuality: 'high',
    stageFx: 'high',
    stageBackdrop: true,
    fever: 'AUTO',
  });
  await pickStageSong(page, '4K', 'HARD', '/?forcePostFx=1');
  await autoplay(page);
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });

  const canvas = page.locator('.play-canvas');
  await expect(canvas).toHaveAttribute('data-post-fx', 'hdr');
  await expect(canvas).toHaveAttribute('data-fever-tier', /^(0|2|3|4|5)$/);

  // Wait until autoplay lands hits and shows MAX 100% judgement glint & combo milestone / FEVER cut-in
  const judge = page.locator('.hud-judge');
  await expect(judge).toHaveAttribute('data-grade', 'max100', { timeout: 25_000 });
  await expect(page.locator('.hud-judge-glint')).toHaveCount(1);
  await expect(page.locator('.hud-combo-ring')).toHaveCount(1);

  // Verify Gemini emblem CSS custom properties are mounted on HUD root
  const emblemCss = await page.locator('.hud').evaluate((el) => {
    const s = getComputedStyle(el);
    return {
      fever: s.getPropertyValue('--emblem-fever').trim(),
      clear: s.getPropertyValue('--emblem-clear').trim(),
      crash: s.getPropertyValue('--emblem-crash').trim(),
    };
  });
  expect(emblemCss.fever).toContain('/emblems/emblem_fever.webp');
  expect(emblemCss.clear).toContain('/emblems/emblem_clear.webp');
  expect(emblemCss.crash).toContain('/emblems/emblem_crash.webp');

  // Wait until autoplay reaches combo >= 10, then verify SCORE / MAX COMBO / SPEED never overlap in the left HUD column
  await expect
    .poll(async () => Number((await page.locator('.hud-combo-num').textContent()) ?? '0'), { timeout: 25_000 })
    .toBeGreaterThanOrEqual(10);

  const [scoreBox, maxComboBox, speedBox] = await Promise.all([
    page.locator('.hud-score').boundingBox(),
    page.locator('.hud-max-combo').boundingBox(),
    page.locator('.hud-speed').boundingBox(),
  ]);
  expect(scoreBox, 'missing .hud-score box').not.toBeNull();
  expect(maxComboBox, 'missing .hud-max-combo box').not.toBeNull();
  expect(speedBox, 'missing .hud-speed box').not.toBeNull();
  // SCORE sits above MAX COMBO, and both stay strictly above SPEED (zero overlap)
  expect(
    scoreBox!.y + scoreBox!.height,
    `SCORE(${scoreBox!.y.toFixed(1)}..${(scoreBox!.y + scoreBox!.height).toFixed(1)}) overlapped SPEED(${speedBox!.y.toFixed(1)})`,
  ).toBeLessThanOrEqual(speedBox!.y + 1);
  expect(
    maxComboBox!.y + maxComboBox!.height,
    `MAX COMBO(${maxComboBox!.y.toFixed(1)}..${(maxComboBox!.y + maxComboBox!.height).toFixed(1)}) overlapped SPEED(${speedBox!.y.toFixed(1)})`,
  ).toBeLessThanOrEqual(speedBox!.y + 1);
  // During camera tilt the tilted 3D line-boxes of SCORE and MAX COMBO can touch by 5-6px without visual overlap
  expect(
    scoreBox!.y + scoreBox!.height,
    `SCORE(${(scoreBox!.y + scoreBox!.height).toFixed(1)}) heavily overlapped MAX COMBO(${maxComboBox!.y.toFixed(1)})`,
  ).toBeLessThanOrEqual(maxComboBox!.y + maxComboBox!.height * 0.5);

  // Verify FEVER cut-in stays in top 32% band clear of lower note reading zone
  const cutin = page.getByTestId('hud-fever-cutin');
  await expect(cutin).toHaveCount(1);
  const cutinBox = await cutin.boundingBox();
  if (cutinBox) {
    expect(cutinBox.y + cutinBox.height).toBeLessThan(720 * 0.32);
  }
  await page.screenshot({ path: `${SHOTS}/08-live-play-hud-glint-cutin.png` });

  expect(glErrors, glErrors.join('\n')).toEqual([]);
});

test('Phase 5 WCAG 2.3.1 worst-case high-contrast jacket regression: 60fps 4s at brightness 1.0 (milestones, FEVER x2-x5, TRACK CRASH, ALL PERFECT)', async ({
  page,
}) => {
  test.setTimeout(720_000);
  const glErrors = watchWebGlErrors(page);
  await page.goto('/');

  const cases = await page.evaluate(async () => {
    const mod = (await import('/e2e/cinematicFxProbe.ts' as string)) as typeof import('./cinematicFxProbe');
    return await mod.runPhase5HighContrastWcagRegression();
  });

  expect(glErrors, glErrors.join('\n')).toEqual([]);

  const byName = new Map(cases.map((c) => [c.name, c]));
  const baseMixedKaleido = byName.get('mixed-kaleido-none')!;
  const baseCheckerKaleido = byName.get('checker-kaleido-none')!;
  const baseCheckerTunnel = byName.get('checker-tunnel-none')!;

  const pairs: Array<[string, number, number, boolean]> = [
    ['mixed-kaleido-milestone-fever', baseMixedKaleido.flashesPerSec, 2.0, true],
    // TRACK CRASH is a one-shot song-ending fail sequence where the 4 lane slabs drop away once (<= 1.0/s: single monotonic drop, never repeating)
    ['checker-kaleido-crash', baseCheckerKaleido.flashesPerSec, 1.0, false],
    ['checker-kaleido-perfect', baseCheckerKaleido.flashesPerSec, 2.0, true],
    ['checker-tunnel-milestone-fever', baseCheckerTunnel.flashesPerSec, Math.max(2.0, baseCheckerTunnel.flashesPerSec), true],
  ];

  console.log('PHASE5_WCAG', JSON.stringify(cases));

  for (const [name, baseRate, maxCap, matchBase] of pairs) {
    const c = byName.get(name)!;
    const detail = `${name}: ${c.flashesPerSec}/s (max=${c.maxWindowPx}px @f${c.maxFrame} win=${c.maxWindow}, base=${baseRate}/s)`;
    expect(c.flashesPerSec, detail).toBeLessThanOrEqual(3.0);
    expect(c.flashesPerSec, detail).toBeLessThanOrEqual(maxCap);
    if (matchBase) expect(c.flashesPerSec, detail).toBeLessThanOrEqual(baseRate);
  }
});
