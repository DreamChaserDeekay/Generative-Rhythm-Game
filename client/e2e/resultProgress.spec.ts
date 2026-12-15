import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { pickStageSong, serveStageCharts, stageSong } from './stageSong';

const SHOTS = 'test-results/phase8-growth';
const KEYS = ['KeyD', 'KeyF', 'KeyJ', 'KeyK'] as const;

async function patchClock(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const { AudioEngine } = await import('/src/audio/AudioEngine.ts' as string);
    const data = document.documentElement.dataset;
    AudioEngine.prototype.songTimeAtPerf = () => Number(data.clockMs ?? 0);
  });
}

async function setClock(page: Page, ms: number): Promise<void> {
  await page.evaluate((t) => {
    document.documentElement.dataset.clockMs = String(t);
  }, ms);
  await page.waitForTimeout(45);
}

async function tapKeyAt(page: Page, lane: number, pressMs: number): Promise<void> {
  await setClock(page, pressMs);
  await page.keyboard.down(KEYS[lane]);
  await page.waitForTimeout(35);
  await setClock(page, pressMs + 35);
  await page.keyboard.up(KEYS[lane]);
  await page.waitForTimeout(30);
}

test('Phase 8: weakest passage drill (section name + FAST/SLOW), F6 return preserving speed & records, in-play clean recovery badge & result growth highlights', async ({
  page,
}) => {
  test.setTimeout(180_000);
  mkdirSync(SHOTS, { recursive: true });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });

  const song = await stageSong(page);
  song.analysis.timing = { offsetMs: 0, tempoMap: [{ beat: 0, bpm: 120 }], meter: [{ measure: 0, beatsPerMeasure: 4 }] };
  // 3 sections @ 120 BPM (1 beat = 500ms, 1 bar = 2000ms):
  // 도입 0..4s (2 notes), 첫 번째 후렴 4..8s (3 notes), 두 번째 후렴 8..12s (2 notes)
  const notes = [
    { beat: 2, t: 1000, lane: 0, type: 'tap' as const },
    { beat: 4, t: 2000, lane: 1, type: 'tap' as const },
    { beat: 9, t: 4500, lane: 0, type: 'tap' as const },
    { beat: 11, t: 5500, lane: 2, type: 'tap' as const },
    { beat: 13, t: 6500, lane: 3, type: 'tap' as const },
    { beat: 18, t: 9000, lane: 1, type: 'tap' as const },
    { beat: 20, t: 10_000, lane: 2, type: 'tap' as const },
  ];
  await serveStageCharts(page, song, {
    noEffects: true,
    alter(chart) {
      chart.sections = [
        { startBeat: 0, endBeat: 8, label: 'intro', energy: 0.2 },
        { startBeat: 8, endBeat: 16, label: 'chorus', group: 'A', confidence: 1, energy: 0.9 },
        { startBeat: 16, endBeat: 24, label: 'chorus', group: 'A', confidence: 1, energy: 1.0 },
      ];
      chart.notes = notes;
    },
  });

  // Track POST /scores count and mirror server-side _add_progress aggregation for the synthetic stage chart
  let scorePosts = 0;
  let storedRecord: Record<string, unknown> | null = null;
  let firstPostedSections: Record<string, number> | undefined;
  await page.route('**/api/scores', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    scorePosts++;
    const body = JSON.parse(route.request().postData() ?? '{}') as {
      chartId: string;
      songId: string;
      score: number;
      rate: number;
      maxCombo: number;
      lamp: string;
      judgementMode?: string;
      breaks?: number;
      detail?: { failedAtMs?: number | null; sectionBreaks?: Record<string, number> };
    };
    const sections = body.detail?.sectionBreaks;
    if (scorePosts === 1) firstPostedSections = sections;
    const modeName = body.judgementMode ?? 'NORMAL';
    const prevMode = (storedRecord?.byMode as Record<string, Record<string, unknown>> | undefined)?.[modeName];
    const prevProg = prevMode?.progress as {
      tracked: number;
      bestBreaks: number;
      bestFailedAtMs: number | null;
      bestSections?: Record<string, number>;
      sectionMin: Record<string, number>;
    } | undefined;
    const breaks = body.breaks ?? 0;
    const failedAt = body.detail?.failedAtMs ?? null;
    const sectionMin: Record<string, number> = { ...(prevProg?.sectionMin ?? {}) };
    for (const [k, v] of Object.entries(sections ?? {})) sectionMin[k] = Math.min(sectionMin[k] ?? v, v);
    const isBest = !prevMode || body.score >= Number(prevMode.score ?? -1);
    const progress = {
      tracked: (prevProg?.tracked ?? 0) + (sections ? 1 : 0),
      bestBreaks: isBest ? breaks : (prevProg?.bestBreaks ?? breaks),
      bestFailedAtMs: isBest ? failedAt : (prevProg?.bestFailedAtMs ?? failedAt),
      bestSections: isBest ? sections : prevProg?.bestSections,
      sectionMin,
    };
    const nextMode = {
      score: Math.max(Number(prevMode?.score ?? 0), body.score),
      rate: isBest ? body.rate : Number(prevMode?.rate ?? body.rate),
      maxCombo: Math.max(Number(prevMode?.maxCombo ?? 0), body.maxCombo),
      minBreaks: Math.min(Number(prevMode?.minBreaks ?? breaks), breaks),
      lamp: body.lamp,
      plays: Number(prevMode?.plays ?? 0) + 1,
      bestScoreId: scorePosts,
      hasReplay: true,
      progress,
    };
    storedRecord = {
      chartId: body.chartId,
      songId: body.songId,
      keyMode: '4K',
      difficulty: 'HARD',
      level: 10,
      seed: 4,
      score: nextMode.score,
      rate: nextMode.rate,
      maxCombo: nextMode.maxCombo,
      minBreaks: nextMode.minBreaks,
      lamp: nextMode.lamp,
      plays: nextMode.plays,
      byMode: { [modeName]: nextMode },
    };
    return route.fulfill({ json: { id: scorePosts, records: [storedRecord] } });
  });
  await page.route(`**/api/songs/${song.id}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const res = await route.fetch();
    const data = (await res.json()) as { song?: { records?: Array<{ chartId: string }> } };
    if (storedRecord && data.song) {
      const rest = (data.song.records ?? []).filter((r) => r.chartId !== storedRecord!.chartId);
      data.song.records = [...rest, storedRecord as { chartId: string }];
    }
    return route.fulfill({ response: res, json: data });
  });

  await page.addInitScript(() => {
    if (!localStorage.getItem('grg.settings.v1')) {
      localStorage.setItem(
        'grg.settings.v1',
        JSON.stringify({
          lastKeyMode: '4K',
          lastDifficulty: 'HARD',
          hiSpeed: 4,
          stageFx: 'standard',
          stageBackdrop: true,
          fxQuality: 'low',
          gaugeType: 'ASSIST_EASY',
        }),
      );
    }
  });
  await pickStageSong(page, '4K', 'HARD');
  await patchClock(page);

  // ── Run 1: Hit intro & second chorus; in first chorus miss 1 (4500, BREAK), hit 1 FAST (5500), 1 SLOW (6500) ──
  await setClock(page, 0);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 45_000 });

  await tapKeyAt(page, 0, 1000);
  await tapKeyAt(page, 1, 2000);
  // First chorus: miss note@4500 (expires by 5000ms), hit note@5500 FAST (-55ms), hit note@6500 SLOW (+65ms)
  await setClock(page, 5000);
  await tapKeyAt(page, 2, 5445);
  await tapKeyAt(page, 3, 6565);
  await tapKeyAt(page, 1, 9000);
  await tapKeyAt(page, 2, 10_000);
  await setClock(page, song.analysis.durationMs + 5000);

  // Wait for result screen reveal to settle & score save
  await expect(page.getByTestId('result-screen')).toHaveAttribute('data-settled', 'true', { timeout: 30_000 });
  const drillBtn = page.getByTestId('result-practice');
  await expect(drillBtn).toBeVisible();
  await expect(drillBtn).toBeEnabled({ timeout: 15_000 });
  expect(firstPostedSections).toEqual({ '0-4000': 0, '4000-8000': 1, '8000-12000': 0 });
  const drillText = await drillBtn.innerText();
  expect(drillText).toContain('첫 번째 후렴');
  expect(drillText).toContain('0.85×');
  expect(drillText).toContain('BREAK 1회');
  expect(drillText).toContain('FAST 1');
  expect(drillText).toContain('SLOW 1');
  expect(await page.locator('.drill-window').count()).toBe(1);
  expect(scorePosts).toBe(1);

  // Press F6 to enter weakest-passage practice loop (2000..12000ms), adjust hiSpeed inside practice, complete 1 loop, quit back to saved result
  await setClock(page, 1900);
  await page.keyboard.press('F6');
  await expect(page.getByTestId('play-screen')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 45_000 });
  await page.keyboard.press('PageUp'); // change HI_SPEED during F6 drill
  await page.waitForTimeout(80);
  // Finish 1 practice loop cleanly
  await tapKeyAt(page, 1, 2000);
  await tapKeyAt(page, 0, 4500);
  await tapKeyAt(page, 2, 5500);
  await tapKeyAt(page, 3, 6500);
  await tapKeyAt(page, 1, 9000);
  await tapKeyAt(page, 2, 10_000);
  await setClock(page, 12_800);
  await expect(page.getByTestId('hud-toast')).toHaveText(/^LOOP 1 /, { timeout: 15_000 });
  // Pause & quit practice -> returns directly to original ResultScreen with drill-last badge
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('pause-menu')).toBeVisible({ timeout: 10_000 });
  await page.keyboard.press('KeyQ');
  await expect(page.getByTestId('result-screen')).toHaveAttribute('data-settled', 'true', { timeout: 20_000 });
  await expect(page.getByTestId('drill-last')).toContainText('연습 1회차');
  // Original hiSpeed (4) preserved & no duplicate score POST from practice or result restoration
  const storedHiSpeed = await page.evaluate(() => JSON.parse(localStorage.getItem('grg.settings.v1') || '{}').hiSpeed);
  expect(storedHiSpeed).toBe(4);
  expect(scorePosts).toBe(1);
  // Wait for .screen-enter fade-in and cover image decode before capturing showcase screenshot
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="result-screen"]');
    const img = el?.querySelector('img') as HTMLImageElement | null;
    return !!el && parseFloat(getComputedStyle(el).opacity) >= 0.99 && (!img || (img.complete && img.naturalWidth > 0));
  }, { timeout: 10_000 });
  await page.screenshot({ path: `${SHOTS}/01-result-drill-after-f6.png` });

  // ── Run 2: Retry with R and clear the previously broken first chorus cleanly ──
  await setClock(page, 0);
  await page.keyboard.press('KeyR');
  await expect(page.getByTestId('play-screen')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 45_000 });

  await tapKeyAt(page, 0, 1000);
  await tapKeyAt(page, 1, 2000);
  await tapKeyAt(page, 0, 4500);
  await tapKeyAt(page, 2, 5500);
  await tapKeyAt(page, 3, 6500);
  await setClock(page, 8150);

  // In-play clean recovery badge appears for the previously missed first chorus
  const recovery = page.getByTestId('hud-recovery');
  await expect(recovery).toBeVisible({ timeout: 10_000 });
  await expect(recovery).toContainText('첫 번째 후렴 · 무실수 통과');
  await page.screenshot({ path: `${SHOTS}/02-inplay-hud-recovery.png` });

  await tapKeyAt(page, 1, 9000);
  await tapKeyAt(page, 2, 10_000);
  await setClock(page, song.analysis.durationMs + 5000);

  // Result screen growth highlights: first clean chorus + passage break improvement (1 -> 0)
  await expect(page.getByTestId('result-screen')).toHaveAttribute('data-settled', 'true', { timeout: 30_000 });
  await expect(page.getByTestId('result-growth')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('result-first-clean')).toContainText('첫 번째 후렴 첫 무실수');
  await expect(page.getByTestId('result-passage-change')).toContainText('BREAK 1 → 0');
  expect(scorePosts).toBe(2);
  await page.screenshot({ path: `${SHOTS}/03-result-growth-first-clean.png` });

  expect(errors, errors.join('\n')).toEqual([]);
});
