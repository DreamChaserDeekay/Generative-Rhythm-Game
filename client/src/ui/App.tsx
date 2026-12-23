import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { selectAudioOutput } from '../audio/AudioEngine';
import type { ServerChart, Song } from '../api/client';
import type { KeysoundBank } from '../audio/keysounds';
import { menuMusic, PREVIEW_VOLUME } from '../audio/songPreview';
import type { ReplayData } from '../engine/replay';
import { GamepadMenuBridge, RESULT_PAD_KEYS, SELECT_PAD_KEYS, setPadMenuKeys, SHOULDER_KEYS } from '../input/gamepad';
import type { Chart } from '../engine/types';
import type { LoadedStems } from '../audio/bufferCache';
import { loadSettings, musicLevel, padMenuKeysFor, resetSettings, saveSettings, sfxLevel, withEntry, type Settings, type SettingsChange } from '../settings/settings';
import { setUiAudio, setUiSoundLevel, watchUi } from './uiSound';
import { CalibrationScreen, type CalibrationStep } from './CalibrationScreen';
import { newEditorSession, type EditorSession } from './editorSession';
import type { PlayOutcome } from './PlayController';
import type { SavedResult } from './ResultScreen';
import { PlayScreen } from './PlayScreen';
import { RESET_UNDO_MS, SettingsScreen, type SettingsTab } from './SettingsScreen';
import { useDisplayMode } from './displayMode';
import { buildPlayRequest } from './playRequest';
import { bestAfterPlay } from './playRules';
import { SongSelectScreen } from './SongSelectScreen';
import { syncTestRequest } from './syncTestRequest';

/*
 * The screens reached only after a play or from a song's tools (the result with its graphs, the editor) load apart
 * from the app, which starts on the song select without them; each is fetched just after the app has shown
 * (PRELOAD_AFTER_MS), so that the first of them opens at once all the same. The calibration is not one of them: it
 * is opened from the settings and worked by keys at once (a key pressed before a screen fetched late is there goes
 * nowhere), and it is small.
 */
const loadResult = () => import('./ResultScreen');
const loadEditor = () => import('./EditorScreen');
const ResultScreen = lazy(() => loadResult().then((m) => ({ default: m.ResultScreen })));
const EditorScreen = lazy(() => loadEditor().then((m) => ({ default: m.EditorScreen })));
const PRELOAD_AFTER_MS = 300;

export interface PracticeOptions {
  /** Segment on the song timeline (ms). */
  startMs: number;
  endMs: number;
  /** Playback speed; the pitch is preserved. */
  rate: number;
  loop: boolean;
}

export interface PlayRequest {
  chart: Chart;
  /** The song from the library (absent for the sync test): its picture on the loading card. */
  song?: Song;
  /** Loads the decoded audio for the chart (null = silent). */
  loadAudio: () => Promise<AudioBuffer | null>;
  autoPlay: boolean;
  /** Practice run: a segment, optionally slowed down and looped. Never recorded. */
  practice?: PracticeOptions;
  /**
   * Personal best on this chart (pacemaker target): its score id and whether its replay was kept
   * (the BEST pacemaker follows it), or the replay itself (a retry right after setting it).
   */
  best?: { score: number; rate: number; scoreId?: number; hasReplay?: boolean; replay?: ReplayData } | null;
  /**
   * Fixed seed for the RANDOM family: a retry from the result on the same lane order (and tests);
   * a new one is drawn per play otherwise.
   */
  placementSeed?: number;
  /** Keysounds of a generated chart: loads the stems its notes play (same length as the song audio). */
  loadStems?: () => Promise<LoadedStems>;
  /** Background layer: blurred jacket and the user's video. */
  background?: { coverUrl: string | null; bgaUrl: string | null; bgaYoutube?: string | null; bgaOffsetMs: number };
  /** Imported keysound chart: the sounds the notes play (`loadAudio` gives the rendered background). */
  loadKeysounds?: () => Promise<KeysoundBank>;
  /** Test play from the chart editor: leaving the play (or its result) returns to the editor. */
  fromEditor?: boolean;
  /**
   * The click-track sync test: ←→ move the display offset as it runs (played by hand, Shift+←→ the
   * judgement offset; keys no lane takes, see syncTestKeys).
   */
  syncTest?: boolean;
  /** Started from the settings (the sync test): leaving the play (or its result) returns to their 싱크 tab. */
  fromSettings?: boolean;
  /** Watch a recorded play instead of playing (inputs come from the replay). */
  replay?: ReplayData;
}

type ResultPage = {
  name: 'result';
  request: PlayRequest;
  outcome: PlayOutcome;
  receipt?: SavedResult;
  drillResult?: Pick<PlayOutcome, 'loop' | 'result'>;
};

type Screen =
  | { name: 'select' }
  | { name: 'play'; request: PlayRequest; runId: number; origin?: ResultPage }
  | ResultPage
  /** Opened from the settings, it goes back to them. */
  | { name: 'calibration'; step: CalibrationStep; fromSettings?: boolean }
  /** `focus`: the test id of the row to focus (the tool come back from). */
  | { name: 'settings'; tab?: SettingsTab; focus?: string }
  | { name: 'editor' };

export function App() {
  const [settings, setSettingsState] = useState<Settings>(() => loadSettings());
  const [screen, setScreen] = useState<Screen>({ name: 'select' });
  const [selectedSongId, setSelectedSongId] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorSession | null>(null);
  // the screens loaded apart, fetched once the app has shown (see loadResult)
  useEffect(() => {
    const id = window.setTimeout(() => {
      for (const load of [loadResult, loadEditor]) void load().catch(() => undefined);
    }, PRELOAD_AFTER_MS);
    return () => window.clearTimeout(id);
  }, []);
  // the song select's practice of each chart, kept while it is away (a play, the settings)
  const [practices, setPractices] = useState<Record<string, PracticeOptions>>({});
  const keepPractice = useCallback((key: string, p: PracticeOptions | null) => setPractices((all) => withEntry(all, key, p)), []);

  // the settings as they are now: what ends after an await (a chart made in minutes, an import)
  // changes these, not the ones of the screen that started it (left and come back to meanwhile)
  const current = useRef(settings);
  current.current = settings;
  /** The settings from now on: as given, or `next` applied to the latest (see SettingsChange). */
  const setSettings = useCallback((next: SettingsChange) => {
    const value = typeof next === 'function' ? next(current.current) : next;
    if (value === current.current) return;
    current.current = value;
    setSettingsState(value);
    saveSettings(value);
  }, []);

  // 모두 초기화 can be undone for a while from its last press, the settings left and come back to or not
  const [resetUndo, setResetUndo] = useState<{ before: Settings } | null>(null);
  useEffect(() => {
    if (!resetUndo) return;
    const id = window.setTimeout(() => setResetUndo(null), RESET_UNDO_MS);
    return () => window.clearTimeout(id);
  }, [resetUndo]);
  const resetAll = () => {
    // a second reset in a row keeps the settings of before the first (and gives the undo its time again)
    setResetUndo({ before: resetUndo?.before ?? current.current });
    setSettings(resetSettings(current.current));
  };
  const undoReset = () => {
    if (resetUndo) setSettings(resetUndo.before);
    setResetUndo(null);
  };

  // a controller without the standard mapping works the menus with the buttons assigned (or inferred from its lanes)
  const { padMenu, padBindings, lastKeyMode } = settings;
  const menuKeys = useMemo(() => padMenuKeysFor({ padMenu, padBindings, lastKeyMode }), [padMenu, padBindings, lastKeyMode]);
  useEffect(() => setPadMenuKeys(menuKeys), [menuKeys]);

  // a gamepad works the menus (not during play, where its controls are lanes); the song select
  // also opens its panels and the settings with X, LT and RT and plays on autoplay with RS, and
  // the result plays again with X
  const menuPad = screen.name !== 'play' && screen.name !== 'calibration';
  const padKeys = screen.name === 'select' ? SELECT_PAD_KEYS : screen.name === 'result' ? RESULT_PAD_KEYS : SHOULDER_KEYS;
  useEffect(() => {
    if (!menuPad) return;
    const bridge = new GamepadMenuBridge({ keys: padKeys });
    bridge.start();
    return () => bridge.stop();
  }, [menuPad, padKeys]);

  // Before the play, calibration or editor effects acquire their context.
  useLayoutEffect(() => {
    if (selectAudioOutput(settings.audioOutput, screen.name === 'select' || screen.name === 'settings')) setUiAudio(null);
  }, [settings.audioOutput, screen.name]);

  // The song select's preview plays on behind the settings, quieter and muffled; the other screens stop it.
  useEffect(() => {
    if (screen.name === 'select' || screen.name === 'settings') menuMusic.muffle(screen.name === 'settings');
    else menuMusic.stop();
  }, [screen.name]);
  useEffect(() => menuMusic.setVolume(musicLevel(settings) * PREVIEW_VOLUME), [settings.musicVolume, settings.muted]);

  // The menus' sounds (uiSound.ts): for what a key, a click or the wheel changes on a menu screen. A play, the
  // calibration and the editor have their keys to themselves (a play's pause menu sounds: PlayScreen says when it is up).
  const menuSounds = screen.name === 'select' || screen.name === 'settings' || screen.name === 'result';
  const soundsOn = useRef(menuSounds);
  soundsOn.current = menuSounds;
  useEffect(() => watchUi(() => soundsOn.current), []);
  useEffect(() => setUiSoundLevel(settings.uiSound ? sfxLevel(settings) : 0), [settings.uiSound, settings.sfxVolume, settings.muted]);

  // the window or full screen (the desktop app's window, or the browser's full screen)
  useDisplayMode(settings.displayMode, (displayMode) => {
    if (current.current.displayMode !== displayMode) setSettings({ ...current.current, displayMode });
  });

  useEffect(() => {
    document.documentElement.classList.toggle('reduced-flash', settings.reducedFlash);
  }, [settings.reducedFlash]);

  const play = useCallback((request: PlayRequest) => setScreen({ name: 'play', request, runId: Date.now() }), []);
  const toSelect = useCallback(() => setScreen({ name: 'select' }), []);
  /** The tab the settings were left on: they open there again. */
  const settingsTab = useRef<SettingsTab>('play');
  // the sync test started from the settings goes back to its row
  const leavePlay = (request: PlayRequest) =>
    setScreen(
      request.fromEditor && editor
        ? { name: 'editor' }
        : request.fromSettings
          ? { name: 'settings', tab: 'sync', focus: request.autoPlay ? 'settings-sync-auto' : 'settings-sync-play' }
          : { name: 'select' },
    );
  const openEditor = useCallback((chart: ServerChart, song: Song) => {
    setEditor(newEditorSession(song, chart));
    setScreen({ name: 'editor' });
  }, []);
  // unsaved edits (the editor's, kept through its test play too): a reload or a closed window asks first
  useEffect(() => {
    if (!editor) return;
    const ask = (e: BeforeUnloadEvent) => {
      if (!editor.doc.dirty) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [editor]);
  const testFromEditor = (chart: Chart, startMs: number) => {
    if (!editor) return;
    const endMs = Math.max(editor.song.durationMs, ...chart.notes.map((n) => n.endT ?? n.t)) + 1;
    play(buildPlayRequest(editor.song, chart, settings, { autoPlay: false, practice: { startMs, endMs, rate: 1, loop: false }, fromEditor: true }));
  };

  switch (screen.name) {
    case 'select':
      return (
        <SongSelectScreen
          settings={settings}
          onSettingsChange={setSettings}
          onPlay={play}
          onCalibrate={(step) => setScreen({ name: 'calibration', step })}
          onOpenSettings={() => setScreen({ name: 'settings' })}
          onEdit={openEditor}
          selectedSongId={selectedSongId}
          onSelectSong={setSelectedSongId}
          practices={practices}
          onPractice={keepPractice}
        />
      );
    case 'play':
      return (
        <PlayScreen
          key={screen.runId}
          request={screen.request}
          settings={settings}
          onSettingsChange={screen.origin ? next => setSettings((cur) => ({ ...next, hiSpeed: cur.hiSpeed })) : setSettings}
          onFinish={(outcome) => setScreen(screen.origin
            ? { ...screen.origin, drillResult: { loop: outcome.loop, result: outcome.result } }
            : { name: 'result', request: screen.request, outcome })}
          onQuit={() => screen.origin ? setScreen(screen.origin) : leavePlay(screen.request)}
        />
      );
    case 'result':
      return (
        <Suspense fallback={null}>
          <ResultScreen
            request={screen.request}
            outcome={screen.outcome}
            receipt={screen.receipt}
            drillResult={screen.drillResult}
            settings={settings}
            onSettingsChange={setSettings}
            onRetry={(newPlacement) =>
              play({
                ...screen.request,
                replay: undefined,
                best: bestAfterPlay(screen.request, screen.outcome),
                // the lane order just played again (as F2 in play keeps it), or a new one drawn
                placementSeed: newPlacement ? undefined : screen.outcome.placement.seed,
              })
            }
            onBack={() => leavePlay(screen.request)}
            onPractice={(practice, receipt) => setScreen({
              name: 'play', runId: Date.now(), origin: { ...screen, receipt },
              request: {
                ...screen.request, practice, autoPlay: false, replay: undefined,
                placementSeed: screen.outcome.placement.seed,
                best: bestAfterPlay(screen.request, screen.outcome),
              },
            })}
            onWatchReplay={(replay) => play({ ...screen.request, replay, autoPlay: false, practice: undefined })}
          />
        </Suspense>
      );
    case 'calibration':
      return (
        <CalibrationScreen
          settings={settings}
          onSettingsChange={setSettings}
          onBack={
            screen.fromSettings
              ? () => setScreen({ name: 'settings', tab: 'sync', focus: screen.step === 'visual' ? 'open-visual-calibration-settings' : 'open-calibration-settings' })
              : toSelect
          }
          step={screen.step}
        />
      );
    case 'settings':
      return (
        <SettingsScreen
          settings={settings}
          onSettingsChange={setSettings}
          onBack={toSelect}
          onCalibrate={(step) => setScreen({ name: 'calibration', step, fromSettings: true })}
          onSyncTest={(byHand) => play(syncTestRequest(settings.lastKeyMode, !byHand, true))}
          initialTab={screen.tab ?? settingsTab.current}
          onTab={(tab) => (settingsTab.current = tab)}
          initialFocus={screen.focus}
          canUndoReset={resetUndo !== null}
          onReset={resetAll}
          onUndoReset={undoReset}
        />
      );
    case 'editor':
      if (!editor) return null;
      return (
        <Suspense fallback={null}>
          <EditorScreen
            session={editor}
            settings={settings}
            onExit={() => {
              setEditor(null);
              setScreen({ name: 'select' });
            }}
            onTestPlay={testFromEditor}
            onSaved={() => undefined}
          />
        </Suspense>
      );
  }
}
