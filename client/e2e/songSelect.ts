import { expect, type Page } from '@playwright/test';

/**
 * A library of songs that failed to analyse (the list and the controls, with nothing to play), or
 * of `ready` ones that only the routes of a test answer for.
 */
export function fakeSongs(n: number, status: 'error' | 'ready' = 'error') {
  return Array.from({ length: n }, (_, i) => ({
    id: (0xa000 + i).toString(16).padStart(16, '0'),
    title: `Fake Song ${String(i + 1).padStart(2, '0')}`,
    artist: 'E2E',
    album: '',
    audioHash: `fake${i}`,
    durationMs: 60_000,
    hasCover: false,
    status,
    progress: status === 'ready' ? 1 : 0,
    progressLabel: '',
    error: status === 'error' ? 'e2e' : null,
    bpm: null,
    bpmMin: null,
    bpmMax: null,
    previewMs: null,
    overrides: {},
    createdAt: i,
    analyzedAt: null,
    analyzer: {},
    hasBga: false,
    bgaOffsetMs: 0,
    bgaYoutube: null,
    sections: null,
    records: [] as Record<string, unknown>[],
  }));
}

/**
 * Puts the cursor on the song of that title (its whole title) and the focus on its row, wherever it
 * is in the library: the wheel draws only the rows around the cursor, and a click on the row under
 * the cursor plays it, so a song is found through the search, which is cleared again.
 */
export async function pickSong(page: Page, title: string) {
  const search = page.getByTestId('song-search');
  const picked = page.locator('.song-item.active .song-title');
  await search.fill(title);
  await expect(picked).toHaveText(title);
  // the search over, the cursor stays on the song it found; Enter leaves the search for its row
  await search.fill('');
  await search.press('Enter');
  await expect(picked).toHaveText(title);
  await expect(page.locator('.song-item.active')).toBeFocused();
}

/** Opens the song select's play options (Space): the rows of the next play, in the song's place. */
export async function playOptions(page: Page) {
  const panel = page.getByTestId('play-options');
  if (!(await panel.isVisible())) await page.getByTestId('hint-options').click();
  await expect(panel).toBeVisible();
}

/** Plays the chart chosen: the Enter plate at the end of the key hints (as Enter does). */
export async function play(page: Page) {
  await page.getByTestId('hint-enter').click();
}

/** Plays the chart chosen on autoplay (Shift+Enter, as the menu's 오토 플레이로 보기 does): nothing is recorded. */
export async function autoplay(page: Page) {
  await page.keyboard.press('Shift+Enter');
}

/** Presses Esc (a key event on the page) the moment the next play's loading card leaves the page. */
export async function escWhenLoaded(page: Page) {
  await page.evaluate(() => {
    let seen = false;
    const watch = new MutationObserver(() => {
      if (document.querySelector('[data-testid="play-loading"]')) seen = true;
      else if (seen) {
        watch.disconnect();
        document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true, cancelable: true }));
      }
    });
    watch.observe(document.body, { childList: true, subtree: true });
  });
}

export type InfoTab = 'chart' | 'records' | 'manage';

/** Opens the song info (I), on a page of it when one is given: the chart, its records, what is done with the chart and the song. */
export async function songInfo(page: Page, tab?: InfoTab) {
  const panel = page.getByTestId('song-info');
  if (!(await panel.isVisible())) await page.getByTestId('hint-info').click();
  await expect(panel).toBeVisible();
  if (!tab) return;
  await page.getByTestId(`info-tab-${tab}`).click();
  await expect(page.getByTestId(`info-tab-${tab}`)).toHaveAttribute('aria-selected', 'true');
}

const SYNC_TOOLS = {
  'sync-auto': 'settings-sync-auto',
  'sync-play': 'settings-sync-play',
  calibration: 'open-calibration-settings',
  'visual-calibration': 'open-visual-calibration-settings',
} as const;

/**
 * Starts one of the settings' sync tools (싱크): the sync test (on autoplay, by hand) or a step of
 * the calibration. Leaving it comes back to the settings (leaveSettings goes on to the songs).
 */
export async function tool(page: Page, name: keyof typeof SYNC_TOOLS) {
  await openSettings(page, 'sync');
  await page.getByTestId(SYNC_TOOLS[name]).click();
}

/** Opens one of the song select's sheets from the list: the menu (Esc), or what the menu and a key open (+ adds a song, C the cover, V the background video). */
export async function openSheet(page: Page, sheet: 'menu' | 'add' | 'cover' | 'video' | 'filter') {
  const box = page.getByTestId(`sheet-${sheet}`);
  if (await box.isVisible()) return;
  if (sheet === 'cover') await page.getByTestId('open-cover').click();
  else if (sheet === 'video') await page.getByTestId('open-video').click();
  else {
    await page.getByTestId('hint-menu').click();
    if (sheet !== 'menu') await page.getByTestId(`menu-${sheet}`).click();
  }
  await expect(box).toBeVisible();
}

/**
 * Adds a song from the 곡 추가 sheet (demo-button, upload-button, import-button …). The demo takes
 * a few seconds to make: this waits until it is made and chosen, as the song chosen before stays
 * until then (and its chart comes by itself).
 */
export async function addFromMenu(page: Page, testId: 'demo-button' | 'upload-button' | 'import-button' | 'import-folder-button') {
  await openSheet(page, 'add');
  const demo = testId === 'demo-button' ? page.waitForResponse((r) => r.url().endsWith('/api/songs/demo'), { timeout: 60_000 }) : null;
  await page.getByTestId(testId).click();
  if (!demo) return;
  await demo;
  await expect(page.getByTestId('busy')).toHaveCount(0, { timeout: 30_000 });
}

export type SettingsTab = 'play' | 'sync' | 'gear' | 'fx' | 'sound' | 'keys' | 'mapper';

/** Opens a tab of the settings (the settings are open). */
export async function settingsTab(page: Page, tab: SettingsTab) {
  await page.getByTestId(`settings-tab-${tab}`).click();
  await expect(page.getByTestId(`settings-tab-${tab}`)).toHaveAttribute('aria-selected', 'true');
}

/** Opens the settings from the song select (unless they are open), on a tab when one is given. */
export async function openSettings(page: Page, tab?: SettingsTab) {
  const screen = page.getByTestId('settings-screen');
  if (!(await screen.isVisible())) await page.getByTestId('open-settings').click();
  await expect(screen).toBeVisible();
  if (tab) await settingsTab(page, tab);
}

/** The settings' 조작 tab with a device's controls: the keyboard's keys, or a pad's lanes and buttons. */
export async function bindDevice(page: Page, device: 'keyboard' | 'pad') {
  await openSettings(page, 'keys');
  await page.getByTestId(`bind-device-${device}`).click();
  await expect(page.getByTestId(`bind-device-${device}`)).toHaveAttribute('aria-selected', 'true');
}

/** Leaves the settings for the song select (Esc). */
export async function leaveSettings(page: Page) {
  await expect(page.getByTestId('settings-screen')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('song-list')).toBeVisible();
}

/** Leaves the play of a sync test for the song select: the pause menu (Esc while it loads has none), the settings it came from, and out of them. */
export async function leaveSyncTest(page: Page) {
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 60_000 });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('pause-menu')).toBeVisible();
  await page.keyboard.press('KeyQ');
  await leaveSettings(page);
}

/** Opens a fold of the settings or of the song info (더 보기, 글자와 표시, 자세히 …) unless it is open. */
export async function openFold(page: Page, testId: string) {
  const fold = page.getByTestId(testId);
  if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
}

/** The settings' rows by their tab and by the fold they are in (null: in sight). */
const PLACES: [SettingsTab, string | null, string[]][] = [
  ['play', null, ['opt-hi-speed', 'opt-sudden', 'opt-hidden', 'opt-lift', 'opt-gauge', 'opt-pacemaker', 'reset-all']],
  ['play', 'more-play', ['opt-covers-on', 'opt-keep-green', 'opt-scroll', 'opt-pause-on-blur']],
  ['sync', null, ['opt-input-offset', 'opt-visual-offset', ...Object.values(SYNC_TOOLS)]],
  ['gear', null, ['opt-deck-style', 'opt-note-style', 'opt-side-style', 'opt-hit-style', 'opt-camera', 'opt-lane-width']],
  ['gear', 'more-colors', ['opt-color-preset', 'opt-color-mode', 'opt-color-hue', 'opt-color-saturation', 'opt-color-value', 'color-hex', 'color-picker', 'color-preset-new', 'color-preset-name', 'color-preset-delete']],
  ['gear', 'more-marks', ['opt-hit-effect', 'opt-key-beam', 'opt-hud-type', 'opt-judge-position', 'opt-judge-opacity', 'opt-error-ms', 'opt-error-bar', 'opt-judge-counter', 'bar-lines']],
  ['gear', 'more-assets', ['open-skins-folder', 'reload-skins', 'prompt-language', 'copy-prompt-panel', 'save-template-panel', 'save-template-note']],
  ['fx', null, ['opt-display-mode', 'opt-presentation', 'opt-stage-backdrop', 'opt-bg-brightness', 'opt-fx-quality', 'opt-reduced-flash']],
  ['fx', 'more-fx', ['opt-stage-fx', 'camera-fx', 'opt-bga', 'opt-bga-quality', 'opt-graphics-mode']],
  ['sound', null, ['opt-muted', 'opt-music-volume', 'opt-sfx-volume', 'opt-ui-sound', 'opt-hit-sound', 'keysound-toggle']],
  ['sound', 'more-sound', ['opt-hit-sound-pack', 'opt-stem-attack', 'opt-announcer-voice', 'opt-fx-sound', 'opt-audio-output']],
  ['mapper', null, ['mapper-model', 'mapper-stars', 'mapper-holds']],
  ['mapper', 'more-mapper', ['mapper-precision', 'mapper-temperature', 'mapper-accelerate', 'mapper-pattern-weights', 'mapper-audio-follow', 'mapper-hitsounds', 'mapper-lookback', 'mapper-lookahead', 'mapper-parallel']],
];

/** A row of the settings, its tab and fold opened unless it is on the page already (as the play options' rows are). */
export async function settingsRow(page: Page, testId: string) {
  const row = page.getByTestId(testId);
  const place = PLACES.find(([, , rows]) => rows.includes(testId));
  if (place && (await row.count()) === 0 && (await page.getByTestId('settings-screen').isVisible())) {
    const [tab, fold] = place;
    await settingsTab(page, tab);
    if (fold) await openFold(page, fold);
  }
  return row;
}

/** Steps a settings row with → until it holds `value`. */
export async function chooseSetting(page: Page, testId: string, value: string) {
  const row = await settingsRow(page, testId);
  await row.focus();
  for (let i = 0; i < 24 && (await row.getAttribute('data-value')) !== value; i++) await page.keyboard.press('ArrowRight');
  await expect(row).toHaveAttribute('data-value', value);
}
