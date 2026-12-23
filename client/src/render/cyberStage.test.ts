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
  asLight,
  railLight,
  turnToward,
} from './cyberStage';
import type { VfxTextureSet } from './vfxTextures';
import { restStageDirective } from '../stage/aiDirector';
import { restState } from '../stage/sample';

function dummyTextures(): VfxTextureSet {
  const t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  return { noise: t, flow: t, ring: t, flare: t, onContextRestored: () => {}, dispose: () => t.dispose() };
}

const hueOf = (color: THREE.Color) => color.getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace).h * 360;
const apart = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

describe('the light of the rails', () => {
  it('is held back in an intro and a verse and opens in a chorus, never quite out', () => {
    expect(railLight(0)).toBeGreaterThan(0.1);
    for (let g = 0; g < 1; g += 0.1) expect(railLight(g + 0.1)).toBeGreaterThan(railLight(g));
    // show.ts LOOKS: a verse's glow .32, a chorus' .75
    expect(railLight(0.75)).toBeGreaterThan(2 * railLight(0.32));
    expect(railLight(3)).toBe(railLight(1));
  });

  it('turns from one colour to another round the wheel, as vivid all the way (mixed they would meet in grey)', () => {
    const orange = () => new THREE.Color(0xff8020);
    const violet = new THREE.Color(0xa855ff);
    for (const t of [0.25, 0.5, 0.75]) {
      const { s } = turnToward(orange(), violet, t).getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace);
      expect(s).toBeGreaterThan(0.9);
    }
    expect(apart(hueOf(turnToward(orange(), violet, 1)), hueOf(violet))).toBeLessThan(1);
    // the short way: over red, not over green and blue
    expect(apart(hueOf(turnToward(orange(), violet, 0.5)), 330)).toBeLessThan(25);
  });

  it('is off a pure red and never a dark blue, and leaves any other colour as it is', () => {
    const red = asLight(new THREE.Color(0xff0000)).getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace);
    expect(red.r / (red.r + red.g + red.b)).toBeLessThan(0.64);
    expect(asLight(new THREE.Color(0x0000ff)).g).toBeGreaterThan(0.05);
    expect(asLight(new THREE.Color(0xff9a30)).getHex()).toBe(0xff9a30);
    expect(asLight(new THREE.Color(0x3ce0d8)).getHex()).toBe(0x3ce0d8);
    // an orange a chorus has turned toward red goes back a little, to the side it came from
    const turned = hueOf(asLight(new THREE.Color(0xff4424)));
    expect(turned).toBeGreaterThan(hueOf(new THREE.Color(0xff4424)));
    expect(turned).toBeLessThan(30);
  });

  it('stays the song’s in FEVER, the tier’s colour in the waves’ crests, and gives way to a held sound effect on its side', () => {
    const scene = new THREE.Scene();
    const tex = dummyTextures();
    const stage = new CyberStage3D(scene, new THREE.Scene(), tex, { trackWidth: 4, trackLength: 24, railOuter: 0.4, reducedFlash: false, still: false });
    const state = { ...restState(), glow: 0.75, speed: 1.4 };
    const song = { ...restStageDirective(), primaryHex: 0xff9a30, secondaryHex: 0xffb040, accentHex: 0x3ce0d8, hueShift: 0 };
    for (let t = 1000; t < 4000; t += 50) stage.update(state, null, song, t, true, true, 1.0, 'high', 2, true, 1.2, 0.5, 0, 6, [0, 0], [1, 0]);
    const rails: THREE.ShaderMaterial[] = [];
    scene.traverse((object) => {
      const material = (object as THREE.Mesh).material;
      if (material instanceof THREE.ShaderMaterial && material.uniforms.uOwn) rails.push(material);
    });
    expect(rails.length).toBe(2);
    for (const { uniforms } of rails) {
      expect(apart(hueOf(uniforms.uPrimary.value), hueOf(new THREE.Color(0xff9a30)))).toBeLessThan(2);
      // x3's violet
      expect(apart(hueOf(uniforms.uAccent.value), hueOf(new THREE.Color(0xa855ff)))).toBeLessThan(15);
      expect(uniforms.uOwn.value).toBeCloseTo(uniforms.uSide.value < 0 ? 0.2 : 1, 5);
    }
    stage.dispose();
    tex.dispose();
  });
});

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
    // Rail underglow & continuous seamless rail light ribbons strictly keep glow outside the track rail boundary
    expect(CYBER_UNDERGLOW_FRAGMENT).toContain('smoothstep(0.0, 0.14, outward)');
    expect(CYBER_UNDERGLOW_FRAGMENT).toContain('uWavePos');
    expect(CYBER_UNDERGLOW_FRAGMENT).toContain('uWaveAmp');
    expect(CYBER_RAIL_EQ_FRAGMENT).toContain('smoothstep(0.0, 0.04, outward)');
    expect(CYBER_RAIL_EQ_FRAGMENT).toContain('crestLine');
    expect(CYBER_RAIL_EQ_FRAGMENT).toContain('uWavePos');
    expect(CYBER_RAIL_EQ_FRAGMENT).toContain('uWaveAmp');
    expect(CYBER_RAIL_EQ_FRAGMENT).toContain('uHitPulse');
    expect(CYBER_RAIL_EQ_FRAGMENT).toContain('uBass');
    expect(CYBER_RAIL_EQ_FRAGMENT).toContain('uMid');
    expect(CYBER_RAIL_EQ_FRAGMENT).toContain('uHigh');
    // Instanced gear slipstream & peripheral warp beams use corridor anchors, Z-scrolling, & smooth density ranks
    expect(CYBER_SLIPSTREAM_VERTEX).toContain('in vec3 aAnchor;');
    expect(CYBER_SLIPSTREAM_VERTEX).toContain('uScroll');
    expect(CYBER_SLIPSTREAM_VERTEX).toContain('uDensity');
    expect(CYBER_WARP_VERTEX).toContain('in vec3 aAnchor;');
    expect(CYBER_WARP_VERTEX).toContain('uScroll');
    expect(CYBER_WARP_VERTEX).toContain('in float aRank;');
    expect(CYBER_WARP_VERTEX).toContain('uDensity');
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

  it('scales the outer particles per presentation without changing note speed or bypassing genre and accessibility limits', () => {
    const tex = dummyTextures();
    const measure = (particles: 'concert' | 'focus' | 'cinema', reducedFlash = false, still = false) => {
      const stage = new CyberStage3D(new THREE.Scene(), new THREE.Scene(), tex, {
        trackWidth: 4, trackLength: 24, railOuter: 0.4, particles, reducedFlash, still,
      });
      const state = restState();
      const directive = { ...restStageDirective(), visualProfile: 'electronic_cyber' as const };
      for (let t = 1000; t <= 3000; t += 50) {
        stage.update(state, null, directive, t, true, true, 1, 'high', 0, true, 1.5, 0.4);
      }
      const verse = stage.stats;
      state.lines = 1;
      stage.update(state, null, directive, 3050, true, true, 1, 'high', 4, true, 1.5, 1);
      const peak = stage.stats;
      stage.reset();
      const calm = { ...directive, visualProfile: 'classical' as const };
      for (let t = 3100; t <= 5100; t += 50) stage.update(state, null, calm, t, true, true, 1, 'medium', 0, true, 1.5, 1);
      const classical = stage.stats;
      stage.dispose();
      return { verse, peak, classical };
    };
    const concert = measure('concert');
    const focus = measure('focus');
    const cinema = measure('cinema');
    expect(focus.peak.slipstreamCount).toBeLessThanOrEqual(concert.peak.slipstreamCount / 3);
    expect(focus.peak.warpCount).toBe(concert.peak.warpCount / 4);
    expect(focus.peak.warpIntensity).toBeCloseTo(concert.peak.warpIntensity / 2);
    expect(focus.peak.particleVelocityScale).toBe(concert.peak.particleVelocityScale);
    expect(cinema.verse.particleDensity).toBeGreaterThan(concert.verse.particleDensity * 1.3);
    expect(cinema.classical.particleDensity).toBeLessThanOrEqual(0.42);
    expect(cinema.classical.warpIntensity).toBeLessThanOrEqual(0.2);
    expect(measure('cinema', true)).toEqual(measure('concert', true));
    expect(measure('cinema', false, true).peak).toMatchObject({ particleDensity: 0, warpIntensity: 0, slipstreamIntensity: 0 });
    tex.dispose();
  });

  it('triggers seamless rail key-press ripples, scales particle density with note density/beat, and scales velocity linearly with note speed', () => {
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
    const activeState = { ...restState(), glow: 0.55, speed: 1.2 };

    // Key-press ripple lifts railHitPulse immediately and decays smoothly
    stage.update(activeState, null, null, 1000, true, true, 1.0, 'high', 0, true, 1.0, 0.3, 0);
    expect(stage.stats.railHitPulse).toBeCloseTo(0, 3);
    stage.triggerRailKeyPulse(-0.8, 0.68, 1020, 0);
    stage.triggerRailKeyPulse(-0.8, 0.95, 1020, 0, true);
    stage.update(activeState, null, null, 1036, true, true, 1.0, 'high', 0, true, 1.0, 0.3, 0);
    expect(stage.stats.railHitPulse).toBeGreaterThan(0.5);
    // Check what the shaders actually see. A judgement refines the wave started by the key.
    const waves: THREE.Vector4[] = [];
    scene.traverse(object => {
      const material = (object as THREE.Mesh).material;
      if (material instanceof THREE.ShaderMaterial && material.uniforms.uWaveAmp) waves.push(material.uniforms.uWaveAmp.value);
    });
    expect(waves.length).toBeGreaterThanOrEqual(2);
    for (const wave of waves) expect(wave.toArray().filter(x => x > 0)).toHaveLength(1);
    stage.triggerRailKeyPulse(0.8, 0.68, 1040, 3);
    stage.triggerRailKeyPulse(0.8, 1, 1040, 3, true);
    stage.update(activeState, null, null, 1056, true, true, 1.0, 'high', 0, true, 1.0, 0.3, 0);
    for (const wave of waves) expect(wave.toArray().filter(x => x > 0)).toHaveLength(2);

    // Musical density & beat pulse smoothly modulate particleDensity (sparse quiet vs dense drop)
    for (let t = 1100; t <= 2200; t += 50) {
      stage.update(activeState, null, null, t, true, true, 1.0, 'high', 0, true, 1.0, 0.05, 0.0);
    }
    const sparseDensity = stage.stats.particleDensity;
    for (let t = 2250; t <= 3400; t += 50) {
      stage.update(activeState, null, null, t, true, true, 1.0, 'high', 0, true, 1.0, 0.95, 0.9);
    }
    const denseDensity = stage.stats.particleDensity;
    expect(sparseDensity).toBeLessThan(0.45);
    expect(denseDensity).toBeGreaterThan(sparseDensity + 0.35);

    // Particle travel velocity scales strictly linearly with note speed (stageSpeed)
    stage.update(activeState, null, null, 3450, true, true, 1.0, 'high', 0, true, 1.0, 0.5, 0.2);
    expect(stage.stats.particleVelocityScale).toBeCloseTo(1.0, 4);
    stage.update(activeState, null, null, 3500, true, true, 1.0, 'high', 0, true, 2.0, 0.5, 0.2);
    expect(stage.stats.particleVelocityScale).toBeCloseTo(2.0, 4);

    // reducedFlash caps velocity scale <= 1.0 and calms key ripple amplitude; still disables ripples completely
    const rfStage = new CyberStage3D(new THREE.Scene(), new THREE.Scene(), tex, {
      trackWidth: 4,
      trackLength: 24,
      railOuter: 0.4,
      reducedFlash: true,
      still: false,
    });
    rfStage.triggerRailKeyPulse(0, 1.0, 1000);
    rfStage.update(activeState, null, null, 1016, true, true, 1.0, 'high', 0, true, 2.2, 0.8, 0.5);
    expect(rfStage.stats.particleVelocityScale).toBeLessThanOrEqual(1.0);
    expect(rfStage.stats.railHitPulse).toBeLessThanOrEqual(0.4);

    const stillStage = new CyberStage3D(new THREE.Scene(), new THREE.Scene(), tex, {
      trackWidth: 4,
      trackLength: 24,
      railOuter: 0.4,
      reducedFlash: false,
      still: true,
    });
    stillStage.triggerRailKeyPulse(0, 1.0, 1000);
    stillStage.update(activeState, null, null, 1016, true, true, 1.0, 'high', 0, true, 2.0, 0.8, 0.5);
    expect(stillStage.stats.railHitPulse).toBe(0);

    // Genre-adaptive profile throttling: classical calms slipstream & warp intensity vs electronic_cyber
    const classicalDir = { ...restStageDirective(), visualProfile: 'classical' as const, warpIntensity: 0.9 };
    const electronicDir = { ...restStageDirective(), visualProfile: 'electronic_cyber' as const, warpIntensity: 0.9 };
    const peakState = { ...restState(), glow: 0.85, lines: 0.9, speed: 1.5 };
    stage.update(peakState, null, electronicDir, 3600, true, true, 1.0, 'high', 0, true, 1.5, 0.9, 0.8);
    const elecWarp = stage.stats.warpIntensity;
    const elecSlip = stage.stats.slipstreamIntensity;
    stage.update(peakState, null, classicalDir, 3650, true, true, 1.0, 'high', 0, true, 1.5, 0.9, 0.8);
    const classWarp = stage.stats.warpIntensity;
    const classSlip = stage.stats.slipstreamIntensity;
    expect(classWarp).toBeLessThanOrEqual(0.22);
    expect(classSlip).toBeLessThanOrEqual(0.45);
    expect(elecWarp).toBeGreaterThan(classWarp * 2.5);
    expect(elecSlip).toBeGreaterThan(classSlip * 1.5);

    stage.dispose();
    rfStage.dispose();
    stillStage.dispose();
    tex.dispose();
  });
});
