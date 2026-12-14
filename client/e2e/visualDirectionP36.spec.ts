import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';

const SHOTS = 'test-results/visual-direction-p36-shots';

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

test('Phases 3-6 visual direction: 6 instrument hit VFX, hold fold-in, jacket-shaped stage, reprise constellation, 8 genre worlds & WCAG safety', async ({
  page,
}) => {
  test.setTimeout(300_000);
  mkdirSync(SHOTS, { recursive: true });
  const glErrors = watchWebGlErrors(page);
  await page.goto('/');

  const res = await page.evaluate(async () => {
    const mod = (await import('/e2e/visualDirectionProbe.ts' as string)) as typeof import('./visualDirectionProbe');
    return await mod.runVisualDirectionProbe();
  });

  for (const [name, dataUrl] of Object.entries(res.shots)) {
    saveDataUrl(`${SHOTS}/${name}`, dataUrl);
  }

  expect(glErrors, glErrors.join('\n')).toEqual([]);

  // Phase 3: 6 instrument voices produce distinct GPU pixels & clean hold release plays 3D fold-in dissolve
  expect(res.instrumentDrumsVsBassDiff, JSON.stringify(res)).toBeGreaterThan(0.35);
  expect(res.instrumentPianoVsGuitarDiff, JSON.stringify(res)).toBeGreaterThan(0.35);
  expect(res.instrumentSynthVsVocalsDiff, JSON.stringify(res)).toBeGreaterThan(0.3);
  expect(res.lastInstrumentDataset).toBe('vocals');
  expect(res.holdReleaseActive).toBe(1);
  expect(res.holdReleaseTotal).toBe(1);
  expect(res.holdReleaseVisualDiff).toBeGreaterThan(0.5);

  // Phase 4: rich jacket features differentiate straight vivid covers vs symmetric monochrome covers on main stage
  expect(res.jacketDiagAnisotropy).toBeGreaterThan(0.55);
  expect(res.jacketMonoChroma).toBeLessThan(0.08);
  expect(res.jacketDiagonalVsMonoDiff).toBeGreaterThan(8.0);

  // Phase 5: intro opens from first-hit hand side, reprise constellation visibly illuminates wings at default 0.35 brightness, bridge clears warp lines
  expect(res.introLeftOpenLift, `left=${res.introLeftOpenLift} right=${res.introRightOpenLift}`).toBeGreaterThan(res.introRightOpenLift + 0.15);
  expect(res.repriseWingLift, `repriseWingLift=${res.repriseWingLift}`).toBeGreaterThan(1.8);
  expect(res.peakWarpIntensity).toBeGreaterThan(0.25);
  expect(res.bridgeWarpIntensity, `bridge=${res.bridgeWarpIntensity} peak=${res.peakWarpIntensity}`).toBeLessThan(res.peakWarpIntensity * 0.45);

  // Phase 6: all 8 genre worlds render distinctly, freeze cleanly under still mode, and stay <= 2 flashes/s (WCAG limit 3) on high-contrast checker
  expect(res.genreMaterialsSeen).toEqual(['water', 'brass', 'silk', 'windows', 'metal', 'facets', 'circuit', 'breaks']);
  expect(res.minGenrePairwiseDiff, `minGenrePairwiseDiff=${res.minGenrePairwiseDiff}`).toBeGreaterThan(0.8);
  expect(res.stillOuterDiff, `stillOuterDiff=${res.stillOuterDiff}`).toBeLessThan(0.25);
  for (const [key, flashes] of Object.entries(res.wcagByGenre)) {
    expect(flashes, `WCAG ${key}: ${flashes} flashes/s`).toBeLessThanOrEqual(2);
  }
});
