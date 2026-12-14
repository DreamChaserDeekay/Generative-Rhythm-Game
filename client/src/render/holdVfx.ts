import * as THREE from 'three';
import type { ImpactMask } from './impactMask';
import type { VfxTextureSet } from './vfxTextures';

/**
 * Phase 7C Real-Time 3D Volumetric Hold Vortex & Helical Energy Column (`holdVfx.ts`).
 *
 * Elevates sustained long-note holds from flat 2D loops to commercial SDVX / EZ2ON volumetric
 * 3D containment energy while strictly preserving note readability, covers, and accessibility:
 *
 *   1. 3D Floor Plasma Vortex Ring (`renderOrder = 2.86`, strictly under notes `4` & covers `9`)
 *      Counter-rotating helical plasma rings + Voronoi caustics anchored flush at `(laneX, 0.026, judgeZ)`.
 *   2. 3D Vertical Helical Energy Column (`renderOrder = 2.88`, strictly under notes `4` & covers `9`)
 *      Compact, Fresnel-rimmed hollow tapered cylinder with twin ascending helical plasma ribbons
 *      and upward-traveling combo-tick shock pulses. Its center stays hollow/translucent via Fresnel
 *      attenuation so oncoming notes keep >= 7:1 WCAG contrast.
 *   3. Dual-Pass Selective HDR Bloom
 *      Mirrors subtle emissive energy into `bloomScene` when HDR post-processing is active, staying
 *      0/255 invisible when idle or when `hitEffectSize === 'off'`.
 *   4. Accessibility Invariants
 *      - `still` (`prefers-reduced-motion`): hides 3D column, freezes `uTime = 0` & `uTickKick = 0` (0/255 motion).
 *      - `reducedFlash`: hides 3D column, calms floor vortex to a static low-gain (`0.26x`) halo.
 *      - `moving = false` (paused / static probes): freezes `uTime` cleanly with zero wall-clock drift.
 */

export interface HoldLaneSlotSpec {
  lane: number;
  x: number;
  width: number;
  over: boolean;
  color: number;
}

export interface HoldVfxStats {
  activeHolds: number;
  activeColumns: number;
  activeReleases: number;
  totalTicks: number;
  totalReleases: number;
  lastTickLane: number;
}

/** Pure shader-gain profile used by both `HoldVfxSystem` and unit tests. */
export interface HoldVfxProfile {
  ringGain: number;
  columnGain: number;
  columnVisible: boolean;
  animate: boolean;
  tickScale: number;
}

export function computeHoldVfxProfile(
  sizeScale: number,
  still: boolean,
  reducedFlash: boolean,
  feverLevel: number,
): HoldVfxProfile {
  if (sizeScale <= 0) {
    return { ringGain: 0, columnGain: 0, columnVisible: false, animate: false, tickScale: 0 };
  }
  const fev = Math.max(0, Math.min(1, feverLevel));
  if (still) {
    return { ringGain: 0.24, columnGain: 0, columnVisible: false, animate: false, tickScale: 0 };
  }
  if (reducedFlash) {
    return { ringGain: 0.26, columnGain: 0, columnVisible: false, animate: false, tickScale: 0 };
  }
  return {
    ringGain: 0.72 * (1 + fev * 0.14),
    columnGain: 0.52 * (1 + fev * 0.18),
    columnVisible: true,
    animate: true,
    tickScale: 1,
  };
}

const VORTEX_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const VORTEX_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uRingTex;
  uniform sampler2D uNoiseTex;
  uniform vec3 uColor;
  uniform float uTime;
  uniform float uGain;
  uniform float uTick;
  uniform float uRelease;
  varying vec2 vUv;

  void main() {
    if (uGain <= 0.001) discard;
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    if (r > 1.0) discard;

    float ang = atan(p.y, p.x);

    // Phase 3: Clean geometric fold-in dissolve when a long note finishes cleanly
    if (uRelease > 0.001) {
      float rel = clamp(uRelease, 0.0, 1.0);
      float ease = 1.0 - pow(1.0 - rel, 2.6);
      float foldR = mix(0.68, 0.14, ease);
      float ring = exp(-pow((r - foldR) * 8.5, 2.0));
      // 4-point diamond fold petals converging toward the lane key center
      float diamond = abs(p.x) + abs(p.y);
      float petal = exp(-pow((diamond - mix(0.76, 0.18, ease)) * 9.5, 2.0)) * 0.72;
      float coreSpark = exp(-r * r * 18.0) * smoothstep(0.15, 0.75, rel) * (1.0 - rel) * 0.85;
      float fade = (1.0 - smoothstep(0.55, 1.0, rel)) * smoothstep(1.0, 0.78, r);
      float energy = (ring + petal + coreSpark) * fade * uGain;
      if (energy <= 0.004) discard;
      vec3 col = mix(uColor, vec3(1.0), clamp(coreSpark * 0.65 + petal * 0.35, 0.0, 0.82));
      gl_FragColor = vec4(col * energy, clamp(energy, 0.0, 1.0));
      return;
    }

    // Counter-rotating helical plasma spiral arms + caustic noise
    float spiralA = 0.5 + 0.5 * sin(ang * 3.0 + r * 9.5 - uTime * 6.5);
    float spiralB = 0.5 + 0.5 * sin(ang * 5.0 - r * 7.0 + uTime * 4.2);

    vec2 uvSpinA = vec2(
      p.x * cos(uTime * 2.4) - p.y * sin(uTime * 2.4),
      p.x * sin(uTime * 2.4) + p.y * cos(uTime * 2.4)
    ) * 0.5 + 0.5;
    vec2 uvSpinB = vec2(
      p.x * cos(-uTime * 1.7) - p.y * sin(-uTime * 1.7),
      p.x * sin(-uTime * 1.7) + p.y * cos(-uTime * 1.7)
    ) * 0.5 + 0.5;

    float ringSample = texture2D(uRingTex, uvSpinA).r;
    float noiseSample = texture2D(uNoiseTex, uvSpinB * 1.4).r;

    // Hollow-center energy containment torus peaking around r = 0.52..0.78
    float torus = exp(-pow((r - (0.62 + uTick * 0.07)) * 5.2, 2.0));
    float innerRim = exp(-pow((r - 0.34) * 7.5, 2.0)) * 0.65;
    float outerFade = smoothstep(1.0, 0.72, r);
    float centerClear = smoothstep(0.08, 0.28, r);

    float energy = (torus * (0.62 + 0.38 * spiralA) + innerRim * (0.55 + 0.45 * spiralB)) * (0.68 + 0.32 * noiseSample);
    energy += ringSample * torus * 0.48;
    energy *= outerFade * centerClear * uGain * (1.0 + uTick * 0.38);

    vec3 col = mix(uColor, vec3(1.0), clamp(innerRim * 0.58 + uTick * 0.24, 0.0, 0.72));
    gl_FragColor = vec4(col * energy, clamp(energy, 0.0, 1.0));
  }
`;

const COLUMN_VERT = /* glsl */ `
  varying vec2 vUv;
  varying float vFresnel;
  void main() {
    vUv = uv;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vec3 n = normalize(normalMatrix * normal);
    vec3 v = normalize(-mvPos.xyz);
    // Fresnel rim: center stays nearly transparent so oncoming notes stay crisp; edges glow brightly
    vFresnel = pow(1.0 - abs(dot(n, v)), 1.65);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const COLUMN_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uNoiseTex;
  uniform vec3 uColor;
  uniform float uTime;
  uniform float uGain;
  uniform float uTickPhase;
  varying vec2 vUv;
  varying float vFresnel;

  void main() {
    if (uGain <= 0.001) discard;
    float y = vUv.y;
    // Soft fade at both base and top cap so cylinder never looks clipped
    float vEnv = smoothstep(0.0, 0.14, y) * pow(1.0 - y, 1.35);

    // Twin ascending helical plasma ribbons wrapping around the containment cylinder
    float ang = vUv.x * 6.2831853;
    float helixA = pow(0.5 + 0.5 * sin(ang * 2.0 - y * 9.5 - uTime * 8.2), 2.4);
    float helixB = pow(0.5 + 0.5 * sin(ang * 3.0 + y * 6.5 - uTime * 5.8), 3.0) * 0.72;
    float caustic = texture2D(uNoiseTex, vec2(vUv.x * 2.0 + uTime * 0.18, y * 1.6 - uTime * 1.45)).r;

    // Traveling combo-tick shock ring racing from base (y=0) to top (y=1)
    float tickWave = 0.0;
    if (uTickPhase >= 0.0 && uTickPhase < 1.0) {
      tickWave = exp(-pow((y - uTickPhase) * 9.0, 2.0)) * (1.0 - uTickPhase) * 0.9;
    }

    float rim = 0.22 + 0.78 * vFresnel;
    float energy = (helixA * 0.55 + helixB * 0.42 + caustic * 0.28 + tickWave) * rim * vEnv * uGain;
    vec3 col = mix(uColor, vec3(1.0), clamp(tickWave * 0.65 + helixA * 0.25, 0.0, 0.75));
    gl_FragColor = vec4(col * energy, clamp(energy, 0.0, 1.0));
  }
`;

interface HoldSlot {
  lane: number;
  x: number;
  width: number;
  over: boolean;
  color: THREE.Color;
  env: number;
  tickStartMs: number;
  releaseStartMs: number;
  ringScene: THREE.Mesh;
  ringBloom: THREE.Mesh;
  ringSceneMat: THREE.ShaderMaterial;
  ringBloomMat: THREE.ShaderMaterial;
  colScene: THREE.Mesh;
  colBloom: THREE.Mesh;
  colSceneMat: THREE.ShaderMaterial;
  colBloomMat: THREE.ShaderMaterial;
}

const TICK_DUR_MS = 220;
const RELEASE_DUR_MS = 180;

export class HoldVfxSystem {
  private readonly slots: HoldSlot[] = [];
  private readonly ringGeo: THREE.PlaneGeometry;
  private readonly colGeo: THREE.CylinderGeometry;
  private sizeScale = 1;
  private reducedFlash: boolean;
  private readonly still: boolean;
  private timeSec = 0;
  private lastPerfMs = -1;
  private activeHolds = 0;
  private activeColumns = 0;
  private activeReleases = 0;
  private totalTicks = 0;
  private totalReleases = 0;
  private lastTickLane = -1;

  constructor(
    scene: THREE.Scene,
    bloomScene: THREE.Scene,
    textures: VfxTextureSet,
    lanes: readonly HoldLaneSlotSpec[],
    opts: { reducedFlash: boolean; still: boolean; sizeScale?: number },
  ) {
    this.reducedFlash = opts.reducedFlash;
    this.still = opts.still;
    this.sizeScale = opts.sizeScale ?? 1;

    this.ringGeo = new THREE.PlaneGeometry(1, 1);
    this.ringGeo.rotateX(-Math.PI / 2);

    this.colGeo = new THREE.CylinderGeometry(0.42, 0.56, 1.0, 24, 1, true);
    this.colGeo.translate(0, 0.5, 0);

    const makeRingMat = (color: THREE.Color) =>
      new THREE.ShaderMaterial({
        vertexShader: VORTEX_VERT,
        fragmentShader: VORTEX_FRAG,
        uniforms: {
          uRingTex: { value: textures.ring },
          uNoiseTex: { value: textures.noise },
          uColor: { value: color.clone() },
          uTime: { value: 0 },
          uGain: { value: 0 },
          uTick: { value: 0 },
          uRelease: { value: 0 },
        },
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
      });

    const makeColMat = (color: THREE.Color) =>
      new THREE.ShaderMaterial({
        vertexShader: COLUMN_VERT,
        fragmentShader: COLUMN_FRAG,
        uniforms: {
          uNoiseTex: { value: textures.noise },
          uColor: { value: color.clone() },
          uTime: { value: 0 },
          uGain: { value: 0 },
          uTickPhase: { value: -1 },
        },
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
        side: THREE.DoubleSide,
      });

    for (const spec of lanes) {
      const color = new THREE.Color(spec.color);
      const ringSceneMat = makeRingMat(color);
      const ringBloomMat = makeRingMat(color);
      const colSceneMat = makeColMat(color);
      const colBloomMat = makeColMat(color);

      const ringScene = new THREE.Mesh(this.ringGeo, ringSceneMat);
      ringScene.renderOrder = 2.86;
      ringScene.visible = false;
      scene.add(ringScene);

      const ringBloom = new THREE.Mesh(this.ringGeo, ringBloomMat);
      ringBloom.renderOrder = 2.86;
      ringBloom.visible = false;
      bloomScene.add(ringBloom);

      const colScene = new THREE.Mesh(this.colGeo, colSceneMat);
      colScene.renderOrder = 2.88;
      colScene.visible = false;
      scene.add(colScene);

      const colBloom = new THREE.Mesh(this.colGeo, colBloomMat);
      colBloom.renderOrder = 2.88;
      colBloom.visible = false;
      bloomScene.add(colBloom);

      this.slots.push({
        lane: spec.lane,
        x: spec.x,
        width: spec.width,
        over: spec.over,
        color,
        env: 0,
        tickStartMs: -1e9,
        releaseStartMs: -1e9,
        ringScene,
        ringBloom,
        ringSceneMat,
        ringBloomMat,
        colScene,
        colBloom,
        colSceneMat,
        colBloomMat,
      });
    }
  }

  get stats(): HoldVfxStats {
    return {
      activeHolds: this.activeHolds,
      activeColumns: this.activeColumns,
      activeReleases: this.activeReleases,
      totalTicks: this.totalTicks,
      totalReleases: this.totalReleases,
      lastTickLane: this.lastTickLane,
    };
  }

  setSizeScale(scale: number): void {
    this.sizeScale = Math.max(0, scale);
    if (this.sizeScale <= 0) this.hideAll();
  }

  setReducedFlash(v: boolean): void {
    this.reducedFlash = v;
  }

  setLaneColors(colors: readonly number[]): void {
    for (const s of this.slots) {
      const hex = colors[s.lane];
      if (hex === undefined) continue;
      s.color.setHex(hex);
      s.ringSceneMat.uniforms.uColor.value.copy(s.color);
      s.ringBloomMat.uniforms.uColor.value.copy(s.color);
      s.colSceneMat.uniforms.uColor.value.copy(s.color);
      s.colBloomMat.uniforms.uColor.value.copy(s.color);
    }
  }

  triggerTick(lane: number, perfNow: number): void {
    if (this.sizeScale <= 0 || this.still || this.reducedFlash) return;
    const slot = this.slots.find((s) => s.lane === lane);
    if (!slot) return;
    slot.tickStartMs = perfNow;
    this.totalTicks++;
    this.lastTickLane = lane;
  }

  /** Launches a crisp 180ms geometric fold-in dissolve when a long note ends cleanly (suppressed under still/reducedFlash). */
  triggerRelease(lane: number, perfNow: number): void {
    if (this.sizeScale <= 0 || this.still || this.reducedFlash) return;
    const slot = this.slots.find((s) => s.lane === lane);
    if (!slot) return;
    slot.releaseStartMs = perfNow;
    slot.env = 0;
    this.totalReleases++;
  }

  update(
    isHeld: (lane: number) => boolean,
    judgeZ: number,
    stretch: number,
    perfNow: number,
    moving: boolean,
    bloomEnabled: boolean,
    bloomScale: number,
    feverLevel: number,
    mask?: ImpactMask,
  ): void {
    const profile = computeHoldVfxProfile(this.sizeScale, this.still, this.reducedFlash, feverLevel);
    if (profile.ringGain <= 0.001) {
      this.hideAll();
      return;
    }

    if (profile.animate && moving) {
      if (this.lastPerfMs >= 0) {
        const dt = Math.min(0.1, Math.max(0, (perfNow - this.lastPerfMs) * 0.001));
        this.timeSec += dt;
      }
      this.lastPerfMs = perfNow;
    } else if (!profile.animate) {
      this.timeSec = 0;
      this.lastPerfMs = -1;
    } else {
      // Paused (moving=false): keep timeSec frozen without accumulating jump
      this.lastPerfMs = perfNow;
    }

    const bloomMult = bloomEnabled ? Math.max(0, bloomScale) : 0;
    let holds = 0;
    let cols = 0;
    let releases = 0;

    for (const s of this.slots) {
      const held = isHeld(s.lane);
      if (held) s.releaseStartMs = -1e9;
      if (!moving || this.still) {
        s.env = held ? 1 : 0;
      } else {
        const target = held ? 1 : 0;
        const rate = held ? 0.48 : 0.24;
        s.env += (target - s.env) * rate;
        if (s.env < 0.01 && !held) s.env = 0;
      }

      const relP = !held && !this.still && !this.reducedFlash && moving ? (perfNow - s.releaseStartMs) / RELEASE_DUR_MS : -1;
      const relActive = relP >= 0 && relP < 1;

      if (s.env <= 0.01 && !relActive) {
        s.ringScene.visible = false;
        s.ringBloom.visible = false;
        s.colScene.visible = false;
        s.colBloom.visible = false;
        continue;
      }

      // Clean fold-in release ring: shrinks tightly toward lane center & respects oncoming ImpactMask so next-note contrast stays >= 8:1
      if (!held && relActive) {
        releases++;
        const rp = mask?.impact[s.lane] ?? 0;
        const foldShrink = 1 - 0.62 * (1 - (1 - relP) ** 2);
        const diamW = (s.over ? s.width * 0.68 : s.width * 1.18) * this.sizeScale * foldShrink;
        const diamZ = (s.over ? 0.72 : s.width * 0.78 * stretch) * this.sizeScale * foldShrink;
        const relGain = profile.ringGain * 0.78 * (1 - 0.88 * rp) * (s.over ? 0.72 : 1.0);

        s.ringScene.position.set(s.x, 0.026, judgeZ);
        s.ringScene.scale.set(diamW, 1, diamZ);
        s.ringScene.visible = relGain > 0.01;
        s.ringSceneMat.uniforms.uTime.value = this.timeSec;
        s.ringSceneMat.uniforms.uGain.value = relGain;
        s.ringSceneMat.uniforms.uTick.value = 0;
        s.ringSceneMat.uniforms.uRelease.value = Math.max(0.002, relP);

        const relBloomVis = bloomMult > 0.005 && !this.reducedFlash && relGain > 0.02 && rp < 0.5;
        s.ringBloom.position.copy(s.ringScene.position);
        s.ringBloom.scale.copy(s.ringScene.scale);
        s.ringBloom.visible = relBloomVis;
        if (relBloomVis) {
          s.ringBloomMat.uniforms.uTime.value = this.timeSec;
          s.ringBloomMat.uniforms.uGain.value = relGain * 0.42 * bloomMult;
          s.ringBloomMat.uniforms.uTick.value = 0;
          s.ringBloomMat.uniforms.uRelease.value = Math.max(0.002, relP);
        }

        s.colScene.visible = false;
        s.colBloom.visible = false;
        continue;
      }

      holds++;
      const tickP = profile.tickScale > 0 && moving ? (perfNow - s.tickStartMs) / TICK_DUR_MS : -1;
      const tickActive = tickP >= 0 && tickP < 1;
      const tickKick = tickActive ? Math.sin(Math.PI * tickP) * (1 - tickP * 0.5) : 0;

      // 1) 3D Floor Plasma Vortex Ring
      const diamW = (s.over ? s.width * 0.72 : s.width * 1.42) * this.sizeScale * (0.94 + 0.06 * s.env);
      const diamZ = (s.over ? 1.28 : s.width * 1.42 * stretch) * this.sizeScale * (0.94 + 0.06 * s.env);
      const ringGain = profile.ringGain * s.env * (s.over ? 0.76 : 1.0);

      s.ringScene.position.set(s.x, 0.026, judgeZ);
      s.ringScene.scale.set(diamW, 1, diamZ);
      s.ringScene.visible = true;
      s.ringSceneMat.uniforms.uTime.value = this.timeSec;
      s.ringSceneMat.uniforms.uGain.value = ringGain;
      s.ringSceneMat.uniforms.uTick.value = tickKick;
      s.ringSceneMat.uniforms.uRelease.value = 0;

      const ringBloomVis = bloomMult > 0.005 && !this.reducedFlash;
      s.ringBloom.position.copy(s.ringScene.position);
      s.ringBloom.scale.copy(s.ringScene.scale);
      s.ringBloom.visible = ringBloomVis;
      if (ringBloomVis) {
        s.ringBloomMat.uniforms.uTime.value = this.timeSec;
        s.ringBloomMat.uniforms.uGain.value = ringGain * 0.62 * bloomMult;
        s.ringBloomMat.uniforms.uTick.value = tickKick;
        s.ringBloomMat.uniforms.uRelease.value = 0;
      }

      // 2) 3D Vertical Helical Energy Column (disabled in still / reducedFlash)
      if (profile.columnVisible) {
        cols++;
        const colW = (s.over ? s.width * 0.56 : s.width * 0.96) * this.sizeScale;
        const colH = (s.over ? 1.45 : 1.95) * this.sizeScale * (0.72 + 0.28 * s.env);
        const colGain = profile.columnGain * s.env * (s.over ? 0.7 : 1.0);

        s.colScene.position.set(s.x, 0.024, judgeZ);
        s.colScene.scale.set(colW, colH, colW);
        s.colScene.visible = true;
        s.colSceneMat.uniforms.uTime.value = this.timeSec;
        s.colSceneMat.uniforms.uGain.value = colGain;
        s.colSceneMat.uniforms.uTickPhase.value = tickActive ? tickP : -1;

        const colBloomVis = bloomMult > 0.005;
        s.colBloom.position.copy(s.colScene.position);
        s.colBloom.scale.copy(s.colScene.scale);
        s.colBloom.visible = colBloomVis;
        if (colBloomVis) {
          s.colBloomMat.uniforms.uTime.value = this.timeSec;
          s.colBloomMat.uniforms.uGain.value = colGain * 0.58 * bloomMult;
          s.colBloomMat.uniforms.uTickPhase.value = tickActive ? tickP : -1;
        }
      } else {
        s.colScene.visible = false;
        s.colBloom.visible = false;
      }
    }

    this.activeHolds = holds;
    this.activeColumns = cols;
    this.activeReleases = releases;
  }

  private hideAll(): void {
    for (const s of this.slots) {
      s.env = 0;
      s.ringScene.visible = false;
      s.ringBloom.visible = false;
      s.colScene.visible = false;
      s.colBloom.visible = false;
    }
    this.activeHolds = 0;
    this.activeColumns = 0;
    this.activeReleases = 0;
  }

  reset(): void {
    this.hideAll();
    for (const s of this.slots) {
      s.tickStartMs = -1e9;
      s.releaseStartMs = -1e9;
    }
    this.timeSec = 0;
    this.lastPerfMs = -1;
    this.totalTicks = 0;
    this.totalReleases = 0;
    this.lastTickLane = -1;
  }

  dispose(): void {
    this.ringGeo.dispose();
    this.colGeo.dispose();
    for (const s of this.slots) {
      s.ringScene.removeFromParent();
      s.ringBloom.removeFromParent();
      s.colScene.removeFromParent();
      s.colBloom.removeFromParent();
      s.ringSceneMat.dispose();
      s.ringBloomMat.dispose();
      s.colSceneMat.dispose();
      s.colBloomMat.dispose();
    }
  }
}
