import { expect, test } from '@playwright/test';
import { autoplay } from './songSelect';
import { pickStageSong, serveStageCharts, stageSong } from './stageSong';

// Diagnostic for the *composited browser image* including DOM text. Count even unmatched
// transitions conservatively. Adjacent frames and a sampled spatial grid are not a certification.
test('held inputs, FEVER, chord and DOM HUD on the same 60 Hz song clock', async ({ page, context }) => {
  test.setTimeout(420_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  const song = await stageSong(page);
  const beat = 60_000 / song.analysis.timing.tempoMap[0].bpm;
  const time = (b: number) => song.analysis.timing.offsetMs + b * beat;
  await serveStageCharts(page, song, { noEffects: true, alter(chart) {
    chart.sections = [
      { startBeat: 0, endBeat: 24, label: 'chorus', group: 'A', energy: 0.78, confidence: 1 },
      { startBeat: 24, endBeat: 56, label: 'chorus', group: 'A', energy: 1, confidence: 1 },
    ];
    chart.notes = [];
    for (let i = 0; i < 120; i++) {
      const b = 4 + i / 4;
      if (b === 23) chart.notes.push({ t: time(b), beat: b, lane: 0, type: 'hold', endBeat: 27, endT: time(27) });
      chart.notes.push({ t: time(b), beat: b, lane: 1 + i % 3, type: 'tap' });
      if (i % 4 === 0) chart.notes.push({ t: time(b), beat: b, lane: 1 + (i + 1) % 3, type: 'tap' });
    }
  } });
  const base = new Date('2026-01-05T00:00:00Z');
  await page.clock.install({ time: base });
  await page.addInitScript(() => localStorage.setItem('grg.settings.v1', JSON.stringify({
    lastKeyMode: '4K', lastDifficulty: 'HARD', stageFx: 'high', fxQuality: 'high', fever: 'AUTO',
  })));
  await pickStageSong(page, '4K', 'HARD', '/?forcePostFx=1');
  await page.evaluate(async () => {
    const path = '/src/audio/AudioEngine.ts';
    const { AudioEngine } = await import(/* @vite-ignore */ path);
    AudioEngine.prototype.songTimeAtPerf = () => Number(document.documentElement.dataset.testTime ?? 0);
  });
  await autoplay(page);
  await expect(page.locator('canvas[data-stage-picture="jacket"]')).toBeVisible({ timeout: 45_000 });
  await page.clock.pauseAt(new Date(base.getTime() + 120_000));
  const advance = async (ms: number, dt: number) => {
    await page.evaluate((v) => { document.documentElement.dataset.testTime = String(v); }, ms);
    await page.clock.fastForward(dt);
    await page.evaluate((step) => {
      for (const anim of document.getAnimations()) {
        if (anim.playState !== 'paused') {
          anim.pause();
          anim.currentTime = 0;
        } else anim.currentTime = Number(anim.currentTime) + step;
      }
    }, dt);
  };
  const start = time(23.5);
  for (let ms = 0; ms < start - 100; ms += 100) await advance(ms, 100);
  const judge = await context.newPage();
  await judge.evaluate(() => {
    const canvas = document.createElement('canvas');
    const w = canvas.width = 640, h = canvas.height = 360;
    const g = canvas.getContext('2d', { willReadFrequently: true })!;
    const lut = Array.from({ length: 256 }, (_, i) => i <= 10 ? i / 3294.6 : ((i / 255 + 0.055) / 1.055) ** 2.4);
    const lum = new Float32Array(w * h), u = lum.slice(), v = lum.slice(), red = lum.slice();
    const stride = w + 1;
    const integral = new Int32Array(stride * (h + 1)), reds = integral.slice();
    const counters = [new Int32Array(4096), new Int32Array(4096)];
    const history = [new Uint8Array(4096 * 60), new Uint8Array(4096 * 60)];
    const maximum = [0, 0], area = [0, 0];
    // Linear sRGB and CIE 1976 u'v' as in the W3C three-flashes working definition.
    Object.assign(window, { async measure(data: string, frame: number) {
      const img = new Image();
      img.src = 'data:image/png;base64,' + data;
      await img.decode();
      g.drawImage(img, 0, 0, w, h);
      const px = g.getImageData(0, 0, w, h).data;
      for (let y = 0; y < h; y++) {
        let count = 0, redCount = 0;
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          const r = lut[px[4*i]], b = lut[px[4*i+2]], green = lut[px[4*i+1]];
          const X = 0.4124564*r + 0.3575761*green + 0.1804375*b;
          const Y = 0.2126729*r + 0.7151522*green + 0.072175*b;
          const Z = 0.0193339*r + 0.119192*green + 0.9503041*b;
          const d = X + 15*Y + 3*Z;
          const cu = d ? 4*X/d : 0, cv = d ? 9*Y/d : 0;
          const sat = r > 0 && r >= 0.8 * (r + green + b);
          if (Math.abs(Y - lum[i]) >= 0.1 && Math.min(Y, lum[i]) < 0.8) count++;
          if ((sat || red[i]) && (cu-u[i])**2 + (cv-v[i])**2 > 0.04) redCount++;
          lum[i] = Y; u[i] = cu; v[i] = cv; red[i] = Number(sat);
          const k = (y + 1) * stride + x + 1;
          integral[k] = count + integral[k-stride];
          reds[k] = redCount + reds[k-stride];
        }
      }
      if (frame) [integral, reds].forEach((s, kind) => {
        let index = 0;
        for (let y = 0; y <= h - 128; y += 8) for (let x = 0; x <= w - 170; x += 8) {
          const a = y * stride + x, c = a + 128 * stride;
          const changed = s[c+170] - s[c] - s[a+170] + s[a];
          const pos = (frame % 60) * 4096 + index;
          const hit = Number(changed >= 170 * 128 * 0.25);
          counters[kind][index] += hit - history[kind][pos];
          history[kind][pos] = hit;
          maximum[kind] = Math.max(maximum[kind], counters[kind][index]);
          area[kind] = Math.max(area[kind], changed * 4);
          index++;
        }
      });
      return { maximum, area };
    } });
  });
  const cdp = await context.newCDPSession(page);
  await page.bringToFront();
  let report;
  for (let i = 0; i <= 90; i++) {
    await advance(start + i * 1000 / 60, i === 0 ? 100 : Math.round(i * 1000 / 60) - Math.round((i - 1) * 1000 / 60));
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    report = await judge.evaluate(({ data, i }) =>
      (window as unknown as { measure(data: string, i: number): Promise<{ maximum: number[]; area: number[] }> }).measure(data, i), { data, i });
    if (i === 36) {
      await test.info().attach('composite', { contentType: 'image/png', body: Buffer.from(data, 'base64') });
      expect(await page.locator('.hud-fever.active').count()).toBe(1);
      expect(Number(await page.locator('.hud-combo-num').textContent())).toBeGreaterThan(80);
    }
  }
  await judge.close();
  console.log('Composite peak transitions in 60 frames and pixels [general, red]', report);
  expect(report!.maximum[0]).toBeLessThanOrEqual(6);
  expect(report!.maximum[1]).toBeLessThanOrEqual(6);
});
