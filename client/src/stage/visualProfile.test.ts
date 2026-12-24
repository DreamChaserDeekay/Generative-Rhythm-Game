import { describe, expect, it } from 'vitest';
import { planShow, themeOf } from './show';
import { structureOf } from './structure';
import { TempoMap } from '../engine/tempo';
import { classifyVisualProfileFromTag, fallbackVisualProfile, VISUAL_PROFILE_SPECS } from './visualProfile';

function sampleStructure(bpm = 135) {
  const timing = { offsetMs: 0, tempoMap: [{ beat: 0, bpm }], meter: [{ measure: 0, beatsPerMeasure: 4 }] };
  const tempo = new TempoMap(timing);
  const notes = [];
  for (let b = 0; b < 64; b++) {
    notes.push({ id: `n${b}`, lane: b % 4, t: tempo.beatToMs(b), kind: 'tap' as const });
  }
  const sections = [
    { startBeat: 0, endBeat: 16, label: 'intro', group: 'A', energy: 0.2 },
    { startBeat: 16, endBeat: 32, label: 'verse', group: 'B', energy: 0.55 },
    { startBeat: 32, endBeat: 40, label: 'pre-chorus', group: 'C', energy: 0.78 },
    { startBeat: 40, endBeat: 64, label: 'chorus', group: 'D', energy: 1.0 },
  ];
  const lanes = Array.from({ length: 4 }, () => ({ kind: 'key' as const }));
  return structureOf({ notes, lanes, timing, sections, durationMs: tempo.beatToMs(64) });
}

describe('Genre-adaptive visual profile classification & show direction', () => {
  it('classifies genre tags accurately including Korean tags and classic-rock disambiguation', () => {
    expect(classifyVisualProfileFromTag('Classical')).toBe('classical');
    expect(classifyVisualProfileFromTag('Solo Piano')).toBe('classical');
    expect(classifyVisualProfileFromTag('Acoustic')).toBe('classical');
    expect(classifyVisualProfileFromTag('어쿠스틱')).toBe('classical');
    expect(classifyVisualProfileFromTag('클래식 / 피아노')).toBe('classical');
    expect(classifyVisualProfileFromTag('Classic Rock')).toBe('melodic_pop');
    expect(classifyVisualProfileFromTag('Jazz Fusion')).toBe('jazz_lounge');
    expect(classifyVisualProfileFromTag('Lo-Fi Chill')).toBe('jazz_lounge');
    expect(classifyVisualProfileFromTag('J-Pop / Anime')).toBe('melodic_pop');
    expect(classifyVisualProfileFromTag('UK Hardcore')).toBe('electronic_cyber');
    expect(classifyVisualProfileFromTag('Psytrance / EDM')).toBe('electronic_cyber');
    expect(['가요', '성인가요', '랩/힙합', '인디/락', '트로트'].map(classifyVisualProfileFromTag)).toEqual(Array(5).fill('melodic_pop'));
    expect(['댄스', '가요 / 댄스', '하우스', '게임음악'].map(classifyVisualProfileFromTag)).toEqual(Array(4).fill('electronic_cyber'));
    expect(['알앤비/소울', '포크', '뉴에이지'].map(classifyVisualProfileFromTag)).toEqual(Array(3).fill('jazz_lounge'));
    expect(['트랩', '펑크'].map(classifyVisualProfileFromTag)).toEqual([null, null]);
    // Word-boundary guard: 'trap' must not match 'rap', 'ghost' must not match 'ost'
    expect(classifyVisualProfileFromTag('Trap')).toBeNull();
    expect(classifyVisualProfileFromTag('Ghost')).toBeNull();
    expect(classifyVisualProfileFromTag('')).toBeNull();
  });

  it('falls back deterministically from server preset -> genre tag -> BPM', () => {
    expect(fallbackVisualProfile('classical', 'EDM', 175)).toBe('classical');
    expect(fallbackVisualProfile('', 'Jazz', 140)).toBe('jazz_lounge');
    expect(fallbackVisualProfile('', '', 78)).toBe('classical');
    expect(fallbackVisualProfile('', '', 104)).toBe('jazz_lounge');
    expect(fallbackVisualProfile('', '', 126)).toBe('melodic_pop');
    expect(fallbackVisualProfile('', '', 160)).toBe('electronic_cyber');
  });

  it('keeps classical shows strictly on serene drift with zero spins/inverts/shakes/chroma and gentler camera', () => {
    const s = sampleStructure(140);
    for (let seed = 0; seed < 12; seed++) {
      const theme = themeOf(seed, 'classical');
      expect(Object.values(theme.backdrops).every((sc) => sc === 'drift')).toBe(true);
    }
    const classical = planShow(s, { level: 'high', seed: 7, visualProfile: 'classical' });
    const electronic = planShow(s, { level: 'high', seed: 7, visualProfile: 'electronic_cyber' });

    expect(classical.backdrops.every((c) => c.scene === 'drift')).toBe(true);
    expect(classical.hits.some((h) => h.kind === 'spin' || h.kind === 'invert' || h.kind === 'shake' || h.kind === 'chroma')).toBe(false);
    expect(classical.held.roll).toBeLessThan(electronic.held.roll * 0.45);
    expect(classical.held.zoom).toBeLessThan(electronic.held.zoom * 0.45);
  });

  it('alternates only electronic peaks and keeps pop edits on the peaks', () => {
    for (let seed = 0; seed < 12; seed++) {
      expect(themeOf(seed, 'electronic_cyber').backdrops).toMatchObject({
        groove: 'prism', build: 'kaleido', peak: 'tunnel',
      });
      expect(themeOf(seed, 'electronic_cyber').alternatePeak).toBe('kaleido');
      expect(themeOf(seed, 'melodic_pop').alternatePeak).toBeUndefined();
      expect(themeOf(seed, 'melodic_pop').backdrops).toMatchObject({
        groove: 'prism', build: 'prism', peak: 'kaleido',
      });
    }
    expect(planShow(sampleStructure(), { level: 'high', seed: 2, visualProfile: 'classical' }).shots).toEqual([]);
  });

  it('keeps jazz_lounge on drift/prism (never tunnel or kaleido) with zero spins/inverts/shakes', () => {
    const s = sampleStructure(108);
    for (let seed = 0; seed < 12; seed++) {
      const theme = themeOf(seed, 'jazz_lounge');
      for (const sc of Object.values(theme.backdrops)) {
        expect(['drift', 'prism']).toContain(sc);
      }
    }
    const jazz = planShow(s, { level: 'high', seed: 9, visualProfile: 'jazz_lounge' });
    expect(jazz.theme.backdrops).toMatchObject({ groove: 'prism', peak: 'prism' });
    expect(jazz.shots.every((q) => !q.whip && q.transMs >= 450 && q.grade <= 0.325)).toBe(true);
    expect(jazz.hits.some((h) => h.kind === 'spin' || h.kind === 'invert' || h.kind === 'shake')).toBe(false);
    expect(VISUAL_PROFILE_SPECS.jazz_lounge.shaderIndex).toBe(1);
  });
});
