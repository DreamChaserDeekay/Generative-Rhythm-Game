import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { FLARE_FRAGMENT, PILLAR_FRAGMENT, SHOCKWAVE_FRAGMENT } from './hitVfx';
import { JUDGE_RIPPLE_FRAGMENT } from './judgeRippleFx';
import { KEY_BEAM_FRAGMENT } from './keyBeamFx';
import { clearShare, clearTo, haloMaterial, LIGHT_COVER, LIGHT_OVER, SCREEN_LIGHT_GLSL } from './lightBlend';
import { LANE_COLORS, laneLight } from './palette';

/** What a pixel shows after lights at full brightness, each the colour given, laid one on another as LIGHT_OVER lays them. */
function pile(under: number[], ...lights: number[]): number[] {
  return lights.reduce((at, hex) => {
    const light = [(hex >> 16) & 0xff, (hex >> 8) & 0xff, hex & 0xff].map((c) => c / 255);
    const alpha = LIGHT_COVER * Math.max(...light);
    return at.map((c, i) => Math.min(1, light[i] + c * (1 - alpha)));
  }, under);
}
const vivid = (rgb: number[]) => (Math.max(...rgb) - Math.min(...rgb)) / Math.max(...rgb);

describe('lights laid over each other', () => {
  it('stay the colour of their lane however many pile up, where added they would be white', () => {
    for (const own of [LANE_COLORS.blue, LANE_COLORS.gold, LANE_COLORS.sideL, LANE_COLORS.sideR]) {
      const light = laneLight(own);
      const one = pile([0.08, 0.09, 0.12], light);
      const six = pile([0.08, 0.09, 0.12], light, light, light, light, light, light);
      expect(vivid(six), own.toString(16)).toBeGreaterThan(0.4);
      // (a pile of them is still brighter than one)
      expect(six.reduce((a, b) => a + b)).toBeGreaterThan(one.reduce((a, b) => a + b));
    }
  });

  it('let the white line under them shine through a little, so that a hit is a light on it and no paint', () => {
    const on = pile([1, 1, 1], laneLight(LANE_COLORS.blue));
    const beside = pile([0.08, 0.09, 0.12], laneLight(LANE_COLORS.blue));
    on.forEach((c, i) => expect(c).toBeGreaterThanOrEqual(beside[i]));
    expect(on[0]).toBeGreaterThan(beside[0] + 0.2);
    expect(vivid(on)).toBeGreaterThan(0.25);
  });

  it('are premultiplied and cover by their alpha, on the screen and in the bloom’s buffer', () => {
    expect(LIGHT_OVER.blendSrc).toBe(THREE.OneFactor);
    expect(LIGHT_OVER.blendDst).toBe(THREE.OneMinusSrcAlphaFactor);
    expect(SCREEN_LIGHT_GLSL).toContain(LIGHT_COVER.toFixed(2));
    for (const fragment of [SHOCKWAVE_FRAGMENT, PILLAR_FRAGMENT, FLARE_FRAGMENT, JUDGE_RIPPLE_FRAGMENT, KEY_BEAM_FRAGMENT]) {
      expect(fragment).toContain('outColor = lightOut(');
    }
  });

  it('draws a halo’s picture the same way: its shader still has the lines that are replaced', () => {
    const chunk = '#include <premultiplied_alpha_fragment>';
    const shader = { uniforms: {}, vertexShader: '', fragmentShader: THREE.ShaderLib.basic.fragmentShader };
    expect(shader.fragmentShader).toContain(chunk);
    const material = haloMaterial({ transparent: true });
    material.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, null as unknown as THREE.WebGLRenderer);
    expect(shader.fragmentShader).not.toContain(chunk);
    expect(shader.fragmentShader).toContain('gl_FragColor.rgb *= gl_FragColor.a;');
    expect(material.blendDst).toBe(THREE.OneMinusSrcAlphaFactor);
    material.dispose();
  });
});

describe('the stage showing through a surface', () => {
  /** What the screen holds after the surface (its colour, opaque) is drawn over what is behind: premultiplied colour and coverage. */
  const drawn = (material: THREE.Material, own: number, behind: number, covered: number) => {
    const share = material.blendAlpha;
    const factor = (f: number | null) => ({ [THREE.OneFactor]: 1, [THREE.ConstantAlphaFactor]: share, [THREE.OneMinusConstantAlphaFactor]: 1 - share })[f as number]!;
    return {
      light: Math.min(1, own * factor(material.blendSrc) + behind * factor(material.blendDst)),
      alpha: factor(material.blendSrcAlpha) + covered * factor(material.blendDstAlpha),
    };
  };

  it('keeps the surface’s own colours whole, and lightens it by no more than the share however light the stage is', () => {
    const material = clearTo(new THREE.MeshBasicMaterial(), 0.35);
    expect(material.blending).toBe(THREE.CustomBlending);
    expect(drawn(material, 0.2, 0, 1).light).toBeCloseTo(0.2, 6);
    expect(drawn(material, 0.2, 1, 1).light).toBeCloseTo(0.55, 6);
    // over the HDR stage the canvas stays opaque; over a clear one, the page behind it shows through by the same share
    expect(drawn(material, 0.2, 0.5, 1).alpha).toBeCloseTo(1, 6);
    expect(1 - drawn(material, 0.2, 0, 0).alpha).toBeCloseTo(0.35, 6);
    material.dispose();
  });

  it('holds a flash of the stage back: the light that comes through stays about what it was', () => {
    // (the flash as the stage adds it, on a picture of middling light, both as the screen shows them)
    const shown = (linear: number) => Math.min(1, 1.055 * linear ** (1 / 2.4) - 0.055);
    const through = (flash: number) => clearShare(0.35, flash) * shown(0.1 + 1.15 * flash);
    expect(clearShare(0.35, 0)).toBe(0.35);
    for (const flash of [0.1, 0.2, 0.3, 0.45, 0.55, 0.7]) {
      expect(through(flash), String(flash)).toBeLessThan(through(0) + 0.05);
      expect(through(flash), String(flash)).toBeGreaterThan(through(0) - 0.05);
    }
  });
});
