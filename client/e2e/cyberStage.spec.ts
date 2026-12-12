import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { autoplay } from './songSelect';
import { pickStageSong, serveStageCharts, songAt, stageSong, watchSources, type StageChartOptions } from './stageSong';

const SHOTS = 'test-results/phase3-shots';

const earlyDrop: StageChartOptions = {
  alter: (chart) => {
    chart.sections = [
      { startBeat: 0, endBeat: 24, label: 'intro', group: 'A', energy: 0.15 },
      { startBeat: 24, endBeat: 88, label: 'chorus', group: 'B', energy: 1.0 },
      { startBeat: 88, endBeat: 290, label: 'verse', group: 'C', energy: 0.55 },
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

function saveDataUrl(path: string, dataUrl: string): void {
  writeFileSync(path, Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64'));
}

test('Phase 3 GPU probe: 3D cyber arena, FFT audio reactivity, 3D warp beams, note readability & reducedFlash/still safety', async ({
  page,
}) => {
  mkdirSync(SHOTS, { recursive: true });
  const glErrors = watchWebGlErrors(page);
  await page.goto('/');

  const res = await page.evaluate(async () => {
    const mod = (await import('/e2e/cyberStageProbe.ts' as string)) as typeof import('./cyberStageProbe');
    return await mod.runCyberStageProbe();
  });

  saveDataUrl(`${SHOTS}/01-cyber-stage-groove-quiet.png`, res.groovePng);
  saveDataUrl(`${SHOTS}/02-cyber-stage-peak-audio-rave.png`, res.peakPng);
  saveDataUrl(`${SHOTS}/03-cyber-stage-build-warp-3d.png`, res.buildWarpPng);
  saveDataUrl(`${SHOTS}/04-cyber-stage-reduced-flash.png`, res.reducedPng);

  expect(glErrors, glErrors.join('\n')).toEqual([]);

  // 1) Idle / stage-off stays strictly invisible (0/255 diff on outer flanks & full-screen on->off roundtrip)
  expect(res.idleActive).toBe(false);
  expect(res.idleMaxDiff).toBeLessThanOrEqual(2);
  expect(res.roundtripMaxDiff).toBeLessThanOrEqual(1);

  // 2) Active peak 3D cyber arena lights up BOTH symmetrical outer flanks vividly
  expect(res.loudLeftFlankLift, JSON.stringify(res)).toBeGreaterThan(10);
  expect(res.loudRightFlankLift, JSON.stringify(res)).toBeGreaterThan(10);

  // 3) Real-time 4-band FFT audio reactivity clearly elevates flanking EQ towers & stage glow
  expect(res.loudFlankLum).toBeGreaterThan(res.quietFlankLum + 5);
  expect(res.loudEqMean).toBeGreaterThan(res.quietEqMean + 0.4);

  // 4) 3D Warp Speed Beams drive buildup speed sensation
  expect(res.buildWarpIntensity).toBeGreaterThan(0.7);

  // 5) Note highway readability preserved even during MAX PEAK + loud FFT + 3D warp beams (and FEVER parity)
  expect(
    res.peakNoFeverOuterNoteContrast,
    `peak outer lane 0 WCAG=${res.peakNoFeverOuterNoteContrast}:1 (bare=${res.bareOuterNoteContrast}:1)`,
  ).toBeGreaterThanOrEqual(7.0);
  expect(
    res.peakNoFeverInnerNoteContrast,
    `peak inner lane 1 WCAG=${res.peakNoFeverInnerNoteContrast}:1 (bare=${res.bareInnerNoteContrast}:1)`,
  ).toBeGreaterThanOrEqual(7.0);
  expect(
    res.outerLaneNoteContrast,
    `peak+FEVER outer lane 0 WCAG=${res.outerLaneNoteContrast}:1 (bareFever=${res.bareFeverOuterNoteContrast}:1)`,
  ).toBeGreaterThanOrEqual(res.bareFeverOuterNoteContrast * 0.92);
  expect(
    res.innerLaneNoteContrast,
    `peak+FEVER inner lane 1 WCAG=${res.innerLaneNoteContrast}:1 (bareFever=${res.bareFeverInnerNoteContrast}:1)`,
  ).toBeGreaterThanOrEqual(res.bareFeverInnerNoteContrast * 0.92);
  expect(res.outerLaneNoteContrast).toBeGreaterThanOrEqual(6.0);
  expect(res.innerLaneNoteContrast).toBeGreaterThanOrEqual(6.0);

  // 6) reducedFlash & prefers-reduced-motion (still) safety bounds
  expect(res.reducedWarpIntensity).toBeLessThanOrEqual(0.25);
  expect(res.reducedLaserIntensity).toBeLessThan(res.peakLaserIntensity * 0.4);
  expect(res.stillWarpIntensity).toBe(0);
  // Under prefers-reduced-motion (`still`), 250ms apart with contrasting beat/FFT audio keeps outer stage static
  expect(
    res.stillFlankChangedPx,
    `stillFlankChangedPx=${res.stillFlankChangedPx} (bare=${res.bareFlankChangedPx})`,
  ).toBeLessThanOrEqual(Math.max(200, Math.round(res.bareFlankChangedPx * 1.5)));
});

test('Phase 3 live gameplay E2E: 3D cyber stage active, legacy 2D .stage-lines retired, deterministic fallback under E2E & 0 WebGL errors', async ({
  page,
}) => {
  mkdirSync(SHOTS, { recursive: true });
  const glErrors = watchWebGlErrors(page);
  const song = await stageSong(page);
  await watchSources(page);
  await serveStageCharts(page, song, earlyDrop);

  // Under E2E (GOOGLE_API_KEY/GEMINI_API_KEY cleared in playwright.config.ts), server never calls paid Gemini API
  // and returns a deterministic offline fallback without locking fallback into stage_script.json
  const firstScript = await page.request.get(`/api/songs/${song.id}/stage-script`);
  expect(firstScript.ok()).toBe(true);
  const firstJson = (await firstScript.json()) as {
    script: { version: number; source: string; architecture: string; sections: unknown[] };
    cached: boolean;
  };
  expect(firstJson.script.version).toBe(1);
  expect(firstJson.script.source).toBe('fallback');
  expect(firstJson.cached).toBe(false);
  expect(firstJson.script.sections.length).toBeGreaterThan(0);

  const secondScript = await page.request.get(`/api/songs/${song.id}/stage-script`);
  expect(secondScript.ok()).toBe(true);
  const secondJson = (await secondScript.json()) as { script: unknown; cached: boolean };
  expect(secondJson.cached).toBe(false);
  expect(secondJson.script).toEqual(firstJson.script);

  await page.addInitScript((v) => localStorage.setItem('grg.settings.v1', JSON.stringify(v)), {
    lastKeyMode: '4K',
    lastDifficulty: 'HARD',
    fxQuality: 'high',
    stageFx: 'high',
    stageBackdrop: true,
    hitEffectSize: 'normal',
  });
  await pickStageSong(page, '4K', 'HARD', '/?forcePostFx=1');
  await autoplay(page);
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });

  const canvas = page.locator('.play-canvas');
  await expect(canvas).toHaveAttribute('data-post-fx', 'hdr');
  await expect(canvas).toHaveAttribute('data-cyber-stage', 'on');
  await expect(canvas).toHaveAttribute('data-stage-arch', /^(cyber-cathedral|neon-tunnel|prism-grid|orbital-ring)$/);
  await expect(canvas).toHaveAttribute('data-stage-director', 'fallback');
  await expect(page.locator('svg.stage-defs')).toHaveCount(0);
  // Legacy 2D CSS/Canvas speedlines are completely retired in favor of 3D Warp Speed Beams
  await expect(page.locator('.stage-lines')).toHaveCount(0);

  await expect(canvas).toHaveAttribute('data-stage-scene', 'peak', { timeout: 30_000 });
  await page.screenshot({ path: `${SHOTS}/05-live-play-cyber-drop.png` });

  await songAt(page, DROP_MS + 2400);
  await page.screenshot({ path: `${SHOTS}/06-live-play-cyber-chorus.png` });

  expect(glErrors, glErrors.join('\n')).toEqual([]);
});
