import { expect, it } from 'vitest';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../settings/settings';
import type { PlayRequest } from './App';
import { focusSettings, presentationFor } from './presentation';

const request = { chart: { meta: { keyMode: '4K' } }, autoPlay: false } as PlayRequest;

it('stores valid modes independently and keeps the persisted values separate from focus overrides', () => {
  const s = sanitizeSettings({ presentation: { '4K': 'focus', '6K': 'bad' as 'focus' }, stageFx: 'off', hitEffectSize: 'off' });
  expect(s.presentation).toEqual({ '4K': 'focus' });
  expect(presentationFor(s, request).settings).toMatchObject({
    cameraFx: 0, stageFx: 'off', hitEffectSize: 'off', errorBar: true, pacemaker: 'BEST', hiSpeed: s.hiSpeed,
  });
  expect(s.cameraFx).toBe(DEFAULT_SETTINGS.cameraFx);
  expect(s.pacemaker).toBe('OFF');
});

it('tells the settings what a 집중 play runs with, which is what it runs with', () => {
  const s = sanitizeSettings({ presentation: { '4K': 'focus' }, bgBrightness: 0.6, keyBeamLength: 1, stageFx: 'high', hitEffectSize: 'large' });
  expect(focusSettings(s)).toMatchObject({ bgBrightness: 0.18, keyBeamLength: 0.5, stageFx: 'low', hitEffectSize: 'small', cameraFx: 0, errorBar: true, pacemaker: 'BEST' });
  expect(presentationFor(s, request).settings).toEqual(focusSettings(s));
});

it('limits enhanced movement to requested spectator plays, respecting stage and flash options', () => {
  const s = sanitizeSettings({ presentation: { '4K': 'cinema' } });
  const auto = { ...request, autoPlay: true };
  expect(presentationFor(s, request).settings).toBe(s);
  expect(presentationFor(s, auto).spectacle).toBe(true);
  expect(presentationFor({ ...s, stageFx: 'off' }, auto).spectacle).toBe(false);
  expect(presentationFor({ ...s, reducedFlash: true }, auto).spectacle).toBe(false);
});

it('uses the chart mode after a reload, without raising a lower beam or brightness preference', () => {
  const stored = { lastKeyMode: '6K+FX', presentation: { '4K': 'focus', '6K+FX': 'cinema' },
    cameraFx: 0.8, keyBeamLength: 0.25, bgBrightness: 0.13, errorBar: false, stageFx: 'high' };
  const s = sanitizeSettings(JSON.parse(JSON.stringify(stored)));
  const run = presentationFor(s, request);
  expect(run.particles).toBe('focus');
  expect(run.settings).toMatchObject({ keyBeamLength: 0.25, bgBrightness: 0.13, cameraFx: 0, hitEffectSize: 'small',
    errorBar: true, pacemaker: 'BEST', stageFx: 'low' });
  expect(s).toMatchObject(stored);
  const six = { ...request, chart: { ...request.chart, meta: { ...request.chart.meta, keyMode: '6K+FX' as const } } };
  expect(presentationFor(s, six)).toMatchObject({ minimalHud: false, particles: 'concert', spectacle: false });
  expect(presentationFor(s, { ...six, autoPlay: true }).minimalHud).toBe(true);
  expect(presentationFor(s, { ...request, autoPlay: true, syncTest: true }).settings).toBe(s);
});

it('keeps a minimal spectator HUD independent of motion, flash and stage restrictions', () => {
  const s = sanitizeSettings({ stageFx: 'low', presentation: { '4K': 'cinema' } });
  const replay = { ...request, replay: {} as NonNullable<PlayRequest['replay']> };
  for (const view of [replay, { ...request, autoPlay: true }]) {
    expect(presentationFor(s, view)).toMatchObject({
      settings: { stageFx: 'high' }, particles: 'cinema', minimalHud: true, spectacle: true,
    });
    for (const protectedRun of [presentationFor(s, view, true),
      presentationFor({ ...s, reducedFlash: true }, view),
      presentationFor({ ...s, stageBackdrop: false }, view),
      presentationFor({ ...s, stageFx: 'off' }, view)]) {
      expect(protectedRun).toMatchObject({ particles: 'concert', spectacle: false, minimalHud: true });
      expect(protectedRun.settings.stageFx).not.toBe('high');
    }
  }
  expect(presentationFor(s, { ...replay, fromEditor: true }).minimalHud).toBe(false);
  expect(presentationFor(s, { ...request, autoPlay: true, syncTest: true }).minimalHud).toBe(false);
});
