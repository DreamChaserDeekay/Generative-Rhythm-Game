import { expect, test } from '@playwright/test';
import { autoplay } from './songSelect';
import { pickStageSong, serveStageCharts, stageSong } from './stageSong';

// W3C WCAG 2.3.1 diagnostic on the *composited browser image* (WebGL + HDR bloom + DOM HUD) at 60 Hz:
// tracks per-pixel opposing luminance transitions (>= 0.1, min < 0.8) and CIE 1976 u'v' saturated-red
// transitions (> 0.04) with 3-frame concurrency and 10-degree window hysteresis (<= 6 transitions = 3 flashes/s).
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
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });
  const canvas = page.locator('.play-canvas');
  await expect(canvas).toHaveAttribute('data-stage-picture', 'jacket', { timeout: 45_000 });
  await expect(canvas).toHaveAttribute('data-stage-scene', /.+/, { timeout: 45_000 });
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
    const n = w * h;
    const refY = new Float32Array(n), dirY = new Int8Array(n), lastY = new Int32Array(n).fill(-1000);
    const refU = new Float32Array(n), refV = new Float32Array(n), refRed = new Uint8Array(n), lastRed = new Int32Array(n).fill(-1000);
    const stride = w + 1;
    const integral = new Int32Array(stride * (h + 1)), reds = integral.slice();
    const above = [new Uint8Array(4096), new Uint8Array(4096)];
    const counters = [new Int32Array(4096), new Int32Array(4096)];
    const history = [new Uint8Array(4096 * 60), new Uint8Array(4096 * 60)];
    const maximum = [0, 0], area = [0, 0];
    const thr = Math.round(170 * 128 * 0.25);
    // Linear sRGB opposing transitions and CIE 1976 u'v' saturated red transitions per W3C WCAG 2.3.1.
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
          const r = lut[px[4*i]], green = lut[px[4*i+1]], b = lut[px[4*i+2]];
          const X = 0.4124564*r + 0.3575761*green + 0.1804375*b;
          const Y = 0.2126729*r + 0.7151522*green + 0.072175*b;
          const Z = 0.0193339*r + 0.119192*green + 0.9503041*b;
          const d = X + 15*Y + 3*Z;
          const cu = d ? 4*X/d : 0, cv = d ? 9*Y/d : 0;
          const sat = r > 0 && r >= 0.8 * (r + green + b);
          if (frame === 0) {
            refY[i] = Y; dirY[i] = 0;
            refU[i] = cu; refV[i] = cv; refRed[i] = Number(sat);
          } else {
            if (dirY[i] >= 0) {
              if (Y > refY[i]) refY[i] = Y;
              else if (refY[i] - Y >= 0.1 && Y < 0.8) { dirY[i] = -1; refY[i] = Y; lastY[i] = frame; }
            }
            if (dirY[i] < 0 && lastY[i] !== frame) {
              if (Y < refY[i]) refY[i] = Y;
              else if (Y - refY[i] >= 0.1 && refY[i] < 0.8) { dirY[i] = 1; refY[i] = Y; lastY[i] = frame; }
            }
            if ((sat || refRed[i]) && (cu - refU[i]) ** 2 + (cv - refV[i]) ** 2 > 0.04) {
              lastRed[i] = frame; refU[i] = cu; refV[i] = cv; refRed[i] = Number(sat);
            } else if (!sat && !refRed[i]) {
              refU[i] = cu; refV[i] = cv;
            }
            if (frame - lastY[i] <= 2) count++;
            if (frame - lastRed[i] <= 2) redCount++;
          }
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
          let hit = 0;
          if (changed >= thr && !above[kind][index]) {
            above[kind][index] = 1;
            hit = 1;
          } else if (changed < thr * 0.5) {
            above[kind][index] = 0;
          }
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
