import { describe, expect, it } from 'vitest';
import {
  LASER_PATTERNS,
  SPOTLIGHT_MOODS,
  STAGE_ARCHITECTURES,
  STAGE_MOODS,
  STAGE_SCRIPT_VERSION,
  fallbackStageScript,
  lightFromCover,
  restStageDirective,
  sampleStageScript,
  sanitizeStageScript,
} from './aiDirector';

const sampleChart = {
  timing: { offsetMs: 0, tempoMap: [{ beat: 0, bpm: 175 }], meter: [{ measure: 0, beatsPerMeasure: 4 }] },
  sections: [
    { startBeat: 0, endBeat: 16, label: 'intro', group: 'A', energy: 0.2 },
    { startBeat: 16, endBeat: 32, label: 'pre-chorus', group: 'B', energy: 0.7 },
    { startBeat: 32, endBeat: 64, label: 'drop', group: 'C', energy: 1.0 },
    { startBeat: 64, endBeat: 80, label: 'outro', group: 'D', energy: 0.2 },
  ],
};

describe('Phase 3 AI Stage Director schema, offline fallback & WCAG safety sanitization', () => {
  it('builds a deterministic offline StageScript tailored to tempo and section structure', () => {
    const a = fallbackStageScript('song-abc', sampleChart);
    const b = fallbackStageScript('song-abc', sampleChart);
    expect(a).toEqual(b);
    expect(a.version).toBe(STAGE_SCRIPT_VERSION);
    expect(a.source).toBe('fallback');
    expect(STAGE_MOODS).toContain(a.mood);
    expect(STAGE_ARCHITECTURES).toContain(a.architecture);
    expect(LASER_PATTERNS).toContain(a.laserPattern);
    expect(a.sections.length).toBe(4);

    // Drop section has higher laser & warp intensity than intro/outro
    const intro = a.sections[0];
    const drop = a.sections[2];
    expect(drop.laserIntensity).toBeGreaterThan(intro.laserIntensity);
    expect(drop.warpIntensity).toBeGreaterThan(intro.warpIntensity);
    expect(drop.spotlightMood).toBe('rave');
  });

  it('sanitizes and WCAG-clamps untrusted or adversarial AI JSON without throwing', () => {
    const fb = fallbackStageScript('song-xyz', sampleChart);
    const bad = {
      source: 'gemini',
      model: 'gemini-2.5-flash',
      mood: 'NOT_A_MOOD',
      architecture: 'INVALID',
      laserPattern: 123,
      palette: { primary: 'rgb(255,0,0)', secondary: '#FF00AA', accent: '#12345' },
      gateDensity: 99,
      warpBias: -5,
      eqSensitivity: Number.NaN,
      sections: [
        { startBeat: 40, endBeat: 10, label: 'reversed', laserIntensity: 5 }, // invalid range -> dropped
        {
          startBeat: 0,
          endBeat: 32,
          label: 'climax',
          laserIntensity: 5.0,
          gateSpeed: 20.0,
          warpIntensity: -2.0,
          spotlightMood: 'strobe-illegal',
          hueShift: 400,
        },
      ],
    };

    const clean = sanitizeStageScript(bad, fb);
    expect(clean.source).toBe('gemini');
    expect(clean.mood).toBe(fb.mood);
    expect(clean.architecture).toBe(fb.architecture);
    expect(clean.laserPattern).toBe(fb.laserPattern);
    expect(clean.palette.primary).toBe(fb.palette.primary);
    expect(clean.palette.secondary).toBe('#ff00aa');
    expect(clean.palette.accent).toBe(fb.palette.accent);
    expect(clean.gateDensity).toBeLessThanOrEqual(1.0);
    expect(clean.warpBias).toBe(0);
    expect(clean.eqSensitivity).toBeGreaterThanOrEqual(0.4);
    expect(clean.sections.length).toBe(1);
    expect(clean.sections[0].laserIntensity).toBe(1);
    expect(clean.sections[0].gateSpeed).toBe(1.8);
    expect(clean.sections[0].warpIntensity).toBe(0);
    expect(SPOTLIGHT_MOODS).toContain(clean.sections[0].spotlightMood);
    expect(clean.sections[0].hueShift).toBe(60);

    expect(sanitizeStageScript(null, fb)).toEqual(fb);

    // WCAG 2.3.1 saturated-red guard neutralizes pure/saturated red (#ff0000 / #ee1010) to R/(R+G+B) < 0.75
    const redClean = sanitizeStageScript({ palette: { primary: '#ff0000', secondary: '#ee1010', accent: '#37e2ff' } }, fb);
    for (const hex of [redClean.palette.primary, redClean.palette.secondary]) {
      const r = Number.parseInt(hex.slice(1, 3), 16);
      const g = Number.parseInt(hex.slice(3, 5), 16);
      const b = Number.parseInt(hex.slice(5, 7), 16);
      expect(r / (r + g + b)).toBeLessThan(0.75);
    }
    expect(redClean.palette.accent).toBe('#37e2ff');
  });

  it('samples per-beat lighting directives zero-alloc into the output object', () => {
    const script = fallbackStageScript('song-abc', sampleChart);
    const out = restStageDirective();

    const introRef = sampleStageScript(script, 4, 'intro', out);
    expect(introRef).toBe(out);
    const introLaser = out.laserIntensity;
    expect(introLaser).toBeLessThanOrEqual(0.32);

    sampleStageScript(script, 24, 'build', out);
    expect(out.spotlightMood).toBe('converge');
    expect(out.warpIntensity).toBeGreaterThan(0.4);

    sampleStageScript(script, 40, 'peak', out);
    expect(out.spotlightMood).toBe('rave');
    expect(out.laserIntensity).toBeGreaterThanOrEqual(0.78);
    expect(out.laserIntensity).toBeGreaterThan(introLaser);
  });

  it('takes the light’s colours from the cover and nothing else, with no turn of its own', () => {
    const script = fallbackStageScript('song-abc', sampleChart);
    const out = sampleStageScript(script, 40, 'peak', restStageDirective());
    out.hueShift = 12;
    const before = { ...out };
    expect(lightFromCover(out, { primary: 0xff7a1a, secondary: 0xffa01a, accent: 0x3ce0d8 })).toBe(out);
    expect(out).toEqual({ ...before, primaryHex: 0xff7a1a, secondaryHex: 0xffa01a, accentHex: 0x3ce0d8, hueShift: 0 });
  });
});
