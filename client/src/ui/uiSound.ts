import { getAudioEngine, type AudioEngine } from '../audio/AudioEngine';

/**
 * The menus' sounds: a tick as the cursor moves, two notes up for going in, two down for going back, a rising
 * run as a play starts. They follow what the screen did, not what was pressed: after a key, a click or the wheel
 * the page is looked at again (watchUi), and a sound is played for what changed (soundOfChange): another screen,
 * a sheet or a panel opened or closed, the cursor or the focus somewhere else, a value changed where the focus
 * is. A key that changes nothing makes no sound (the end of a list, a key that does nothing here), and a screen
 * needs no code of its own to sound: it only has to mark what it shows as the menus do (aria-current,
 * aria-selected, aria-pressed, the focus, role="dialog").
 *
 * The sounds are high-tech cyber-glass UI cues (mastered WAV buffers via `audio/sfxBank.ts` when decoded,
 * with a multi-layer triangle/FM + resonant-filter + tactile micro-click Web Audio synthesizer replacing
 * the legacy pure sine waves), in one scale (D E F# A B), at the level of 효과음, and played on the app's
 * one audio context (audio/AudioEngine.ts `uiBus`), not one of their own. Nothing sounds during a play,
 * the calibration or the editor (their keys are theirs); a play's pause menu is a menu again: it sounds
 * as the others do while it is up (setPlayMenuUp), and nothing of the page is read for a key of the play.
 */
export type UiSound = 'move' | 'up' | 'down' | 'confirm' | 'open' | 'back' | 'start';

/** One note of a sound: when it starts (ms), its pitch (Hz), how loud (0..1) and how fast it dies (s: its time constant). */
export interface UiNote {
  at: number;
  hz: number;
  level: number;
  decay: number;
}

const D5 = 587.33;
const E5 = 659.26;
const A5 = 880;
const B5 = 987.77;
const D6 = 1174.66;
const E6 = 1318.51;
const A6 = 1760;

export const UI_SOUNDS: Readonly<Record<UiSound, readonly UiNote[]>> = {
  // the cursor on another line: one short tick
  move: [{ at: 0, hz: D6, level: 0.5, decay: 0.014 }],
  // a value up or down where the focus is: the tick higher or lower
  up: [{ at: 0, hz: E6, level: 0.5, decay: 0.02 }],
  down: [{ at: 0, hz: A5, level: 0.5, decay: 0.02 }],
  // into another screen: a fifth up
  confirm: [
    { at: 0, hz: A5, level: 0.55, decay: 0.03 },
    { at: 70, hz: E6, level: 0.6, decay: 0.055 },
  ],
  // a sheet or a panel opens: a third up, softer
  open: [
    { at: 0, hz: B5, level: 0.42, decay: 0.03 },
    { at: 55, hz: D6, level: 0.45, decay: 0.045 },
  ],
  // back out: a fifth down
  back: [
    { at: 0, hz: B5, level: 0.5, decay: 0.03 },
    { at: 70, hz: E5, level: 0.5, decay: 0.055 },
  ],
  // a play starts: fifths rising over two octaves
  start: [
    { at: 0, hz: D5, level: 0.42, decay: 0.05 },
    { at: 60, hz: A5, level: 0.42, decay: 0.05 },
    { at: 120, hz: D6, level: 0.46, decay: 0.06 },
    { at: 180, hz: A6, level: 0.5, decay: 0.13 },
  ],
};

/** A note comes in over this (s: no click), and its octave above sounds this much of it, dying twice as fast. */
const ATTACK_S = 0.002;
const OCTAVE = 0.2;
/** A note is stopped once it has died to nothing: this many of its time constants. */
const TAIL = 7;
/** The sounds' level under 효과음 (the loudest note at full 효과음 is well under the song). */
const MASTER = 0.5;
/** Ticks no closer than this (ms: a held key moves the cursor many times a second). */
const TICK_GAP_MS = 28;
/** A run of ticks is not one pitch: each is a little under, on or a little over it (this share), in no order. */
const TICK_BEND = 0.015;

/**
 * Lays high-tech cyber-glass `sound` on `ctx` into `out` from `when` (the context's time), `bend` times its pitch.
 * Replaces pure sine oscillators with resonant-filtered triangle body, harmonic FM shimmer, and tactile micro-click
 * while preserving D-pentatonic pitch cohesion, click-free attack/tail, and tight arcade timing.
 * Returns when its last note has died (the context's time).
 */
export function scheduleUiSound(ctx: BaseAudioContext, out: AudioNode, sound: UiSound, when: number, bend = 1): number {
  let end = when;
  const hasFilter = typeof ctx.createBiquadFilter === 'function';
  for (const note of UI_SOUNDS[sound]) {
    const t = when + note.at / 1000;
    const stop = t + ATTACK_S + TAIL * note.decay;
    const hz = note.hz * bend;

    // Layer 1: cyber-glass filtered triangle body (zero pure sine oscillators)
    const body = ctx.createOscillator();
    body.type = 'triangle';
    body.frequency.value = hz;
    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(0, t);
    bodyGain.gain.linearRampToValueAtTime(note.level * 0.9, t + ATTACK_S);
    bodyGain.gain.setTargetAtTime(0, t + ATTACK_S, note.decay);
    if (hasFilter) {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.Q.value = 2.1;
      lp.frequency.setValueAtTime(Math.min(11000, hz * 4.2), t);
      lp.frequency.exponentialRampToValueAtTime(Math.max(400, hz * 1.85), t + ATTACK_S + note.decay * 0.85);
      body.connect(lp);
      lp.connect(bodyGain);
    } else {
      body.connect(bodyGain);
    }
    bodyGain.connect(out);
    body.start(t);
    body.stop(stop);

    // Layer 2: octave metallic FM shimmer (decays twice as fast for crisp glass chime edge)
    const shimmer = ctx.createOscillator();
    shimmer.type = 'triangle';
    shimmer.frequency.value = hz * 2;
    const fmMod = ctx.createOscillator();
    fmMod.type = 'triangle';
    fmMod.frequency.value = hz * 3;
    const fmDepth = ctx.createGain();
    fmDepth.gain.setValueAtTime(hz * 0.28, t);
    fmDepth.gain.setTargetAtTime(0, t + ATTACK_S, note.decay * 0.3);
    fmMod.connect(fmDepth);
    fmDepth.connect(shimmer.frequency);

    const shimmerGain = ctx.createGain();
    shimmerGain.gain.setValueAtTime(0, t);
    shimmerGain.gain.linearRampToValueAtTime(note.level * OCTAVE, t + ATTACK_S);
    shimmerGain.gain.setTargetAtTime(0, t + ATTACK_S, note.decay / 2);
    shimmer.connect(shimmerGain);
    shimmerGain.connect(out);
    fmMod.start(t);
    fmMod.stop(stop);
    shimmer.start(t);
    shimmer.stop(stop);

    // Layer 3: ultra-short tactile micro-click transient (bandpass-filtered sawtooth impulse)
    if (hasFilter) {
      const click = ctx.createOscillator();
      click.type = 'sawtooth';
      click.frequency.value = Math.min(3400, hz * 2.5);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = Math.min(4400, hz * 3.1);
      bp.Q.value = 2.8;
      const clickGain = ctx.createGain();
      clickGain.gain.setValueAtTime(0, t);
      clickGain.gain.linearRampToValueAtTime(note.level * 0.09, t + 0.0014);
      clickGain.gain.setTargetAtTime(0, t + 0.0014, 0.0032);
      click.connect(bp);
      bp.connect(clickGain);
      clickGain.connect(out);
      click.start(t);
      click.stop(Math.min(stop, t + 0.03));
    }

    end = Math.max(end, stop);
  }
  return end;
}

let audio: { ctx: AudioContext; out: GainNode } | null = null;
let boundEngine: AudioEngine | null = null;
/** The audio the sounds are played on, in place of the app's own (the tests); null: the app's own, taken anew for the next sound (App: its output was changed). */
export function setUiAudio(ctx: AudioContext | null, destination?: AudioNode): void {
  audio?.out.disconnect();
  audio = null;
  if (!ctx || boundEngine?.ctx !== ctx) boundEngine = null;
  if (!ctx) return;
  const out = ctx.createGain();
  out.gain.value = level * MASTER;
  out.connect(destination ?? ctx.destination);
  audio = { ctx, out };
}
let level = 0;
let lastTickAt = -Infinity;
let tickSeed = 20261211;
let played = 0;

/** How loud the menus' sounds are (0: none): 효과음's level, 0 where 메뉴 소리 is off or all sound is. */
export function setUiSoundLevel(value: number): void {
  level = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  if (audio) audio.out.gain.value = level * MASTER;
}

/** A sound asked for while the audio was not running yet is played once it runs, if that is this soon (ms). */
const LATE_MS = 150;
let waiting: { sound: UiSound; at: number } | null = null;

/** Lays `sound` on the running audio, and says so on the page (what was played last and how many so far: the tests read it). */
function sounded(ctx: AudioContext, out: GainNode, sound: UiSound): void {
  let bend = 1;
  if (sound === 'move') {
    tickSeed = (Math.imul(tickSeed, 1103515245) + 12345) & 0x7fffffff;
    bend = 1 + TICK_BEND * (((tickSeed >>> 16) % 3) - 1);
  }
  const when = ctx.currentTime + 0.001;
  const playedBuffer = boundEngine?.ctx === ctx && boundEngine.sfx.playUiBuffer(sound, out, bend, when);
  if (!playedBuffer) scheduleUiSound(ctx, out, sound, when, bend);
  document.documentElement.dataset.uiSound = `${++played}:${sound}`;
}

/** Plays `sound` now (nothing where the level is 0, or the page has no audio). */
export function playUiSound(sound: UiSound): void {
  if (!(level > 0) || typeof window === 'undefined') return;
  const now = performance.now();
  const tick = sound === 'move' || sound === 'up' || sound === 'down';
  if (tick && now - lastTickAt < TICK_GAP_MS) return;
  try {
    if (!audio) {
      if (!window.AudioContext) return;
      // (the app's one context, and its output's limiter: the menus have no stream to the speakers of their own)
      const engine = getAudioEngine();
      boundEngine = engine;
      setUiAudio(engine.ctx, engine.uiBus);
      void engine.sfx.preload();
    }
    if (!audio) return;
    const { ctx, out } = audio;
    if (tick) lastTickAt = now;
    if (ctx.state === 'running') {
      sounded(ctx, out, sound);
      return;
    }
    // Not running (just made, or the page may not make sound before it is pressed or clicked: a wheel and a pad
    // are neither): its clock stands still, so what is laid on it now would all sound at once when it starts.
    // The last one asked for is played if it starts at once; the others are let go.
    waiting = { sound, at: now };
    void ctx
      .resume()
      .then(() => {
        const w = waiting;
        waiting = null;
        if (w && ctx.state === 'running' && performance.now() - w.at <= LATE_MS && level > 0) sounded(ctx, out, w.sound);
      })
      .catch(() => undefined);
  } catch {
    // (no audio device, or the page may not make sound yet: the menus are silent)
  }
}

/** What of a page a sound can follow. */
export interface UiMark {
  /** The screens up (their names). */
  screen: string;
  /** How many layers are open over the screen (sheets, a panel of the song select), and which panel. */
  layers: number;
  panel: string;
  /** Where the focus is (a number of its own for each element; 0: nowhere), and what that element says of its value. */
  focus: number;
  state: string;
  /** What is marked as chosen (the cursor's line, the tabs, the buttons that are on): their elements' numbers. */
  marks: string;
}

const BACK_KEYS: ReadonlySet<string> = new Set(['Escape', 'Backspace']);

/** The sound for a page that was `a` before a key (or a click: `key` null) and is `b` after it; null: nothing changed. */
export function soundOfChange(a: UiMark, b: UiMark, key: string | null): UiSound | null {
  if (a.screen !== b.screen) {
    if (b.screen.includes('play') && !a.screen.includes('play')) return 'start';
    // (a play left from its pause menu is gone back from, whichever key or button left it)
    if (a.screen.includes('play') && !b.screen.includes('play')) return 'back';
    return key !== null && BACK_KEYS.has(key) ? 'back' : 'confirm';
  }
  if (b.layers > a.layers) return 'open';
  if (b.layers < a.layers) return 'back';
  if (a.panel !== b.panel || a.focus !== b.focus || a.marks !== b.marks) return 'move';
  if (a.state !== b.state) return key === 'ArrowRight' || key === 'ArrowUp' ? 'up' : key === 'ArrowLeft' || key === 'ArrowDown' ? 'down' : 'move';
  return null;
}

const ids = new WeakMap<Element, number>();
let nextId = 1;
const idOf = (el: Element): number => {
  let id = ids.get(el);
  if (id === undefined) ids.set(el, (id = nextId++));
  return id;
};

const SCREENS = '.select-screen, .menu-screen, .result-screen, .play-screen';
const MARKED = '[aria-current="true"], [aria-selected="true"], [aria-pressed="true"]';
const STATE_ATTRS = ['aria-valuetext', 'aria-valuenow', 'aria-checked', 'aria-pressed', 'aria-expanded'];

/** The page as it is now. */
export function markOfPage(doc: Document = document): UiMark {
  const screens = [...doc.querySelectorAll(SCREENS)];
  const panel = /\bpanel-([\w-]+)/.exec(doc.querySelector('.select-screen')?.className ?? '')?.[1] ?? '';
  const active = doc.activeElement && doc.activeElement !== doc.body ? doc.activeElement : null;
  return {
    screen: screens.map((s) => s.getAttribute('data-testid') ?? s.className.split(' ')[0]).join(' '),
    layers: doc.querySelectorAll('[role="dialog"]').length + (panel ? 1 : 0),
    panel,
    focus: active ? idOf(active) : 0,
    state: active ? `${STATE_ATTRS.map((a) => active.getAttribute(a) ?? '').join('|')}|${(active as HTMLInputElement).value ?? ''}` : '',
    marks: [...doc.querySelectorAll(MARKED)].map(idOf).join(' '),
  };
}

/** A key typed into a text box (not one that moves or leaves): it makes no sound. */
function typing(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (!t || !(t instanceof HTMLElement)) return false;
  const box = t instanceof HTMLTextAreaElement || t.isContentEditable || (t instanceof HTMLInputElement && !['checkbox', 'radio', 'range', 'button', 'submit'].includes(t.type));
  return box && !['Enter', 'Escape', 'ArrowUp', 'ArrowDown', 'Tab'].includes(e.key);
}

/** The page is looked at again this long after a key (ms), where the first look a frame after it found nothing. */
const LOOK_AGAIN_MS = [120, 320];
/**
 * What a click may change a moment later (a screen that loads, a sheet that waits): a click on one of these is
 * looked at again as a key is. A click on nothing (the page's ground, a text) and the wheel are looked at once, a
 * frame on: whatever the page does by itself a moment later (a list that has loaded, an analysis that moves on)
 * is not theirs, and made a tick with nothing pressed.
 */
const PRESSABLE =
  'button, a[href], input, select, textarea, label, summary, [tabindex], [aria-current], [aria-selected], [aria-pressed], ' +
  ['button', 'tab', 'option', 'menuitem', 'row', 'switch', 'slider', 'checkbox', 'radio', 'link'].map((role) => `[role="${role}"]`).join(', ');

/** Whether a play's pause menu is up (setPlayMenuUp): the one part of a play that is a menu. */
let playMenuUp = false;
/** A play's pause menu is up, or gone again (the play's screen says so: nothing of the page is read to know). */
export function setPlayMenuUp(up: boolean): void {
  playMenuUp = up;
}

/**
 * What the key or the click being answered now does, said by the screen that answers it: the change it brings
 * sounds as `sound`, not as what the page's marks alone would make of it (a play started over from its pause menu
 * closes that menu as going back to the play does: only the screen knows which it was). For that one change.
 */
let hinted: UiSound | null = null;
export function hintUiSound(sound: UiSound): void {
  hinted = sound;
}

/**
 * Sounds for what the keys, the clicks and the wheel change on the page, while `on()` (the menus are up, not a
 * play). Returns the way to stop.
 */
export function watchUi(on: () => boolean): () => void {
  let pending: { before: UiMark; key: string | null; frame: number; timer: number; look: number; again: boolean } | null = null;

  const settle = (final: boolean): void => {
    const p = pending;
    if (!p) return;
    const change = soundOfChange(p.before, markOfPage(), p.key);
    const sound = change && hinted ? hinted : change;
    if (sound) playUiSound(sound);
    if (sound || final || !p.again || p.look >= LOOK_AGAIN_MS.length) {
      cancelAnimationFrame(p.frame);
      window.clearTimeout(p.timer);
      pending = null;
      hinted = null;
      return;
    }
    // (what a key does can come a moment later: a screen that loads, a sheet that waits for an answer)
    p.timer = window.setTimeout(() => settle(false), LOOK_AGAIN_MS[p.look++]);
  };

  /** `again`: whether the page is looked at again later where the first look finds nothing (see PRESSABLE). */
  const begin = (key: string | null, again: boolean): void => {
    // (the one before it is settled as the page is now: its change is not taken for this one's)
    settle(true);
    hinted = null;
    if (!(on() || playMenuUp) || !(level > 0)) return;
    pending = { before: markOfPage(), key, frame: 0, timer: 0, look: 0, again };
    pending.frame = requestAnimationFrame(() => settle(false));
  };

  const onKey = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.metaKey || e.altKey || ['Shift', 'Control', 'Alt', 'Meta'].includes(e.key) || typing(e)) return;
    begin(e.key, true);
  };
  const onClick = (e: MouseEvent): void => begin(null, e.target instanceof Element && e.target.closest(PRESSABLE) !== null);
  const onWheel = (): void => begin(null, false);

  window.addEventListener('keydown', onKey, true);
  window.addEventListener('click', onClick, true);
  window.addEventListener('wheel', onWheel, { capture: true, passive: true });
  return () => {
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('wheel', onWheel, true);
    if (pending) {
      cancelAnimationFrame(pending.frame);
      window.clearTimeout(pending.timer);
      pending = null;
    }
    hinted = null;
  };
}
