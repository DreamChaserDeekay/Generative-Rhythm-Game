import { expect, test, type Page } from '@playwright/test';
import { bindDevice, chooseSetting, openFold, playOptions, settingsTab } from './songSelect';

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

const stored = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('grg.settings.v1') ?? '{}') as Record<string, unknown>);

/** Settings to start from, kept over reloads (written only when there are none). */
async function startWith(page: Page, settings: Record<string, unknown>) {
  await page.addInitScript((s) => {
    if (!localStorage.getItem('grg.settings.v1')) localStorage.setItem('grg.settings.v1', JSON.stringify(s));
  }, settings);
}

/** The elements of `selector` whose letters are close to what is behind them (a contrast under 3 : 1), by their text. */
const unreadable = (page: Page, selector: string) =>
  page.evaluate((s) => {
    const parts = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
    const light = ([r, g, b]: number[]) => {
      const [x, y, z] = [r, g, b].map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * x + 0.7152 * y + 0.0722 * z;
    };
    const behind = (el: Element | null): number[] => {
      for (let at = el; at; at = at.parentElement) {
        const c = parts(getComputedStyle(at).backgroundColor);
        if ((c[3] ?? 1) > 0.5) return c;
      }
      return [0, 0, 0];
    };
    return [...document.querySelectorAll(s)]
      .filter((el) => {
        const [a, b] = [light(parts(getComputedStyle(el).color)), light(behind(el))].sort((x, y) => y - x);
        return el.textContent !== '' && (a + 0.05) / (b + 0.05) < 3;
      })
      .map((el) => el.textContent);
  }, selector);

async function openSettings(page: Page) {
  await page.goto('/');
  await page.getByTestId('open-settings').click();
  await expect(page.getByTestId('settings-screen')).toBeVisible();
}

test('three columns: the tabs, the rows over the help of the row under the cursor, and the gear with the visible time beside the tabs that change it', async ({ page }) => {
  const errors = trackErrors(page);
  await startWith(page, { lastKeyMode: '5K' });
  await openSettings(page);
  const box = async (selector: string) => (await page.locator(selector).boundingBox())!;
  const [tabs, main, side] = [await box('.settings-nav'), await box('.settings-main'), await box('.settings-side')];
  expect(tabs.x + tabs.width).toBeLessThanOrEqual(main.x);
  expect(main.x + main.width).toBeLessThanOrEqual(side.x);
  // the tab's name and what its rows are about over the rows, the help under them, all in the middle column
  await expect(page.locator('.settings-head h2')).toHaveText('플레이');
  await expect(page.locator('.settings-head span')).toHaveText('노트가 내려오는 모습과 게이지');
  await expect(page.getByTestId('opt-hi-speed')).toBeFocused();
  const [rows, help] = [await box('.settings-rows'), await box('[data-testid="settings-help"]')];
  expect(help.y).toBeGreaterThanOrEqual(rows.y + rows.height);
  expect(help.x).toBeGreaterThanOrEqual(main.x);
  expect(help.x + help.width).toBeLessThanOrEqual(main.x + main.width + 1);
  // nothing of the screen is cut off by the window
  expect(help.y + help.height).toBeLessThanOrEqual(side.y + side.height + 1);
  expect(side.y + side.height).toBeLessThanOrEqual((await box('.hintbar')).y);
  // the gear beside the two tabs that change it or how the notes come down, under the line with its key mode and the
  // green number; it is not drawn on the others
  const head = page.locator('.settings-side-head');
  for (const tab of ['gear', 'play'] as const) {
    await settingsTab(page, tab);
    await expect(page.getByTestId('gear-preview')).toBeVisible();
    await expect(head).toContainText('미리보기');
    await expect(head).toContainText('5K');
    await expect(head).toContainText('보이는 시간');
  }
  for (const tab of ['sync', 'fx', 'sound', 'keys', 'mapper'] as const) {
    await settingsTab(page, tab);
    await expect(page.getByTestId('gear-preview')).toHaveCount(0);
  }
  await settingsTab(page, 'play');
  // one green number, in that line: it follows the note speed
  const green = page.getByTestId('green-number');
  await expect(green).toHaveText('1250ms');
  await page.getByTestId('opt-hi-speed').focus();
  await page.keyboard.press('Shift+ArrowRight');
  await expect(page.getByTestId('opt-hi-speed')).toHaveAttribute('data-value', '4.5');
  await expect(green).not.toHaveText('1250ms');
  await expect(green).toHaveText(/^\d+ms$/);
  expect(errors).toEqual([]);
});

test('a row’s help says what the row is, not what each of its values is, and names the default of a row whose value is another', async ({ page }) => {
  const errors = trackErrors(page);
  await openSettings(page);
  await settingsTab(page, 'gear');
  const help = page.getByTestId('settings-help');
  const was = help.locator('.help-default');
  const gear = page.getByTestId('opt-deck-style');
  // the tab starts with the gear: no row picks a gear, its notes and its hit together any more
  await expect(page.locator('.settings-rows .opt-name').first()).toHaveText('기어');
  await expect(page.getByTestId('opt-skin-set')).toHaveCount(0);
  // the gear's help is the same two sentences whichever gear is picked (it went through every gear before)
  const GEAR = '트랙을 담는 기어입니다. 판정선 아래 받침과 트랙 양옆 테두리, 게이지·점수판의 모양이 함께 바뀝니다.';
  await gear.focus();
  await expect(help.locator('p')).toHaveText(GEAR);
  await expect(help.locator('.help-picked')).toHaveCount(0);
  await expect(was).toHaveCount(0);
  // another gear: the same words, and the default named under them
  for (const id of ['prism', 'sky', 'fire', 'gpt']) {
    await page.keyboard.press('ArrowRight');
    await expect(gear).toHaveAttribute('data-value', id);
    await expect(help.locator('p')).toHaveText(GEAR);
    await expect(was).toHaveText('기본값 기본');
  }
  // the note's, the side notes' and the hit effect's: a sentence or two each, no list of their values
  for (const [id, text] of [
    ['opt-note-style', '노트 모양입니다. 롱노트도 어울리는 모양으로 함께 바뀝니다.'],
    ['opt-side-style', '4K+FX·6K+FX 사이드 노트의 모양입니다. 사이드 노트는 건반 레인의 왼쪽·오른쪽 절반을 덮습니다.'],
    ['opt-hit-style', "노트를 치거나 롱노트를 누르고 있을 때의 효과 모양입니다. 크기는 아래 '글자와 표시'에 있습니다."],
  ]) {
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId(id)).toBeFocused();
    await expect(help.locator('p')).toHaveText(text);
    await expect(was).toHaveCount(0);
  }
  // the marks on the track in their fold: the judgement and combo type (its own default is 기어) and the hit effect size
  await openFold(page, 'more-marks');
  await page.getByTestId('opt-hud-type').focus();
  await expect(help.locator('p')).toHaveText('판정과 콤보를 쓰는 글꼴과 색입니다. 기어에 맞출지, 기어와 상관없이 기본 글꼴로 쓸지 고릅니다.');
  await expect(was).toHaveCount(0);
  await page.keyboard.press('ArrowRight');
  await expect(was).toHaveText('기본값 기어');
  await page.keyboard.press('ArrowRight');
  await expect(was).toHaveCount(0);
  await page.getByTestId('opt-hit-effect').focus();
  await expect(help.locator('p')).toHaveText('노트를 치거나 롱노트를 누르고 있을 때 판정선에 번지는 빛의 크기입니다.');
  // (the row of the note colours is named for what it picks: it was 프리셋)
  await openFold(page, 'more-colors');
  await expect(page.getByTestId('opt-color-preset').locator('.opt-name')).toHaveText('노트 색상');
  // a number and a switch name theirs as they show it; a row back on its default names none
  await page.getByTestId('opt-lane-width').focus();
  await expect(help).toHaveText('트랙과 노트의 폭입니다.');
  await page.keyboard.press('ArrowRight');
  await expect(was).toHaveText('기본값 100%');
  await page.keyboard.press('ArrowLeft');
  await expect(was).toHaveCount(0);
  await page.getByTestId('bar-lines').focus();
  await page.keyboard.press('Enter');
  await expect(was).toHaveText('기본값 켬');
  // a row that only does something has none, whatever the row before it showed
  await page.getByTestId('opt-deck-style').focus();
  await expect(was).toHaveText('기본값 기본');
  await settingsTab(page, 'sync');
  await page.getByTestId('open-calibration-settings').focus();
  await expect(help).toContainText('메트로놈 소리에 맞춰');
  await expect(was).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('채보 생성 is the last tab: its setup on its name line, its rows, the cursor on the first once the server has answered', async ({ page }) => {
  const errors = trackErrors(page);
  // a PC with the generator set up, as the server would report it (this one has no NVIDIA GPU)
  const settings: Record<string, unknown> = { enabled: true, model: 'v32', precision: 'auto', starsScale: 1, holdNoteRatio: null, temperature: null, useAppTiming: true, hitsounds: true, lookback: 0.5, lookahead: 0.4, parallel: false };
  const status = {
    enabled: true,
    state: 'ready',
    model: 'v32',
    gpus: [{ name: 'E2E GPU', memoryMB: 8192 }],
    home: '/tmp/e2e-mapper',
    runtime: { device: 'cuda', gpu: 'E2E GPU', memoryMB: 8192, capability: [8, 9], bf16: true },
    lastError: null,
    settings,
  };
  const saved: Record<string, unknown>[] = [];
  await page.route(
    (url) => url.pathname === '/api/mapper',
    async (route) => {
      // (late enough for the tab to have opened without its rows)
      await new Promise((r) => setTimeout(r, 300));
      await route.fulfill({ json: status });
    },
  );
  await page.route(
    (url) => url.pathname === '/api/mapper/settings',
    (route) => {
      const patch = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>;
      saved.push(patch);
      Object.assign(settings, patch);
      return route.fulfill({ json: status });
    },
  );
  await openSettings(page);
  await expect(page.locator('.settings-nav button')).toHaveText(['플레이', '싱크', '기어·노트', '화면·연출', '소리', '조작', '채보 생성']);
  // E from 조작 (its tab clicked: the focus on it): the tab, and its first control once it is there
  await settingsTab(page, 'keys');
  await page.keyboard.press('KeyE');
  await expect(page.getByTestId('settings-tab-mapper')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.settings-head h2')).toHaveText('채보 생성');
  // no state line (it is always in use), the GPU and the model
  await expect(page.getByTestId('mapper-status')).not.toContainText('사용 중');
  await expect(page.getByTestId('mapper-status')).toContainText('E2E GPU');
  // the rows take the cursor, what few change behind 더 보기; 다시 설치 is at the end of the tab's name line, ↑ from the first row
  await expect(page.getByTestId('mapper-model')).toBeFocused();
  const names = page.locator('[data-testid="mapper-settings"] .opt-name');
  await expect(names).toHaveText(['모델', '난이도 배율', '롱노트 비율', '더 보기']);
  const install = page.getByTestId('mapper-install');
  await expect(install).toHaveText('다시 설치');
  await expect(page.locator('.settings-head [data-testid="mapper-install"]')).toBeVisible();
  const [installBox, mainBox] = [await install.boundingBox(), await page.locator('.settings-main').boundingBox()];
  expect(installBox!.x + installBox!.width).toBeGreaterThan(mainBox!.x + mainBox!.width - 24);
  expect(installBox!.x + installBox!.width).toBeLessThanOrEqual(mainBox!.x + mainBox!.width + 1);
  await page.keyboard.press('ArrowUp');
  await expect(install).toBeFocused();
  await expect(page.getByTestId('settings-help')).toContainText('PyTorch CUDA');
  await expect(page.locator('.hintbar')).toContainText('누르기');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('mapper-model')).toBeFocused();
  // ←→ change a row and the server keeps it
  const stars = page.getByTestId('mapper-stars');
  await stars.focus();
  await expect(page.getByTestId('settings-help')).toContainText('별점(osu! 기준)에 곱하는 값입니다');
  await expect(page.locator('.help-default')).toHaveCount(0);
  await page.keyboard.press('ArrowRight');
  await expect(stars).toHaveAttribute('data-value', '1.05');
  await expect.poll(() => saved).toEqual([{ starsScale: 1.05 }]);
  await expect(page.locator('.help-default')).toHaveText('기본값 ×1.00');
  await page.getByTestId('mapper-holds').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('mapper-holds')).toHaveAttribute('data-value', '0.2');
  await expect(page.locator('.help-default')).toHaveText('기본값 자동');
  // the rows behind 더 보기
  await openFold(page, 'more-mapper');
  await expect(names).toHaveText(['모델', '난이도 배율', '롱노트 비율', '더 보기', '연산 정밀도', '다양성', '히트사운드 생성', '이전 문맥', '앞 미리보기', '병렬 생성']);
  await expect(page.getByTestId('mapper-precision')).toContainText('자동 (bf16)');
  // E goes round to 플레이 (no 고급 any more), Q back
  await page.keyboard.press('KeyE');
  await expect(page.getByTestId('settings-tab-play')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('mapper-status')).toHaveCount(0);
  await page.keyboard.press('KeyQ');
  await expect(page.getByTestId('settings-tab-mapper')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('mapper-model')).toBeFocused();
  expect(errors).toEqual([]);
});

test('채보 생성 on a PC without an NVIDIA GPU says so, offers the CPU and has no rows; Q / E pass through it', async ({ page }) => {
  const errors = trackErrors(page);
  // as the server answers there: the built-in generator makes the charts, whatever the settings kept
  const status = {
    enabled: true,
    state: 'unsupported',
    model: 'v32',
    gpus: [],
    home: '/tmp/e2e-mapper',
    reason: 'NVIDIA GPU가 없어 Mapperatorinator를 쓸 수 없습니다.',
    lastError: null,
    settings: { enabled: true, allowCpu: false, model: 'v32', precision: 'auto', starsScale: 1, holdNoteRatio: null, temperature: null, useAppTiming: true, hitsounds: true, lookback: 0.5, lookahead: 0.4, parallel: false },
  };
  await page.route((url) => url.pathname === '/api/mapper', (route) => route.fulfill({ json: status }));
  await openSettings(page);
  await settingsTab(page, 'play');
  await page.getByTestId('opt-hi-speed').focus();
  await page.keyboard.press('KeyQ');
  await expect(page.getByTestId('settings-tab-mapper')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('mapper-enable-cpu')).toBeVisible();
  await expect(page.getByTestId('mapper-status')).toContainText('NVIDIA GPU가 없어');
  await expect(page.getByTestId('mapper-settings')).toHaveCount(0);
  await expect(page.getByTestId('mapper-install')).toHaveCount(0);
  await page.keyboard.press('KeyQ');
  await expect(page.getByTestId('settings-tab-keys')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('bind-device-keyboard')).toBeFocused();
  expect(errors).toEqual([]);
});

test('CPU mapper opt-in selects mini without installing, and fast mode can be rolled back', async ({ page }) => {
  const errors = trackErrors(page);
  const settings = {
    model: 'v32', precision: 'auto', allowCpu: false, accelerate: true,
    starsScale: 1, holdNoteRatio: null, temperature: null, hitsounds: true, lookback: .5, lookahead: .4, parallel: false,
  };
  const status = () => ({
    enabled: true, state: settings.allowCpu ? 'missing' : 'unsupported',
    model: settings.model, gpus: [], home: '/tmp/e2e-mapper', settings,
  });
  let installs = 0;
  await page.route((url) => url.pathname === '/api/mapper', (r) => r.fulfill({ json: status() }));
  await page.route((url) => url.pathname === '/api/mapper/settings', (r) => {
    Object.assign(settings, r.request().postDataJSON());
    return r.fulfill({ json: status() });
  });
  await page.route((url) => url.pathname === '/api/mapper/install', (r) => {
    installs++;
    return r.abort();
  });
  await openSettings(page);
  await settingsTab(page, 'mapper');
  await page.getByTestId('mapper-enable-cpu').click();
  await expect(page.getByTestId('mapper-install')).toHaveText('CPU용 설치');
  await expect(page.getByTestId('mapper-status')).toContainText('CPU로 채보를 만듭니다');
  expect(settings.model).toBe('v32-mini');
  expect(settings.allowCpu).toBe(true);
  await openFold(page, 'more-mapper');
  await page.getByTestId('mapper-accelerate-flip').click();
  await expect.poll(() => settings.accelerate).toBe(false);
  await settingsTab(page, 'play');
  await settingsTab(page, 'mapper');
  await expect(page.getByTestId('mapper-install')).toHaveText('CPU용 설치');
  await page.getByTestId('mapper-accelerate-flip').click();
  await expect.poll(() => settings.accelerate).toBe(true);
  expect(installs).toBe(0);
  expect(errors).toEqual([]);
});

test('installed lane weights switch separately from acceleration and survive reopening the tab', async ({ page }) => {
  const errors = trackErrors(page);
  const settings = {
    model: 'v32-mini', precision: 'auto', allowCpu: true, accelerate: true, patternWeights: true,
    starsScale: 1, holdNoteRatio: null, temperature: null, hitsounds: true, lookback: .5, lookahead: .4, parallel: false,
  };
  const status = () => ({
    enabled: true, state: 'ready', model: settings.model, gpus: [], home: '/tmp/e2e-mapper', settings,
    patternKeys: settings.model === 'v32-mini' ? [4, 5, 6, 8] : [],
  });
  const patches: Record<string, unknown>[] = [];
  await page.route((url) => url.pathname === '/api/mapper', (r) => r.fulfill({ json: status() }));
  await page.route((url) => url.pathname === '/api/mapper/settings', (r) => {
    const patch = r.request().postDataJSON();
    patches.push(patch);
    Object.assign(settings, patch);
    return r.fulfill({ json: status() });
  });
  await openSettings(page);
  await settingsTab(page, 'mapper');
  // (더 보기, once open, stays open from tab to tab)
  await openFold(page, 'more-mapper');
  const flip = page.getByTestId('mapper-pattern-weights-flip');
  await flip.click();
  await expect.poll(() => settings.patternWeights).toBe(false);
  await settingsTab(page, 'play');
  await settingsTab(page, 'mapper');
  await flip.click();
  await expect.poll(() => settings.patternWeights).toBe(true);
  expect(patches).toEqual([{ patternWeights: false }, { patternWeights: true }]);
  expect(settings.accelerate).toBe(true);
  settings.model = 'v32';
  await settingsTab(page, 'play');
  await settingsTab(page, 'mapper');
  await expect(page.getByTestId('mapper-settings')).toBeVisible();
  await expect(flip).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('모두 초기화 takes a second press within 3 s, keeps the favourites, and can be undone', async ({ page }) => {
  const errors = trackErrors(page);
  await startWith(page, { hiSpeed: 6.5, inputOffsetMs: 12, favorites: ['00000000000000aa'], songOffsets: { '00000000000000aa': 7 } });
  await openSettings(page);
  await settingsTab(page, 'play');
  const reset = page.getByTestId('reset-all');
  await reset.click();
  await expect(reset).toHaveText('한 번 더 누르면 초기화');
  expect((await stored(page)).hiSpeed).toBe(6.5);
  // armed for 3 s only
  await expect(reset).toHaveText('모두 초기화', { timeout: 5_000 });
  await reset.click();
  await reset.click();
  await expect.poll(async () => (await stored(page)).hiSpeed).toBe(4);
  expect(await stored(page)).toMatchObject({ inputOffsetMs: 0, favorites: ['00000000000000aa'], songOffsets: { '00000000000000aa': 7 } });
  await expect(page.getByTestId('reset-done')).toBeVisible();
  // the undo is on the reset's line: → from the reset reaches it, Enter presses it, and the focus
  // goes back to the reset (the arrows go on from there)
  await reset.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('reset-undo')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await stored(page)).hiSpeed).toBe(6.5);
  expect((await stored(page)).inputOffsetMs).toBe(12);
  await expect(page.getByTestId('reset-undo')).toHaveCount(0);
  await expect(reset).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(reset).not.toBeFocused();
  expect(errors).toEqual([]);
});

test('a held Enter on 모두 초기화 arms it once: its repeats are no second press', async ({ page }) => {
  const errors = trackErrors(page);
  await startWith(page, { hiSpeed: 6.5 });
  await openSettings(page);
  await settingsTab(page, 'play');
  const reset = page.getByTestId('reset-all');
  await reset.focus();
  // held: the first keydown, then the key's repeats
  await page.keyboard.down('Enter');
  await expect(reset).toHaveText('한 번 더 누르면 초기화');
  for (let i = 0; i < 4; i++) {
    await page.keyboard.down('Enter');
    await page.waitForTimeout(50);
  }
  await page.keyboard.up('Enter');
  await expect(reset).toHaveText('한 번 더 누르면 초기화');
  await expect(page.getByTestId('reset-undo')).toHaveCount(0);
  expect((await stored(page)).hiSpeed).toBe(6.5);
  // a second press of its own resets; held, it does not arm the reset again
  await page.keyboard.down('Enter');
  await expect.poll(async () => (await stored(page)).hiSpeed).toBe(4);
  for (let i = 0; i < 3; i++) await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(reset).toHaveText('모두 초기화');
  await expect(page.getByTestId('reset-undo')).toBeVisible();
  expect(errors).toEqual([]);
});

test('a reset can be undone after leaving the settings, until its time is up', async ({ page }) => {
  const errors = trackErrors(page);
  await startWith(page, { hiSpeed: 6.5 });
  await openSettings(page);
  await settingsTab(page, 'play');
  await page.getByTestId('reset-all').click();
  await page.getByTestId('reset-all').click();
  await expect.poll(async () => (await stored(page)).hiSpeed).toBe(4);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('song-list')).toBeVisible();
  await page.getByTestId('open-settings').click();
  await settingsTab(page, 'play');
  await page.getByTestId('reset-undo').click();
  await expect.poll(async () => (await stored(page)).hiSpeed).toBe(6.5);
  await expect(page.getByTestId('reset-undo')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('조작, the keyboard: the key modes as tabs with one mode’s keys under them; ←→ on the tabs pick the mode and along the lanes the lane, ↑↓ go from the tabs to a key, its second key and the buttons, and hints that say so', async ({ page }) => {
  const errors = trackErrors(page);
  await openSettings(page);
  await settingsTab(page, 'keys');
  const hints = page.locator('.hintbar');
  await expect(hints).toContainText('항목');
  await expect(hints).toContainText('모드 · 레인');
  await expect(hints).toContainText('바꾸기');
  // a tab per key mode, the one last played picked: its keys alone are on the screen
  const tabs = page.getByTestId('keys-mode').getByRole('tab');
  await expect(tabs).toHaveText(['4K', '4K+FX', '5K', '6K', '6K+FX', '8K']);
  await expect(page.getByTestId('keys-mode-4K')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('keys-4K')).toBeVisible();
  await expect(page.locator('[data-testid^="keys-"].opt-block')).toHaveCount(1);
  await expect(page.getByTestId('key-4K+FX-0')).toHaveCount(0);
  // the tab opens with the cursor on the device, ↓ on the picked mode's tab; ←→ there pick the mode next to it (none past the ends)
  await page.keyboard.press('KeyE');
  await page.keyboard.press('KeyQ');
  await expect(page.getByTestId('bind-device-keyboard')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('keys-mode-4K')).toBeFocused();
  await expect(page.getByTestId('settings-help')).toContainText('키를 지정할 키 모드입니다.');
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByTestId('keys-mode-4K')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('keys-mode-4K+FX')).toBeFocused();
  await expect(page.getByTestId('keys-mode-4K+FX')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('keys-4K+FX')).toBeVisible();
  await expect(page.getByTestId('keys-4K')).toHaveCount(0);
  await expect(page.getByTestId('key-4K+FX-0')).toHaveText('L-Shift');
  // a click picks any; the play keys behind their row under the modes are the same whichever is picked
  await page.getByTestId('keys-mode-8K').click();
  await expect(page.getByTestId('keys-8K')).toBeVisible();
  await expect(page.locator('[data-testid^="keys-"].opt-block')).toHaveCount(1);
  await expect(page.getByTestId('more-play-keys')).toBeVisible();
  // the mode picked here is the one the pad's controls show too
  await bindDevice(page, 'pad');
  await expect(page.getByTestId('pad-mode-8K')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('pad-8K')).toBeVisible();
  await expect(page.locator('[data-testid^="pad-"].opt-block')).toHaveCount(1);
  await page.getByTestId('pad-mode-4K').click();
  await expect(page.getByTestId('pad-4K-0')).toBeVisible();
  await expect(page.getByTestId('pad-8K-0')).toHaveCount(0);
  await bindDevice(page, 'keyboard');
  await expect(page.getByTestId('keys-mode-4K')).toHaveAttribute('aria-selected', 'true');
  // ↓ from the tabs to the keys, ←→ along the lanes, ↓ to the second key and the buttons, then the row of the play keys
  await page.getByTestId('keys-mode-4K').focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('key-4K-0')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('key-4K-2')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('key2-4K-2')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('keys-run-4K')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(page.getByTestId('key2-4K-2')).toBeFocused();
  // ↑ past the keys is the picked mode's tab again, and ↓ from it the lane the cursor was on
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(page.getByTestId('keys-mode-4K')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('key-4K-2')).toBeFocused();
  // every key of the row the cursor is in stays readable, not the one under the cursor alone
  await expect.poll(() => unreadable(page, '[data-testid="keys-4K"] .key-cap')).toEqual([]);
  // under the mode's buttons is the row of the play keys, whichever mode is picked: opened, ↓ goes to the first of them
  await page.getByTestId('keys-run-4K').focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('more-play-keys')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('play-keys')).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('[data-testid^="play-key-"]:focus')).toHaveCount(1);
  await page.getByTestId('key-4K-2').focus();
  await page.keyboard.press('ArrowDown');
  // Enter binds the key: the hints say what the next key does, Esc stops it and stays in the settings
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('key-4K-2')).toHaveText('…');
  await expect(hints).toContainText('이 레인에 지정');
  await expect(hints).toContainText('취소');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('key-4K-2')).toHaveText('J');
  await expect(hints).toContainText('바꾸기');
  await expect(page.getByTestId('settings-screen')).toBeVisible();
  expect(errors).toEqual([]);
});

test('Q / E keep the help on the row the focus lands on; the settings open again on the tab they were left on', async ({ page }) => {
  const errors = trackErrors(page);
  await openSettings(page);
  await settingsTab(page, 'sync');
  // its tools open with Enter
  await expect(page.locator('.hintbar')).toContainText('열기');
  await page.getByTestId('opt-input-offset').focus();
  const help = page.getByTestId('settings-help');
  await expect(help).toContainText('FAST나 SLOW가 한쪽으로 몰릴 때');
  // 플레이 and 싱크 both start on a row of the same kind: the help is the new row's, not empty
  await page.keyboard.press('KeyQ');
  await expect(page.getByTestId('opt-hi-speed')).toBeFocused();
  await expect(help).toContainText('노트가 내려오는 빠르기');
  await page.keyboard.press('KeyE');
  await expect(page.getByTestId('opt-input-offset')).toBeFocused();
  await expect(help).toContainText('FAST나 SLOW가 한쪽으로 몰릴 때');
  // 화면·연출 starts on 화면 모드 (Q / E still change the tab: the focus is in no text field)
  await settingsTab(page, 'fx');
  await page.keyboard.press('KeyQ');
  await page.keyboard.press('KeyE');
  await expect(page.getByTestId('opt-display-mode')).toBeFocused();
  await expect(help).toContainText('전체 화면');
  // left and opened again: on that tab, its first row
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('song-list')).toBeVisible();
  await page.keyboard.press('F10');
  await expect(page.getByTestId('settings-tab-fx')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('opt-display-mode')).toBeFocused();
  expect(errors).toEqual([]);
});

test('the rows few change are behind one that names them: → or Enter opens it, ← closes it, and it counts what was changed inside', async ({ page }) => {
  const errors = trackErrors(page);
  await openSettings(page);
  const fold = page.getByTestId('more-play');
  const scroll = page.getByTestId('opt-scroll');
  await expect(fold).toContainText('커버 사용 · 보이는 시간 유지 · 스크롤 · 자동 일시정지');
  await expect(fold).not.toContainText('바꿈');
  await expect(scroll).toHaveCount(0);
  await fold.focus();
  await expect(page.getByTestId('settings-help')).toContainText('→로 펼치고 ←로 접습니다');
  await page.keyboard.press('ArrowRight');
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
  // ↓ goes into it: the rows are the settings' as any
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('opt-covers-on')).toBeFocused();
  await scroll.focus();
  await page.keyboard.press('ArrowRight');
  await expect(scroll).toHaveAttribute('data-value', 'beat');
  await fold.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(scroll).toHaveCount(0);
  await expect(fold).toContainText('1개 바꿈');
  await page.keyboard.press('Enter');
  await expect(scroll).toHaveAttribute('data-value', 'beat');
  await page.keyboard.press('Enter');
  await expect(scroll).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('플레이 연출 on 집중: the rows it plays with a value of its own say which, their own value kept', async ({ page }) => {
  const errors = trackErrors(page);
  await openSettings(page);
  await settingsTab(page, 'fx');
  const bright = page.getByTestId('opt-bg-brightness');
  const own = await bright.getAttribute('data-value');
  await expect(bright).not.toContainText('집중에서는');
  await chooseSetting(page, 'opt-presentation', 'focus');
  await expect(bright).toContainText('집중에서는');
  await expect(bright).toHaveAttribute('data-value', own!);
  await chooseSetting(page, 'opt-presentation', 'concert');
  await expect(bright).not.toContainText('집중에서는');
  expect(errors).toEqual([]);
});

test('화면 모드 puts the page in full screen with Esc kept for the game, and back; full screen left the setting follows', async ({ page }) => {
  const errors = trackErrors(page);
  await openSettings(page);
  await settingsTab(page, 'fx');
  const row = page.getByTestId('opt-display-mode');
  await row.focus();
  await page.keyboard.press('ArrowRight');
  await expect(row).toHaveAttribute('data-value', 'fullscreen');
  await expect.poll(() => page.evaluate(() => document.fullscreenElement === document.documentElement)).toBe(true);
  expect((await stored(page)).displayMode).toBe('fullscreen');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBeNull();
  expect((await stored(page)).displayMode).toBe('window');
  // in full screen again, left another way (as a held Esc does): the setting says 창
  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => page.evaluate(() => document.fullscreenElement === document.documentElement)).toBe(true);
  await page.evaluate(() => document.exitFullscreen());
  await expect(row).toHaveAttribute('data-value', 'window');
  expect(errors).toEqual([]);
});

test('a number setting is typed in (in the unit its row shows) and its gauge follows the pointer', async ({ page }) => {
  const errors = trackErrors(page);
  await startWith(page, { lastKeyMode: '5K' });
  await openSettings(page);
  await settingsTab(page, 'sound');
  const music = page.getByTestId('opt-music-volume');
  const field = page.getByTestId('opt-music-volume-entry');
  const text = page.getByTestId('opt-music-volume-text');
  await music.focus();
  // a digit opens the field with it; Enter sets it: 45 on a row of percents is 45 %
  await page.keyboard.press('4');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('4');
  await page.keyboard.type('5');
  await page.keyboard.press('Enter');
  await expect(field).toHaveCount(0);
  await expect(music).toBeFocused();
  await expect(music).toHaveAttribute('data-value', '0.45');
  await expect(text).toHaveText('45%');
  await expect.poll(async () => (await stored(page)).musicVolume).toBe(0.45);
  // Enter opens it with the value; Esc gives it up and leaves the settings open
  await page.keyboard.press('Enter');
  await expect(field).toHaveValue('45');
  await page.keyboard.type('80');
  await page.keyboard.press('Escape');
  await expect(field).toHaveCount(0);
  await expect(page.getByTestId('settings-screen')).toBeVisible();
  await expect(music).toHaveAttribute('data-value', '0.45');
  // a click on the value opens it too; leaving the field sets it, past the end at the end
  await text.click();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('45');
  await page.keyboard.type('250');
  await page.getByTestId('opt-sfx-volume').focus();
  await expect(music).toHaveAttribute('data-value', '1');
  // what is no number changes nothing
  await music.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.type('abc');
  await page.keyboard.press('Enter');
  await expect(music).toHaveAttribute('data-value', '1');
  // the gauge: pressed at its quarter, then dragged off its left end
  const gauge = page.getByTestId('opt-music-volume-gauge');
  await page.getByTestId('opt-sfx-volume').focus();
  await music.hover();
  await expect(gauge).toBeVisible();
  const box = (await gauge.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.25, box.y + box.height / 2);
  await page.mouse.down();
  await expect(music).toHaveAttribute('data-value', '0.25');
  await expect(music).toBeFocused();
  await page.mouse.move(box.x - 40, box.y + box.height / 2, { steps: 4 });
  await expect(music).toHaveAttribute('data-value', '0');
  await page.mouse.up();
  await page.mouse.move(box.x + box.width, box.y + box.height / 2);
  await expect(music).toHaveAttribute('data-value', '0');
  // a signed number: the minus opens the field
  await settingsTab(page, 'sync');
  const offset = page.getByTestId('opt-input-offset');
  await offset.focus();
  await page.keyboard.type('-12');
  await page.keyboard.press('Enter');
  await expect(offset).toHaveAttribute('data-value', '-12');
  await expect(page.getByTestId('opt-input-offset-text')).toHaveText('-12ms');
  expect(errors).toEqual([]);
});

test('the play options’ note speed is typed in too, its Enter the field’s (not the play’s)', async ({ page }) => {
  const errors = trackErrors(page);
  await startWith(page, { lastKeyMode: '5K', hiSpeed: 2 });
  await page.goto('/');
  const songs = (await (await page.request.get('/api/songs')).json()).songs as unknown[];
  if (songs.length === 0) expect((await page.request.post('/api/songs/demo', { data: { bpm: 127, bars: 8, seed: 3 } })).ok()).toBe(true);
  await page.reload();
  await expect(page.getByTestId('song-item').first()).toBeVisible();
  await playOptions(page);
  const speed = page.getByTestId('quick-speed');
  await speed.focus();
  await page.keyboard.type('3.25');
  await expect(page.getByTestId('quick-speed-entry')).toHaveValue('3.25');
  await page.keyboard.press('Enter');
  await expect(speed).toHaveAttribute('data-value', '3.25');
  await expect(speed).toBeFocused();
  await expect(page.getByTestId('play-options')).toBeVisible();
  await expect(page.getByTestId('play-screen')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('음소거: a button left of Esc 메뉴 (and M) mutes every sound, kept over a reload, and the sound tab has it too', async ({ page }) => {
  const errors = trackErrors(page);
  await startWith(page, { lastKeyMode: '5K' });
  await page.goto('/');
  const mute = page.getByTestId('hint-mute');
  const menu = page.getByTestId('hint-menu');
  await expect(mute).toBeVisible();
  await expect(mute).toHaveText(/음소거/);
  await expect(mute).toHaveAttribute('aria-pressed', 'false');
  // left of Esc 메뉴, on its line
  const [m, e] = [(await mute.boundingBox())!, (await menu.boundingBox())!];
  expect(m.x + m.width).toBeLessThanOrEqual(e.x + 1);
  expect(Math.abs(m.y + m.height / 2 - (e.y + e.height / 2))).toBeLessThan(4);
  await mute.click();
  await expect(mute).toHaveAttribute('aria-pressed', 'true');
  await expect(mute).toHaveText(/음소거 해제/);
  await expect.poll(async () => (await stored(page)).muted).toBe(true);
  await page.reload();
  await expect(page.getByTestId('hint-mute')).toHaveAttribute('aria-pressed', 'true');
  // M turns it back on (the volumes as they were)
  await page.keyboard.press('KeyM');
  await expect(page.getByTestId('hint-mute')).toHaveAttribute('aria-pressed', 'false');
  const saved = await stored(page);
  expect(saved.muted).toBe(false);
  expect(saved.musicVolume).toBe(0.9);
  // the sound tab's row is the same setting
  await page.getByTestId('open-settings').click();
  await settingsTab(page, 'sound');
  const row = page.getByTestId('opt-muted');
  await expect(row).toHaveAttribute('data-value', 'false');
  await page.getByTestId('opt-muted-flip').click();
  await expect(row).toHaveAttribute('data-value', 'true');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('hint-mute')).toHaveAttribute('aria-pressed', 'true');
  expect(errors).toEqual([]);
});
