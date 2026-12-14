import { expect, it } from 'vitest';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../settings/settings';
import type { PlayRequest } from './App';
import { presentationFor } from './presentation';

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

it('limits enhanced movement to requested spectator plays, respecting stage and flash options', () => {
  const s = sanitizeSettings({ presentation: { '4K': 'cinema' } });
  const auto = { ...request, autoPlay: true };
  expect(presentationFor(s, request).settings).toBe(s);
  expect(presentationFor(s, auto).spectacle).toBe(true);
  expect(presentationFor({ ...s, stageFx: 'off' }, auto).spectacle).toBe(false);
  expect(presentationFor({ ...s, reducedFlash: true }, auto).spectacle).toBe(false);
});
