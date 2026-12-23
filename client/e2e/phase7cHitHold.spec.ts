import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { autoplay } from './songSelect';
import { pickStageSong, serveStageCharts, stageSong, watchSources } from './stageSong';

const SHOTS = 'test-results/phase7c-shots';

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

test('Phase 7C GPU probe: all 13 upgraded skin hit/hold FX, 3D Hold Vortex & Helical Column, reducedFlash/still/off safety, and P2 HI_SPEED 10 WCAG margin', async ({
  page,
}) => {
  test.setTimeout(240_000);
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
    const ART_HIT_STYLES = ['flash', 'prism', 'sky', 'fire', 'gpt', 'gemini', 'grok', 'claude', 'aqua', 'steel', 'noir', 'wire', 'astral'] as const;
    type ArtHitStyle = (typeof ART_HIT_STYLES)[number];
    type SessionNote = import('../src/engine/session').SessionNote;

    const W = 1280;
    const H = 720;
    const mode4 = keyModes['4K'];
    const mode6fx = keyModes['6K+FX'];
    const cam = cameraConfig.presets[cameraConfig.default];
    const timing = { offsetMs: 0, tempoMap: [{ beat: 0, bpm: 150 }], meter: [{ measure: 0, beatsPerMeasure: 4 }] };
    const tempo = new TempoMap(timing);
    const barTimes = tempo.barLines(20_000);

    const makeScroll = (visibleMs: number) =>
      new ScrollModel({
        trackLength: cameraConfig.trackLength,
        visibleMs,
        lift: 0,
        mode: 'time',
        timing,
        rate: 1,
        durationMs: 20_000,
      });

    const scrollStd = makeScroll(1250);
    const scrollFast = makeScroll(500);

    const mk = (
      index: number,
      lane: number,
      t: number,
      type: 'tap' | 'hold' = 'tap',
      endT = t,
      headDone = false,
    ): SessionNote => ({
      index,
      lane,
      t,
      type,
      endT,
      ticks: [],
      nextTick: 0,
      headDone,
      tailDone: false,
      broken: false,
    });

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

    const srgbToLum = (r: number, g: number, b: number) => {
      const lin = (c: number) => {
        const s = c / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    };

    // Exact 341x256 10-degree WCAG 2.3.1 sliding window max concurrent transitioning pixels between two frames
    const maxWcagWindowTransition = (a: Uint8ClampedArray, b: Uint8ClampedArray): number => {
      const step = 2;
      const gw = Math.floor(W / step);
      const gh = Math.floor(H / step);
      const integral = new Int32Array((gw + 1) * (gh + 1));
      for (let gy = 0; gy < gh; gy++) {
        let rowSum = 0;
        const py = gy * step;
        const rowOff = (gy + 1) * (gw + 1);
        const prevOff = gy * (gw + 1);
        for (let gx = 0; gx < gw; gx++) {
          const px = gx * step;
          const idx = (py * W + px) * 4;
          const lA = srgbToLum(a[idx], a[idx + 1], a[idx + 2]);
          const lB = srgbToLum(b[idx], b[idx + 1], b[idx + 2]);
          const dl = Math.abs(lA - lB);
          const trans = dl >= 0.1 && Math.min(lA, lB) < 0.8 ? 1 : 0;
          rowSum += trans;
          integral[rowOff + gx + 1] = integral[prevOff + gx + 1] + rowSum;
        }
      }
      const winW = Math.floor(341 / step);
      const winH = Math.floor(256 / step);
      let best = 0;
      for (let gy = 0; gy <= gh - winH; gy += 2) {
        for (let gx = 0; gx <= gw - winW; gx += 2) {
          const r1 = gy * (gw + 1);
          const r2 = (gy + winH) * (gw + 1);
          const c = integral[r2 + gx + winW] - integral[r1 + gx + winW] - integral[r2 + gx] + integral[r1 + gx];
          if (c > best) best = c;
        }
      }
      return best * step * step;
    };

    const renderHitHold = async (
      hitStyle: ArtHitStyle,
      opts: {
        still?: boolean;
        reducedFlash?: boolean;
        hitEffectSize?: 'normal' | 'off';
        fever?: boolean;
        triggerBurst?: boolean;
        holdLane?: number | null;
        triggerTick?: boolean;
      } = {},
    ) => {
      const theme = hitStyle === 'flash' ? 'standard' : hitStyle;
      const noteStyle = hitStyle === 'flash' ? 'flat' : hitStyle;
      const skin = withParts(BASE_SKIN, {
        note: noteStyle as never,
        side: 'bar',
        deck: theme as never,
        hit: hitStyle,
      });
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
        hitEffectSize: opts.hitEffectSize ?? 'normal',
        sideNotes: 'half',
        fxQuality: 'high',
        forcePostFx: true,
        still: opts.still ?? false,
        reducedFlash: opts.reducedFlash ?? false,
      });
      tr.resize(W, H);
      const holdLane = opts.holdLane === undefined ? 2 : opts.holdLane;
      const notes: SessionNote[] = opts.still
        ? [mk(2, 2, 4000, 'hold', 8000, holdLane === 2)]
        : [
            mk(0, 0, 5240, 'tap'),
            mk(1, 1, 5240, 'tap'),
            mk(2, 2, 4900, 'hold', 5850, holdLane === 2),
            mk(3, 3, 5180, 'hold', 5860, false),
          ];
      const frame = {
        timeMs: 5000,
        scroll: scrollStd,
        notes,
        heldNote: (l: number) => (holdLane === l ? 2 : null),
        keyDown: (l: number) => holdLane === l,
        barTimes,
        fever: { active: opts.fever ?? false, multiplier: opts.fever ? 5 : 1, remaining: opts.fever ? 0.8 : 0 },
        post: { state: null, washColor: [0.22, 0.89, 1] as const, moving: true },
      };

      // Warm up envelope
      for (let i = 0; i < 6; i++) tr.render(frame, 1000 + i * 16);
      if (opts.triggerBurst) {
        tr.hitEffect(1, laneColorsFor(skin, mode4)[1], 1100, 'max100');
      }
      if (opts.triggerTick && holdLane !== null) {
        tr.holdTick(holdLane, 1100);
      }
      tr.render(frame, 1132);
      const snapA = readCanvas(canvas);
      const statsA = { ...tr.holdVfxStats };
      tr.render(frame, 1392);
      const snapB = readCanvas(canvas);
      const snapC = opts.still
        ? (() => {
            tr.render({ ...frame, timeMs: frame.timeMs + 260 }, 1652);
            return readCanvas(canvas);
          })()
        : snapB;
      tr.dispose();
      return { snapA, snapB, snapC, statsA, hasArt: Boolean(art?.slots.hitBurst && art?.slots.hitHold) };
    };

    // 1. Basic idle vs active 3D Hold Vortex + Combo Tick + FEVER x5
    const idleRun = await renderHitHold('flash', { holdLane: null, triggerBurst: false });
    const holdRun = await renderHitHold('flash', { holdLane: 2, triggerBurst: true, triggerTick: false });
    const tickFeverRun = await renderHitHold('flash', { holdLane: 2, triggerBurst: true, triggerTick: true, fever: true });

    // Measure 3D vortex & rising helical column lift around Lane 2 judge contact (x=635..745, y=430..535)
    const idleBox = meanLumaBox(idleRun.snapA.data, 635, 430, 745, 535);
    const holdBox = meanLumaBox(holdRun.snapA.data, 635, 430, 745, 535);
    const holdVortexLift = holdBox - idleBox;

    // 2. Safety: hitEffectSize='off', reducedFlash, still freeze (both perfNow & advancing song time below judge line)
    const offRun = await renderHitHold('flash', { holdLane: 2, hitEffectSize: 'off', triggerTick: true });
    const rfRun = await renderHitHold('flash', { holdLane: 2, reducedFlash: true, triggerTick: true });
    const stillRun = await renderHitHold('flash', { holdLane: 2, still: true, triggerTick: true });
    let stillMaxDiff = 0;
    for (let y = 420; y <= 560; y++) {
      for (let x = 620; x <= 760; x++) {
        const i = (y * W + x) * 4;
        const d = Math.max(
          Math.abs(stillRun.snapA.data[i] - stillRun.snapB.data[i]),
          Math.abs(stillRun.snapA.data[i + 1] - stillRun.snapB.data[i + 1]),
          Math.abs(stillRun.snapA.data[i + 2] - stillRun.snapB.data[i + 2]),
        );
        if (d > stillMaxDiff) stillMaxDiff = d;
      }
    }
    let stillSongTimeMaxDiff = 0;
    for (let y = 528; y <= 585; y++) {
      for (let x = 650; x <= 760; x++) {
        const i = (y * W + x) * 4;
        const d = Math.max(
          Math.abs(stillRun.snapA.data[i] - stillRun.snapC.data[i]),
          Math.abs(stillRun.snapA.data[i + 1] - stillRun.snapC.data[i + 1]),
          Math.abs(stillRun.snapA.data[i + 2] - stillRun.snapC.data[i + 2]),
        );
        if (d > stillSongTimeMaxDiff) stillSongTimeMaxDiff = d;
      }
    }

    // 3. P2 High-Speed WCAG 2.3.1 verification: HI_SPEED 10 (visibleMs=500ms) fire & flat 6K+FX long notes
    const measureFastLong = async (noteStyle: 'fire' | 'flat', withHold: boolean) => {
      const skin = withParts(BASE_SKIN, {
        note: noteStyle,
        side: 'bar',
        deck: noteStyle === 'fire' ? 'fire' : 'standard',
        hit: noteStyle === 'fire' ? 'fire' : 'flash',
      });
      const art = await loadSkinArt(skin);
      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      canvas.style.width = `${W}px`;
      canvas.style.height = `${H}px`;
      const tr = new TrackRenderer(canvas, {
        mode: mode6fx,
        camera: cam,
        trackWidth: cameraConfig.trackWidth,
        trackLength: cameraConfig.trackLength,
        covers: { sudden: 0, hidden: 0, lift: 0 },
        skin,
        art: art ?? undefined,
        laneColors: laneColorsFor(skin, mode6fx),
        barLines: true,
        keyBeamLength: 1,
        hitEffectSize: 'normal',
        sideNotes: 'half',
        fxQuality: 'high',
        forcePostFx: true,
        still: false,
        reducedFlash: false,
      });
      tr.resize(W, H);
      // Dense 6-lane long notes scrolling at HI_SPEED 10 (visibleMs=500ms)
      const fastNotes: SessionNote[] = [
        mk(0, 1, 4800, 'hold', 7600, withHold),
        mk(1, 2, 4800, 'hold', 7600, withHold),
        mk(2, 3, 4800, 'hold', 7600, false),
        mk(3, 4, 4800, 'hold', 7600, false),
        mk(4, 5, 4800, 'hold', 7600, false),
        mk(5, 6, 4800, 'hold', 7600, false),
      ];
      let maxTrans = 0;
      let prev: Uint8ClampedArray | null = null;
      for (let f = 0; f < 30; f++) {
        const tMs = 5000 + f * 16.67;
        tr.render(
          {
            timeMs: tMs,
            scroll: scrollFast,
            notes: fastNotes,
            heldNote: (l) => (withHold && (l === 1 || l === 2) ? l - 1 : null),
            keyDown: (l) => withHold && (l === 1 || l === 2),
            barTimes,
            fever: { active: false, multiplier: 1, remaining: 0 },
            post: { state: null, washColor: [0.22, 0.89, 1] as const, moving: true },
          },
          1000 + f * 16.67,
        );
        const cur = readCanvas(canvas).data;
        if (prev) {
          const trans = maxWcagWindowTransition(prev, cur);
          if (trans > maxTrans) maxTrans = trans;
        }
        prev = cur;
      }
      tr.dispose();
      return maxTrans;
    };

    const fastFireIdleMaxPx = await measureFastLong('fire', false);
    const fastFireHoldMaxPx = await measureFastLong('fire', true);
    const fastFlatIdleMaxPx = await measureFastLong('flat', false);

    // 4. Audit ALL 13 skin hit/hold FX (0 WebGL errors & decoded atlases)
    const fxAudit: Record<string, boolean> = { flash: holdRun.hasArt };
    const gallery: Record<string, string> = {
      basicHold: holdRun.snapA.png,
      basicTickFever: tickFeverRun.snapA.png,
    };
    const featured = new Set(['prism', 'fire', 'aqua', 'steel', 'noir', 'wire', 'astral', 'gemini']);
    for (const style of ART_HIT_STYLES) {
      if (style === 'flash') continue;
      const r = await renderHitHold(style, { holdLane: 2, triggerBurst: true, triggerTick: true });
      fxAudit[style] = r.hasArt;
      if (featured.has(style)) gallery[style] = r.snapA.png;
    }

    return {
      idleStats: idleRun.statsA,
      holdStats: holdRun.statsA,
      tickFeverStats: tickFeverRun.statsA,
      offStats: offRun.statsA,
      rfStats: rfRun.statsA,
      stillStats: stillRun.statsA,
      holdVortexLift: Number(holdVortexLift.toFixed(2)),
      stillMaxDiff,
      stillSongTimeMaxDiff,
      fastFireIdleMaxPx,
      fastFireHoldMaxPx,
      fastFlatIdleMaxPx,
      fxAudit,
      gallery,
    };
  });

  saveDataUrl(`${SHOTS}/01-hold-vortex-basic-4k.png`, report.gallery.basicHold);
  saveDataUrl(`${SHOTS}/02-hold-vortex-tick-fever.png`, report.gallery.basicTickFever);
  saveDataUrl(`${SHOTS}/03-fx-prism.png`, report.gallery.prism);
  saveDataUrl(`${SHOTS}/04-fx-fire.png`, report.gallery.fire);
  saveDataUrl(`${SHOTS}/05-fx-aqua.png`, report.gallery.aqua);
  saveDataUrl(`${SHOTS}/06-fx-steel.png`, report.gallery.steel);
  saveDataUrl(`${SHOTS}/07-fx-noir.png`, report.gallery.noir);
  saveDataUrl(`${SHOTS}/08-fx-wire.png`, report.gallery.wire);
  saveDataUrl(`${SHOTS}/09-fx-astral.png`, report.gallery.astral);
  saveDataUrl(`${SHOTS}/10-fx-gemini.png`, report.gallery.gemini);

  console.log('PHASE7C_PROBE', JSON.stringify({ ...report, gallery: Object.keys(report.gallery) }));

  expect(errors, errors.join('\n')).toEqual([]);
  expect(Object.keys(report.fxAudit).length).toBe(13);
  for (const [k, ok] of Object.entries(report.fxAudit)) {
    expect(ok, `skin FX ${k} burst+hold atlases must decode`).toBe(true);
  }
  expect(report.idleStats.activeHolds).toBe(0);
  expect(report.idleStats.activeColumns).toBe(0);
  expect(report.holdStats.activeHolds).toBe(1);
  expect(report.holdStats.activeColumns).toBe(1);
  expect(report.tickFeverStats.totalTicks).toBeGreaterThanOrEqual(1);
  expect(report.holdVortexLift, `3D hold vortex+column lift=${report.holdVortexLift}`).toBeGreaterThan(15);
  expect(report.offStats.activeHolds).toBe(0);
  expect(report.rfStats.activeColumns).toBe(0);
  expect(report.stillStats.activeColumns).toBe(0);
  expect(report.stillMaxDiff, `still mode must freeze hold vortex (diff=${report.stillMaxDiff})`).toBeLessThanOrEqual(1);
  expect(
    report.stillSongTimeMaxDiff,
    `still mode must freeze 2D hold loop as song time advances (diff=${report.stillSongTimeMaxDiff})`,
  ).toBeLessThanOrEqual(1);
  // P2 HI_SPEED 10 WCAG 10-degree window transition headroom (limit 21,760px; previously fire=18,564px)
  expect(report.fastFireIdleMaxPx, `HI_SPEED 10 fire idle max trans=${report.fastFireIdleMaxPx}px`).toBeLessThan(12_000);
  expect(report.fastFireHoldMaxPx, `HI_SPEED 10 fire hold+vortex max trans=${report.fastFireHoldMaxPx}px`).toBeLessThan(16_000);
  expect(report.fastFlatIdleMaxPx, `HI_SPEED 10 flat idle max trans=${report.fastFlatIdleMaxPx}px`).toBeLessThan(12_000);
});

test('Phase 7C live gameplay E2E: upgraded 2K skin FX + 3D Hold Vortex in 4K and 6K+FX with 0 WebGL errors', async ({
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
  await page.screenshot({ path: `${SHOTS}/11-live-play-4k-p7c.png` });

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('pause-menu')).toBeVisible();
  await page.keyboard.press('q');
  await expect(page.locator('.select-screen')).toBeVisible();

  await pickStageSong(page, '6K+FX', 'HARD', '/?forcePostFx=1');
  await autoplay(page);
  await expect(page.getByTestId('play-screen')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });
  await expect(page.locator('.play-canvas')).toHaveAttribute('data-fx-visual', /.+/, { timeout: 35_000 });
  await page.screenshot({ path: `${SHOTS}/12-live-play-6kfx-p7c.png` });

  expect(errors, errors.join('\n')).toEqual([]);
});
