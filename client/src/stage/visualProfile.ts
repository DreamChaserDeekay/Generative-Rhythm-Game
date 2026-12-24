import type { BackdropScene } from './show';

/**
 * Genre & mood-adaptive visual direction profiles (100% offline-capable).
 *
 * Ensures serene classical/piano/acoustic tracks never receive jarring neon tunnels, harsh shakes,
 * or 360° spins, while electronic/trance/hardcore tracks get the full EZ2ON / SDVX velocity show.
 */
export const VISUAL_PROFILES = ['classical', 'jazz_lounge', 'melodic_pop', 'electronic_cyber'] as const;
export type VisualProfile = (typeof VISUAL_PROFILES)[number];

export interface VisualProfileSpec {
  id: VisualProfile;
  /** Shader profile index passed to StageBackdropPass / StageBackdrop (0..3). */
  shaderIndex: 0 | 1 | 2 | 3;
  /** Multiplier on StageDirector camera moves (zoom/roll/pitch/kick/bump). */
  cameraMul: number;
  /** Multiplier on StageDirector flashes & drop light energy. */
  lightMul: number;
  /** Multiplier on chromatic aberration on drops. */
  chromaMul: number;
  /** Whether 360° lane spins are allowed in high stage level. */
  allowSpins: boolean;
  /** Whether brief negative-invert hits are allowed in high stage level. */
  allowInvert: boolean;
  /** Whether camera shake hits are allowed on chords/drops. */
  allowShake: boolean;
  /** Backdrop flow speed multiplier. */
  flowMul: number;
  /** 3D CyberStage peripheral warp streak intensity cap (0..1). */
  warpCap: number;
  /** 3D CyberStage gear-flank slipstream particle intensity cap (0..1). */
  slipCap: number;
  /** 3D CyberStage particle travel speed multiplier (still scales strictly linearly with HI_SPEED). */
  particleSpeedMul: number;
  /** Minimum backdrop crossfade duration (ms) for smooth mood transitions. */
  minFadeMs: number;
  /** Allowed backdrop scenes for groove, build, and peak sections. */
  grooveScenes: readonly BackdropScene[];
  buildScene: BackdropScene;
  peakScenes: readonly BackdropScene[];
  /** Every second distinct chorus can use a different backdrop. */
  alternatePeak?: BackdropScene;
}

export const VISUAL_PROFILE_SPECS: Readonly<Record<VisualProfile, VisualProfileSpec>> = {
  classical: {
    id: 'classical',
    shaderIndex: 0,
    cameraMul: 0.28,
    lightMul: 0.48,
    chromaMul: 0,
    allowSpins: false,
    allowInvert: false,
    allowShake: false,
    flowMul: 0.58,
    warpCap: 0.2,
    slipCap: 0.42,
    particleSpeedMul: 0.45,
    minFadeMs: 900,
    grooveScenes: ['drift'],
    buildScene: 'drift',
    peakScenes: ['drift'],
  },
  jazz_lounge: {
    id: 'jazz_lounge',
    shaderIndex: 1,
    cameraMul: 0.55,
    lightMul: 0.72,
    chromaMul: 0.35,
    allowSpins: false,
    allowInvert: false,
    allowShake: false,
    flowMul: 0.78,
    warpCap: 0.42,
    slipCap: 0.68,
    particleSpeedMul: 0.72,
    minFadeMs: 650,
    grooveScenes: ['prism'],
    buildScene: 'prism',
    peakScenes: ['prism'],
  },
  melodic_pop: {
    id: 'melodic_pop',
    shaderIndex: 2,
    cameraMul: 0.9,
    lightMul: 0.92,
    chromaMul: 0.85,
    allowSpins: true,
    allowInvert: false,
    allowShake: true,
    flowMul: 0.95,
    warpCap: 0.85,
    slipCap: 0.92,
    particleSpeedMul: 0.95,
    minFadeMs: 260,
    grooveScenes: ['prism'],
    buildScene: 'prism',
    peakScenes: ['kaleido'],
  },
  electronic_cyber: {
    id: 'electronic_cyber',
    shaderIndex: 3,
    cameraMul: 1,
    lightMul: 1,
    chromaMul: 1,
    allowSpins: true,
    allowInvert: true,
    allowShake: true,
    flowMul: 1,
    warpCap: 1,
    slipCap: 1,
    particleSpeedMul: 1,
    minFadeMs: 0,
    grooveScenes: ['prism'],
    buildScene: 'kaleido',
    peakScenes: ['tunnel'],
    alternatePeak: 'kaleido',
  },
};

// Korean tags go with the English ones that mean the same ('펑크' is both funk and punk: it is in none, and the sound tells).
const CLASSICAL_KEYWORDS = [
  'classical', 'orchestra', 'symphony', 'concerto', 'sonata', 'piano', 'chamber', 'opera',
  'baroque', 'romantic', 'choral', 'choir', 'acoustic', 'ballad', 'string quartet', 'nocturne',
  'etude', 'waltz', '클래식', '피아노', '오케스트라', '발라드', '어쿠스틱',
];
const JAZZ_KEYWORDS = [
  'jazz', 'lounge', 'bossa', 'chill', 'lofi', 'lo-fi', 'ambient', 'soul', 'r&b', 'rnb',
  'blues', 'swing', 'funk', 'downtempo', 'smooth', 'easy listening', 'new age', 'folk',
  'fusion', '재즈', '라운지', '로파이', '블루스', '소울', '알앤비', '포크', '뉴에이지', '보사노바',
];
const ELECTRONIC_KEYWORDS = [
  'electronica', 'drum n bass', 'drum&bass', 'jungle', 'breakbeat', '드럼앤베이스',
  'electronic', 'edm', 'trance', 'hardcore', 'techno', 'house', 'dubstep', 'dnb', 'drum & bass',
  'drum and bass', 'cyber', 'synthwave', 'electro', 'rave', 'psy', 'breakcore', 'gabber',
  'artcore', 'future bass', 'chiptune', 'eurobeat', 'speedcore', 'frenchcore', 'phonk',
  'industrial', 'club', 'dance', 'bgm', 'vgm', 'game', '일렉', '트랜스', '하드코어', '댄스', '하우스',
  '테크노', '덥스텝', '게임',
];
const MELODIC_KEYWORDS = [
  'hip hop', 'synthpop', 'synth pop', 'citypop', 'city pop', 'ballad', '발라드', '메탈',
  'pop', 'rock', 'j-pop', 'jpop', 'k-pop', 'kpop', 'anime', 'anison', 'indie', 'metal',
  'punk', 'vocaloid', 'soundtrack', 'ost', 'hip-hop', 'hiphop', 'rap', 'alternative', 'singer',
  '팝', '록', '락', '애니', '가요', '트로트', '힙합', '인디', '보컬로이드',
];

export function isVisualProfile(v: unknown): v is VisualProfile {
  return typeof v === 'string' && (VISUAL_PROFILES as readonly string[]).includes(v);
}

const isAsciiWord = (c: string) => (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9');

/** Word-boundary match for ASCII tokens (prevents 'trap'->'rap', 'ghost'->'ost'); substring for Korean. */
function matchesGenreKeyword(low: string, tok: string): boolean {
  if (!/^[\x20-\x7e]+$/.test(tok)) return low.includes(tok);
  let from = 0;
  while (true) {
    const idx = low.indexOf(tok, from);
    if (idx < 0) return false;
    const beforeOk = idx === 0 || !isAsciiWord(low[idx - 1]);
    const afterIdx = idx + tok.length;
    const afterOk = afterIdx >= low.length || !isAsciiWord(low[afterIdx]);
    if (beforeOk && afterOk) return true;
    from = idx + 1;
  }
}

/** Classifies an audio metadata genre string into a VisualProfile, or null if unrecognized. */
export function classifyVisualProfileFromTag(genre: string | null | undefined): VisualProfile | null {
  if (typeof genre !== 'string') return null;
  const low = genre.trim().toLowerCase();
  if (!low) return null;
  if (matchesGenreKeyword(low, 'classic rock')) return 'melodic_pop';
  if (ELECTRONIC_KEYWORDS.some((tok) => matchesGenreKeyword(low, tok))) return 'electronic_cyber';
  if (CLASSICAL_KEYWORDS.some((tok) => matchesGenreKeyword(low, tok)) || low === 'classic') return 'classical';
  if (JAZZ_KEYWORDS.some((tok) => matchesGenreKeyword(low, tok))) return 'jazz_lounge';
  if (MELODIC_KEYWORDS.some((tok) => matchesGenreKeyword(low, tok))) return 'melodic_pop';
  return null;
}

/** Offline client fallback when the server has not yet classified `song.visualProfile`. */
export function fallbackVisualProfile(
  preset: string | null | undefined,
  genre: string | null | undefined,
  bpm: number,
): VisualProfile {
  if (isVisualProfile(preset)) return preset;
  const fromTag = classifyVisualProfileFromTag(genre);
  if (fromTag) return fromTag;
  const safeBpm = Number.isFinite(bpm) ? bpm : 128;
  if (safeBpm <= 92) return 'classical';
  if (safeBpm <= 112) return 'jazz_lounge';
  if (safeBpm >= 138) return 'electronic_cyber';
  return 'melodic_pop';
}
