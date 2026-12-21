import { expect, test } from '@playwright/test';
import type { ShotCue, ShotMode } from '../src/stage/show';
import type { StageVelocityWcagConfig } from './cyberStageProbe';

function lens(mode: ShotMode, t0: number, from: number, to: number): ShotCue {
  return {
    t0, t1: t0 + 2600, mode, poiFrom: from, poiTo: to,
    zoomFrom: 1.75, zoomTo: 2.25, tiltX: 0.24, tiltY: -0.26,
    angleDeg: mode === 7 ? 13 : 2, grade: mode === 7 ? 0.65 : 0,
    transMs: 130, whip: true, whipDirX: 0.8, whipDirY: 0.6,
  };
}

test('all nine lenses preserve a continuous left-to-right print across the lane', async ({ page }) => {
  await page.goto('/');
  const samples = Array.from({ length: 9 }, (_, i) => lens(i as ShotMode, 0, 5, 5));
  for (const framing of ['chorusIn', 'chorusOut'] as const) {
    for (const mode of [4, 5, 6, 7, 8] as const) samples.push({ ...lens(mode, 0, 5, 5), framing, grade: 0 });
  }
  const views = await page.evaluate(async (samples) => {
    const { StageBackdrop } = (await import('/src/stage/backdrop.ts' as string)) as typeof import('../src/stage/backdrop');
    const { restState } = (await import('/src/stage/sample.ts' as string)) as typeof import('../src/stage/sample');
    const print = document.createElement('canvas');
    print.width = print.height = 512;
    const ctx = print.getContext('2d')!;
    const ramp = ctx.createLinearGradient(0, 0, 512, 0);
    ramp.addColorStop(0, '#f01010');
    ramp.addColorStop(1, '#1010f0');
    ctx.fillStyle = ramp;
    ctx.fillRect(0, 0, 512, 512);
    const bg = new StageBackdrop({ coverUrl: print.toDataURL(), seed: 43, brightness: 0.35, always: true });
    try {
      bg.resize(640, 360);
      for (let i = 0; i < 100 && bg.canvas.dataset.picture !== 'jacket'; i++) await new Promise(r => setTimeout(r, 25));
      if (bg.canvas.dataset.picture !== 'jacket') throw new Error('test jacket did not load');
      const gl = bg.canvas.getContext('webgl2')!;
      const w = bg.canvas.width;
      const row = new Uint8Array(w * 4);
      return samples.map((shot) => {
        const s = restState();
        s.backdrop = s.backdropFrom = shot.mode >= 4 ? 'kaleido' : 'prism';
        s.glow = 0.75;
        s.shot.current = shot;
        s.shot.progress = 0.4;
        for (let i = 0; i < 6; i++) bg.draw(s, 1000, false);
        gl.readPixels(0, Math.floor(bg.canvas.height / 2), w, 1, gl.RGBA, gl.UNSIGNED_BYTE, row);
        // Chromaticity cancels the vignette. A mirrored or doubled crop
        // reverses the ramp or introduces a discontinuity near the lane.
        const red = (x: number) => row[4*x] / Math.max(1, row[4*x] + row[4*x+2]);
        let jump = 0, reversal = 0;
        const left = Math.round(0.12 * w), right = w - left;
        for (let x = left + 1; x <= right; x++) {
          jump = Math.max(jump, Math.abs(red(x) - red(x-1)));
          if (x >= left + 16) reversal = Math.max(reversal, red(x) - red(x-16));
        }
        return { mode: shot.mode, framing: shot.framing, span: red(left) - red(right), jump, reversal, error: gl.getError() };
      });
    } finally {
      bg.dispose();
    }
  }, samples);
  for (const v of views) {
    const label = JSON.stringify(v);
    expect(v.error, label).toBe(0);
    expect(v.span, label).toBeGreaterThan(0.055);
    expect(v.jump, label).toBeLessThan(0.035);
    expect(v.reversal, label).toBeLessThan(0.035);
  }
  // At 40% of a shot the pull-back should already reveal more of the print.
  for (const v of views.filter(v => v.framing === 'chorusOut')) {
    const push = views.find(p => p.mode === v.mode && p.framing === 'chorusIn')!;
    expect(v.span, JSON.stringify([push, v])).toBeGreaterThan(push.span);
  }
});

test('checkerboard during a beat zoom, pan and moving lens stays inside the flash limits', async ({ page }) => {
  test.setTimeout(600_000);
  await page.goto('/');
  for (const [brightness, reducedFlash, chorus] of [
    [0.35, false, false], [1, false, false], [0.72, true, false],
    [0.35, false, true], [1, false, true], [0.72, true, true],
  ] as const) {
    const shots = [lens(5, 0, 0, 3), lens(8, 2600, 2, 4)];
    if (chorus) {
      shots[0].framing = 'chorusOut';
      shots[1].framing = 'chorusIn';
    }
    if (reducedFlash) {
      shots[1].whip = false;
      shots[1].transMs = 450;
    }
    const cfg: StageVelocityWcagConfig = {
      name: (chorus ? 'chorus-cover-' : 'moving-cover-') + brightness, shots, brightness, reducedFlash, scene: 'kaleido',
      cover: 'jacket', jacket: 'checker', stageSpeed: 2.5, peakCamera: true, bpm: 180,
    };
    const report = await page.evaluate(async (cfg) => {
      const mod = (await import('/e2e/cyberStageProbe.ts' as string)) as typeof import('./cyberStageProbe');
      return mod.runDefaultBrightnessWcagCase(cfg);
    }, cfg);
    console.log(report.name, report.flashesPerSec, report.maxConcurrentPx);
    expect(report.flashesPerSec, report.name).toBeLessThanOrEqual(reducedFlash ? 1 : 2);
  }
});
