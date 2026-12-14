import type { Settings } from '../settings/settings';
import type { PlayRequest } from './App';

/** A view of the current run. Never persist the derived values via a speed or offset change. */
export function presentationFor(s: Settings, request: PlayRequest) {
  const style = request.syncTest || request.fromEditor ? 'concert' : s.presentation?.[request.chart.meta.keyMode];
  if (style === 'focus') {
    const settings: Settings = {
      ...s, cameraFx: 0, errorBar: true, pacemaker: 'BEST',
      stageFx: s.stageFx === 'off' ? 'off' : 'low',
      hitEffectSize: s.hitEffectSize === 'off' ? 'off' : 'small',
      bgBrightness: Math.min(0.18, s.bgBrightness),
      keyBeamLength: Math.min(0.5, s.keyBeamLength),
    };
    return { settings, spectacle: false };
  }
  if (style === 'cinema' && (request.autoPlay || request.replay) && s.stageFx !== 'off' && !s.reducedFlash) {
    const settings: Settings = { ...s, stageFx: 'high' };
    return { settings, spectacle: true };
  }
  return { settings: s, spectacle: false };
}
