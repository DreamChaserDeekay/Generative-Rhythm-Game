import type { Presentation, Settings } from '../settings/settings';
import type { PlayRequest } from './App';

interface RunPresentation {
  settings: Settings;
  minimalHud: boolean;
  spectacle: boolean;
  particles: Presentation;
}

/** A view of the current run. Never persist the derived values via a speed or offset change. */
export function presentationFor(s: Settings, request: PlayRequest, still = false): RunPresentation {
  const style = request.syncTest || request.fromEditor ? 'concert' : s.presentation?.[request.chart.meta.keyMode];
  if (style === 'focus') {
    const settings: Settings = {
      ...s, cameraFx: 0, errorBar: true, pacemaker: 'BEST',
      stageFx: s.stageFx === 'off' ? 'off' : 'low',
      hitEffectSize: s.hitEffectSize === 'off' ? 'off' : 'small',
      bgBrightness: Math.min(0.18, s.bgBrightness),
      keyBeamLength: Math.min(0.5, s.keyBeamLength),
    };
    return { settings, minimalHud: false, spectacle: false, particles: 'focus' };
  }
  // A spectator can still use a quiet HUD with no background or motion.
  const minimalHud = style === 'cinema' && Boolean(request.autoPlay || request.replay);
  const spectacle = minimalHud && !still && !s.reducedFlash && s.stageFx !== 'off' && s.stageBackdrop;
  return {
    settings: spectacle ? { ...s, stageFx: 'high' } : s,
    minimalHud, spectacle, particles: spectacle ? 'cinema' : 'concert',
  };
}
