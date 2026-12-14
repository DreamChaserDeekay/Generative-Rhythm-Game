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
  saveDataUrl(`${SHOTS}/08a-stage-rail-idle.png`, res.railIdlePng);
  saveDataUrl(`${SHOTS}/08b-stage-rail-keypress-ripple.png`, res.railRipplePng);
  saveDataUrl(`${SHOTS}/09-stage-density-sparse.png`, res.sparseDensityPng);
  saveDataUrl(`${SHOTS}/10-stage-density-dense.png`, res.denseDensityPng);
  saveDataUrl(`${SHOTS}/11-ez2on-drift-classical.png`, res.ez2onDriftClassicalPng);
  saveDataUrl(`${SHOTS}/12-ez2on-prism-electronic.png`, res.ez2onPrismPng);
  saveDataUrl(`${SHOTS}/13-ez2on-kaleido-electronic.png`, res.ez2onKaleidoPng);
  saveDataUrl(`${SHOTS}/14a-ez2on-tunnel-v0-circle-b035.png`, res.ez2onTunnelV0Png);
  saveDataUrl(`${SHOTS}/14b-ez2on-tunnel-v1-hex-b035.png`, res.ez2onTunnelV1Png);
  saveDataUrl(`${SHOTS}/14c-ez2on-tunnel-v2-diamond-b035.png`, res.ez2onTunnelV2Png);

  expect(glErrors, glErrors.join('\n')).toEqual([]);

  // 1) Idle / stage-off & stageBackdrop=false stay strictly invisible (0/255 diff), while ending cinematics stay ON under stageFx=off
  expect(res.idleActive).toBe(false);
  expect(res.idleMaxDiff).toBeLessThanOrEqual(2);
  expect(res.roundtripMaxDiff).toBeLessThanOrEqual(1);
  expect(res.backdropOffActive).toBe(false);
  expect(res.backdropOffMaxDiff).toBeLessThanOrEqual(1);
  expect(res.stageOffGameplayActive).toBe(false);
  expect(res.stageOffEndingActive).toBe(true);

  // 2) Active peak velocity stage (Option B rail EQ + gear slipstream + peripheral warp) lights BOTH flanks symmetrically
  expect(res.loudLeftFlankLift, JSON.stringify(res)).toBeGreaterThan(2.5);
  expect(res.loudRightFlankLift, JSON.stringify(res)).toBeGreaterThan(2.5);

  // 3) Real-time 3-band rail-hugging FFT audio reactivity clearly elevates rail bars & flank glow
  expect(res.loudFlankLum).toBeGreaterThan(res.quietFlankLum + 1.5);
  expect(res.loudEqMean).toBeGreaterThan(res.quietEqMean + 0.35);

  // 4) 3D Warp Speed Beams & Gear-Flank Slipstream Particles drive hyper-velocity buildup sensation
  expect(res.buildWarpIntensity).toBeGreaterThan(0.7);
  expect(res.buildSlipstreamIntensity).toBeGreaterThan(0.7);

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
  expect(res.reducedSlipstreamIntensity).toBeLessThan(res.peakSlipstreamIntensity * 0.45);
  expect(res.stillWarpIntensity).toBe(0);
  // Under prefers-reduced-motion (`still`), 250ms apart with contrasting beat/FFT audio keeps outer stage static
  expect(
    res.stillFlankChangedPx,
    `stillFlankChangedPx=${res.stillFlankChangedPx} (bare=${res.bareFlankChangedPx})`,
  ).toBeLessThanOrEqual(Math.max(200, Math.round(res.bareFlankChangedPx * 1.5)));

  // 7) Amplified key-press rail ripple, particle presence, EZ2ON native-res 4-scene sharpness & genre profile contrast
  expect(res.railPressPulse, `railPressPulse=${res.railPressPulse}`).toBeGreaterThan(0.5);
  expect(res.railPressLift, `railPressLift=${res.railPressLift}`).toBeGreaterThan(2.0);
  expect(res.denseParticleDensity, `sparse=${res.sparseParticleDensity} dense=${res.denseParticleDensity}`).toBeGreaterThan(
    res.sparseParticleDensity + 0.35,
  );
  expect(res.denseOuterLum, `sparseOuterLum=${res.sparseOuterLum} denseOuterLum=${res.denseOuterLum}`).toBeGreaterThan(
    res.sparseOuterLum + 1.8,
  );
  expect(res.speed1VelocityScale).toBeCloseTo(1.0, 3);
  expect(res.speed2VelocityScale).toBeCloseTo(2.0, 3);
  expect(res.ez2onPictureKind).toBe('jacket');
  // Pure backdrop-only sharpness (zero 3D particles/rails mixed in) at default brightness 0.35 on illustrated jacket art
  expect(res.ez2onDriftSharpness, `bdDriftSharp=${res.ez2onDriftSharpness}`).toBeGreaterThan(0.55);
  expect(res.ez2onPrismSharpness, `bdPrismSharp=${res.ez2onPrismSharpness}`).toBeGreaterThan(0.75);
  expect(res.ez2onKaleidoSharpness, `bdKaleidoSharp=${res.ez2onKaleidoSharpness}`).toBeGreaterThan(0.65);
  expect(res.ez2onTunnelV0Sharpness, `bdTunV0Sharp=${res.ez2onTunnelV0Sharpness}`).toBeGreaterThan(0.65);
  expect(res.ez2onTunnelV1Sharpness, `bdTunV1Sharp=${res.ez2onTunnelV1Sharpness}`).toBeGreaterThan(0.65);
  expect(res.ez2onTunnelV2Sharpness, `bdTunV2Sharp=${res.ez2onTunnelV2Sharpness}`).toBeGreaterThan(0.65);
  expect(res.ez2onOuterNoteContrast, `ez2onOuter=${res.ez2onOuterNoteContrast}:1`).toBeGreaterThanOrEqual(7.0);
  expect(res.ez2onInnerNoteContrast, `ez2onInner=${res.ez2onInnerNoteContrast}:1`).toBeGreaterThanOrEqual(7.0);
  // Classical profile clearly calms outer warp & slipstream vs electronic_cyber
  expect(res.classicalWarpIntensity).toBeLessThanOrEqual(0.22);
  expect(res.classicalSlipstreamIntensity).toBeLessThanOrEqual(0.45);
  expect(res.electronicWarpIntensity).toBeGreaterThan(res.classicalWarpIntensity * 2.5);
  expect(res.electronicSlipstreamIntensity).toBeGreaterThan(res.classicalSlipstreamIntensity * 1.5);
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
    script: { version: number; source: string; visualProfile: string; architecture: string; sections: unknown[] };
    cached: boolean;
  };
  expect(firstJson.script.version).toBe(1);
  expect(firstJson.script.source).toBe('fallback');
  expect(firstJson.script.visualProfile).toMatch(/^(classical|jazz_lounge|melodic_pop|electronic_cyber)$/);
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
  await expect(canvas).toHaveAttribute('data-visual-profile', /^(classical|jazz_lounge|melodic_pop|electronic_cyber)$/);
  await expect(page.locator('svg.stage-defs')).toHaveCount(0);
  // Legacy 2D CSS/Canvas speedlines are completely retired in favor of 3D Warp Speed Beams
  await expect(page.locator('.stage-lines')).toHaveCount(0);

  await expect(canvas).toHaveAttribute('data-stage-scene', 'peak', { timeout: 30_000 });
  await page.screenshot({ path: `${SHOTS}/05-live-play-cyber-drop.png` });

  await songAt(page, DROP_MS + 2400);
  await page.screenshot({ path: `${SHOTS}/06-live-play-cyber-chorus.png` });

  expect(glErrors, glErrors.join('\n')).toEqual([]);
});

test('Stage OFF master gating: turning off stageBackdrop OR stageFx completely hides 3D cyber stage & backdrop', async ({
  page,
}) => {
  mkdirSync(SHOTS, { recursive: true });
  const glErrors = watchWebGlErrors(page);
  const song = await stageSong(page);
  await watchSources(page);
  await serveStageCharts(page, song, earlyDrop);

  // Case A: stageBackdrop = false while stageFx = high -> BOTH backdrop AND 3D cyber stage stay strictly OFF
  await page.addInitScript((v) => localStorage.setItem('grg.settings.v1', JSON.stringify(v)), {
    lastKeyMode: '4K',
    lastDifficulty: 'HARD',
    fxQuality: 'high',
    stageFx: 'high',
    stageBackdrop: false,
  });
  await pickStageSong(page, '4K', 'HARD', '/?forcePostFx=1');
  await autoplay(page);
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });
  const canvas = page.locator('.play-canvas');
  await expect(canvas).toHaveAttribute('data-stage-backdrop', 'off');
  await expect(canvas).toHaveAttribute('data-cyber-stage', 'off');
  await expect(page.locator('.play-bg > .bg-cover-art')).toBeVisible();

  // Case B: stageFx = off while stageBackdrop = true -> BOTH backdrop AND 3D cyber stage stay strictly OFF
  await page.addInitScript((v) => localStorage.setItem('grg.settings.v1', JSON.stringify(v)), {
    lastKeyMode: '4K',
    lastDifficulty: 'HARD',
    fxQuality: 'high',
    stageFx: 'off',
    stageBackdrop: true,
  });
  await pickStageSong(page, '4K', 'HARD', '/?forcePostFx=1');
  await autoplay(page);
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });
  await expect(canvas).toHaveAttribute('data-stage-fx', 'off');
  await expect(canvas).toHaveAttribute('data-stage-backdrop', 'off');
  await expect(canvas).toHaveAttribute('data-cyber-stage', 'off');
  await songAt(page, 2500);
  await page.screenshot({ path: `${SHOTS}/07-live-play-stage-off.png` });

  expect(glErrors, glErrors.join('\n')).toEqual([]);
});

async function runWcagGateSlice(
  page: import('@playwright/test').Page,
  startIdx: number,
  endIdx: number,
) {
  const glErrors = watchWebGlErrors(page);
  await page.goto('/');

  const allConfigs = await page.evaluate(async () => {
    const mod = (await import('/e2e/cyberStageProbe.ts' as string)) as typeof import('./cyberStageProbe');
    return [...mod.DEFAULT_BRIGHTNESS_WCAG_CONFIGS];
  });
  expect(allConfigs.length).toBe(17);
  const configs = allConfigs.slice(startIdx, endIdx);

  const cases: Array<import('./cyberStageProbe').StageVelocityWcagCase> = [];
  for (const cfg of configs) {
    const c = await page.evaluate(async (one) => {
      const mod = (await import('/e2e/cyberStageProbe.ts' as string)) as typeof import('./cyberStageProbe');
      return await mod.runDefaultBrightnessWcagCase(one);
    }, cfg);
    cases.push(c);
    const detail = `${c.name}: ${c.flashesPerSec}/s (max=${c.maxConcurrentPx}px win=${c.maxWindow})`;
    console.log('STAGE_VELOCITY_WCAG_CASE', detail);
    expect(c.flashesPerSec, detail).toBeLessThan(3.0);
    if (c.still) {
      expect(c.flashesPerSec, detail).toBe(0);
    } else if (c.visualProfile === 'classical') {
      expect(c.flashesPerSec, detail).toBeLessThanOrEqual(1.0);
    } else if (c.reducedFlash) {
      expect(c.flashesPerSec, detail).toBeLessThanOrEqual(1.0);
    } else {
      expect(c.flashesPerSec, detail).toBeLessThanOrEqual(2.0);
    }
  }

  console.log(`STAGE_VELOCITY_WCAG[${startIdx}..${endIdx}]`, JSON.stringify(cases));
  expect(glErrors, glErrors.join('\n')).toEqual([]);
}

test('Default-brightness WCAG 2.3.1 gate (Part 1/2): peak, reducedFlash (tunnel & prism), classical & primary stress (9 configs)', async ({
  page,
}) => {
  test.setTimeout(25 * 60_000);
  await runWcagGateSlice(page, 0, 9);
});

test('Default-brightness WCAG 2.3.1 gate (Part 2/2): scene, brightness, speed, mixed & still matrix (8 configs)', async ({
  page,
}) => {
  test.setTimeout(25 * 60_000);
  await runWcagGateSlice(page, 9, 17);
});
