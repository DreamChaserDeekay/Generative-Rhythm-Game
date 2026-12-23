import type { Chart } from '../engine/types';
import type { StageLight } from './palette';
import { seedOf } from './show';
import type { SceneKind } from './structure';
import {
  VISUAL_PROFILES,
  VISUAL_PROFILE_SPECS,
  classifyVisualProfileFromTag,
  fallbackVisualProfile,
  isVisualProfile,
  type VisualProfile,
} from './visualProfile';

export { VISUAL_PROFILES, VISUAL_PROFILE_SPECS, classifyVisualProfileFromTag, fallbackVisualProfile, isVisualProfile };
export type { VisualProfile };

/**
 * Per-song AI Stage Director script schema, sanitizer, deterministic offline generator,
 * and zero-allocation runtime sampler (Phase 3).
 *
 * When the server has a Gemini API key (`GOOGLE_API_KEY` / `GEMINI_API_KEY`), `GET /api/songs/:id/stage-script`
 * generates and caches a tailored `StageScript` per song (`data/songs/<id>/stage_script.json`).
 * Offline or while the request is in flight, `fallbackStageScript()` supplies an immediate,
 * deterministic musical stage plan with identical schema and WCAG safety bounds.
 */

export const STAGE_SCRIPT_VERSION = 1;

export type StageMood = 'cyber-surge' | 'neon-euphoria' | 'crimson-overdrive' | 'stellar-drift' | 'obsidian-pulse';
export type StageArchitecture = 'cyber-cathedral' | 'neon-tunnel' | 'prism-grid' | 'orbital-ring';
export type LaserPattern = 'sweep' | 'fan' | 'cross' | 'pulse';
export type SpotlightMood = 'ambient' | 'sweep' | 'converge' | 'rave';

export const STAGE_MOODS: readonly StageMood[] = [
  'cyber-surge',
  'neon-euphoria',
  'crimson-overdrive',
  'stellar-drift',
  'obsidian-pulse',
];
export const STAGE_ARCHITECTURES: readonly StageArchitecture[] = [
  'cyber-cathedral',
  'neon-tunnel',
  'prism-grid',
  'orbital-ring',
];
export const LASER_PATTERNS: readonly LaserPattern[] = ['sweep', 'fan', 'cross', 'pulse'];
export const SPOTLIGHT_MOODS: readonly SpotlightMood[] = ['ambient', 'sweep', 'converge', 'rave'];

export interface StageScriptPalette {
  primary: string;
  secondary: string;
  accent: string;
}

export interface StageScriptSection {
  startBeat: number;
  endBeat: number;
  label: string;
  laserIntensity: number;
  gateSpeed: number;
  warpIntensity: number;
  spotlightMood: SpotlightMood;
  hueShift: number;
}

export interface StageScript {
  version: number;
  source: 'gemini' | 'fallback';
  model: string;
  visualProfile: VisualProfile;
  mood: StageMood;
  architecture: StageArchitecture;
  palette: StageScriptPalette;
  laserPattern: LaserPattern;
  gateDensity: number;
  warpBias: number;
  eqSensitivity: number;
  sections: StageScriptSection[];
}

/** Per-frame sampled lighting directive consumed by `CyberStage3D` (zero allocation). */
export interface StageDirective {
  visualProfile: VisualProfile;
  architecture: StageArchitecture;
  laserPattern: LaserPattern;
  spotlightMood: SpotlightMood;
  laserIntensity: number;
  gateSpeed: number;
  gateDensity: number;
  warpIntensity: number;
  eqSensitivity: number;
  hueShift: number;
  primaryHex: number;
  secondaryHex: number;
  accentHex: number;
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

const clamp = (x: number, lo: number, hi: number): number => (Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : lo);

function pickEnum<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}

function validHex(v: unknown, fallback: string): string {
  if (typeof v !== 'string') return fallback;
  const clean = v.trim();
  if (!HEX_RE.test(clean)) return fallback;
  const r = Number.parseInt(clean.slice(1, 3), 16);
  const g = Number.parseInt(clean.slice(3, 5), 16);
  const b = Number.parseInt(clean.slice(5, 7), 16);
  const total = r + g + b;
  // WCAG 2.3.1 saturated-red guard: forbid R/(R+G+B) >= 0.78
  if (total > 0 && r / total >= 0.78) {
    const sg = Math.max(g, Math.min(255, Math.round(r * 0.22)));
    const sb = Math.max(b, Math.min(255, Math.round(r * 0.36)));
    return `#${r.toString(16).padStart(2, '0')}${sg.toString(16).padStart(2, '0')}${sb.toString(16).padStart(2, '0')}`;
  }
  return clean.toLowerCase();
}

export function parseHexColor(hex: string, fallback = 0x37e2ff): number {
  const clean = hex.trim();
  if (!HEX_RE.test(clean)) return fallback;
  return Number.parseInt(clean.slice(1), 16);
}

const MOOD_PRESETS: Record<
  StageMood,
  { architecture: StageArchitecture; laserPattern: LaserPattern; palette: StageScriptPalette }
> = {
  'cyber-surge': {
    architecture: 'cyber-cathedral',
    laserPattern: 'cross',
    palette: { primary: '#37e2ff', secondary: '#7a5cff', accent: '#ff3ca6' },
  },
  'neon-euphoria': {
    architecture: 'neon-tunnel',
    laserPattern: 'sweep',
    palette: { primary: '#3ef2ff', secondary: '#ff4fd8', accent: '#ffe066' },
  },
  'crimson-overdrive': {
    architecture: 'prism-grid',
    laserPattern: 'pulse',
    palette: { primary: '#ff3864', secondary: '#ff922b', accent: '#56e8ff' },
  },
  'stellar-drift': {
    architecture: 'orbital-ring',
    laserPattern: 'fan',
    palette: { primary: '#5bc0ff', secondary: '#45f5b5', accent: '#c982ff' },
  },
  'obsidian-pulse': {
    architecture: 'cyber-cathedral',
    laserPattern: 'fan',
    palette: { primary: '#48b8ff', secondary: '#b04cff', accent: '#62ffd4' },
  },
};

function sectionPresetForLabel(label: string, energy: number): Omit<StageScriptSection, 'startBeat' | 'endBeat' | 'label'> {
  const low = label.toLowerCase();
  if (low.includes('drop') || low.includes('chorus') || low.includes('peak')) {
    return {
      laserIntensity: clamp(0.75 + energy * 0.25, 0.65, 1.0),
      gateSpeed: clamp(1.15 + energy * 0.4, 1.0, 1.65),
      warpIntensity: clamp(0.45 + energy * 0.45, 0.35, 0.95),
      spotlightMood: 'rave',
      hueShift: 0,
    };
  }
  if (low.includes('pre-chorus') || low.includes('build')) {
    return {
      laserIntensity: clamp(0.45 + energy * 0.25, 0.4, 0.8),
      gateSpeed: 1.35,
      warpIntensity: 0.72,
      spotlightMood: 'converge',
      hueShift: -12,
    };
  }
  if (low.includes('bridge') || low.includes('break')) {
    return {
      laserIntensity: 0.28,
      gateSpeed: 0.55,
      warpIntensity: 0.08,
      spotlightMood: 'ambient',
      hueShift: 24,
    };
  }
  if (low.includes('intro') || low.includes('outro')) {
    return {
      laserIntensity: 0.2,
      gateSpeed: 0.5,
      warpIntensity: 0.0,
      spotlightMood: 'ambient',
      hueShift: 0,
    };
  }
  // verse / groove
  return {
    laserIntensity: clamp(0.35 + energy * 0.3, 0.3, 0.7),
    gateSpeed: clamp(0.85 + energy * 0.25, 0.75, 1.2),
    warpIntensity: clamp(energy * 0.25, 0, 0.35),
    spotlightMood: 'sweep',
    hueShift: 0,
  };
}

/**
 * Deterministic instant offline stage script built directly from the chart's BPM, sections, and song seed.
 * Ensures zero startup latency and full visual choreography when offline or without a Gemini API key.
 */
export function fallbackStageScript(
  songKey: string,
  chart: Pick<Chart, 'timing' | 'sections'>,
  profileHint?: { visualProfile?: string | null; genre?: string | null },
): StageScript {
  const seed = seedOf(songKey || 'grg');
  const bpm = chart.timing.tempoMap[0]?.bpm ?? 128;
  const visualProfile = fallbackVisualProfile(profileHint?.visualProfile, profileHint?.genre, bpm);

  // Choose mood deterministically from musical profile + tempo + song seed
  let mood: StageMood;
  if (visualProfile === 'classical') mood = 'stellar-drift';
  else if (visualProfile === 'jazz_lounge') mood = seed % 2 === 0 ? 'obsidian-pulse' : 'stellar-drift';
  else if (bpm >= 170) mood = seed % 2 === 0 ? 'crimson-overdrive' : 'cyber-surge';
  else if (bpm >= 140) mood = seed % 2 === 0 ? 'cyber-surge' : 'neon-euphoria';
  else if (bpm <= 108) mood = seed % 2 === 0 ? 'stellar-drift' : 'obsidian-pulse';
  else mood = STAGE_MOODS[seed % STAGE_MOODS.length];

  const preset = MOOD_PRESETS[mood];
  const arch = STAGE_ARCHITECTURES[(STAGE_ARCHITECTURES.indexOf(preset.architecture) + (seed % 3 === 0 ? 1 : 0)) % STAGE_ARCHITECTURES.length];
  const rawSections = chart.sections ?? [];

  const sections: StageScriptSection[] =
    rawSections.length > 0
      ? rawSections.map((sec, i) => {
          const energy = clamp(sec.energy ?? 0.6, 0, 1);
          const p = sectionPresetForLabel(sec.label ?? 'verse', energy);
          if (visualProfile === 'classical') {
            p.warpIntensity = Math.min(0.22, p.warpIntensity * 0.35);
            p.gateSpeed = Math.min(0.85, p.gateSpeed * 0.65);
            p.spotlightMood = 'ambient';
          } else if (visualProfile === 'jazz_lounge') {
            p.warpIntensity = Math.min(0.45, p.warpIntensity * 0.6);
            p.gateSpeed = Math.min(1.1, p.gateSpeed * 0.8);
          }
          const nextStart = rawSections[i + 1]?.startBeat;
          const endBeat = sec.endBeat ?? nextStart ?? 99999;
          return {
            startBeat: Math.max(0, sec.startBeat),
            endBeat: Math.max(sec.startBeat + 1, endBeat),
            label: sec.label || 'verse',
            ...p,
          };
        })
      : [
          {
            startBeat: 0,
            endBeat: 99999,
            label: 'groove',
            laserIntensity: visualProfile === 'classical' ? 0.35 : 0.6,
            gateSpeed: visualProfile === 'classical' ? 0.65 : 1.0,
            warpIntensity: visualProfile === 'classical' ? 0.12 : 0.3,
            spotlightMood: visualProfile === 'classical' ? 'ambient' : 'sweep',
            hueShift: 0,
          },
        ];

  return {
    version: STAGE_SCRIPT_VERSION,
    source: 'fallback',
    model: 'offline-deterministic',
    visualProfile,
    mood,
    architecture: arch,
    palette: { ...preset.palette },
    laserPattern: preset.laserPattern,
    gateDensity: visualProfile === 'classical' ? 0.45 : visualProfile === 'jazz_lounge' ? 0.62 : bpm >= 150 ? 0.92 : 0.78,
    warpBias: visualProfile === 'classical' ? 0.25 : visualProfile === 'jazz_lounge' ? 0.52 : bpm >= 150 ? 0.92 : 0.75,
    eqSensitivity: visualProfile === 'classical' ? 0.68 : visualProfile === 'jazz_lounge' ? 0.85 : 1.0,
    sections,
  };
}

/**
 * Validates and WCAG-clamps an untrusted AI/cached `StageScript` against `fallback`.
 * Malformed or out-of-range values fall back gracefully without throwing.
 */
export function sanitizeStageScript(raw: unknown, fallback: StageScript): StageScript {
  if (!raw || typeof raw !== 'object') return fallback;
  const r = raw as Record<string, unknown>;
  const mood = pickEnum(r.mood, STAGE_MOODS, fallback.mood);
  const architecture = pickEnum(r.architecture, STAGE_ARCHITECTURES, fallback.architecture);
  const laserPattern = pickEnum(r.laserPattern, LASER_PATTERNS, fallback.laserPattern);
  const visualProfile = pickEnum(r.visualProfile, VISUAL_PROFILES, fallback.visualProfile);

  const palRaw = (r.palette && typeof r.palette === 'object' ? r.palette : {}) as Record<string, unknown>;
  const palette: StageScriptPalette = {
    primary: validHex(palRaw.primary, fallback.palette.primary),
    secondary: validHex(palRaw.secondary, fallback.palette.secondary),
    accent: validHex(palRaw.accent, fallback.palette.accent),
  };

  const rawSecs = Array.isArray(r.sections) ? r.sections : [];
  const sections: StageScriptSection[] = [];
  for (const item of rawSecs.slice(0, 64)) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Record<string, unknown>;
    const startBeat = Number(s.startBeat);
    const endBeat = Number(s.endBeat);
    if (!Number.isFinite(startBeat) || !Number.isFinite(endBeat) || endBeat <= startBeat) continue;
    sections.push({
      startBeat: Math.max(0, startBeat),
      endBeat: Math.max(startBeat + 0.5, endBeat),
      label: typeof s.label === 'string' && s.label.trim() ? s.label.trim().slice(0, 32) : 'section',
      laserIntensity: clamp(Number(s.laserIntensity ?? 0.5), 0, 1),
      gateSpeed: clamp(Number(s.gateSpeed ?? 1.0), 0.25, 1.8),
      warpIntensity: clamp(Number(s.warpIntensity ?? 0.3), 0, 1),
      spotlightMood: pickEnum(s.spotlightMood, SPOTLIGHT_MOODS, 'sweep'),
      hueShift: clamp(Number(s.hueShift ?? 0), -60, 60),
    });
  }
  sections.sort((a, b) => a.startBeat - b.startBeat);

  return {
    version: STAGE_SCRIPT_VERSION,
    source: r.source === 'gemini' ? 'gemini' : 'fallback',
    model: typeof r.model === 'string' && r.model.trim() ? r.model.trim().slice(0, 64) : fallback.model,
    visualProfile,
    mood,
    architecture,
    palette,
    laserPattern,
    gateDensity: clamp(Number(r.gateDensity ?? fallback.gateDensity), 0.35, 1.0),
    warpBias: clamp(Number(r.warpBias ?? fallback.warpBias), 0, 1.0),
    eqSensitivity: clamp(Number(r.eqSensitivity ?? fallback.eqSensitivity), 0.4, 1.4),
    sections: sections.length > 0 ? sections : fallback.sections,
  };
}

export function restStageDirective(): StageDirective {
  return {
    visualProfile: 'electronic_cyber',
    architecture: 'cyber-cathedral',
    laserPattern: 'sweep',
    spotlightMood: 'sweep',
    laserIntensity: 0.5,
    gateSpeed: 1.0,
    gateDensity: 0.8,
    warpIntensity: 0.25,
    eqSensitivity: 1.0,
    hueShift: 0,
    primaryHex: 0x37e2ff,
    secondaryHex: 0x7a5cff,
    accentHex: 0xff3ca6,
  };
}

/**
 * A sampled directive with its light in the cover's colours (palette.ts stageLight), not the script's own, which was
 * written without seeing it. No turn of the script's either: the light goes round only as far as the backdrop behind it
 * does (the show's `hue`), and stays the colour of the cover it is beside.
 */
export function lightFromCover(out: StageDirective, light: StageLight): StageDirective {
  out.primaryHex = light.primary;
  out.secondaryHex = light.secondary;
  out.accentHex = light.accent;
  out.hueShift = 0;
  return out;
}

/**
 * Samples the active section directive at `beatNow` into `out` (zero per-frame allocation).
 * Falls back cleanly to `sceneKind` heuristics if a beat lies outside explicit section ranges.
 */
export function sampleStageScript(
  script: StageScript,
  beatNow: number,
  sceneKind: SceneKind | '',
  out: StageDirective,
): StageDirective {
  out.visualProfile = script.visualProfile;
  out.architecture = script.architecture;
  out.laserPattern = script.laserPattern;
  out.gateDensity = script.gateDensity;
  out.eqSensitivity = script.eqSensitivity;
  out.primaryHex = parseHexColor(script.palette.primary, 0x37e2ff);
  out.secondaryHex = parseHexColor(script.palette.secondary, 0x7a5cff);
  out.accentHex = parseHexColor(script.palette.accent, 0xff3ca6);

  let active: StageScriptSection | null = null;
  const secs = script.sections;
  for (let i = 0; i < secs.length; i++) {
    const s = secs[i];
    if (beatNow >= s.startBeat && beatNow < s.endBeat) {
      active = s;
      break;
    }
    if (beatNow >= s.startBeat) active = s;
  }

  if (active) {
    out.spotlightMood = active.spotlightMood;
    out.laserIntensity = active.laserIntensity;
    out.gateSpeed = active.gateSpeed;
    out.warpIntensity = clamp(active.warpIntensity * script.warpBias, 0, 1);
    out.hueShift = active.hueShift;
  } else {
    const p = sectionPresetForLabel(sceneKind || 'verse', sceneKind === 'peak' ? 1 : 0.55);
    out.spotlightMood = p.spotlightMood;
    out.laserIntensity = p.laserIntensity;
    out.gateSpeed = p.gateSpeed;
    out.warpIntensity = clamp(p.warpIntensity * script.warpBias, 0, 1);
    out.hueShift = p.hueShift;
  }

  // Reinforce structural climax/buildup states so peak/build always feel cohesive with camera director
  if (sceneKind === 'peak') {
    out.laserIntensity = Math.max(out.laserIntensity, 0.78);
    out.spotlightMood = 'rave';
  } else if (sceneKind === 'build') {
    out.spotlightMood = 'converge';
    out.warpIntensity = Math.max(out.warpIntensity, 0.55 * script.warpBias);
  } else if (sceneKind === 'intro' || sceneKind === 'outro') {
    out.laserIntensity = Math.min(out.laserIntensity, 0.32);
    out.warpIntensity = Math.min(out.warpIntensity, 0.15);
  }

  return out;
}
