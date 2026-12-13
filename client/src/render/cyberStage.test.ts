import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  CYBER_EQ_BANDS,
  CYBER_RAIL_EQ_FRAGMENT,
  CYBER_SLIPSTREAM_FRAGMENT,
  CYBER_SLIPSTREAM_VERTEX,
  CYBER_UNDERGLOW_FRAGMENT,
  CYBER_WARP_FRAGMENT,
  CYBER_WARP_VERTEX,
  CyberStage3D,
  SLIPSTREAM_PARTICLE_COUNT,
  WARP_BEAM_COUNT,
} from './cyberStage';
import type { VfxTextureSet } from './vfxTextures';
import { restState } from '../stage/sample';

function dummyTextures(): VfxTextureSet {
  const t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  return { noise: t, flow: t, ring: t, flare: t, onContextRestored: () => {}, dispose: () => t.dispose() };
}

describe('Outer-track 3D velocity cyber stage (Option B rail EQ + gear slipstream + peripheral warp)', () => {
  it('provisions rail-hugging 3-band EQ, 280 gear-flank slipstream particles, and 144 peripheral warp beams', () => {
    expect(CYBER_EQ_BANDS).toBe(3);
    expect(SLIPSTREAM_PARTICLE_COUNT).toBeGreaterThanOrEqual(240);
    expect(WARP_BEAM_COUNT).toBeGreaterThanOrEqual(120);
  });

  it('omits inline #version 300 es across all shaders and supports dual-pass sRGB/linear HDR output', () => {
    const allShaders = [
      CYBER_RAIL_EQ_FRAGMENT,
      CYBER_SLIPSTREAM_VERTEX,
      CYBER_SLIPSTREAM_FRAGMENT,
      CYBER_WARP_VERTEX,
      CYBER_WARP_FRAGMENT,
      CYBER_UNDERGLOW_FRAGMENT,
    ];
    for (const src of allShaders) {
      expect(src).not.toContain('#version');
    }
    for (const frag of [
      CYBER_RAIL_EQ_FRAGMENT,
      CYBER_SLIPSTREAM_FRAGMENT,
      CYBER_WARP_FRAGMENT,
      CYBER_UNDERGLOW_FRAGMENT,
    ]) {
      expect(frag).toContain('out vec4 outColor;');
      expect(frag).toContain('uOutputSrgb');
      expect(frag).toContain('linearToSrgb');
    }
    // Rail underglow & Option B rail EQ bars strictly keep glow outside the track rail boundary
    expect(CYBER_UNDERGLOW_FRAGMENT).toContain('smoothstep(0.0, 0.14, outward)');
    expect(CYBER_RAIL_EQ_FRAGMENT).toContain('smoothstep(0.0, 0.06, outward)');
    // Instanced gear slipstream & peripheral warp beams use corridor anchors & Z-scrolling
    expect(CYBER_SLIPSTREAM_VERTEX).toContain('in vec3 aAnchor;');
    expect(CYBER_SLIPSTREAM_VERTEX).toContain('uScroll');
    expect(CYBER_WARP_VERTEX).toContain('in vec3 aAnchor;');
    expect(CYBER_WARP_VERTEX).toContain('uScroll');
  });

  it('retires neon tunnel gates, single-point spotlights/lasers, floating EQ pillars, and legacy 2D speedlines', () => {
    const stageSrc = readFileSync(resolve(__dirname, 'cyberStage.ts'), 'utf8');
    expect(stageSrc).not.toContain('CYBER_GATE_');
    expect(stageSrc).not.toContain('CYBER_SPOTLIGHT_');
    expect(stageSrc).not.toContain('CYBER_LASER_');
    expect(stageSrc).not.toContain('CYBER_EQ_PAIRS');

    const layersSrc = readFileSync(resolve(__dirname, '..', 'stage', 'layers.ts'), 'utf8');
    expect(layersSrc).not.toContain('stage-layer stage-lines');
    expect(layersSrc).not.toContain("createElement('canvas')");
    expect(layersSrc).not.toContain('paintLines');
  });

  it('completely hides all 3D stage groups (0 draw calls) when stage is null OR arenaEnabled is false', () => {
    const scene = new THREE.Scene();
    const bloom = new THREE.Scene();
    const tex = dummyTextures();
    const stage = new CyberStage3D(scene, bloom, tex, {
      trackWidth: 4,
      trackLength: 24,
      railOuter: 0.4,
      reducedFlash: false,
      still: false,
    });
    const activeState = { ...restState(), glow: 0.6, speed: 1.4 };

    stage.update(activeState, null, null, 1000, true, true, 1.0, 'high', 0, true, 1.2);
    expect(stage.stats.active).toBe(true);
    expect(stage.stats.eqBandCount).toBe(CYBER_EQ_BANDS * 2);
    expect(stage.stats.slipstreamIntensity).toBeGreaterThan(0.1);
    expect(stage.stats.warpIntensity).toBeGreaterThan(0.1);

    // Turning off arenaEnabled (stageBackdrop === false) hides stage even when StageState is non-null
    stage.update(activeState, null, null, 1016, true, true, 1.0, 'high', 2, false, 1.2);
    expect(stage.stats.active).toBe(false);
    expect(stage.stats.slipstreamIntensity).toBe(0);
    expect(stage.stats.warpIntensity).toBe(0);
    expect(scene.children.every((c) => !c.visible)).toBe(true);
    expect(bloom.children.every((c) => !c.visible)).toBe(true);

    // Turning off stage (stageFx === 'off') also hides stage completely
    stage.update(null, null, null, 1032, true, true, 1.0, 'high', 0, true, 1.2);
    expect(stage.stats.active).toBe(false);
    expect(scene.children.every((c) => !c.visible)).toBe(true);

    stage.dispose();
    tex.dispose();
  });
});
