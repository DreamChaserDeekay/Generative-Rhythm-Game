import type { Presentation, Settings } from '../settings/settings';
import type { PlayRequest } from './App';

interface RunPresentation {
  settings: Settings;
  minimalHud: boolean;
  spectacle: boolean;
  particles: Presentation;
}

/** The settings a 집중 play runs with: some of the player's own are held low, so the notes stand out. */
export function focusSettings(s: Settings): Settings {
  return {
    ...s, cameraFx: 0, errorBar: true, pacemaker: 'BEST',
    stageFx: s.stageFx === 'off' ? 'off' : 'low',
    hitEffectSize: s.hitEffectSize === 'off' ? 'off' : 'small',
    bgBrightness: Math.min(0.18, s.bgBrightness),
    keyBeamLength: Math.min(0.5, s.keyBeamLength),
  };
}

/** A view of the current run. Never persist the derived values via a speed or offset change. */
export function presentationFor(s: Settings, request: PlayRequest, still = false): RunPresentation {
  const style = request.syncTest || request.fromEditor ? 'concert' : s.presentation?.[request.chart.meta.keyMode];
  if (style === 'focus') return { settings: focusSettings(s), minimalHud: false, spectacle: false, particles: 'focus' };
  // A spectator can still use a quiet HUD with no background or motion.
  const minimalHud = style === 'cinema' && Boolean(request.autoPlay || request.replay);
  const spectacle = minimalHud && !still && !s.reducedFlash && s.stageFx !== 'off' && s.stageBackdrop;
  return {
    settings: spectacle ? { ...s, stageFx: 'high' } : s,
    minimalHud, spectacle, particles: spectacle ? 'cinema' : 'concert',
  };
}
