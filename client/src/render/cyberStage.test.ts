import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CYBER_BEAM_FRAGMENT,
  CYBER_EQ_FRAGMENT,
  CYBER_EQ_PAIRS,
  CYBER_GATE_COUNT,
  CYBER_GATE_FRAGMENT,
  CYBER_LASER_PAIRS,
  CYBER_SPOTLIGHT_PAIRS,
  CYBER_UNDERGLOW_FRAGMENT,
  CYBER_WARP_FRAGMENT,
  CYBER_WARP_VERTEX,
  WARP_BEAM_COUNT,
} from './cyberStage';

describe('Phase 3 outer-track 3D cyber arena capacities & GLSL 300 es invariants', () => {
  it('provisions full outer-track arena pools and 120 GPU-instanced 3D warp beams', () => {
    expect(CYBER_GATE_COUNT).toBeGreaterThanOrEqual(8);
    expect(CYBER_SPOTLIGHT_PAIRS).toBeGreaterThanOrEqual(3);
    expect(CYBER_LASER_PAIRS).toBeGreaterThanOrEqual(3);
    expect(CYBER_EQ_PAIRS).toBe(8);
    expect(WARP_BEAM_COUNT).toBeGreaterThanOrEqual(100);
  });

  it('omits inline #version 300 es across all Phase 3 shaders and supports dual-pass sRGB/linear HDR output', () => {
    const allShaders = [
      CYBER_GATE_FRAGMENT,
      CYBER_BEAM_FRAGMENT,
      CYBER_EQ_FRAGMENT,
      CYBER_WARP_VERTEX,
      CYBER_WARP_FRAGMENT,
      CYBER_UNDERGLOW_FRAGMENT,
    ];
    for (const src of allShaders) {
      expect(src).not.toContain('#version');
    }
    for (const frag of [
      CYBER_GATE_FRAGMENT,
      CYBER_BEAM_FRAGMENT,
      CYBER_EQ_FRAGMENT,
      CYBER_WARP_FRAGMENT,
      CYBER_UNDERGLOW_FRAGMENT,
    ]) {
      expect(frag).toContain('out vec4 outColor;');
      expect(frag).toContain('uOutputSrgb');
      expect(frag).toContain('linearToSrgb');
    }
    // Rail underglow zeroes out strictly at the inner rail boundary so glow never bleeds onto dark lanes
    expect(CYBER_UNDERGLOW_FRAGMENT).toContain('smoothstep(0.0, 0.14, outward)');
    // 3D warp beams use instanced corridor anchors & Z-scrolling
    expect(CYBER_WARP_VERTEX).toContain('in vec4 aAnchor;');
    expect(CYBER_WARP_VERTEX).toContain('uScroll');
  });

  it('retires legacy 2D .stage-lines speedline canvas in favor of 3D Warp Speed Beams', () => {
    const layersSrc = readFileSync(resolve(__dirname, '..', 'stage', 'layers.ts'), 'utf8');
    expect(layersSrc).not.toContain('stage-layer stage-lines');
    expect(layersSrc).not.toContain("createElement('canvas')");
    expect(layersSrc).not.toContain('paintLines');
  });
});
