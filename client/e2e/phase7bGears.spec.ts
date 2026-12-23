import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { autoplay } from './songSelect';
import { pickStageSong, serveStageCharts, stageSong, watchSources } from './stageSong';

const SHOTS = 'test-results/phase7b-shots';

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    const t = m.text();
    if (m.type() === 'error' || /THREE\.WebGL|Shader Error|GL_INVALID|INVALID_FRAMEBUFFER|WebGL.*error/i.test(t)) {
      errors.push(t);
    }
  });
  return errors;
}

function saveDataUrl(path: string, dataUrl: string): void {
  writeFileSync(path, Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64'));
}

test('Phase 7B GPU probe: all 14 gears render cleanly, sculpted standard panel + 3D keycap lighting + FFT/FEVER deck light lift + 0px judge shift + still freeze', async ({
  page,
}) => {
  test.setTimeout(200_000);
  mkdirSync(SHOTS, { recursive: true });
  const errors = watchErrors(page);
  await page.goto('/');

  const report = await page.evaluate(async () => {
    const { TrackRenderer } = (await import('/src/render/TrackRenderer.ts' as string)) as typeof import('../src/render/TrackRenderer');
    const { ScrollModel } = (await import('/src/engine/scroll.ts' as string)) as typeof import('../src/engine/scroll');
    const { TempoMap } = (await import('/src/engine/tempo.ts' as string)) as typeof import('../src/engine/tempo');
    const { keyModes, cameraConfig } = (await import('/src/engine/config.ts' as string)) as typeof import('../src/engine/config');
    const { BASE_SKIN, laneColorsFor, withParts } = (await import('/src/render/skins.ts' as string)) as typeof import('../src/render/skins');
    const { loadSkinArt } = (await import('/src/render/skinArt.ts' as string)) as typeof import('../src/render/skinArt');
    const { GEAR_STYLES } = (await import('/src/render/deckArt.ts' as string)) as typeof import('../src/render/deckArt');
    type SessionNote = import('../src/engine/session').SessionNote;

    const W = 1280;
    const H = 720;
    const mode4 = keyModes['4K'];
    const cam = cameraConfig.presets[cameraConfig.default];
    const timing = { offsetMs: 0, tempoMap: [{ beat: 0, bpm: 150 }], meter: [{ measure: 0, beatsPerMeasure: 4 }] };
    const tempo = new TempoMap(timing);
    const scroll = new ScrollModel({
      trackLength: cameraConfig.trackLength,
      visibleMs: 1250,
      lift: 0,
      mode: 'time',
      timing,
      rate: 1,
      durationMs: 20_000,
    });
    const barTimes = tempo.barLines(20_000);

    const mk = (index: number, lane: number, t: number, type: 'tap' | 'hold' = 'tap', endT = t): SessionNote => ({
      index,
      lane,
      t,
      type,
      endT,
      ticks: [],
      nextTick: 0,
      headDone: false,
      tailDone: false,
      broken: false,
    });
    const notes: SessionNote[] = [
      mk(0, 0, 5240, 'tap'),
      mk(1, 1, 5240, 'tap'),
      mk(2, 2, 5140, 'hold', 5760),
      mk(3, 3, 5480, 'tap'),
    ];

    const readCanvas = (canvas: HTMLCanvasElement) => {
      const out = document.createElement('canvas');
      out.width = W;
      out.height = H;
      const g = out.getContext('2d')!;
      // on the page's dark, as it is seen: the floor and the deck let what is behind the canvas through
      g.fillStyle = '#04060d';
      g.fillRect(0, 0, W, H);
      g.drawImage(canvas, 0, 0, W, H);
      return { data: g.getImageData(0, 0, W, H).data, png: out.toDataURL('image/png') };
    };

    const meanLumaBox = (data: Uint8ClampedArray, x0: number, y0: number, x1: number, y1: number) => {
      let sum = 0;
      let n = 0;
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const i = (y * W + x) * 4;
          sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
          n++;
        }
      }
      return n > 0 ? sum / n : 0;
    };

    const stdLumaBox = (data: Uint8ClampedArray, x0: number, y0: number, x1: number, y1: number) => {
      const m = meanLumaBox(data, x0, y0, x1, y1);
      let v = 0;
      let n = 0;
      for (let y = y0; y <= y1; y += 2) {
        for (let x = x0; x <= x1; x += 2) {
          const i = (y * W + x) * 4;
          const l = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
          v += (l - m) * (l - m);
          n++;
        }
      }
      return Math.sqrt(v / Math.max(1, n));
    };

    const judgeCenterY = (data: Uint8ClampedArray) => {
      let bestY = 518;
      let bestSum = -1;
      for (let y = 490; y <= 550; y++) {
        let s = 0;
        for (let x = 440; x <= 840; x += 2) {
          const i = (y * W + x) * 4;
          s += data[i] + data[i + 1] + data[i + 2];
        }
        if (s > bestSum) {
          bestSum = s;
          bestY = y;
        }
      }
      // Sub-pixel weighted centroid in ±4px around peak
      let wSum = 0;
      let ySum = 0;
      for (let y = bestY - 4; y <= bestY + 4; y++) {
        let s = 0;
        for (let x = 440; x <= 840; x += 2) {
          const i = (y * W + x) * 4;
          s += data[i] + data[i + 1] + data[i + 2];
        }
        wSum += s;
        ySum += y * s;
      }
      return wSum > 0 ? ySum / wSum : bestY;
    };

    const renderGear = async (
      deck: (typeof GEAR_STYLES)[number],
      opts: {
        still?: boolean;
        reducedFlash?: boolean;
        pressed?: number[];
        fever?: boolean;
        feverMult?: number;
        bass?: number;
        onset?: number;
        timeMs?: number;
        moving?: boolean;
      } = {},
    ) => {
      const noteStyle =
        deck === 'standard' || deck === 'piano'
          ? 'flat'
          : (deck as 'prism' | 'sky' | 'fire' | 'gpt' | 'gemini' | 'grok' | 'claude' | 'aqua' | 'steel' | 'noir' | 'wire' | 'astral');
      const skin = withParts(BASE_SKIN, { note: noteStyle, side: 'bar', deck, hit: 'flash' });
      const art = await loadSkinArt(skin);
      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      canvas.style.width = `${W}px`;
      canvas.style.height = `${H}px`;
      const tr = new TrackRenderer(canvas, {
        mode: mode4,
        camera: cam,
        trackWidth: cameraConfig.trackWidth,
        trackLength: cameraConfig.trackLength,
        covers: { sudden: 0, hidden: 0, lift: 0 },
        skin,
        art: art ?? undefined,
        laneColors: laneColorsFor(skin, mode4),
        barLines: true,
        keyBeamLength: 1,
        hitEffectSize: 'normal',
        sideNotes: 'half',
        fxQuality: 'high',
        forcePostFx: true,
        still: opts.still ?? false,
        reducedFlash: opts.reducedFlash ?? false,
      });
      tr.resize(W, H);
      const pressed = new Set(opts.pressed ?? []);
      const makeF = (timeMs: number) => ({
        timeMs,
        scroll,
        notes,
        heldNote: () => null,
        keyDown: (l: number) => pressed.has(l),
        barTimes,
        fever: { active: opts.fever ?? false, multiplier: opts.feverMult ?? 1, remaining: opts.fever ? 0.8 : 0 },
        post: {
          state: null,
          washColor: [0.22, 0.89, 1] as const,
          moving: opts.moving ?? true,
          audio:
            opts.bass !== undefined
              ? {
                  subBass: opts.bass,
                  bass: opts.bass,
                  mid: opts.bass * 0.7,
                  high: opts.bass * 0.4,
                  onset: opts.onset ?? 0,
                  energy: opts.bass,
                  bars: new Float32Array(8).fill(opts.bass),
                  active: true,
                }
              : null,
        },
      });
      const tMs = opts.timeMs ?? 5000;
      // Settle deck painting + damped audio envelope (6 frames)
      for (let k = 0; k < 6; k++) tr.render(makeF(tMs), 1000 + k * 16);
      const snapA = readCanvas(canvas);
      tr.render(makeF(tMs + (opts.still ? 0 : 0)), 1380);
      const snapB = readCanvas(canvas);
      tr.dispose();
      return { snapA, snapB, loaded: Object.keys(art?.images ?? {}).length };
    };

    // 1. Standard gear idle vs active FFT + FEVER x5 + pressed keycap (Lane 1)
    const stdIdle = await renderGear('standard', { bass: 0, onset: 0, fever: false, pressed: [] });
    const stdHot = await renderGear('standard', { bass: 0.95, onset: 0.9, fever: true, feverMult: 5, pressed: [1] });

    // Panel surface texture detail (deck lower region x=320..960, y=580..705)
    const stdPanelStdDev = stdLumaBox(stdIdle.snapA.data, 320, 580, 960, 705);
    // Cyan LED strip brightness boost under FFT bass + FEVER x5 (actual strip band x=480..800, y=690..714)
    const stripIdle = meanLumaBox(stdIdle.snapA.data, 480, 690, 800, 714);
    const stripHot = meanLumaBox(stdHot.snapA.data, 480, 690, 800, 714);
    const stripLift = stripHot - stripIdle;

    // Pressed 3D keycap lift on Lane 1 (x=500..635, y=534..584) vs unpressed Lane 3 (x=790..920, y=534..584)
    const key1Idle = meanLumaBox(stdIdle.snapA.data, 500, 536, 635, 580);
    const key1Pressed = meanLumaBox(stdHot.snapA.data, 500, 536, 635, 580);
    const keycapPressLift = key1Pressed - key1Idle;

    // Judge line vertical position stability under FEVER x5 + high FFT bass (must be < 1.0px @1080p)
    const jIdleY = judgeCenterY(stdIdle.snapA.data);
    const jHotY = judgeCenterY(stdHot.snapA.data);
    const judgeShift1080p = Math.abs(jHotY - jIdleY) * (1080 / H);

    // 2. Still mode freeze check (judge shimmer + border sweeps + deck lights must freeze <= 1/255 across 300ms)
    const stdStill = await renderGear('standard', { still: true, fever: true, feverMult: 5, bass: 0.9, onset: 0.9, pressed: [] });
    let stillMaxDiff = 0;
    for (let y = 470; y <= 715; y++) {
      for (let x = 220; x <= 1060; x++) {
        const i = (y * W + x) * 4;
        const d = Math.max(
          Math.abs(stdStill.snapA.data[i] - stdStill.snapB.data[i]),
          Math.abs(stdStill.snapA.data[i + 1] - stdStill.snapB.data[i + 1]),
          Math.abs(stdStill.snapA.data[i + 2] - stdStill.snapB.data[i + 2]),
        );
        if (d > stillMaxDiff) stillMaxDiff = d;
      }
    }

    // 3. Render ALL 14 gear styles to guarantee 0 WebGL errors & capture themed highlights
    const gearAudit: Record<string, number> = { standard: stdIdle.loaded };
    const gallery: Record<string, string> = {
      standardIdle: stdIdle.snapA.png,
      standardHot: stdHot.snapA.png,
    };
    const featured = new Set(['prism', 'fire', 'aqua', 'steel', 'noir', 'wire', 'astral', 'gemini']);
    for (const gear of GEAR_STYLES) {
      if (gear === 'standard') continue;
      const r = await renderGear(gear, { pressed: [1], bass: 0.45 });
      gearAudit[gear] = r.loaded;
      if (featured.has(gear)) gallery[gear] = r.snapA.png;
    }

    return {
      stdPanelStdDev: Number(stdPanelStdDev.toFixed(2)),
      stripLift: Number(stripLift.toFixed(2)),
      keycapPressLift: Number(keycapPressLift.toFixed(2)),
      judgeShift1080p: Number(judgeShift1080p.toFixed(3)),
      stillMaxDiff,
      gearAudit,
      gallery,
    };
  });

  saveDataUrl(`${SHOTS}/01-gear-standard-idle.png`, report.gallery.standardIdle);
  saveDataUrl(`${SHOTS}/02-gear-standard-fever-fft-pressed.png`, report.gallery.standardHot);
  saveDataUrl(`${SHOTS}/03-gear-prism.png`, report.gallery.prism);
  saveDataUrl(`${SHOTS}/04-gear-fire.png`, report.gallery.fire);
  saveDataUrl(`${SHOTS}/05-gear-aqua.png`, report.gallery.aqua);
  saveDataUrl(`${SHOTS}/06-gear-steel.png`, report.gallery.steel);
  saveDataUrl(`${SHOTS}/07-gear-noir.png`, report.gallery.noir);
  saveDataUrl(`${SHOTS}/08-gear-wire.png`, report.gallery.wire);
  saveDataUrl(`${SHOTS}/09-gear-astral.png`, report.gallery.astral);
  saveDataUrl(`${SHOTS}/10-gear-gemini.png`, report.gallery.gemini);

  console.log('PHASE7B_PROBE', JSON.stringify({ ...report, gallery: Object.keys(report.gallery) }));

  expect(errors, errors.join('\n')).toEqual([]);
  expect(Object.keys(report.gearAudit).length).toBe(14);
  expect(report.stdPanelStdDev, `standard sculpted panel detail stdDev=${report.stdPanelStdDev}`).toBeGreaterThan(10);
  expect(report.stripLift, `FFT+FEVER deck strip lift=${report.stripLift}`).toBeGreaterThan(4);
  expect(report.keycapPressLift, `pressed 3D arcade keycap lift=${report.keycapPressLift}`).toBeGreaterThan(45);
  expect(report.judgeShift1080p, `judge line vertical shift=${report.judgeShift1080p}px @1080p`).toBeLessThan(1.0);
  expect(report.stillMaxDiff, `still mode must freeze judge shimmer/sweeps/deck lights (diff=${report.stillMaxDiff})`).toBeLessThanOrEqual(1);
});

test('Phase 7B live gameplay E2E: upgraded standard gear + 3D keycaps + cyber rails + laser judge line in 4K and 6K+FX', async ({
  page,
}) => {
  test.setTimeout(180_000);
  mkdirSync(SHOTS, { recursive: true });
  const errors = watchErrors(page);

  const song = await stageSong(page);
  await watchSources(page);
  await serveStageCharts(page, song);

  await page.addInitScript((v) => localStorage.setItem('grg.settings.v1', JSON.stringify(v)), {
    lastKeyMode: '4K',
    lastDifficulty: 'HARD',
    fxQuality: 'high',
    stageFx: 'high',
    stageBackdrop: true,
    fever: 'AUTO',
    fxSound: true,
  });

  await pickStageSong(page, '4K', 'HARD', '/?forcePostFx=1');
  await autoplay(page);
  await expect(page.getByTestId('play-screen')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });
  await expect(page.locator('.play-canvas')).toHaveAttribute('data-post-fx', 'hdr');
  await expect
    .poll(async () => Number((await page.locator('.hud-combo-num').textContent()) ?? '0'), { timeout: 25_000 })
    .toBeGreaterThanOrEqual(20);
  await page.screenshot({ path: `${SHOTS}/11-live-play-4k-standard-p7b.png` });

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('pause-menu')).toBeVisible();
  await page.keyboard.press('q');
  await expect(page.locator('.select-screen')).toBeVisible();

  await pickStageSong(page, '6K+FX', 'HARD', '/?forcePostFx=1');
  await autoplay(page);
  await expect(page.getByTestId('play-screen')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });
  await expect(page.locator('.play-canvas')).toHaveAttribute('data-fx-visual', /.+/, { timeout: 35_000 });
  await page.screenshot({ path: `${SHOTS}/12-live-play-6kfx-standard-p7b.png` });

  expect(errors, errors.join('\n')).toEqual([]);
});
