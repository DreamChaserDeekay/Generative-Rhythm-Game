import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type ScoreRecord } from '../api/client';
import { getAudioEngine, type BufferPlacement } from '../audio/AudioEngine';
import type { KeysoundBank } from '../audio/keysounds';
import { practiceAudio } from '../audio/practiceAudio';
import { isReplay, type ReplayData } from '../engine/replay';
import type { AudioTrack } from '../engine/types';
import { GamepadMenuBridge } from '../input/gamepad';
import { EMBLEM_KINDS, emblemUrl } from '../render/emblemTextures';
import { picture } from '../render/pictures';
import { disposeSkinArt, loadSkinArt } from '../render/skinArt';
import { hudTypeFor } from '../render/gearHud';
import { VFX_URLS } from '../render/vfxTextures';
import { padPlayOf, skinOf, songOffsetOf, type Settings } from '../settings/settings';
import type { PlayRequest } from './App';
import { difficultyChip } from './difficultyChip';
import { loadEndArt } from './endArt';
import { loadHudFont } from './Hud';
import { leaveLampOrigin } from './jacketFlight';
import { LoadingCard } from './LoadingCard';
import { PlayController, type PlayOutcome } from './PlayController';
import { practicePrerollMs } from './practiceLead';
import { presentationFor } from './presentation';
import { isRecorded } from './playRules';
import { recoverProgress } from './playProgress';
import { recordOf } from './songRecords';
import { hintUiSound, playUiSound, setPlayMenuUp } from './uiSound';

interface Props {
  request: PlayRequest;
  settings: Settings;
  onSettingsChange: (s: Settings) => void;
  onFinish: (outcome: PlayOutcome) => void;
  onQuit: () => void;
}

/** The best play's replay a BEST pacemaker follows note by note (null: not kept, not wanted, not loaded or not a replay). */
function bestReplayOf(request: PlayRequest, settings: Settings): Promise<ReplayData | null> {
  const best = request.best;
  if (settings.pacemaker !== 'BEST' || request.practice || !best?.hasReplay || best.replay || best.scoreId === undefined) return Promise.resolve(null);
  return api
    .replay(best.scoreId)
    .then((r: unknown) => (isReplay(r) ? r : null))
    .catch(() => null);
}

/** Fetch only the played chart's mode history. Older bests can be reconstructed from their own inputs. */
async function previousRecord(request: PlayRequest, settings: Settings, pace: Promise<ReplayData | null> | null): Promise<ScoreRecord | undefined> {
  const { chart, best } = request;
  if (!best || !chart.meta.songId || !isRecorded(request) || request.syncTest || request.fromEditor) return;
  const record = recordOf(await api.song(chart.meta.songId), chart.meta.chartId);
  if (!record) return;
  const mode = record.byMode?.[settings.judgementMode];
  if (!mode || mode.progress?.bestSections || !mode.hasReplay || mode.bestScoreId == null) return record;
  try {
    const shared = best.scoreId === mode.bestScoreId ? await pace : null;
    const replay = shared ?? await api.replay(mode.bestScoreId);
    if (isReplay(replay) && replay.settings.judgementMode === settings.judgementMode) {
      mode.progress = recoverProgress(chart, mode, replay) ?? mode.progress;
    }
  } catch {
    // Missing or obsolete replays must not keep the song from starting.
  }
  return record;
}

export function PlayScreen({ request, settings, onSettingsChange, onFinish, onQuit }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hudRef = useRef<HTMLDivElement>(null);
  const bgRef = useRef<HTMLDivElement>(null);
  // the stage's show: what its look is put on (the backdrop and the lane; the HUD keeps its own colours), and its layers behind the lane, under the HUD and over it
  const stageRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLDivElement>(null);
  const underRef = useRef<HTMLDivElement>(null);
  const overRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<PlayController | null>(null);
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // the start card giving way once the play has started: where its jacket goes (the song plate's jacket, else the track's far end, px)
  const [cardLeaving, setCardLeaving] = useState<{ to: { x: number; y: number } | null; hud: HTMLElement | null } | null>(null);
  // set as the play starts, and read by the loading's Esc at the key: the effect that lets go of
  // that key runs only after the next paint, and an Esc meanwhile belongs to the play (it pauses)
  const started = useRef(false);
  const [loadingText, setLoadingText] = useState('불러오는 중…');

  useEffect(() => {
    let cancelled = false;
    let controller: PlayController | null = null;
    // the parts' pictures and the type load alongside the audio; without the pictures the parts are drawn in code
    const skin = skinOf(settings);
    const artLoad = loadSkinArt(skin);
    const fontLoad = loadHudFont(hudTypeFor(skin.style, settings.hudType));
    // and those every track is drawn with: at hand by the time it is made ready (PlayController.prepare)
    for (const url of [...Object.values(VFX_URLS), ...EMBLEM_KINDS.map(emblemUrl)]) void picture(url);
    void loadEndArt();
    const view = presentationFor(settings, request);
    const bestReplayLoad = view.minimalHud ? null : bestReplayOf(request, view.settings);
    const historyLoad = previousRecord(request, settings, bestReplayLoad).catch(() => undefined);
    (async () => {
      try {
        const engine = getAudioEngine();
        await engine.unlock();
        let keysounds: KeysoundBank | null = null;
        if (request.loadKeysounds) {
          setLoadingText('키음 불러오는 중…');
          keysounds = await request.loadKeysounds();
          setLoadingText('배경음 준비 중…');
        }
        if (request.loadStems) setLoadingText('키음 준비 중… (처음 한 번은 스템을 나누느라 오래 걸릴 수 있습니다)');
        // keysounds are optional: without their stems the plain mix plays
        const [loaded, loadedStems] = await Promise.all([
          request.loadAudio(),
          request.loadStems?.().catch(() => null) ?? Promise.resolve(null),
        ]);
        let buffer = loaded;
        let stems = buffer && loadedStems ? loadedStems.buffers : new Map<AudioTrack, AudioBuffer>();
        let bufferPlacement: BufferPlacement = { originMs: 0, rate: 1 };
        const practice = request.practice;
        if (practice && buffer) {
          setLoadingText(practice.rate !== 1 ? '연습용 음원 만드는 중…' : '불러오는 중…');
          const { chart } = request;
          const visual = settings.visualOffsetMs * practice.rate - songOffsetOf(settings, chart.meta.songId);
          const durationMs = Math.max(buffer.duration * 1000, chart.meta.durationMs ?? 0);
          const prerollMs = practicePrerollMs(chart, practice, settings.scrollMode, durationMs, visual);
          ({ buffer, stems, placement: bufferPlacement } = await practiceAudio(engine.ctx, buffer, practice, stems, prerollMs));
        }
        const [art, , bestReplay, previous] = await Promise.all([artLoad, fontLoad, bestReplayLoad, historyLoad]);
        if (cancelled || !canvasRef.current || !hudRef.current || !bgRef.current) {
          disposeSkinArt(art);
          return;
        }
        controller = new PlayController(
          {
            request,
            buffer,
            stems,
            melodyRoute: loadedStems?.route,
            keysounds,
            bufferPlacement,
            settings,
            canvas: canvasRef.current,
            hudRoot: hudRef.current,
            bgRoot: bgRef.current,
            stageRoots:
              stageRef.current && backRef.current && underRef.current && overRef.current
                ? { stage: stageRef.current, back: backRef.current, under: underRef.current, over: overRef.current }
                : undefined,
            art,
            bestReplay,
            previous: previous?.byMode?.[settings.judgementMode]?.progress,
          },
          {
            // the HUD's lamp is read where it stands before the result takes the screen: its stamp comes over from there
            onFinish: (outcome) => {
              if (hudRef.current) leaveLampOrigin(hudRef.current);
              onFinish({ ...outcome, previous });
            },
            onPauseChange: setPaused,
            onSettingsChange,
          },
        );
        // its pictures and programs are ready on the graphics card before the song's clock runs
        setLoadingText('화면 준비 중…');
        await controller.prepare();
        if (cancelled || !canvasRef.current || !hudRef.current) return;
        controller.start();
        controllerRef.current = controller;
        started.current = true;
        // the card stays over the play a moment longer: its jacket lands on the song plate's
        const box = canvasRef.current.getBoundingClientRect();
        const end = controller.trackEndOnScreen();
        const to = box.width > 0 && Number.isFinite(end.x) && Number.isFinite(end.y) ? { x: box.left + end.x * box.width, y: box.top + end.y * box.height } : null;
        // its jacket lands on the song plate's (the HUD's, laid out by now), else goes into the track
        setCardLeaving({ to, hud: hudRef.current.querySelector<HTMLElement>('.hud-jacket') });
        setLoading(false);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
      controller?.dispose();
      controllerRef.current = null;
    };
    // The play screen is remounted (keyed) for every run, so its props are fixed for its lifetime.
  }, []);

  // Leaving a looped practice shows its last loop's result (never recorded), as a run that ends does.
  const leave = useCallback(() => {
    const last = controllerRef.current?.lastLoopOutcome() ?? null;
    if (last) {
      if (hudRef.current) leaveLampOrigin(hudRef.current);
      onFinish(last);
    } else onQuit();
  }, [onFinish, onQuit]);

  // The pause menu sounds as the other menus do (uiSound.ts) while it is up: it opens with their sheets' sound
  // (not where the play paused itself because the window was left), and a play started over from it sounds as a
  // play that starts.
  useEffect(() => {
    setPlayMenuUp(paused);
    if (paused && document.hasFocus() && !document.hidden) playUiSound('open');
    return () => setPlayMenuUp(false);
  }, [paused]);
  const restart = useCallback(() => {
    hintUiSound('start');
    controllerRef.current?.restart();
  }, []);

  // The pause menu: R and Q, and ↑↓ between its buttons as in the other menus (a pad's d-pad
  // comes as the same keys; SPEED is not changed while paused).
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!paused) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'KeyR') restart();
      if (e.code === 'KeyQ') leave();
      if (e.code === 'ArrowUp' || e.code === 'ArrowDown') {
        const buttons = [...(menuRef.current?.querySelectorAll('button') ?? [])];
        if (buttons.length === 0) return;
        e.preventDefault();
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const dir = e.code === 'ArrowDown' ? 1 : -1;
        buttons[at < 0 ? 0 : (at + dir + buttons.length) % buttons.length].focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [paused, leave, restart]);

  // Loading (the first stem split can take a while) and a load error can be left with Esc.
  const waiting = loading || error !== null;
  useEffect(() => {
    if (!waiting) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Escape' || started.current) return;
      e.preventDefault();
      onQuit();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [waiting, onQuit]);

  // The pad works these menus too: B is Esc, A presses the focused button, the d-pad moves
  // between them. While paused, Start and Select stay the play screen's own: Start resumes, and
  // Select is no Esc there (it would resume before Select + Start retries).
  const menu = waiting || paused;
  const { start, select } = padPlayOf(settings);
  useEffect(() => {
    if (!menu) return;
    const bridge = new GamepadMenuBridge({ ignore: paused ? [start, select].filter((c): c is string => c !== null) : [] });
    bridge.start();
    return () => bridge.stop();
  }, [menu, paused, start, select]);

  // what a sheet stands over, under its rows: the song, its tier and its level
  const { label: tier, level } = difficultyChip(request.chart.meta);
  const what = (
    <p className="play-sheet-song">
      <span>{request.chart.meta.title}</span>
      <span> · {tier}</span>
      {level && <span> · {level}</span>}
    </p>
  );

  return (
    <div className="play-screen" data-testid="play-screen">
      <div ref={stageRef} className="play-stage" data-testid="play-stage">
        <div ref={bgRef} className="play-bg" data-testid="play-bg" />
        <div ref={backRef} className="stage-back" />
        <canvas ref={canvasRef} className="play-canvas" />
        <div ref={underRef} className="stage-under" />
      </div>
      <div ref={hudRef} className="hud" />
      <div ref={overRef} className="stage-over" />
      {/* (one element from loading to gone: the card is not drawn anew as it gives way) */}
      {((loading && !error) || (!loading && cardLeaving)) && (
        <LoadingCard
          request={request}
          settings={settings}
          text={loadingText}
          onCancel={onQuit}
          leaving={loading ? null : cardLeaving}
          onGone={() => setCardLeaving(null)}
        />
      )}
      {error && (
        <div className="play-overlay">
          <div className="play-sheet">
            <p className="error">{error}</p>
            <div className="play-sheet-rows">
              <button onClick={onQuit} autoFocus>
                <span>돌아가기</span> <kbd>Esc</kbd>
              </button>
            </div>
            {what}
          </div>
        </div>
      )}
      {paused && (
        <div ref={menuRef} className="play-overlay pause-menu" data-testid="pause-menu" role="dialog" aria-modal="true" aria-label="일시정지">
          <div className="play-sheet">
            <h2>일시정지</h2>
            <div className="play-sheet-rows">
              <button onClick={() => controllerRef.current?.resume()} autoFocus>
                <span>계속하기</span> <kbd>Esc</kbd>
              </button>
              <button onClick={restart}>
                <span>다시 하기</span> <kbd>R</kbd>
              </button>
              <button onClick={leave}>
                <span>나가기</span> <kbd>Q</kbd>
              </button>
            </div>
            {what}
          </div>
        </div>
      )}
    </div>
  );
}
