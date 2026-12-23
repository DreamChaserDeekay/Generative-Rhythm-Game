import mapperJson from '@config/mapper.json';
import { createPortal } from 'react-dom';
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { api, type MapperSettings, type MapperStatus } from '../api/client';
import { getAudioEngine } from '../audio/AudioEngine';
import { HIT_SOUND_PACK_LABELS, HIT_SOUND_PACKS, type HitSoundPack } from '../audio/sfxBank';
import { cameraConfig, enabledKeyModes, keyModes } from '../engine/config';
import type { KeyModeId } from '../engine/types';
import { GamepadPoller, isPadCode, MENU_BUTTONS, MENU_PAD_CODE, padCodeLabel, suspendMenuBridges, type MenuButton, type PadEvent } from '../input/gamepad';
import { DEFAULT_PAD_PLAY, PAD_PLAY_BUTTONS, RETRY_HOLD_MS, type PadPlayButton } from '../input/padPlay';
import { bindingOf, DEFAULT_PLAY_KEYS, laneTakes, modifierOf, PLAY_ACTION_LABELS, PLAY_ACTIONS, sharedPlayKeys, type PlayAction } from '../input/playKeys';
import type { CustomPart, SkinParts } from '../render/skins';
import {
  activeCovers,
  bindingLabel,
  bindingsFor,
  clampHiSpeed,
  DEFAULT_SETTINGS,
  greenNumber,
  HI_SPEED_MAX,
  HI_SPEED_MIN,
  JUDGEMENT_OPACITIES,
  KEY_BEAM_MAX,
  keyLabel,
  laneKeysFor,
  MAX_COVER,
  MAX_JUDGE_LINE,
  MIN_JUDGE_LINE,
  OFFSET_MAX,
  padBindingsFor,
  padMenuFor,
  padPlayOf,
  playKeysOf,
  rebindKey,
  secondBindingsFor,
  sfxLevel,
  TURNTABLE_RELEASE_MAX,
  TURNTABLE_RELEASE_MIN,
  TURNTABLE_STEPS_MAX,
  withCovers,
  withPlayKey,
  type BgaQuality,
  type FxQuality,
  type StageFx,
  type DisplayMode,
  type HitEffectSize,
  type JudgePosition,
  type ScrollMode,
  type Settings,
} from '../settings/settings';
import type { CalibrationStep } from './CalibrationScreen';
import { desktopShell, heldEscLeaves } from './displayMode';
import { GRAPHICS_MODE_NAMES, graphicsModeHelp, graphicsShell, parseGraphicsModeInfo, type GraphicsMode, type GraphicsModeInfo } from './graphicsMode';
import { CustomAssetRows, packChoices, partValue, usePacks, withPartValue } from './CustomAssets';
import { GearPreview } from './GearPreview';
import { KeyGhostTest } from './KeyGhostTest';
import { NoteColorsPanel, presetName } from './NoteColorsPanel';
import { PadInputTest } from './PadInputTest';
import { coverText, judgeLineText, signedMs, speedText } from './format';
import { arrowTarget, type NavStop } from './gridNav';
import { ActionOption, Choice, FoldRows, HUD_TYPE_CHOICES, NumberOption, OptionalNumberOption, PART_CHOICES, pct, Toggle } from './optionRows';
import { PACEMAKER_LABELS, PresentationRow, RuleRow } from './PlayOptions';
import { focusSettings } from './presentation';
import { HintBar, TopBar, type KeyHint } from './shell';
import { useWindowListeners } from './windowListeners';
import { useTwoPress } from './twoPress';
import { keyPairText, syncTestKeys } from './visualSync';

interface Props {
  settings: Settings;
  onSettingsChange: (s: Settings) => void;
  onBack: () => void;
  onCalibrate: (step: CalibrationStep) => void;
  /** The click-track sync test, on autoplay or played by hand; it comes back to the 싱크 tab. */
  onSyncTest: (byHand: boolean) => void;
  /** The tab to open on, and the one gone to (the app opens the settings again where they were left). */
  initialTab?: SettingsTab;
  onTab?: (tab: SettingsTab) => void;
  /** The test id of the row to focus first (the tool come back from), else the tab's first row. */
  initialFocus?: string;
  /** 모두 초기화 can be undone now (the app keeps the settings of before it for RESET_UNDO_MS, on any screen). */
  canUndoReset: boolean;
  onReset: () => void;
  onUndoReset: () => void;
}

export type SettingsTab = 'play' | 'sync' | 'gear' | 'fx' | 'sound' | 'keys' | 'mapper';

/** The tabs in order: name and the line after it over the rows. */
const TABS: [SettingsTab, string, string][] = [
  ['play', '플레이', '노트가 내려오는 모습과 게이지'],
  ['sync', '싱크', '소리와 노트, 판정이 어긋날 때'],
  ['gear', '기어·노트', '모양과 색'],
  ['fx', '화면·연출', '화면 모드와 배경, 빛'],
  ['sound', '소리', '음악과 효과음'],
  ['keys', '조작', '키보드와 게임패드'],
  ['mapper', '채보 생성', '채보를 만드는 모델'],
];
/** Tabs whose rows change the gear or how the notes come down: it plays beside them (on the others it is not drawn). */
const PREVIEW_TABS: ReadonlySet<SettingsTab> = new Set(['play', 'gear']);

const HIT_SIZES: [HitEffectSize, string][] = [
  ['large', '크게'],
  ['normal', '보통'],
  ['small', '작게'],
  ['off', '끄기'],
];
const STAGE_FX: [StageFx, string][] = [
  ['off', '끔'],
  ['low', '약하게'],
  ['standard', '보통'],
  ['high', '강하게'],
];
const beamText = (v: number) => (v === 0 ? '끔' : pct(v));
const nameIn = <T extends string>(choices: [T, string][], id: T) => choices.find(([c]) => c === id)?.[1] ?? id;
/** Said of every fold, before what this one holds. */
const FOLD_HELP = 'Enter나 →로 펼치고 ←로 접습니다.';
/**
 * The mapper's settings before the player changes any, as the server reads them (mapper/runtime.py,
 * mapper_config): config/mapper.json, and 1 for the difficulty scale where the file names none.
 */
const MAPPER_DEFAULTS: Partial<MapperSettings> = { starsScale: 1, ...(mapperJson as Partial<MapperSettings>) };

/** What the hand-played sync test's keys move, in the key mode it is played in (its keys are those no lane takes). */
function syncKeysHelp(settings: Settings): string {
  const keys = syncTestKeys(laneKeysFor(settings, settings.lastKeyMode), true);
  const moves = [keys.visual && `${keyPairText(keys.visual)}로 표시 오프셋`, keys.judgement && `${keyPairText(keys.judgement)}로 판정 오프셋`].filter((m) => m);
  return moves.length > 0 ? `${moves.join(', ')}을 옮기고 두 값은 화면 왼쪽 위에 보입니다.` : '레인이 쓰지 않는 키가 없어 오프셋은 옮길 수 없습니다.';
}

/** Elements whose keys are their own: text fields keep the arrows, Q, E and the page keys. */
function typing(target: EventTarget | null): boolean {
  return target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && target.type !== 'checkbox') || target instanceof HTMLSelectElement;
}

/** The focusable controls of the rows, in order (the ‹ › of a row are its, not stops of their own). */
function rowStops(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('button, a[href], textarea, [tabindex]')].filter(
    (el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0,
  );
}

/**
 * The rows' controls as the arrows see them (see arrowTarget): a key cap names its line and lane
 * itself (data-nav-line, data-lane); the cells of a grid of keys are in rows as they lie, their
 * column their place along the row; anything else is on the line of its row of buttons or its
 * option row, or alone.
 */
function navStops(stops: HTMLElement[]): NavStop[] {
  const ids = new Map<Element, string>();
  const idOf = (el: Element) => {
    let id = ids.get(el);
    if (id === undefined) {
      id = `line${ids.size}`;
      ids.set(el, id);
    }
    return id;
  };
  const nav = stops.map((el): NavStop => {
    if (el.dataset.navLine) return { line: el.dataset.navLine, column: Number(el.dataset.lane ?? 0) };
    const grid = el.closest('.play-key-grid');
    if (grid) return { line: `${idOf(grid)}@${Math.round(el.getBoundingClientRect().top)}`, column: 0 };
    return { line: idOf(el.closest('.opt-actions, .row, .pad-row') ?? el.closest('.opt') ?? el), column: null };
  });
  nav.forEach((s, i) => {
    if (s.line.includes('@') && i > 0 && nav[i - 1].line === s.line) s.column = (nav[i - 1].column ?? 0) + 1;
  });
  return nav;
}

const ARROWS: Record<string, 'up' | 'down' | 'left' | 'right'> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };

/**
 * What a key or pad control is being bound for, as the hint bar names it (a run goes on to the
 * next lane), or the pad's input check, which has the pad to itself too.
 */
type CaptureKind = 'key' | 'second' | 'run' | 'playKey' | 'pad' | 'padRun' | 'padButton' | 'padTest';

const CAPTURE_HINTS: Record<CaptureKind, KeyHint[]> = {
  key: [{ keys: ['아무 키'], label: '이 레인에 지정' }],
  second: [
    { keys: ['아무 키'], label: '보조 키로 지정' },
    { keys: ['Backspace'], label: '비우기' },
  ],
  run: [{ keys: ['아무 키'], label: '지정하고 다음 레인으로' }],
  playKey: [{ keys: ['아무 키'], label: '지정 (Ctrl·Alt·Shift와 함께도)' }],
  pad: [{ keys: ['패드 버튼'], label: '이 레인에 지정' }],
  padRun: [{ keys: ['패드 버튼'], label: '지정하고 다음 레인으로' }],
  padButton: [
    { keys: ['패드 버튼'], label: '지정' },
    { keys: ['Backspace'], label: '비우기' },
  ],
  // the keyboard's Esc is the end hint; with the pad working the menus, only Start held shows
  padTest: [{ keys: [], pad: ['Start'], label: '길게 눌러 닫기' }],
};

/** Tabs with a number among their rows: Shift moves it by its bigger step. */
const BIG_STEP_TABS: ReadonlySet<SettingsTab> = new Set(['play', 'sync', 'gear', 'fx', 'sound', 'mapper']);

/** The keys of a tab (a pad's buttons beside them, shown while the pad works the menus). */
function tabHints(tab: SettingsTab, device: BindDevice): KeyHint[] {
  const tabs: KeyHint = { keys: ['Q', 'E'], pad: ['LB', 'RB'], label: '탭' };
  // on the key mode tabs of 조작 ←→ change the mode, on a line of keys the lane
  const hints: KeyHint[] = [
    { keys: ['↑', '↓'], pad: ['↑', '↓'], label: '항목' },
    { keys: ['←', '→'], pad: ['←', '→'], label: tab === 'keys' ? '모드 · 레인' : '값' },
  ];
  // (elsewhere Enter opens a fold and presses the tab's buttons)
  hints.push({ keys: ['Enter'], pad: ['A'], label: tab === 'keys' ? (device === 'pad' ? '지정' : '바꾸기') : tab === 'sync' ? '열기' : '펼치기 · 누르기' });
  if (BIG_STEP_TABS.has(tab) || (tab === 'keys' && device === 'pad')) hints.push({ keys: ['Shift'], label: '큰 단계', minor: true });
  return [...hints, tabs];
}

/** What the 조작 tab binds: the keyboard's keys or a pad's controls. */
type BindDevice = 'keyboard' | 'pad';

/** How long 모두 초기화 can be undone (from its last press; its second press waits TWO_PRESS_MS). */
export const RESET_UNDO_MS = 10000;

/**
 * The settings as an arcade option screen: the tabs down the left (Q / E, LB / RB on a pad), in the
 * middle a row per setting with its value between ‹ › (↑↓ choose a row, ←→ change it) over the help
 * of the row under the cursor, and, on the tabs that change it, the gear as it will be played on the
 * right. A tab shows what is changed often; the rest of its rows are folded under one that names them.
 */
export function SettingsScreen({
  settings,
  onSettingsChange,
  onBack,
  onCalibrate,
  onSyncTest,
  initialTab = 'play',
  onTab,
  initialFocus,
  canUndoReset,
  onReset,
  onUndoReset,
}: Props) {
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => onSettingsChange({ ...settings, [key]: value });
  const setPart = <K extends keyof SkinParts>(key: K, value: SkinParts[K]) => onSettingsChange({ ...settings, parts: { ...settings.parts, [key]: value } });
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  // the player's own asset packs (CustomAssets.tsx)
  const { packs, version: packsVersion, reload: reloadPacks } = usePacks();
  const setPartValue = (part: CustomPart, value: string) => onSettingsChange({ ...settings, parts: withPartValue(settings.parts, part, value) });
  /** The help of the row under the cursor, and how that row shows its default while its value is another. */
  const [help, setHelp] = useState('');
  const [helpDefault, setHelpDefault] = useState<string | null>(null);
  const showHelp = useCallback((text: string) => {
    setHelp(text);
    setHelpDefault(null);
  }, []);
  /** The side notes' row has the focus: the preview shows a key mode with side lanes. */
  const [sideRow, setSideRow] = useState(false);
  /** The folds that are open, by name. */
  const [folds, setFolds] = useState<ReadonlySet<string>>(new Set());
  /** The key mode whose note colours the 노트 색 fold shows, and colours being picked there, not kept yet. */
  const [colorMode, setColorMode] = useState<KeyModeId>(settings.lastKeyMode);
  const [colorDraft, setColorDraft] = useState<number[] | null>(null);
  /** What the 조작 tab shows the controls of, and of which key mode (one at a time, as tabs). */
  const [device, setDevice] = useState<BindDevice>('keyboard');
  const [bindMode, setBindMode] = useState<KeyModeId>(settings.lastKeyMode);
  const rows = useRef<HTMLDivElement>(null);
  /** The tab's name line and its rows: the arrows go through both (a tab's own button sits on its name's line). */
  const main = useRef<HTMLElement>(null);
  const [headAction, setHeadAction] = useState<HTMLDivElement | null>(null);
  /** What a key or pad control is being bound for in the 조작 tab (the hints), or null. */
  const [capture, setCapture] = useState<CaptureKind | null>(null);
  /** The lane the arrows keep through a line of buttons between two of lanes (see arrowTarget). */
  const column = useRef<number | null>(null);

  // a tab opens on its first row, with the focus there (a click on a tab leaves the focus on it).
  // `awaited`: it had no row yet (its rows come with the server's answer), so the first of them
  // takes the cursor when they do, unless it was put on a row meanwhile
  const awaited = useRef(false);
  const focusFirstRow = () =>
    requestAnimationFrame(() => {
      const first = rows.current ? rowStops(rows.current)[0] : undefined;
      awaited.current = !first;
      first?.focus({ preventScroll: true });
    });
  const focusLateRows = useCallback(() => {
    const at = document.activeElement;
    if (awaited.current && (!at || at === document.body || at.closest('.settings-nav'))) focusFirstRow();
  }, []);
  useEffect(() => {
    showHelp('');
    setSideRow(false);
    rows.current?.scrollTo(0, 0);
    onTab?.(tab);
  }, [tab]);
  // the help under the rows is as tall as its text: the row under the cursor stays in sight as it grows
  useLayoutEffect(() => {
    const at = document.activeElement;
    if (at instanceof HTMLElement && rows.current?.contains(at)) at.scrollIntoView({ block: 'nearest' });
  }, [help, helpDefault]);
  useEffect(() => {
    // back from a tool of the tab (the sync test, a calibration step), on its row
    const tool = initialFocus ? rows.current?.querySelector<HTMLElement>(`[data-testid="${initialFocus}"]`) : null;
    if (!tool) focusFirstRow();
    else
      requestAnimationFrame(() => {
        tool.focus({ preventScroll: true });
        tool.scrollIntoView({ block: 'nearest' });
      });
  }, []);
  const stepTab = (dir: 1 | -1) => {
    const at = TABS.findIndex(([id]) => id === tab);
    setTab(TABS[(at + dir + TABS.length) % TABS.length][0]);
    focusFirstRow();
  };

  // Esc leaves (a key being bound and the rollover test take it first, see KeysPanel); Q / E and
  // PageUp / PageDown (LB / RB) change the tab; the arrows go through the rows: ↑↓ line to line,
  // ←→ along a line (keys and pad controls lane by lane; an option row takes ←→ itself).
  useWindowListeners(() => {
    const onKey = (e: KeyboardEvent) => {
      // a held key acts once: Enter or Esc that left the result of the sync test, or a calibration, neither starts it again nor leaves here too
      if (e.code === 'Escape') {
        e.preventDefault();
        if (!e.repeat) onBack();
        return;
      }
      if (typing(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.repeat && (e.code === 'Enter' || e.code === 'NumpadEnter')) {
        e.preventDefault();
        return;
      }
      if (e.code === 'KeyQ' || e.code === 'KeyE' || e.code === 'PageUp' || e.code === 'PageDown') {
        e.preventDefault();
        if (!e.repeat) stepTab(e.code === 'KeyQ' || e.code === 'PageUp' ? -1 : 1);
        return;
      }
      const key = ARROWS[e.code];
      if (!key || e.defaultPrevented) return;
      const root = main.current;
      const at = document.activeElement;
      if (!root || !(at instanceof HTMLElement)) return;
      const stops = rowStops(root);
      const from = stops.indexOf(at);
      if (from >= 0) {
        // a pad's d-pad goes the same way (the event is taken here, so the menu bridge does not move it again)
        e.preventDefault();
        const nav = navStops(stops);
        const next = arrowTarget(nav, from, key, column.current);
        if (next < 0) return;
        column.current = nav[next].column ?? column.current;
        stops[next].focus();
        stops[next].scrollIntoView({ block: 'nearest' });
      } else if (at.closest('.settings-nav') && key === 'down') {
        e.preventDefault();
        (rows.current ? rowStops(rows.current)[0] : stops[0])?.focus();
      }
    };
    return { keydown: onKey };
  });

  const row = {
    onHelp: (text: string) => {
      showHelp(text);
      setSideRow(false);
    },
    onDefault: setHelpDefault,
  };
  const d = DEFAULT_SETTINGS;
  const fold: FoldOf = (id, holds = '') => ({
    open: folds.has(id),
    onOpen: (open: boolean) =>
      setFolds((was) => {
        const next = new Set(was);
        if (open) next.add(id);
        else next.delete(id);
        return next;
      }),
    onHelp: row.onHelp,
    help: holds ? `${holds} ${FOLD_HELP}` : FOLD_HELP,
    testId: `more-${id}`,
  });
  const changedOf = (...keys: (keyof Settings)[]) => keys.filter((k) => settings[k] !== d[k]).length;
  // 집중 plays with some values of its own (presentation.ts): the rows of those say which
  const focus = settings.presentation[settings.lastKeyMode] === 'focus' ? focusSettings(settings) : null;
  const inFocus = <K extends keyof Settings>(key: K, text: (v: Settings[K]) => string) =>
    focus && focus[key] !== settings[key] ? `집중에서는 ${text(focus[key])}` : undefined;
  const onOff = (v: boolean) => (v ? '켬' : '끔');
  // the colours show the key mode they are of; the side notes' row shows them on 4K+FX or
  // 6K+FX when that key mode has no side lanes
  const colours = tab === 'gear' && folds.has('colors');
  const shownMode = colours ? colorMode : settings.lastKeyMode;
  const previewMode: KeyModeId = sideRow && !keyModes[shownMode].lanes.some((l) => l.kind === 'side') ? (shownMode === '4K' ? '4K+FX' : '6K+FX') : shownMode;
  const playKeys = playKeysOf(settings);
  const keyPair = (down: PlayAction, up: PlayAction) => `${bindingLabel(playKeys[down])} / ${bindingLabel(playKeys[up])}`;
  const [, heading, subtitle] = TABS.find(([id]) => id === tab) ?? TABS[0];

  let content: ReactNode;
  switch (tab) {
    case 'play':
      content = (
        <>
          <NumberOption
            {...row}
            label="노트 속도"
            testId="opt-hi-speed"
            value={settings.hiSpeed}
            defaultValue={d.hiSpeed}
            min={HI_SPEED_MIN}
            max={HI_SPEED_MAX}
            step={0.1}
            bigStep={0.5}
            format={speedText}
            onChange={(v) => set('hiSpeed', clampHiSpeed(v))}
            help={`노트가 내려오는 빠르기입니다. 미리보기 위의 '보이는 시간'은 노트가 나타나서 판정선에 닿기까지 걸리는 시간으로, 이 시간이 같으면 속도나 커버를 바꿔도 같은 빠르기로 느껴집니다. 플레이 중에는 ${keyPair('speedDown', 'speedUp')} 키로 바꿉니다(0.5씩은 ${keyPair('speedDownBig', 'speedUpBig')}).`}
          />
          <NumberOption
            {...row}
            label="노트 등장 위치"
            testId="opt-sudden"
            value={settings.sudden}
            defaultValue={d.sudden}
            min={0}
            max={MAX_COVER}
            step={0.01}
            bigStep={0.05}
            format={coverText}
            onChange={(v) => onSettingsChange(withCovers(settings, { sudden: v }))}
            help={`트랙 위쪽을 가려 노트가 나타나는 곳을 내립니다. 0%면 노트가 트랙 끝에서 나옵니다. 플레이 중에는 ${keyPair('suddenDown', 'suddenUp')} 키로 바꿉니다.`}
          />
          <NumberOption
            {...row}
            label="노트 사라짐 위치"
            testId="opt-hidden"
            value={settings.hidden}
            defaultValue={d.hidden}
            min={0}
            max={MAX_COVER}
            step={0.01}
            bigStep={0.05}
            format={coverText}
            onChange={(v) => onSettingsChange(withCovers(settings, { hidden: v }))}
            help="판정선 바로 위를 가려 노트가 미리 사라지게 합니다. 0%면 노트가 판정선까지 보입니다."
          />
          <NumberOption
            {...row}
            label="판정선 위치"
            testId="opt-lift"
            value={settings.judgeLinePosition}
            defaultValue={d.judgeLinePosition}
            min={MIN_JUDGE_LINE}
            max={MAX_JUDGE_LINE}
            step={0.01}
            bigStep={0.05}
            format={judgeLineText}
            onChange={(v) => onSettingsChange(withCovers(settings, { judgeLinePosition: v }))}
            help={`판정선을 올리거나(+) 내립니다(−). −20%면 판정선이 기어에 붙습니다. 플레이 중에는 ${keyPair('liftDown', 'liftUp')} 키로 바꿉니다.`}
          />
          <RuleRow {...row} rule="gauge" testId="opt-gauge" settings={settings} onSettingsChange={onSettingsChange} defaultValue={d.gaugeType} />
          <RuleRow
            {...row}
            rule="pacemaker"
            testId="opt-pacemaker"
            settings={settings}
            onSettingsChange={onSettingsChange}
            defaultValue={d.pacemaker}
            note={inFocus('pacemaker', (v) => PACEMAKER_LABELS[v])}
          />
          <FoldRows
            {...fold('play')}
            label="더 보기"
            names="커버 사용 · 보이는 시간 유지 · 스크롤 · 자동 일시정지"
            changed={changedOf('coversOn', 'keepVisibleTime', 'scrollMode', 'pauseOnBlur')}
          >
            <Toggle
              {...row}
              label="커버 사용"
              testId="opt-covers-on"
              value={settings.coversOn}
              defaultValue={d.coversOn}
              onChange={(v) => onSettingsChange(withCovers(settings, { coversOn: v }))}
              help={`노트 등장 위치와 사라짐 위치의 커버를 한 번에 켜고 끕니다. 플레이 중에는 ${bindingLabel(playKeys.covers)} 키로 바꿉니다.`}
            />
            <Toggle
              {...row}
              label="보이는 시간 유지"
              testId="opt-keep-green"
              value={settings.keepVisibleTime}
              defaultValue={d.keepVisibleTime}
              onChange={(v) => set('keepVisibleTime', v)}
              help="노트 등장 위치나 판정선 위치를 옮겨도 '보이는 시간'이 그대로이도록 노트 속도를 함께 바꿉니다."
            />
            <Choice
              {...row}
              label="스크롤"
              testId="opt-scroll"
              value={settings.scrollMode}
              defaultValue={d.scrollMode}
              options={
                [
                  ['time', '시간 고정'],
                  ['beat', 'BPM 연동'],
                ] as [ScrollMode, string][]
              }
              onChange={(m) => set('scrollMode', m)}
              help="'시간 고정'은 곡 내내 같은 빠르기이고, 'BPM 연동'은 곡이 빨라지는 구간에서 노트도 빨라집니다."
            />
            <Toggle
              {...row}
              label="창을 벗어나면 일시정지"
              testId="opt-pause-on-blur"
              value={settings.pauseOnBlur}
              defaultValue={d.pauseOnBlur}
              onChange={(v) => set('pauseOnBlur', v)}
              help="다른 창으로 옮기거나 창이 가려지면 플레이를 멈춥니다. 알림이나 실수로 누른 Windows 키에 판이 깨지지 않습니다(오토와 리플레이는 멈추지 않습니다)."
            />
          </FoldRows>
          <ResetGroup onHelp={row.onHelp} undo={canUndoReset} onReset={onReset} onUndo={onUndoReset} />
        </>
      );
      break;
    case 'sync':
      content = (
        <>
          <WithTool
            testId="open-calibration-settings"
            action="측정"
            help="메트로놈 소리에 맞춰 키를 눌러 평균 오차를 재고, 그 값을 판정 오프셋에 넣습니다."
            onHelp={row.onHelp}
            onPress={() => onCalibrate('input')}
          >
            <NumberOption
              {...row}
              label="판정 오프셋"
              testId="opt-input-offset"
              value={settings.inputOffsetMs}
              defaultValue={d.inputOffsetMs}
              min={-OFFSET_MAX}
              max={OFFSET_MAX}
              step={1}
              bigStep={5}
              format={signedMs}
              onChange={(v) => set('inputOffsetMs', v)}
              help="제때 쳤는데 FAST나 SLOW가 한쪽으로 몰릴 때 맞춥니다. SLOW가 많으면 +, FAST가 많으면 −로 옮기세요. 오른쪽 '측정'으로 재거나 결과 화면이 알려 주는 값을 쓸 수도 있습니다. ←→ 1ms, Shift와 함께 5ms."
            />
          </WithTool>
          <WithTool
            testId="open-visual-calibration-settings"
            action="맞추기"
            help="메트로놈 소리와 함께 노트가 판정선에 닿도록 ←→로 옮기고 Enter로 저장합니다."
            onHelp={row.onHelp}
            onPress={() => onCalibrate('visual')}
          >
            <NumberOption
              {...row}
              label="표시 오프셋"
              testId="opt-visual-offset"
              value={settings.visualOffsetMs}
              defaultValue={d.visualOffsetMs}
              min={-OFFSET_MAX}
              max={OFFSET_MAX}
              step={1}
              bigStep={5}
              format={signedMs}
              onChange={(v) => set('visualOffsetMs', v)}
              help="소리와 노트가 어긋나 보일 때 맞춥니다. 노트가 소리보다 늦게 닿아 보이면 +로 옮기세요. 오른쪽 '맞추기'로 보면서 정할 수도 있습니다. ←→ 1ms, Shift와 함께 5ms."
            />
          </WithTool>
          <div className="opt-tools" data-testid="sync-tests">
            <span className="opt-name">싱크 테스트</span>
            <div className="opt-actions">
              <button
                type="button"
                className="small"
                data-testid="settings-sync-auto"
                onFocus={() => row.onHelp('박자 소리에 맞춰 노트를 자동으로 칩니다. 보면서 ←→로 표시 오프셋을 옮길 수 있습니다. 끝나면 이 탭으로 돌아옵니다.')}
                onClick={() => onSyncTest(false)}
              >
                오토로 보기
              </button>
              <button
                type="button"
                className="small"
                data-testid="settings-sync-play"
                onFocus={() => row.onHelp(`박자 소리에 맞춰 ${settings.lastKeyMode}로 직접 칩니다. ${syncKeysHelp(settings)} 끝나면 이 탭으로 돌아옵니다.`)}
                onClick={() => onSyncTest(true)}
              >
                직접 치기
              </button>
            </div>
          </div>
        </>
      );
      break;
    case 'gear':
      content = (
        <>
          <Choice
            {...row}
            label="기어"
            testId="opt-deck-style"
            value={partValue(settings.parts, 'deck')}
            defaultValue={d.parts.deck}
            options={packChoices(PART_CHOICES.deck, 'deck', packs, settings.parts.custom?.deck)}
            onChange={(v) => setPartValue('deck', v)}
            help="트랙을 담는 기어입니다. 판정선 아래 받침과 트랙 양옆 테두리, 게이지·점수판의 모양이 함께 바뀝니다."
          />
          <Choice
            {...row}
            label="노트"
            testId="opt-note-style"
            value={partValue(settings.parts, 'note')}
            defaultValue={d.parts.note}
            options={packChoices(PART_CHOICES.note, 'note', packs, settings.parts.custom?.note)}
            onChange={(v) => setPartValue('note', v)}
            help="노트 모양입니다. 롱노트도 어울리는 모양으로 함께 바뀝니다."
          />
          <Choice
            {...row}
            onHelp={(text) => {
              showHelp(text);
              setSideRow(true);
            }}
            label="사이드 노트"
            testId="opt-side-style"
            value={settings.parts.side}
            defaultValue={d.parts.side}
            options={PART_CHOICES.side}
            onChange={(v) => setPart('side', v)}
            help="4K+FX·6K+FX 사이드 노트의 모양입니다. 사이드 노트는 건반 레인의 왼쪽·오른쪽 절반을 덮습니다."
          />
          <Choice
            {...row}
            label="타격 효과"
            testId="opt-hit-style"
            value={partValue(settings.parts, 'hit')}
            defaultValue={d.parts.hit}
            options={packChoices(PART_CHOICES.hit, 'hit', packs, settings.parts.custom?.hit)}
            onChange={(v) => setPartValue('hit', v)}
            help="노트를 치거나 롱노트를 누르고 있을 때의 효과 모양입니다. 크기는 아래 '글자와 표시'에 있습니다."
          />
          <Choice
            {...row}
            label="카메라"
            testId="opt-camera"
            value={settings.cameraPreset}
            defaultValue={d.cameraPreset}
            options={Object.entries(cameraConfig.presets).map(([id, p]) => [id, p.label])}
            onChange={(id) => set('cameraPreset', id)}
            help="트랙을 내려다보는 높이와 각도입니다. 평면은 원근이 없어 레일이 나란하고 노트가 화면 위에서 아래까지 같은 빠르기로 내려옵니다."
          />
          <NumberOption
            {...row}
            label="레인 폭"
            testId="opt-lane-width"
            value={settings.laneWidthScale}
            defaultValue={d.laneWidthScale}
            min={0.8}
            max={1.4}
            step={0.05}
            bigStep={0.1}
            format={pct}
            onChange={(v) => set('laneWidthScale', v)}
            help="트랙과 노트의 폭입니다."
          />
          <FoldRows {...fold('colors', '레인마다 노트 색을 고릅니다.')} label="노트 색" names={presetName(settings)} changed={changedOf('noteColors')}>
            <NoteColorsPanel settings={settings} onSettingsChange={onSettingsChange} onHelp={row.onHelp} mode={colorMode} onMode={setColorMode} onDraft={setColorDraft} />
          </FoldRows>
          <FoldRows
            {...fold('marks', '트랙 위에 보이는 글자와 선, 빛을 고릅니다.')}
            label="글자와 표시"
            names="효과 크기 · 글꼴 · 판정 위치 · 오차 막대 · 마디선"
            changed={changedOf('hitEffectSize', 'keyBeamLength', 'hudType', 'judgePosition', 'judgementOpacity', 'showErrorMs', 'errorBar', 'judgeCounter', 'barLines')}
          >
            <Choice
              {...row}
              label="타격 효과 크기"
              testId="opt-hit-effect"
              value={settings.hitEffectSize}
              defaultValue={d.hitEffectSize}
              options={HIT_SIZES}
              onChange={(v) => set('hitEffectSize', v)}
              note={inFocus('hitEffectSize', (v) => nameIn(HIT_SIZES, v))}
              help="노트를 치거나 롱노트를 누르고 있을 때 판정선에 번지는 빛의 크기입니다."
            />
            <NumberOption
              {...row}
              label="키 빔 길이"
              testId="opt-key-beam"
              value={settings.keyBeamLength}
              defaultValue={d.keyBeamLength}
              min={0}
              max={KEY_BEAM_MAX}
              step={0.1}
              bigStep={0.5}
              format={beamText}
              onChange={(v) => set('keyBeamLength', v)}
              note={inFocus('keyBeamLength', beamText)}
              help="키를 누르는 동안 판정선에서 올라오는 빛의 길이입니다. 0이면 켜지지 않습니다."
            />
            <Choice
              {...row}
              label="판정·콤보 글꼴"
              testId="opt-hud-type"
              value={settings.hudType}
              defaultValue={d.hudType}
              options={HUD_TYPE_CHOICES}
              onChange={(v) => set('hudType', v)}
              help="판정과 콤보를 쓰는 글꼴과 색입니다. 기어에 맞출지, 기어와 상관없이 기본 글꼴로 쓸지 고릅니다."
            />
            <Choice
              {...row}
              label="판정 표시 위치"
              testId="opt-judge-position"
              value={settings.judgePosition}
              defaultValue={d.judgePosition}
              options={
                [
                  ['low', '낮게'],
                  ['mid', '보통'],
                  ['high', '높게'],
                ] as [JudgePosition, string][]
              }
              onChange={(p) => set('judgePosition', p)}
              help="판정과 콤보를 트랙 위 어느 높이에 둘지 정합니다."
            />
            <Choice
              {...row}
              label="판정·콤보 진하기"
              testId="opt-judge-opacity"
              value={String(settings.judgementOpacity)}
              defaultValue={String(d.judgementOpacity)}
              options={JUDGEMENT_OPACITIES.map((v): [string, string] => [String(v), pct(v)])}
              onChange={(v) => set('judgementOpacity', Number(v))}
              help="낮추면 판정 글자와 콤보 숫자가 옅어져 그 뒤로 지나가는 노트가 비쳐 보입니다."
            />
            <Toggle
              {...row}
              label="판정 ms 오차 표시"
              testId="opt-error-ms"
              value={settings.showErrorMs}
              defaultValue={d.showErrorMs}
              onChange={(v) => set('showErrorMs', v)}
              help="판정 아래에 몇 ms 빠르거나 늦었는지 보여 줍니다."
            />
            <Toggle
              {...row}
              label="판정 오차 막대"
              testId="opt-error-bar"
              value={settings.errorBar}
              defaultValue={d.errorBar}
              onChange={(v) => set('errorBar', v)}
              note={inFocus('errorBar', onOff)}
              help="판정 아래 막대에 최근 20번 친 타이밍을 보여 줍니다. 왼쪽이 FAST, 오른쪽이 SLOW이고, 가운데 옅은 칸이 최고 판정 범위, 긴 선이 평균입니다."
            />
            <Toggle
              {...row}
              label="판정 카운터"
              testId="opt-judge-counter"
              value={settings.judgeCounter}
              defaultValue={d.judgeCounter}
              onChange={(v) => set('judgeCounter', v)}
              help="점수판 아래에 지금까지의 BREAK 수와 FAST·SLOW 수를 보여 줍니다."
            />
            <Toggle
              {...row}
              label="마디선"
              testId="bar-lines"
              value={settings.barLines}
              defaultValue={d.barLines}
              onChange={(v) => set('barLines', v)}
              help="마디마다 트랙을 가로지르는 선을 긋습니다."
            />
          </FoldRows>
          <FoldRows {...fold('assets', '직접 만든 그림을 기어·노트·타격 효과로 씁니다. 넣은 그림은 위의 기어·노트·타격 효과에서 고릅니다.')} label="내 에셋" names="에셋 폴더 · 그림 만들기 · 팩 목록">
            <CustomAssetRows row={row} packs={packs} reload={reloadPacks} />
          </FoldRows>
        </>
      );
      break;
    case 'fx':
      content = (
        <>
          <DisplayModeRow {...row} settings={settings} onSettingsChange={onSettingsChange} />
          <PresentationRow {...row} testId="opt-presentation" settings={settings} onSettingsChange={onSettingsChange} />
          <Toggle
            {...row}
            label="스테이지 배경"
            testId="opt-stage-backdrop"
            value={settings.stageBackdrop}
            defaultValue={d.stageBackdrop}
            onChange={(v) => set('stageBackdrop', v)}
            help="곡 그림으로 만든 움직이는 배경과 무대입니다. 끄면 흐린 곡 그림만 남습니다."
          />
          <NumberOption
            {...row}
            label="배경 밝기"
            testId="opt-bg-brightness"
            value={settings.bgBrightness}
            defaultValue={d.bgBrightness}
            min={0}
            max={1}
            step={0.05}
            bigStep={0.25}
            format={pct}
            onChange={(v) => set('bgBrightness', v)}
            note={inFocus('bgBrightness', pct)}
            help="플레이 배경(곡 그림과 영상)의 밝기입니다."
          />
          <Choice
            {...row}
            label="이펙트 품질"
            testId="opt-fx-quality"
            value={settings.fxQuality}
            defaultValue={d.fxQuality}
            options={
              [
                ['ultra', '최상'],
                ['high', '높음'],
                ['medium', '보통'],
                ['low', '낮음'],
              ] as [FxQuality, string][]
            }
            onChange={(v) => set('fxQuality', v)}
            help="빛 번짐과 움직이는 배경의 선명도입니다. 플레이가 끊기면 한 단계씩 낮추세요. 낮음은 둘 다 끄고 가장 가볍게 그립니다."
          />
          <Toggle
            {...row}
            label="번쩍임 줄이기"
            testId="opt-reduced-flash"
            value={settings.reducedFlash}
            defaultValue={d.reducedFlash}
            onChange={(v) => set('reducedFlash', v)}
            help="번쩍이는 빛을 아주 옅게 하고 색 번짐과 반전을 없앱니다. 타격 효과와 FEVER, 카메라 연출도 약해지고, 기어의 불빛은 깜빡이지 않고 천천히 오르내립니다."
          />
          <FoldRows
            {...fold('fx')}
            label="더 보기"
            names={`스테이지 연출 · 카메라 연출 · 배경 영상 · 유튜브 화질${graphicsShell() ? ' · 그래픽 호환' : ''}`}
            changed={changedOf('stageFx', 'cameraFx', 'bga', 'bgaQuality')}
          >
            <Choice
              {...row}
              label="스테이지 연출"
              testId="opt-stage-fx"
              value={settings.stageFx}
              defaultValue={d.stageFx}
              options={STAGE_FX}
              onChange={(v) => set('stageFx', v)}
              note={inFocus('stageFx', (v) => nameIn(STAGE_FX, v))}
              help="곡의 구간과 노트에 맞춰 카메라와 배경, 무대의 빛을 움직이는 세기입니다. 끄면 움직이는 배경도 꺼지고 곡이 끝날 때의 연출만 남습니다."
            />
            <NumberOption
              {...row}
              label="카메라 연출"
              testId="camera-fx"
              value={settings.cameraFx}
              defaultValue={d.cameraFx}
              min={0}
              max={1}
              step={0.1}
              bigStep={0.5}
              format={beamText}
              onChange={(v) => set('cameraFx', v)}
              note={inFocus('cameraFx', beamText)}
              help="트랙이 기울고 가까워지는 세기입니다. 0이면 카메라가 움직이지 않습니다. 판정선은 어느 값에서나 제자리에 있습니다."
            />
            <Toggle
              {...row}
              label="배경 영상 (BGA)"
              testId="opt-bga"
              value={settings.bga}
              defaultValue={d.bga}
              onChange={(v) => set('bga', v)}
              help="곡에 등록한 배경 영상을 재생합니다."
            />
            <Choice
              {...row}
              label="유튜브 배경 화질"
              testId="opt-bga-quality"
              value={settings.bgaQuality}
              defaultValue={d.bgaQuality}
              options={
                [
                  ['480p', '480p'],
                  ['720p', '720p'],
                  ['1080p', '1080p'],
                ] as [BgaQuality, string][]
              }
              onChange={(v) => set('bgaQuality', v)}
              help="유튜브 배경 영상을 이 화질까지만 받습니다. 배경은 어둡게 깔려 480p로도 충분하고, 높이면 플레이가 버벅일 수 있습니다(720p부터 초당 60프레임). 올린 영상 파일에는 쓰이지 않습니다."
            />
            <GraphicsModeRows {...row} />
          </FoldRows>
        </>
      );
      break;
    case 'sound':
      content = (
        <>
          <Toggle
            {...row}
            label="음소거"
            testId="opt-muted"
            value={settings.muted}
            defaultValue={d.muted}
            onChange={(v) => set('muted', v)}
            help="모든 소리를 끕니다. 곡 선택 화면에서는 M 키로도 켜고 끕니다."
          />
          <NumberOption
            {...row}
            label="음악"
            testId="opt-music-volume"
            value={settings.musicVolume}
            defaultValue={d.musicVolume}
            min={0}
            max={1}
            step={0.05}
            bigStep={0.25}
            format={pct}
            onChange={(v) => set('musicVolume', v)}
            help="곡과 키음의 크기입니다."
          />
          <NumberOption
            {...row}
            label="효과음"
            testId="opt-sfx-volume"
            value={settings.sfxVolume}
            defaultValue={d.sfxVolume}
            min={0}
            max={1}
            step={0.05}
            bigStep={0.25}
            format={pct}
            onChange={(v) => set('sfxVolume', v)}
            help="타격음과 메뉴 소리의 크기입니다."
          />
          <Toggle
            {...row}
            label="메뉴 소리"
            testId="opt-ui-sound"
            value={settings.uiSound}
            defaultValue={d.uiSound}
            onChange={(v) => set('uiSound', v)}
            help="메뉴에서 움직이거나 값을 바꿀 때 짧은 소리를 냅니다. 플레이 중에는 나지 않습니다."
          />
          <Toggle
            {...row}
            label="타격음"
            testId="opt-hit-sound"
            value={settings.hitSound}
            defaultValue={d.hitSound}
            onChange={(v) => set('hitSound', v)}
            help="키를 누를 때 타격음을 냅니다(키음이 나는 채보에서는 키음이 대신 납니다)."
          />
          <Toggle
            {...row}
            label="키음"
            testId="keysound-toggle"
            value={settings.keysound}
            defaultValue={d.keysound}
            onChange={(v) => set('keysound', v)}
            help="노트마다 그 노트가 따라가는 악기 소리를 붙여, 치면 그 소리가 나고 놓치면 빠집니다(가져온 BMS·bmson은 항상 원래 키음)."
          />
          <FoldRows
            {...fold('sound')}
            label="더 보기"
            names="타격음 종류 · 키음에 타격음 섞기 · 아나운서 · FX 사운드 · 소리 출력"
            changed={changedOf('hitSoundPack', 'stemAttack', 'announcerVoice', 'fxSound', 'audioOutput')}
          >
            <Choice
              {...row}
              label="타격음 종류"
              testId="opt-hit-sound-pack"
              value={settings.hitSoundPack}
              defaultValue={d.hitSoundPack}
              options={HIT_SOUND_PACKS.map((p): [HitSoundPack, string] => [p, HIT_SOUND_PACK_LABELS[p]])}
              onChange={(v) => {
                set('hitSoundPack', v);
                const lvl = sfxLevel(settings);
                if (lvl > 0 && typeof window !== 'undefined' && typeof window.AudioContext === 'function') {
                  try {
                    const eng = getAudioEngine();
                    eng.setSfxVolume(lvl);
                    if (eng.ctx.state === 'running') eng.playHitSound(v);
                  } catch {
                    // ignore preview failure in headless contexts
                  }
                }
              }}
              help="타격음의 음색입니다. 바꾸면 한 번 들려줍니다."
            />
            <Toggle
              {...row}
              label="키음에 타격음 섞기"
              testId="opt-stem-attack"
              value={settings.stemAttack}
              defaultValue={d.stemAttack}
              onChange={(v) => set('stemAttack', v)}
              help="악기 소리로 만든 키음을 칠 때 타격음을 작게 섞어 또렷하게 들리게 합니다. 보컬 노트에는 섞지 않습니다."
            />
            <Toggle
              {...row}
              label="아나운서"
              testId="opt-announcer-voice"
              value={settings.announcerVoice}
              defaultValue={d.announcerVoice}
              onChange={(v) => set('announcerVoice', v)}
              help="곡 시작과 FEVER, 클리어·풀콤보·ALL PERFECT·실패를 목소리로 알립니다. 아직은 기계 합성 음성이라 기본으로 꺼 둡니다. 크기는 효과음을 따릅니다."
            />
            <Toggle
              {...row}
              label="FX 사운드"
              testId="opt-fx-sound"
              value={settings.fxSound}
              defaultValue={d.fxSound}
              onChange={(v) => set('fxSound', v)}
              help="4K+FX·6K+FX에서 FX 롱노트를 누르고 있는 동안 곡에 효과가 걸립니다. 왼쪽은 소리가 닫혔다 열리고, 오른쪽은 박자에 맞춰 되풀이되거나 끊깁니다. 놓치거나 떼면 곧바로 원래 소리로 돌아옵니다."
            />
            <Choice<Settings['audioOutput']>
              {...row}
              label="소리 출력"
              testId="opt-audio-output"
              value={settings.audioOutput}
              defaultValue={d.audioOutput}
              options={[['low', '저지연'], ['stable', '안정']]}
              onChange={(v) => set('audioOutput', v)}
              help="저지연은 키를 누른 뒤 소리가 나기까지의 시간을 줄입니다. 소리가 끊기거나 튀면 안정을 고르세요. 다음 플레이나 싱크 측정부터 적용됩니다."
            />
          </FoldRows>
        </>
      );
      break;
    case 'keys':
      content = (
        <>
          <PickTabs
            name="bind-device"
            label="장치"
            value={device}
            options={[
              ['keyboard', '키보드'],
              ['pad', '게임패드'],
            ]}
            onPick={setDevice}
            onHelp={() => showHelp('키보드의 키와 게임패드의 버튼 가운데 어느 쪽을 지정할지 고릅니다. 둘은 함께 쓸 수 있습니다.')}
          />
          {device === 'keyboard' ? (
            <KeysPanel settings={settings} onSettingsChange={onSettingsChange} mode={bindMode} onMode={setBindMode} onHelp={showHelp} onCapture={setCapture} fold={fold} />
          ) : (
            <GamepadPanel settings={settings} onSettingsChange={onSettingsChange} mode={bindMode} onMode={setBindMode} onHelp={showHelp} onDefault={setHelpDefault} onCapture={setCapture} fold={fold} />
          )}
        </>
      );
      break;
    case 'mapper':
      content = <MapperPanel onHelp={showHelp} onDefault={setHelpDefault} onRows={focusLateRows} actionSlot={headAction} fold={fold('mapper')} />;
      break;
  }
  const preview = PREVIEW_TABS.has(tab);

  return (
    <div className="menu-screen settings-screen screen-enter" data-testid="settings-screen">
      <TopBar name="설정">
        <button className="primary" onClick={onBack}>
          완료 <kbd>Esc</kbd>
        </button>
      </TopBar>
      <div className="settings-body">
        <nav className="settings-nav" role="tablist" aria-label="설정 탭">
          {TABS.map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              className={tab === id ? 'active' : ''}
              data-testid={`settings-tab-${id}`}
              onClick={() => {
                awaited.current = false;
                setTab(id);
              }}
            >
              {label}
            </button>
          ))}
          <span className="settings-nav-hint">
            <kbd>Q</kbd>
            <kbd>E</kbd> 탭 이동
          </span>
        </nav>
        <section className="settings-main" role="tabpanel" aria-label={heading} ref={main}>
          <header className="settings-head">
            <h2>{heading}</h2>
            <span>{subtitle}</span>
            {/* a tab's own button (채보 생성: 설치 · 다시 설치), at the end of its name's line */}
            <div className="settings-head-action" ref={setHeadAction} />
          </header>
          <div className="settings-rows" ref={rows}>
            <Fragment key={tab}>{content}</Fragment>
          </div>
          {/* what the row under the cursor means, and its default where its value is another */}
          <div className="settings-help" data-testid="settings-help">
            <p>{help || defaultHelp(tab, device)}</p>
            {helpDefault !== null && <span className="help-default">기본값 {helpDefault}</span>}
          </div>
        </section>
        {/* the gear as it will be played: every change of these tabs shows on it at once */}
        {preview && (
          <aside className="settings-side">
            <div className="settings-side-head">
              <span>미리보기</span>
              <b>{previewMode}</b>
              <span className="preview-time" title="노트가 나타나서 판정선에 닿기까지의 시간">
                <span>보이는 시간</span>
                <b data-testid="green-number">{Math.round(greenNumber(settings.hiSpeed, activeCovers(settings)))}ms</b>
              </span>
            </div>
            <GearPreview artVersion={packsVersion} settings={settings} keyMode={previewMode} laneColors={colours ? colorDraft ?? undefined : undefined} visibleTime={false} />
          </aside>
        )}
      </div>
      <HintBar
        hints={capture ? CAPTURE_HINTS[capture] : tabHints(tab, device)}
        end={[capture ? { keys: ['Esc'], label: capture === 'run' || capture === 'padRun' ? '멈추기' : capture === 'padTest' ? '닫기' : '취소' } : { keys: ['Esc'], pad: ['B'], label: '완료' }]}
      />
    </div>
  );
}

function defaultHelp(tab: SettingsTab, device: BindDevice): string {
  if (tab === 'keys') return device === 'pad' ? PAD_HELP : KEYS_HELP;
  return '항목을 고르면 여기에 설명이 나옵니다.';
}

const KEYS_HELP =
  '레인의 키를 누른 뒤 쓸 키를 입력하세요. 이미 쓰는 키를 고르면 서로 바뀝니다. 아래 줄은 보조 키로, 고른 뒤 Backspace로 비웁니다. 한글 입력 상태와 무관하게 동작합니다.';
const PAD_HELP = '레인을 누른 뒤 패드 버튼을 누르거나 턴테이블을 돌리면 지정됩니다 (Esc 취소). 키보드 키와 함께 쓸 수 있습니다.';
const MODIFIER_NAMES = { Shift: 'Shift', Ctrl: 'Ctrl', Alt: 'Alt', Meta: 'Win' } as const;

/** A key (or pad control) waiting to be bound: a lane's (`run`: then the next lane's, to the last), or a function's. */
type KeyCapture = { kind: 'lane'; mode: KeyModeId; lane: number; second: boolean; run: boolean } | { kind: 'play'; action: PlayAction };

/** Key names in a line of text, as caps (a bare "-" or "=" would read as punctuation). */
function KeyNames({ names }: { names: string[] }) {
  return (
    <>
      {names.map((name, i) => (
        <Fragment key={name}>
          {i > 0 && ' '}
          <kbd>{name}</kbd>
        </Fragment>
      ))}
    </>
  );
}

/** The release of a key just bound does nothing more (Space let go would press the focused button: the capture again). */
function swallowRelease(code: string): void {
  const onUp = (e: KeyboardEvent) => {
    if (e.code !== code) return;
    e.preventDefault();
    window.removeEventListener('keyup', onUp, { capture: true });
  };
  window.addEventListener('keyup', onUp, { capture: true });
}

/** A setting with a tool of its own at the end of its row (the offsets: 측정, 맞추기), the cursor's next stop after the setting. */
function WithTool({ testId, action, help, onHelp, onPress, children }: { testId: string; action: string; help: string; onHelp: (help: string) => void; onPress: () => void; children: ReactNode }) {
  return (
    <div className="opt-with-tool">
      {children}
      <button type="button" className="small" data-testid={testId} onFocus={() => onHelp(help)} onClick={onPress}>
        {action}
      </button>
    </div>
  );
}

/**
 * A few choices as tabs in a tab's rows. The arrows stop on the picked one alone; there ←→ pick
 * the one next to it, as an option row's change its value, and a click picks any.
 */
function PickTabs<T extends string>({ name, label, value, options, onPick, onHelp }: { name: string; label: string; value: T; options: [T, string][]; onPick: (id: T) => void; onHelp: () => void }) {
  const onKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.code !== 'ArrowLeft' && e.code !== 'ArrowRight') return;
    // (taken here: the screen's arrows then leave it alone)
    e.preventDefault();
    const next = options[options.findIndex(([id]) => id === value) + (e.code === 'ArrowLeft' ? -1 : 1)]?.[0];
    if (!next) return;
    onPick(next);
    e.currentTarget.parentElement?.querySelector<HTMLElement>(`[data-pick="${next}"]`)?.focus();
  };
  return (
    <div className="segmented wrap pick-tabs" role="tablist" aria-label={label} data-testid={name}>
      {options.map(([id, text]) => (
        <button
          key={id}
          role="tab"
          aria-selected={id === value}
          tabIndex={id === value ? 0 : -1}
          className={id === value ? 'active' : ''}
          data-testid={`${name}-${id}`}
          data-pick={id}
          onKeyDown={onKeyDown}
          onFocus={onHelp}
          onClick={() => onPick(id)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/** The key modes as tabs (설정 → 조작): the keys or pad controls of one mode show at a time (the user's, 2026-11-17). */
function KeyModeTabs({ name, mode, onMode, onHelp }: { name: 'keys' | 'pad'; mode: KeyModeId; onMode: (mode: KeyModeId) => void; onHelp: (help: string) => void }) {
  return (
    <PickTabs
      name={`${name}-mode`}
      label="키 모드"
      value={mode}
      options={enabledKeyModes.map((m): [KeyModeId, string] => [m, m])}
      onPick={onMode}
      onHelp={() => onHelp(name === 'keys' ? '키를 지정할 키 모드입니다. 고른 모드의 레인 키가 아래에 나옵니다.' : '패드 버튼을 지정할 키 모드입니다. 고른 모드의 레인 버튼이 아래에 나옵니다.')}
    />
  );
}

/**
 * The keyboard: the key modes as tabs, the picked mode's row with each lane's key and a second key
 * under it, then (folded) the keys of the in-play functions. A lane key that takes a function's key
 * (lanes are read first) and a function on the key of another are marked; a lane on Shift, Ctrl or
 * Alt gets the Windows notes.
 */
function KeysPanel({
  settings,
  onSettingsChange,
  mode,
  onMode,
  onHelp,
  onCapture,
  fold,
}: {
  settings: Settings;
  onSettingsChange: (s: Settings) => void;
  mode: KeyModeId;
  onMode: (mode: KeyModeId) => void;
  onHelp: (help: string) => void;
  onCapture: (kind: CaptureKind | null) => void;
  fold: FoldOf;
}) {
  const [capture, setCapture] = useState<KeyCapture | null>(null);
  const [ghostMode, setGhostMode] = useState<KeyModeId | null>(null);
  // another mode's tab: a lane of the mode left waits for no key, and its rollover test closes
  const pickMode = (next: KeyModeId) => {
    setCapture((c) => (c?.kind === 'lane' ? null : c));
    setGhostMode(null);
    onMode(next);
  };
  const playKeys = playKeysOf(settings);
  const shared = sharedPlayKeys(playKeys);
  useEffect(() => onCapture(capture === null ? null : capture.kind === 'play' ? 'playKey' : capture.run ? 'run' : capture.second ? 'second' : 'key'), [capture, onCapture]);
  useEffect(() => () => onCapture(null), [onCapture]);

  // the key pressed next is bound; Esc cancels (and stops a run), and the screen sees neither
  useEffect(() => {
    if (!capture) return;
    let modifier: string | null = null;
    const bindPlay = (action: PlayAction, key: string) => {
      onSettingsChange(withPlayKey(settings, action, key));
      setCapture(null);
    };
    const onDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.code === 'Escape') {
        setCapture(null);
        return;
      }
      if (e.repeat) return;
      swallowRelease(e.code);
      if (capture.kind === 'play') {
        // Ctrl / Alt / Shift wait for the key they go with; let go alone, the modifier key is the binding
        if (modifierOf(e.code)) modifier = e.code;
        else bindPlay(capture.action, bindingOf(e));
        return;
      }
      const clear = capture.second && (e.code === 'Backspace' || e.code === 'Delete');
      const next = rebindKey(settings, capture.mode, capture.lane, capture.second, clear ? null : e.code);
      if (!next) {
        const own = bindingsFor(settings, capture.mode)[capture.lane] === e.code;
        onHelp(`${keyLabel(e.code)}: ${own ? '이 레인의 첫 키입니다' : '다른 레인의 하나뿐인 키라 보조 키로 쓸 수 없습니다'}. 다른 키를 누르세요.`);
        return;
      }
      onSettingsChange(next);
      const last = capture.lane + 1 >= keyModes[capture.mode].lanes.length;
      setCapture(capture.run && !last ? { ...capture, lane: capture.lane + 1 } : null);
    };
    const onUp = (e: KeyboardEvent) => {
      if (capture.kind !== 'play' || modifier !== e.code) return;
      e.preventDefault();
      bindPlay(capture.action, e.code);
    };
    // a pad press is no keyboard key to bind
    const resumePad = suspendMenuBridges();
    window.addEventListener('keydown', onDown, { capture: true });
    window.addEventListener('keyup', onUp, { capture: true });
    return () => {
      window.removeEventListener('keydown', onDown, { capture: true });
      window.removeEventListener('keyup', onUp, { capture: true });
      resumePad();
    };
  }, [capture, settings, onSettingsChange, onHelp]);

  const capturing = (mode: KeyModeId, lane: number, second: boolean) => capture?.kind === 'lane' && capture.mode === mode && capture.lane === lane && capture.second === second;
  // the functions a lane key takes from the player (lanes are read first)
  const takes = (code: string) => PLAY_ACTIONS.filter((a) => laneTakes(code, playKeys[a]));
  const laneHelp = (second: boolean) =>
    second
      ? '이 레인의 보조 키입니다. 누른 뒤 쓸 키를 입력하세요 (Backspace: 비우기). 첫 키와 함께 눌러도 한 번으로 칩니다.'
      : '누른 뒤 쓸 키를 입력하세요. 이미 쓰는 키를 고르면 서로 바뀝니다. 한글 입력 상태와 무관하게 동작합니다.';
  const first = bindingsFor(settings, mode);
  const second = secondBindingsFor(settings, mode);
  const lanes = keyModes[mode].lanes;
  const all = laneKeysFor(settings, mode);
  const clashes = all.filter((code) => takes(code).length > 0);
  // lanes that take the same functions are named together (both Shifts of an FX mode)
  const clashGroups = new Map<string, string[]>();
  for (const code of clashes) {
    const names = takes(code)
      .map((a) => PLAY_ACTION_LABELS[a])
      .join('·');
    clashGroups.set(names, [...(clashGroups.get(names) ?? []), keyLabel(code)]);
  }
  // a Shift / Ctrl / Alt lane whose twin is no lane: with the twin, the function presses no lane
  const twins = clashes.flatMap((code) => {
    const twin = modifierOf(code) ? code.replace(/Left$|Right$/, (side) => (side === 'Left' ? 'Right' : 'Left')) : null;
    return twin && !all.includes(twin) ? [twin] : [];
  });
  const modifiers = [...new Set(all.map(modifierOf).filter((m): m is NonNullable<typeof m> => m !== null))];
  const bothShifts = all.includes('ShiftLeft') && all.includes('ShiftRight');
  const running = capture?.kind === 'lane' && capture.mode === mode && capture.run;
  const cap = (code: string | null, lane: number, isSecond: boolean) => {
    const active = capturing(mode, lane, isSecond);
    const taken = code ? takes(code) : [];
    return (
      <button
        key={`${isSecond ? 2 : 1}-${lane}`}
        className={`key-cap lane-${lanes[lane].color}${isSecond ? ' second' : ''}${active ? ' active' : ''}${taken.length > 0 ? ' clash' : ''}${code ? '' : ' empty'}`}
        data-testid={`${isSecond ? 'key2' : 'key'}-${mode}-${lane}`}
        data-nav-line={`${mode}-${isSecond ? 2 : 1}`}
        data-lane={lane}
        title={taken.length > 0 ? `플레이 중 키와 겹침: ${taken.map((a) => PLAY_ACTION_LABELS[a]).join(', ')}` : isSecond ? (code ? '보조 키' : '보조 키 (비어 있음)') : undefined}
        onFocus={() => onHelp(laneHelp(isSecond))}
        onClick={() => setCapture(active ? null : { kind: 'lane', mode, lane, second: isSecond, run: false })}
      >
        {active ? '…' : code ? keyLabel(code) : ''}
      </button>
    );
  };
  return (
    <>
      <KeyModeTabs name="keys" mode={mode} onMode={pickMode} onHelp={onHelp} />
      <Fragment key={mode}>
        <div className="opt opt-block" data-testid={`keys-${mode}`}>
          <span className="opt-name key-row-names">
            <span>{mode}</span>
            <span className="key-grid-label">보조 키</span>
          </span>
          <div className="opt-lanes">
            <div className="opt-keys">
              <div className="key-grid" style={{ ['--lanes' as string]: lanes.length } as CSSProperties}>
                {first.map((code, lane) => cap(code, lane, false))}
                {second.map((code, lane) => cap(code, lane, true))}
              </div>
              <div className="opt-actions">
                <button
                  className="small"
                  data-testid={`keys-run-${mode}`}
                  onFocus={() => onHelp('1번 레인부터 차례로 키를 누르면 한 칸씩 넘어가며 지정합니다. Esc로 멈춥니다.')}
                  onClick={() => setCapture(running ? null : { kind: 'lane', mode, lane: 0, second: false, run: true })}
                >
                  {running ? '멈추기' : '차례로 지정'}
                </button>
                <button
                  className="small"
                  data-testid={`keys-default-${mode}`}
                  onClick={() => onSettingsChange({ ...settings, bindings: { ...settings.bindings, [mode]: keyModes[mode].bindings.default }, secondBindings: { ...settings.secondBindings, [mode]: undefined } })}
                >
                  기본값
                </button>
                <button
                  className="small"
                  data-testid={`ghost-${mode}`}
                  onFocus={() => onHelp('키보드가 여러 키를 한꺼번에 인식하는지 봅니다. 레인 키를 (보조 키까지) 모두 누르세요.')}
                  onClick={() => setGhostMode(ghostMode === mode ? null : mode)}
                >
                  {ghostMode === mode ? '테스트 닫기' : '동시 입력 테스트'}
                </button>
              </div>
            </div>
            {clashes.length > 0 && (
              <p className="key-note clash" data-testid={`keys-clash-${mode}`}>
                플레이 중 키와 겹침:{' '}
                {[...clashGroups].map(([names, codes], i) => (
                  <Fragment key={names}>
                    {i > 0 && ', '}
                    <KeyNames names={codes} /> {names}
                  </Fragment>
                ))}
                . 이 모드에서는 레인이 먼저 받습니다.
                {twins.length > 0 && (
                  <>
                    {' '}
                    다른 쪽 키(<KeyNames names={twins.map(keyLabel)} />)와 함께 누르면 레인은 눌리지 않습니다.
                  </>
                )}
              </p>
            )}
            {modifiers.length > 0 && (
              <p className="key-note" data-testid={`keys-note-${mode}`}>
                {modifiers.map((m) => MODIFIER_NAMES[m]).join('·')} 레인: Windows 고정 키 단축키를 끄세요 (설정 → 접근성 → 키보드).
                {bothShifts && ' 양쪽 Shift를 함께 누르다 한쪽을 떼면 늦게 떼어질 수 있습니다.'}
              </p>
            )}
          </div>
        </div>
        {ghostMode === mode && <KeyGhostTest mode={mode} bindings={first} seconds={second} onClose={() => setGhostMode(null)} />}
      </Fragment>

      <FoldRows
        {...fold('play-keys', '플레이하면서 누르는 키를 바꿉니다.')}
        label="플레이 중 키"
        names="노트 속도 · 커버 · 곡 오프셋 · 다시 하기 · FEVER"
        changed={PLAY_ACTIONS.filter((a) => playKeys[a] !== DEFAULT_PLAY_KEYS[a]).length}
      >
        <div className="play-key-grid" data-testid="play-keys">
          {PLAY_ACTIONS.map((action) => {
            const active = capture?.kind === 'play' && capture.action === action;
            const modes = enabledKeyModes.filter((m) => laneKeysFor(settings, m).some((code) => laneTakes(code, playKeys[action])));
            const clash = modes.length > 0 || shared.has(action);
            return (
              <div className="play-key" key={action}>
                <span>{PLAY_ACTION_LABELS[action]}</span>
                <button
                  className={`key-cap${active ? ' active' : ''}${clash ? ' clash' : ''}`}
                  data-testid={`play-key-${action}`}
                  onFocus={() => onHelp(`${PLAY_KEY_HELP[action] ?? ''}누른 뒤 쓸 키를 입력하세요. Ctrl·Alt·Shift와 함께 누른 키도 됩니다. Esc는 일시정지라 지정할 수 없습니다.`)}
                  onClick={() => setCapture(active ? null : { kind: 'play', action })}
                >
                  {active ? '…' : bindingLabel(playKeys[action])}
                </button>
              </div>
            );
          })}
          <div className="play-key">
            <span>일시정지</span>
            <span className="key-cap fixed">Esc</span>
          </div>
        </div>
        {PLAY_ACTIONS.filter((a) => shared.has(a) || enabledKeyModes.some((m) => laneKeysFor(settings, m).some((code) => laneTakes(code, playKeys[a])))).map((action) => {
          const modes = enabledKeyModes.filter((m) => laneKeysFor(settings, m).some((code) => laneTakes(code, playKeys[action])));
          const others = PLAY_ACTIONS.filter((b) => b !== action && shared.has(b) && playKeys[b] === playKeys[action]);
          return (
            <p className="key-note clash" key={action} data-testid={`play-key-clash-${action}`}>
              {PLAY_ACTION_LABELS[action]} <KeyNames names={[bindingLabel(playKeys[action])]} />: {[modes.length > 0 ? `${modes.join('·')} 레인 키와 겹칩니다 (레인이 먼저 받습니다)` : '', others.length > 0 ? `${others.map((b) => PLAY_ACTION_LABELS[b]).join(', ')}와 같은 키입니다` : ''].filter(Boolean).join(', ')}.
            </p>
          );
        })}
        <div className="row">
          <button className="small" data-testid="play-keys-default" onFocus={() => onHelp('플레이 중 키를 모두 처음 키로 되돌립니다.')} onClick={() => onSettingsChange({ ...settings, playKeys: {} })}>
            기본값
          </button>
        </div>
      </FoldRows>
    </>
  );
}

/** What a function's key does, where its name does not say it all. */
const PLAY_KEY_HELP: Partial<Record<PlayAction, string>> = {
  skip: '첫 노트가 3.5초 넘게 남았을 때, 또는 마지막 노트 뒤로 곡이 2초 넘게 남았을 때 건너뜁니다. FEVER와 같은 키를 써도 됩니다. ',
  fever: 'FEVER가 수동일 때 켭니다. 건너뛰기와 같은 키를 써도 됩니다. ',
};

/** A pad control waiting to be pressed: a lane's (`run`: then the next lane's), a play button, or a menu button. */
type PadCapture = { kind: 'lane'; mode: KeyModeId; lane: number; run: boolean } | { kind: 'play'; button: PadPlayButton } | { kind: 'menu'; button: MenuButton };

const PAD_PLAY_LABELS: Record<PadPlayButton, [string, string]> = {
  start: ['Start', '짧게 누르면 일시정지 · 누른 채 레인 1·2는 노트 속도, 3·4는 노트 등장 위치'],
  select: ['Select', `Start와 함께 ${RETRY_HOLD_MS / 1000}초 누르면 다시 하기`],
  fever: ['FEVER', '수동 FEVER · 인트로와 곡 끝 건너뛰기'],
};
const MENU_LABELS: Record<MenuButton, string> = { ok: '결정', back: '취소', up: '위', down: '아래', left: '왼쪽', right: '오른쪽', options: '옵션', retry: '다시 하기' };
const MENU_DIRECTIONS: ReadonlySet<MenuButton> = new Set(['up', 'down', 'left', 'right']);

/**
 * What a capture takes: lanes a button, a turntable, or an axis pushed one way in one jump (a d-pad
 * on axes; a turntable passing the middle is still the turntable); play buttons a button or a
 * stick; menu buttons a button, and for a direction a turntable's turn or an axis pushed in one jump.
 */
function capturable(capture: PadCapture, e: PadEvent): boolean {
  const axis = e.code.startsWith('Pad:A');
  if (capture.kind === 'lane') return isPadCode(e.code) && (!axis || e.jump === true);
  if (capture.kind === 'play') return /^Pad:(B\d+|A\d+[+-])$/.test(e.code);
  if (!MENU_PAD_CODE.test(e.code)) return false;
  return MENU_DIRECTIONS.has(capture.button) ? !axis || e.jump === true : e.code.startsWith('Pad:B');
}

/** The axis a pad code reads (null: a button). */
function axisOf(code: string | null): string | null {
  return (code && /^Pad:(?:A|TT)(\d+)/.exec(code)?.[1]) ?? null;
}

/** What a menu button does, where its name does not say it all. */
const MENU_HELP: Partial<Record<MenuButton, string>> = {
  options: '곡 선택에서 플레이 옵션을 엽니다. ',
  retry: '결과와 일시정지 메뉴에서 다시 합니다. ',
};

/**
 * Connected controllers and a gamepad control per lane (with a check of what the pad sends, under
 * its key mode), then, folded, the turntable's sensitivity, the pad's buttons in play, and the menu
 * buttons of a controller without the standard mapping (inferred from its lanes until assigned). A
 * play button on a lane's control is marked: the lane takes it.
 */
function GamepadPanel({
  settings,
  onSettingsChange,
  mode,
  onMode,
  onHelp,
  onDefault,
  onCapture,
  fold,
}: {
  settings: Settings;
  onSettingsChange: (s: Settings) => void;
  mode: KeyModeId;
  onMode: (mode: KeyModeId) => void;
  onHelp: (help: string) => void;
  onDefault: (text: string | null) => void;
  onCapture: (kind: CaptureKind | null) => void;
  fold: FoldOf;
}) {
  const [pads, setPads] = useState<string[]>([]);
  const [capture, setCapture] = useState<PadCapture | null>(null);
  // the key mode whose input check is open
  const [padTest, setPadTest] = useState<KeyModeId | null>(null);
  const closePadTest = useCallback(() => setPadTest(null), []);
  // another mode's tab: a lane of the mode left waits for no control, and its input check closes
  const pickMode = (next: KeyModeId) => {
    setCapture((c) => (c?.kind === 'lane' ? null : c));
    setPadTest(null);
    onMode(next);
  };
  useEffect(
    () => onCapture(capture !== null ? (capture.kind !== 'lane' ? 'padButton' : capture.run ? 'padRun' : 'pad') : padTest !== null ? 'padTest' : null),
    [capture, padTest, onCapture],
  );
  // both read the pad: binding a control closes the input check
  useEffect(() => {
    if (capture) setPadTest(null);
  }, [capture]);
  useEffect(() => () => onCapture(null), [onCapture]);

  // list connected pads (a pad shows up only after one of its buttons is pressed on this page)
  useEffect(() => {
    const read = () =>
      setPads((navigator.getGamepads?.() ?? []).filter((g): g is Gamepad => !!g && g.connected).map((g) => `${g.id}${g.mapping === 'standard' ? '' : ' (비표준 배치)'}`));
    read();
    const id = window.setInterval(read, 1000);
    window.addEventListener('gamepadconnected', read);
    window.addEventListener('gamepaddisconnected', read);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('gamepadconnected', read);
      window.removeEventListener('gamepaddisconnected', read);
    };
  }, []);

  // capture: the first control pressed (or a turntable spun) is bound; the menus do not see it
  // (binding B would otherwise also leave the settings as Esc). Esc cancels; Backspace leaves a
  // play or menu button without a control.
  useEffect(() => {
    if (!capture) return;
    const resumeMenus = suspendMenuBridges();
    // one control a capture, though a read may carry several (a d-pad on axes sends many steps at once)
    let done = false;
    // in a run, the controls of the lanes it bound are left alone: a turntable still turning (or
    // passing the middle of its axis) or a button still held is no next lane's
    const earlier = capture.kind === 'lane' && capture.run ? padBindingsFor(settings, capture.mode).slice(0, capture.lane) : [];
    const earlierAxes = new Set(earlier.map(axisOf).filter((a): a is string => a !== null));
    const taken = (code: string) => earlier.includes(code) || earlierAxes.has(axisOf(code) ?? '');
    const bind = (code: string | null) => {
      if (done) return;
      done = true;
      if (capture.kind === 'lane') {
        if (code === null) return;
        const current = [...padBindingsFor(settings, capture.mode)];
        const clash = current.indexOf(code);
        if (clash >= 0) current[clash] = current[capture.lane]; // swap
        current[capture.lane] = code;
        onSettingsChange({ ...settings, padBindings: { ...settings.padBindings, [capture.mode]: current } });
        const last = capture.lane + 1 >= keyModes[capture.mode].lanes.length;
        setCapture(capture.run && !last ? { ...capture, lane: capture.lane + 1 } : null);
      } else if (capture.kind === 'play') {
        onSettingsChange({ ...settings, padPlay: { ...settings.padPlay, [capture.button]: code } });
        setCapture(null);
      } else {
        onSettingsChange({ ...settings, padMenu: { ...settings.padMenu, [capture.button]: code } });
        setCapture(null);
      }
    };
    const poller = new GamepadPoller((e) => e.down && capturable(capture, e) && !taken(e.code) && bind(e.code), {
      intervalMs: 8,
      turntable: { steps: settings.turntableSteps, releaseMs: settings.turntableReleaseMs },
      // a menu direction on a turntable is its turn one way (a d-pad on axes jumps: its push)
      axisStep: capture.kind === 'menu' ? 0.03 : 0,
    });
    poller.start();
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Escape') {
        e.stopImmediatePropagation(); // cancels the capture, not the settings screen
        setCapture(null);
      } else if ((e.code === 'Backspace' || e.code === 'Delete') && capture.kind !== 'lane') {
        e.preventDefault();
        e.stopImmediatePropagation();
        bind(null);
      }
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => {
      poller.stop();
      window.removeEventListener('keydown', onKey, { capture: true });
      resumeMenus();
    };
  }, [capture, settings, onSettingsChange]);

  const padHelp = '레인을 누른 뒤 패드 버튼을 누르거나 턴테이블을 돌리면 지정됩니다 (Esc 취소). 패드는 화면 프레임과 따로 짧은 간격으로 읽고, 브라우저가 신호를 받은 시각으로 판정합니다.';
  const laneModes = (code: string | null) => (code ? enabledKeyModes.filter((m) => padBindingsFor(settings, m).includes(code)) : []);
  const playButtons = padPlayOf(settings);
  const menu = padMenuFor(settings);
  const row = { onHelp, onDefault };
  const running = capture?.kind === 'lane' && capture.mode === mode && capture.run;
  return (
    <div data-testid="gamepad-settings">
      <p className="settings-status" data-testid="gamepad-status">
        {pads.length > 0 ? `연결됨: ${pads.join(', ')}` : '연결된 패드가 없습니다. 패드의 버튼을 하나 누르면 나타납니다.'}
      </p>
      <KeyModeTabs name="pad" mode={mode} onMode={pickMode} onHelp={onHelp} />
      <Fragment key={mode}>
        <div className="opt opt-block" data-testid={`pad-${mode}`}>
          <span className="opt-name">{mode}</span>
          <div className="opt-keys">
            <div className="keys">
              {padBindingsFor(settings, mode).map((code, lane) => {
                const active = capture?.kind === 'lane' && capture.mode === mode && capture.lane === lane;
                return (
                  <button
                    key={lane}
                    className={`key-cap pad-cap lane-${keyModes[mode].lanes[lane].color}${active ? ' active' : ''}${code ? '' : ' empty'}`}
                    data-testid={`pad-${mode}-${lane}`}
                    data-nav-line={`pad-${mode}`}
                    data-lane={lane}
                    title={code ? padCodeLabel(code) : '지정 안 됨'}
                    onFocus={() => onHelp(padHelp)}
                    onClick={() => setCapture(active ? null : { kind: 'lane', mode, lane, run: false })}
                  >
                    {active ? '…' : code ? padCodeLabel(code) : ''}
                  </button>
                );
              })}
            </div>
            <div className="opt-actions">
              <button
                className="small"
                data-testid={`pad-run-${mode}`}
                onFocus={() => onHelp('1번 레인부터 차례로 버튼을 누르거나 턴테이블을 돌리면 한 칸씩 넘어가며 지정합니다. Esc로 멈춥니다.')}
                onClick={() => setCapture(running ? null : { kind: 'lane', mode, lane: 0, run: true })}
              >
                {running ? '멈추기' : '차례로 지정'}
              </button>
              <button className="small" onClick={() => onSettingsChange({ ...settings, padBindings: { ...settings.padBindings, [mode]: undefined } })}>
                지우기
              </button>
              <button
                className="small"
                data-testid={`pad-test-${mode}`}
                onFocus={() =>
                  onHelp('패드 버튼과 턴테이블이 들어오는지 봅니다. 누른 레인이 켜지고, 턴테이블은 스크래치 횟수와 도는 방향이 나옵니다. Esc나 패드의 Start를 길게 눌러 닫습니다.')
                }
                onClick={() => {
                  setCapture(null);
                  setPadTest(padTest === mode ? null : mode);
                }}
              >
                {padTest === mode ? '입력 확인 닫기' : '입력 확인'}
              </button>
            </div>
          </div>
        </div>
        {padTest === mode && (
          <PadInputTest
            mode={mode}
            lanes={padBindingsFor(settings, mode)}
            // with no Start for play the pad's own Start still closes it, as the hint bar says
            start={playButtons.start ?? DEFAULT_PAD_PLAY.start}
            turntable={{ steps: settings.turntableSteps, releaseMs: settings.turntableReleaseMs }}
            onClose={closePadTest}
          />
        )}
      </Fragment>

      <FoldRows
        {...fold('turntable', '턴테이블이 달린 컨트롤러의 스크래치를 맞춥니다.')}
        label="턴테이블"
        names="감도 · 정지 판정"
        changed={(['turntableSteps', 'turntableReleaseMs'] as const).filter((k) => settings[k] !== DEFAULT_SETTINGS[k]).length}
      >
        <NumberOption
          {...row}
          label="턴테이블 감도"
          testId="opt-tt-steps"
          value={settings.turntableSteps}
          defaultValue={DEFAULT_SETTINGS.turntableSteps}
          min={1}
          max={TURNTABLE_STEPS_MAX}
          step={1}
          bigStep={1}
          format={(v) => `${v}칸`}
          onChange={(v) => onSettingsChange({ ...settings, turntableSteps: v })}
          help="멈춰 있던 턴테이블이 이만큼(축 한 칸 단위) 돌면 스크래치로 칩니다. 1칸이 가장 예민하고, 손대지 않아도 스크래치가 들어가는 기기는 2–3칸으로 올리세요."
        />
        <NumberOption
          {...row}
          label="턴테이블 정지 판정"
          testId="opt-tt-release"
          value={settings.turntableReleaseMs}
          defaultValue={DEFAULT_SETTINGS.turntableReleaseMs}
          min={TURNTABLE_RELEASE_MIN}
          max={TURNTABLE_RELEASE_MAX}
          step={10}
          bigStep={50}
          format={(v) => `${v}ms`}
          onChange={(v) => onSettingsChange({ ...settings, turntableReleaseMs: v })}
          help="턴테이블이 이 시간 동안 멈춰 있으면 스크래치를 뗍니다. 짧으면 천천히 돌릴 때 끊기고, 길면 같은 방향의 다음 스크래치가 앞의 것에 이어집니다."
        />
      </FoldRows>
      <FoldRows
        {...fold('pad-play', '플레이하면서 누르는 패드 버튼을 바꿉니다.')}
        label="플레이 중 버튼"
        names="Start · Select · FEVER"
        changed={PAD_PLAY_BUTTONS.filter((b) => playButtons[b] !== DEFAULT_PAD_PLAY[b]).length}
      >
        {PAD_PLAY_BUTTONS.map((button) => {
          const code = playButtons[button];
          const active = capture?.kind === 'play' && capture.button === button;
          const modes = laneModes(code);
          // two play buttons on one control: the first of Start, Select, FEVER takes it
          const same = PAD_PLAY_BUTTONS.filter((b) => b !== button && code !== null && playButtons[b] === code);
          const clash = modes.length > 0 || same.length > 0;
          return (
            <div className="pad-row" key={button}>
              <span className="pad-row-name">{PAD_PLAY_LABELS[button][0]}</span>
              <button
                className={`key-cap pad-cap${active ? ' active' : ''}${clash ? ' clash' : ''}${code ? '' : ' empty'}`}
                data-testid={`pad-play-${button}`}
                title={code ? undefined : '지정 안 됨'}
                onFocus={() => onHelp('누른 뒤 패드 버튼을 누르면 지정됩니다 (Esc 취소, Backspace 비우기).')}
                onClick={() => setCapture(active ? null : { kind: 'play', button })}
              >
                {active ? '…' : code ? padCodeLabel(code) : ''}
              </button>
              <span className={`pad-row-note${clash ? ' clash' : ''}`} data-testid={`pad-play-note-${button}`}>
                {modes.length > 0
                  ? `${modes.join('·')} 레인과 겹침: 그 모드에서는 레인이 먼저 받습니다`
                  : same.length > 0
                    ? `${same.map((b) => PAD_PLAY_LABELS[b][0]).join('·')}와 같은 버튼입니다`
                    : PAD_PLAY_LABELS[button][1]}
              </span>
            </div>
          );
        })}
        <div className="row">
          <button className="small" data-testid="pad-play-default" onFocus={() => onHelp('플레이 중 버튼을 모두 처음 버튼으로 되돌립니다.')} onClick={() => onSettingsChange({ ...settings, padPlay: {} })}>
            기본값
          </button>
        </div>
      </FoldRows>
      <FoldRows
        {...fold('pad-menu', '전용 컨트롤러로 메뉴를 다닐 때 쓰는 버튼입니다. Xbox 패드처럼 표준 배치인 패드는 정하지 않아도 되고, 쓸 버튼은 화면 아래에 나옵니다.')}
        label="메뉴 버튼"
        names="표준 배치가 아닌 전용 컨트롤러"
        changed={MENU_BUTTONS.filter((b) => settings.padMenu[b] !== undefined).length}
      >
        <p className="settings-note" data-testid="pad-menu">
          점선 칸은 레인에 지정한 버튼에서 자동으로 정한 것입니다. 건반 1·2가 결정·취소, 3·4가 왼쪽·오른쪽, 턴테이블이 위·아래입니다.
        </p>
        <div className="play-key-grid">
          {MENU_BUTTONS.map((button) => {
            const code = menu[button];
            const active = capture?.kind === 'menu' && capture.button === button;
            const inferred = settings.padMenu[button] === undefined;
            return (
              <div className="play-key" key={button}>
                <span>{MENU_LABELS[button]}</span>
                <button
                  className={`key-cap pad-cap${active ? ' active' : ''}${inferred ? ' inferred' : ''}${code ? '' : ' empty'}`}
                  data-testid={`pad-menu-${button}`}
                  title={code ? (inferred ? '레인 지정에서 정함' : undefined) : '지정 안 됨'}
                  onFocus={() =>
                    onHelp(
                      MENU_DIRECTIONS.has(button)
                        ? '누른 뒤 버튼이나 십자키를 누르거나 턴테이블을 한쪽으로 돌리면 지정됩니다 (Esc 취소, Backspace 비우기).'
                        : `${MENU_HELP[button] ?? ''}누른 뒤 버튼을 누르면 지정됩니다 (Esc 취소, Backspace 비우기).`,
                    )
                  }
                  onClick={() => setCapture(active ? null : { kind: 'menu', button })}
                >
                  {active ? '…' : code ? padCodeLabel(code) : ''}
                </button>
              </div>
            );
          })}
        </div>
        <div className="row">
          <button className="small" data-testid="pad-menu-default" onFocus={() => onHelp('메뉴 버튼을 모두 레인에 지정한 버튼에서 다시 정합니다.')} onClick={() => onSettingsChange({ ...settings, padMenu: {} })}>
            레인에서 정하기
          </button>
        </div>
      </FoldRows>
    </div>
  );
}

/**
 * Mapperatorinator, the chart generator (docs/MAPPERATORINATOR.md), as a tab of its own: its setup
 * (its own Python with CUDA PyTorch and the model, a few GB, downloaded once) and its settings. Every
 * chart is made by it. Its install button sits at the end of the tab's name line (`actionSlot`).
 * `onRows` says the server has answered: there are rows now.
 */
function MapperPanel({
  onHelp,
  onDefault,
  onRows,
  actionSlot,
  fold,
}: {
  onHelp: (help: string) => void;
  onDefault: (text: string | null) => void;
  onRows: () => void;
  actionSlot: HTMLElement | null;
  fold: Fold;
}) {
  const [status, setStatus] = useState<MapperStatus | null>(null);
  /** The server did not answer: the tab says so in place of the generator's state. */
  const [unreachable, setUnreachable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = () => {
      api
        .mapper()
        .then((m) => {
          if (!alive) return;
          setStatus(m);
          setUnreachable(false);
          if (m.state === 'installing') timer = setTimeout(poll, 2000);
        })
        .catch(() => {
          if (!alive) return;
          setStatus(null);
          setUnreachable(true);
        });
    };
    poll();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [status?.state === 'installing']);
  const answered = status !== null;
  useEffect(() => {
    if (answered) onRows();
  }, [answered, onRows]);
  const install = () => {
    setError(null);
    api
      .installMapper()
      .then(setStatus)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };
  if (status === null) return unreachable ? <p className="settings-note">분석 서버에 연결할 수 없습니다.</p> : null;
  const gpu = status.runtime?.gpu ?? status.gpus[0]?.name ?? null;
  const progress = status.progress ? `${status.progress.step} (${Math.round(status.progress.fraction * 100)}%)` : null;
  const canInstall = status.state === 'missing' || status.state === 'failed' || status.state === 'ready';
  const cpu = status.runtime?.device === 'cpu' || (!gpu && status.settings?.allowCpu === true);
  const enableCpu = () => {
    setError(null);
    api.mapperSettings({ allowCpu: true, model: 'v32-mini', precision: 'auto', accelerate: true })
      .then(setStatus)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };
  return (
    <div data-testid="mapper-status">
      {status.state === 'unsupported' && status.settings?.allowCpu === false && actionSlot &&
        createPortal(
          <button
            type="button"
            className="small"
            data-testid="mapper-enable-cpu"
            onFocus={() => onHelp('v32-mini와 빠른 생성, 자동 정밀도를 선택합니다. CPU용 설치를 누르면 다운로드를 시작합니다.')}
            onClick={enableCpu}
          >
            CPU로 사용 · v32-mini
          </button>,
          actionSlot,
        )}
      {canInstall &&
        actionSlot &&
        createPortal(
          <button
            type="button"
            className="small"
            data-testid="mapper-install"
            onFocus={() => onHelp(cpu ? 'CPU용 PyTorch와 모델을 내려받아 설치합니다.' : 'PyTorch CUDA와 모델(약 4GB)을 내려받아 설치합니다. 설치한 뒤에는 다시 설치할 수 있습니다.')}
            onClick={install}
          >
            {status.state === 'ready' ? '다시 설치' : status.state === 'failed' ? '다시 시도' : cpu ? 'CPU용 설치' : '설치 (약 4GB 내려받기)'}
          </button>,
          actionSlot,
        )}
      <p className="settings-note">
        {cpu ? 'CPU로 채보를 만듭니다. 긴 곡은 몇 분이 걸릴 수 있습니다. CPU에서는 v32-mini와 자동 정밀도를 권장합니다.'
          : !gpu && status.settings?.allowCpu === false ? '‘CPU로 사용’을 누르면 v32-mini와 빠른 생성이 선택됩니다. ‘CPU용 설치’를 누르면 다운로드를 시작합니다.'
          : `${gpu ? `${gpu}로` : 'GPU로'} 채보를 만듭니다. 여기서 바꾼 값은 이제부터 만드는 채보에 적용됩니다. 이미 만든 채보는 그대로이고, 선곡에서 F5(새 패턴)로 다시 만들 수 있습니다.`}
      </p>
      {status.state === 'installing' && <p className="settings-note" data-testid="mapper-installing">설치하는 중{progress ? `: ${progress}` : '…'}</p>}
      {status.state === 'missing' && <p className="settings-note">아직 설치하지 않았습니다. 오른쪽 위의 설치를 누르세요.</p>}
      {status.reason && <p className="settings-note">{status.reason}</p>}
      {(status.error || error) && <p className="settings-note">설치 오류: {status.error ?? error} (자세한 기록: {status.home}\setup.log)</p>}
      {status.lastError && (
        <p className="settings-note">
          마지막 실패({status.lastError.chart}): {status.lastError.error}
        </p>
      )}
      {status.settings && status.state !== 'unsupported' && (
        <MapperSettingsRows settings={status.settings} patternKeys={status.patternKeys} autoPrecision={autoPrecision(status)} onHelp={onHelp} onDefault={onDefault} onSaved={setStatus} onError={setError} fold={fold} />
      )}
    </div>
  );
}

/**
 * What precision "자동" comes to on the installed runtime's device (the worker's auto_precision): bf16 where the GPU has it
 * natively, fp16 on Volta and Turing (compute capability 7, no bf16: RTX 20xx, GTX 16xx), else fp32; null before the install.
 */
export function autoPrecision(status: MapperStatus): string | null {
  const rt = status.runtime;
  if (!rt) return null;
  if (rt.device !== 'cuda') return 'fp32';
  if (rt.autoPrecision) return rt.autoPrecision;
  const bf16 = rt.bf16 ?? (rt.capability ? rt.capability[0] >= 8 : null);
  if (bf16 === null) return null;
  if (bf16) return 'bf16';
  return rt.capability?.[0] === 7 ? 'fp16' : 'fp32';
}

/** The generator's settings folded under 더 보기. */
const MORE_MAPPER = ['precision', 'temperature', 'accelerate', 'patternWeights', 'audioFollow', 'hitsounds', 'lookback', 'lookahead', 'parallel'] as const;
/** What a fold needs of the screen: whether it is open, and what to do as it opens. */
type Fold = Pick<Parameters<typeof FoldRows>[0], 'open' | 'onOpen' | 'help' | 'onHelp' | 'testId'>;
/** A panel's folds, by name (`holds`: what one is for, said while it has the cursor). */
type FoldOf = (id: string, holds?: string) => Fold;

/**
 * Mapperatorinator's settings (the server keeps them in its runtime folder: a new install of the
 * app keeps them). A chart already made stays as it was; the ones made from now on follow them.
 */
function MapperSettingsRows({
  settings,
  patternKeys,
  autoPrecision: auto,
  onHelp,
  onDefault,
  onSaved,
  onError,
  fold,
}: {
  settings: MapperSettings;
  patternKeys?: number[];
  autoPrecision: string | null;
  onHelp: (help: string) => void;
  onDefault: (text: string | null) => void;
  onSaved: (s: MapperStatus) => void;
  onError: (e: string | null) => void;
  fold: Fold;
}) {
  const row = { onHelp, onDefault };
  const [shown, setShown] = useState(settings);
  useEffect(() => setShown(settings), [settings]);
  const change = <K extends keyof MapperSettings>(key: K, value: MapperSettings[K]) => {
    setShown((s) => ({ ...s, [key]: value }));
    onError(null);
    api
      .mapperSettings({ [key]: value } as Partial<MapperSettings>)
      .then(onSaved)
      .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)));
  };
  const changed = MORE_MAPPER.filter((k) => shown[k] !== undefined && shown[k] !== MAPPER_DEFAULTS[k]).length;
  return (
    <div className="mapper-settings" data-testid="mapper-settings">
      <Choice
        {...row}
        label="모델"
        testId="mapper-model"
        value={shown.model}
        defaultValue={MAPPER_DEFAULTS.model}
        options={
          [
            ['v32', 'v32 (기본)'],
            ['v32-mini', 'v32-mini (작고 빠름)'],
          ] as [MapperSettings['model'], string][]
        }
        onChange={(v) => change('model', v)}
        help="v32-mini는 작아서 빠르고 그래픽카드 메모리를 덜 쓰지만 채보 품질이 낮을 수 있습니다. 처음 쓸 때 모델(약 0.2GB)을 한 번 더 내려받습니다. 이미 만든 채보는 그대로입니다. 바꾼 값으로 다시 만들려면 선곡에서 F5(새 패턴)를 누르세요."
      />
      <NumberOption
        {...row}
        label="난이도 배율"
        testId="mapper-stars"
        value={shown.starsScale}
        defaultValue={MAPPER_DEFAULTS.starsScale}
        min={0.5}
        max={2}
        step={0.05}
        bigStep={0.25}
        format={(v) => `×${v.toFixed(2)}`}
        onChange={(v) => change('starsScale', v)}
        help="채보가 고른 난이도보다 쉽게 나오면 1보다 크게, 어렵게 나오면 작게 하세요. 난이도마다 모델에 요청하는 별점(osu! 기준)에 곱하는 값입니다. 화면의 레벨은 만들어진 노트를 게임이 잰 값입니다."
      />
      <OptionalNumberOption
        {...row}
        label="롱노트 비율"
        testId="mapper-holds"
        value={shown.holdNoteRatio}
        defaultValue={MAPPER_DEFAULTS.holdNoteRatio}
        min={0}
        max={1}
        step={0.05}
        bigStep={0.2}
        auto={0.2}
        format={(v) => `${Math.round(v * 100)}%`}
        onChange={(v) => change('holdNoteRatio', v)}
        help="전체 노트 가운데 롱노트의 비율을 요청합니다. 자동이면 모델이 곡에 맞게 정합니다."
      />
      <FoldRows {...fold} label="더 보기" names="정밀도 · 다양성 · 빠른 생성 · 배치 보정 · 생성 방식" changed={changed}>
        <Choice
          {...row}
          label="연산 정밀도"
          testId="mapper-precision"
          value={shown.precision}
          defaultValue={MAPPER_DEFAULTS.precision}
          options={
            [
              ['auto', auto ? `자동 (${auto})` : '자동'],
              ['fp16', 'fp16 (빠름, 인코더는 fp32)'],
              ['fp32', 'fp32'],
            ] as [MapperSettings['precision'], string][]
          }
          onChange={(v) => change('precision', v)}
          help="모델을 돌리는 계산의 정밀도입니다. 자동이면 그래픽카드에 맞게 정합니다. 낮은 정밀도는 빠르지만 채보가 이상해질 수 있습니다."
        />
        <OptionalNumberOption
          {...row}
          label="다양성"
          testId="mapper-temperature"
          value={shown.temperature}
          defaultValue={MAPPER_DEFAULTS.temperature}
          min={0.3}
          max={1.5}
          step={0.05}
          bigStep={0.2}
          auto={0.9}
          format={(v) => v.toFixed(2)}
          onChange={(v) => change('temperature', v)}
          help="높이면 패턴이 다양해지고 낮추면 무난해집니다. 자동은 모델의 기본값(v32: 0.9)입니다."
        />
        {typeof shown.accelerate === 'boolean' && (
          <Toggle
            {...row}
            label="빠른 생성"
            testId="mapper-accelerate"
            value={shown.accelerate}
            defaultValue={MAPPER_DEFAULTS.accelerate}
            onChange={(v) => change('accelerate', v)}
            help="음원 분석을 다시 쓰고 난이도 재시도를 줄여 빨리 만듭니다. 같은 곡이라도 배치가 달라질 수 있습니다."
          />
        )}
        {!!patternKeys?.length && typeof shown.patternWeights === 'boolean' && (
          <Toggle
            {...row}
            label="건반 배치 학습값"
            testId="mapper-pattern-weights"
            value={shown.patternWeights}
            defaultValue={MAPPER_DEFAULTS.patternWeights}
            onChange={(v) => change('patternWeights', v)}
            help={`${patternKeys.map((k) => k + '키').join('·')}에서 설치된 건반 배치 학습값을 씁니다(FX 모드도 같은 키 수를 따릅니다). 끄면 모델의 기본 배치로 돌아갑니다.`}
          />
        )}
        {typeof shown.audioFollow === 'boolean' && (
          <Toggle
            {...row}
            label="박자·멜로디 보정"
            testId="mapper-audio-follow"
            value={shown.audioFollow}
            defaultValue={MAPPER_DEFAULTS.audioFollow}
            onChange={(v) => change('audioFollow', v)}
            help="노트를 음원의 박자에 맞추고, 멜로디가 오르내리는 방향에 따라 일부 건반을 바꿉니다. 가까운 단타를 동시치기로 합쳐도 노트 수와 레벨은 유지합니다."
          />
        )}
        <Toggle
          {...row}
          label="히트사운드 생성"
          testId="mapper-hitsounds"
          value={shown.hitsounds}
          defaultValue={MAPPER_DEFAULTS.hitsounds}
          onChange={(v) => change('hitsounds', v)}
          help="모델이 히트사운드와 볼륨을 함께 예측합니다. 끄면 만들어지는 패턴이 달라지며, 곡에 따라 생성 시간이 늘 수도 있습니다."
        />
        <NumberOption
          {...row}
          label="이전 문맥"
          testId="mapper-lookback"
          value={shown.lookback}
          defaultValue={MAPPER_DEFAULTS.lookback}
          min={0.3}
          max={0.8}
          step={0.1}
          bigStep={0.2}
          format={(v) => `${Math.round(v * 100)}%`}
          onChange={(v) => change('lookback', v)}
          help="모델은 곡을 16.4초씩 나눠 만듭니다. 그 앞부분 얼마를 이미 만든 노트로 채워 이어 갈지입니다. 줄이면 빨라지지만 50% 아래에서는 8초가 넘는 롱노트가 끊길 수 있습니다. 앞 미리보기와 합쳐 90%까지입니다."
        />
        <NumberOption
          {...row}
          label="앞 미리보기"
          testId="mapper-lookahead"
          value={shown.lookahead}
          defaultValue={MAPPER_DEFAULTS.lookahead}
          min={0}
          max={0.6}
          step={0.1}
          bigStep={0.2}
          format={(v) => `${Math.round(v * 100)}%`}
          onChange={(v) => change('lookahead', v)}
          help="뒷부분 얼마를 노트 없이 '다음에 올 음악'으로만 들려줄지입니다. 줄이면 빨라지지만 모델이 앞을 덜 보고 노트를 놓습니다."
        />
        <Toggle
          {...row}
          label="병렬 생성"
          testId="mapper-parallel"
          value={shown.parallel}
          defaultValue={MAPPER_DEFAULTS.parallel}
          onChange={(v) => change('parallel', v)}
          help="나눈 부분을 8개씩 묶어 한꺼번에 만듭니다. 몇 배 빠르지만 16초마다 패턴이 끊길 수 있고 그래픽카드 메모리를 더 씁니다. 켜면 이전 문맥과 앞 미리보기는 쓰이지 않습니다."
        />
      </FoldRows>
    </div>
  );
}

/** The window or full screen (설정 → 화면·연출). */
function DisplayModeRow({
  settings,
  onSettingsChange,
  onHelp,
  onDefault,
}: {
  settings: Settings;
  onSettingsChange: (s: Settings) => void;
  onHelp: (help: string) => void;
  onDefault: (text: string | null) => void;
}) {
  const desktop = desktopShell() !== null;
  return (
    <Choice
      onHelp={onHelp}
      onDefault={onDefault}
      label="화면 모드"
      testId="opt-display-mode"
      value={settings.displayMode}
      defaultValue={DEFAULT_SETTINGS.displayMode}
      options={
        [
          ['window', '창'],
          ['fullscreen', '전체 화면'],
        ] as [DisplayMode, string][]
      }
      onChange={(m) => onSettingsChange({ ...settings, displayMode: m })}
      help={
        desktop
          ? '전체 화면은 작업 표시줄과 창 테두리 없이 게임만 보여 줍니다. 앱은 창의 크기·위치와 함께 기억하고, F11로도 바꿀 수 있습니다.'
          : `전체 화면은 브라우저 테두리 없이 게임만 보여 줍니다. ${heldEscLeaves() ? '나가려면 Esc를 길게 누르세요' : 'Esc를 누르면 나갑니다'} (F11은 브라우저의 전체 화면입니다).`
      }
    />
  );
}

/**
 * The desktop app's graphics compatibility mode (설정 → 화면·연출 → 더 보기; ui/graphicsMode.ts): the
 * mode kept for the next start, and, while that is not the one running, the restart that applies it. The
 * window keeps the mode (it is set before the page is read): none of it is in the game's settings, and a
 * browser, or an app older than the modes, shows no row.
 */
function GraphicsModeRows({ onHelp, onDefault }: { onHelp: (help: string) => void; onDefault: (text: string | null) => void }) {
  const [info, setInfo] = useState<GraphicsModeInfo | null>(null);
  useEffect(() => {
    let live = true;
    void graphicsShell()
      ?.graphicsMode()
      .then((raw) => {
        if (live) setInfo(parseGraphicsModeInfo(raw));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  if (!info) return null;
  const pick = (mode: GraphicsMode) => {
    // shown at once; the window's answer (what it kept) follows
    setInfo({ ...info, mode, reverted: null });
    void graphicsShell()
      ?.setGraphicsMode(mode)
      .then((raw) => setInfo((now) => parseGraphicsModeInfo(raw) ?? now))
      .catch(() => undefined);
  };
  return (
    <>
      <Choice
        onHelp={onHelp}
        onDefault={onDefault}
        label="그래픽 호환 모드"
        testId="opt-graphics-mode"
        value={info.mode}
        defaultValue="default"
        options={info.modes.map((id): [GraphicsMode, string] => [id, GRAPHICS_MODE_NAMES[id]])}
        onChange={pick}
        help={graphicsModeHelp(info)}
      />
      {info.mode !== info.running && (
        <ActionOption
          onHelp={onHelp}
          label="다시 시작해서 적용"
          testId="graphics-mode-restart"
          action="지금 다시 시작"
          onPress={() => void graphicsShell()?.restart()}
          help={`앱을 닫고 '${GRAPHICS_MODE_NAMES[info.mode]}' 모드로 다시 엽니다. 저장하지 않은 채보 편집이 있으면 먼저 묻습니다.`}
        />
      )}
    </>
  );
}

/**
 * A full reset (설정 → 플레이, at the bottom): a press arms it, a second within TWO_PRESS_MS
 * resets (useTwoPress), and 되돌리기 brings the settings back.
 */
function ResetGroup({
  onHelp,
  undo,
  onReset,
  onUndo,
}: {
  onHelp: (help: string) => void;
  /** A reset can be undone. */
  undo: boolean;
  onReset: () => void;
  onUndo: () => void;
}) {
  const reset = useTwoPress(onReset);
  // the undo gone (pressed, or its time up) with the focus on it: the focus goes back to the reset
  const resetButton = useRef<HTMLButtonElement>(null);
  const hadUndo = useRef(undo);
  useEffect(() => {
    if (hadUndo.current && !undo && (document.activeElement === null || document.activeElement === document.body)) resetButton.current?.focus();
    hadUndo.current = undo;
  }, [undo]);
  return (
    <div className="settings-group" data-testid="reset-settings">
      <h3>초기화</h3>
      <div className="row">
        <button
          ref={resetButton}
          className="danger"
          data-testid="reset-all"
          {...reset.buttonProps}
          onFocus={() =>
            onHelp('모든 설정을 처음 값으로 되돌립니다. 즐겨찾기와 곡마다 정한 것(패턴, 고른 채보, 곡 오프셋), 내 노트 색 프리셋, 기록과 곡은 그대로입니다. 3초 안에 두 번 누르면 초기화하고, 바로 되돌릴 수 있습니다.')
          }
          onClick={reset.press}
        >
          {reset.armed ? '한 번 더 누르면 초기화' : '모두 초기화'}
        </button>
        {undo && (
          <>
            <span className="settings-status" role="status" data-testid="reset-done">
              처음 값으로 되돌렸습니다.
            </span>
            <button className="small" data-testid="reset-undo" onClick={onUndo}>
              되돌리기
            </button>
          </>
        )}
      </div>
    </div>
  );
}
