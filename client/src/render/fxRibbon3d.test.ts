import { describe, expect, it } from 'vitest';
import type { FxKind, FxVisual } from '../audio/fxRack';
import {
  FX_ARC_FRAGMENT,
  FX_KIND_COLORS,
  FX_RIBBON_FRAGMENT,
  FX_RIBBON_VERTEX,
  evaluateFxSides,
  type FxSideEval,
} from './fxRibbon3d';

function blankFx(partial: Partial<FxVisual> = {}): FxVisual {
  return {
    kinds: [],
    lowpass: 0,
    highpass: 0,
    gate: 0,
    retrigger: 0,
    slice: -1,
    slicePhase: 0,
    sweep: 0,
    bitcrush: 0,
    echo: 0,
    sidechain: 0,
    tapeStop: 0,
    ...partial,
  };
}

function emptyEval(): FxSideEval {
  return { kind: '', energy: 0, mode: 0, param: 0, slice: 0, expand: 0 };
}

describe('Phase 4 3D Side FX Energy Ribbons & Plasma Arcs', () => {
  it('omits inline #version across all Phase 4 FX shaders and enforces zero inner-seam lane bleed', () => {
    for (const src of [FX_RIBBON_VERTEX, FX_RIBBON_FRAGMENT, FX_ARC_FRAGMENT]) {
      expect(src).not.toContain('#version');
    }
    for (const frag of [FX_RIBBON_FRAGMENT, FX_ARC_FRAGMENT]) {
      expect(frag).toContain('out vec4 outColor;');
      expect(frag).toContain('uOutputSrgb');
      expect(frag).toContain('linearToSrgb');
    }
    // Inner seam (vUv.x = 0) smoothly zeroes out so zero glow leaks inward onto outer lanes
    expect(FX_RIBBON_FRAGMENT).toContain('smoothstep(0.0, 0.16, vUv.x)');
  });

  it('defines WCAG saturated-red-safe color pairs for all 10 FX kinds', () => {
    const allKinds: FxKind[] = ['filter', 'hpf', 'phaser', 'flanger', 'bitcrush', 'retrigger', 'gate', 'echo', 'sidechain', 'tapestop'];
    for (const kind of allKinds) {
      const [c1, c2] = FX_KIND_COLORS[kind];
      for (const hex of [c1, c2]) {
        const r = (hex >> 16) & 255;
        const g = (hex >> 8) & 255;
        const b = hex & 255;
        expect(r / Math.max(1, r + g + b), `${kind} #${hex.toString(16)}`).toBeLessThan(0.75);
      }
    }
  });

  it('routes left/right FX independently, rings out echo tail, and enforces reducedFlash & still freezes', () => {
    const L = emptyEval();
    const R = emptyEval();

    // Idle returns false & zero energy
    expect(evaluateFxSides(null, false, false, L, R)).toBe(false);
    expect(evaluateFxSides(blankFx(), false, false, L, R)).toBe(false);

    // Dual hold (LPF on left + Retrigger on right) drives both sides cleanly
    const dual = blankFx({ kinds: ['filter', 'retrigger'], lowpass: 0.85, retrigger: 1, slice: 3, slicePhase: 0.4 });
    expect(evaluateFxSides(dual, false, false, L, R)).toBe(true);
    expect(L.kind).toBe('filter');
    expect(L.param).toBeCloseTo(0.85, 4);
    expect(R.kind).toBe('retrigger');
    expect(R.slice).toBe(3);
    expect(R.param).toBeCloseTo(0.4, 4);

    // Echo tail keeps right ribbon glowing smoothly after hold release
    expect(evaluateFxSides(blankFx({ echo: 0.35 }), false, false, L, R)).toBe(true);
    expect(L.kind).toBe('');
    expect(R.kind).toBe('echo');
    expect(R.energy).toBeGreaterThan(0.25);

    // reducedFlash zeroes discrete gate/retrigger slice motion & dims energy
    expect(evaluateFxSides(blankFx({ kinds: ['gate'], gate: 1 }), true, false, L, R)).toBe(true);
    expect(R.param).toBe(0);
    expect(evaluateFxSides(dual, true, false, L, R)).toBe(true);
    expect(R.slice).toBe(0);
    expect(R.param).toBe(0);

    // still (prefers-reduced-motion) freezes every dynamic parameter (sweep, gate, slice, sidechain, expand) to static values
    const stillDualA = blankFx({ kinds: ['phaser', 'retrigger'], sweep: 0.95, retrigger: 1, slice: 4, slicePhase: 0.8 });
    const stillDualB = blankFx({ kinds: ['phaser', 'retrigger'], sweep: -0.95, retrigger: 1, slice: 7, slicePhase: 0.1 });
    const LA = emptyEval();
    const RA = emptyEval();
    const LB = emptyEval();
    const RB = emptyEval();
    evaluateFxSides(stillDualA, false, true, LA, RA);
    evaluateFxSides(stillDualB, false, true, LB, RB);
    expect(LA).toEqual(LB);
    expect(RA).toEqual(RB);
    expect(LA.expand).toBe(0);
    expect(RA.expand).toBe(0);
  });
});
