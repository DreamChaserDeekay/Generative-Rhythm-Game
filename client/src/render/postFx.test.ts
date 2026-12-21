import { describe, expect, it } from 'vitest';
import {
  BACKDROP_DISPLAY_FRAGMENT,
  BLOOM_OVERLAY_FRAGMENT,
  BLOOM_PREFILTER_FRAGMENT,
  FX_QUALITIES,
  FX_QUALITY_PROFILES,
  KAWASE_DOWN_FRAGMENT,
  KAWASE_UP_FRAGMENT,
  backdropTargetSize,
  fxScreenParams,
  isSoftwareRendererName,
  neutralHybridToneMap,
  postProfileFor,
  restFxScreenState,
  shockwaveParams,
} from './postFx';
import { INTEGRATED_BACKDROP_FRAGMENT } from './stageBackdropPass';
import { BACKDROP_FRAGMENT } from '../stage/backdrop';

describe('Phase 1 Split-Pass HDR Post-Processing profiles & capability gating', () => {
  it('orders quality tiers monotonically from ultra down to low bypass with strict >1.0 bloom threshold', () => {
    expect(FX_QUALITIES).toEqual(['ultra', 'high', 'medium', 'low']);
    const [ultra, high, medium, low] = FX_QUALITIES.map((q) => FX_QUALITY_PROFILES[q]);
    expect([ultra.enabled, high.enabled, medium.enabled, low.enabled]).toEqual([true, true, true, false]);
    expect(ultra.bloomMips).toBeGreaterThan(high.bloomMips);
    expect(high.bloomMips).toBeGreaterThan(medium.bloomMips);
    expect(medium.bloomMips).toBeGreaterThan(low.bloomMips);
    expect(ultra.bloomStrength).toBeGreaterThan(high.bloomStrength);
    expect(high.bloomStrength).toBeGreaterThan(medium.bloomStrength);
    expect(low.bloomStrength).toBe(0);
    expect([ultra.backdropMaxPx, high.backdropMaxPx, medium.backdropMaxPx, low.backdropMaxPx]).toEqual([2560, 1920, 1280, 0]);
    // Strict >= 1.0 threshold with zero knee ensures SDR <= 1.0 emits 0 bloom
    for (const p of [ultra, high, medium]) {
      expect(p.bloomThreshold, p.quality).toBeGreaterThanOrEqual(1.0);
      expect(p.bloomKnee, p.quality).toBe(0);
    }
  });

  it('caps integrated backdrop render target resolution strictly at backdropMaxPx while keeping aspect ratio', () => {
    expect(backdropTargetSize(2560, 1440, 1.5, 1920)).toEqual({ width: 1920, height: 1080 });
    expect(backdropTargetSize(3840, 2160, 1, 2560)).toEqual({ width: 2560, height: 1440 });
    expect(backdropTargetSize(1920, 1080, 1, 1280)).toEqual({ width: 1280, height: 720 });
    // Never upscales when viewport is smaller than maxPx
    expect(backdropTargetSize(1280, 720, 1, 1920)).toEqual({ width: 1280, height: 720 });
  });

  it('detects CPU software rasterizers and passes real hardware GPUs', () => {
    for (const sw of [
      'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
      'llvmpipe (LLVM 15.0.7, 256 bits)',
      'Microsoft Basic Render Driver',
      'Software Rasterizer',
    ]) {
      expect(isSoftwareRendererName(sw), sw).toBe(true);
    }
    for (const hw of [
      'ANGLE (NVIDIA, NVIDIA GeForce RTX 4080 Direct3D11 vs_5_0 ps_5_0)',
      'ANGLE (AMD, AMD Radeon RX 7900 XTX Direct3D11)',
      'Apple M3 Max',
      'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics)',
    ]) {
      expect(isSoftwareRendererName(hw), hw).toBe(false);
    }
  });

  it('bypasses HDR passes on software renderers, missing HalfFloat support, or low preset (unless forced with HalfFloat)', () => {
    expect(postProfileFor('ultra', false, true).quality).toBe('ultra');
    expect(postProfileFor('high', false, true).enabled).toBe(true);
    expect(postProfileFor('low', false, true).enabled).toBe(false);
    expect(postProfileFor('ultra', true, true, false).enabled).toBe(false);
    expect(postProfileFor('high', true, true, true)).toEqual(FX_QUALITY_PROFILES.high);
    expect(postProfileFor('ultra', false, false, true).enabled).toBe(false);
    expect(postProfileFor('high', true, false, true).enabled).toBe(false);
  });
});

describe('backdrop-only radial shockwave refraction parameters', () => {
  it('stays strictly off when stage is absent, burst is gone, or accessibility modes are enabled', () => {
    expect(shockwaveParams(null, false, false)).toEqual({ radius: 0, amp: 0 });
    expect(shockwaveParams({ burst: 0.3, burstLight: 0 }, false, false)).toEqual({ radius: 0, amp: 0 });
    expect(shockwaveParams({ burst: 0.3, burstLight: 0.9 }, true, false)).toEqual({ radius: 0, amp: 0 });
    expect(shockwaveParams({ burst: 0.3, burstLight: 0.9 }, false, true)).toEqual({ radius: 0, amp: 0 });
  });

  it('expands radially from the vanishing point while tapering refraction strength over the burst', () => {
    const start = shockwaveParams({ burst: 0.05, burstLight: 1 }, false, false);
    const mid = shockwaveParams({ burst: 0.45, burstLight: 0.7 }, false, false);
    const late = shockwaveParams({ burst: 0.9, burstLight: 0.2 }, false, false);
    expect(start.radius).toBeGreaterThan(0.05);
    expect(mid.radius).toBeGreaterThan(start.radius);
    expect(late.radius).toBeGreaterThan(mid.radius);
    expect(start.amp).toBeGreaterThan(mid.amp);
    expect(mid.amp).toBeGreaterThan(late.amp);
    expect(late.amp).toBeGreaterThan(0);
  });
});

describe('highlight-only Neutral/ACES hybrid tone mapping (backdrop HDR rolloff)', () => {
  it('preserves base backdrop albedo 1:1 up to 0.88', () => {
    for (const sample of [
      [0, 0, 0],
      [0.02, 0.03, 0.06],
      [0.18, 0.45, 0.88],
      [0.88, 0.1, 0.05],
      [0.75, 0.75, 0.75],
    ] as const) {
      const [r, g, b] = neutralHybridToneMap(sample[0], sample[1], sample[2]);
      expect(r).toBeCloseTo(sample[0], 9);
      expect(g).toBeCloseTo(sample[1], 9);
      expect(b).toBeCloseTo(sample[2], 9);
    }
    expect(neutralHybridToneMap(-0.2, -1, 0.5)).toEqual([0, 0, 0.5]);
  });

  it('is C1-continuous across the 0.88 shoulder and smoothly rolls HDR lights into luminous cores < 1', () => {
    const eps = 1e-5;
    const at = neutralHybridToneMap(0.88, 0.88, 0.88)[0];
    const above = neutralHybridToneMap(0.88 + eps, 0.88 + eps, 0.88 + eps)[0];
    const slope = (above - at) / eps;
    expect(at).toBeCloseTo(0.88, 9);
    expect(slope).toBeCloseTo(1, 3);

    let prev = at;
    for (const v of [1.0, 1.5, 2.5, 5.0, 12.0]) {
      const out = neutralHybridToneMap(v, v, v)[0];
      expect(out).toBeGreaterThan(prev);
      expect(out).toBeLessThan(1);
      prev = out;
    }

    const [r, g, b] = neutralHybridToneMap(4.0, 0.8, 0.2);
    expect(r).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(b);
    expect(r).toBeLessThan(1);
    expect(b).toBeGreaterThan(0.05);
  });
});

describe('GLSL 300 es split-pass shader invariants', () => {
  it('omits inline #version 300 es (Three.js RawShaderMaterial glslVersion: GLSL3 prepends it) and uses GLSL3 IO', () => {
    for (const src of [
      BLOOM_PREFILTER_FRAGMENT,
      KAWASE_DOWN_FRAGMENT,
      KAWASE_UP_FRAGMENT,
      BACKDROP_DISPLAY_FRAGMENT,
      BLOOM_OVERLAY_FRAGMENT,
      INTEGRATED_BACKDROP_FRAGMENT,
    ]) {
      expect(src).not.toContain('#version');
      expect(src).toContain('in vec2 vUv;');
      expect(src).toContain('out vec4 outColor;');
    }
  });

  it('uses Karis anti-firefly weighting in the strict prefilter and Dual-Kawase 5-tap/8-tap pyramid passes', () => {
    expect(BLOOM_PREFILTER_FRAGMENT).toContain('karisGroup');
    expect(BLOOM_PREFILTER_FRAGMENT).toContain('strictPrefilter');
    expect(BLOOM_PREFILTER_FRAGMENT).toContain('uThreshold');
    expect(KAWASE_DOWN_FRAGMENT).toContain('uHalfPixel');
    expect(KAWASE_DOWN_FRAGMENT).toContain('sum * 0.125');
    expect(KAWASE_UP_FRAGMENT).toContain('uScatter');
    expect(KAWASE_UP_FRAGMENT).toContain('sum / 12.0');
  });

  it('confines radial shockwave strictly to the backdrop pass (never warping the 3D track/judge line) and clamps CA UVs', () => {
    // Shockwave lives ONLY inside INTEGRATED_BACKDROP_FRAGMENT
    expect(INTEGRATED_BACKDROP_FRAGMENT).toContain('uShockRadius');
    expect(INTEGRATED_BACKDROP_FRAGMENT).toContain('uShockAmp');
    expect(INTEGRATED_BACKDROP_FRAGMENT).toContain('mat2(cr, sr, -sr, cr)');
    expect(INTEGRATED_BACKDROP_FRAGMENT).toContain('uPicTurn');
    expect(INTEGRATED_BACKDROP_FRAGMENT).toContain('uHdrScale');
    expect(INTEGRATED_BACKDROP_FRAGMENT).toContain('uFlash');
    expect(INTEGRATED_BACKDROP_FRAGMENT).toContain('uSpeed');
    expect(INTEGRATED_BACKDROP_FRAGMENT).toContain('uProfile');
    // Both renderers share the jacket view and draw contours only around the lane.
    expect(INTEGRATED_BACKDROP_FRAGMENT).not.toContain('uArtworkTex');
    expect(INTEGRATED_BACKDROP_FRAGMENT).not.toContain('uArtworkMix');
    expect(INTEGRATED_BACKDROP_FRAGMENT).toContain('fwidth(');
    expect(INTEGRATED_BACKDROP_FRAGMENT).toContain('sdPolygon');
    // Perspective log(rPoly) tunnel ribs across full wing span, restored develop wall LOD & reducedFlash LOD softeners
    expect(INTEGRATED_BACKDROP_FRAGMENT).toContain('-log(max(rPoly');
    expect(INTEGRATED_BACKDROP_FRAGMENT).toContain('2.1 + 1.6 * log2(1.0 + depth) + 2.8 * hiBright');
    expect(INTEGRATED_BACKDROP_FRAGMENT).toContain('1.2 * reduced');
    expect(INTEGRATED_BACKDROP_FRAGMENT).not.toContain('t * calmScale');
    expect(BACKDROP_FRAGMENT).toContain('fwidth(');
    expect(BACKDROP_FRAGMENT).toContain('sdPolygon');
    expect(BACKDROP_FRAGMENT).toContain('-log(max(rPoly');
    expect(BACKDROP_FRAGMENT).toContain('2.1 + 1.6 * log2(1.0 + depth) + 2.8 * hiBright');
    // Tunnel picture scroll stays decoupled from uSpeed (uses constant 0.22 / 0.12 develop cadence; speed applies to rings only)
    expect(INTEGRATED_BACKDROP_FRAGMENT).toContain('t * mix(0.22, 0.12, hiBright)');
    expect(BACKDROP_FRAGMENT).toContain('t * mix(0.22, 0.12, hiBright)');
    // Zero single-point radial spoke rays (Rising-Sun motif eliminated across both integrated & standalone shaders)
    for (const src of [INTEGRATED_BACKDROP_FRAGMENT, BACKDROP_FRAGMENT]) {
      expect(src).toContain('art = jacketDirectorView(glow)');
      expect(src).toContain('uniform vec4 uPois[3]');
      expect(src).not.toContain('jacketPrint(');
      expect(src).not.toContain('hand * pos.x');
      for (const decoration of ['sdHex', 'yRibbon', 'orbArc', 'wingGlass', 'diamondLine', 'slant1']) {
        expect(src).not.toContain(decoration);
      }
      expect(src).not.toContain('atan(p.y, p.x) * 32.0');
      expect(src).not.toContain('float ray =');
      expect(src).not.toContain('fold =');
    }
    expect(BACKDROP_DISPLAY_FRAGMENT).not.toContain('uShock');
    expect(BLOOM_OVERLAY_FRAGMENT).not.toContain('uShock');
    // Edge-clamped radial CA + dithering + valid premultiplied transparent bloom alpha
    expect(BACKDROP_DISPLAY_FRAGMENT).toContain('clamp(uv + pxShift, vec2(0.001), vec2(0.999))');
    expect(BACKDROP_DISPLAY_FRAGMENT).toContain('clamp(uv - pxShift, vec2(0.001), vec2(0.999))');
    expect(BACKDROP_DISPLAY_FRAGMENT).toContain('ditherTri');
    expect(BLOOM_OVERLAY_FRAGMENT).toContain('clamp(uv + pxShift, vec2(0.001), vec2(0.999))');
    expect(BLOOM_OVERLAY_FRAGMENT).toContain('toneMapBloom');
  });

  it('maps Phase 4 FxVisual into backdrop-only GPU post params while suppressing glitch/strobe under reducedFlash & still', () => {
    const out = restFxScreenState();
    expect(fxScreenParams(null, false, false, out)).toEqual(restFxScreenState());

    const active = {
      kinds: ['filter', 'retrigger', 'gate'] as ('filter' | 'retrigger' | 'gate')[],
      lowpass: 0.9,
      highpass: 0,
      gate: 1,
      retrigger: 1,
      slice: 2,
      slicePhase: 0.25,
      sweep: 0.7,
      bitcrush: 0,
      echo: 0,
      sidechain: 0.6,
      tapeStop: 0,
    };

    const norm = fxScreenParams(active, false, false, out, 1100);
    expect(norm.lowpass).toBeCloseTo(0.9, 4);
    expect(norm.retrigger).toBe(1);
    // Retrigger backdrop glitch seed is strictly rate-limited (<= 1.82 Hz via perfNow/550), independent of rapid audio slices
    expect(norm.slice).toBe(2);
    expect(norm.slicePhase).toBe(0);
    expect(norm.gate).toBe(1);
    expect(norm.chromaBoostPx).toBeGreaterThan(2);

    // Rapid 100ms audio slice advance within the same 550ms window keeps both backdrop glitch seed and chromaBoost steady (0 sawtooth)
    const nextSlice = fxScreenParams({ ...active, slice: 9, slicePhase: 0.9 }, false, false, restFxScreenState(), 1200);
    expect(nextSlice.slice).toBe(norm.slice);
    expect(nextSlice.chromaBoostPx).toBeCloseTo(norm.chromaBoostPx, 9);

    const rf = fxScreenParams(active, true, false, out, 1100);
    expect(rf.retrigger).toBe(0);
    expect(rf.gate).toBe(0);
    expect(rf.chromaBoostPx).toBe(0);
    expect(rf.lowpass).toBeCloseTo(0.9, 4);

    const st = fxScreenParams(active, false, true, out, 1100);
    expect(st.retrigger).toBe(0);
    expect(st.gate).toBe(0);
    expect(st.sweep).toBe(0);
    expect(st.sidechain).toBe(0);
    expect(st.chromaBoostPx).toBe(0);
    expect(st.lowpass).toBeCloseTo(0.45, 4);
  });
});
