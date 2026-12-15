import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { computeHoldVfxProfile, HoldVfxSystem } from './holdVfx';
import { ImpactMask } from './impactMask';
import type { VfxTextureSet } from './vfxTextures';

function dummyTextures(): VfxTextureSet {
  const t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  return { ring: t, flare: t, flow: t, noise: t, onContextRestored: () => {}, dispose: () => t.dispose() };
}

describe('Phase 7C 3D Hold Vortex & Helical Energy Column (holdVfx)', () => {
  it('computes safe profile for normal, FEVER, reducedFlash, still, and off modes', () => {
    const off = computeHoldVfxProfile(0, false, false, 1);
    expect(off).toEqual({ ringGain: 0, columnGain: 0, columnVisible: false, animate: false, tickScale: 0 });

    const still = computeHoldVfxProfile(1, true, false, 1);
    expect(still.columnVisible).toBe(false);
    expect(still.animate).toBe(false);
    expect(still.tickScale).toBe(0);
    expect(still.ringGain).toBeGreaterThan(0);

    const calm = computeHoldVfxProfile(1, false, true, 1);
    expect(calm.columnVisible).toBe(false);
    expect(calm.animate).toBe(false);
    expect(calm.ringGain).toBeLessThan(0.35);

    const normal = computeHoldVfxProfile(1, false, false, 0);
    const fever = computeHoldVfxProfile(1, false, false, 1);
    expect(normal.columnVisible).toBe(true);
    expect(normal.animate).toBe(true);
    expect(fever.ringGain).toBeGreaterThan(normal.ringGain);
    expect(fever.columnGain).toBeGreaterThan(normal.columnGain);
  });

  it('keeps all meshes invisible at idle and when hitEffectSize=off, activates ring+column on hold, and tracks ticks', () => {
    const scene = new THREE.Scene();
    const bloom = new THREE.Scene();
    const tex = dummyTextures();
    const sys = new HoldVfxSystem(
      scene,
      bloom,
      tex,
      [
        { lane: 0, x: -1.5, width: 1, over: false, color: 0xeaf6ff },
        { lane: 1, x: -0.5, width: 1, over: false, color: 0x4fc3ff },
      ],
      { reducedFlash: false, still: false, sizeScale: 1 },
    );

    // Idle: 0 active, all invisible
    sys.update(() => false, 0, 1.3, 1000, true, true, 1.0, 0);
    expect(sys.stats.activeHolds).toBe(0);
    expect(sys.stats.activeColumns).toBe(0);
    expect(scene.children.every((c) => !c.visible)).toBe(true);
    expect(bloom.children.every((c) => !c.visible)).toBe(true);

    // Hold Lane 1 + trigger combo tick
    sys.triggerTick(1, 1016);
    sys.update((l) => l === 1, 0, 1.3, 1032, true, true, 1.0, 0.5);
    expect(sys.stats.activeHolds).toBe(1);
    expect(sys.stats.activeColumns).toBe(1);
    expect(sys.stats.totalTicks).toBe(1);
    expect(sys.stats.lastTickLane).toBe(1);

    // Off disables immediately
    sys.setSizeScale(0);
    sys.update((l) => l === 1, 0, 1.3, 1064, true, true, 1.0, 0.5);
    expect(sys.stats.activeHolds).toBe(0);
    expect(scene.children.every((c) => !c.visible)).toBe(true);

    sys.dispose();
    tex.dispose();
  });

  it('suppresses 3D column and ticks in reducedFlash and freezes completely in still mode', () => {
    const scene = new THREE.Scene();
    const bloom = new THREE.Scene();
    const tex = dummyTextures();
    const sys = new HoldVfxSystem(
      scene,
      bloom,
      tex,
      [{ lane: 0, x: 0, width: 1, over: false, color: 0x37e2ff }],
      { reducedFlash: true, still: false, sizeScale: 1 },
    );

    sys.triggerTick(0, 1000);
    expect(sys.stats.totalTicks).toBe(0);
    sys.update(() => true, 0, 1.3, 1050, true, true, 1.0, 1.0);
    expect(sys.stats.activeHolds).toBe(1);
    expect(sys.stats.activeColumns).toBe(0);
    expect(bloom.children.every((c) => !c.visible)).toBe(true);
    expect(scene.children.every((c) => c.renderOrder < 4)).toBe(true);

    sys.dispose();

    const sceneStill = new THREE.Scene();
    const bloomStill = new THREE.Scene();
    const stillSys = new HoldVfxSystem(
      sceneStill,
      bloomStill,
      tex,
      [{ lane: 0, x: 0, width: 1, over: false, color: 0x37e2ff }],
      { reducedFlash: false, still: true, sizeScale: 1 },
    );
    stillSys.triggerTick(0, 1000);
    expect(stillSys.stats.totalTicks).toBe(0);
    stillSys.update(() => true, 0, 1.3, 1050, true, true, 1.0, 1.0);
    stillSys.update(() => true, 0, 1.3, 1450, true, true, 1.0, 1.0);
    expect(stillSys.stats.activeHolds).toBe(1);
    expect(stillSys.stats.activeColumns).toBe(0);
    const ringMat = (sceneStill.children[0] as THREE.Mesh).material as THREE.ShaderMaterial;
    expect(ringMat.uniforms.uTime.value).toBe(0);
    expect(ringMat.uniforms.uTick.value).toBe(0);

    stillSys.dispose();
    tex.dispose();
  });

  it('plays a geometric fold-in dissolve on clean hold release, respects ImpactMask, and disables under still/reducedFlash', () => {
    const scene = new THREE.Scene();
    const bloom = new THREE.Scene();
    const tex = dummyTextures();
    const sys = new HoldVfxSystem(
      scene,
      bloom,
      tex,
      [{ lane: 0, x: -0.5, width: 1, over: false, color: 0x37e2ff }],
      { reducedFlash: false, still: false, sizeScale: 1 },
    );

    sys.triggerRelease(0, 2000);
    sys.update(() => false, 0, 1.3, 2040, true, true, 1.0, 0);
    expect(sys.stats.totalReleases).toBe(1);
    expect(sys.stats.activeReleases).toBe(1);
    const ringMat = (scene.children[0] as THREE.Mesh).material as THREE.ShaderMaterial;
    expect(ringMat.uniforms.uRelease.value).toBeGreaterThan(0.1);
    const freeGain = ringMat.uniforms.uGain.value as number;

    // Oncoming note on the same lane strongly damps the release fold-in so next-note contrast stays protected
    const mask = new ImpactMask([{ index: 0, x: -0.5, width: 1, over: false, color: 'white', kind: 'key' }]);
    mask.begin();
    mask.observe(0, 40, 40);
    mask.finish();
    sys.update(() => false, 0, 1.3, 2060, true, true, 1.0, 0, mask);
    expect(ringMat.uniforms.uGain.value).toBeLessThan(freeGain * 0.25);

    // Finishes cleanly after 180ms
    sys.update(() => false, 0, 1.3, 2220, true, true, 1.0, 0);
    expect(sys.stats.activeReleases).toBe(0);
    expect(scene.children[0].visible).toBe(false);

    sys.dispose();

    const calmSys = new HoldVfxSystem(
      new THREE.Scene(),
      new THREE.Scene(),
      tex,
      [{ lane: 0, x: 0, width: 1, over: false, color: 0x37e2ff }],
      { reducedFlash: true, still: false, sizeScale: 1 },
    );
    calmSys.triggerRelease(0, 2000);
    expect(calmSys.stats.totalReleases).toBe(0);
    calmSys.dispose();
    tex.dispose();
  });
});
