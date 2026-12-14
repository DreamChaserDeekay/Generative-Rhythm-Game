import * as THREE from 'three';
import { MASK_LANES } from './impactMask';

const EMPTY_ZONES = new Float32Array(MASK_LANES * 3);

/**
 * GPU Instanced 3D Velocity-Stretched Spark Particle System (Phase 2).
 *
 * Uses a single 1,024-particle `InstancedBufferGeometry` shared between two zero-copy meshes:
 *   - `sceneMesh`  -> rendered directly on the default sRGB framebuffer (crisp needle core).
 *   - `bloomMesh`  -> rendered into 1/2-res linear HalfFloat `bloomScene` (lush Dual-Kawase HDR glow).
 *
 * All 3D ballistic integration (exponential air drag + gravity) and screen-space velocity stretching
 * run 100% on the GPU in the GLSL 300 es vertex shader (1 draw call for all 1,024 sparks, zero GC).
 * When no sparks are alive (`nowSec > latestEndSec`), both meshes auto-hide (`visible = false`) for 0 cost.
 */

export const SPARK_CAPACITY = 1024;

export interface SparkBurstOptions {
  /** World spawn position (laneX, y, judgeZ). */
  x: number;
  y: number;
  z: number;
  /** Number of sparks to emit into the ring buffer. */
  count: number;
  /** RGB tint (0..1 linear/sRGB hex). */
  color: number;
  /** Secondary lift toward white/gold (0..1). */
  coreMix: number;
  /** Min/max initial 3D speed (track units / sec). */
  speedMin: number;
  speedMax: number;
  /** Base upward Y velocity bias (positive = shoots up in 3D, negative = miss shards fall). */
  upBias: number;
  /** Horizontal spread width across the lane (track units). */
  spreadX: number;
  /** Min/max particle lifetime (seconds). */
  lifeMin: number;
  lifeMax: number;
  /** Base particle screen size (world-scaled). */
  size: number;
  /** Downward gravity acceleration (units / sec^2). */
  gravity: number;
  /** Current clock time (seconds). */
  nowSec: number;
}

export const SPARK_VERTEX = `precision highp float;

in vec3 position;
in vec2 uv;
in vec3 aOrigin;
in vec3 aVel;
in vec3 aColor;
in vec4 aLife;

uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform float uTime;
uniform float uAspect;
uniform float uSizeScale;
uniform vec3 uReadZones[${MASK_LANES}];

out vec2 vUv;
out vec3 vColor;
out float vFade;
out float vHot;

void main() {
  float age = uTime - aLife.x;
  float dur = aLife.y;
  if (dur <= 0.001 || age < 0.0 || age >= dur) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vUv = vec2(0.0);
    vColor = vec3(0.0);
    vFade = 0.0;
    vHot = 0.0;
    return;
  }

  float t = age / dur;
  // Analytical exponential air drag + gravity in 3D space
  const float k = 2.6;
  float drag = (1.0 - exp(-k * age)) / k;
  float grav = aLife.w;
  vec3 pos = aOrigin + aVel * drag + vec3(0.0, -0.5 * grav * age * age, 0.0);
  // Keep sparks cleanly above the track floor on downward arc
  pos.y = max(pos.y, 0.02);
  vec3 vel = aVel * exp(-k * age) + vec3(0.0, -grav * age, 0.0);

  vec4 clip0 = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  vec4 clip1 = projectionMatrix * modelViewMatrix * vec4(pos + vel * 0.036, 1.0);
  if (clip0.w <= 0.001) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vUv = vec2(0.0);
    vColor = vec3(0.0);
    vFade = 0.0;
    vHot = 0.0;
    return;
  }

  vec2 ndc0 = clip0.xy / clip0.w;
  vec2 ndc1 = clip1.xy / max(clip1.w, 0.001);
  vec2 delta = (ndc1 - ndc0) * vec2(uAspect, 1.0);
  float spd = length(delta);
  vec2 dir = spd > 1e-4 ? delta / spd : vec2(0.0, 1.0);
  vec2 perp = vec2(-dir.y, dir.x);

  // Screen-space velocity-stretched needle dimensions (perspective-aware via clip0.w)
  // A spark can drift into another key. Protect the lane it actually crosses, not its emitter.
  float guard = 0.0;
  for (int i = 0; i < ${MASK_LANES}; i++) {
    vec3 zone = uReadZones[i];
    float fringe = abs(pos.x - zone.x) - zone.y;
    guard = max(guard, zone.z * (1.0 - smoothstep(0.0, 0.38, fringe)));
  }
  float base = aLife.z * uSizeScale * (1.0 - 0.52 * guard) / max(clip0.w * 0.14, 0.65);
  float halfLen = clamp(base * (1.35 + spd * 11.5), base * 1.2, 0.16);
  float halfWid = clamp(base * 0.36 * (1.0 - 0.35 * t), 0.0018, 0.022);

  vec2 offset = (dir * (position.x * 2.0 * halfLen) + perp * (position.y * 2.0 * halfWid)) * vec2(1.0 / max(uAspect, 0.1), 1.0);
  gl_Position = vec4(clip0.xy + offset * clip0.w, clip0.z, clip0.w);

  vUv = uv;
  vColor = aColor;
  // Crisp ignition + smooth quadratic tail fade + subtle high-frequency diamond glint
  float glint = 0.82 + 0.18 * sin(age * 48.0 + aLife.x * 19.0);
  vFade = smoothstep(0.0, 0.06, t) * pow(1.0 - t, 1.55) * glint * (1.0 - 0.985 * guard);
  vHot = pow(1.0 - t, 2.2);
}`;

export const SPARK_FRAGMENT = `precision highp float;

in vec2 vUv;
in vec3 vColor;
in float vFade;
in float vHot;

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
  if (vFade <= 0.002) discard;
  // Aerodynamic tapered spark streak: sharpest at leading head (vUv.x ~ 0.65), tapering smoothly along tail
  vec2 p = vUv * 2.0 - 1.0;
  float along = p.x;
  float across = p.y / max(0.35, 1.0 - 0.55 * abs(along));
  float dist2 = along * along * 0.92 + across * across * 2.4;
  float core = exp(-dist2 * 5.2);
  float halo = exp(-dist2 * 1.65) * 0.52;
  float shape = (core + halo) * smoothstep(1.0, 0.65, abs(along)) * smoothstep(1.0, 0.55, abs(p.y));
  if (shape <= 0.004) discard;

  vec3 col = mix(vColor, vec3(1.0), clamp(core * (0.45 + 0.45 * vHot), 0.0, 0.92));
  vec3 lit = col * (shape * vFade * uGain);
  if (uOutputSrgb > 0.5) {
    vec3 s = linearToSrgb(lit);
    outColor = vec4(s, clamp(max(s.r, max(s.g, s.b)), 0.0, 1.0));
  } else {
    outColor = vec4(lit, 1.0);
  }
}`;

export class SparkField {
  readonly sceneMesh: THREE.Mesh;
  readonly bloomMesh: THREE.Mesh;
  private readonly geometry: THREE.InstancedBufferGeometry;
  private readonly sceneMat: THREE.RawShaderMaterial;
  private readonly bloomMat: THREE.RawShaderMaterial;
  private readonly origins = new Float32Array(SPARK_CAPACITY * 3);
  private readonly vels = new Float32Array(SPARK_CAPACITY * 3);
  private readonly colors = new Float32Array(SPARK_CAPACITY * 3);
  private readonly lifes = new Float32Array(SPARK_CAPACITY * 4);
  private readonly originAttr: THREE.InstancedBufferAttribute;
  private readonly velAttr: THREE.InstancedBufferAttribute;
  private readonly colorAttr: THREE.InstancedBufferAttribute;
  private readonly lifeAttr: THREE.InstancedBufferAttribute;
  private readonly colorScratch = new THREE.Color();

  private cursor = 0;
  private latestEndSec = -Infinity;
  private emittedTotal = 0;
  private rngState = 0x51a9c37d;
  private dirty = false;

  constructor() {
    this.geometry = new THREE.InstancedBufferGeometry();
    this.geometry.instanceCount = SPARK_CAPACITY;
    this.geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3),
    );
    this.geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
    this.geometry.setIndex([0, 1, 2, 0, 2, 3]);

    this.originAttr = new THREE.InstancedBufferAttribute(this.origins, 3);
    this.velAttr = new THREE.InstancedBufferAttribute(this.vels, 3);
    this.colorAttr = new THREE.InstancedBufferAttribute(this.colors, 3);
    this.lifeAttr = new THREE.InstancedBufferAttribute(this.lifes, 4);
    this.originAttr.setUsage(THREE.DynamicDrawUsage);
    this.velAttr.setUsage(THREE.DynamicDrawUsage);
    this.colorAttr.setUsage(THREE.DynamicDrawUsage);
    this.lifeAttr.setUsage(THREE.DynamicDrawUsage);

    this.geometry.setAttribute('aOrigin', this.originAttr);
    this.geometry.setAttribute('aVel', this.velAttr);
    this.geometry.setAttribute('aColor', this.colorAttr);
    this.geometry.setAttribute('aLife', this.lifeAttr);

    const makeMat = (outputSrgb: boolean) =>
      new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: SPARK_VERTEX,
        fragmentShader: SPARK_FRAGMENT,
        uniforms: {
          uTime: { value: 0 },
          uAspect: { value: 16 / 9 },
          uSizeScale: { value: 1 },
          uReadZones: { value: EMPTY_ZONES },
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

    this.sceneMesh = new THREE.Mesh(this.geometry, this.sceneMat);
    this.sceneMesh.frustumCulled = false;
    // Strictly under falling notes (4) and SUDDEN+/HIDDEN+ covers (9) so oncoming notes stay razor sharp
    this.sceneMesh.renderOrder = 2.98;
    this.sceneMesh.visible = false;

    this.bloomMesh = new THREE.Mesh(this.geometry, this.bloomMat);
    this.bloomMesh.frustumCulled = false;
    this.bloomMesh.visible = false;
  }

  /** Total sparks emitted since last reset (for telemetry & testing). */
  get emittedCount(): number {
    return this.emittedTotal;
  }

  /** Whether any sparks are currently alive on screen. */
  get hasActive(): boolean {
    return this.sceneMesh.visible;
  }

  private rand(): number {
    this.rngState = (Math.imul(this.rngState, 1664525) + 1013904223) >>> 0;
    return this.rngState / 4294967296;
  }

  /** Emits a deterministic 3D ballistic burst of velocity-stretched sparks into the 1,024-slot GPU ring buffer. */
  emitBurst(o: SparkBurstOptions): void {
    const count = Math.max(0, Math.min(SPARK_CAPACITY, Math.round(o.count)));
    if (count === 0) return;

    this.colorScratch.setHex(o.color);
    const cr = this.colorScratch.r;
    const cg = this.colorScratch.g;
    const cb = this.colorScratch.b;

    for (let i = 0; i < count; i++) {
      const slot = this.cursor;
      this.cursor = (this.cursor + 1) % SPARK_CAPACITY;
      const i3 = slot * 3;
      const i4 = slot * 4;

      const jitterX = (this.rand() - 0.5) * o.spreadX;
      const jitterZ = (this.rand() - 0.5) * 0.24;
      this.origins[i3] = o.x + jitterX;
      this.origins[i3 + 1] = o.y + this.rand() * 0.08;
      this.origins[i3 + 2] = o.z + jitterZ;

      // Wide diagonal V-fan 3D spray: balanced left/right arcs biased slightly toward player so the oncoming note lane stays clear
      const side = (i & 1) === 0 ? 1 : -1;
      const speed = o.speedMin + (o.speedMax - o.speedMin) * Math.pow(this.rand(), 0.72);
      const horiz = speed * (0.55 + 0.55 * this.rand());
      const vx = side * horiz * (0.58 + 0.52 * this.rand());
      const vz = horiz * (this.rand() < 0.72 ? 0.14 + 0.36 * this.rand() : -0.18 * this.rand());
      const vy = o.upBias * (0.42 + 0.52 * this.rand()) + (this.rand() - 0.35) * speed * 0.24;

      this.vels[i3] = vx;
      this.vels[i3 + 1] = vy;
      this.vels[i3 + 2] = vz;

      const lift = o.coreMix * (0.35 + 0.65 * this.rand());
      this.colors[i3] = cr + (1 - cr) * lift;
      this.colors[i3 + 1] = cg + (1 - cg) * lift;
      this.colors[i3 + 2] = cb + (1 - cb) * lift;

      const dur = o.lifeMin + (o.lifeMax - o.lifeMin) * this.rand();
      const size = o.size * (0.62 + 0.78 * this.rand());
      this.lifes[i4] = o.nowSec;
      this.lifes[i4 + 1] = dur;
      this.lifes[i4 + 2] = size;
      this.lifes[i4 + 3] = o.gravity * (0.8 + 0.4 * this.rand());

      const endSec = o.nowSec + dur;
      if (endSec > this.latestEndSec) this.latestEndSec = endSec;
    }

    this.emittedTotal += count;
    this.dirty = true;
  }

  /** Syncs GPU buffers & uniforms for the current frame; hides both meshes automatically when idle. */
  update(nowSec: number, aspect: number, sizeScale: number, sceneGain: number, bloomGain: number, zones = EMPTY_ZONES): void {
    this.sceneMat.uniforms.uReadZones.value = zones;
    this.bloomMat.uniforms.uReadZones.value = zones;
    if (this.dirty) {
      this.originAttr.needsUpdate = true;
      this.velAttr.needsUpdate = true;
      this.colorAttr.needsUpdate = true;
      this.lifeAttr.needsUpdate = true;
      this.dirty = false;
    }
    const alive = nowSec <= this.latestEndSec + 0.02;
    this.sceneMesh.visible = alive && sceneGain > 0.005;
    this.bloomMesh.visible = alive && bloomGain > 0.005;
    if (!alive) return;

    this.sceneMat.uniforms.uTime.value = nowSec;
    this.sceneMat.uniforms.uAspect.value = aspect;
    this.sceneMat.uniforms.uSizeScale.value = sizeScale;
    this.sceneMat.uniforms.uGain.value = sceneGain;

    this.bloomMat.uniforms.uTime.value = nowSec;
    this.bloomMat.uniforms.uAspect.value = aspect;
    this.bloomMat.uniforms.uSizeScale.value = sizeScale;
    this.bloomMat.uniforms.uGain.value = bloomGain;
  }

  /** Clears all live sparks immediately (e.g. song restart). */
  reset(): void {
    this.lifes.fill(0);
    this.lifeAttr.needsUpdate = true;
    this.latestEndSec = -Infinity;
    this.cursor = 0;
    this.emittedTotal = 0;
    this.dirty = false;
    this.sceneMesh.visible = false;
    this.bloomMesh.visible = false;
  }

  dispose(): void {
    this.geometry.dispose();
    this.sceneMat.dispose();
    this.bloomMat.dispose();
  }
}
