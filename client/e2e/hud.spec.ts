import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { pickDemoSong, serveChart } from './servedChart';
import { autoplay, chooseSetting, openSettings, settingsTab, tool } from './songSelect';

const venvPython = process.platform === 'win32' ? '../server/.venv/Scripts/python.exe' : '../server/.venv/bin/python';
const python = process.env.GRG_PYTHON ?? (existsSync(venvPython) ? venvPython : 'python');

// A synthesised song after 14 s of silence: its chart starts late (no copyrighted material).
const LONG_INTRO = `
import sys, wave
src = wave.open(sys.argv[1]); p = src.getparams(); frames = src.readframes(p.nframes); src.close()
out = wave.open(sys.argv[2], 'wb'); out.setparams(p)
out.writeframes(b'\\x00' * (p.sampwidth * p.nchannels * p.framerate * 14) + frames); out.close()
`;

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

const stored = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('grg.settings.v1') ?? '{}') as Record<string, unknown>);
const opacity = (page: Page, testId: string) => page.getByTestId(testId).evaluate((el) => getComputedStyle(el).opacity);
/** The play's canvas, which names what the track shows of a start or an end (data-stage: intro, resume, play, end, fail). */
const stage = (page: Page) => page.locator('canvas[data-stage]');

test('the play HUD: how the play runs, the time left, SPEED and covers named once under the judge line, the pause menu on ↑↓, a retry from nothing', async ({ page }) => {
  const errors = trackErrors(page);
  await page.addInitScript(() => {
    localStorage.setItem('grg.settings.v1', JSON.stringify({ lastKeyMode: '4K', hiSpeed: 4, judgementMode: 'HARD', judgeCounter: true, pacemaker: '95' }));
  });
  await page.goto('/');
  await tool(page, 'sync-auto');
  await expect(page.getByTestId('play-screen')).toBeVisible();
  // autoplay and a judgement that is not NORMAL are named under the song; nothing else
  await expect(page.locator('.hud-chip')).toHaveText(['AUTO', 'HARD JUDGEMENT'], { timeout: 30_000 });
  await expect(page.getByTestId('hud-remaining')).toHaveText(/^0:\d\d$/);
  await expect(page.getByTestId('hud-speed')).toHaveText('4.00');
  // the counts under the panel, and the pacemaker in the panel's own score
  await expect(page.getByTestId('hud-misses')).toHaveText('0');
  await expect(page.getByTestId('hud-fast-slow')).toHaveText('0 · 0');
  // the timing error bar is off unless chosen
  await expect(page.getByTestId('hud-error-bar')).toHaveCount(0);
  await expect.poll(async () => Number((await page.locator('.hud-combo-num').textContent()) || 0), { timeout: 20_000 }).toBeGreaterThan(4);
  await expect(page.getByTestId('hud-pace')).toHaveText(/^\+/);
  // the gauge reads whole percents
  await expect(page.locator('.hud-gauge-num')).toHaveText(/^\d+%$/);

  // SPEED once, two decimals; a cover one decimal; both under the judge line, off the notes and the combo
  await page.keyboard.press('ArrowUp');
  await expect(page.getByTestId('hud-toast')).toHaveText('노트 속도 4.10');
  expect((await stored(page)).hiSpeed).toBe(4.1);
  const [toast, combo] = [await page.getByTestId('hud-toast').boundingBox(), await page.locator('.hud-combo').boundingBox()];
  expect(toast && toast.y > 720 * 0.78).toBe(true);
  expect(toast && combo && toast.y > combo.y + combo.height).toBe(true);
  await page.keyboard.press('PageDown');
  await expect(page.getByTestId('hud-toast')).toHaveText('노트 등장 위치 2.5%');

  // paused, ↑↓ move through the menu and leave SPEED alone; Enter resumes, the judge line drawn again over the rewind
  await page.keyboard.press('Escape');
  const menu = page.getByTestId('pause-menu');
  await expect(menu.getByRole('button', { name: /계속하기/ })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('button', { name: /다시 하기/ })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('button', { name: /나가기/ })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('button', { name: /계속하기/ })).toBeFocused();
  await page.keyboard.press('PageUp');
  await page.keyboard.press('Home');
  expect(await stored(page)).toMatchObject({ hiSpeed: 4.1, sudden: 0.025, coversOn: true });
  await page.keyboard.press('Enter');
  await expect(menu).toHaveCount(0);
  // (what the track shows of it is named on the canvas; no word tells of it)
  await expect(stage(page)).toHaveAttribute('data-stage', 'resume');
  await expect(stage(page)).toHaveAttribute('data-stage', 'play', { timeout: 5000 });
  await expect(page.getByTestId('hud-ready')).toHaveCount(0);

  // a retry starts from nothing: no combo or judgement of the run before
  await expect.poll(async () => Number((await page.locator('.hud-combo-num').textContent()) || 0), { timeout: 20_000 }).toBeGreaterThan(4);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('F2');
  await expect(page.locator('.hud-combo-num')).toHaveText('');
  // (the default gear's deck houses the score; MAX COMBO is not shown beside it)
  await expect(page.locator('.hud-score')).toHaveText('0');
  expect(await page.getByTestId('hud-toast').evaluate((el) => (el as HTMLElement).style.opacity)).toBe('0');
  await expect(page.getByTestId('result-screen')).toBeVisible({ timeout: 60_000 });
  expect(errors).toEqual([]);
});

/**
 * The score panel's labels and numbers as tall as they show on the screen (font size times the
 * screen px each line box takes per layout px: the camera's foreshortening included), and the
 * screen boxes of its lines and of the time left over it.
 */
const panelOnScreen = (page: Page) =>
  page.locator('.hud').evaluate((hud) => {
    const panel = hud.querySelector('.hud-panel') as HTMLElement;
    const tall = (sel: string) =>
      [...panel.querySelectorAll(sel)].map((el) => (parseFloat(getComputedStyle(el).fontSize) * el.getBoundingClientRect().height) / (el as HTMLElement).offsetHeight);
    const lines = panel.classList.contains('upright') ? [panel] : panel.classList.contains('stacked') ? [...panel.querySelectorAll('.hud-row > *')] : [...panel.querySelectorAll('.hud-row')];
    const box = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, right: r.right, bottom: r.bottom };
    };
    return { cls: panel.className, labels: tall('.hud-label'), numbers: tall('.hud-num'), lines: lines.map(box), time: box(hud.querySelector('.hud-progress-time') as Element) };
  });

type Box = { x: number; y: number; right: number; bottom: number };
const apart = (a: Box, b: Box) => a.right <= b.x || b.right <= a.x || a.bottom <= b.y || b.bottom <= a.y;

async function readablePanel(page: Page, settings: Record<string, unknown>, layout: RegExp) {
  const errors = trackErrors(page);
  await page.addInitScript((s) => localStorage.setItem('grg.settings.v1', JSON.stringify(s)), { judgeCounter: true, ...settings });
  await page.goto('/');
  await tool(page, 'sync-auto');
  await expect(page.getByTestId('play-screen')).toBeVisible();
  // (its numbers are there from the play's first frame on, behind the loading card until then)
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId('hud-panel')).toHaveClass(layout, { timeout: 30_000 });
  await expect(page.getByTestId('hud-misses')).toHaveText('0');
  const size = page.viewportSize() ?? { width: 0, height: 0 };
  const on = await panelOnScreen(page);
  // every label at least 12 px tall where it lies (the farthest too), every number at least 18
  expect(Math.min(...on.labels)).toBeGreaterThan(11.5);
  expect(Math.min(...on.numbers)).toBeGreaterThan(17.5);
  // on the screen, and the time left clear of every line
  for (const line of on.lines) {
    expect(line.x >= 0 && line.right <= size.width && line.y >= 0 && line.bottom <= size.height).toBe(true);
    expect(apart(line, on.time)).toBe(true);
  }
  expect(errors).toEqual([]);
}

test('the score panel reads at 12 px or more on the default camera, its farthest row too, with the counts and the pacemaker', async ({ page }) => {
  await readablePanel(page, { lastKeyMode: '6K', pacemaker: '95' }, /^hud-panel$/);
});

test('a narrow screen: the score panel stays on the screen and readable, each label over its number', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await readablePanel(page, { lastKeyMode: '8K', cameraPreset: 'LOW', pacemaker: '98' }, /stacked/);
});

test('a very wide gear on a narrow window: no room beside it, so the score panel stands upright at the lower left, clear of the time left', async ({ page }) => {
  // (판정선 위치 raises the line 100 px at most: the room beside the gear stays)
  await page.setViewportSize({ width: 960, height: 720 });
  await readablePanel(page, { lastKeyMode: '8K', laneWidthScale: 1.4, coversOn: true, pacemaker: '95' }, /upright/);
  const panel = await page.getByTestId('hud-panel').boundingBox();
  expect(panel && panel.x < 100 && panel.y + panel.height > 720 - 100).toBe(true);
});

test('a long intro is skipped with Enter (again after a retry, which shows the start again), the rules that are not the defaults show while it loads, and judging is unchanged', async ({ page }) => {
  const errors = trackErrors(page);
  mkdirSync('test-results', { recursive: true });
  const body = 'test-results/e2e-intro-body.wav';
  const wav = 'test-results/e2e-long-intro.wav';
  execFileSync(python, ['-m', 'rhythm_server', 'synth', '-o', body, '--bpm', '140', '--bars', '8', '--seed', '6'], { env: { ...process.env, PYTHONPATH: '../server' } });
  execFileSync(python, ['-c', LONG_INTRO, body, wav]);
  await page.addInitScript(() => {
    localStorage.setItem('grg.settings.v1', JSON.stringify({ lastKeyMode: '4K', placement: 'MIRROR', gaugeType: 'HARD', judgementMode: 'MAX', ruleset: 'EXSCORE', pacemaker: 'BEST' }));
  });
  await page.goto('/');
  await page.getByTestId('file-input').setInputFiles(wav);
  await expect(page.getByTestId('song-title')).toHaveText('e2e-long-intro', { timeout: 30_000 });
  await expect(page.getByTestId('analysis-status')).toHaveCount(0, { timeout: 90_000 });
  await autoplay(page);
  await page.keyboard.press('Escape');

  // the audio comes late: the loading card stays, naming the play's rules
  await page.route('**/api/songs/*/audio', async (route) => {
    await new Promise((r) => setTimeout(r, 2000));
    await route.continue();
  });
  await page.getByTestId('hint-enter').click();
  await expect(page.getByTestId('loading-rules')).toHaveText(/MAX JUDGEMENT.*배치\s*미러.*점수 규칙\s*EX-SCORE.*게이지\s*HARD/, { timeout: 60_000 });
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 60_000 });

  // the first note is about 14 s away: the lanes light and the judge line is drawn as the play starts,
  // and Enter skips to a moment before the note
  await expect(stage(page)).toHaveAttribute('data-stage', 'intro');
  await expect.poll(() => opacity(page, 'hud-skip'), { timeout: 10_000 }).toBe('1');
  await expect(stage(page)).toHaveAttribute('data-stage', 'play', { timeout: 10_000 });
  const left = (await page.getByTestId('hud-remaining').textContent()) ?? '';
  await page.keyboard.press('Enter');
  await expect.poll(() => opacity(page, 'hud-skip')).toBe('0');
  const seconds = (t: string) => Number(t.split(':')[0]) * 60 + Number(t.split(':')[1]);
  await expect.poll(async () => seconds(left) - seconds((await page.getByTestId('hud-remaining').textContent()) ?? '')).toBeGreaterThan(8);
  // no word before the notes come, and nothing of the start shown a second time
  await expect(page.getByTestId('hud-ready')).toHaveCount(0);
  await expect(stage(page)).toHaveAttribute('data-stage', 'play');
  // no best yet to follow: the pacemaker's row says so with a dash instead of going missing
  await expect(page.locator('.hud-pace-label')).toHaveText('vs BEST');
  await expect(page.getByTestId('hud-pace')).toHaveText('—');

  // a retry starts the intro over: the start shows again, and its skip hint
  await page.keyboard.press('F2');
  await expect(stage(page)).toHaveAttribute('data-stage', 'intro');
  await expect.poll(() => opacity(page, 'hud-skip'), { timeout: 5000 }).toBe('1');
  await page.keyboard.press('Enter');
  await expect.poll(() => opacity(page, 'hud-skip')).toBe('0');
  // the play ends with its lamp in the middle of the screen, where the result's takes over from
  await expect(page.locator('.hud-lamp')).toHaveAttribute('data-lamp', 'aided', { timeout: 90_000 });
  await expect(page.locator('.hud-lamp')).toHaveText('AUTO PLAY');
  // a play without a lamp leaves the result's stamp nothing to start from
  await expect(page.getByTestId('hud-lamp')).toHaveCount(0);
  await expect(stage(page)).toHaveAttribute('data-stage', 'end');
  await expect(page.getByTestId('result-screen')).toBeVisible({ timeout: 90_000 });
  await expect(page.getByTestId('result-lamp')).toHaveAttribute('data-lamp', 'PERFECT PLAY');
  expect(errors).toEqual([]);
});

test('a play\'s start and end on the track: the lanes light, autoplay ends with its words, a play that fails halfway breaks up and Enter goes straight on to the result', async ({ page }) => {
  const errors = trackErrors(page);
  await page.addInitScript(() => {
    localStorage.setItem('grg.settings.v1', JSON.stringify({ lastKeyMode: '4K', hiSpeed: 4, gaugeType: 'HARD' }));
  });
  await page.goto('/');
  // by hand, with no key pressed: the HARD gauge runs out
  await tool(page, 'sync-play');
  await expect(page.getByTestId('play-screen')).toBeVisible();
  // the start: the lanes light one by one and the judge line is drawn, with no word
  await expect(stage(page)).toHaveAttribute('data-stage', 'intro', { timeout: 30_000 });
  await expect(page.getByTestId('hud-ready')).toHaveCount(0);
  await expect(stage(page)).toHaveAttribute('data-stage', 'play', { timeout: 10_000 });
  // no lamp until the play ends, and nothing named for one
  await expect(page.locator('.hud-lamp')).not.toHaveAttribute('data-lamp');
  await expect(page.locator('.hud-lamp')).toBeHidden();
  await expect(page.getByTestId('hud-lamp')).toHaveCount(0);
  // the gauge at nothing: the track cracks, everything but the lamp loses its colour, FAILED breaks up
  await expect(stage(page)).toHaveAttribute('data-stage', 'fail', { timeout: 40_000 });
  await expect(stage(page)).toHaveClass(/stage-failed/);
  const lamp = page.getByTestId('hud-lamp');
  await expect(lamp).toHaveAttribute('data-lamp', 'failed');
  await expect(lamp).toHaveText('FAILED');
  await expect(lamp).toHaveClass(/crashed/);
  await expect(lamp).toBeVisible();
  // its word is the lettering among the end's pictures (client/public/end), the type left for what reads it
  await expect(lamp).toHaveClass(/pictured/);
  expect(await lamp.locator('.hud-lamp-art').evaluate((el) => getComputedStyle(el).backgroundImage)).toMatch(/end\/words-failed\.webp/);
  // in the middle of the screen, over the lanes
  const box = await lamp.boundingBox();
  expect(box && Math.abs(box.x + box.width / 2 - 640)).toBeLessThan(4);
  expect(box && box.y + box.height / 2).toBeGreaterThan(720 * 0.3);
  expect(box && box.y + box.height / 2).toBeLessThan(720 * 0.5);
  // once its tape has stopped, the keys that go on show faintly under the lamp, and R plays again at once
  const keys = page.getByTestId('hud-end-keys');
  await expect(keys).toHaveText(/R\s*다시 하기\s*Enter\s*결과로/);
  await expect(keys).toHaveClass(/show/);
  await page.keyboard.press('KeyR');
  await expect(page.getByTestId('result-screen')).toHaveCount(0);
  await expect(stage(page)).not.toHaveAttribute('data-stage', 'fail');
  await expect(stage(page)).not.toHaveClass(/stage-failed/);
  await expect(keys).not.toHaveClass(/show/);
  // and fails again
  await expect(stage(page)).toHaveAttribute('data-stage', 'fail', { timeout: 40_000 });
  // Enter does not wait for the end to play out
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('result-screen')).toBeVisible({ timeout: 1500 });
  await expect(page.getByTestId('result-lamp')).toHaveAttribute('data-lamp', 'FAILED');
  expect(errors).toEqual([]);
});

test('the settings: judgement and combo opacity, the judge counter, and pacemaker targets by score rule', async ({ page }) => {
  const errors = trackErrors(page);
  // (the score rule is picked in the song select's play options, the pacemaker in the settings)
  await page.addInitScript(() => {
    if (!localStorage.getItem('grg.settings.v1')) localStorage.setItem('grg.settings.v1', JSON.stringify({ ruleset: 'EXSCORE', pacemaker: '98' }));
  });
  await page.goto('/');
  await openSettings(page);
  await chooseSetting(page, 'opt-judge-opacity', '0.4');
  await expect(page.getByTestId('opt-judge-opacity')).toContainText('40%');
  await chooseSetting(page, 'opt-judge-counter', 'true');
  // the targets follow the score rule: grades under EX-SCORE, shares of the score otherwise
  await settingsTab(page, 'play');
  await expect(page.getByTestId('opt-pacemaker')).toContainText('98%');
  const seen: string[] = [];
  const pacemaker = page.getByTestId('opt-pacemaker');
  await pacemaker.focus();
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('ArrowRight');
    seen.push((await pacemaker.getAttribute('data-value')) ?? '');
  }
  // from a share of the other rule the row steps into the grades and keeps to them
  expect(seen).toEqual(['OFF', 'BEST', 'A', 'AA', 'AAA', 'MAX']);
  await page.keyboard.press('ArrowLeft');
  expect(await stored(page)).toMatchObject({ judgementOpacity: 0.4, judgeCounter: true, ruleset: 'EXSCORE', pacemaker: 'AAA' });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('song-list')).toBeVisible();

  await tool(page, 'sync-auto');
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('hud-misses')).toHaveText('0', { timeout: 30_000 });
  await expect(page.locator('.hud-pace-label')).toHaveText('vs AAA');
  await expect(page.locator('.hud-combo')).toHaveCSS('opacity', '0.4');
  await expect.poll(async () => Number((await page.locator('.hud-combo-num').textContent()) || 0), { timeout: 20_000 }).toBeGreaterThan(2);
  // autoplay is perfect: ahead of an AAA pace by the EX it is over 8/9 of the most
  await expect(page.getByTestId('hud-pace')).toHaveText(/^\+\d/);
  expect(errors).toEqual([]);
});

test('the timing error bar: on from 글자와 표시, under the judgement, as wide as the judgement mode’s widest window, the last 20 hits and their mean', async ({ page }) => {
  const errors = trackErrors(page);
  await page.addInitScript(() => localStorage.setItem('grg.settings.v1', JSON.stringify({ lastKeyMode: '4K', judgementMode: 'HARD' })));
  await page.goto('/');
  await openSettings(page);
  await chooseSetting(page, 'opt-error-bar', 'true');
  expect(await stored(page)).toMatchObject({ errorBar: true });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('song-list')).toBeVisible();

  await tool(page, 'sync-auto');
  await expect(page.getByTestId('play-screen')).toBeVisible();
  const bar = page.getByTestId('hud-error-bar');
  // HARD JUDGEMENT: the widest window (MAX 1%) is 90 ms each way
  await expect(bar).toHaveAttribute('data-outer-ms', '90', { timeout: 30_000 });
  // a tick per hit, no more than the last 20 at once; autoplay hits on time, so their mean is in the middle
  const shown = () => bar.locator('.hud-eb-tick').evaluateAll((ticks) => ticks.filter((t) => getComputedStyle(t).opacity !== '0').length);
  await expect.poll(shown, { timeout: 20_000 }).toBe(20);
  await expect(bar.locator('.hud-eb-tick')).toHaveCount(20);
  await expect(bar).toHaveAttribute('data-mean-ms', '0');
  // on the track under the judgement (its FAST / SLOW and ms too), centred with it
  const [judge, box] = [await page.locator('.hud-judge').boundingBox(), await bar.boundingBox()];
  expect(judge && box && box.y >= judge.y + judge.height - 1).toBe(true);
  expect(judge && box && Math.abs(box.x + box.width / 2 - (judge.x + judge.width / 2)) < 4).toBe(true);

  // a retry starts with no ticks
  await page.keyboard.press('F2');
  expect(await shown()).toBe(0);
  expect(await bar.getAttribute('data-mean-ms')).toBeNull();
  expect(errors).toEqual([]);
});

test('the judgement shows whole in the frame of its hit, stays through a run, and fades out only as it goes', async ({ page }) => {
  const errors = trackErrors(page);
  await page.addInitScript(() => {
    if (!localStorage.getItem('grg.settings.v1')) localStorage.setItem('grg.settings.v1', JSON.stringify({ lastKeyMode: '4K', hiSpeed: 4 }));
  });
  // four notes a beat apart (0.42 s) from beat 8: each is judged before the words of the one before have gone (0.6 s)
  await serveChart(page, 8, 12);
  await pickDemoSong(page);
  await expect(page.getByTestId('chart-level')).toBeVisible({ timeout: 30_000 });
  await autoplay(page);
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 60_000 });
  // how much of the judgement shows and what its opacity changes with, at every frame of the screen
  await page.evaluate(() => {
    const el = document.querySelector('.hud-judge') as HTMLElement;
    const seen: [number, string][] = [];
    (window as unknown as { __judge: [number, string][] }).__judge = seen;
    const frame = () => {
      const style = getComputedStyle(el);
      seen.push([Number(style.opacity), style.transitionDuration]);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  const seen = () => page.evaluate(() => (window as unknown as { __judge: [number, string][] }).__judge.slice());
  // nothing shows before the first note; all four are hit; then the words go
  expect((await seen()).every(([shown]) => shown === 0)).toBe(true);
  await expect.poll(async () => Number((await page.locator('.hud-combo-num').textContent()) || 0), { timeout: 30_000 }).toBe(4);
  await expect.poll(async () => (await seen()).at(-1)?.[0], { timeout: 10_000 }).toBe(0);
  const log = await seen();
  const first = log.findIndex(([shown]) => shown > 0);
  const last = log.map(([shown]) => shown).lastIndexOf(1);
  expect(first).toBeGreaterThan(0);
  // the first frame that shows any of it shows all of it (it came in over 0.15 s: nothing in the frame of the hit)
  expect(log[first]).toEqual([1, '0s']);
  // whole from the first note to the last, with no dip between two judgements
  expect(log.slice(first, last + 1).every(([shown]) => shown === 1)).toBe(true);
  // and it goes with the box's own fade
  expect(log.length).toBeGreaterThan(last + 1);
  expect(log.slice(last + 1).every(([, fade]) => fade === '0.15s')).toBe(true);
  expect(errors).toEqual([]);
});

test('a long intro on a chart the test serves: the start shows, Enter skips to the notes with nothing of it shown again, and a retry shows it again', async ({ page }) => {
  const errors = trackErrors(page);
  await page.addInitScript(() => {
    if (!localStorage.getItem('grg.settings.v1')) localStorage.setItem('grg.settings.v1', JSON.stringify({ lastKeyMode: '4K', hiSpeed: 4 }));
  });
  // the first note is at beat 26 of the demo song, 10.9 s in
  await serveChart(page, 26, 31);
  await pickDemoSong(page);
  await expect(page.getByTestId('chart-level')).toBeVisible({ timeout: 30_000 });
  await autoplay(page);
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 60_000 });

  // the lanes light and the judge line is drawn as the play starts; the notes are far off, so the skip is offered
  await expect(stage(page)).toHaveAttribute('data-stage', 'intro');
  await expect.poll(() => opacity(page, 'hud-skip'), { timeout: 10_000 }).toBe('1');
  // what the track shows from here on, written down as it changes
  await page.evaluate(() => {
    const log: string[] = [];
    (window as unknown as { __stages: string[] }).__stages = log;
    const canvas = document.querySelector('canvas[data-stage]') as HTMLCanvasElement;
    new MutationObserver(() => log.push(canvas.dataset.stage ?? '')).observe(canvas, { attributes: true, attributeFilter: ['data-stage'] });
  });
  const stages = () => page.evaluate(() => (window as unknown as { __stages: string[] }).__stages.slice());
  await page.keyboard.press('Enter');
  await expect.poll(() => opacity(page, 'hud-skip')).toBe('0');
  // autoplay hits the first note soon after: the skip went to a moment before it, and the start was not shown again
  await expect.poll(async () => Number((await page.locator('.hud-combo-num').textContent()) || 0), { timeout: 8000 }).toBeGreaterThan(0);
  await expect(stage(page)).toHaveAttribute('data-stage', 'play');
  expect((await stages()).filter((s) => s === 'intro')).toEqual([]);

  // a retry starts the song over: the start shows again, and the skip with it
  await page.keyboard.press('F2');
  await expect(stage(page)).toHaveAttribute('data-stage', 'intro');
  expect(await stages()).toContain('intro');
  await expect.poll(() => opacity(page, 'hud-skip'), { timeout: 10_000 }).toBe('1');
  await page.keyboard.press('Enter');
  await expect.poll(() => opacity(page, 'hud-skip')).toBe('0');
  // the play ends with the lights out and its words, and the result follows
  await expect(page.locator('.hud-lamp')).toHaveAttribute('data-lamp', 'aided', { timeout: 60_000 });
  await expect(page.getByTestId('hud-lamp')).toHaveCount(0);
  // its words are the lettering among the end's pictures, as an earned lamp's are
  await expect(page.locator('.hud-lamp')).toHaveClass(/pictured/);
  expect(await page.locator('.hud-lamp .hud-lamp-art').evaluate((el) => getComputedStyle(el).backgroundImage)).toMatch(/end\/words-autoplay\.webp/);
  await expect(stage(page)).toHaveAttribute('data-stage', 'end');
  await expect(page.getByTestId('result-screen')).toBeVisible({ timeout: 30_000 });
  expect(errors).toEqual([]);
});

test('a song going on past its last note is heard out: the end waits for it (the skip offered meanwhile), and Enter cuts the rest short', async ({ page }) => {
  const errors = trackErrors(page);
  await page.addInitScript(() => {
    if (!localStorage.getItem('grg.settings.v1')) localStorage.setItem('grg.settings.v1', JSON.stringify({ lastKeyMode: '4K', hiSpeed: 4 }));
  });
  // four notes from beat 8: the last at beat 11 (4.6 s in), the demo song's music on to the end of bar 8 (13.4 s)
  await serveChart(page, 8, 12);
  await pickDemoSong(page);
  await expect(page.getByTestId('chart-level')).toBeVisible({ timeout: 30_000 });
  await autoplay(page);
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 60_000 });
  // the song's time (the play's own audio engine) whenever a play's track turns to its end, read every frame
  // (whatever canvas the play has: a retry from the result is a play screen of its own)
  await page.evaluate(async () => {
    const modulePath = '/src/audio/AudioEngine.ts';
    const engine = ((await import(/* @vite-ignore */ modulePath)) as typeof import('../src/audio/AudioEngine')).getAudioEngine();
    const ends: number[] = [];
    (window as unknown as { __ends: number[] }).__ends = ends;
    let was = '';
    const frame = () => {
      const now = (document.querySelector('canvas[data-stage]') as HTMLCanvasElement | null)?.dataset.stage ?? '';
      if (now === 'end' && was !== 'end') ends.push(engine.songTimeAtPerf(performance.now()));
      was = now;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  const ends = () => page.evaluate(() => (window as unknown as { __ends: number[] }).__ends.slice());
  const combo = async () => Number((await page.locator('.hud-combo-num').textContent()) || 0);

  // every note played, the song goes on with the skip offered, and the lanes stay lit
  await expect.poll(combo, { timeout: 30_000 }).toBe(4);
  await expect.poll(() => opacity(page, 'hud-skip'), { timeout: 5000 }).toBe('1');
  await page.waitForTimeout(3000);
  await expect(stage(page)).toHaveAttribute('data-stage', 'play');
  expect(await ends()).toEqual([]);
  // the end comes once the song has been heard out, its words after it, and the result
  await expect(page.locator('.hud-lamp')).toHaveAttribute('data-lamp', 'aided', { timeout: 30_000 });
  const [heard] = await ends();
  expect(heard).toBeGreaterThan(13_000);
  await expect(page.getByTestId('result-screen')).toBeVisible({ timeout: 30_000 });

  // played again, Enter past the last note goes to the end at once, its words and all
  await page.keyboard.press('F2');
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 60_000 });
  await expect.poll(combo, { timeout: 30_000 }).toBe(4);
  await expect.poll(() => opacity(page, 'hud-skip'), { timeout: 5000 }).toBe('1');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await ends()).length, { timeout: 5000 }).toBe(2);
  expect((await ends())[1]).toBeLessThan(9000);
  await expect(stage(page)).toHaveAttribute('data-stage', 'end');
  await expect(page.locator('.hud-lamp')).toHaveAttribute('data-lamp', 'aided');
  await expect(page.getByTestId('result-screen')).toBeVisible({ timeout: 30_000 });
  expect(errors).toEqual([]);
});

/**
 * The demo song with 8 notes (beats 8 to 15, a lane a beat from the left) played by hand on the HARD gauge: the
 * notes of `hit` pressed on time, read off the HUD's clock (the hidden time left turns to 0:05 as the song passes the
 * last note less 5 s, before the first note), the others let go by.
 */
async function playByHand(page: Page, hit: number[]) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('grg.settings.v1')) localStorage.setItem('grg.settings.v1', JSON.stringify({ lastKeyMode: '4K', hiSpeed: 4, gaugeType: 'HARD' }));
  });
  await serveChart(page, 8, 16);
  await pickDemoSong(page);
  await expect(page.getByTestId('chart-level')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('hint-enter').click();
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 60_000 });
  const beat = 60_000 / 143;
  await page.evaluate(
    ([notes, end]) => {
      const keys = ['KeyD', 'KeyF', 'KeyJ', 'KeyK'];
      const left = document.querySelector('[data-testid="hud-remaining"]') as HTMLElement;
      const watch = new MutationObserver(() => {
        if (left.textContent !== '0:05') return;
        watch.disconnect();
        const zero = end - 5000;
        for (const [t, lane] of notes) {
          setTimeout(() => window.dispatchEvent(new KeyboardEvent('keydown', { code: keys[lane] })), t - zero);
          setTimeout(() => window.dispatchEvent(new KeyboardEvent('keyup', { code: keys[lane] })), t - zero + 60);
        }
      });
      watch.observe(left, { childList: true, characterData: true, subtree: true });
    },
    [hit.map((i) => [(8 + i) * beat, i % 4]), 15 * beat] as const,
  );
}

test('the end\'s pictures in play: unified Phase 5 ending wording without legacy overlapping seal/burst, while result screen keeps its seal', async ({ page }) => {
  const errors = trackErrors(page);
  // Every note hit (ALL PERFECT or MAX COMBO under SwiftShader timing jitter): clean single wording over Phase 5 3D crest, legacy 2D burst/seal/ring hidden
  await playByHand(page, [0, 1, 2, 3, 4, 5, 6, 7]);
  const lamp = page.getByTestId('hud-lamp');
  await expect(lamp).toHaveAttribute('data-lamp', /^(perfect|maxcombo)$/, { timeout: 30_000 });
  await expect(lamp).toHaveClass(/worded/);
  await expect(lamp).toHaveClass(/pictured/);
  await expect(lamp).toHaveClass(/at-once/);
  await expect(lamp.locator('.hud-lamp-art')).toBeVisible();
  await expect(lamp.locator('.hud-lamp-burst, .hud-lamp-seal, .hud-lamp-ring, .hud-lamp-sparks')).toHaveCount(0);
  await expect(page.locator('.hud-lamp-fly')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/phase5-shots/09-ending-unified-fc-ap.png' });
  await expect(page.getByTestId('result-screen')).toBeVisible({ timeout: 10_000 });

  // One note missed: HARD CLEAR shows clean wording over Phase 5 3D crest (no legacy seal overlay), while Result screen keeps seal-hard.webp
  await page.goto('/');
  await playByHand(page, [0, 1, 2, 3, 5, 6, 7]);
  await expect(lamp).toHaveAttribute('data-lamp', 'hard', { timeout: 30_000 });
  await expect(lamp).toHaveClass(/worded/);
  await expect(lamp).toHaveClass(/at-once/);
  await expect(lamp.locator('.hud-lamp-seal, .hud-lamp-burst, .hud-lamp-ring')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/phase5-shots/10-ending-unified-hard.png' });
  await expect(page.getByTestId('result-screen')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('result-lamp')).toHaveAttribute('data-lamp', 'HARD CLEAR');
  const seal = page.getByTestId('result-seal').first();
  await expect(seal).toBeVisible();
  expect(await seal.evaluate((el) => getComputedStyle(el).backgroundImage)).toMatch(/end\/seal-hard\.webp/);
  expect(errors).toEqual([]);
});
