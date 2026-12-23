import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { autoplay } from './songSelect';
import { pickStageSong, serveStageCharts, stageSong, watchSources } from './stageSong';

const SHOTS = 'test-results/phase7a-shots';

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

test('Phase 7A GPU probe: all 13 note styles + 2 side styles render cleanly, WCAG readability (>=7:1 / FX>=6.5:1), live long-note flow, and still freeze', async ({
  page,
}) => {
  test.setTimeout(180_000);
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
    const { NOTE_STYLES } = (await import('/src/render/tintArt.ts' as string)) as typeof import('../src/render/tintArt');
    type SessionNote = import('../src/engine/session').SessionNote;

    const W = 1280;
    const H = 720;
    const mode4 = keyModes['4K'];
    const mode6fx = keyModes['6K+FX'];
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

    const mk = (
      index: number,
      lane: number,
      t: number,
      type: 'tap' | 'hold',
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

    const relLum = (r: number, g: number, b: number) => {
      const lin = (c: number) => {
        const s = c / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    };
    const wcag = (l1: number, l2: number) => (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);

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

    const maxPeakLumInBox = (data: Uint8ClampedArray, x0: number, y0: number, x1: number, y1: number) => {
      let best = 0;
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const i = (y * W + x) * 4;
          const l = relLum(data[i], data[i + 1], data[i + 2]);
          if (l > best) best = l;
        }
      }
      return best;
    };

    const medianLumInBox = (data: Uint8ClampedArray, x0: number, y0: number, x1: number, y1: number) => {
      const vals: number[] = [];
      for (let y = y0; y <= y1; y += 2) {
        for (let x = x0; x <= x1; x += 2) {
          const i = (y * W + x) * 4;
          vals.push(relLum(data[i], data[i + 1], data[i + 2]));
        }
      }
      vals.sort((a, b) => a - b);
      return vals[Math.floor(vals.length / 2)] ?? 0;
    };

    const makeNotes4K = (): SessionNote[] => [
      mk(0, 0, 5220, 'tap'),
      mk(1, 1, 5220, 'tap'),
      mk(2, 2, 4900, 'hold', 5800, true),
      mk(3, 3, 5160, 'hold', 5900, false),
      mk(4, 0, 5580, 'tap'),
      mk(5, 1, 5580, 'tap'),
    ];

    const renderScene = async (
      noteStyle: (typeof NOTE_STYLES)[number],
      opts: {
        mode?: typeof mode4;
        side?: 'bar' | 'dots';
        still?: boolean;
        reducedFlash?: boolean;
        perfMs?: number;
        notes?: SessionNote[];
        heldLane?: number | null;
      } = {},
    ) => {
      const m = opts.mode ?? mode4;
      const skin = withParts(BASE_SKIN, { note: noteStyle, side: opts.side ?? 'bar', deck: 'standard', hit: 'flash' });
      const art = await loadSkinArt(skin);
      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      canvas.style.width = `${W}px`;
      canvas.style.height = `${H}px`;
      const tr = new TrackRenderer(canvas, {
        mode: m,
        camera: cam,
        trackWidth: cameraConfig.trackWidth,
        trackLength: cameraConfig.trackLength,
        covers: { sudden: 0, hidden: 0, lift: 0 },
        skin,
        art: art ?? undefined,
        laneColors: laneColorsFor(skin, m),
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
      const notes = opts.notes ?? makeNotes4K();
      const heldLane = opts.heldLane === undefined ? 2 : opts.heldLane;
      const frame = {
        timeMs: 5000,
        scroll,
        notes,
        heldNote: (lane: number) => (heldLane === lane ? (notes.find((n) => n.lane === lane)?.index ?? null) : null),
        keyDown: (lane: number) => heldLane === lane,
        barTimes,
        fever: { active: false, multiplier: 1, remaining: 0 },
        post: { state: null, washColor: [0.22, 0.89, 1] as const, moving: true },
      };
      const t0 = opts.perfMs ?? 1000;
      tr.render(frame, t0);
      const snapA = readCanvas(canvas);
      tr.render(frame, t0 + 260);
      const snapB = readCanvas(canvas);
      tr.dispose();
      return { snapA, snapB, loadedNotes: Object.keys(art?.images ?? {}).length };
    };

    // 1. Default `flat` readability & live long-note flow + still freeze
    const flatRun = await renderScene('flat');
    // Dynamically locate the t=5220 tap row inside Lane 0 (x=450..530, y=240..360) and compare against
    // the clean empty track floor 35..85px below it (eliminating hardcoded coordinate drift).
    let yTap = 300;
    let bestRowLum = -1;
    for (let y = 240; y <= 360; y++) {
      let rowPeak = 0;
      for (let x = 450; x <= 530; x++) {
        const i = (y * W + x) * 4;
        const l = relLum(flatRun.snapA.data[i], flatRun.snapA.data[i + 1], flatRun.snapA.data[i + 2]);
        if (l > rowPeak) rowPeak = l;
      }
      if (rowPeak > bestRowLum) {
        bestRowLum = rowPeak;
        yTap = y;
      }
    }
    const floorLum0 = medianLumInBox(flatRun.snapA.data, 450, yTap + 35, 530, yTap + 85);
    const floorLum1 = medianLumInBox(flatRun.snapA.data, 550, yTap + 35, 630, yTap + 85);
    const whiteTapPeak = maxPeakLumInBox(flatRun.snapA.data, 450, yTap - 10, 530, yTap + 10);
    const blueTapPeak = maxPeakLumInBox(flatRun.snapA.data, 550, yTap - 10, 630, yTap + 10);
    const flatWhiteWcag = wcag(whiteTapPeak, floorLum0);
    const flatBlueWcag = wcag(blueTapPeak, floorLum1);

    // Measure live shader animation on held long-note body in Lane 2 (y=180..440, strictly above the judge-line hold burst)
    let longAnimDiff = 0;
    for (let y = 180; y <= 440; y++) {
      for (let x = 645; x <= 715; x++) {
        const i = (y * W + x) * 4;
        const d = Math.max(
          Math.abs(flatRun.snapA.data[i] - flatRun.snapB.data[i]),
          Math.abs(flatRun.snapA.data[i + 1] - flatRun.snapB.data[i + 1]),
          Math.abs(flatRun.snapA.data[i + 2] - flatRun.snapB.data[i + 2]),
        );
        if (d > longAnimDiff) longAnimDiff = d;
      }
    }

    // Still mode (prefers-reduced-motion): tap & long-note body shaders freeze completely across y=180..440
    const flatStill = await renderScene('flat', { still: true });
    let stillMaxDiff = 0;
    for (let y = 180; y <= 440; y++) {
      for (let x = 440; x <= 840; x++) {
        const i = (y * W + x) * 4;
        const d = Math.max(
          Math.abs(flatStill.snapA.data[i] - flatStill.snapB.data[i]),
          Math.abs(flatStill.snapA.data[i + 1] - flatStill.snapB.data[i + 1]),
          Math.abs(flatStill.snapA.data[i + 2] - flatStill.snapB.data[i + 2]),
        );
        if (d > stillMaxDiff) stillMaxDiff = d;
      }
    }

    // 2. 6K+FX side/bar readability: key note underneath held FX side long note must stay >= 7.0:1
    // In 6K+FX, lane 0 = Left FX side (over lanes 1..3), lanes 1..6 = keys, lane 7 = Right FX side
    const fxNotes: SessionNote[] = [
      mk(0, 0, 4900, 'hold', 5950, true),
      mk(1, 2, 5220, 'tap'),
      mk(2, 5, 5220, 'tap'),
      mk(3, 1, 5480, 'tap'),
      mk(4, 7, 5150, 'hold', 5900, false),
    ];
    const fxRun = await renderScene('flat', { mode: mode6fx, side: 'bar', notes: fxNotes, heldLane: 0 });
    // Lane 2 blue tap under actively held Left FX bar (x=510..570, dynamically locating yFx in 240..360)
    let yFx = 300;
    let bestFxLum = -1;
    for (let y = 240; y <= 360; y++) {
      let rowPeak = 0;
      for (let x = 510; x <= 570; x++) {
        const i = (y * W + x) * 4;
        const l = relLum(fxRun.snapA.data[i], fxRun.snapA.data[i + 1], fxRun.snapA.data[i + 2]);
        if (l > rowPeak) rowPeak = l;
      }
      if (rowPeak > bestFxLum) {
        bestFxLum = rowPeak;
        yFx = y;
      }
    }
    const fxBgLum = medianLumInBox(fxRun.snapA.data, 510, yFx + 35, 570, yFx + 85);
    const fxUnderTapPeak = maxPeakLumInBox(fxRun.snapA.data, 510, yFx - 10, 570, yFx + 10);
    const fxUnderNoteWcag = wcag(fxUnderTapPeak, fxBgLum);

    // 3. Render ALL 13 note styles + side/dots to verify zero WebGL errors & capture themed highlights
    const styleAudit: Record<string, number> = {};
    const gallery: Record<string, string> = {
      flat: flatRun.snapA.png,
      fxBar: fxRun.snapA.png,
    };
    const featured = new Set(['prism', 'aqua', 'fire', 'steel', 'noir', 'astral', 'gemini']);
    for (const style of NOTE_STYLES) {
      if (style === 'flat') {
        styleAudit[style] = flatRun.loadedNotes;
        continue;
      }
      const r = await renderScene(style);
      styleAudit[style] = r.loadedNotes;
      if (featured.has(style)) gallery[style] = r.snapA.png;
    }
    const dotsRun = await renderScene('flat', { mode: mode6fx, side: 'dots', notes: fxNotes, heldLane: 0 });
    styleAudit['side:dots'] = dotsRun.loadedNotes;
    gallery['sideDots'] = dotsRun.snapA.png;

    return {
      flatWhiteWcag: Number(flatWhiteWcag.toFixed(2)),
      flatBlueWcag: Number(flatBlueWcag.toFixed(2)),
      fxUnderNoteWcag: Number(fxUnderNoteWcag.toFixed(2)),
      longAnimDiff,
      stillMaxDiff,
      styleAudit,
      gallery,
    };
  });

  saveDataUrl(`${SHOTS}/01-probe-flat-solid-4k.png`, report.gallery.flat);
  saveDataUrl(`${SHOTS}/02-probe-6kfx-holographic-bar.png`, report.gallery.fxBar);
  saveDataUrl(`${SHOTS}/03-probe-skin-prism.png`, report.gallery.prism);
  saveDataUrl(`${SHOTS}/04-probe-skin-aqua.png`, report.gallery.aqua);
  saveDataUrl(`${SHOTS}/05-probe-skin-fire.png`, report.gallery.fire);
  saveDataUrl(`${SHOTS}/06-probe-skin-steel.png`, report.gallery.steel);
  saveDataUrl(`${SHOTS}/07-probe-skin-noir.png`, report.gallery.noir);
  saveDataUrl(`${SHOTS}/08-probe-skin-astral.png`, report.gallery.astral);
  saveDataUrl(`${SHOTS}/09-probe-skin-gemini.png`, report.gallery.gemini);
  saveDataUrl(`${SHOTS}/10-probe-6kfx-side-dots.png`, report.gallery.sideDots);

  console.log('PHASE7A_PROBE', JSON.stringify({ ...report, gallery: Object.keys(report.gallery) }));

  expect(errors, errors.join('\n')).toEqual([]);
  expect(report.flatWhiteWcag, `flat white WCAG=${report.flatWhiteWcag}:1`).toBeGreaterThanOrEqual(7.0);
  expect(report.flatBlueWcag, `flat blue WCAG=${report.flatBlueWcag}:1`).toBeGreaterThanOrEqual(7.0);
  expect(report.fxUnderNoteWcag, `key note under FX bar WCAG=${report.fxUnderNoteWcag}:1`).toBeGreaterThanOrEqual(7.0);
  expect(report.longAnimDiff, `held long-note shader animation diff=${report.longAnimDiff}`).toBeGreaterThan(5);
  expect(report.stillMaxDiff, `still mode must freeze note shaders (diff=${report.stillMaxDiff})`).toBeLessThanOrEqual(1);
  expect(Object.keys(report.styleAudit).length).toBe(14);
});

test('Phase 7A live gameplay E2E: upgraded 4K flat/solid & 6K+FX holographic side bar render with 0 WebGL errors', async ({ page }) => {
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
    .toBeGreaterThanOrEqual(15);
  await page.screenshot({ path: `${SHOTS}/11-live-play-4k-p7a.png` });

  // Exit to select and verify 6K+FX live play with new holographic side/bar
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('pause-menu')).toBeVisible();
  await page.keyboard.press('q');
  await expect(page.locator('.select-screen')).toBeVisible();

  await pickStageSong(page, '6K+FX', 'HARD', '/?forcePostFx=1');
  await autoplay(page);
  await expect(page.getByTestId('play-screen')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });
  await expect(page.locator('.play-canvas')).toHaveAttribute('data-fx-visual', /.+/, { timeout: 35_000 });
  await page.screenshot({ path: `${SHOTS}/12-live-play-6kfx-p7a.png` });

  expect(errors, errors.join('\n')).toEqual([]);
});
