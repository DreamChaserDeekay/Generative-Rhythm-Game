import * as THREE from 'three';

/**
 * Localized Judge-Line Plasma Ripple Wave Overlay (Phase 2).
 *
 * Injects traveling plasma energy waves along the judge line's horizontal axis whenever a lane is struck
 * (up to 12 concurrent waves in a GPU uniform ring buffer, with constructive interference on chords).
 *
 * Geometry is strictly static at `y = LINE_Y` inside `judgeGroup` — pure additive luminance modulation,
 * NEVER displacing or warping the judge line (0.000 px movement). Auto-hides when no ripple is active
 * so idle frames have 0 draw calls and 0/255 diff on SDR notes & gears.
 */

export const RIPPLE_SLOTS = 12;
export const RIPPLE_DURATION_SEC = 0.42;
export const RIPPLE_SPEED_WIDTHS_PER_SEC = 1.95;

const RIPPLE_VERTEX = `precision highp float;
in vec3 position;
in vec2 uv;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

export const JUDGE_RIPPLE_FRAGMENT = `precision highp float;
in vec2 vUv;

uniform float uTime;
uniform vec4 uRipples[${RIPPLE_SLOTS}];
uniform vec3 uRippleColors[${RIPPLE_SLOTS}];
uniform float uGain;
uniform float uOutputSrgb;

out vec4 outColor;

vec3 linearToSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}

void main() {
  // Tight Gaussian cross-section centered strictly on the judge line (vUv.y = 0.5)
  float dy = (vUv.y - 0.5) * 2.0;
  float coreBand = exp(-dy * dy * 11.5);
  float glowBand = exp(-dy * dy * 3.0) * 0.55;
  float edgeMask = smoothstep(0.0, 0.03, vUv.x) * smoothstep(1.0, 0.97, vUv.x);

  vec3 accum = vec3(0.0);
  float hot = 0.0;

  for (int i = 0; i < ${RIPPLE_SLOTS}; i++) {
    vec4 r = uRipples[i];
    float strength = r.z;
    if (strength <= 0.001) continue;
    float age = uTime - r.y;
    if (age < 0.0 || age >= ${RIPPLE_DURATION_SEC.toFixed(2)}) continue;

    float t = age / ${RIPPLE_DURATION_SEC.toFixed(2)};
    float dist = abs(vUv.x - r.x);
    float front = age * ${RIPPLE_SPEED_WIDTHS_PER_SEC.toFixed(2)};
    float crestWidth = 0.034 + 0.036 * t;
    float wave = exp(-pow((dist - front) / crestWidth, 2.0)) * pow(1.0 - t, 1.35);
    // Localized hot ignition right at the struck lane's X coordinate
    float originFlash = exp(-pow(dist / 0.085, 2.0)) * exp(-age * 13.5);
    float pulse = (wave * 1.15 + originFlash * 1.35) * strength;

    vec3 col = uRippleColors[i];
    float whiteLift = r.w > 0.5 ? 0.12 : clamp(pulse * 0.55, 0.0, 0.85);
    accum += mix(col, vec3(1.0), whiteLift) * pulse;
    hot += originFlash * strength * (1.0 - r.w * 0.8);
  }

  float lum = max(accum.r, max(accum.g, accum.b));
  if (lum <= 0.004) discard;

  // Core line plasma + soft vertical glow feathering
  vec3 lit = (accum * (coreBand * 1.25 + glowBand) + vec3(hot * coreBand * 0.45)) * (edgeMask * uGain);
  if (uOutputSrgb > 0.5) {
    vec3 s = linearToSrgb(lit);
    outColor = vec4(s, clamp(max(s.r, max(s.g, s.b)), 0.0, 1.0));
  } else {
    outColor = vec4(lit, 1.0);
  }
}`;

export class JudgeRippleFx {
  readonly sceneMesh: THREE.Mesh;
  readonly bloomMesh: THREE.Mesh;
  private readonly sceneMat: THREE.RawShaderMaterial;
  private readonly bloomMat: THREE.RawShaderMaterial;
  private readonly ripples: THREE.Vector4[];
  private readonly colors: THREE.Vector3[];
  private readonly colorScratch = new THREE.Color();
  private readonly enabled: boolean;
  private readonly reducedFlash: boolean;

  private cursor = 0;
  private latestEndSec = -Infinity;
  private triggeredCount = 0;

  constructor(geometry: THREE.BufferGeometry, enabled: boolean, reducedFlash: boolean) {
    this.enabled = enabled;
    this.reducedFlash = reducedFlash;
    this.ripples = Array.from({ length: RIPPLE_SLOTS }, () => new THREE.Vector4(0.5, -100, 0, 0));
    this.colors = Array.from({ length: RIPPLE_SLOTS }, () => new THREE.Vector3(0.22, 0.89, 1));

    const makeMat = (outputSrgb: boolean) =>
      new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: RIPPLE_VERTEX,
        fragmentShader: JUDGE_RIPPLE_FRAGMENT,
        uniforms: {
          uTime: { value: 0 },
          uRipples: { value: this.ripples },
          uRippleColors: { value: this.colors },
          uGain: { value: 1 },
          uOutputSrgb: { value: outputSrgb ? 1 : 0 },
        },
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      });

    this.sceneMat = makeMat(true);
    this.bloomMat = makeMat(false);

    this.sceneMesh = new THREE.Mesh(geometry, this.sceneMat);
    this.sceneMesh.renderOrder = 9.56;
    this.sceneMesh.visible = false;

    this.bloomMesh = new THREE.Mesh(geometry, this.bloomMat);
    this.bloomMesh.visible = false;
  }

  /** Number of ripples injected since last reset (for testing). */
  get count(): number {
    return this.triggeredCount;
  }

  /** Whether any ripple wave is currently visible. */
  get hasActive(): boolean {
    return this.sceneMesh.visible;
  }

  /** Injects an outward-propagating plasma ripple along the judge line at normalized `originU` in [0..1]. */
  trigger(originU: number, colorHex: number, strength: number, isMiss: boolean, perfNow: number): void {
    if (!this.enabled || strength <= 0.005) return;
    const nowSec = perfNow / 1000;
    const clampedU = Math.min(1, Math.max(0, originU));
    const slot = this.cursor;
    this.cursor = (this.cursor + 1) % RIPPLE_SLOTS;

    this.ripples[slot].set(clampedU, nowSec, strength, isMiss ? 1 : 0);
    this.colorScratch.setHex(colorHex);
    this.colors[slot].set(this.colorScratch.r, this.colorScratch.g, this.colorScratch.b);
    this.latestEndSec = Math.max(this.latestEndSec, nowSec + RIPPLE_DURATION_SEC);
    this.triggeredCount++;
  }

  /** Syncs transforms & shader uniforms; auto-hides when all waves have finished. */
  update(
    perfNow: number,
    width: number,
    depth: number,
    judgeZ: number,
    lineY: number,
    judgeVisible: boolean,
    judgeScaleX: number,
    hdrActive: boolean,
    emissiveScale: number,
  ): void {
    const nowSec = perfNow / 1000;
    const alive = this.enabled && judgeVisible && nowSec <= this.latestEndSec + 0.02;
    this.sceneMesh.visible = alive;
    // In reducedFlash mode, suppress HDR ripple bloom to preserve WCAG 2.3.1 10-degree flash area headroom
    const bloomGain = hdrActive && !this.reducedFlash ? emissiveScale * 1.05 : 0;
    this.bloomMesh.visible = alive && bloomGain > 0.005;
    if (!alive) return;

    this.sceneMesh.position.set(0, lineY + 0.002, 0);
    this.sceneMesh.scale.set(width, 1, depth);
    this.sceneMat.uniforms.uTime.value = nowSec;
    this.sceneMat.uniforms.uGain.value = this.reducedFlash ? 0.24 : 0.92;

    // bloomMesh lives in bloomScene root (not inside judgeGroup), so apply judgeZ & judgeScaleX explicitly
    this.bloomMesh.position.set(0, lineY + 0.002, judgeZ);
    this.bloomMesh.scale.set(width * judgeScaleX, 1, depth);
    this.bloomMat.uniforms.uTime.value = nowSec;
    this.bloomMat.uniforms.uGain.value = bloomGain;
  }

  reset(): void {
    for (const r of this.ripples) r.set(0.5, -100, 0, 0);
    this.latestEndSec = -Infinity;
    this.cursor = 0;
    this.triggeredCount = 0;
    this.sceneMesh.visible = false;
    this.bloomMesh.visible = false;
  }

  dispose(): void {
    this.sceneMesh.removeFromParent();
    this.bloomMesh.removeFromParent();
    this.sceneMat.dispose();
    this.bloomMat.dispose();
  }
}
