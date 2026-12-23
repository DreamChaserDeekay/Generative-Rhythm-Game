import { expect, test, type Page } from '@playwright/test';
import { pickDemoSong, serveChart } from './servedChart';
import { autoplay, bindDevice, chooseSetting, openFold, openSettings, playOptions, songInfo } from './songSelect';

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

const SONG = 'Demo Groove 143';
const stored = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('grg.settings.v1') ?? '{}') as Record<string, unknown>);

/** Settings to start from, kept over reloads (written only when there are none). */
async function startWith(page: Page, settings: Record<string, unknown>) {
  await page.addInitScript((s) => {
    if (!localStorage.getItem('grg.settings.v1')) localStorage.setItem('grg.settings.v1', JSON.stringify(s));
  }, settings);
}

/** The demo song these tests play (made once), selected; its id. */
async function demoSong(page: Page): Promise<string> {
  const find = async () => ((await (await page.request.get('/api/songs')).json()).songs as { id: string; title: string; status: string }[]).find((s) => s.title === SONG);
  if (!(await find())) expect((await page.request.post('/api/songs/demo', { data: { bpm: 143, bars: 8, seed: 7 } })).ok()).toBe(true);
  await expect.poll(async () => (await find())?.status, { timeout: 60_000 }).toBe('ready');
  await page.goto('/');
  await page.getByTestId('song-item').filter({ hasText: SONG }).click();
  return (await find())!.id;
}

/** Starts the selected chart and waits for its loading card to go. */
async function play(page: Page) {
  await page.getByTestId('hint-enter').click();
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 60_000 });
}

/** A pad the page reads through navigator.getGamepads (`mapping` '' for a controller of its own layout). */
async function plugPad(page: Page, mapping: string, axes = [0, 0, 0, 0]) {
  await page.addInitScript(
    ([m, a]) => {
      const pad = {
        index: 0,
        id: 'E2E Controller',
        connected: true,
        mapping: m,
        timestamp: 1,
        buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
        axes: [...a],
      };
      (window as unknown as { __pad: typeof pad }).__pad = pad;
      Object.defineProperty(navigator, 'getGamepads', { value: () => [pad] });
    },
    [mapping, axes] as const,
  );
  const button = (b: number, down: boolean) =>
    page.evaluate(
      ([i, d]) => {
        const pad = (window as unknown as { __pad: { buttons: { pressed: boolean }[]; timestamp: number } }).__pad;
        pad.buttons[i as number].pressed = d as boolean;
        pad.timestamp = performance.now();
      },
      [b, down],
    );
  const axis = (a: number, v: number) =>
    page.evaluate(
      ([i, value]) => {
        const pad = (window as unknown as { __pad: { axes: number[]; timestamp: number } }).__pad;
        pad.axes[i] = value;
        pad.timestamp = performance.now();
      },
      [a, v],
    );
  // each change held long enough for the slowest polling (the menus', 16 ms) to see it
  const hold = () => page.waitForTimeout(80);
  return { button: async (b: number, down: boolean) => (await button(b, down), await hold()), axis: async (a: number, v: number) => (await axis(a, v), await hold()) };
}

const PAD = { B0: 0, B1: 1, B2: 2, B3: 3, SELECT: 8, START: 9 };

test('in play: the judge line’s position (LIFT) on Alt+PageUp/Down, the song offset on - and =, held keys act once, and leaving the window pauses', async ({ page }) => {
  const errors = trackErrors(page);
  await startWith(page, { lastKeyMode: '4K', hiSpeed: 4 });
  const id = await demoSong(page);
  await play(page);
  const toast = page.getByTestId('hud-toast');
  const menu = page.getByTestId('pause-menu');

  // 판정선 위치 (LIFT) left Shift (the FX modes' side lanes): Shift+PageDown is
  // 노트 등장 위치 (SUDDEN+) now; the line moves by 5 %, the cover by 2.5 %
  await page.keyboard.press('Alt+PageDown');
  await expect(toast).toHaveText('판정선 위치 +5%');
  await page.keyboard.press('Shift+PageDown');
  await expect(toast).toHaveText('노트 등장 위치 2.5%');
  expect(await stored(page)).toMatchObject({ judgeLinePosition: 0.05, sudden: 0.025 });

  // the song's own offset: 1 ms, 5 with Shift (its own function), kept for the song
  await page.keyboard.press('Equal');
  await expect(toast).toHaveText('곡 오프셋 +1ms');
  await page.keyboard.press('Shift+Equal');
  await expect(toast).toHaveText('곡 오프셋 +6ms');
  await page.keyboard.press('Minus');
  await expect(toast).toHaveText('곡 오프셋 +5ms');
  expect((await stored(page)).songOffsets).toEqual({ [id]: 5 });

  // a held Home turns the covers off once (its repeats do nothing), a held Esc pauses once
  await page.keyboard.down('Home');
  await page.keyboard.down('Home');
  await page.keyboard.down('Home');
  await page.keyboard.up('Home');
  await expect(toast).toHaveText('커버 끔');
  expect((await stored(page)).coversOn).toBe(false);
  await page.keyboard.down('Escape');
  await page.keyboard.down('Escape');
  await page.keyboard.down('Escape');
  await page.keyboard.up('Escape');
  await expect(menu).toBeVisible();
  await page.waitForTimeout(300);
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  // the window losing the focus pauses, and so does the page being hidden
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(menu).toBeVisible();
  await page.keyboard.press('KeyQ');
  await expect(page.getByTestId('song-list')).toBeVisible();

  // with the setting off, it plays on; the song's offset shows while it loads
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('grg.settings.v1') ?? '{}');
    localStorage.setItem('grg.settings.v1', JSON.stringify({ ...s, pauseOnBlur: false }));
  });
  await page.reload();
  await page.getByTestId('song-item').filter({ hasText: SONG }).click();
  await page.route('**/api/songs/*/audio', async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await page.getByTestId('hint-enter').click();
  await expect(page.getByTestId('loading-rules')).toContainText('곡 오프셋 +5ms', { timeout: 60_000 });
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 60_000 });
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.waitForTimeout(500);
  await expect(menu).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a play that starts after the window was left during its loading starts paused', async ({ page }) => {
  const errors = trackErrors(page);
  await startWith(page, { lastKeyMode: '4K', hiSpeed: 4 });
  await demoSong(page);
  await page.route('**/api/songs/*/audio', async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await page.getByTestId('hint-enter').click();
  await expect(page.getByTestId('play-loading')).toBeVisible();
  // the player switches to another window while it loads
  await page.evaluate(() => {
    document.hasFocus = () => false;
    window.dispatchEvent(new Event('blur'));
  });
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 60_000 });
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  const menu = page.getByTestId('pause-menu');
  await expect(menu).toBeVisible();
  await page.waitForTimeout(500);
  await expect(menu).toBeVisible();
  // back at the window, Esc plays on
  await page.evaluate(() => {
    document.hasFocus = () => true;
  });
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a practice run gives three seconds before its first note every loop, and shows its start only the first time', async ({ page }) => {
  const errors = trackErrors(page);
  await startWith(page, { lastKeyMode: '4K', hiSpeed: 4 });
  // a chart of the test's own (no chart is made where there is no GPU): its first note is at beat 2
  await serveChart(page, 2, 30);
  await pickDemoSong(page);
  await expect(page.getByTestId('chart-level')).toBeVisible({ timeout: 30_000 });
  await playOptions(page);
  // a row is turned with ← → (a click only puts the cursor on it, and Enter plays); practice loads the chart
  // first where it is not loaded yet, so the switch turns a moment after
  await page.getByTestId('practice-toggle').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('practice-toggle')).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await autoplay(page);
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 60_000 });
  const t0 = await page.evaluate(() => performance.now());
  // the lanes light and the judge line is drawn (named on the canvas), with no word
  const stage = page.locator('canvas[data-stage]');
  await expect(stage).toHaveAttribute('data-stage', 'intro');
  await expect(page.getByTestId('hud-ready')).toHaveCount(0);
  // autoplay hits the first note on time: not before the lead-in is over
  await expect.poll(async () => Number((await page.locator('.hud-combo-num').textContent()) || 0), { timeout: 20_000 }).toBeGreaterThan(0);
  const t1 = await page.evaluate(() => performance.now());
  expect(t1 - t0).toBeGreaterThan(2500);
  await expect(stage).toHaveAttribute('data-stage', 'play');
  // the next loop starts as it is, three seconds before its first note again (written down as it happens)
  await page.evaluate(() => {
    const log: string[] = [];
    (window as unknown as { __hud: string[] }).__hud = log;
    const watch = (el: Element, line: () => string, attribute?: string) =>
      new MutationObserver(() => log.push(`${line()}@${Math.round(performance.now())}`)).observe(
        el,
        attribute ? { attributes: true, attributeFilter: [attribute] } : { childList: true, characterData: true, subtree: true },
      );
    const toast = document.querySelector('[data-testid="hud-toast"]') as HTMLElement;
    const combo = document.querySelector('.hud-combo-num') as HTMLElement;
    const canvas = document.querySelector('canvas[data-stage]') as HTMLCanvasElement;
    watch(toast, () => `toast:${toast.textContent}`);
    watch(combo, () => `combo:${combo.textContent}`);
    watch(canvas, () => `stage:${canvas.dataset.stage}`, 'data-stage');
  });
  const nextLoop = () =>
    page.evaluate(() => {
      const log = (window as unknown as { __hud: string[] }).__hud;
      const at = log.findIndex((line) => line.includes('LOOP 1 · RATE'));
      const hit = at < 0 ? undefined : log.slice(at).find((line) => /^combo:[1-9]/.test(line));
      if (!hit) return null;
      const ms = (line: string) => Number(line.split('@')[1]);
      return { lead: ms(hit) - ms(log[at]), stages: log.slice(at).filter((line) => line.startsWith('stage:')).map((line) => line.split('@')[0]) };
    });
  await expect.poll(async () => (await nextLoop()) !== null, { timeout: 60_000 }).toBe(true);
  const loop = await nextLoop();
  expect(loop?.lead).toBeGreaterThan(2500);
  expect(loop?.stages).not.toContain('stage:intro');
  expect(errors).toEqual([]);
});

test('a practice is kept for its chart across a play; its segment moves by key (a bar, Shift a bar longer or shorter, a section by its button); each loop names its RATE and FAST / SLOW, and leaving shows the last loop', async ({ page }) => {
  const errors = trackErrors(page);
  await startWith(page, { lastKeyMode: '4K', hiSpeed: 4 });
  await demoSong(page);
  await expect(page.getByTestId('chart-level')).toBeVisible({ timeout: 30_000 });
  await playOptions(page);
  await page.getByTestId('practice-toggle').check();
  const range = page.getByTestId('practice-range');
  const seconds = async () => ((await range.textContent()) ?? '').split('–').map((t) => t.trim().split(':').reduce((m, v) => m * 60 + Number(v), 0));
  // a section by its button (the demo song is one section long: the segment is the whole song)
  const sections = page.getByTestId('minimap-sections').getByRole('button');
  await sections.first().click();
  await expect(sections.first()).toHaveClass(/active/);
  // the minimap by key: Shift+← a bar shorter down to one (its start kept), → a bar on (as long),
  // Shift+→ a bar longer
  const minimap = page.getByTestId('chart-minimap');
  await minimap.focus();
  await expect(page.getByTestId('play-options-help')).toContainText('Shift');
  const [a0] = await seconds();
  for (let i = 0; i < 12; i++) await page.keyboard.press('Shift+ArrowLeft');
  const [a1, b1] = await seconds();
  expect(a1).toBe(a0);
  expect(b1 - a1).toBeLessThan(2.5);
  await expect(sections.first()).not.toHaveClass(/active/);
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await seconds())[0]).toBeGreaterThan(a1);
  const [a2, b2] = await seconds();
  expect(b2 - a2).toBeCloseTo(b1 - a1, 0);
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(async () => { const [a, b] = await seconds(); return b - a; }).toBeGreaterThan(b2 - a2);
  const kept = await range.textContent();
  // the arrows were the minimap's: the song and its difficulty stayed
  await expect(minimap).toBeFocused();
  await page.getByTestId('autoplay-toggle').check();
  await page.keyboard.press('Escape');
  await play(page);

  // each loop names how it went as the next one starts
  await expect(page.getByTestId('hud-toast')).toHaveText(/^LOOP 1 · RATE \d+\.\d\d% · FAST \d+ · SLOW \d+$/, { timeout: 60_000 });
  // leaving shows the last loop's result, not recorded
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('pause-menu')).toBeVisible();
  await page.keyboard.press('KeyQ');
  await expect(page.getByTestId('result-screen')).toBeVisible();
  await expect(page.getByTestId('result-lamp')).toHaveText('PRACTICE');
  await expect(page.locator('.record-note')).toContainText(/\d+번째 반복/);
  await page.getByTestId('result-back').click();

  // back on the song select the practice is the chart's still
  await expect(page.getByTestId('hint-enter')).toContainText('연습 시작');
  await playOptions(page);
  await expect(page.getByTestId('practice-toggle')).toBeChecked();
  await expect(range).toHaveText(kept ?? '');
  expect(errors).toEqual([]);
});

test('a pad in play: Start tapped pauses, Start + lane buttons step SPEED and SUDDEN+, Select + Start held retries', async ({ page }) => {
  const errors = trackErrors(page);
  const pad = await plugPad(page, 'standard');
  await startWith(page, { lastKeyMode: '4K', hiSpeed: 4, padBindings: { '4K': ['Pad:B0', 'Pad:B1', 'Pad:B2', 'Pad:B3'] } });
  await demoSong(page);
  await play(page);
  const toast = page.getByTestId('hud-toast');
  const menu = page.getByTestId('pause-menu');

  // Start held: lane button 2 is SPEED +, 4 노트 등장 위치 (SUDDEN+) +; no pause on the release
  await pad.button(PAD.START, true);
  await pad.button(PAD.B1, true);
  await expect(toast).toHaveText('노트 속도 4.10');
  await pad.button(PAD.B1, false);
  await pad.button(PAD.B3, true);
  await expect(toast).toHaveText('노트 등장 위치 2.5%');
  await pad.button(PAD.B3, false);
  await pad.button(PAD.START, false);
  await page.waitForTimeout(300);
  await expect(menu).toHaveCount(0);
  expect(await stored(page)).toMatchObject({ hiSpeed: 4.1, sudden: 0.025 });

  // Start tapped alone pauses, and again resumes; Select alone (no Esc there) leaves the pause menu be
  await pad.button(PAD.START, true);
  await pad.button(PAD.START, false);
  await expect(menu).toBeVisible();
  await pad.button(PAD.SELECT, true);
  await pad.button(PAD.SELECT, false);
  await page.waitForTimeout(200);
  await expect(menu).toBeVisible();
  await pad.button(PAD.START, true);
  await pad.button(PAD.START, false);
  await expect(menu).toHaveCount(0);

  // Select + Start held for a second: the play starts over
  const seconds = async () => {
    const [m, s] = ((await page.getByTestId('hud-remaining').textContent()) ?? '0:00').split(':').map(Number);
    return m * 60 + s;
  };
  await page.waitForTimeout(2500);
  const before = await seconds();
  await pad.button(PAD.SELECT, true);
  await pad.button(PAD.START, true);
  await page.waitForTimeout(1300);
  await pad.button(PAD.START, false);
  await pad.button(PAD.SELECT, false);
  await expect.poll(seconds).toBeGreaterThan(before);
  await page.waitForTimeout(300);
  await expect(menu).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a controller without the standard mapping: no menu keys from its lanes or a turntable left past the middle; a turn steps once', async ({ page }) => {
  const errors = trackErrors(page);
  // the turntable's axis rests just under the middle
  const pad = await plugPad(page, '', [0.45, 0, 0, 0]);
  await startWith(page, { lastKeyMode: '6K+FX', padBindings: { '6K+FX': ['Pad:TT0', 'Pad:B0', 'Pad:B1', 'Pad:B2', 'Pad:B3', 'Pad:B4', 'Pad:B5', 'Pad:B6'] } });
  await page.goto('/');
  await page.getByTestId('open-settings').click();
  await expect(page.getByTestId('opt-hi-speed')).toBeFocused();

  // turned a little past the middle: one row down (the inferred 아래), and stopped there nothing
  // repeats (a gamepad's stick held there would be an arrow key held)
  for (const v of [0.47, 0.49, 0.51, 0.53]) await pad.axis(0, v);
  await expect(page.getByTestId('opt-sudden')).toBeFocused();
  await page.waitForTimeout(1000);
  await expect(page.getByTestId('opt-sudden')).toBeFocused();
  expect((await stored(page)).sudden ?? 0).toBe(0);
  // its buttons 9 and 8 (a gamepad's Start and Back) are no Enter or Esc; key 2 (button 1) is the inferred cancel
  await pad.button(PAD.START, true);
  await pad.button(PAD.START, false);
  await pad.button(PAD.SELECT, true);
  await pad.button(PAD.SELECT, false);
  await expect(page.getByTestId('settings-screen')).toBeVisible();
  await pad.button(PAD.B1, true);
  await pad.button(PAD.B1, false);
  await expect(page.getByTestId('song-list')).toBeVisible();
  expect(errors).toEqual([]);
});

test('key settings: lanes bound in a run, a second key and its clearing, the rollover test with it, the in-play keys and their clashes', async ({ page }) => {
  const errors = trackErrors(page);
  await startWith(page, { lastKeyMode: '4K' });
  await page.goto('/');
  await openSettings(page, 'keys');

  // 차례로 지정: one key a lane from the first, then it stops by itself
  await page.getByTestId('keys-run-4K').click();
  for (const key of ['KeyA', 'KeyS', 'KeyD', 'KeyF']) await page.keyboard.press(key);
  await expect(page.getByTestId('keys-4K').locator('.key-cap:not(.second)')).toHaveText(['A', 'S', 'D', 'F']);
  await expect(page.getByTestId('keys-run-4K')).toHaveText('차례로 지정');
  // a run of 5K (its tab picked: a mode's keys show under its tab), whose middle lane is Space: its release does not start the capture again
  await page.getByTestId('keys-mode-5K').click();
  await page.getByTestId('keys-run-5K').click();
  for (const key of ['KeyD', 'KeyF', 'Space', 'KeyJ', 'KeyK']) await page.keyboard.press(key);
  await expect(page.getByTestId('keys-5K').locator('.key-cap:not(.second)')).toHaveText(['D', 'F', 'Space', 'J', 'K']);
  await expect(page.getByTestId('keys-run-5K')).toHaveText('차례로 지정');
  expect((await stored(page)).bindings).toMatchObject({ '4K': ['KeyA', 'KeyS', 'KeyD', 'KeyF'] });

  // a second key for lane 1; a lane's only key is no other lane's second key; Backspace clears it
  await page.getByTestId('keys-mode-4K').click();
  await page.getByTestId('key2-4K-0').click();
  await page.keyboard.press('KeyQ');
  await expect(page.getByTestId('key2-4K-0')).toHaveText('Q');
  expect((await stored(page)).secondBindings).toEqual({ '4K': ['KeyQ', null, null, null] });
  await page.getByTestId('key2-4K-1').click();
  await page.keyboard.press('KeyD');
  await expect(page.getByTestId('key2-4K-1')).toHaveText('…');
  await expect(page.getByTestId('settings-help')).toContainText('하나뿐인 키');
  // its own first key is named as such
  await page.keyboard.press('KeyS');
  await expect(page.getByTestId('settings-help')).toContainText('이 레인의 첫 키');
  await page.keyboard.press('Escape');
  // an empty slot is drawn empty (a dash is the Minus key's name)
  await expect(page.getByTestId('key2-4K-1')).toHaveText('');
  await expect(page.getByTestId('key2-4K-1')).toHaveClass(/empty/);
  await expect(page.getByTestId('settings-screen')).toBeVisible();
  await page.getByTestId('key2-4K-0').click();
  await page.keyboard.press('Backspace');
  await expect(page.getByTestId('key2-4K-0')).toHaveText('');
  expect((await stored(page)).secondBindings).toEqual({});
  await page.getByTestId('key2-4K-0').click();
  await page.keyboard.press('KeyQ');

  // the rollover test counts the second key too; Esc closes it, not the settings
  await page.getByTestId('ghost-4K').click();
  // it opens right under its own row, in sight, and its button now closes it
  await expect(page.locator('[data-testid="keys-4K"] + [data-testid="ghost-test"]')).toBeInViewport();
  await expect(page.getByTestId('ghost-4K')).toHaveText('테스트 닫기');
  for (const key of ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyQ']) await page.keyboard.down(key);
  await expect(page.getByTestId('ghost-result')).toContainText('5 / 5');
  for (const key of ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyQ']) await page.keyboard.up(key);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('ghost-test')).toHaveCount(0);
  await expect(page.getByTestId('ghost-4K')).toHaveText('동시 입력 테스트');
  await expect(page.getByTestId('settings-screen')).toBeVisible();
  // the last mode's opens under it too, and its button closes it again; another mode's tab closes it as well
  await page.getByTestId('keys-mode-8K').click();
  await page.getByTestId('ghost-8K').click();
  await expect(page.locator('[data-testid="keys-8K"] + [data-testid="ghost-test"]')).toBeInViewport();
  await page.getByTestId('ghost-8K').click();
  await expect(page.getByTestId('ghost-test')).toHaveCount(0);
  await page.getByTestId('ghost-8K').click();
  await expect(page.getByTestId('ghost-test')).toBeVisible();
  await page.getByTestId('keys-mode-4K').click();
  await expect(page.getByTestId('ghost-test')).toHaveCount(0);
  await page.getByTestId('keys-mode-8K').click();
  await expect(page.getByTestId('ghost-test')).toHaveCount(0);
  await expect(page.getByTestId('ghost-8K')).toHaveText('동시 입력 테스트');
  // a lane waiting for its key waits no more once another mode's tab is picked
  await page.getByTestId('key-8K-0').click();
  await expect(page.getByTestId('key-8K-0')).toHaveText('…');
  await page.getByTestId('keys-mode-4K').click();
  await expect(page.locator('.hintbar')).toContainText('바꾸기');
  await page.getByTestId('keys-mode-8K').click();
  await expect(page.getByTestId('key-8K-0')).toHaveText('A');
  await page.getByTestId('keys-mode-4K').click();

  // a lane on Enter is marked against FEVER and the skip; L-Shift lanes get the Windows note
  await page.getByTestId('key-4K-3').click();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('keys-clash-4K')).toContainText('Enter');
  await openFold(page, 'more-play-keys');
  await expect(page.getByTestId('play-key-fever')).toHaveClass(/clash/);
  await expect(page.getByTestId('play-key-clash-fever')).toContainText('4K');
  await page.getByTestId('keys-mode-6K+FX').click();
  await expect(page.getByTestId('keys-note-6K+FX')).toContainText('고정 키');
  // the bigger SPEED and offset steps are on Shift: both FX side lanes (L-Shift, R-Shift) take them
  await expect(page.getByTestId('keys-clash-6K+FX')).toContainText('L-Shift R-Shift 노트 속도 −0.5·노트 속도 +0.5·곡 오프셋 −5ms·곡 오프셋 +5ms');
  await expect(page.getByTestId('play-key-speedUpBig')).toHaveClass(/clash/);
  await expect(page.getByTestId('play-key-clash-speedUpBig')).toContainText('6K+FX');
  // moved off Shift, the side lanes take them no more (a binding may have Shift too)
  await page.getByTestId('play-key-speedUpBig').click();
  await page.keyboard.press('Alt+ArrowUp');
  await expect(page.getByTestId('play-key-speedUpBig')).toHaveText('Alt+↑');
  await page.getByTestId('play-key-speedDownBig').click();
  await page.keyboard.press('Control+Shift+ArrowDown');
  await expect(page.getByTestId('play-key-speedDownBig')).toHaveText('Ctrl+Shift+↓');
  await expect(page.getByTestId('play-key-speedUpBig')).not.toHaveClass(/clash/);
  await expect(page.getByTestId('keys-clash-6K+FX')).toContainText('L-Shift R-Shift 노트 속도 −0.5·곡 오프셋 −5ms·곡 오프셋 +5ms');

  // in-play keys: with Alt, a modifier alone; two on one key are marked; 기본값 brings them back
  await page.getByTestId('play-key-retry').click();
  await page.keyboard.press('Alt+KeyR');
  await expect(page.getByTestId('play-key-retry')).toHaveText('Alt+R');
  await page.getByTestId('play-key-fever').click();
  await page.keyboard.press('ControlRight');
  await expect(page.getByTestId('play-key-fever')).toHaveText('R-Ctrl');
  await page.getByTestId('play-key-covers').click();
  await page.keyboard.press('Alt+KeyR');
  await expect(page.getByTestId('play-key-clash-covers')).toContainText('다시 하기');
  expect((await stored(page)).playKeys).toEqual({ speedUpBig: 'Alt+ArrowUp', speedDownBig: 'Ctrl+Shift+ArrowDown', retry: 'Alt+KeyR', fever: 'ControlRight', covers: 'Alt+KeyR' });
  await page.getByTestId('play-keys-default').click();
  expect((await stored(page)).playKeys).toEqual({});
  expect(errors).toEqual([]);
});

test('gamepad settings: the turntable, lanes bound in a run, the play buttons with a clash, a menu direction from a turn; pausing when the window is left', async ({ page }) => {
  const errors = trackErrors(page);
  const pad = await plugPad(page, 'standard');
  await startWith(page, { lastKeyMode: '4K' });
  await page.goto('/');
  await openSettings(page);
  await chooseSetting(page, 'opt-pause-on-blur', 'false');
  await bindDevice(page, 'pad');
  await openFold(page, 'more-turntable');
  await chooseSetting(page, 'opt-tt-steps', '2');
  await chooseSetting(page, 'opt-tt-release', '150');

  await page.getByTestId('pad-run-4K').click();
  for (const b of [PAD.B0, PAD.B1, PAD.B2, PAD.B3]) {
    await pad.button(b, true);
    await pad.button(b, false);
  }
  await expect(page.getByTestId('pad-run-4K')).toHaveText('차례로 지정');
  // Start on a lane's button: marked, the lane takes it
  await openFold(page, 'more-pad-play');
  await page.getByTestId('pad-play-start').click();
  await pad.button(PAD.B2, true);
  await pad.button(PAD.B2, false);
  await expect(page.getByTestId('pad-play-note-start')).toContainText('4K 레인과 겹침');
  await page.getByTestId('pad-play-fever').click();
  await pad.button(5, true);
  await pad.button(5, false);
  await expect(page.getByTestId('pad-play-fever')).toHaveText('버튼 5');
  // a menu direction from a turn of an axis one way, or a push of a d-pad that comes as an axis
  await openFold(page, 'more-pad-menu');
  await page.getByTestId('pad-menu-up').click();
  await pad.axis(2, -0.05);
  await expect(page.getByTestId('pad-menu-up')).toHaveText('턴테이블 2 −');
  await page.getByTestId('pad-menu-down').click();
  await pad.axis(1, 1);
  await expect(page.getByTestId('pad-menu-down')).toHaveText('축 1+');
  await pad.axis(1, 0);
  expect(await stored(page)).toMatchObject({
    pauseOnBlur: false,
    turntableSteps: 2,
    turntableReleaseMs: 150,
    padBindings: { '4K': ['Pad:B0', 'Pad:B1', 'Pad:B2', 'Pad:B3'] },
    padPlay: { start: 'Pad:B2', fever: 'Pad:B5' },
    padMenu: { up: 'Pad:TT2-', down: 'Pad:A1+' },
  });
  await page.getByTestId('pad-play-default').click();
  expect((await stored(page)).padPlay).toEqual({});
  expect(errors).toEqual([]);
});

test('a controller in the gamepad settings: a run whose turntable keeps turning binds it once, and a d-pad on axes is a menu direction', async ({ page }) => {
  const errors = trackErrors(page);
  const pad = await plugPad(page, '', [0.4, 0, 0, 0]);
  await startWith(page, { lastKeyMode: '6K+FX' });
  await page.goto('/');
  await openSettings(page);
  await bindDevice(page, 'pad');

  // 차례로 지정: a quarter turn of the turntable spread over about 200 ms, one 8-bit step at a time
  // (past the middle of its axis on the way), then keys 1 to 7
  await page.getByTestId('pad-run-6K+FX').click();
  await page.evaluate(async () => {
    const p = (window as unknown as { __pad: { axes: number[]; timestamp: number } }).__pad;
    for (let i = 1; i <= 60; i++) {
      p.axes[0] = 0.4 + (i * 2) / 255;
      p.timestamp = performance.now();
      await new Promise((r) => setTimeout(r, 3));
    }
  });
  await page.waitForTimeout(300);
  for (let b = 0; b < 7; b++) {
    await pad.button(b, true);
    await pad.button(b, false);
  }
  await expect(page.getByTestId('pad-run-6K+FX')).toHaveText('차례로 지정');
  expect((await stored(page)).padBindings).toEqual({ '6K+FX': ['Pad:TT0', 'Pad:B0', 'Pad:B1', 'Pad:B2', 'Pad:B3', 'Pad:B4', 'Pad:B5', 'Pad:B6'] });

  // a d-pad that comes as an axis (a generic controller): its push is the direction, and a push is one step
  await openFold(page, 'more-pad-menu');
  await page.getByTestId('pad-menu-up').click();
  await pad.axis(3, -1);
  await expect(page.getByTestId('pad-menu-up')).toHaveText('축 3-');
  await pad.axis(3, 0);
  await page.getByTestId('pad-menu-down').click();
  await pad.axis(3, 1);
  await expect(page.getByTestId('pad-menu-down')).toHaveText('축 3+');
  await pad.axis(3, 0);
  expect((await stored(page)).padMenu).toEqual({ up: 'Pad:A3-', down: 'Pad:A3+' });
  // where the arrow key takes the focus from 아래, one push of the d-pad takes it too, and no further
  await page.getByTestId('pad-menu-down').focus();
  await page.keyboard.press('ArrowDown');
  const next = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
  await page.getByTestId('pad-menu-down').focus();
  await pad.axis(3, 1);
  await pad.axis(3, 0);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe(next);
  expect(errors).toEqual([]);
});

test('the song info sets the song offset, by steps and by typing it', async ({ page }) => {
  const errors = trackErrors(page);
  await startWith(page, { lastKeyMode: '4K' });
  const id = await demoSong(page);
  await songInfo(page, 'manage');
  const offset = page.getByTestId('song-offset');
  await offset.focus();
  for (const key of ['Shift+ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowRight']) await page.keyboard.press(key);
  await expect(offset).toContainText('+6ms');
  expect((await stored(page)).songOffsets).toEqual({ [id]: 6 });
  // the keys that change it in play are named
  await expect(page.getByTestId('song-info-help')).toContainText('- / =');
  // typed: a digit opens the row's entry, Enter keeps it
  for (const key of ['Digit0', 'Enter']) await page.keyboard.press(key);
  await expect(offset).toHaveAttribute('data-value', '0');
  expect((await stored(page)).songOffsets).toEqual({});
  expect(errors).toEqual([]);
});

/**
 * One long note in lane 1 (D) from beat 8 to beat 24 of the demo song (3.36 s to 10.07 s): its head is pressed in the
 * page on time, read off the HUD's clock (the hidden time left turns to 0:07 at 3.07 s), and the key is held.
 */
async function holdLongNote(page: Page) {
  const ms = (beat: number) => (beat * 60_000) / 143;
  await serveChart(page, 8, 9, (chart) => {
    Object.assign(chart.notes[0], { lane: 0, type: 'hold', endBeat: 24, endT: ms(24) });
  });
  await pickDemoSong(page);
  await expect(page.getByTestId('chart-level')).toBeVisible({ timeout: 30_000 });
  await play(page);
  const headLate = await page.evaluate(
    ([head, end]) =>
      new Promise<number>((done) => {
        const left = document.querySelector('[data-testid="hud-remaining"]') as HTMLElement;
        // the time left shows whole seconds rounded up: it turns to 0:07 as the song passes end - 7000 ms
        const watch = new MutationObserver(() => {
          if (left.textContent !== '0:07') return;
          watch.disconnect();
          const seen = performance.now();
          setTimeout(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyD', key: 'd' }));
            done(performance.now() - seen - (head - (end - 7000)));
          }, head - (end - 7000));
        });
        watch.observe(left, { childList: true, characterData: true, subtree: true });
      }),
    [ms(8), ms(24)],
  );
  expect(headLate).toBeLessThan(60);
  await expect.poll(async () => Number((await page.locator('.hud-combo-num').textContent()) || 0), { timeout: 5000 }).toBeGreaterThan(0);
}

const key = (page: Page, type: 'keydown' | 'keyup') => page.evaluate((t) => window.dispatchEvent(new KeyboardEvent(t, { code: 'KeyD', key: 'd' })), type);

test('a long note held through a pause is not broken by it: held on with its key still down, let go of where the song stopped otherwise', async ({ page }) => {
  await startWith(page, { lastKeyMode: '4K', hiSpeed: 4, pauseOnBlur: false });
  // held all through the pause: the long note is whole
  await holdLongNote(page);
  await page.waitForTimeout(1500);
  await page.keyboard.press('Escape');
  const menu = page.getByTestId('pause-menu');
  await expect(menu).toBeVisible();
  await page.waitForTimeout(500);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(page.getByTestId('result-screen')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('result-breaks')).toHaveText('0');
  await key(page, 'keyup');

  // let go of during the pause: nothing is judged then, and it breaks where the song stopped, once the run-up is over
  await page.goto('/');
  await holdLongNote(page);
  await page.waitForTimeout(1500);
  await page.keyboard.press('Escape');
  await expect(menu).toBeVisible();
  await key(page, 'keyup');
  await page.waitForTimeout(300);
  const breaks = () => page.evaluate(() => document.querySelector('.hud-judge')?.textContent ?? '');
  expect(await breaks()).not.toMatch(/BREAK/);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  // over the run-up (1.5 s) the note is not judged yet
  await page.waitForTimeout(700);
  expect(await breaks()).not.toMatch(/BREAK/);
  await expect.poll(breaks, { timeout: 3000 }).toMatch(/BREAK/);
  await expect(page.getByTestId('result-screen')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('result-breaks')).toHaveText('1');
});
