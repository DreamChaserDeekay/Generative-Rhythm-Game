import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CHORD_WINDOW_MS,
  ChordTracker,
  FLARE_FRAGMENT,
  GRADE_VFX_PROFILES,
  INSTRUMENT_VFX_MODS,
  MISS_COLOR,
  PILLAR_FRAGMENT,
  SHOCKWAVE_FRAGMENT,
  chordShare,
  classifyHitGrade,
  resolveInstrumentVoice,
} from './hitVfx';
import { JUDGE_RIPPLE_FRAGMENT, RIPPLE_DURATION_SEC, RIPPLE_SLOTS, RIPPLE_SPEED_WIDTHS_PER_SEC } from './judgeRippleFx';
import { KEY_BEAM_FRAGMENT, KEY_BEAM_VERTEX } from './keyBeamFx';
import { SPARK_CAPACITY, SPARK_FRAGMENT, SPARK_VERTEX } from './sparkField';

describe('Phase 2 judgement-grade visual classification & tier hierarchy', () => {
  it('classifies DJMAX/ruleset percent + break outcomes into max100 / max90 / good / miss', () => {
    expect(classifyHitGrade(100, false)).toBe('max100');
    expect(classifyHitGrade(105, false)).toBe('max100');
    expect(classifyHitGrade(90, false)).toBe('max90');
    expect(classifyHitGrade(80, false)).toBe('max90');
    expect(classifyHitGrade(70, false)).toBe('good');
    expect(classifyHitGrade(50, false)).toBe('good');
    expect(classifyHitGrade(10, false)).toBe('good');
    expect(classifyHitGrade(0, false)).toBe('miss');
    expect(classifyHitGrade(100, true)).toBe('miss');
    expect(classifyHitGrade(50, true)).toBe('miss');
  });

  it('orders hit VFX energy monotonically (MAX 100% > MAX 90% > GOOD) and gives MISS crimson downward shards', () => {
    const { max100, max90, good, miss } = GRADE_VFX_PROFILES;

    // Shockwave scale & intensity
    expect(max100.shockRadius).toBeGreaterThan(max90.shockRadius);
    expect(max90.shockRadius).toBeGreaterThan(good.shockRadius);
    expect(max100.shockGain).toBeGreaterThan(max90.shockGain);
    expect(max90.shockGain).toBeGreaterThan(good.shockGain);

    // 3D vertical light pillar: MAX tiers only (keeps GOOD crisp & distinct)
    expect(max100.pillarHeight).toBeGreaterThan(max90.pillarHeight);
    expect(max100.pillarGain).toBeGreaterThan(max90.pillarGain);
    expect(max90.pillarGain).toBeGreaterThan(0);
    expect(good.pillarGain).toBe(0);
    expect(miss.pillarGain).toBe(0);

    // Horizontal anamorphic optical lens flare: MAX tiers only
    expect(max100.flareWidth).toBeGreaterThan(max90.flareWidth);
    expect(max100.flareGain).toBeGreaterThan(max90.flareGain);
    expect(max90.flareGain).toBeGreaterThan(0);
    expect(good.flareGain).toBe(0);
    expect(miss.flareGain).toBe(0);

    // 3D velocity-stretched spark count & upward launch vs MISS downward shards
    expect(max100.sparkCount).toBeGreaterThan(max90.sparkCount);
    expect(max90.sparkCount).toBeGreaterThan(good.sparkCount);
    expect(good.sparkCount).toBeGreaterThan(0);
    expect(max100.sparkUpBias).toBeGreaterThan(0);
    expect(miss.sparkUpBias).toBeLessThan(0);
    expect(miss.sparkCount).toBeGreaterThan(0);

    // Judge-line plasma ripple hierarchy
    expect(max100.rippleStrength).toBeGreaterThan(max90.rippleStrength);
    expect(max90.rippleStrength).toBeGreaterThan(good.rippleStrength);
    expect(good.rippleStrength).toBeGreaterThan(0);

    // MISS warning color is distinctly crimson (high R, low G/B)
    const r = (MISS_COLOR >> 16) & 0xff;
    const g = (MISS_COLOR >> 8) & 0xff;
    const b = MISS_COLOR & 0xff;
    expect(r).toBeGreaterThan(220);
    expect(r).toBeGreaterThan(g * 4);
    expect(r).toBeGreaterThan(b * 2);
  });
});

describe('the light of hits struck together', () => {
  it('is each a little less than one alone, and together more', () => {
    expect(chordShare(1)).toBe(1);
    for (let n = 1; n < 8; n++) {
      expect(chordShare(n + 1)).toBeLessThan(chordShare(n));
      expect((n + 1) * chordShare(n + 1)).toBeGreaterThan(n * chordShare(n));
    }
    // four at once: none of them so faint that its lane goes unseen
    expect(chordShare(4)).toBeGreaterThan(0.5);
  });

  it('burns hotter the better the judgement; a miss never does', () => {
    const { max100, max90, good, miss } = GRADE_VFX_PROFILES;
    expect(max100.heat).toBe(1);
    expect(max90.heat).toBeLessThan(max100.heat);
    expect(good.heat).toBeLessThan(max90.heat);
    expect(good.heat).toBeGreaterThan(0);
    expect(miss.heat).toBe(0);
    for (const fragment of [SHOCKWAVE_FRAGMENT, PILLAR_FRAGMENT, FLARE_FRAGMENT]) expect(fragment).toContain('hitHeat(uProgress)');
  });
});

describe('ChordTracker simultaneous chord detection', () => {
  it('groups distinct lanes within CHORD_WINDOW_MS and computes exact span & centerX', () => {
    const tracker = new ChordTracker();
    const s1 = tracker.record(0, -1.5, 1000);
    expect(s1).toEqual({ count: 1, minX: -1.5, maxX: -1.5, centerX: -1.5, span: 0 });

    const s2 = tracker.record(3, 1.5, 1000 + CHORD_WINDOW_MS - 4);
    expect(s2.count).toBe(2);
    expect(s2.minX).toBe(-1.5);
    expect(s2.maxX).toBe(1.5);
    expect(s2.centerX).toBeCloseTo(0, 6);
    expect(s2.span).toBeCloseTo(3.0, 6);

    const s3 = tracker.record(1, -0.5, 1000 + CHORD_WINDOW_MS - 2);
    expect(s3.count).toBe(3);
    expect(s3.span).toBeCloseTo(3.0, 6);
  });

  it('deduplicates repeated hits on the same lane and expires hits outside CHORD_WINDOW_MS', () => {
    const tracker = new ChordTracker();
    tracker.record(2, 0.5, 500);
    const sameLane = tracker.record(2, 0.5, 505);
    expect(sameLane.count).toBe(1);

    // Advance beyond chord window
    const later = tracker.record(0, -1.5, 505 + CHORD_WINDOW_MS + 10);
    expect(later.count).toBe(1);
    expect(later.minX).toBe(-1.5);
    expect(later.maxX).toBe(-1.5);

    // Reset clears rolling history
    tracker.reset();
    const afterReset = tracker.record(1, -0.5, 505 + CHORD_WINDOW_MS + 12);
    expect(afterReset.count).toBe(1);
  });
});

describe('Phase 2 GPU pool capacities & GLSL 300 es shader invariants', () => {
  it('allocates >= 1,024 instanced GPU spark slots and 12 concurrent judge-line ripple waves', () => {
    expect(SPARK_CAPACITY).toBeGreaterThanOrEqual(1024);
    expect(RIPPLE_SLOTS).toBe(12);
    expect(RIPPLE_DURATION_SEC).toBeGreaterThan(0.2);
    expect(RIPPLE_SPEED_WIDTHS_PER_SEC).toBeGreaterThan(1.0);
  });

  it('omits inline #version 300 es (Three.js GLSL3 prepends it) and uses valid GLSL3 IO & clip uniforms', () => {
    const allShaders = [
      SPARK_VERTEX,
      SPARK_FRAGMENT,
      SHOCKWAVE_FRAGMENT,
      PILLAR_FRAGMENT,
      FLARE_FRAGMENT,
      KEY_BEAM_VERTEX,
      KEY_BEAM_FRAGMENT,
      JUDGE_RIPPLE_FRAGMENT,
    ];
    for (const src of allShaders) {
      expect(src).not.toContain('#version');
    }

    for (const frag of [
      SPARK_FRAGMENT,
      SHOCKWAVE_FRAGMENT,
      PILLAR_FRAGMENT,
      FLARE_FRAGMENT,
      KEY_BEAM_FRAGMENT,
      JUDGE_RIPPLE_FRAGMENT,
    ]) {
      expect(frag).toContain('out vec4 outColor;');
    }

    // Spark vertex performs GPU ballistic drag + gravity & screen-space velocity stretch (layered under covers via renderOrder)
    expect(SPARK_VERTEX).toContain('in vec3 aOrigin;');
    expect(SPARK_VERTEX).toContain('in vec3 aVel;');
    expect(SPARK_VERTEX).toContain('exp(-k * age)');
    expect(SPARK_VERTEX).toContain('uAspect');

    // Pillar uses Fresnel hollow-tube shading so center stays translucent for falling notes
    expect(PILLAR_FRAGMENT).toContain('fresnel');
    expect(PILLAR_FRAGMENT).toContain('uFlowTex');

    // Key beam uses flowmap caustics + enforces SUDDEN+ / HIDDEN+ world-Z clip planes
    expect(KEY_BEAM_VERTEX).toContain('out float vWorldZ;');
    expect(KEY_BEAM_FRAGMENT).toContain('uClipFarZ');
    expect(KEY_BEAM_FRAGMENT).toContain('uClipNearZ');
    expect(KEY_BEAM_FRAGMENT).toContain('uFlowTex');

    // Judge ripple renders static additive traveling waves without displacing geometry
    expect(JUDGE_RIPPLE_FRAGMENT).toContain(`uRipples[${RIPPLE_SLOTS}]`);
    expect(JUDGE_RIPPLE_FRAGMENT).toContain('float front = age *');
    expect(JUDGE_RIPPLE_FRAGMENT).toContain('originFlash');
  });
});

describe('Phase 2 VFX texture atlas assets & Gemini pipeline hygiene', () => {
  const repoRoot = resolve(__dirname, '..', '..', '..');
  const vfxDir = resolve(repoRoot, 'client', 'public', 'vfx');

  it('provides built 1K WebP VFX textures and manifest in client/public/vfx/', () => {
    const manifestPath = resolve(vfxDir, 'manifest.json');
    expect(existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<
      string,
      { file: string; width: number; height: number }
    >;
    for (const key of ['vfx_noise', 'vfx_flow', 'vfx_ring', 'vfx_flare']) {
      const entry = manifest[key];
      expect(entry, key).toBeDefined();
      expect(entry.width).toBeGreaterThanOrEqual(1024);
      expect(existsSync(resolve(vfxDir, entry.file)), entry.file).toBe(true);
    }
  });

  it('resolves runtime VFX texture URLs via import.meta.env.BASE_URL (no hardcoded root path)', () => {
    const src = readFileSync(resolve(repoRoot, 'client', 'src', 'render', 'vfxTextures.ts'), 'utf8');
    expect(src).toContain('BASE_URL');
    expect(src).not.toMatch(/const VFX_BASE = ['"]\/vfx['"]/);
  });

  it('keeps scripts/assets/make_vfx_textures.py free of hardcoded GCP project numbers', () => {
    const scriptPath = resolve(repoRoot, 'scripts', 'assets', 'make_vfx_textures.py');
    expect(existsSync(scriptPath)).toBe(true);
    const src = readFileSync(scriptPath, 'utf8');
    expect(src).toContain('GOOGLE_API_KEY');
    expect(src).toContain('GEMINI_API_KEY');
    expect(src).toContain('GOOGLE_CLOUD_PROJECT');
    // No 10-12 digit hardcoded numeric project ID
    expect(src).not.toMatch(/projects\/\d{8,}/);
  });
});

describe('Phase 3 instrument-specific hit VFX differentiation', () => {
  it('resolves separated stems + genre material into 6 distinct instrument voices plus default fallback', () => {
    expect(resolveInstrumentVoice(undefined, 'circuit')).toBe('default');
    expect(resolveInstrumentVoice('drums', 'circuit')).toBe('drums');
    expect(resolveInstrumentVoice('bass', 'metal')).toBe('bass');
    expect(resolveInstrumentVoice('vocals', 'silk')).toBe('vocals');
    expect(resolveInstrumentVoice('other', 'water')).toBe('piano');
    expect(resolveInstrumentVoice('other', 'brass')).toBe('piano');
    expect(resolveInstrumentVoice('other', 'metal')).toBe('guitar');
    expect(resolveInstrumentVoice('other', 'circuit')).toBe('synth');
  });

  it('keeps default profile exact 1.0x and bounds all 6 instrument mods within readability energy budgets', () => {
    const def = INSTRUMENT_VFX_MODS.default;
    expect(def.shaderMode).toBe(0);
    expect(def.shockGainMul).toBe(1);
    expect(def.accentMix).toBe(0);

    const modes = new Set<number>();
    for (const voice of ['drums', 'bass', 'piano', 'guitar', 'synth', 'vocals'] as const) {
      const m = INSTRUMENT_VFX_MODS[voice];
      modes.add(m.shaderMode);
      expect(m.shockGainMul).toBeLessThanOrEqual(1.0);
      expect(m.pillarHeightMul).toBeLessThanOrEqual(1.04);
      expect(m.accentMix).toBeLessThanOrEqual(0.25);
    }
    expect(modes.size).toBe(6);
    expect(INSTRUMENT_VFX_MODS.drums.sparkSpeedMul).toBeGreaterThan(INSTRUMENT_VFX_MODS.piano.sparkSpeedMul);
    expect(INSTRUMENT_VFX_MODS.bass.shockRadiusMul).toBeGreaterThan(INSTRUMENT_VFX_MODS.drums.shockRadiusMul);
    expect(SHOCKWAVE_FRAGMENT).toContain('uniform float uInstMode;');
  });
});
