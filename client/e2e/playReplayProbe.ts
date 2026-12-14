import { cameraConfig, gaugeRules, judgementConfig, keyModes, sideLanesOf } from '../src/engine/config';
import { JudgementTable } from '../src/engine/judgement';
import { ReplayPlayer, ReplayRecorder } from '../src/engine/replay';
import { Ruleset } from '../src/engine/ruleset';
import { ScrollModel } from '../src/engine/scroll';
import { GameSession } from '../src/engine/session';
import type { Chart } from '../src/engine/types';
import { TrackRenderer } from '../src/render/TrackRenderer';
import { BASE_SKIN, laneColorsFor } from '../src/render/skins';

/** Feed identical recorded operations to the judgement engine with a different render cadence in each run. */
export function replayWithGraphics() {
  const mode = keyModes['6K+FX'];
  const chart: Chart = {
    formatVersion: 1,
    meta: { chartId: 'hud', audioHash: 'hud', title: 'HUD', artist: '', keyMode: '6K+FX', lanes: mode.lanes.map(l => l.id), difficulty: 'TEST', level: 1 },
    timing: { offsetMs: 0, tempoMap: [{ beat: 0, bpm: 120 }], meter: [] },
    notes: [
      { beat: 4, t: 2000, lane: 0, type: 'hold', endBeat: 5, endT: 2500 },
      { beat: 4, t: 2000, lane: 5, type: 'tap' },
      { beat: 4.25, t: 2125, lane: 2, type: 'tap' },
      { beat: 4.5, t: 2250, lane: 5, type: 'tap' },
      { beat: 5, t: 2500, lane: 7, type: 'tap' },
    ],
  };
  const session = () => new GameSession(chart, new JudgementTable(judgementConfig, 'NORMAL'), {
    ruleset: new Ruleset(), gauge: gaugeRules.NORMAL, sideLanes: sideLanesOf('6K+FX'), fever: 'AUTO',
    holdTickBeats: judgementConfig.hold.tickBeats, releaseGraceMs: judgementConfig.hold.releaseGraceMs,
    missMarginMs: judgementConfig.missMarginMs,
  });
  const original = session();
  const log = new ReplayRecorder(original);
  log.press(0, 2000);
  log.press(5, 2000);
  log.release(5, 2040);
  log.press(2, 2147);
  log.release(2, 2187);
  log.update(2400); // one missed key in the middle of the hold
  log.release(0, 2500);
  log.press(7, 2500);
  log.release(7, 2550);
  log.update(3000);
  const scroll = new ScrollModel({ trackLength: cameraConfig.trackLength, visibleMs: 1250, lift: 0,
    mode: 'time', timing: chart.timing, rate: 1, durationMs: 4000 });
  const runs = (['low', 'high', 'reduced'] as const).map((quality, i) => {
    const game = session();
    const replay = new ReplayPlayer(log.log);
    const renderer = new TrackRenderer(document.createElement('canvas'), {
      mode, camera: cameraConfig.presets.SDVX, trackWidth: cameraConfig.trackWidth, trackLength: cameraConfig.trackLength,
      reducedFlash: quality === 'reduced', still: false, fxQuality: quality === 'low' ? 'low' : 'high',
      forcePostFx: quality !== 'low', covers: { sudden: 0, hidden: 0, lift: 0 }, skin: BASE_SKIN,
      barLines: false, keyBeamLength: 1, hitEffectSize: 'normal', sideNotes: 'half', laneColors: laneColorsFor(BASE_SKIN, mode),
    });
    renderer.resize(960, 540);
    game.on(e => {
      if (e.type === 'key' && e.down) renderer.keyPress(e.lane, e.timeMs);
      if (e.type !== 'judge') return;
      if (e.isBreak) renderer.missEffect(e.lane, e.timeMs);
      else if (e.kind === 'tail') renderer.releaseEffect(e.lane, e.timeMs);
      else renderer.hitEffect(e.lane, 0x7cf7ff, e.timeMs, 'max100', true);
    });
    try {
      const step = [50, 33, 16][i];
      for (let ms = 1950; ms < 3000 + step; ms += step) {
        replay.feed(game, ms);
        renderer.render({
          timeMs: ms, scroll, notes: game.notes, barTimes: [], heldNote: l => game.heldNoteIndex(l), keyDown: l => game.isKeyDown(l),
          fever: { active: false, multiplier: 1, remaining: 0 },
        }, ms);
      }
      return game.result();
    } finally {
      renderer.dispose();
    }
  });
  return { original: original.result(), runs };
}
