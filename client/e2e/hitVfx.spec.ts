import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { autoplay } from './songSelect';
import { pickStageSong, serveStageCharts, songAt, stageSong, watchSources, type StageChartOptions } from './stageSong';

const SHOTS = 'test-results/phase2-shots';

const earlyDrop: StageChartOptions = {
  alter: (chart) => {
    chart.sections = [
      { startBeat: 0, endBeat: 24, label: 'intro', group: 'A', energy: 0.1 },
      { startBeat: 24, endBeat: 88, label: 'chorus', group: 'B', energy: 1 },
      { startBeat: 88, endBeat: 290, label: 'verse', group: 'C', energy: 0.5 },
    ];
  },
};
const DROP_MS = 11_750;

function watchWebGlErrors(page: Page, allowContextLossNotice = false): string[] {
  const errors: string[] = [];
  page.on('console', (msg) => {
    const text = msg.text();
    if (allowContextLossNotice && /Context Lost|Context Restored/i.test(text)) return;
    if (/THREE\.WebGL|Shader Error|GL_INVALID|INVALID_FRAMEBUFFER|WebGL.*error/i.test(text)) errors.push(text);
  });
  page.on('pageerror', (err) => errors.push(String(err)));
  return errors;
}

function saveDataUrl(path: string, dataUrl: string): void {
  const b64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  writeFileSync(path, Buffer.from(b64, 'base64'));
}

async function startPlay(page: Page, settings: Record<string, unknown>, url = '/?forcePostFx=1'): Promise<void> {
  const song = await stageSong(page);
  await watchSources(page);
  await serveStageCharts(page, song, earlyDrop);
  await page.addInitScript((v) => localStorage.setItem('grg.settings.v1', JSON.stringify(v)), {
    lastKeyMode: '4K',
    lastDifficulty: 'HARD',
    ...settings,
  });
  await pickStageSong(page, '4K', 'HARD', url);
  await autoplay(page);
  await expect(page.getByTestId('play-screen')).toBeVisible();
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });
}

test('Phase 2 GPU pixel probe: 3D hit VFX grades, 3K chord amplification, 1024+ sparks, shader beams, judge ripple & safety', async ({
  page,
}) => {
  mkdirSync(SHOTS, { recursive: true });
  const glErrors = watchWebGlErrors(page);
  await page.goto('/');

  const res = await page.evaluate(async () => {
    const { runHitVfxProbe } = (await import('/e2e/hitVfxProbe.ts' as string)) as typeof import('./hitVfxProbe');
    return await runHitVfxProbe();
  });

  // Save visual proof screenshots for review
  saveDataUrl(`${SHOTS}/01-grade-max100.png`, res.max100.png);
  saveDataUrl(`${SHOTS}/02-grade-max90.png`, res.max90.png);
  saveDataUrl(`${SHOTS}/03-grade-good.png`, res.good.png);
  saveDataUrl(`${SHOTS}/04-grade-miss.png`, res.miss.png);
  saveDataUrl(`${SHOTS}/05-chord-3k-burst.png`, res.chord.png);
  saveDataUrl(`${SHOTS}/06-shader-key-beams.png`, res.keyBeam.png);

  expect(glErrors, glErrors.join('\n')).toEqual([]);
  expect(res.vfxAssetsLoaded, '1K WebP VFX texture atlases should decode cleanly').toBe(true);
  console.log('Isolated hit', res.isolatedHit);
  expect(res.isolatedHit.opposite).toBeGreaterThan(res.isolatedHit.empty * 0.9);
  expect(res.isolatedHit.same).toBeLessThan(res.isolatedHit.empty * 0.8);

  // 1) Judgement-grade visual differentiation: MAX 100% > MAX 90% > GOOD, and distinct crimson MISS
  expect(res.max100.impactLift, JSON.stringify(res.max100)).toBeGreaterThan(res.max90.impactLift);
  expect(res.max90.impactLift, JSON.stringify(res.max90)).toBeGreaterThan(res.good.impactLift);
  expect(res.good.impactLift, JSON.stringify(res.good)).toBeGreaterThan(4);

  // Vertical 3D light pillar clearly projects above judge line on MAX 100% / MAX 90%, absent on GOOD / MISS
  expect(res.max100.pillarLift).toBeGreaterThan(res.max90.pillarLift);
  expect(res.max90.pillarLift).toBeGreaterThan(res.good.pillarLift + 2);
  expect(res.max100.activePillars).toBeGreaterThanOrEqual(1);
  expect(res.good.activePillars).toBe(0);
  expect(res.miss.activePillars).toBe(0);

  // Horizontal anamorphic optical flare reaches across adjacent lanes on MAX 100% > MAX 90% > GOOD
  expect(res.max100.flareSpanLift).toBeGreaterThan(res.good.flareSpanLift + 2);
  expect(res.max100.activeFlares).toBeGreaterThanOrEqual(1);
  expect(res.good.activeFlares).toBe(0);

  // Spark emission hierarchy
  expect(res.max100.emittedSparks).toBeGreaterThan(res.max90.emittedSparks);
  expect(res.max90.emittedSparks).toBeGreaterThan(res.good.emittedSparks);
  expect(res.good.emittedSparks).toBeGreaterThan(0);

  // MISS crimson warning ring & downward shards (red-dominant delta, zero upward pillar)
  expect(res.miss.deltaR, JSON.stringify(res.miss)).toBeGreaterThan(res.miss.deltaG + 8);
  expect(res.miss.deltaR, JSON.stringify(res.miss)).toBeGreaterThan(res.miss.deltaB + 8);
  expect(res.miss.emittedSparks).toBeGreaterThan(0);

  // 2) 3-Lane Simultaneous Chord Amplification + Note Readability Preservation
  expect(res.chord.lastChordCount).toBe(3);
  expect(res.chord.activeFlares).toBe(4); // 3 lane flares + exactly one bridge
  expect(res.chord.gapLaneLift, JSON.stringify(res.chord)).toBeGreaterThan(res.chord.singleLaneGapLift + 5);
  expect(res.chord.noteContrastAboveJudge, 'falling note 85ms above judge line must remain crisp during 3K chord').toBeGreaterThan(60);

  // 3) 1,024+ GPU Instanced Spark Ring-Buffer Wrap
  expect(res.sparkStress.capacity).toBeGreaterThanOrEqual(1024);
  expect(res.sparkStress.emittedTotal).toBeGreaterThanOrEqual(1200);
  expect(res.sparkStress.activeAfterBurst).toBe(true);

  // 4) Multi-Layer GLSL Shader Key Beams + SUDDEN+ World-Z Clipping
  expect(res.keyBeam.pressedLift, JSON.stringify(res.keyBeam)).toBeGreaterThan(15);
  expect(res.keyBeam.unpressedDiff).toBeLessThan(4);
  expect(res.keyBeam.underSuddenLift, 'SUDDEN+ cover must clip shader key beam cleanly').toBeLessThan(4);

  // 5) Judge-Line Localized Plasma Ripple Wave Propagation & 0px Vertical Shift
  expect(res.judgeRipple.activeRipples).toBe(true);
  expect(res.judgeRipple.remoteLaneLift, JSON.stringify(res.judgeRipple)).toBeGreaterThan(3);
  expect(res.judgeRipple.judgeLineVerticalShiftPx, 'judge-line ripple must never shift judge line vertically').toBeLessThan(1.0);

  // 6) hitEffectSize: 'off' & reducedFlash safety (pillars & flares disabled under reducedFlash)
  expect(res.safety.offEmittedSparks).toBe(0);
  expect(res.safety.offActiveEffects).toBe(0);
  expect(res.safety.offMaxPixelDiff).toBe(0);
  expect(res.safety.reducedImpactLift).toBeLessThan(res.max100.impactLift * 0.9);
  expect(res.safety.reducedActivePillars).toBe(0);
  expect(res.safety.reducedActiveFlares).toBe(0);
});

for (const reducedFlash of [false, true]) test(`A held key lights its lane up to the next note in it, in a white lane and a blue one${reducedFlash ? ' (reducedFlash)' : ''}`, async ({ page }) => {
  await page.goto('/');
  const rows = await page.evaluate(async (reduced) => {
    const mod = (await import('/e2e/hitVfxProbe.ts' as string)) as typeof import('./hitVfxProbe');
    await mod.loadVfxImages();
    return mod.runHeldBeamProbe(reduced);
  }, reducedFlash);
  console.log('held beam lift', JSON.stringify(rows));
  // all of the beam once went out while a note was near: a lift of 1 to 2, and 10 to 17 with none coming
  for (const row of rows) expect(row.lift, JSON.stringify(row)).toBeGreaterThan(reducedFlash ? 30 : 50);
});

for (const [keyMode, visibleMs, action] of [
  ['4K', 1250, 'held'], ['6K+FX', 1250, 'held'], ['6K+FX', 500, 'held'], ['6K+FX', 1250, 'release'],
] as const) {
  test(`Held key contrast: ${keyMode}, ${visibleMs}ms, ${action}, single and stacked hits`, async ({ page }) => {
    const errors = watchWebGlErrors(page);
    await page.goto('/');
    const rows = await page.evaluate(async ({ mode, visible, action }) => {
      const mod = (await import('/e2e/hitVfxProbe.ts' as string)) as typeof import('./hitVfxProbe');
      await mod.loadVfxImages();
      return mod.runSameLaneContrastProbe(mode, action, visible);
    }, { mode: keyMode, visible: visibleMs, action });
    expect(errors).toEqual([]);
    expect(rows).toHaveLength(9);
    console.log(keyMode, 'above/below/bare below', rows.map((r) => [r.ratio, r.lowerRatio, r.lowerBare].join('/')).join(' '));
    for (const row of rows) {
      const minimum = row.ahead <= 40 ? 4.5 : 7;
      expect(row.ratio, JSON.stringify(row)).toBeGreaterThanOrEqual(minimum);
      expect(row.lowerRatio, JSON.stringify(row)).toBeGreaterThanOrEqual(minimum);
    }
  });
}

test('Phase 2 same-lane oncoming note WCAG contrast (>= 4.5:1 @40ms, >= 7.0:1 @60ms/90ms) & reducedFlash WCAG 2.3.1 10-degree flash window', async ({
  page,
}) => {
  const glErrors = watchWebGlErrors(page);
  await page.goto('/');

  const { vfxLoaded, contrastRows, flashRows, coverRows } = await page.evaluate(async () => {
    const mod = (await import('/e2e/hitVfxProbe.ts' as string)) as typeof import('./hitVfxProbe');
    // measured with the webps a play draws with, not the painted fallbacks a renderer starts on
    const vfxLoaded = await mod.loadVfxImages();
    return {
      vfxLoaded,
      contrastRows: mod.runSameLaneContrastProbe(),
      flashRows: mod.runWcagFlashWindowProbe(),
      coverRows: mod.runCoverHitPreserveProbe(),
    };
  });

  expect(glErrors, glErrors.join('\n')).toEqual([]);
  expect(vfxLoaded, 'the four VFX webps decode, so the probes below draw with them').toBe(true);

  // P1: Oncoming blue note on the SAME struck lane stays sharply readable after MAX 100% hit
  expect(contrastRows.length).toBe(9);
  for (const row of contrastRows) {
    const minRatio = row.ahead <= 40 ? 4.5 : 7.0;
    expect(row.lowerRatio, JSON.stringify(row)).toBeGreaterThanOrEqual(minRatio);
    expect(
      row.ratio,
      `same-lane contrast ahead=${row.ahead}ms after=${row.after}ms: ratio=${row.ratio}:1 (bare=${row.bareRatio}:1)`,
    ).toBeGreaterThanOrEqual(minRatio);
  }

  // P2: reducedFlash 10-degree sliding-window flash area stays at or below Phase 1 baseline (~11,000px vs 21,824px WCAG limit)
  const singleRf = flashRows.filter((r) => r.label === 'single rf');
  const chord4Rf = flashRows.filter((r) => r.label === 'chord4 rf');
  expect(singleRf.length).toBe(4);
  expect(chord4Rf.length).toBe(4);
  for (const r of singleRf) {
    expect(r.win341, `single rf @${r.after}ms win341=${r.win341}`).toBeLessThanOrEqual(4_000);
  }
  for (const r of chord4Rf) {
    expect(r.win341, `chord4 rf @${r.after}ms win341=${r.win341}`).toBeLessThanOrEqual(11_000);
    expect(r.win427, `chord4 rf @${r.after}ms win427=${r.win427}`).toBeLessThanOrEqual(13_500);
  }
  // with the keys down as well: the beams add next to nothing (CALM_LIGHT), and the whole stays under the WCAG limit
  console.log('reducedFlash window', JSON.stringify(flashRows));
  const heldRf = flashRows.filter((r) => r.label === 'chord4 rf held');
  expect(heldRf.length).toBe(4);
  for (const r of heldRf) {
    expect(r.win341, `chord4 rf held @${r.after}ms win341=${r.win341}`).toBeLessThanOrEqual(17_000);
  }

  // Cover preservation: HIDDEN+ 20% and SUDDEN+ 30% preserve >= 95% of 3D hit VFX pixels at/below the judge line (y >= 486)
  for (const after of [40, 100]) {
    const base = coverRows.find((r) => r.hidden === 0 && r.sudden === 0 && r.after === after)!;
    const h20 = coverRows.find((r) => r.hidden === 0.2 && r.sudden === 0 && r.after === after)!;
    const s30 = coverRows.find((r) => r.hidden === 0 && r.sudden === 0.3 && r.after === after)!;
    // (enough of the hits to compare; the line under them turns their colour, and is no brighter for it)
    expect(base.liftedBelow, `base @${after}ms`).toBeGreaterThan(10_000);
    expect(
      h20.liftedBelow,
      `HIDDEN+ 20% @${after}ms liftedBelow=${h20.liftedBelow} vs base=${base.liftedBelow}`,
    ).toBeGreaterThanOrEqual(base.liftedBelow * 0.95);
    expect(
      s30.liftedBelow,
      `SUDDEN+ 30% @${after}ms liftedBelow=${s30.liftedBelow} vs base=${base.liftedBelow}`,
    ).toBeGreaterThanOrEqual(base.liftedBelow * 0.95);
  }
});

test('Phase 2 live gameplay E2E: active 3D hit VFX + shader beams + HDR bloom with zero WebGL errors', async ({ page }) => {
  mkdirSync(SHOTS, { recursive: true });
  const glErrors = watchWebGlErrors(page);
  await startPlay(page, { fxQuality: 'high', stageFx: 'high', stageBackdrop: true, hitEffectSize: 'normal' });
  const canvas = page.locator('.play-canvas');
  await expect(canvas).toHaveAttribute('data-post-fx', 'hdr');
  await expect(page.locator('svg.stage-defs')).toHaveCount(0);

  // Capture drop impact and dense mid-chorus autoplay with live 3D hit VFX & shader beams
  await expect(canvas).toHaveAttribute('data-stage-scene', 'peak', { timeout: 30_000 });
  await page.screenshot({ path: `${SHOTS}/07-live-play-vfx-drop.png` });

  await songAt(page, DROP_MS + 2400);
  await page.screenshot({ path: `${SHOTS}/08-live-play-vfx-chorus.png` });

  expect(glErrors, glErrors.join('\n')).toEqual([]);
});

test('Phase 2 WebGL context loss & recovery preserves HDR + 3D hit VFX textures cleanly', async ({
  browserName,
  browser: _unused,
  playwright,
  baseURL,
}, testInfo) => {
  test.skip(browserName !== 'chromium', 'CDP Browser.crashGpuProcess is Chromium-only');
  const launchOpts = testInfo.project.use.launchOptions ?? {};
  const args = [...(launchOpts.args ?? []), '--disable-domain-blocking-for-3d-apis'];
  const browser = await playwright.chromium.launch({ ...launchOpts, args });
  try {
    const context = await browser.newContext({ baseURL });
    const page = await context.newPage();
    const glErrors = watchWebGlErrors(page, true);
    await startPlay(page, { fxQuality: 'high', stageFx: 'high', stageBackdrop: true, hitEffectSize: 'normal' });
    const canvas = page.locator('.play-canvas');
    await expect(canvas).toHaveAttribute('data-post-fx', 'hdr');

    // Advance into active notes so Phase 2 VFX pools & textures are actively rendering
    await songAt(page, 4000);
    expect(glErrors, `before GPU crash:\n${glErrors.join('\n')}`).toEqual([]);
    await canvas.evaluate((el) => delete (el as HTMLCanvasElement).dataset.recoveredMs);
    await page.evaluate(() => {
      const w = window as unknown as { __lost?: boolean };
      w.__lost = false;
      document.querySelector('canvas.play-canvas')?.addEventListener('webglcontextlost', () => (w.__lost = true), { once: true });
    });

    const cdp = await browser.newBrowserCDPSession();
    await cdp.send('Browser.crashGpuProcess');

    await expect.poll(() => page.evaluate(() => (window as unknown as { __lost?: boolean }).__lost === true), { timeout: 15_000 }).toBe(true);
    await expect
      .poll(async () => {
        const ms = await canvas.getAttribute('data-recovered-ms');
        return ms !== null && Number(ms) > 0;
      }, { timeout: 30_000 })
      .toBe(true);
    await expect(canvas).toHaveAttribute('data-post-fx', 'hdr');

    // Discard transient VALIDATE_STATUS errors emitted mid-crash on the dying context before adopt(),
    // then verify zero WebGL/shader/texture errors while rendering after recovery
    glErrors.length = 0;
    await songAt(page, 6200);
    expect(glErrors, `after recovery:\n${glErrors.join('\n')}`).toEqual([]);
    await context.close();
  } finally {
    await browser.close();
  }
});
