import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { autoplay } from './songSelect';
import { pickStageSong, serveStageCharts, stageSong, watchSources } from './stageSong';

const SHOTS = 'test-results/phase7d-shots';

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

test('Phase 7D Final Gate: all 14 skins / 13 rebuilt themes + side styles audit, readability, judge stability & 16-tile showcase gallery', async ({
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
    type SessionNote = import('../src/engine/session').SessionNote;

    const W = 1280;
    const H = 720;
    const mode4 = keyModes['4K'];
    const mode6fx = keyModes['6K+FX'];
    const cam = cameraConfig.presets[cameraConfig.default];
    const timing = { offsetMs: 0, tempoMap: [{ beat: 0, bpm: 150 }], meter: [{ measure: 0, beatsPerMeasure: 4 }] };
    const tempo = new TempoMap(timing);
    const barTimes = tempo.barLines(20_000);
    const scroll = new ScrollModel({
      trackLength: cameraConfig.trackLength,
      visibleMs: 1250,
      lift: 0,
      mode: 'time',
      timing,
      rate: 1,
      durationMs: 20_000,
    });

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

    const LIN = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const c = i / 255;
      LIN[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }
    const relLum = (buf: Uint8ClampedArray, x: number, y: number) => {
      const i = (y * W + x) * 4;
      return 0.2126 * LIN[buf[i]] + 0.7152 * LIN[buf[i + 1]] + 0.0722 * LIN[buf[i + 2]];
    };
    const luma = (buf: Uint8ClampedArray, x: number, y: number) => {
      const i = (y * W + x) * 4;
      return 0.2126 * buf[i] + 0.7152 * buf[i + 1] + 0.0722 * buf[i + 2];
    };
    const wcagRatio = (a: number, b: number) =>
      Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100;

    const readDark = (canvas: HTMLCanvasElement) => {
      const out = document.createElement('canvas');
      out.width = W;
      out.height = H;
      const g = out.getContext('2d')!;
      g.fillStyle = '#05070f';
      g.fillRect(0, 0, W, H);
      g.drawImage(canvas, 0, 0, W, H);
      return { data: g.getImageData(0, 0, W, H).data, canvas: out };
    };

    // Measure true physical judge-line centroid on un-held Lane 0 (x=395..505) so Lane 2's glowing hold vortex doesn't bias centroid
    const judgeCentroidY = (px: Uint8ClampedArray) => {
      let wSum = 0;
      let ySum = 0;
      for (let y = 485; y <= 555; y++) {
        let row = 0;
        for (let x = 395; x <= 505; x += 2) {
          const l = luma(px, x, y);
          if (l > 115) row += l;
        }
        wSum += row;
        ySum += row * y;
      }
      return wSum > 0 ? ySum / wSum : -1;
    };

    const noteContrast = (
      actionPx: Uint8ClampedArray,
      bareNotePx: Uint8ClampedArray,
      emptyPx: Uint8ClampedArray,
      x0: number,
      x1: number,
      yMin = 240,
      yMax = 470,
    ) => {
      let [top, bot, left, right] = [H, 0, W, 0];
      for (let y = yMin; y <= yMax; y++) {
        for (let x = x0; x <= x1; x++) {
          if (Math.abs(luma(bareNotePx, x, y) - luma(emptyPx, x, y)) > 30) {
            if (y < top) top = y;
            if (y > bot) bot = y;
            if (x < left) left = x;
            if (x > right) right = x;
          }
        }
      }
      if (bot <= top || right <= left) return { meanRatio: 0, peak90Ratio: 0 };
      const noteVals: number[] = [];
      for (let y = top; y <= bot; y++) {
        for (let x = left + 2; x <= right - 2; x++) {
          noteVals.push(relLum(actionPx, x, y));
        }
      }
      noteVals.sort((a, b) => a - b);
      const meanNote = noteVals.reduce((s, v) => s + v, 0) / Math.max(1, noteVals.length);
      const peak90 = noteVals[Math.min(noteVals.length - 1, Math.floor(noteVals.length * 0.9))] ?? meanNote;
      const peakMax = noteVals[noteVals.length - 1] ?? meanNote;

      const floorVals: number[] = [];
      for (let y = Math.max(0, top - 16); y <= Math.max(0, top - 5); y++) {
        for (let x = left + 2; x <= right - 2; x++) {
          floorVals.push(relLum(actionPx, x, y));
        }
      }
      floorVals.sort((a, b) => a - b);
      const floorLum = floorVals[Math.floor(floorVals.length / 2)] ?? 0;
      return {
        meanRatio: wcagRatio(meanNote, floorLum),
        peak90Ratio: wcagRatio(peak90, floorLum),
        peakMaxRatio: wcagRatio(peakMax, floorLum),
      };
    };

    // 1. Judge line stability (idle vs FEVER x5 + 3D Hold Vortex + MAX 100% Burst + FFT bass/onset peak)
    const stdSkin = withParts(BASE_SKIN, { note: 'flat', side: 'bar', deck: 'standard', hit: 'flash' });
    const stdArt = await loadSkinArt(stdSkin);
    const makeTr = (
      skin: typeof stdSkin,
      art: Awaited<ReturnType<typeof loadSkinArt>>,
      mode: typeof mode4 | typeof mode6fx,
      hitEffectSize: 'normal' | 'off' = 'normal',
    ) => {
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      c.style.width = `${W}px`;
      c.style.height = `${H}px`;
      const tr = new TrackRenderer(c, {
        mode,
        camera: cam,
        trackWidth: cameraConfig.trackWidth,
        trackLength: cameraConfig.trackLength,
        covers: { sudden: 0, hidden: 0, lift: 0 },
        skin,
        art: art ?? undefined,
        laneColors: laneColorsFor(skin, mode),
        barLines: true,
        keyBeamLength: 1,
        hitEffectSize,
        sideNotes: 'half',
        fxQuality: 'high',
        forcePostFx: true,
        still: false,
        reducedFlash: false,
      });
      tr.resize(W, H);
      return { tr, canvas: c };
    };

    const stab = makeTr(stdSkin, stdArt, mode4);
    const emptyFrame = {
      timeMs: 5000,
      scroll,
      notes: [] as SessionNote[],
      heldNote: () => null,
      keyDown: () => false,
      barTimes,
      fever: { active: false, multiplier: 1, remaining: 0 },
      post: { state: null, washColor: [0.22, 0.89, 1] as const, moving: true },
    };
    stab.tr.render(emptyFrame, 1000);
    const idleSnap = readDark(stab.canvas);
    const judgeYIdle = judgeCentroidY(idleSnap.data);

    // Adjacent-lane oncoming note contrast next to active 3D Hold Vortex (Lane 1 tap @ +240ms while Lane 2 holds)
    const tapNotesOnly: SessionNote[] = [mk(0, 0, 5240, 'tap'), mk(1, 1, 5240, 'tap')];
    stab.tr.render({ ...emptyFrame, notes: tapNotesOnly }, 1016);
    const bareTapSnap = readDark(stab.canvas);

    const activeHoldNotes: SessionNote[] = [
      mk(0, 0, 5240, 'tap'),
      mk(1, 1, 5240, 'tap'),
      mk(2, 2, 4800, 'hold', 6200, true),
    ];
    const peakFrame = {
      ...emptyFrame,
      notes: activeHoldNotes,
      heldNote: (l: number) => (l === 2 ? 2 : null),
      keyDown: (l: number) => l === 2,
      fever: { active: true, multiplier: 5, remaining: 0.85 },
      post: {
        state: null,
        washColor: [0.22, 0.89, 1] as const,
        moving: true,
        audio: {
          subBass: 1,
          bass: 1,
          mid: 0.9,
          high: 0.85,
          onset: 1,
          energy: 1,
          bars: new Float32Array([1, 1, 0.95, 0.9, 0.85, 0.8, 0.75, 0.7]),
        },
      },
    };
    for (let i = 0; i < 6; i++) stab.tr.render(peakFrame, 1032 + i * 16);
    stab.tr.holdTick(2, 1130);
    stab.tr.render(peakFrame, 1146);
    const peakHoldSnap = readDark(stab.canvas);
    const judgeYPeak = judgeCentroidY(peakHoldSnap.data);
    const judgeShiftPx1080 = Math.round(Math.abs(judgeYPeak - judgeYIdle) * (1080 / 720) * 100) / 100;

    // Lane 0 (white) & Lane 1 (blue, directly adjacent to held Lane 2 vortex)
    const adjLane0 = noteContrast(peakHoldSnap.data, bareTapSnap.data, idleSnap.data, 360, 515);
    const adjLane1 = noteContrast(peakHoldSnap.data, bareTapSnap.data, idleSnap.data, 515, 640);
    stab.tr.dispose();

    // Informational telemetry requested by @claude: post-hold-release same-lane 40ms contrast (with vs without HoldVfx)
    const measurePostRelease40ms = async (hitSize: 'normal' | 'off') => {
      const freshArt = await loadSkinArt(stdSkin);
      const h = makeTr(stdSkin, freshArt, mode4, hitSize);
      h.tr.render(emptyFrame, 1000);
      const empty = readDark(h.canvas).data;
      const incoming = [mk(5, 2, 5040, 'tap')];
      h.tr.render({ ...emptyFrame, notes: incoming }, 1016);
      const bare = readDark(h.canvas).data;
      // Hold lane 2 for 120ms under FEVER x5, then release at t=1200 and measure oncoming 40ms note at t=1216
      const holdF = {
        ...emptyFrame,
        notes: [mk(2, 2, 4800, 'hold', 5000, true), mk(5, 2, 5040, 'tap')],
        heldNote: (l: number) => (l === 2 ? 2 : null),
        keyDown: (l: number) => l === 2,
        fever: { active: true, multiplier: 5, remaining: 0.85 },
      };
      for (let i = 0; i < 7; i++) h.tr.render(holdF, 1032 + i * 16);
      // Release key & hold
      h.tr.render(
        {
          ...emptyFrame,
          notes: incoming,
          fever: { active: true, multiplier: 5, remaining: 0.85 },
        },
        1180,
      );
      const rel = readDark(h.canvas).data;
      h.tr.dispose();
      return noteContrast(rel, bare, empty, 640, 770, 400, 515).meanRatio;
    };
    const postRelease40msWithVfx = await measurePostRelease40ms('normal');
    const postRelease40msOff = await measurePostRelease40ms('off');

    // 2. 6K+FX Side Styles ('bar' & 'dots'): key note readability underneath active held FX side overlay
    const checkSide = async (sideStyle: 'bar' | 'dots') => {
      const sk = withParts(BASE_SKIN, { note: 'flat', side: sideStyle, deck: 'standard', hit: 'flash' });
      const art = await loadSkinArt(sk);
      const s = makeTr(sk, art, mode6fx);
      const base6 = {
        timeMs: 5000,
        scroll,
        notes: [] as SessionNote[],
        heldNote: () => null,
        keyDown: () => false,
        barTimes,
        fever: { active: false, multiplier: 1, remaining: 0 },
        post: { state: null, washColor: [0.22, 0.89, 1] as const, moving: true },
      };
      s.tr.render(base6, 1000);
      const empty = readDark(s.canvas).data;
      const keyOnly = [mk(0, 2, 5240, 'tap')];
      s.tr.render({ ...base6, notes: keyOnly }, 1016);
      const bare = readDark(s.canvas).data;

      // Left FX overlay (lane 0) held right over lanes 1..3 + key note on lane 2 + right FX idle (lane 7)
      const withSide = [
        mk(0, 2, 5240, 'tap'),
        mk(1, 0, 4800, 'hold', 6200, true),
        mk(2, 7, 5160, 'hold', 6100, false),
        mk(3, 5, 4850, 'hold', 6150, true),
      ];
      for (let i = 0; i < 6; i++) {
        s.tr.render(
          {
            ...base6,
            notes: withSide,
            heldNote: (l) => (l === 0 ? 1 : l === 5 ? 3 : null),
            keyDown: (l) => l === 0 || l === 5,
          },
          1032 + i * 16,
        );
      }
      s.tr.hitEffect(4, laneColorsFor(sk, mode6fx)[4], 1130, 'max100');
      s.tr.render(
        {
          ...base6,
          notes: withSide,
          heldNote: (l) => (l === 0 ? 1 : l === 5 ? 3 : null),
          keyDown: (l) => l === 0 || l === 5,
        },
        1146,
      );
      const snap = readDark(s.canvas);
      const ratio = noteContrast(snap.data, bare, empty, 430, 560);
      s.tr.dispose();
      return { ratio, tile: snap.canvas };
    };
    const sideBar = await checkSide('bar');
    const sideDots = await checkSide('dots');

    // 3. ALL 13 Rebuilt Themes + Piano Gear Audit + 16-Tile Showcase Contact Sheet
    const THEMES = [
      { label: 'STANDARD', note: 'flat', deck: 'standard', hit: 'flash' },
      { label: 'PRISM', note: 'prism', deck: 'prism', hit: 'prism' },
      { label: 'SKY', note: 'sky', deck: 'sky', hit: 'sky' },
      { label: 'FIRE', note: 'fire', deck: 'fire', hit: 'fire' },
      { label: 'GPT', note: 'gpt', deck: 'gpt', hit: 'gpt' },
      { label: 'GEMINI', note: 'gemini', deck: 'gemini', hit: 'gemini' },
      { label: 'GROK', note: 'grok', deck: 'grok', hit: 'grok' },
      { label: 'CLAUDE', note: 'claude', deck: 'claude', hit: 'claude' },
      { label: 'AQUA', note: 'aqua', deck: 'aqua', hit: 'aqua' },
      { label: 'STEEL', note: 'steel', deck: 'steel', hit: 'steel' },
      { label: 'NOIR', note: 'noir', deck: 'noir', hit: 'noir' },
      { label: 'WIRE', note: 'wire', deck: 'wire', hit: 'wire' },
      { label: 'ASTRAL', note: 'astral', deck: 'astral', hit: 'astral' },
      { label: 'PIANO', note: 'flat', deck: 'piano', hit: 'flash' },
    ] as const;

    const themeAudit: Record<string, { loaded: boolean; whiteMean: number; whitePeak: number; blueMean: number; bluePeak: number }> = {};
    const tiles: { label: string; canvas: HTMLCanvasElement }[] = [];

    for (const th of THEMES) {
      const sk = withParts(BASE_SKIN, {
        note: th.note as never,
        side: 'bar',
        deck: th.deck as never,
        hit: th.hit as never,
      });
      const art = await loadSkinArt(sk);
      const t = makeTr(sk, art, mode4);
      const baseF = {
        timeMs: 5000,
        scroll,
        notes: [] as SessionNote[],
        heldNote: () => null,
        keyDown: () => false,
        barTimes,
        fever: { active: false, multiplier: 1, remaining: 0 },
        post: { state: null, washColor: [0.22, 0.89, 1] as const, moving: true },
      };
      t.tr.render(baseF, 1000);
      const empty = readDark(t.canvas).data;

      const taps = [mk(0, 0, 5240, 'tap'), mk(1, 1, 5240, 'tap')];
      t.tr.render({ ...baseF, notes: taps }, 1016);
      const bare = readDark(t.canvas).data;

      const fullNotes = [
        mk(0, 0, 5240, 'tap'),
        mk(1, 1, 5240, 'tap'),
        mk(2, 2, 4850, 'hold', 6000, true),
        mk(3, 3, 5180, 'hold', 6000, false),
      ];
      const actF = {
        ...baseF,
        notes: fullNotes,
        heldNote: (l: number) => (l === 2 ? 2 : null),
        keyDown: (l: number) => l === 2,
        post: {
          state: null,
          washColor: [0.22, 0.89, 1] as const,
          moving: true,
          audio: {
            subBass: 0.8,
            bass: 0.9,
            mid: 0.7,
            high: 0.65,
            onset: 0.85,
            energy: 0.85,
            bars: new Float32Array([0.85, 0.9, 0.8, 0.75, 0.7, 0.65, 0.6, 0.55]),
          },
        },
      };
      for (let i = 0; i < 6; i++) t.tr.render(actF, 1032 + i * 16);
      t.tr.hitEffect(1, laneColorsFor(sk, mode4)[1], 1130, 'max100');
      t.tr.holdTick(2, 1130);
      t.tr.render(actF, 1152);
      const snap = readDark(t.canvas);

      const whiteC = noteContrast(snap.data, bare, empty, 355, 515);
      const blueC = noteContrast(snap.data, bare, empty, 515, 640);
      const imgCount = Object.keys(art?.images ?? {}).length;
      const loaded =
        th.deck === 'piano'
          ? Boolean(art?.slots.hitBurst && art?.slots.hitHold && imgCount >= 2)
          : Boolean(art?.slots.hitBurst && art?.slots.hitHold && imgCount >= 3);
      themeAudit[th.label] = {
        loaded,
        whiteMean: whiteC.meanRatio,
        whitePeak: whiteC.peak90Ratio,
        blueMean: blueC.meanRatio,
        bluePeak: blueC.peak90Ratio,
      };
      tiles.push({ label: th.label, canvas: snap.canvas });
      t.tr.dispose();
    }

    tiles.push({ label: '6K+FX BAR', canvas: sideBar.tile });
    tiles.push({ label: '6K+FX DOTS', canvas: sideDots.tile });

    // Compose 4x4 Commercial Showcase Contact Sheet (2560x1440)
    const TW = 640;
    const TH = 360;
    const sheet = document.createElement('canvas');
    sheet.width = TW * 4;
    sheet.height = TH * 4;
    const sg = sheet.getContext('2d')!;
    sg.fillStyle = '#04060d';
    sg.fillRect(0, 0, sheet.width, sheet.height);
    tiles.forEach((tile, idx) => {
      const col = idx % 4;
      const row = Math.floor(idx / 4);
      const x = col * TW;
      const y = row * TH;
      // Crop center track nicely (x=240..1040, y=0..720 -> 800x720 centered inside 640x360)
      sg.drawImage(tile.canvas, 140, 0, 1000, 720, x + 70, y, 500, 360);
      sg.strokeStyle = 'rgba(55, 226, 255, 0.32)';
      sg.lineWidth = 2;
      sg.strokeRect(x + 1, y + 1, TW - 2, TH - 2);
      sg.fillStyle = 'rgba(5, 8, 18, 0.86)';
      sg.fillRect(x + 10, y + 10, 148, 30);
      sg.strokeStyle = 'rgba(124, 247, 255, 0.72)';
      sg.lineWidth = 1.5;
      sg.strokeRect(x + 10, y + 10, 148, 30);
      sg.fillStyle = '#eaf6ff';
      sg.font = 'bold 16px sans-serif';
      sg.fillText(tile.label, x + 20, y + 31);
    });

    return {
      judgeShiftPx1080,
      adjLane0,
      adjLane1,
      postRelease40msWithVfx,
      postRelease40msOff,
      sideBarRatio: sideBar.ratio,
      sideDotsRatio: sideDots.ratio,
      themeAudit,
      galleryPng: sheet.toDataURL('image/png'),
    };
  });

  saveDataUrl(`${SHOTS}/04-all-13-themes-gallery.png`, report.galleryPng);
  console.log('PHASE7D_AUDIT', JSON.stringify({ ...report, galleryPng: undefined }));

  expect(errors, errors.join('\n')).toEqual([]);
  expect(report.judgeShiftPx1080, `judgeShiftPx1080=${report.judgeShiftPx1080}`).toBeLessThan(1.0);
  expect(report.adjLane0.peak90Ratio, `adjLane0 peak90=${report.adjLane0.peak90Ratio}:1`).toBeGreaterThanOrEqual(7.0);
  expect(report.adjLane1.peak90Ratio, `adjLane1 peak90=${report.adjLane1.peak90Ratio}:1`).toBeGreaterThanOrEqual(7.0);
  expect(report.sideBarRatio.peakMaxRatio, `side/bar key WCAG=${report.sideBarRatio.peakMaxRatio}:1`).toBeGreaterThanOrEqual(7.0);
  expect(report.sideDotsRatio.peakMaxRatio, `side/dots key WCAG=${report.sideDotsRatio.peakMaxRatio}:1`).toBeGreaterThanOrEqual(7.0);
  // 3D Hold Vortex must not degrade post-hold-release readability beyond baseline key-beam fade
  expect(
    report.postRelease40msWithVfx,
    `postRelease40ms withVfx=${report.postRelease40msWithVfx} vs off=${report.postRelease40msOff}`,
  ).toBeGreaterThanOrEqual(report.postRelease40msOff - 0.3);

  expect(Object.keys(report.themeAudit).length).toBe(14);
  for (const [label, a] of Object.entries(report.themeAudit)) {
    expect(a.loaded, `${label} skin assets must decode cleanly`).toBe(true);
    expect(a.whitePeak, `${label} white note peak contrast=${a.whitePeak}:1`).toBeGreaterThanOrEqual(4.5);
    expect(a.bluePeak, `${label} blue note peak contrast=${a.bluePeak}:1`).toBeGreaterThanOrEqual(4.5);
  }
  expect(report.themeAudit.STANDARD.whitePeak, 'STANDARD white note peak90 >= 7:1').toBeGreaterThanOrEqual(7.0);
  expect(report.themeAudit.STANDARD.bluePeak, 'STANDARD blue note peak90 >= 7:1').toBeGreaterThanOrEqual(7.0);
});

test('Phase 7D Final WCAG 2.3.1 Gate: HI_SPEED 10 (500ms) x fire/flat long notes x Hold FX x reducedFlash ON/OFF (60fps 2s)', async ({
  page,
}) => {
  test.setTimeout(240_000);
  mkdirSync(SHOTS, { recursive: true });
  const errors = watchErrors(page);
  await page.goto('/');

  const matrix = await page.evaluate(async () => {
    const { TrackRenderer } = (await import('/src/render/TrackRenderer.ts' as string)) as typeof import('../src/render/TrackRenderer');
    const { ScrollModel } = (await import('/src/engine/scroll.ts' as string)) as typeof import('../src/engine/scroll');
    const { TempoMap } = (await import('/src/engine/tempo.ts' as string)) as typeof import('../src/engine/tempo');
    const { keyModes, cameraConfig } = (await import('/src/engine/config.ts' as string)) as typeof import('../src/engine/config');
    const { BASE_SKIN, laneColorsFor, withParts } = (await import('/src/render/skins.ts' as string)) as typeof import('../src/render/skins');
    const { loadSkinArt } = (await import('/src/render/skinArt.ts' as string)) as typeof import('../src/render/skinArt');
    type SessionNote = import('../src/engine/session').SessionNote;

    const W = 1280;
    const H = 720;
    const mode6fx = keyModes['6K+FX'];
    const cam = cameraConfig.presets[cameraConfig.default];
    const timing = { offsetMs: 0, tempoMap: [{ beat: 0, bpm: 200 }], meter: [{ measure: 0, beatsPerMeasure: 4 }] };
    const tempo = new TempoMap(timing);
    const barTimes = tempo.barLines(25_000);
    // HI_SPEED 10 = 500ms visible window
    const scrollFast = new ScrollModel({
      trackLength: cameraConfig.trackLength,
      visibleMs: 500,
      lift: 0,
      mode: 'time',
      timing,
      rate: 1,
      durationMs: 25_000,
    });

    const LIN = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const c = i / 255;
      LIN[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }

    const mk = (index: number, lane: number, t: number, endT: number, headDone: boolean): SessionNote => ({
      index,
      lane,
      t,
      type: 'hold',
      endT,
      ticks: [],
      nextTick: 0,
      headDone,
      tailDone: false,
      broken: false,
    });

    const out = document.createElement('canvas');
    out.width = W;
    out.height = H;
    const og = out.getContext('2d')!;
    const readDark = (src: HTMLCanvasElement) => {
      og.fillStyle = '#04060d';
      og.fillRect(0, 0, W, H);
      og.drawImage(src, 0, 0, W, H);
      return og.getImageData(0, 0, W, H).data;
    };

    /** Full ITU-R BT.1702 / WCAG 2.3.1 341x256 10-degree window flash counter at 60fps. */
    const runWcag = (renderFrame: (f: number) => Uint8ClampedArray, frames = 120, fps = 60) => {
      const DW = W >> 1;
      const DH = H >> 1;
      const n = DW * DH;
      const WIN_W = Math.round(341 / 2);
      const WIN_H = Math.round(256 / 2);
      const STRIDE = 16;
      const nx = Math.floor((DW - WIN_W) / STRIDE) + 1;
      const ny = Math.floor((DH - WIN_H) / STRIDE) + 1;
      const wcagThr = Math.round((341 * 256 * 0.25) / 4);

      const lum = new Float32Array(n);
      const ref = new Float32Array(n);
      const dir = new Int8Array(n);
      const lastT = new Int32Array(n).fill(-99);
      const recent = new Uint8Array(n);
      const integ = new Int32Array((DW + 1) * (DH + 1));
      const above = new Uint8Array(nx * ny);
      const events: number[][] = Array.from({ length: nx * ny }, () => []);
      let maxWindowCells = 0;

      for (let f = 0; f < frames; f++) {
        const px = renderFrame(f);
        for (let y = 0; y < DH; y++) {
          for (let x = 0; x < DW; x++) {
            let l = 0;
            for (const [ox, oy] of [
              [0, 0],
              [1, 0],
              [0, 1],
              [1, 1],
            ] as const) {
              const i = ((2 * y + oy) * W + 2 * x + ox) * 4;
              l += 0.2126 * LIN[px[i]] + 0.7152 * LIN[px[i + 1]] + 0.0722 * LIN[px[i + 2]];
            }
            lum[y * DW + x] = l / 4;
          }
        }
        for (let p = 0; p < n; p++) {
          const L = lum[p];
          if (f === 0) {
            ref[p] = L;
            dir[p] = 0;
            continue;
          }
          if (dir[p] >= 0) {
            if (L > ref[p]) ref[p] = L;
            else if (ref[p] - L >= 0.1 && L < 0.8) {
              dir[p] = -1;
              ref[p] = L;
              lastT[p] = f;
            }
          }
          if (dir[p] < 0 && lastT[p] !== f) {
            if (L < ref[p]) ref[p] = L;
            else if (L - ref[p] >= 0.1 && ref[p] < 0.8) {
              dir[p] = 1;
              ref[p] = L;
              lastT[p] = f;
            }
          }
          recent[p] = f - lastT[p] <= 1 ? 1 : 0;
        }
        integ.fill(0);
        for (let y = 0; y < DH; y++) {
          let row = 0;
          for (let x = 0; x < DW; x++) {
            row += recent[y * DW + x];
            integ[(y + 1) * (DW + 1) + x + 1] = integ[y * (DW + 1) + x + 1] + row;
          }
        }
        for (let wy = 0; wy < ny; wy++) {
          for (let wx = 0; wx < nx; wx++) {
            const x0 = wx * STRIDE;
            const y0 = wy * STRIDE;
            const a =
              integ[(y0 + WIN_H) * (DW + 1) + x0 + WIN_W] -
              integ[y0 * (DW + 1) + x0 + WIN_W] -
              integ[(y0 + WIN_H) * (DW + 1) + x0] +
              integ[y0 * (DW + 1) + x0];
            if (a > maxWindowCells) maxWindowCells = a;
            const w = wy * nx + wx;
            if (a >= wcagThr && !above[w]) {
              above[w] = 1;
              events[w].push(f);
            } else if (a < wcagThr * 0.5) {
              above[w] = 0;
            }
          }
        }
      }

      let maxTransPerSec = 0;
      for (const ev of events) {
        for (let i = 0; i < ev.length; i++) {
          let j = i;
          while (j < ev.length && ev[j] - ev[i] < fps) j++;
          if (j - i > maxTransPerSec) maxTransPerSec = j - i;
        }
      }
      return { maxWindowPx: maxWindowCells * 4, flashesPerSec: maxTransPerSec / 2 };
    };

    interface CaseSpec {
      id: string;
      note: 'fire' | 'flat';
      withHold: boolean;
      reducedFlash: boolean;
      fever: boolean;
      capture?: boolean;
    }

    const cases: CaseSpec[] = [
      { id: 'fast-fire-idle-normal', note: 'fire', withHold: false, reducedFlash: false, fever: false },
      { id: 'fast-fire-hold-normal', note: 'fire', withHold: true, reducedFlash: false, fever: false },
      { id: 'fast-fire-hold-reducedFlash', note: 'fire', withHold: true, reducedFlash: true, fever: false },
      { id: 'fast-flat-hold-normal', note: 'flat', withHold: true, reducedFlash: false, fever: false },
      { id: 'fast-flat-hold-reducedFlash', note: 'flat', withHold: true, reducedFlash: true, fever: false },
      { id: 'fast-fire-hold-fever5-normal', note: 'fire', withHold: true, reducedFlash: false, fever: true, capture: true },
      { id: 'fast-fire-hold-fever5-reducedFlash', note: 'fire', withHold: true, reducedFlash: true, fever: true },
    ];

    const results: Record<string, { maxWindowPx: number; flashesPerSec: number; reducedFlash: boolean }> = {};
    let stressPng = '';

    for (const c of cases) {
      const sk = withParts(BASE_SKIN, {
        note: c.note,
        side: 'bar',
        deck: c.note === 'fire' ? 'fire' : 'standard',
        hit: c.note === 'fire' ? 'fire' : 'flash',
      });
      const art = await loadSkinArt(sk);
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
        skin: sk,
        art: art ?? undefined,
        laneColors: laneColorsFor(sk, mode6fx),
        barLines: true,
        keyBeamLength: 1,
        hitEffectSize: 'normal',
        sideNotes: 'half',
        fxQuality: 'high',
        forcePostFx: true,
        still: false,
        reducedFlash: c.reducedFlash,
      });
      tr.resize(W, H);

      const notes: SessionNote[] = [
        mk(0, 1, 4800, 12000, c.withHold),
        mk(1, 2, 4800, 12000, c.withHold),
        mk(2, 3, 4800, 12000, false),
        mk(3, 4, 4800, 12000, false),
        mk(4, 5, 4800, 12000, c.withHold),
        mk(5, 6, 4800, 12000, false),
      ];
      // Warm up hold envelope
      for (let w = 0; w < 4; w++) {
        tr.render(
          {
            timeMs: 4920 + w * 16.67,
            scroll: scrollFast,
            notes,
            heldNote: (l) => (c.withHold && (l === 1 || l === 2 || l === 5) ? (l === 5 ? 4 : l - 1) : null),
            keyDown: (l) => c.withHold && (l === 1 || l === 2 || l === 5),
            barTimes,
            fever: { active: c.fever, multiplier: c.fever ? 5 : 1, remaining: c.fever ? 0.85 : 0 },
            post: { state: null, washColor: [0.22, 0.89, 1] as const, moving: true },
          },
          900 + w * 16.67,
        );
      }

      let lastTickIdx = -1;
      const r = runWcag(
        (f) => {
          const dtMs = f * (1000 / 60);
          const tMs = 5000 + dtMs;
          const perfNow = 1000 + dtMs;
          // 0.25-beat combo ticks at 200 BPM (every 75ms) + 200 BPM kick audio pulse
          const tickIdx = Math.floor(dtMs / 75);
          if (c.withHold && tickIdx > lastTickIdx) {
            lastTickIdx = tickIdx;
            tr.holdTick(1, perfNow);
            tr.holdTick(2, perfNow);
            tr.holdTick(5, perfNow);
          }
          const beatPhase = (dtMs % 300) / 300;
          const kick = beatPhase < 0.22 ? 1 - beatPhase / 0.22 : 0;
          const bars = new Float32Array([kick, kick, 0.65, 0.55, 0.5, 0.45, 0.4, 0.35]);
          tr.render(
            {
              timeMs: tMs,
              scroll: scrollFast,
              notes,
              heldNote: (l) => (c.withHold && (l === 1 || l === 2 || l === 5) ? (l === 5 ? 4 : l - 1) : null),
              keyDown: (l) => c.withHold && (l === 1 || l === 2 || l === 5),
              barTimes,
              fever: { active: c.fever, multiplier: c.fever ? 5 : 1, remaining: c.fever ? 0.85 : 0 },
              post: {
                state: null,
                washColor: [0.22, 0.89, 1] as const,
                moving: true,
                audio: { subBass: kick, bass: kick, mid: 0.55, high: 0.45, onset: kick, energy: 0.6 + 0.4 * kick, bars },
              },
            },
            perfNow,
          );
          const px = readDark(canvas);
          if (c.capture && f === 45) stressPng = out.toDataURL('image/png');
          return px;
        },
        120,
        60,
      );
      results[c.id] = { ...r, reducedFlash: c.reducedFlash };
      tr.dispose();
    }

    return { results, stressPng };
  });

  if (matrix.stressPng) saveDataUrl(`${SHOTS}/05-wcag-hi-speed-10-fire-hold-fever5.png`, matrix.stressPng);
  console.log('PHASE7D_WCAG_MATRIX', JSON.stringify(matrix.results));

  expect(errors, errors.join('\n')).toEqual([]);
  for (const [id, r] of Object.entries(matrix.results)) {
    expect(r.flashesPerSec, `${id}: WCAG flashes=${r.flashesPerSec}/s (maxWin=${r.maxWindowPx}px)`).toBeLessThanOrEqual(3.0);
    expect(r.maxWindowPx, `${id}: max 341x256 window=${r.maxWindowPx}px`).toBeLessThan(21_760);
    if (r.reducedFlash) {
      expect(r.flashesPerSec, `${id}: reducedFlash must stay <= 0.5/s`).toBeLessThanOrEqual(0.5);
      expect(r.maxWindowPx, `${id}: reducedFlash window must stay <= 11,000px`).toBeLessThanOrEqual(11_000);
    }
  }
});

test('Phase 7D Live Commercial Showcase: 4K Standard, 6K+FX Standard, Fire Theme, & Astral Theme with HUD non-overlap and 0 WebGL errors', async ({
  context,
  page,
}) => {
  test.setTimeout(240_000);
  mkdirSync(SHOTS, { recursive: true });
  const song = await stageSong(page);

  const runLiveShot = async (
    keyMode: '4K' | '6K+FX',
    parts: { note: string; side: string; deck: string; hit: string },
    outPath: string,
    waitFxVisual = false,
  ) => {
    const p = await context.newPage();
    const errors = watchErrors(p);
    await watchSources(p);
    await serveStageCharts(p, song);
    await p.addInitScript(
      (v) => localStorage.setItem('grg.settings.v1', JSON.stringify(v)),
      {
        lastKeyMode: keyMode,
        lastDifficulty: 'HARD',
        fxQuality: 'high',
        stageFx: 'high',
        stageBackdrop: true,
        fever: 'AUTO',
        fxSound: true,
        hudType: 'gear',
        parts,
      },
    );
    await pickStageSong(p, keyMode, 'HARD', '/?forcePostFx=1');
    await autoplay(p);
    await expect(p.getByTestId('play-screen')).toBeVisible({ timeout: 30_000 });
    await expect(p.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });
    await expect(p.locator('.play-canvas')).toHaveAttribute('data-post-fx', 'hdr');
    if (waitFxVisual) {
      await expect(p.locator('.play-canvas')).toHaveAttribute('data-fx-visual', /.+/, { timeout: 35_000 });
    } else {
      await expect
        .poll(async () => Number((await p.locator('.hud-combo-num').textContent()) ?? '0'), { timeout: 25_000 })
        .toBeGreaterThanOrEqual(20);
    }

    // Verify SCORE & MAX COMBO remain strictly above SPEED (non-overlapping HUD invariant)
    const boxes = await p.evaluate(() => {
      const rect = (sel: string) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom };
      };
      return {
        score: rect('.hud-score'),
        maxCombo: rect('.hud-max-combo'),
        speed: rect('.hud-speed'),
      };
    });
    expect(boxes.score && boxes.maxCombo && boxes.speed, 'HUD boxes must be visible').toBeTruthy();
    if (boxes.score && boxes.maxCombo && boxes.speed) {
      expect(boxes.score.bottom).toBeLessThanOrEqual(boxes.speed.top + 1);
      expect(boxes.maxCombo.bottom).toBeLessThanOrEqual(boxes.speed.top + 1);
    }

    await p.screenshot({ path: outPath });
    expect(errors, `${outPath}: ${errors.join('\n')}`).toEqual([]);
    await p.close();
  };

  await runLiveShot(
    '4K',
    { note: 'flat', side: 'bar', deck: 'standard', hit: 'flash' },
    `${SHOTS}/01-live-4k-standard-commercial.png`,
  );
  await runLiveShot(
    '6K+FX',
    { note: 'flat', side: 'bar', deck: 'standard', hit: 'flash' },
    `${SHOTS}/02-live-6kfx-standard-commercial.png`,
    true,
  );
  await runLiveShot(
    '4K',
    { note: 'fire', side: 'bar', deck: 'fire', hit: 'fire' },
    `${SHOTS}/03-live-4k-fire-theme.png`,
  );
  await runLiveShot(
    '4K',
    { note: 'astral', side: 'bar', deck: 'astral', hit: 'astral' },
    `${SHOTS}/06-live-4k-astral-theme.png`,
  );
});
