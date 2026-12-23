import { expect, test, type Page } from '@playwright/test';
import { settingsRow } from './songSelect';
import { serveStageCharts, stageSong } from './stageSong';

// The menus' sounds (src/ui/uiSound.ts): a sound for what a key changed on the page, none for a key that changed
// nothing. The page says the last sound it played and how many so far in <html data-ui-sound="n:name">.

const last = (page: Page) => page.evaluate(() => document.documentElement.dataset.uiSound ?? '');

async function openSelect(page: Page, settings: Record<string, unknown> = {}): Promise<void> {
  const song = await stageSong(page);
  await serveStageCharts(page, song);
  // the list holds the stage song alone: a song another file left on the server would be the one
  // picked, and Enter would not play the charts served here
  await page.route(
    (url) => url.pathname === '/api/songs',
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const res = await route.fetch();
      const body = (await res.json()) as { songs: { id: string }[] };
      return route.fulfill({ response: res, json: { ...body, songs: body.songs.filter((s) => s.id === song.id) } });
    },
  );
  await page.addInitScript((v) => localStorage.setItem('grg.settings.v1', JSON.stringify(v)), { lastKeyMode: '4K', lastDifficulty: 'HARD', ...settings });
  await page.goto('/');
  await expect(page.locator('.select-screen')).toBeVisible();
  await expect(page.getByTestId('song-item')).toHaveCount(1);
}

test('the menus sound for what a key changes, and stay silent for a key that changes nothing', async ({ page }) => {
  await openSelect(page);
  let count = 0;
  /** Presses `key`: the page then plays `sound` (null: nothing). */
  const press = async (key: string, sound: string | null) => {
    // (ticks closer together than a held key's repeats are one tick: the presses here are a person's, apart)
    await page.waitForTimeout(80);
    const before = await last(page);
    await page.keyboard.press(key);
    if (sound === null) {
      await page.waitForTimeout(700);
      expect(await last(page), `${key} is silent`).toBe(before);
    } else await expect.poll(() => last(page), { message: `${key} sounds ${sound}` }).toBe(`${++count}:${sound}`);
  };
  expect(await last(page)).toBe('');
  // a key with nothing to do here
  await press('F8', null);
  // another difficulty: a tick
  await press('ArrowRight', 'move');
  await press('ArrowLeft', 'move');
  // the play options open (their first row is the note speed), a value goes up and down, the next row, and they close
  await press('Space', 'open');
  await expect(page.getByTestId('quick-speed')).toBeFocused();
  await press('ArrowRight', 'up');
  await press('ArrowLeft', 'down');
  await press('ArrowDown', 'move');
  await press('Space', 'back');
  // the menu sheet opens over the screen and closes
  await press('Escape', 'open');
  await press('ArrowDown', 'move');
  await press('Escape', 'back');
  // typing in the search makes no sound; leaving it does
  await press('/', 'move');
  await expect(page.getByTestId('song-search')).toBeFocused();
  await press('z', null);
  await press('Backspace', null);
  await press('Escape', 'move');
  // the settings: gone into, a row down, another tab, and left
  await press('F10', 'confirm');
  await expect(page.getByTestId('settings-screen')).toBeVisible();
  await press('ArrowDown', 'move');
  await press('e', 'move');
  await press('Escape', 'back');
  await expect(page.locator('.select-screen')).toBeVisible();
  // a play starts with its own sound, and its keys are silent
  await press('Enter', 'start');
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });
  await press('d', null);
  // its pause menu is a menu again: it opens as a sheet does, its buttons tick, and it closes as going back
  await press('Escape', 'open');
  await expect(page.getByTestId('pause-menu')).toBeVisible();
  await press('ArrowDown', 'move');
  await press('F8', null);
  await press('Escape', 'back');
  await expect(page.getByTestId('pause-menu')).toHaveCount(0);
  // (the play is on again: its keys are its own)
  await press('d', null);
  // started over from the pause menu, the play sounds as one that starts; left from it, as going back
  await press('Escape', 'open');
  await press('r', 'start');
  await expect(page.getByTestId('pause-menu')).toHaveCount(0);
  await press('Escape', 'open');
  await press('q', 'back');
  await expect(page.locator('.select-screen')).toBeVisible();
});

test('the menus and a play sound on one audio context: the menus open no second stream to the speakers', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { AudioContext: typeof AudioContext; __contexts: number };
    const Real = w.AudioContext;
    w.__contexts = 0;
    w.AudioContext = class extends Real {
      constructor(options?: AudioContextOptions) {
        super(options);
        w.__contexts++;
      }
    };
  });
  await openSelect(page);
  const contexts = () => page.evaluate(() => (window as unknown as { __contexts: number }).__contexts);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => last(page)).toBe('1:move');
  expect(await contexts()).toBe(1);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });
  expect(await contexts()).toBe(1);
});

test('audio output switches on the next play without discarding calibration or opening another menu stream', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { AudioContext: typeof AudioContext; __outputs: { ctx: AudioContext; hint?: AudioContextLatencyCategory | number }[] };
    const Real = w.AudioContext;
    w.__outputs = [];
    w.AudioContext = class extends Real {
      constructor(options?: AudioContextOptions) {
        super(options);
        w.__outputs.push({ ctx: this, hint: options?.latencyHint });
      }
    };
  });
  const contexts = () => page.evaluate(() =>
    (window as unknown as { __outputs: { ctx: AudioContext; hint: string | number }[] }).__outputs.map(({ ctx, hint }) => [hint, ctx.state]));
  const calibration = { inputOffsetMs: 13, visualOffsetMs: -19, songOffsets: { mySong: 7 } };
  await openSelect(page, { ...calibration, fxQuality: 'low', musicVolume: 0.0001, sfxVolume: 0.0001 });
  await page.keyboard.press('F10');
  await expect(page.getByTestId('settings-screen')).toBeVisible();
  const row = await settingsRow(page, 'opt-audio-output');
  await expect(row).toContainText('저지연');
  await row.focus();
  await page.keyboard.press('ArrowRight');
  await expect(row).toContainText('안정');
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('grg.settings.v1')!));
  await expect.poll(saved).toMatchObject({ ...calibration, audioOutput: 'stable' });
  await page.keyboard.press('Escape');
  await expect(page.locator('.song-item.active .song-title')).toBeVisible();
  await expect.poll(contexts).toEqual([[0, 'running']]);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });
  await expect.poll(contexts).toEqual([[0, 'closed'], ['interactive', 'running']]);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('pause-menu')).toBeVisible();
  await page.keyboard.press('KeyQ');
  await expect(page.locator('.song-item.active .song-title')).toBeVisible();
  const before = await last(page);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => last(page)).not.toBe(before);
  expect(await contexts()).toEqual([[0, 'closed'], ['interactive', 'running']]);
  expect(await saved()).toMatchObject({ ...calibration, audioOutput: 'stable' });
});

test('메뉴 소리 끔, and all sound off: the menus are silent', async ({ page }) => {
  await openSelect(page, { uiSound: false });
  for (const key of ['ArrowRight', 'Space', 'ArrowDown', 'Space', 'F10', 'ArrowDown', 'Escape']) {
    await page.keyboard.press(key);
    await page.waitForTimeout(250);
  }
  expect(await last(page)).toBe('');
  // on again in the settings (소리 탭): the row's own change sounds
  await page.keyboard.press('F10');
  await expect(page.getByTestId('settings-screen')).toBeVisible();
  await page.getByRole('tab', { name: /소리/ }).click();
  await page.getByTestId('opt-ui-sound').focus();
  await page.keyboard.press('Enter');
  await expect.poll(async () => JSON.parse(await page.evaluate(() => localStorage.getItem('grg.settings.v1') ?? '{}')).uiSound).toBe(true);
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => last(page)).toMatch(/^\d+:move$/);
  // 모든 소리 끔 (M on the song select) silences them too
  await page.keyboard.press('Escape');
  await expect(page.locator('.select-screen')).toBeVisible();
  await page.keyboard.press('m');
  await expect.poll(async () => JSON.parse(await page.evaluate(() => localStorage.getItem('grg.settings.v1') ?? '{}')).muted).toBe(true);
  const before = await last(page);
  for (const key of ['ArrowRight', 'ArrowLeft', 'Space', 'Space']) {
    await page.keyboard.press(key);
    await page.waitForTimeout(250);
  }
  expect(await last(page)).toBe(before);
});

test('the sounds as they sound: short, quiet, on their pitches, with no click', async ({ page }) => {
  await page.goto('/');
  const measured = await page.evaluate(async () => {
    const { UI_SOUNDS, scheduleUiSound } = (await import('/src/ui/uiSound.ts' as string)) as typeof import('../src/ui/uiSound');
    const RATE = 48_000;
    const out: Record<string, { peak: number; step: number; first: number; tail: number; length: number; onPitch: number[]; offPitch: number[] }> = {};
    for (const name of Object.keys(UI_SOUNDS) as (keyof typeof UI_SOUNDS)[]) {
      const ctx = new OfflineAudioContext(1, RATE, RATE);
      const end = scheduleUiSound(ctx, ctx.destination, name, 0.01);
      const data = (await ctx.startRendering()).getChannelData(0);
      const tone = (hz: number, from: number, to: number) => {
        // the level of one tone over a stretch (Goertzel)
        const [a, b] = [Math.round(from * RATE), Math.round(to * RATE)];
        const w = (2 * Math.PI * hz) / RATE;
        let re = 0;
        let im = 0;
        for (let i = a; i < b; i++) {
          re += data[i] * Math.cos(w * i);
          im += data[i] * Math.sin(w * i);
        }
        return (2 * Math.hypot(re, im)) / (b - a);
      };
      let peak = 0;
      let step = 0;
      for (let i = 1; i < data.length; i++) {
        peak = Math.max(peak, Math.abs(data[i]));
        step = Math.max(step, Math.abs(data[i] - data[i - 1]));
      }
      const tailFrom = Math.round((end - 0.005) * RATE);
      let tail = 0;
      for (let i = tailFrom; i < data.length; i++) tail = Math.max(tail, Math.abs(data[i]));
      const notes = UI_SOUNDS[name];
      out[name] = {
        peak,
        step,
        first: Math.abs(data[Math.round(0.01 * RATE)]),
        tail,
        length: end - 0.01,
        // each note's own pitch over its first moments, against a pitch a fourth away
        onPitch: notes.map((n) => tone(n.hz, 0.01 + n.at / 1000, 0.01 + n.at / 1000 + 0.02)),
        offPitch: notes.map((n) => tone(n.hz * 1.335, 0.01 + n.at / 1000, 0.01 + n.at / 1000 + 0.02)),
      };
    }
    return out;
  });
  for (const [name, m] of Object.entries(measured)) {
    // heard, and never near full level (효과음 and the sounds' own level come on top of this)
    expect(m.peak, `${name} peak`).toBeGreaterThan(0.2);
    expect(m.peak, `${name} peak`).toBeLessThan(0.8);
    // it starts from nothing and has died by its end: no click going in or out
    expect(m.first, `${name} first sample`).toBeLessThan(0.01);
    expect(m.tail, `${name} tail`).toBeLessThan(0.004);
    expect(m.step, `${name} step`).toBeLessThan(0.2);
    // short: a tick under a fifth of a second, the longest (a play's start) about a second
    expect(m.length, `${name} length`).toBeLessThan(name === 'start' ? 1.2 : name === 'move' || name === 'up' || name === 'down' ? 0.2 : 0.5);
    m.onPitch.forEach((on, i) => expect(on, `${name} note ${i} on its pitch`).toBeGreaterThan(3 * m.offPitch[i]));
  }
});
