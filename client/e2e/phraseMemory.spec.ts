import { expect, test, type Page } from '@playwright/test';
import type { Mesh, RawShaderMaterial } from 'three';
import { autoplay, playOptions } from './songSelect';
import { pickStageSong, serveStageCharts, stageSong } from './stageSong';

async function setup(page: Page, practice = false) {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  const song = await stageSong(page);
  song.analysis.timing = { offsetMs: 0, tempoMap: [{ beat: 0, bpm: 120 }], meter: [{ measure: 0, beatsPerMeasure: 4 }] };
  await serveStageCharts(page, song, { noEffects: true, alter(chart) {
    chart.sections = ['intro', 'chorus', 'bridge', 'chorus', 'outro'].map((label, i) => ({
      label, group: label === 'chorus' ? 'A' : '', confidence: 1,
      startBeat: i * 8, endBeat: (i + 1) * 8, energy: label === 'chorus' ? 1 : 0.2,
    }));
    chart.notes = [[8.25, 0], [9.25, 3], [24.25, 0], [25.75, 2], [32.75, 2]].map(([beat, lane]) =>
      ({ type: 'tap', t: beat * 500, beat, lane }));
    if (practice) chart.notes.length = 2;
  } });
  await page.addInitScript(() => localStorage.setItem('grg.settings.v1', JSON.stringify({
    lastKeyMode: '4K', lastDifficulty: 'HARD', stageFx: 'standard', stageBackdrop: true, fxQuality: 'high',
  })));
  await pickStageSong(page, '4K', 'HARD', '/?forcePostFx=1');
  if (practice) {
    await playOptions(page);
    await page.getByTestId('practice-toggle').press('ArrowRight');
    await expect(page.getByTestId('practice-loop')).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');
  }
  await page.evaluate(async () => {
    const { AudioEngine } = await import('/src/audio/AudioEngine.ts' as string);
    const { StageBackdropPass } = await import('/src/render/stageBackdropPass.ts' as string) as typeof import('../src/render/stageBackdropPass');
    const data = document.documentElement.dataset;
    AudioEngine.prototype.songTimeAtPerf = () => Number(data.clockMs ?? 0);
    const pass = StageBackdropPass.prototype;
    const render = pass.render;
    const reset = pass.resetChoreography;
    pass.resetChoreography = function () {
      data.round = String(Number(data.round ?? 0) + 1);
      data.clockMs = '0';
      delete data.firstMs;
      reset.call(this);
    };
    // Read what the actual shader received, without a production telemetry hook.
    pass.render = function (...args) {
      render.apply(this, args);
      const mat = (this.scene.children[0] as Mesh).material as RawShaderMaterial;
      const u = mat.uniforms;
      data.firstMs ??= String(args[1].songMs);
      data.wings = JSON.stringify({ ms: args[1].songMs, round: data.round ?? '0', scene: args[1].sceneKind,
        marks: Array.from(u.uMarks.value), echoes: Array.from(u.uEchoes.value), seed: u.uPhrase.value.x });
    };
  });
  await autoplay(page);
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 45_000 });
  const clock = (ms: number) => page.evaluate(t => { document.documentElement.dataset.clockMs = String(t); }, ms);
  const frame = async (ms: number, after?: string) => {
    await clock(ms);
    return (await page.waitForFunction(({ ms, after }) => {
      const v = JSON.parse(document.documentElement.dataset.wings ?? 'null');
      return v && v.ms === ms && v.round !== after ? v : null;
    }, { ms, after }, { timeout: 25_000 })).jsonValue() as Promise<{
      marks: number[]; echoes: number[]; seed: number; scene: string; round: string;
    }>;
  };
  await frame(0);
  return { frame, clock, song, errors };
}

test('a restart clears both wings and the closing stage hands the performed refrain to the result card', async ({ page }) => {
  const { frame, clock, song, errors } = await setup(page);
  const first = await frame(4125);
  expect(first.marks[0]).toBe(0.5);
  await clock(0);
  await page.keyboard.press('F2');
  const reset = await frame(0, first.round);
  expect(reset.marks.some(Boolean) || reset.echoes.some(Boolean)).toBe(false);
  await frame(4125);
  const chorus = await frame(4625);
  expect(chorus.marks[10]).toBe(0.5);
  const reprise = await frame(12_125);
  expect(reprise.echoes).toEqual(chorus.marks);
  expect(reprise.seed).toBe(chorus.seed);
  await frame(12_875);
  await frame(16_375);
  const end = await frame(80_000);
  expect(end.scene).toBe('outro');
  expect(end.seed).toBe(chorus.seed);
  const expected = new Array<number>(16).fill(0);
  expected[0] = expected[11] = 0.5;
  expected[10] = Math.fround(0.5 * 0.65);
  expect(end.marks).toEqual(expected);
  await clock(song.analysis.durationMs + 5000);
  const svg = page.locator('.result-signature');
  await expect(svg).toBeVisible({ timeout: 30_000 });
  const values = await svg.locator('path').evaluateAll(paths => paths.slice(1).map(p => ((p as SVGPathElement).getBBox().height / 2 - 1) / 8));
  expect(values).toHaveLength(16);
  for (let i = 0; i < 16; i++) expect(values[i]).toBeCloseTo(end.marks[i], 5);
  await page.screenshot({ path: 'test-results/phase5-result.png' });
  expect(errors).toEqual([]);
});

test('the next practice loop starts empty and leaving it shows the last completed motif', async ({ page }) => {
  const { frame, clock, errors } = await setup(page, true);
  await frame(4125);
  const done = await frame(4625);
  expect(done.marks[0]).toBe(0.5);
  expect(done.marks[10]).toBe(0.5);
  await clock(10_000);
  await expect(page.getByTestId('hud-toast')).toHaveText(/^LOOP 1 /, { timeout: 15_000 });
  const next = await frame(0, done.round);
  expect(next.marks.some(Boolean) || next.echoes.some(Boolean)).toBe(false);
  expect(await page.evaluate(() => document.documentElement.dataset.firstMs)).toBe('0');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('pause-menu')).toBeVisible();
  await page.keyboard.press('KeyQ');
  await expect(page.locator('.result-signature')).toBeVisible();
  const active = await page.locator('.result-signature path').evaluateAll(paths =>
    paths.slice(1).flatMap((p, i) => p.getAttribute('opacity') === '1' ? [i] : []));
  expect(active).toEqual([0, 10]);
  expect(errors).toEqual([]);
});
