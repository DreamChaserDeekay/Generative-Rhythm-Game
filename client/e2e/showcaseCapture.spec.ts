import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { autoplay } from './songSelect';
import { pickStageSong, serveStageCharts, stageSong, watchSources } from './stageSong';

const SHOTS = 'test-results/showcase-shots';

function saveDataUrl(path: string, dataUrl: string): void {
  writeFileSync(path, Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64'));
}

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    const t = m.text();
    if (m.type() === 'error' || /THREE\.WebGL|Shader Error|GL_INVALID|INVALID_FRAMEBUFFER|WebGL.*error/i.test(t)) {
      errors.push(t);
    }
  });
  return errors;
}

test('Commercial VFX Showcase Gallery: capture all major upgraded screens and Phase 1-6 VFX states', async ({ page }) => {
  test.setTimeout(240_000);
  mkdirSync(SHOTS, { recursive: true });
  const errors = watchErrors(page);

  const song = await stageSong(page);
  await watchSources(page);
  await serveStageCharts(page, song);

  await page.addInitScript(
    (v) => localStorage.setItem('grg.settings.v1', JSON.stringify(v)),
    {
      lastKeyMode: '4K',
      lastDifficulty: 'HARD',
      fxQuality: 'high',
      stageFx: 'high',
      stageBackdrop: true,
      fever: 'AUTO',
      fxSound: true,
      hitSound: true,
      hitSoundPack: 'arcade',
      sfxVolume: 0.7,
    },
  );

  // 1) Song Select Screen
  await pickStageSong(page, '4K', 'HARD', '/?forcePostFx=1');
  await page.screenshot({ path: `${SHOTS}/01-select-screen.png` });

  // 2) Settings -> 연출·배경 Tab
  await page.keyboard.press('F10');
  await expect(page.getByTestId('settings-screen')).toBeVisible();
  await page.getByRole('tab', { name: /연출·배경/ }).click();
  await expect(page.getByTestId('opt-fx-quality')).toBeVisible();
  await page.getByTestId('opt-fx-quality').focus();
  await page.screenshot({ path: `${SHOTS}/02-settings-visual-fx.png` });

  // 3) Settings -> 소리 Tab (5 hit packs + announcer default OFF note)
  await page.getByRole('tab', { name: /소리/ }).click();
  await expect(page.getByTestId('opt-hit-sound-pack')).toBeVisible();
  await page.getByTestId('opt-announcer-voice').focus();
  await expect(page.getByTestId('opt-announcer-voice')).toContainText('끔');
  await page.screenshot({ path: `${SHOTS}/03-settings-sound-sfx.png` });

  // 4) Live 4K HARD Play (HDR Selective Bloom + 3D Cyber Stage + Metallic MAX 100% Glint + Clean HUD)
  await page.keyboard.press('Escape');
  await expect(page.locator('.select-screen')).toBeVisible();
  await page.locator('.song-item.active').focus();
  await autoplay(page);
  await expect(page.getByTestId('play-screen')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });
  await expect(page.locator('.play-canvas')).toHaveAttribute('data-post-fx', 'hdr');
  await expect
    .poll(async () => Number((await page.locator('.hud-combo-num').textContent()) ?? '0'), { timeout: 25_000 })
    .toBeGreaterThanOrEqual(20);
  await page.screenshot({ path: `${SHOTS}/04-play-4k-cyber-stage-hdr.png` });

  // Return to select and switch to 6K+FX for Phase 4 Live FX Ribbons
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('pause-menu')).toBeVisible();
  await page.keyboard.press('q');
  await expect(page.locator('.select-screen')).toBeVisible();

  // 5) Live 6K+FX Play (3D Side FX Ribbons + Live FX Synchronization)
  await pickStageSong(page, '6K+FX', 'HARD', '/?forcePostFx=1');
  await autoplay(page);
  await expect(page.getByTestId('play-screen')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });
  await expect(page.locator('.play-canvas')).toHaveAttribute('data-fx-visual', /.+/, { timeout: 35_000 });
  await page.screenshot({ path: `${SHOTS}/05-play-6k-fx-ribbons.png` });

  // 6-12) High-precision HDR WebGL2 Probe Frames (decoded Gemini 2K VFX & Emblem textures)
  await page.goto('/');
  const probes = await page.evaluate(async () => {
    const hitMod = (await import('/e2e/hitVfxProbe.ts' as string)) as typeof import('./hitVfxProbe');
    const fxMod = (await import('/e2e/fxVisualProbe.ts' as string)) as typeof import('./fxVisualProbe');
    const cinMod = (await import('/e2e/cinematicFxProbe.ts' as string)) as typeof import('./cinematicFxProbe');
    const hit = await hitMod.runHitVfxProbe();
    const fx = await fxMod.runFxVisualProbe();
    const cin = await cinMod.runCinematicProbe();
    return {
      hitMax100: hit.max100.png,
      hitChord: hit.chord.png,
      fxDualRetrigger: fx.dualRetriggerPng,
      feverX5: cin.feverX5Png,
      milestone500: cin.milestonePng,
      allPerfect: cin.perfectPng,
      trackCrash: cin.crashPng,
    };
  });

  saveDataUrl(`${SHOTS}/06-vfx-hit-max100.png`, probes.hitMax100);
  saveDataUrl(`${SHOTS}/07-vfx-hit-3k-chord.png`, probes.hitChord);
  saveDataUrl(`${SHOTS}/08-vfx-fx-dual-retrigger.png`, probes.fxDualRetrigger);
  saveDataUrl(`${SHOTS}/09-vfx-fever-x5-ascension.png`, probes.feverX5);
  saveDataUrl(`${SHOTS}/10-vfx-milestone-500.png`, probes.milestone500);
  saveDataUrl(`${SHOTS}/11-vfx-all-perfect-finale.png`, probes.allPerfect);
  saveDataUrl(`${SHOTS}/12-vfx-track-crash-shatter.png`, probes.trackCrash);

  expect(errors, errors.join('\n')).toEqual([]);
});
