import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { handedOver, watchHandedOver, type Handed } from '../e2e/handedOver';
import { autoplay } from '../e2e/songSelect';
import { pickStageSong, serveStageCharts, songTime, stageSong, watchSources, type StageSong } from '../e2e/stageSong';
import { sectionLabel } from '../src/ui/sections';

/**
 * How smoothly a play runs on this PC's own graphics card (npm run perf, see perf.config.ts): the tests' song on
 * autoplay, too low to be heard, twice in one browser. The first play has no program kept from an earlier one (as after an update
 * of the app or the driver) and goes on through the first chorus, where the stage has the most to draw; the second
 * has them, and is measured through the first notes. Told of each: how long it loaded, how its frames came in each
 * section, every frame that came late, what was still handed to the graphics card while the song ran (the game's
 * own, and the programs the browser puts the page together with), and the sound's delay. All of it is kept in
 * test-results/perf as well (an E2E run empties that folder).
 *
 *   GRG_PERF_PLAY="8K MASTER"            the key mode and the tier (6K+FX ELITE)
 *   GRG_PERF_SETTINGS='{"fxQuality":"medium"}'   settings other than the defaults
 *   GRG_PERF_SECONDS=20                  how far into the song the first play is measured
 *   GRG_PERF_UNCAPPED=1                  not held to 60 frames a second (perf.config.ts)
 */
const [KEY_MODE, TIER] = (process.env.GRG_PERF_PLAY ?? '6K+FX ELITE').split(' ');
const SETTINGS = JSON.parse(process.env.GRG_PERF_SETTINGS ?? '{}') as Record<string, unknown>;
/** A frame that came later than this is seen as a stop: a 60 Hz screen went without two or more (one missed comes in 33 ms, give or take a few). */
const LATE_MS = 42;
/** How far into the song the second play is measured: its first notes, hits and long notes. */
const AGAIN_MS = 10_000;
/** The sound's clock falling behind the page's by more than this from one second to the next, for good, is sound that was lost. */
const LOST_MS = 2;
/**
 * Exercise the normal output route at very low volume. Test the silent
 * clock route separately with GRG_PERF_SETTINGS='{"muted":true}' for >30s.
 */
const VOLUME = 0.0001;

/** One of the browser's own events, as it traces itself: its time and length in microseconds of a clock of its own. */
interface Traced {
  name: string;
  ts: number;
  dur?: number;
}

interface Recorded {
  /** When the loading card came and went. */
  loading: [number, number];
  /** Each frame: its time, and how long the page worked on it. */
  frames: [number, number][];
  /** Page, render clock, reported output latency and render lead over the timestamped output (ms). */
  sound: [number, number, number, number | null][];
  device?: { sampleRate: number; baseMs: number; underruns: number | null };
  /** The backdrop's size, whenever it changed. */
  backdrop: [number, string][];
}

/** Records every frame of the page from its load on. */
async function record(page: Page): Promise<void> {
  await watchSources(page);
  await page.addInitScript(() => {
    const recorded: Recorded = { loading: [-1, -1], frames: [], sound: [], backdrop: [] };
    const w = window as unknown as { __recorded: Recorded; __starts: { length: number; ctx: AudioContext }[] };
    w.__recorded = recorded;
    let ctx: AudioContext | undefined;
    let seen = 0;
    let initialUnderruns: number | undefined;
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (draw) =>
      raf((at) => {
        const from = performance.now();
        draw(at);
        const worked = performance.now() - from;
        const last = recorded.frames[recorded.frames.length - 1];
        if (last && last[0] === at) {
          last[1] += worked;
          return;
        }
        recorded.frames.push([at, worked]);
        while (seen < w.__starts.length) {
          const start = w.__starts[seen++];
          if (start.length > 5) ctx = start.ctx;
        }
        if (ctx && recorded.loading[1] > 0 && ctx.state === 'running') {
          const ts = ctx.getOutputTimestamp();
          const render = ctx.currentTime * 1000;
          const now = performance.now();
          const lead = ts.contextTime && ts.performanceTime ? render - ts.contextTime * 1000 - (now - ts.performanceTime) : null;
          recorded.sound.push([now, render, ctx.outputLatency * 1000, lead]);
          // the browser's own count of the times the sound was not ready when the device asked for it (perf.config.ts switches it on; later versions name it otherwise)
          const told = ctx as AudioContext & { playoutStats?: { fallbackFramesEvents: number }; playbackStats?: { underrunEvents: number } };
          const count = told.playoutStats?.fallbackFramesEvents ?? told.playbackStats?.underrunEvents;
          if (!recorded.device) {
            initialUnderruns = count;
            recorded.device = { sampleRate: ctx.sampleRate, baseMs: ctx.baseLatency * 1000, underruns: null };
          }
          if (count !== undefined && initialUnderruns !== undefined) recorded.device.underruns = count - initialUnderruns;
        }
        const px = document.querySelector<HTMLElement>('.play-canvas')?.dataset.backdropPx ?? '-';
        if (px !== recorded.backdrop[recorded.backdrop.length - 1]?.[1]) recorded.backdrop.push([at, px]);
      });
  });
}

/** Plays the chart chosen until the song heard is `untilMs` in, and leaves the play again: what was recorded of it. */
async function play(page: Page, untilMs: number) {
  const before = await handedOver(page);
  // the programs the browser builds are told only by its own trace (of nothing else, so that it takes no time); a mark ties its clock to the page's
  const browser = page.context().browser()!;
  await browser.startTracing(page, { categories: ['disabled-by-default-skia.shaders', 'blink.user_timing'] });
  const marked = await page.evaluate(() => performance.mark('perf').startTime);
  await page.evaluate(() => {
    const recorded = (window as unknown as { __recorded: Recorded }).__recorded;
    recorded.frames.length = recorded.sound.length = recorded.backdrop.length = 0;
    delete recorded.device;
    recorded.loading = [-1, -1];
    const watch = new MutationObserver(() => {
      const card = document.querySelector('[data-testid="play-loading"]') !== null;
      if (card && recorded.loading[0] < 0) recorded.loading[0] = performance.now();
      if (card || recorded.loading[0] < 0) return;
      recorded.loading[1] = performance.now();
      watch.disconnect();
    });
    watch.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-testid'] });
  });
  await autoplay(page);
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await page.waitForFunction(() => (window as unknown as { __recorded: Recorded }).__recorded.loading[1] > 0, null, { timeout: 120_000 });
  // the page's clock as the song was at its beginning
  const zero = await page.evaluate(() => performance.now()) - (await songTime(page));
  await page.waitForTimeout(Math.max(0, zero + untilMs - (await page.evaluate(() => performance.now()))));
  const recorded = await page.evaluate(() => (window as unknown as { __recorded: Recorded }).__recorded);
  const after = await handedOver(page);
  const handed: Handed = {
    built: after.built.slice(before.built.length),
    drawn: after.drawn.slice(before.drawn.length),
    pictures: after.pictures.slice(before.pictures.length),
  };
  const canvas = await page.locator('.play-canvas').evaluate((c) => ({ ...(c as HTMLElement).dataset }));
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('pause-menu')).toBeVisible();
  await page.keyboard.press('KeyQ');
  await expect(page.getByTestId('play-screen')).toHaveCount(0);
  await expect(page.locator('.song-item.active')).toBeVisible();
  const { traceEvents } = JSON.parse(String(await browser.stopTracing())) as { traceEvents: Traced[] };
  const mark = traceEvents.find((e) => e.name === 'perf')!.ts;
  const built = traceEvents.filter((e) => e.name === 'cache_miss').map((e) => ({ t: marked + (e.ts - mark) / 1000, ms: (e.dur ?? 0) / 1000 }));
  return { recorded, zero, untilMs, handed, canvas, browser: built.filter(({ t }) => t >= recorded.loading[1] && t < zero + untilMs) };
}

const at = (sorted: number[], share: number) => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? NaN;
const tenth = (n: number) => Math.round(n * 10) / 10;
const ascending = (a: number[]) => [...a].sort((x, y) => x - y);

/** The song's sections as the chart has them, on the song's clock (ms), what comes before the first one too. */
function sectionsOf(song: StageSong): { name: string; from: number; to: number }[] {
  const { offsetMs, tempoMap } = song.analysis.timing;
  const ms = (beat: number) => offsetMs + (beat * 60_000) / tempoMap[0].bpm;
  const sections = song.analysis.sections.map((s) => ({ name: sectionLabel(s.label), from: ms(s.startBeat), to: ms(s.endBeat) }));
  return [{ name: '시작 전', from: -Infinity, to: sections[0]?.from ?? 0 }, ...sections];
}

function told(song: StageSong, { recorded, zero, untilMs, handed, canvas, browser }: Awaited<ReturnType<typeof play>>) {
  const { frames, sound, backdrop, loading } = recorded;
  expect(sound.length, 'running audio frames').toBeGreaterThan(1);
  const leads = ascending(sound.flatMap(([, , , lead]) => lead === null ? [] : [lead]));
  const last = sound[sound.length - 1];
  const driftMs = tenth(last[0] - sound[0][0] - (last[1] - sound[0][1]));
  const songAt = (ms: number) => tenth((ms - zero) / 1000);
  // (from the second frame after the loading card on: the gap to the one before is the play's own)
  const from = frames.findIndex(([t]) => t >= loading[1]) + 1;
  const gaps = frames.slice(from).map(([t, worked], i) => ({ t, gap: t - frames[from + i - 1][0], worked }));
  const sections = sectionsOf(song)
    .filter((s) => s.from < untilMs)
    .map((s) => {
      const own = gaps.filter(({ t }) => t - zero >= s.from && t - zero < Math.min(s.to, untilMs));
      const [gap, worked] = [ascending(own.map((g) => g.gap)), ascending(own.map((g) => g.worked))];
      const sizes = backdrop.filter(([t], i) => t - zero < s.to && (backdrop[i + 1]?.[0] ?? Infinity) - zero > s.from).map(([, px]) => px);
      return {
        구간: s.name,
        fps: tenth((1000 * gap.length) / gap.reduce((sum, g) => sum + g, 0)),
        'p99 ms': tenth(at(gap, 0.99)),
        '최대 ms': tenth(gap[gap.length - 1]),
        [`${LATE_MS}ms 초과`]: gap.filter((g) => g > LATE_MS).length,
        '처리 p50 ms': tenth(at(worked, 0.5)),
        '처리 p99 ms': tenth(at(worked, 0.99)),
        배경: sizes.join(' → '),
      };
    });
  // the least the sound's clock is behind the page's from each second on: it goes up where sound was lost, for good
  const behind = new Map<number, number>();
  for (const [t, heard] of sound) {
    if (t < loading[1]) continue;
    const second = Math.floor(t / 1000);
    behind.set(second, Math.min(behind.get(second) ?? Infinity, t - heard));
  }
  const least = [...behind];
  for (let i = least.length - 2; i >= 0; i--) least[i][1] = Math.min(least[i][1], least[i + 1][1]);
  const lost = least.slice(1).map(([second, ms], i) => ({ songS: songAt(second * 1000), ms: tenth(ms - least[i][1]) })).filter(({ ms }) => ms > LOST_MS);
  return {
    loadMs: Math.round(loading[1] - loading[0]),
    prepared: canvas.prepared ?? '',
    quality: canvas.fxQuality ?? '',
    sections,
    late: gaps.filter(({ gap }) => gap > LATE_MS).map(({ t, gap }) => ({ songS: songAt(t), ms: Math.round(gap) })),
    handed,
    browser: browser.map(({ t, ms }) => ({ songS: songAt(t), ms: tenth(ms) })),
    sound: {
      delayMs: tenth(at(ascending(sound.map(([, , delay]) => delay)), 0.5)), lost,
      ...recorded.device, driftMs, measuredMs: tenth(last[0] - sound[0][0]),
      leadMs: leads.length ? tenth(at(leads, 0.5)) : null,
    },
  };
}

function print(name: string, t: ReturnType<typeof told>): void {
  const kinds = (names: string[]) => [...new Set(names.map((n) => n.split('/').pop()))].join(', ');
  const { built, drawn, pictures } = t.handed;
  console.log(`\n${name}: 로딩 ${tenth(t.loadMs / 1000)}초${t.prepared ? ` (${t.prepared})` : ''}, 화질 ${t.quality}`);
  console.table(t.sections);
  console.log(`  멈춤(${LATE_MS}ms 넘는 프레임): ${t.late.length === 0 ? '없음' : t.late.map((l) => `${l.songS}초 ${l.ms}ms`).join(', ')}`);
  console.log(
    `  노래 중에 그래픽 카드로 넘긴 것: ${built.length + drawn.length + pictures.length === 0 ? '없음' : `만든 셰이더 ${built.length}, 처음 그린 셰이더 ${drawn.length} (${kinds([...built, ...drawn])}), 그림 ${pictures.length} (${kinds(pictures)})`}`,
  );
  console.log(`  그동안 브라우저가 화면을 합치려고 만든 셰이더: ${t.browser.length === 0 ? '없음' : `${t.browser.length} (${t.browser.map((b) => `${b.songS}초 ${b.ms}ms`).join(', ')})`}`);
  const { delayMs, lost } = t.sound;
  console.log(`  오디오 시계: ${t.sound.sampleRate}Hz, 버퍼 ${tenth(t.sound.baseMs ?? 0)}ms, 출력 시각과 차이 ${t.sound.leadMs ?? '—'}ms, ${t.sound.measuredMs}ms 동안 누적 밀림 ${t.sound.driftMs}ms, 장치 언더런 ${t.sound.underruns ?? '미지원'}`);
  console.log(`  소리: 출력 지연 ${delayMs}ms, 끊김 ${lost.length === 0 ? '없음' : `모두 ${tenth(lost.reduce((sum, l) => sum + l.ms, 0))}ms (${lost.map((l) => `${l.songS}초 ${l.ms}ms`).join(', ')})`}`);
}

test('how a play runs on this PC', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await record(page);
  await watchHandedOver(page);
  const song = await stageSong(page);
  await serveStageCharts(page, song);
  await page.addInitScript((s) => localStorage.setItem('grg.settings.v1', JSON.stringify(s)), { lastKeyMode: KEY_MODE, lastDifficulty: TIER, musicVolume: VOLUME, sfxVolume: VOLUME, ...SETTINGS });
  await pickStageSong(page, KEY_MODE, TIER);
  const gpu = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const names = gl?.getExtension('WEBGL_debug_renderer_info');
    return gl ? String(gl.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : 'none';
  });
  const chorus = sectionsOf(song).find((s) => s.name === sectionLabel('chorus'))?.to ?? 45_000;
  const seconds = Number(process.env.GRG_PERF_SECONDS);
  const first = told(song, await play(page, seconds > 0 ? seconds * 1000 : chorus));
  const again = told(song, await play(page, AGAIN_MS));

  console.log(`\n${KEY_MODE} ${TIER}, ${page.viewportSize()?.width}×${page.viewportSize()?.height}, ${gpu}`);
  if (/swiftshader|basic render|llvmpipe/i.test(gpu)) console.log('그래픽 카드가 아니라 소프트웨어로 그렸으므로 실제 속도가 아닙니다.');
  print('첫 재생(셰이더 캐시 없음)', first);
  print('다시 재생(캐시 있음)', again);
  mkdirSync('test-results/perf', { recursive: true });
  const kept = `test-results/perf/${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  writeFileSync(kept, JSON.stringify({ keyMode: KEY_MODE, tier: TIER, settings: SETTINGS, uncapped: process.env.GRG_PERF_UNCAPPED === '1', mode: process.env.GRG_GRAPHICS_MODE ?? 'default', gpu, first, again }, null, 1));
  console.log(`\n기록: client/${kept}`);
  expect(errors).toEqual([]);
});
