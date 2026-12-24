import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  CINEMATIC_EMBER_COUNT,
  CINEMATIC_EMBER_FRAGMENT,
  CINEMATIC_EMBER_VERTEX,
  COMBO_MILESTONES,
  CinematicFx3D,
  EMBLEM_CREST_FRAGMENT,
  FEVER_STAGE_SPECS,
  MILESTONE_PALETTE,
  MILESTONE_WING_FRAGMENT,
  SHATTER_SHARD_COUNT,
  SHATTER_SHARD_FRAGMENT,
  SHATTER_SHARD_VERTEX,
  SHOCK_HALO_FRAGMENT,
  comboMilestoneReached,
  feverTierOf,
  milestoneTierOf,
} from './cinematicFx';
import { EMBLEM_FILES, emblemUrl, type EmblemTextureSet } from './emblemTextures';
import type { VfxTextureSet } from './vfxTextures';
import { JUDGE_MOTION } from '../ui/Hud';

function redRatio(hex: number): number {
  const r = (hex >> 16) & 255;
  const g = (hex >> 8) & 255;
  const b = hex & 255;
  return r / Math.max(1, r + g + b);
}

describe('Phase 5 Cinematics: combo milestones, FEVER x2-x5 evolution, shaders & Gemini emblems', () => {
  it('detects 50/100/200/500/1000+ combo milestone boundaries cleanly without double-firing', () => {
    expect(COMBO_MILESTONES).toEqual([50, 100, 200, 500, 1000]);
    expect(comboMilestoneReached(0, 49)).toBeNull();
    expect(comboMilestoneReached(49, 50)).toBe(50);
    expect(comboMilestoneReached(50, 50)).toBeNull();
    expect(comboMilestoneReached(50, 51)).toBeNull();
    expect(comboMilestoneReached(99, 100)).toBe(100);
    expect(comboMilestoneReached(198, 201)).toBe(200);
    expect(comboMilestoneReached(499, 500)).toBe(500);
    expect(comboMilestoneReached(999, 1000)).toBe(1000);
    expect(comboMilestoneReached(1499, 1500)).toBe(1500);
    expect(comboMilestoneReached(1500, 1999)).toBeNull();
    expect(comboMilestoneReached(1999, 2000)).toBe(2000);
    // Miss/reset never triggers a milestone
    expect(comboMilestoneReached(250, 0)).toBeNull();
  });

  it('maps milestone tiers and FEVER x2..x5 stage tiers monotonically with WCAG red-safe palettes', () => {
    expect(milestoneTierOf(50)).toBe(1);
    expect(milestoneTierOf(100)).toBe(2);
    expect(milestoneTierOf(200)).toBe(3);
    expect(milestoneTierOf(500)).toBe(4);
    expect(milestoneTierOf(1000)).toBe(5);
    expect(milestoneTierOf(2500)).toBe(5);

    expect(feverTierOf(false, 5)).toBe(0);
    expect(feverTierOf(true, 2)).toBe(1);
    expect(feverTierOf(true, 3)).toBe(2);
    expect(feverTierOf(true, 4)).toBe(3);
    expect(feverTierOf(true, 5)).toBe(4);

    // Every milestone & FEVER color keeps WCAG red-flash safety (R/(R+G+B) <= 0.62)
    for (const pair of Object.values(MILESTONE_PALETTE)) {
      expect(redRatio(pair[0])).toBeLessThanOrEqual(0.62);
      expect(redRatio(pair[1])).toBeLessThanOrEqual(0.62);
    }
    let prevWarp = -1;
    let prevLift = -1;
    for (const tier of [0, 1, 2, 3, 4] as const) {
      const s = FEVER_STAGE_SPECS[tier];
      expect(redRatio(s.primaryHex)).toBeLessThanOrEqual(0.62);
      expect(redRatio(s.secondaryHex)).toBeLessThanOrEqual(0.62);
      expect(redRatio(s.accentHex)).toBeLessThanOrEqual(0.62);
      expect(s.warpBoost).toBeGreaterThan(prevWarp);
      expect(s.stageLift).toBeGreaterThan(prevLift);
      prevWarp = s.warpBoost;
      prevLift = s.stageLift;
    }
  });

  it('defines distinct compositor-only judgement motion specs for MAX 100%, MAX 90%, GOOD, and MISS', () => {
    expect(JUDGE_MOTION.max100.duration).toBeGreaterThan(JUDGE_MOTION.max90.duration);
    expect(JUDGE_MOTION.max90.duration).toBeGreaterThan(JUDGE_MOTION.good.duration);
    expect(JUDGE_MOTION.miss.keyframes.length).toBeGreaterThanOrEqual(3);
    for (const spec of Object.values(JUDGE_MOTION)) {
      for (const kf of spec.keyframes) {
        expect(typeof kf.transform).toBe('string');
      }
    }
  });

  it('enforces GLSL 300 es invariants and instanced shard/ember capacities', () => {
    expect(SHATTER_SHARD_COUNT).toBeGreaterThanOrEqual(64);
    expect(CINEMATIC_EMBER_COUNT).toBeGreaterThanOrEqual(48);

    const shaders = [
      MILESTONE_WING_FRAGMENT,
      EMBLEM_CREST_FRAGMENT,
      SHOCK_HALO_FRAGMENT,
      SHATTER_SHARD_VERTEX,
      SHATTER_SHARD_FRAGMENT,
      CINEMATIC_EMBER_VERTEX,
      CINEMATIC_EMBER_FRAGMENT,
    ];
    for (const src of shaders) {
      expect(src).not.toContain('#version');
      expect(src).toContain('precision highp float;');
    }
    expect(SHATTER_SHARD_VERTEX).toContain('uStill');
    expect(CINEMATIC_EMBER_VERTEX).toContain('uStill');
    expect(SHOCK_HALO_FRAGMENT).toContain('hollow');
    // Zero rectangular quad-boundary silhouettes on milestone wings, emblem crests, and shock halos
    expect(MILESTONE_WING_FRAGMENT).toContain('length(ell)');
    expect(MILESTONE_WING_FRAGMENT).toContain('edgeGuard');
    expect(EMBLEM_CREST_FRAGMENT).toContain('quadClip');
    expect(SHOCK_HALO_FRAGMENT).toContain('smoothstep(0.96, 0.78, r)');

    const stylesSrc = readFileSync(resolve(__dirname, '../styles.css'), 'utf8');
    const cutinBlock = stylesSrc.slice(stylesSrc.indexOf('.hud-fever-cutin {'), stylesSrc.indexOf('.hud-fever-cutin-emblem'));
    expect(cutinBlock).not.toContain('border-top:');
    expect(cutinBlock).not.toContain('border-bottom:');
    const glintBlock = stylesSrc.slice(stylesSrc.indexOf('.hud-judge-glint {'), stylesSrc.indexOf('.hud-judge-glint.on'));
    expect(glintBlock).toContain('mask-image: radial-gradient');
  });

  it('ships all 4 Gemini emblem WebP masks with valid manifest and zero hardcoded secrets in generator', () => {
    const publicDir = resolve(__dirname, '../../public/emblems');
    const manifestPath = resolve(publicDir, 'manifest.json');
    expect(existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')) as Record<string, { file: string; size: number[]; source: string }>;
    for (const [kind, file] of Object.entries(EMBLEM_FILES)) {
      expect(emblemUrl(kind as keyof typeof EMBLEM_FILES)).toContain(`/emblems/${file}`);
      expect(existsSync(resolve(publicDir, file))).toBe(true);
      const key = file.replace(/\.webp$/, '');
      expect(manifest[key]?.file).toBe(file);
      expect(manifest[key]?.size).toEqual([512, 512]);
      expect(['gemini', 'procedural']).toContain(manifest[key]?.source);
    }

    const genPath = resolve(__dirname, '../../../scripts/assets/make_emblems.py');
    expect(existsSync(genPath)).toBe(true);
    const genSrc = readFileSync(genPath, 'utf-8');
    expect(genSrc).not.toMatch(/AIza[0-9A-Za-z_-]{20,}/);
    expect(genSrc).not.toMatch(/projects\/(?!\{)[\w-]+\/locations\//);
    expect(genSrc).toContain('x-goog-api-key');
  });

  it('suppresses gameplay stage FX when stageGameplayFx=false while preserving song-end & TRACK CRASH cinematics', () => {
    const t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const vfx: VfxTextureSet = { noise: t, flow: t, ring: t, flare: t, onContextRestored: () => {}, dispose: () => {} };
    const emblems: EmblemTextureSet = { clear: t, crash: t, onContextRestored: () => {}, dispose: () => {} };
    const fx = new CinematicFx3D(
      {
        trackWidth: 4,
        trackLength: 24,
        reducedFlash: false,
        still: false,
      },
      vfx,
      emblems,
    );

    fx.triggerMilestone(200, 1000);
    fx.triggerFeverShock(4, 1000);
    // Gameplay stage FX disabled (스테이지 연출 끔): milestone, FEVER shock, and intro are all hidden
    fx.update(
      1150,
      4,
      { dark: [0, 0, 0, 0], flare: [0.8, 0.8, 0.8, 0.8], line: 0.4, crack: 0, drop: [0, 0, 0, 0] },
      null,
      true,
      1.0,
      'high',
      false,
    );
    expect(fx.stats.active).toBe(false);
    expect(fx.stats.milestoneActive).toBe(false);
    expect(fx.stats.feverShockActive).toBe(false);
    expect(fx.stats.feverTier).toBe(0);
    expect(fx.stats.introActive).toBe(false);

    // Song-end CLEAR / ALL PERFECT cinematic STILL runs when stageGameplayFx=false
    fx.update(1500, 0, undefined, { kind: 'perfect', elapsedMs: 320 }, true, 1.0, 'high', false);
    expect(fx.stats.active).toBe(true);
    expect(fx.stats.endingKind).toBe('perfect');

    // TRACK CRASH cinematic STILL runs when stageGameplayFx=false
    fx.update(1800, 0, undefined, { kind: 'crashed', elapsedMs: 280 }, true, 1.0, 'high', false);
    expect(fx.stats.active).toBe(true);
    expect(fx.stats.shatterActive).toBe(true);

    fx.dispose();
    t.dispose();
  });

  it('stands no emblem beside the track, neither in FEVER nor for a milestone, and nothing at all once their light is over', () => {
    const t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const vfx: VfxTextureSet = { noise: t, flow: t, ring: t, flare: t, onContextRestored: () => {}, dispose: () => {} };
    const emblems: EmblemTextureSet = { clear: t, crash: t, onContextRestored: () => {}, dispose: () => {} };
    const fx = new CinematicFx3D({ trackWidth: 4, trackLength: 24, reducedFlash: false, still: false }, vfx, emblems);
    /** What the frame draws, by its shader: [the wings, the emblems, the shockwave's ring], on the screen and in the bloom. */
    const drawn = () =>
      [fx.sceneGroup, fx.bloomGroup].map((group) =>
        [MILESTONE_WING_FRAGMENT, EMBLEM_CREST_FRAGMENT, SHOCK_HALO_FRAGMENT].map(
          (shader) => group.children.filter((o) => group.visible && o.visible && ((o as THREE.Mesh).material as THREE.RawShaderMaterial).fragmentShader === shader).length,
        ),
      );
    let now = 1000;
    for (const tier of [1, 2, 3, 4] as const) {
      fx.triggerFeverShock(tier, now);
      fx.update(now + 180, tier, undefined, null, true, 1.0);
      expect(drawn(), `x${tier + 1} as it starts`).toEqual([[0, 0, 1], [0, 0, 1]]);
      fx.update(now + 900, tier, undefined, null, true, 1.0);
      expect(drawn(), `x${tier + 1} as it lasts`).toEqual([[0, 0, 0], [0, 0, 0]]);
      expect([fx.stats.active, fx.stats.feverTier]).toEqual([false, tier]);
      now += 1000;
    }
    // a combo's milestone is its two waves of light, in FEVER and out of it
    for (const tier of [0, 1] as const) {
      fx.triggerMilestone(200, now);
      fx.update(now + 200, tier, undefined, null, true, 1.0);
      expect(drawn()).toEqual([[2, 0, 0], [2, 0, 0]]);
      fx.update(now + 900, tier, undefined, null, true, 1.0);
      expect(drawn()).toEqual([[0, 0, 0], [0, 0, 0]]);
      now += 1000;
    }
    // (the emblem's shader is the song's end's)
    fx.update(now + 500, 0, undefined, { kind: 'clear', elapsedMs: 500 }, true, 1.0);
    expect(drawn()).toEqual([[0, 1, 0], [0, 1, 0]]);

    fx.dispose();
    t.dispose();
  });
});
