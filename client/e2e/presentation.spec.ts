import { expect, test, type Page } from '@playwright/test';
import { autoplay, chooseSetting, play, playOptions, settingsTab } from './songSelect';
import { pickStageSong, serveStageCharts, stageSong } from './stageSong';

const shots = 'test-results/phase7-presets';
const stored = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('grg.settings.v1') ?? '{}'));

test('the play panel and settings share the current key mode, keyboard navigation and cinema help', async ({ page }) => {
  await serveStageCharts(page, await stageSong(page));
  await pickStageSong(page, '4K', 'HARD');
  await playOptions(page);
  const row = page.getByTestId('quick-presentation');
  await expect(row).toHaveAccessibleName('4K 플레이 연출');
  await page.getByTestId('rule-ruleset').press('ArrowDown');
  await expect(row).toBeFocused();
  await row.press('ArrowRight');
  await expect(row).toHaveAttribute('aria-valuetext', '집중');
  await expect(page.getByTestId('play-options-help')).toContainText('오차 바');
  await page.keyboard.press('Escape');
  await page.keyboard.press('F10');
  await settingsTab(page, 'fx');
  await expect(page.getByTestId('opt-presentation')).toHaveAttribute('data-value', 'focus');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '6K+FX', exact: true }).click();
  await page.keyboard.press('F10');
  await settingsTab(page, 'fx');
  await expect(page.getByTestId('opt-presentation')).toHaveAttribute('data-value', 'concert');
  await chooseSetting(page, 'opt-presentation', 'cinema');
  await expect(page.getByTestId('settings-help')).toContainText('직접 플레이');
  await page.keyboard.press('Escape');
  await page.reload();
  await playOptions(page);
  await expect(row).toHaveAccessibleName('6K+FX 플레이 연출');
  await expect(row).toHaveAttribute('aria-valuetext', '감상');
  await row.focus();
  await expect(page.getByTestId('play-options-help')).toContainText('자동 플레이와 리플레이에서만');
  const body = page.locator('.select-panel-body');
  expect(await body.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: shots + '/options.png' });
  expect((await stored(page)).presentation).toEqual({ '4K': 'focus', '6K+FX': 'cinema' });
});

test('same chart in three presets, live speed and cover edits, manual cinema fallback and its replay', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  const song = await stageSong(page);
  song.analysis.timing = { offsetMs: 0, tempoMap: [{ beat: 0, bpm: 120 }], meter: [{ measure: 0, beatsPerMeasure: 4 }] };
  await serveStageCharts(page, song, { noEffects: true, alter(chart) {
    chart.sections = [{ startBeat: 0, endBeat: 64, label: 'chorus', energy: 0.85, confidence: 1 }];
    chart.notes = Array.from({ length: 24 }, (_, i) => ({
      beat: 22 + i / 2, lane: [0, 2, 1, 3][i % 4], type: 'tap', t: 11_000 + i * 250,
    }));
  } });
  await page.route('**/api/scores', r => r.fulfill({ json: { id: 7, records: [] } }));
  const prefs = { stageFx: 'standard', stageBackdrop: true, cameraFx: 0.8, bgBrightness: 0.35,
    keyBeamLength: 1, hitEffectSize: 'normal', pacemaker: 'OFF', errorBar: false };
  await page.addInitScript(s => localStorage.setItem('grg.settings.v1', JSON.stringify(s)), {
    ...prefs, lastKeyMode: '4K', lastDifficulty: 'HARD', fxQuality: 'high', hiSpeed: 4, judgeCounter: true,
  });
  await pickStageSong(page, '4K', 'HARD', '/?forcePostFx=1');
  // Sample the real renderer on the same note each time, independent of software GPU speed.
  await page.evaluate(async () => {
    const { AudioEngine } = await import('/src/audio/AudioEngine.ts' as string);
    AudioEngine.prototype.songTimeAtPerf = () => Number(document.body.dataset.ms ?? 0);
    const { TrackRenderer } = await import('/src/render/TrackRenderer.ts' as string) as typeof import('../src/render/TrackRenderer');
    const render = TrackRenderer.prototype.render;
    TrackRenderer.prototype.render = function (frame, now) {
      render.call(this, frame, now);
      document.body.dataset.renderedMs = String(frame.post?.state?.songMs);
      document.body.dataset.measurement = JSON.stringify({ ...this.cyberStageStats, fixed: frame.camera === undefined });
    };
  });
  const clock = (ms: number) => page.evaluate(t => { document.body.dataset.ms = String(t); }, ms);
  const canvas = page.locator('.play-canvas');
  const hud = page.locator('.hud');
  for (const preset of ['concert', 'focus', 'cinema']) {
    await playOptions(page);
    await chooseSetting(page, 'quick-presentation', preset);
    await page.keyboard.press('Escape');
    await autoplay(page);
    await expect(hud).toHaveAttribute('data-mode', 'auto', { timeout: 30_000 });
    await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 30_000 });
    await expect(canvas).toHaveAttribute('data-cyber-stage', 'on');
    await expect(canvas).toHaveAttribute('data-stage-fx', preset === 'focus' ? 'low' : preset === 'cinema' ? 'high' : 'standard');
    // Auto inputs also use the song clock. Render each onset so a jump cannot
    // collapse all the notes into the last judgement.
    for (let ms = 11_000; ms <= 12_000; ms += 250) {
      await clock(ms);
      await page.waitForFunction(t => document.body.dataset.renderedMs === String(t), ms);
    }
    const stats = await page.evaluate(() => JSON.parse(document.body.dataset.measurement!));
    expect(stats.fixed).toBe(preset === 'focus');
    expect(stats.slipstreamCount).toBe(preset === 'focus' ? 106 : 320);
    expect(stats.warpCount).toBe(preset === 'focus' ? 40 : 160);
    await expect(hud.locator('.hud-readouts')).toBeVisible({ visible: preset !== 'cinema' });
    await expect(hud.locator('.hud-meter')).toBeVisible({ visible: preset !== 'cinema' });
    await expect(hud.locator('.hud-chip').first()).toHaveText('AUTO');
    await expect(hud.locator('.hud-progress')).toBeVisible();
    await expect(hud.locator('.hud-combo-num')).toBeVisible();
    await expect(hud.locator('.hud-combo-num')).toHaveText('5');
    if (preset === 'focus') {
      await expect(hud.locator('.hud-pace-label')).toHaveText('vs BEST');
      await expect(page.getByTestId('hud-error-bar')).toBeVisible();
    } else {
      await expect(page.getByTestId('hud-error-bar')).toHaveCount(0);
    }
    await page.screenshot({ path: shots + '/' + preset + '.png' });
    if (preset === 'focus') {
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('Shift+PageDown');
      expect(await stored(page)).toMatchObject({ ...prefs, hiSpeed: 4.1, sudden: 0.025, presentation: { '4K': 'focus' } });
      await page.keyboard.press('Shift+PageUp');
      await page.keyboard.press('ArrowDown');
    }
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('pause-menu')).toBeVisible();
    await page.keyboard.press('KeyQ');
    await expect(page.getByTestId('play-screen')).toHaveCount(0);
    await clock(0);
  }
  await play(page);
  await expect(hud).toHaveAttribute('data-mode', 'play', { timeout: 30_000 });
  await expect(hud.locator('.hud-readouts')).toBeVisible();
  await expect(canvas).toHaveAttribute('data-stage-fx', 'standard');
  await clock(song.analysis.durationMs + 5000);
  await expect(page.getByTestId('result-screen')).toBeVisible({ timeout: 30_000 });
  await clock(0);
  await expect(async () => {
    await page.keyboard.press('Space');
    await expect(page.getByTestId('watch-replay')).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  await page.getByTestId('watch-replay').click();
  await expect(hud).toHaveAttribute('data-mode', 'replay', { timeout: 30_000 });
  await expect(hud.locator('.hud-chip').first()).toHaveText('REPLAY');
  await expect(hud.locator('.hud-readouts')).toBeHidden();
  await expect(canvas).toHaveAttribute('data-stage-fx', 'high');
  await page.keyboard.press('ArrowUp');
  expect(await stored(page)).toMatchObject({ ...prefs, hiSpeed: 4.1 });
  expect(errors).toEqual([]);
});
