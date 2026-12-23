import { describe, expect, it, vi } from 'vitest';
import {
  activeCovers,
  bindingLabel,
  bindingsFor,
  chartPickKey,
  chartPickOf,
  DEFAULT_SETTINGS,
  greenNumber,
  liftShare,
  loadSettings,
  MAX_JUDGE_LINE,
  MIN_JUDGE_LINE,
  musicLevel,
  sfxLevel,
  laneColorsOf,
  laneKeysFor,
  padMenuFor,
  padMenuKeysFor,
  padPlayOf,
  patternKey,
  patternOf,
  playKeysOf,
  rebindKey,
  resetSettings,
  sanitizeSettings,
  saveSettings,
  skinOf,
  secondBindingsFor,
  songOffsetOf,
  withChartPick,
  withCovers,
  withoutSong,
  withPattern,
  withSongOffset,
} from './settings';
import { GEAR_JUDGE } from '../render/deckArt';
import { BASE_SKIN, laneColorsFor } from '../render/skins';
import { cameraConfig, difficultyTiers, keyModes } from '../engine/config';

describe('settings', () => {
  it('drops unknown values and clamps numbers', () => {
    const s = sanitizeSettings({ ruleset: 'NOPE' as never, hiSpeed: 99, sudden: 3, placement: 'X' as never });
    expect(s.ruleset).toBe(DEFAULT_SETTINGS.ruleset);
    expect(s.hiSpeed).toBe(10);
    expect(s.sudden).toBeLessThanOrEqual(0.85);
    expect(s.placement).toBe('OFF');
  });

  it('drops the generation options of settings saved when the play options had them', () => {
    const s = sanitizeSettings({ generation: { style: 'chord', density: 1.2 } } as never);
    expect('generation' in s).toBe(false);
  });

  it('keeps the key beam length between off and twice the usual (settings saved before the option: the usual)', () => {
    expect(sanitizeSettings({}).keyBeamLength).toBe(1);
    expect(sanitizeSettings({ keyBeamLength: 0 }).keyBeamLength).toBe(0);
    expect(sanitizeSettings({ keyBeamLength: 5 }).keyBeamLength).toBe(2);
    expect(sanitizeSettings({ keyBeamLength: 'x' as never }).keyBeamLength).toBe(1);
  });

  it('keeps the hit effect size and the plane camera (settings saved before them: the usual effects, SDVX)', () => {
    expect(sanitizeSettings({})).toMatchObject({ hitEffectSize: 'normal', cameraPreset: 'SDVX' });
    expect(sanitizeSettings({ hitEffectSize: 'large' }).hitEffectSize).toBe('large');
    expect(sanitizeSettings({ hitEffectSize: 'small' }).hitEffectSize).toBe('small');
    expect(sanitizeSettings({ hitEffectSize: 'off' }).hitEffectSize).toBe('off');
    expect(sanitizeSettings({ hitEffectSize: 'huge' as never }).hitEffectSize).toBe('normal');
    expect(sanitizeSettings({ cameraPreset: 'PLANE' }).cameraPreset).toBe('PLANE');
    expect(sanitizeSettings({ cameraPreset: 'TOP' }).cameraPreset).toBe('SDVX');
  });

  it('plays a YouTube background at 480p unless a higher cap was picked (settings saved before the option: 480p)', () => {
    expect(sanitizeSettings({}).bgaQuality).toBe('480p');
    expect(sanitizeSettings({ bgaQuality: '720p' }).bgaQuality).toBe('720p');
    expect(sanitizeSettings({ bgaQuality: '1080p' }).bgaQuality).toBe('1080p');
    expect(sanitizeSettings({ bgaQuality: '4k' as never }).bgaQuality).toBe('480p');
  });

  it('lays the side notes over half the keys whatever was saved, and shows no visualizer', () => {
    expect(DEFAULT_SETTINGS.sideNotes).toBe('half');
    for (const sideNotes of [undefined, 'lanes', 'half', 'djmax']) expect(sanitizeSettings({ sideNotes: sideNotes as never }).sideNotes).toBe('half');
    expect(sanitizeSettings({ visualizer: true }).visualizer).toBe(false);
  });

  it('keeps the judgement opacity, the judge counter and the EX-SCORE pacemaker targets (settings saved before them: solid, off)', () => {
    expect(sanitizeSettings({})).toMatchObject({ judgementOpacity: 1, judgeCounter: false });
    expect(sanitizeSettings({ judgementOpacity: 0.4, judgeCounter: true })).toMatchObject({ judgementOpacity: 0.4, judgeCounter: true });
    expect(sanitizeSettings({ judgementOpacity: 0.5, judgeCounter: 'yes' as never })).toMatchObject({ judgementOpacity: 1, judgeCounter: false });
    expect(sanitizeSettings({ pacemaker: 'AAA' }).pacemaker).toBe('AAA');
    expect(sanitizeSettings({ pacemaker: 'MAX' }).pacemaker).toBe('MAX');
    expect(sanitizeSettings({ pacemaker: '97' as never }).pacemaker).toBe('OFF');
  });

  it('shows the timing error bar only when it was saved on (settings saved before it: off)', () => {
    expect(DEFAULT_SETTINGS.errorBar).toBe(false);
    expect(sanitizeSettings({}).errorBar).toBe(false);
    expect(sanitizeSettings({ errorBar: true }).errorBar).toBe(true);
    for (const v of ['true', 1, null]) expect(sanitizeSettings({ errorBar: v as never }).errorBar).toBe(false);
  });

  it('shows bar lines unless they were turned off (settings saved before the option too)', () => {
    expect(sanitizeSettings({}).barLines).toBe(true);
    expect(sanitizeSettings({ barLines: false }).barLines).toBe(false);
    expect(sanitizeSettings({ barLines: 'x' as never }).barLines).toBe(true);
  });

  it('drops the track skin, the user skin and the colour palette earlier versions saved: the track has one look and one set of colours', () => {
    const old = sanitizeSettings({ skin: 'neon', customSkin: { label: '내 스킨' }, palette: 'colorblind', parts: { note: 'prism' } } as never);
    for (const gone of ['skin', 'customSkin', 'palette']) expect(old).not.toHaveProperty(gone);
    expect(old.parts.note).toBe('prism');
    expect(skinOf(old).colors).toBe(BASE_SKIN.colors);
    expect(laneColorsOf(old, '4K')).toEqual(laneColorsFor(BASE_SKIN, keyModes['4K']));
  });

  it('keeps the note colours picked, the player’s own presets, and draws the lanes in them', () => {
    expect([DEFAULT_SETTINGS.noteColors, DEFAULT_SETTINGS.colorPresets]).toEqual(['skin', []]);
    const own = { id: 'user-1', name: '밤', lanes: { '4K': ['#111111', '#222222', '#333333', '#444444'] } };
    const s = sanitizeSettings({ noteColors: 'user-1', colorPresets: [own] as never });
    expect(s.noteColors).toBe('user-1');
    expect(laneColorsOf(s, '4K')).toEqual([0x111111, 0x222222, 0x333333, 0x444444]);
    expect(laneColorsOf({ ...s, noteColors: 'skin' }, '4K')).toEqual(laneColorsFor(BASE_SKIN, keyModes['4K']));
    // a preset gone, or one no version had: 기본
    expect(sanitizeSettings({ noteColors: 'user-2', colorPresets: [own] as never }).noteColors).toBe('skin');
    expect(sanitizeSettings({ noteColors: 'neon' }).noteColors).toBe('skin');
    expect(sanitizeSettings({ noteColors: 'aurora' }).noteColors).toBe('aurora');
    // a reset keeps the player's presets (as the favourites), and goes back to 기본
    const reset = resetSettings(s);
    expect([reset.noteColors, reset.colorPresets]).toEqual(['skin', s.colorPresets]);
  });

  it('keeps the parts picked and draws the track with them', () => {
    expect(DEFAULT_SETTINGS.parts).toEqual({ note: 'flat', side: 'bar', deck: 'standard', hit: 'flash' });
    const s = sanitizeSettings({ parts: { note: 'gpt', side: 'dots', deck: 'piano', hit: 'nope' as never, side2: 1 } as never });
    expect(s.parts).toEqual({ note: 'gpt', side: 'dots', deck: 'piano', hit: 'flash' });
    expect(skinOf(s).style).toMatchObject({ note: 'gpt', side: 'dots', deck: 'piano', hit: 'flash' });
    // the track keeps its colours
    expect(skinOf(s).colors).toBe(BASE_SKIN.colors);
    // the piano note taken out: the default notes, the piano hit kept
    expect(sanitizeSettings({ parts: { note: 'piano', hit: 'piano' } as never }).parts).toMatchObject({ note: 'flat', hit: 'piano' });
    // a gear colour an earlier version saved is dropped, and its gear, taken out, is the default one
    const old = sanitizeSettings({ parts: { deck: 'arcade', deckColour: 'white' } as never });
    expect(old.parts).not.toHaveProperty('deckColour');
    expect(skinOf(old).style).toMatchObject({ deck: 'standard' });
    expect(skinOf(old).style).not.toHaveProperty('deckColour');
    for (const deck of ['mixer', 'crystal', 'neon', 'grand', 'line', 'stem']) expect(sanitizeSettings({ parts: { deck } as never }).parts.deck, deck).toBe('standard');
    for (const deck of ['standard', 'prism', 'piano'] as const) expect(sanitizeSettings({ parts: { deck } as never }).parts.deck).toBe(deck);
  });

  it('starts a player whose saved settings have a gear that was taken out (the seven old gears but the piano) on the default gear, the rest of the settings as saved', () => {
    // the browser's storage, as a map
    const items = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v) });
    try {
      for (const gone of ['cabinet', 'receiver', 'najeon', 'keyboard', 'racing', 'orbital', 'rawglass']) {
        // as the version that had the gear saved it: picked part by part with notes and a hit of other sets, the lettering the gear's
        saveSettings({ ...DEFAULT_SETTINGS, hiSpeed: 2.5, lastKeyMode: '6K+FX', hudType: 'gear', parts: { note: 'steel', side: 'dots', deck: gone, hit: 'club' } as never });
        expect(JSON.parse([...items.values()][0]).parts, gone).toEqual({ note: 'steel', side: 'dots', deck: gone, hit: 'club' });
        const s = loadSettings();
        // the gear alone is the default one: the notes, the side notes and the hit as picked
        expect(s.parts, gone).toEqual({ note: 'steel', side: 'dots', deck: 'standard', hit: 'club' });
        expect(skinOf(s).style, gone).toEqual({ note: 'steel', side: 'dots', deck: DEFAULT_SETTINGS.parts.deck, hit: 'club' });
        expect([s.hiSpeed, s.lastKeyMode, s.hudType], gone).toEqual([2.5, '6K+FX', 'gear']);
        // saved again, it is the default gear that is kept
        saveSettings(s);
        expect(JSON.parse([...items.values()][0]).parts.deck, gone).toBe('standard');
        // the gear picked with nothing else changed: the parts a player starts with
        expect(sanitizeSettings({ parts: { deck: gone } as never }).parts, gone).toEqual(DEFAULT_SETTINGS.parts);
      }
      expect(items.size).toBe(1);
      // the piano, the old gear that stays, opens as saved
      saveSettings({ ...DEFAULT_SETTINGS, parts: { note: 'steel', side: 'dots', deck: 'piano', hit: 'club' } });
      expect(loadSettings().parts).toEqual({ note: 'steel', side: 'dots', deck: 'piano', hit: 'club' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('starts a player whose saved settings have a note that was taken out (the ten with no gear of their own: the bars in other finishes, the plate, the coin and the stars) on the default note, the rest of the settings as saved', () => {
    // the browser's storage, as a map
    const items = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v) });
    try {
      for (const gone of ['chrome', 'hairline', 'glass', 'enamel', 'pearl', 'carbon', 'chamfer', 'round', 'star4', 'star5']) {
        // as the version that had the note saved it: picked on the piano with the dots and a set's hit, colours of the player's own
        saveSettings({ ...DEFAULT_SETTINGS, hiSpeed: 2.5, lastKeyMode: '6K+FX', hudType: 'skin', noteColors: 'aurora', parts: { note: gone, side: 'dots', deck: 'piano', hit: 'club' } as never });
        expect(JSON.parse([...items.values()][0]).parts, gone).toEqual({ note: gone, side: 'dots', deck: 'piano', hit: 'club' });
        const s = loadSettings();
        // the note alone is the default one (the plain bar): the side notes, the gear and the hit as picked
        expect(s.parts, gone).toEqual({ note: 'flat', side: 'dots', deck: 'piano', hit: 'club' });
        expect(skinOf(s).style, gone).toEqual({ note: DEFAULT_SETTINGS.parts.note, side: 'dots', deck: 'piano', hit: 'club' });
        expect([s.hiSpeed, s.lastKeyMode, s.hudType, s.noteColors], gone).toEqual([2.5, '6K+FX', 'skin', 'aurora']);
        // saved again, it is the default note that is kept
        saveSettings(s);
        expect(JSON.parse([...items.values()][0]).parts.note, gone).toBe('flat');
        // the note picked with nothing else changed: the parts a player starts with
        expect(sanitizeSettings({ parts: { note: gone } as never }).parts, gone).toEqual(DEFAULT_SETTINGS.parts);
      }
      expect(items.size).toBe(1);
      // a note that stays opens as saved, with a hit of a set whose notes are gone
      saveSettings({ ...DEFAULT_SETTINGS, parts: { note: 'claude', side: 'dots', deck: 'piano', hit: 'neon' } });
      expect(loadSettings().parts).toEqual({ note: 'claude', side: 'dots', deck: 'piano', hit: 'neon' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('starts a player whose saved settings have a skin that was taken out (rainbow, magenta) on the default notes, gear and hit, the rest of the settings as saved', () => {
    // the browser's storage, as a map
    const items = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v) });
    try {
      for (const gone of ['rainbow', 'magenta']) {
        // as the version that had the skin saved it: its notes, its gear and its hit, the lettering the gear's
        saveSettings({ ...DEFAULT_SETTINGS, hiSpeed: 2.5, lastKeyMode: '6K+FX', hudType: 'gear', parts: { note: gone, side: 'dots', deck: gone, hit: gone } as never });
        expect(JSON.parse([...items.values()][0]).parts, gone).toEqual({ note: gone, side: 'dots', deck: gone, hit: gone });
        const s = loadSettings();
        // each of its three parts the default one (the side notes were none of a skin's parts: as picked)
        expect(s.parts, gone).toEqual({ ...DEFAULT_SETTINGS.parts, side: 'dots' });
        expect(skinOf(s).style, gone).toEqual({ note: 'flat', side: 'dots', deck: 'standard', hit: 'flash' });
        expect([s.hiSpeed, s.lastKeyMode, s.hudType], gone).toEqual([2.5, '6K+FX', 'gear']);
        // one of its parts picked among others: that part alone is the default one
        expect(sanitizeSettings({ parts: { note: 'gemini', side: 'bar', deck: gone, hit: 'grid' } as never }).parts, gone).toEqual({ note: 'gemini', side: 'bar', deck: 'standard', hit: 'grid' });
      }
      expect(items.size).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('writes the judgement and combo in the gear’s type unless the player keeps the track’s own (기본)', () => {
    expect(DEFAULT_SETTINGS.hudType).toBe('gear');
    expect(sanitizeSettings({ hudType: 'skin' }).hudType).toBe('skin');
    expect(sanitizeSettings({ hudType: 'nope' as never }).hudType).toBe('gear');
  });

  it('keeps the song select favourites, which songs it lists and its order, dropping unknown ones', () => {
    expect(sanitizeSettings({})).toMatchObject({ favorites: [], songFolder: 'all', songSort: null });
    const s = sanitizeSettings({ favorites: ['a', 'b', 'a', 3 as never], songFolder: 'favorites', songSort: { key: 'album', dir: 'asc' } });
    expect(s).toMatchObject({ favorites: ['a', 'b'], songFolder: 'favorites', songSort: { key: 'album', dir: 'asc' } });
    expect(sanitizeSettings({ songSort: { key: 'title', dir: 'sideways' } as never }).songSort).toEqual({ key: 'title', dir: 'desc' });
    expect(sanitizeSettings({ favorites: 'a' as never, songFolder: 'x' as never, songSort: { key: 'bpm', dir: 'asc' } as never })).toMatchObject({ favorites: [], songFolder: 'all', songSort: null });
  });

  it('reads the folders and orders of an earlier version: its record folders are every song, its title and artist orders stay', () => {
    expect(sanitizeSettings({ songFolder: 'noFullCombo' as never, songSort: 'recent' as never })).toMatchObject({ songFolder: 'all', songSort: null });
    expect(sanitizeSettings({ songSort: 'title' as never }).songSort).toEqual({ key: 'title', dir: 'asc' });
    expect(sanitizeSettings({ songSort: 'artist' as never }).songSort).toEqual({ key: 'artist', dir: 'asc' });
    expect(sanitizeSettings({ songSort: 'added' as never }).songSort).toBeNull();
  });

  it('drops the difficulty system of settings saved when there were three, and keeps a tier there is now (MASTER as ELITE)', () => {
    expect(difficultyTiers.map((t) => t.id)).toEqual(['EASY', 'NORMAL', 'HARD', 'EXPERT', 'ELITE']);
    const s = sanitizeSettings({ difficultySystem: 'DJMAX', lastDifficulty: 'MX' } as never);
    expect(s).not.toHaveProperty('difficultySystem');
    expect(s.lastDifficulty).toBe('NORMAL');
    expect(sanitizeSettings({ lastDifficulty: 'EASY' }).lastDifficulty).toBe('EASY');
    // the hardest tier before 2026-11-19 is the hardest now
    expect(sanitizeSettings({ lastDifficulty: 'MASTER' }).lastDifficulty).toBe('ELITE');
    expect(sanitizeSettings({ lastDifficulty: 7 } as never).lastDifficulty).toBe('NORMAL');
    expect(sanitizeSettings({ difficultySystem: 'GRG', lastDifficulty: 'EXPERT' } as never).lastDifficulty).toBe('EXPERT');
  });

  it('computes the green number from 노트 등장 위치 (SUDDEN+) and 판정선 위치 (not HIDDEN+)', () => {
    const base = { ...DEFAULT_SETTINGS, hiSpeed: 4 };
    expect(greenNumber(4, activeCovers(base))).toBeCloseTo(1250, 9);
    expect(greenNumber(4, activeCovers({ ...base, sudden: 0.2 }))).toBeCloseTo(1000, 9);
    expect(greenNumber(4, activeCovers({ ...base, sudden: 0.2, hidden: 0.3 }))).toBeCloseTo(1000, 9);
    // the line raised 100 px of the track's 2946 (40 units of 73.65 px) reaches the notes that much sooner, lowered later
    const track = cameraConfig.trackLength * 73.65;
    expect(greenNumber(4, activeCovers({ ...base, judgeLinePosition: 0.5 }))).toBeCloseTo(1250 * (1 - 100 / track), 9);
    expect(greenNumber(4, activeCovers({ ...base, judgeLinePosition: -0.2 }))).toBeCloseTo(1250 * (1 + 40 / track), 9);
    expect(greenNumber(4, activeCovers({ ...base, sudden: 0.5, coversOn: false }))).toBeCloseTo(1250, 9);
  });

  it('moves the judge line −20 % to +50 %, −20 % onto a picked gear; a LIFT saved before stays where it put the line', () => {
    expect(sanitizeSettings({}).judgeLinePosition).toBe(0);
    expect(sanitizeSettings({ judgeLinePosition: -1 }).judgeLinePosition).toBe(MIN_JUDGE_LINE);
    expect(sanitizeSettings({ judgeLinePosition: 2 }).judgeLinePosition).toBe(MAX_JUDGE_LINE);
    expect([MIN_JUDGE_LINE, MAX_JUDGE_LINE]).toEqual([-0.2, 0.5]);
    // −20 % lowers it by the gap a picked gear leaves under the line (px of the sheets' track, 73.65 to a unit)
    expect(liftShare(MIN_JUDGE_LINE) * cameraConfig.trackLength * 73.65).toBeCloseTo(-GEAR_JUDGE.gap, 9);
    // LIFT was a share of the track's length: 1 % of it was 29.46 px, now +15 %; a high one is the top
    const old = sanitizeSettings({ lift: 0.01 } as never);
    expect(old.judgeLinePosition).toBe(0.15);
    expect('lift' in old).toBe(false);
    expect(sanitizeSettings({ lift: 0.3 } as never).judgeLinePosition).toBe(MAX_JUDGE_LINE);
    expect(sanitizeSettings({ lift: 0.3, judgeLinePosition: -0.1 } as never).judgeLinePosition).toBe(-0.1);
  });

  it('keeps the green number when covers move and visible time is locked', () => {
    const s = { ...DEFAULT_SETTINGS, hiSpeed: 4, keepVisibleTime: true };
    const before = greenNumber(s.hiSpeed, activeCovers(s));
    const next = withCovers(s, { sudden: 0.3 });
    expect(next.hiSpeed).toBeLessThan(s.hiSpeed);
    expect(greenNumber(next.hiSpeed, activeCovers(next))).toBeCloseTo(before, 0);
    const free = withCovers({ ...s, keepVisibleTime: false }, { sudden: 0.3 });
    expect(free.hiSpeed).toBe(4);
  });

  it('uses S D F K L ; as the default 6-key layout', () => {
    expect(bindingsFor(DEFAULT_SETTINGS, '6K')).toEqual(['KeyS', 'KeyD', 'KeyF', 'KeyK', 'KeyL', 'Semicolon']);
    expect(bindingsFor(DEFAULT_SETTINGS, '6K+FX').slice(1, 7)).toEqual(['KeyS', 'KeyD', 'KeyF', 'KeyK', 'KeyL', 'Semicolon']);
  });

  it('keeps a second key per lane, none that is already a key of the mode (settings saved before them: none)', () => {
    expect(sanitizeSettings({}).secondBindings).toEqual({});
    expect(secondBindingsFor(sanitizeSettings({}), '6K+FX')).toEqual(new Array(8).fill(null));
    const s = sanitizeSettings({ secondBindings: { '6K+FX': ['ControlLeft', null, null, null, null, null, null, null], '4K': ['KeyD', 'KeyX', 'KeyX', 5 as never], '5K': ['KeyQ'] } });
    expect(secondBindingsFor(s, '6K+FX')[0]).toBe('ControlLeft');
    // D is the first key of 4K's lane 1, X is used once only
    expect(secondBindingsFor(s, '4K')).toEqual([null, 'KeyX', null, null]);
    // the wrong length for 5K: dropped
    expect(s.secondBindings['5K']).toBeUndefined();
    expect(laneKeysFor(s, '6K+FX')).toEqual([...bindingsFor(s, '6K+FX'), 'ControlLeft']);
    // a mode's keys that are not all keyboard codes fall back to the defaults
    expect(bindingsFor(sanitizeSettings({ bindings: { '4K': ['KeyA', 'Pad:B1', 'KeyJ', 'KeyK'] } }), '4K')).toEqual(['KeyD', 'KeyF', 'KeyJ', 'KeyK']);
  });

  it('binds a lane key or a second key, swapping with the key it takes, and never leaves a lane without one', () => {
    const s = { ...DEFAULT_SETTINGS };
    const side2 = rebindKey(s, '6K+FX', 0, true, 'ControlLeft');
    expect(secondBindingsFor(side2!, '6K+FX')[0]).toBe('ControlLeft');
    // the second key given to another lane's first key: they swap
    const swapped = rebindKey(side2!, '6K+FX', 1, false, 'ControlLeft')!;
    expect(bindingsFor(swapped, '6K+FX')[1]).toBe('ControlLeft');
    expect(secondBindingsFor(swapped, '6K+FX')[0]).toBe('KeyS');
    // a lane's only key taken for an empty second key: refused; a first key cannot be cleared
    expect(rebindKey(s, '4K', 0, true, 'KeyF')).toBe(null);
    expect(rebindKey(s, '4K', 0, false, null)).toBe(null);
    // a second key cleared: none left in the mode
    expect(rebindKey(side2!, '6K+FX', 0, true, null)!.secondBindings['6K+FX']).toBeUndefined();
  });

  it('keeps in-play keys that differ from the defaults, and the pad buttons and menu buttons assigned', () => {
    const s = sanitizeSettings({
      playKeys: { retry: 'KeyR', liftUp: 'Alt+PageDown', fever: 'Escape', speedUp: 'Alt+Ctrl+KeyW', speedUpBig: 'Shift+Alt+ArrowUp', nope: 'KeyQ' } as never,
      padPlay: { start: 'Pad:B11', select: null, fever: 'Pad:TT0' } as never,
      padMenu: { ok: 'Pad:B2', up: 'Pad:TT0-', down: 'Pad:A1+', left: 'Pad:A0', options: null, retry: 'Pad:B9' } as never,
    });
    // a default stays unstored; Esc is no binding; Ctrl, Alt, Shift in that order
    expect(s.playKeys).toEqual({ retry: 'KeyR', speedUp: 'Ctrl+Alt+KeyW', speedUpBig: 'Alt+Shift+ArrowUp' });
    expect(playKeysOf(s)).toMatchObject({ retry: 'KeyR', fever: 'Enter', liftUp: 'Alt+PageDown', speedDownBig: 'Shift+ArrowDown' });
    // a turntable is no Start or FEVER button; null keeps "none"
    expect(s.padPlay).toEqual({ start: 'Pad:B11', select: null });
    expect(padPlayOf(s)).toEqual({ start: 'Pad:B11', select: null, fever: null });
    // a menu direction is a turntable's turn or an axis pushed one way, never an axis as a whole
    expect(s.padMenu).toEqual({ ok: 'Pad:B2', up: 'Pad:TT0-', down: 'Pad:A1+', options: null, retry: 'Pad:B9' });
    expect(bindingLabel('Alt+PageUp')).toBe('Alt+PgUp');
    expect(bindingLabel('Shift+Minus')).toBe('Shift+-');
    expect(bindingLabel('ArrowDown')).toBe('↓');
  });

  it('infers the menu buttons of a controller from its lanes: keys 1–4 decide, cancel, go left and right; the turntable scrolls', () => {
    const iidx = sanitizeSettings({
      lastKeyMode: '6K+FX',
      padBindings: { '6K+FX': ['Pad:TT0', 'Pad:B0', 'Pad:B1', 'Pad:B2', 'Pad:B3', 'Pad:B4', 'Pad:B5', 'Pad:B6'] },
    });
    expect(padMenuFor(iidx)).toEqual({ ok: 'Pad:B0', back: 'Pad:B1', up: 'Pad:TT0-', down: 'Pad:TT0+', left: 'Pad:B2', right: 'Pad:B3', options: null, retry: null });
    // one assigned replaces the inferred, null clears it
    const own = { ...iidx, padMenu: { ok: 'Pad:B8', back: null } };
    expect(padMenuFor(own)).toMatchObject({ ok: 'Pad:B8', back: null, up: 'Pad:TT0-' });
    expect(padMenuKeysFor(own)).toMatchObject({ 'Pad:B8': 'Enter', 'Pad:TT0-': 'ArrowUp', 'Pad:TT0+': 'ArrowDown', 'Pad:B2': 'ArrowLeft' });
    // 다시 하기 only where it is assigned (a function button, say): it sends R, the result's retry
    expect(padMenuKeysFor({ ...iidx, padMenu: { retry: 'Pad:B9' } })).toMatchObject({ 'Pad:B9': 'KeyR', 'Pad:B0': 'Enter' });
    expect(Object.values(padMenuKeysFor(iidx))).not.toContain('KeyR');
    // no pad lanes anywhere: its first two buttons decide and cancel, and no axis is a direction
    expect(padMenuFor(DEFAULT_SETTINGS)).toEqual({ ok: 'Pad:B0', back: 'Pad:B1', up: null, down: null, left: null, right: null, options: null, retry: null });
  });

  it('keeps the turntable sensitivity and release time, and pausing when the window is left (settings saved before them: 1 step, 120 ms, on)', () => {
    expect(sanitizeSettings({})).toMatchObject({ turntableSteps: 1, turntableReleaseMs: 120, pauseOnBlur: true });
    expect(sanitizeSettings({ turntableSteps: 9, turntableReleaseMs: 10, pauseOnBlur: false })).toMatchObject({ turntableSteps: 4, turntableReleaseMs: 40, pauseOnBlur: false });
    expect(sanitizeSettings({ turntableSteps: 2.4, pauseOnBlur: 'no' as never })).toMatchObject({ turntableSteps: 2, pauseOnBlur: true });
  });

  it('keeps the effect quality preset (settings saved before the option: high)', () => {
    expect(DEFAULT_SETTINGS.fxQuality).toBe('high');
    expect(sanitizeSettings({}).fxQuality).toBe('high');
    for (const q of ['ultra', 'high', 'medium', 'low'] as const) expect(sanitizeSettings({ fxQuality: q }).fxQuality).toBe(q);
    expect(sanitizeSettings({ fxQuality: 'extreme' as never }).fxQuality).toBe('high');
  });

  it('keeps the display mode (settings saved before it, or of an unknown kind: a window)', () => {
    expect(sanitizeSettings({}).displayMode).toBe('window');
    expect(sanitizeSettings({ displayMode: 'fullscreen' }).displayMode).toBe('fullscreen');
    expect(sanitizeSettings({ displayMode: 'borderless' as never }).displayMode).toBe('window');
  });

  it('resets every setting but the favourites and what each song keeps (its pattern, its chart, its offset)', () => {
    const song = '0123456789abcdef';
    const kept = {
      favorites: [song],
      patterns: { [patternKey(song, '4K', 'HARD')]: 7 },
      chartPicks: { [chartPickKey(song, '4K')]: 'c0123456789abcdef0123' },
      songOffsets: { [song]: 12 },
    };
    const s = sanitizeSettings({ ...kept, hiSpeed: 6.5, inputOffsetMs: 20, displayMode: 'fullscreen', bindings: { '4K': ['KeyA', 'KeyS', 'KeyK', 'KeyL'] } });
    const reset = resetSettings(s);
    expect(reset).toEqual({ ...DEFAULT_SETTINGS, ...kept });
    expect(reset.hiSpeed).toBe(DEFAULT_SETTINGS.hiSpeed);
    expect(bindingsFor(reset, '4K')).toEqual(bindingsFor(DEFAULT_SETTINGS, '4K'));
  });

  it('keeps a song offset per song: whole ms, capped, none of 0', () => {
    const s = sanitizeSettings({ songOffsets: { a: 3.4, b: 900, c: 0, d: 'x' as never } });
    expect(s.songOffsets).toEqual({ a: 3, b: 200 });
    expect(sanitizeSettings({ songOffsets: [1] as never }).songOffsets).toEqual({});
    expect(songOffsetOf(s, 'a')).toBe(3);
    expect(songOffsetOf(s, null)).toBe(0);
    const t = withSongOffset(s, 'a', -2);
    expect(t.songOffsets).toEqual({ a: -2, b: 200 });
    expect(withSongOffset(t, 'a', 0).songOffsets).toEqual({ b: 200 });
    expect(withSongOffset(t, 'e', -500).songOffsets.e).toBe(-200);
  });

  it('opens settings saved while there was a 7K+1S on the default key mode, without its keys, pad buttons and charts chosen; the rest as saved', () => {
    const items = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v) });
    try {
      const song = '0123456789abcdef';
      const eight = ['ShiftLeft', 'KeyZ', 'KeyS', 'KeyX', 'KeyD', 'KeyC', 'KeyF', 'KeyV'];
      saveSettings({
        ...DEFAULT_SETTINGS,
        hiSpeed: 2.5,
        lastKeyMode: '7K+1S',
        bindings: { '7K+1S': eight, '4K': ['KeyA', 'KeyS', 'KeyK', 'KeyL'] },
        secondBindings: { '7K+1S': ['ControlLeft', null, null, null, null, null, null, null] },
        padBindings: { '7K+1S': ['Pad:TT0', 'Pad:B0', 'Pad:B1', 'Pad:B2', 'Pad:B3', 'Pad:B4', 'Pad:B5', 'Pad:B6'] },
        patterns: { [`${song}|7K+1S|GRG|HARD`]: 3, [patternKey(song, '4K', 'HARD')]: 4 },
        chartPicks: { [`${song}|7K+1S`]: `c${'a'.repeat(20)}` },
      } as never);
      const s = loadSettings();
      expect(s.lastKeyMode).toBe(DEFAULT_SETTINGS.lastKeyMode);
      expect([s.hiSpeed, s.bindings, s.secondBindings, s.padBindings]).toEqual([2.5, { '4K': ['KeyA', 'KeyS', 'KeyK', 'KeyL'] }, {}, {}]);
      expect([s.patterns, s.chartPicks]).toEqual([{ [patternKey(song, '4K', 'HARD')]: 4 }, {}]);
      // every key mode there is has its keys
      for (const mode of Object.keys(keyModes) as (keyof typeof keyModes)[]) expect(bindingsFor(s, mode)).toHaveLength(keyModes[mode].lanes.length);
      expect(Object.keys(keyModes)).not.toContain('7K+1S');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps the pattern of a difficulty of a song and the saved chart of a key mode of a song, of their kinds', () => {
    const song = '0123456789abcdef';
    const mx = patternKey(song, '8K', 'MASTER');
    const raw = {
      patterns: {
        [mx]: 42,
        [patternKey(song, '6K+FX', 'MASTER')]: 2 ** 32 - 1,
        [patternKey(song, '8K', 'HARD')]: `c${'d'.repeat(20)}`,
        [patternKey(song, '8K', 'NORMAL')]: 'c-not-a-chart',
        [patternKey(song, '4K', 'NORMAL')]: -1,
        [patternKey(song, '4K', 'EXPERT')]: 1.5,
        [`${song}|9K|GRG|MASTER`]: 1,
        // 7K+1S was taken out
        [`${song}|7K+1S|GRG|MASTER`]: 7,
        // the DJMAX and EZ2ON difficulty systems were taken out
        [`${song}|4K|DJMAX|NM`]: 1,
        [`${song}|4K|EZ2ON|SHD`]: 1,
        'abc|4K|GRG|NORMAL': 1,
      },
      chartPicks: { [chartPickKey(song, '8K')]: `c${'a'.repeat(20)}`, [chartPickKey(song, '4K')]: 'c123', [`${song}|9K`]: `c${'b'.repeat(20)}`, [`${song}|7K+1S`]: `c${'e'.repeat(20)}` },
    };
    const s = sanitizeSettings(raw as never);
    // a seed (새 패턴) or a chart chosen by its id
    expect(s.patterns).toEqual({ [mx]: 42, [patternKey(song, '6K+FX', 'MASTER')]: 2 ** 32 - 1, [patternKey(song, '8K', 'HARD')]: `c${'d'.repeat(20)}` });
    // stored under the key the patterns were kept with before
    expect(mx).toBe(`${song}|8K|GRG|MASTER`);
    expect(s.chartPicks).toEqual({ [chartPickKey(song, '8K')]: `c${'a'.repeat(20)}` });
    expect(sanitizeSettings({ patterns: [1] as never, chartPicks: 'x' as never })).toMatchObject({ patterns: {}, chartPicks: {} });
    expect(patternOf(s, mx)).toBe(42);
    expect(patternOf(s, patternKey(song, '4K', 'NORMAL'))).toBeNull();
    // back to the default pattern, and to a difficulty
    expect(patternOf(withPattern(s, mx, null), mx)).toBeNull();
    expect(withPattern(s, mx, 7).patterns[mx]).toBe(7);
    expect(chartPickOf(withChartPick(s, chartPickKey(song, '8K'), null), chartPickKey(song, '8K'))).toBeNull();
    expect(chartPickOf(withChartPick(s, chartPickKey(song, '4K'), `c${'c'.repeat(20)}`), chartPickKey(song, '4K'))).toBe(`c${'c'.repeat(20)}`);
  });

  it('forgets the patterns, the charts chosen and the offset of a song taken out of the library, and only its', () => {
    const song = '0123456789abcdef';
    const other = 'fedcba9876543210';
    const s = withSongOffset(
      withSongOffset(
        withChartPick(withPattern(withPattern(DEFAULT_SETTINGS, patternKey(song, '4K', 'NORMAL'), `c${'d'.repeat(20)}`), patternKey(other, '4K', 'NORMAL'), 5), chartPickKey(song, '8K'), `c${'a'.repeat(20)}`),
        song,
        12,
      ),
      other,
      -3,
    );
    const t = withoutSong(s, song);
    expect(t.patterns).toEqual({ [patternKey(other, '4K', 'NORMAL')]: 5 });
    expect(t.chartPicks).toEqual({});
    expect(t.songOffsets).toEqual({ [other]: -3 });
  });

  it('never lets the covers close the lane', () => {
    const c = activeCovers({ sudden: 0.85, hidden: 0.85, judgeLinePosition: 0, coversOn: true });
    expect(c.sudden + c.hidden).toBeLessThanOrEqual(0.9 + 1e-9);
  });
});

describe('소리 출력', () => {
  it('uses low latency for old settings and keeps calibration when selecting stable', () => {
    const old = { inputOffsetMs: 13, visualOffsetMs: -19, songOffsets: { mySong: 7 } };
    const low = sanitizeSettings(old);
    expect(low.audioOutput).toBe('low');
    expect(sanitizeSettings({ ...old, audioOutput: 'stable' })).toEqual({ ...low, audioOutput: 'stable' });
    expect(sanitizeSettings({ ...old, audioOutput: 'other' as never })).toEqual(low);
    expect(low.inputOffsetMs).toBe(13);
    expect(low.visualOffsetMs).toBe(-19);
    expect(low.songOffsets).toEqual(old.songOffsets);
  });
});

describe('음소거', () => {
  it('silences the music and the effects, keeping their volumes', () => {
    const on = { ...DEFAULT_SETTINGS, musicVolume: 0.7, sfxVolume: 0.4 };
    expect(musicLevel(on)).toBe(0.7);
    expect(sfxLevel(on)).toBe(0.4);
    const muted = { ...on, muted: true };
    expect(musicLevel(muted)).toBe(0);
    expect(sfxLevel(muted)).toBe(0);
    expect(muted.musicVolume).toBe(0.7);
  });

  it('is off unless saved on', () => {
    expect(DEFAULT_SETTINGS.muted).toBe(false);
    expect(sanitizeSettings({}).muted).toBe(false);
    expect(sanitizeSettings({ muted: 'yes' as unknown as boolean }).muted).toBe(false);
    expect(sanitizeSettings({ muted: true }).muted).toBe(true);
  });
});
