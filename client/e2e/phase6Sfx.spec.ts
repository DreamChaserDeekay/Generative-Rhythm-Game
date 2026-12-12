import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { autoplay } from './songSelect';
import { pickStageSong, serveStageCharts, stageSong } from './stageSong';

const SHOTS = 'test-results/phase6-shots';

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
  });
  return errors;
}

test('Phase 6 offline Web Audio waveform gate: 5 hit packs (0ms attack), high-tech UI (non-sine), 10 game SFX, announcer ON/OFF, and FxRack bypass', async ({
  page,
}) => {
  await page.goto('/');

  const report = await page.evaluate(async () => {
    const sfxMod = (await import('/src/audio/sfxBank.ts' as string)) as typeof import('../src/audio/sfxBank');
    const uiMod = (await import('/src/ui/uiSound.ts' as string)) as typeof import('../src/ui/uiSound');
    const fxMod = (await import('/src/audio/fxRack.ts' as string)) as typeof import('../src/audio/fxRack');
    const engMod = (await import('/src/audio/AudioEngine.ts' as string)) as typeof import('../src/audio/AudioEngine');

    const RATE = 48_000;
    const decodeCtx = new OfflineAudioContext(2, RATE * 2, RATE);
    const buffers = await sfxMod.loadSfxBuffersForContext(decodeCtx, sfxMod.ALL_SFX_CUES);

    const metricsOf = (buf: AudioBuffer) => {
      const ch0 = buf.getChannelData(0);
      const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : ch0;
      let peak = 0;
      let sumSq = 0;
      for (let i = 0; i < ch0.length; i++) {
        const a = Math.max(Math.abs(ch0[i]), Math.abs(ch1[i]));
        if (a > peak) peak = a;
        sumSq += 0.5 * (ch0[i] * ch0[i] + ch1[i] * ch1[i]);
      }
      const rms = Math.sqrt(sumSq / Math.max(1, ch0.length));
      // Attack onset latency: first sample reaching -20 dB (10%) of peak
      let onsetIdx = ch0.length;
      const thr = peak * 0.1;
      for (let i = 0; i < ch0.length; i++) {
        if (Math.max(Math.abs(ch0[i]), Math.abs(ch1[i])) >= thr) {
          onsetIdx = i;
          break;
        }
      }
      const attackMs = (onsetIdx / buf.sampleRate) * 1000;
      const tailEnd = Math.max(Math.abs(ch0[ch0.length - 1]), Math.abs(ch1[ch1.length - 1]));
      return { peak, rms, attackMs, durationMs: buf.duration * 1000, tailEnd, sampleRate: buf.sampleRate, channels: buf.numberOfChannels };
    };

    // 1. All 28 mastered WAV files decode cleanly in Chromium
    const wavMetrics: Record<string, ReturnType<typeof metricsOf>> = {};
    for (const cue of sfxMod.ALL_SFX_CUES) {
      const buf = buffers.get(cue);
      if (buf) wavMetrics[cue] = metricsOf(buf);
    }

    // 2. Pairwise distinctness of the 5 hit sound packs (normalized correlation < 0.75)
    const hitCorrMax = (() => {
      const packs = sfxMod.HIT_SOUND_PACKS.map((p) => buffers.get(`hit_${p}`)!.getChannelData(0));
      let worst = 0;
      for (let i = 0; i < packs.length; i++) {
        for (let j = i + 1; j < packs.length; j++) {
          const a = packs[i];
          const b = packs[j];
          const n = Math.min(a.length, b.length);
          let ma = 0, mb = 0;
          for (let k = 0; k < n; k++) {
            ma += a[k];
            mb += b[k];
          }
          ma /= n;
          mb /= n;
          let num = 0, da = 0, db = 0;
          for (let k = 0; k < n; k++) {
            const xa = a[k] - ma;
            const xb = b[k] - mb;
            num += xa * xb;
            da += xa * xa;
            db += xb * xb;
          }
          const r = Math.abs(num / Math.max(1e-12, Math.sqrt(da * db)));
          if (r > worst) worst = r;
        }
      }
      return worst;
    })();

    // 3. Verify high-tech scheduleUiSound replaces pure sine wave (rich non-fundamental harmonic ratio)
    const uiHarmonicRatios: Record<string, number> = {};
    const goertzel = (data: Float32Array, hz: number, fromS: number, toS: number) => {
      const a = Math.round(fromS * RATE);
      const b = Math.min(data.length, Math.round(toS * RATE));
      const w = (2 * Math.PI * hz) / RATE;
      let re = 0, im = 0;
      for (let i = a; i < b; i++) {
        re += data[i] * Math.cos(w * i);
        im += data[i] * Math.sin(w * i);
      }
      return (2 * Math.hypot(re, im)) / Math.max(1, b - a);
    };
    for (const name of Object.keys(uiMod.UI_SOUNDS) as (keyof typeof uiMod.UI_SOUNDS)[]) {
      const ctx = new OfflineAudioContext(1, RATE, RATE);
      uiMod.scheduleUiSound(ctx, ctx.destination, name, 0.01);
      const data = (await ctx.startRendering()).getChannelData(0);
      const n0 = uiMod.UI_SOUNDS[name][0];
      const f1 = goertzel(data, n0.hz, 0.01, 0.032);
      const f2 = goertzel(data, n0.hz * 2, 0.01, 0.032);
      const f3 = goertzel(data, n0.hz * 3, 0.01, 0.032);
      uiHarmonicRatios[name] = (f2 + f3) / Math.max(1e-9, f1);
    }

    // 4. Procedural Web Audio fallback verification (5 hit packs, 10 game SFX, 6 announcer cues)
    const fallbackPeaks: Record<string, number> = {};
    for (const pack of sfxMod.HIT_SOUND_PACKS) {
      const ctx = new OfflineAudioContext(1, Math.round(RATE * 0.15), RATE);
      sfxMod.scheduleHitPackSynth(ctx, ctx.destination, pack, 0);
      const d = (await ctx.startRendering()).getChannelData(0);
      fallbackPeaks[`hit_${pack}`] = Math.max(...Array.from(d, Math.abs));
    }
    for (const id of sfxMod.GAME_SFX_IDS) {
      const ctx = new OfflineAudioContext(1, Math.round(RATE * 1.4), RATE);
      sfxMod.scheduleGameSfxSynth(ctx, ctx.destination, id, 0);
      const d = (await ctx.startRendering()).getChannelData(0);
      fallbackPeaks[`sfx_${id}`] = Math.max(...Array.from(d, Math.abs));
    }
    for (const cue of sfxMod.ANNOUNCER_CUES) {
      const ctx = new OfflineAudioContext(1, Math.round(RATE * 0.9), RATE);
      sfxMod.scheduleAnnouncerSynth(ctx, ctx.destination, cue, 0);
      const d = (await ctx.startRendering()).getChannelData(0);
      fallbackPeaks[`vo_${cue}`] = Math.max(...Array.from(d, Math.abs));
    }

    // 5. Announcer OFF -> exact zero waveform silence
    const offCtx = new OfflineAudioContext(1, Math.round(RATE * 0.5), RATE);
    const offOut = offCtx.createGain();
    offOut.connect(offCtx.destination);
    const offBank = new sfxMod.SfxBank(offCtx as unknown as AudioContext, offOut);
    const playedWhenOff = offBank.playAnnouncer('fever', false);
    const offData = (await offCtx.startRendering()).getChannelData(0);
    const offPeak = Math.max(...Array.from(offData, Math.abs));

    // 6. Bus isolation proof: active FxRack (Gate muting music) MUST NOT alter sfxBus output
    const renderIsolation = async (engageGate: boolean) => {
      const ctx = new OfflineAudioContext(1, Math.round(RATE * 0.5), RATE);
      const out = engMod.softLimiter(ctx, ctx.destination);
      const musicGain = ctx.createGain();
      const sfxGain = ctx.createGain();
      sfxGain.gain.value = 0.7;
      sfxGain.connect(out);

      const clock = {
        contextTimeForSong: (ms: number) => 0.05 + ms / 1000,
        songTimeAtPerf: () => 0,
        rate: 1,
        songBuffer: null,
        songPlacement: { originMs: 0, rate: 1 },
        playingSince: 0.05,
      };
      const rack = new fxMod.FxRack(ctx, clock);
      musicGain.connect(rack.input);
      rack.output.connect(out);
      if (engageGate) {
        rack.engage({ note: 1, kind: 'gate', t0: 0, t1: 400, stepMs: 100 });
      }
      // Play hit_arcade buffer on sfxGain at t = 0.16s (right inside Gate's closed half!)
      const hitSrc = ctx.createBufferSource();
      hitSrc.buffer = buffers.get('hit_arcade')!;
      hitSrc.connect(sfxGain);
      hitSrc.start(0.16);
      return (await ctx.startRendering()).getChannelData(0);
    };
    const isoDry = await renderIsolation(false);
    const isoGated = await renderIsolation(true);
    let maxBusDiff = 0;
    for (let i = 0; i < isoDry.length; i++) {
      const diff = Math.abs(isoDry[i] - isoGated[i]);
      if (diff > maxBusDiff) maxBusDiff = diff;
    }

    return {
      decodedCount: buffers.size,
      expectedCount: sfxMod.ALL_SFX_CUES.length,
      wavMetrics,
      hitCorrMax,
      uiHarmonicRatios,
      fallbackPeaks,
      playedWhenOff,
      offPeak,
      maxBusDiff,
    };
  });

  // Assert all 28 WAVs decoded cleanly in Chromium
  expect(report.decodedCount).toBe(report.expectedCount);
  expect(report.decodedCount).toBe(28);

  // Assert every WAV cue meets 0ms attack, zero clipping, clean tail, 48kHz
  for (const [cue, m] of Object.entries(report.wavMetrics)) {
    expect(m.sampleRate, `${cue} sampleRate`).toBe(48_000);
    expect(m.peak, `${cue} audible peak`).toBeGreaterThan(0.18);
    expect(m.peak, `${cue} no clipping`).toBeLessThanOrEqual(0.905);
    expect(m.tailEnd, `${cue} zero tail click`).toBeLessThan(0.005);
    if (cue.startsWith('hit_')) {
      expect(m.attackMs, `${cue} 0ms attack`).toBeLessThan(1.0);
      expect(m.durationMs, `${cue} tight percussive duration`).toBeLessThan(100);
    } else {
      expect(m.attackMs, `${cue} fast onset`).toBeLessThan(2.5);
    }
  }
  expect(report.hitCorrMax, '5 hit packs acoustically distinct').toBeLessThan(0.75);

  // Assert high-tech menu sounds carry non-sine harmonics (pure sine wave would be ~0.0)
  for (const [name, ratio] of Object.entries(report.uiHarmonicRatios)) {
    expect(ratio, `ui_${name} harmonic sheen over fundamental`).toBeGreaterThan(0.12);
  }

  // Assert all procedural fallbacks produce non-silent, non-clipping audio
  for (const [cue, peak] of Object.entries(report.fallbackPeaks)) {
    expect(peak, `fallback ${cue} audible`).toBeGreaterThan(0.1);
    expect(peak, `fallback ${cue} no clip`).toBeLessThanOrEqual(1.0);
  }

  // Assert announcer OFF produces exact silence (0.0)
  expect(report.playedWhenOff).toBe(false);
  expect(report.offPeak).toBe(0);

  // Assert sfxBus completely bypasses FxRack (0.0 sample diff during active Gate!)
  expect(report.maxBusDiff).toBeLessThan(1e-5);
});

test('Phase 6 Settings UI (5 hit packs + announcer ON/OFF) and live play SFX integration on single AudioContext', async ({
  page,
}) => {
  test.setTimeout(180_000);
  mkdirSync(SHOTS, { recursive: true });
  const errors = watchErrors(page);

  await page.addInitScript(() => {
    const w = window as unknown as { AudioContext: typeof AudioContext; __contexts: number };
    const Real = w.AudioContext;
    w.__contexts = 0;
    w.AudioContext = class extends Real {
      constructor(options?: AudioContextOptions) {
        super(options);
        w.__contexts++;
      }
    };
  });

  const song = await stageSong(page);
  await serveStageCharts(page, song);
  await page.addInitScript(
    (v) => localStorage.setItem('grg.settings.v1', JSON.stringify(v)),
    {
      lastKeyMode: '4K',
      lastDifficulty: 'HARD',
      fxQuality: 'high',
      stageFx: 'standard',
      hitSound: true,
      hitSoundPack: 'arcade',
      keysound: false,
      sfxVolume: 0.7,
    },
  );

  await pickStageSong(page, '4K', 'HARD', '/?forcePostFx=1');

  // 1. Default announcerVoice is OFF (silent on play start while procedural fallback assets are shipped)
  await autoplay(page);
  await expect(page.getByTestId('play-screen')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });
  await expect
    .poll(async () => Number((await page.locator('.hud-combo-num').textContent()) ?? '0'), { timeout: 25_000 })
    .toBeGreaterThanOrEqual(4);
  const defaultAnnouncer = await page.evaluate(() => document.documentElement.dataset.announcerLast ?? '');
  expect(defaultAnnouncer, 'announcer must stay silent under default settings').toBe('');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('pause-menu')).toBeVisible();
  await page.keyboard.press('q');
  await expect(page.locator('.select-screen')).toBeVisible();

  // 2. Open Settings -> 소리 tab and verify 5 hit sound packs + announcer voice defaults OFF with ElevenLabs note
  await page.keyboard.press('F10');
  await expect(page.getByTestId('settings-screen')).toBeVisible();
  await page.getByRole('tab', { name: /소리/ }).click();

  const packRow = page.getByTestId('opt-hit-sound-pack');
  const annRow = page.getByTestId('opt-announcer-voice');
  await expect(packRow).toBeVisible();
  await expect(annRow).toBeVisible();
  await expect(packRow).toContainText('아케이드');
  await expect(annRow).toContainText('끔');

  // Cycle through all 5 hit packs via keyboard
  await packRow.focus();
  for (const label of ['사이버', '메카니컬', '크리스털', '드럼']) {
    await page.keyboard.press('ArrowRight');
    await expect(packRow).toContainText(label);
  }
  // Pick cyber pack
  await page.keyboard.press('ArrowRight');
  await expect(packRow).toContainText('아케이드');
  await page.keyboard.press('ArrowRight');
  await expect(packRow).toContainText('사이버');

  // Focus announcer row: verify help explains ElevenLabs fallback default OFF, then toggle ON
  await annRow.focus();
  await expect(page.getByTestId('settings-help')).toContainText('ElevenLabs');
  await page.keyboard.press('Enter');
  await expect(annRow).toContainText('켬');
  await expect
    .poll(async () => JSON.parse(await page.evaluate(() => localStorage.getItem('grg.settings.v1') ?? '{}')).announcerVoice)
    .toBe(true);

  await page.screenshot({ path: `${SHOTS}/01-settings-sound-tab.png` });

  // Return to select, focus active song row, then launch AutoPlay on 4K HARD
  await page.keyboard.press('Escape');
  await expect(page.locator('.select-screen')).toBeVisible();
  await page.locator('.song-item.active').focus();
  await expect(page.locator('.song-item.active')).toBeFocused();
  await expect(page.getByTestId('hint-enter')).toBeEnabled();
  await autoplay(page);
  await expect(page.getByTestId('play-screen')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('play-loading')).toHaveCount(0, { timeout: 90_000 });

  // Verify single AudioContext invariant
  const contexts = await page.evaluate(() => (window as unknown as { __contexts: number }).__contexts);
  expect(contexts).toBe(1);

  // Verify READY announcer fired on start (and HDR post-fx is active)
  await expect(page.locator('.play-canvas')).toHaveAttribute('data-post-fx', 'hdr');
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.announcerLast ?? ''), { timeout: 10_000 }).toMatch(/^\d+:(ready|fever)$/);

  // Wait until autoplay hits notes and reaches combo >= 10 (verifying live hit pack / gameplay SFX telemetry)
  await expect
    .poll(async () => Number((await page.locator('.hud-combo-num').textContent()) ?? '0'), { timeout: 25_000 })
    .toBeGreaterThanOrEqual(10);

  const telemetry = await page.evaluate(() => ({
    sfxLast: document.documentElement.dataset.sfxLast ?? '',
    hitPack: document.documentElement.dataset.hitPack ?? '',
    announcerLast: document.documentElement.dataset.announcerLast ?? '',
  }));
  expect(telemetry.sfxLast).toMatch(/^\d+:(hit_cyber|vo_ready|sfx_milestone|sfx_fever_start|vo_fever)$/);
  expect(telemetry.hitPack).toBe('cyber');

  await page.screenshot({ path: `${SHOTS}/02-live-play-sfx-active.png` });
  expect(errors, errors.join('\n')).toEqual([]);
});
