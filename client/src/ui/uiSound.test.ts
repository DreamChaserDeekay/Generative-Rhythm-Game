import { describe, expect, it } from 'vitest';
import { UI_SOUNDS, scheduleUiSound, soundOfChange, type UiMark, type UiSound } from './uiSound';

const page = (over: Partial<UiMark> = {}): UiMark => ({ screen: 'select-screen', layers: 0, panel: '', focus: 0, state: '', marks: '1 2 3', ...over });

describe('the sound for what a key changed', () => {
  it('nothing changed: no sound (the end of a list, a key that does nothing here)', () => {
    expect(soundOfChange(page(), page(), 'ArrowDown')).toBeNull();
    expect(soundOfChange(page({ focus: 4, state: 'a' }), page({ focus: 4, state: 'a' }), 'Enter')).toBeNull();
  });

  it('the cursor, the focus or a tab somewhere else: a tick', () => {
    expect(soundOfChange(page(), page({ marks: '1 2 4' }), 'ArrowDown')).toBe('move');
    expect(soundOfChange(page({ focus: 4 }), page({ focus: 5 }), 'ArrowUp')).toBe('move');
    expect(soundOfChange(page({ layers: 1, panel: 'info' }), page({ layers: 1, panel: 'options' }), 'KeyE')).toBe('move');
    expect(soundOfChange(page(), page({ marks: '1 2 4' }), null)).toBe('move');
  });

  it('a value changed where the focus is: up or down by the key', () => {
    const before = page({ focus: 7, state: '4.00' });
    expect(soundOfChange(before, page({ focus: 7, state: '4.25' }), 'ArrowRight')).toBe('up');
    expect(soundOfChange(before, page({ focus: 7, state: '3.75' }), 'ArrowLeft')).toBe('down');
    expect(soundOfChange(before, page({ focus: 7, state: 'true' }), 'Enter')).toBe('move');
  });

  it('a sheet or a panel opens and closes (whatever else moved with it)', () => {
    expect(soundOfChange(page(), page({ layers: 1, focus: 9 }), 'Escape')).toBe('open');
    expect(soundOfChange(page({ layers: 1, focus: 9 }), page({ focus: 2 }), 'Escape')).toBe('back');
    expect(soundOfChange(page({ layers: 1, panel: 'options', focus: 9 }), page(), ' ')).toBe('back');
  });

  it('another screen: gone into, or left by Esc; a play starts with its own sound', () => {
    expect(soundOfChange(page(), page({ screen: 'settings-screen', focus: 3, marks: '8' }), 'F10')).toBe('confirm');
    expect(soundOfChange(page({ screen: 'settings-screen' }), page(), 'Escape')).toBe('back');
    expect(soundOfChange(page({ screen: 'result-screen' }), page(), 'Enter')).toBe('confirm');
    expect(soundOfChange(page(), page({ screen: 'play-screen', marks: '' }), 'Enter')).toBe('start');
    expect(soundOfChange(page({ screen: 'result-screen' }), page({ screen: 'play-screen', marks: '' }), 'KeyR')).toBe('start');
  });

  it('a play’s pause menu is a menu: its buttons tick, it closes as a sheet does, and the play left from it is gone back from', () => {
    const paused = page({ screen: 'play-screen', layers: 1, focus: 11, marks: '' });
    expect(soundOfChange(paused, page({ screen: 'play-screen', layers: 1, focus: 12, marks: '' }), 'ArrowDown')).toBe('move');
    expect(soundOfChange(paused, page({ screen: 'play-screen', layers: 0, focus: 0, marks: '' }), 'Escape')).toBe('back');
    // left by Q, by Enter on its button or by a click: back, whichever
    for (const key of ['q', 'Enter', null]) expect(soundOfChange(paused, page(), key)).toBe('back');
    expect(soundOfChange(paused, page({ screen: 'result-screen' }), 'q')).toBe('back');
  });
});

describe('the sounds themselves', () => {
  const names = Object.keys(UI_SOUNDS) as UiSound[];

  it('every sound is short and quiet: its notes start within a fifth of a second, each under full level', () => {
    for (const name of names) {
      const notes = UI_SOUNDS[name];
      expect(notes.length).toBeGreaterThan(0);
      for (const n of notes) {
        expect(n.at).toBeGreaterThanOrEqual(0);
        expect(n.at).toBeLessThanOrEqual(200);
        expect(n.level).toBeGreaterThan(0);
        expect(n.level).toBeLessThanOrEqual(0.6);
        expect(n.decay).toBeLessThanOrEqual(0.15);
        expect(n.hz).toBeGreaterThan(400);
        expect(n.hz).toBeLessThan(2000);
      }
    }
    // the ticks are one note; the others say which way by their notes: up for in, down for out
    for (const tick of ['move', 'up', 'down'] as const) expect(UI_SOUNDS[tick]).toHaveLength(1);
    expect(UI_SOUNDS.up[0].hz).toBeGreaterThan(UI_SOUNDS.move[0].hz);
    expect(UI_SOUNDS.down[0].hz).toBeLessThan(UI_SOUNDS.move[0].hz);
    const rises = (s: UiSound) => UI_SOUNDS[s].every((n, i, all) => i === 0 || n.hz > all[i - 1].hz);
    expect(rises('confirm')).toBe(true);
    expect(rises('open')).toBe(true);
    expect(rises('start')).toBe(true);
    expect(UI_SOUNDS.back[1].hz).toBeLessThan(UI_SOUNDS.back[0].hz);
  });

  it('a sound is laid on the audio as its notes: each note and its octave, started on time and stopped once it has died', () => {
    const made: { hz: number; start: number; stop: number; peak: number }[] = [];
    const ctx = {
      createOscillator: () => {
        const o = { type: 'sine', frequency: { value: 0 }, start: 0, stop: 0, peak: 0 };
        made.push(o as unknown as (typeof made)[number]);
        return {
          set type(_: string) {},
          frequency: {
            set value(v: number) {
              (o as unknown as { hz: number }).hz = v;
            },
          },
          connect: (g: { peak: () => number }) => {
            Object.defineProperty(o, 'peak', { get: () => g.peak() });
          },
          start: (t: number) => ((o as unknown as { start: number }).start = t),
          stop: (t: number) => ((o as unknown as { stop: number }).stop = t),
        };
      },
      createGain: () => {
        let peak = 0;
        return {
          gain: {
            setValueAtTime: () => undefined,
            linearRampToValueAtTime: (v: number) => (peak = Math.max(peak, v)),
            setTargetAtTime: () => undefined,
          },
          connect: () => undefined,
          peak: () => peak,
        };
      },
    } as unknown as BaseAudioContext;
    const end = scheduleUiSound(ctx, {} as AudioNode, 'confirm', 10);
    const notes = UI_SOUNDS.confirm;
    expect(made).toHaveLength(2 * notes.length);
    notes.forEach((n, i) => {
      const [main, octave] = [made[2 * i], made[2 * i + 1]];
      expect(main.hz).toBeCloseTo(n.hz, 6);
      expect(octave.hz).toBeCloseTo(2 * n.hz, 6);
      expect(main.start).toBeCloseTo(10 + n.at / 1000, 9);
      expect(main.stop).toBeGreaterThan(main.start + 5 * n.decay);
      expect(main.peak).toBeCloseTo(n.level, 9);
      expect(octave.peak).toBeLessThan(0.3 * n.level);
    });
    expect(end).toBeCloseTo(Math.max(...made.map((m) => m.stop)), 9);
    // bent: the same notes, higher
    made.length = 0;
    scheduleUiSound(ctx, {} as AudioNode, 'move', 0, 1.025);
    expect(made[0].hz).toBeCloseTo(UI_SOUNDS.move[0].hz * 1.025, 6);
  });
});
