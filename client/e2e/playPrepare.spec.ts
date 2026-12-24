import { expect, test } from '@playwright/test';
import { handedOver, watchHandedOver } from './handedOver';
import { autoplay } from './songSelect';
import { pickStageSong, serveStageCharts, stageSong } from './stageSong';

// All that a play hands to the graphics card (see handedOver.ts) goes there behind its loading card
// (PlayController.prepare): nothing of it is left for the song.
for (const [name, url, keyMode, hdr] of [
  ['with the HDR stage', '/?forcePostFx=1', '6K+FX', 'hdr'],
  ['without it (no graphics card)', '/', '8K', 'bypass'],
] as const) {
  test(`nothing is left to hand to the graphics card once a play runs, ${name}`, async ({ page }) => {
    await watchHandedOver(page);
    const song = await stageSong(page);
    await serveStageCharts(page, song);
    await page.addInitScript((v) => localStorage.setItem('grg.settings.v1', JSON.stringify(v)), {
      lastKeyMode: keyMode,
      lastDifficulty: 'ELITE',
      stageFx: 'high',
      stageBackdrop: true,
      fever: 'AUTO',
    });
    await pickStageSong(page, keyMode, 'ELITE', url);
    await autoplay(page);
    await expect(page.getByTestId('play-screen')).toBeVisible();
    await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });
    const canvas = page.locator('.play-canvas');
    await expect(canvas).toHaveAttribute('data-post-fx', hdr);
    // every part of the preparation was done
    await expect(canvas).toHaveAttribute('data-prepared', /^pictures=\d+ warm=\d+ built=\d+ drawn=\d+ through=\d+ hud=\d+$/);
    // nothing of it shows as the play begins: no judgement, no combo, no FEVER banner
    await expect(page.locator('.hud-combo-num')).toHaveText('');
    await expect(page.getByTestId('hud-fever-cutin')).not.toHaveAttribute('data-fever-cutin', /./);
    await expect(page.locator('.hud.rehearsing, .hud-plates')).toHaveCount(0);

    // taps, long notes, hits and FEVER have all been on the screen by then
    await expect.poll(async () => Number((await page.locator('.hud-combo-num').textContent()) || 0), { timeout: 90_000 }).toBeGreaterThan(60);
    expect(await handedOver(page)).toEqual({ built: [], drawn: [], pictures: [] });

    // the next play finds the browser's own programs there: the HUD is not shown behind its card again
    await page.keyboard.press('Escape');
    await page.getByTestId('pause-menu').getByRole('button', { name: /나가기/ }).click();
    await expect(page.locator('.song-item.active')).toBeVisible();
    await autoplay(page);
    await expect(page.getByTestId('play-screen')).toBeVisible();
    await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });
    await expect(canvas).toHaveAttribute('data-prepared', / hud=\d$/);
  });
}

test('a picture that never comes holds the play back for a few seconds, not for good', async ({ page }) => {
  const song = await stageSong(page);
  await serveStageCharts(page, song);
  await page.route('**/vfx/vfx_flow.webp', () => {
    // (never answered)
  });
  await page.route('**/emblems/*.webp', (route) => route.abort());
  await pickStageSong(page, '4K', 'NORMAL');
  await autoplay(page);
  await expect(page.getByTestId('play-loading')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 60_000 });
  const pictures = await page.locator('.play-canvas').evaluate((c) => Number(/pictures=(\d+)/.exec((c as HTMLElement).dataset.prepared ?? '')?.[1]));
  expect(pictures).toBeGreaterThanOrEqual(3900);
  expect(pictures).toBeLessThan(8000);
  // and the song runs
  await expect.poll(async () => Number((await page.locator('.hud-combo-num').textContent()) || 0), { timeout: 60_000 }).toBeGreaterThan(4);
});

test('a play whose window is left while it is made ready starts paused', async ({ page }) => {
  const song = await stageSong(page);
  await serveStageCharts(page, song);
  await page.route('**/vfx/vfx_flow.webp', () => {
    // (never answered: the preparation waits, and the window is left meanwhile)
  });
  await pickStageSong(page, '4K', 'NORMAL');
  // (by hand: an autoplay goes on without its player)
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('play-loading')).toContainText('화면 준비 중', { timeout: 60_000 });
  await page.evaluate(() => {
    document.hasFocus = () => false;
    window.dispatchEvent(new Event('blur'));
  });
  await expect(page.getByTestId('pause-menu')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('play-loading')).toHaveCount(0);
  // back at the window, Esc plays on
  await page.evaluate(() => {
    document.hasFocus = () => true;
  });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('pause-menu')).toHaveCount(0);
  await expect.poll(async () => Number(await page.locator('.play-canvas').getAttribute('data-song-ms')), { timeout: 60_000 }).toBeGreaterThan(0);
});

test('a play left while it is made ready never starts', async ({ page }) => {
  const song = await stageSong(page);
  await serveStageCharts(page, song);
  await page.route('**/vfx/vfx_flow.webp', () => {
    // (never answered: the preparation waits, and Esc comes meanwhile)
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await pickStageSong(page, '4K', 'NORMAL');
  await autoplay(page);
  await expect(page.getByTestId('play-loading')).toContainText('화면 준비 중', { timeout: 60_000 });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('play-screen')).toHaveCount(0);
  await expect(page.getByTestId('song-item').first()).toBeVisible();
  // past the longest wait: still the song select, and nothing failed on the way
  await page.waitForTimeout(5000);
  await expect(page.getByTestId('play-screen')).toHaveCount(0);
  expect(errors).toEqual([]);
});
