import type { UiSound } from '../ui/uiSound';

/**
 * Phase 6 Commercial SFX & Announcer Runtime Engine (`SfxBank`).
 *
 * - Runs exclusively on the app's single `AudioContext` (`AudioEngine.ctx`), never opening a second context.
 * - Routes gameplay hit packs, event SFX, and announcer voices strictly into `AudioEngine.sfxBus`
 *   (which goes straight to `softLimiter` — completely bypassing `musicGain` and `FxRack`).
 * - Asynchronously fetches & decodes 48 kHz 16-bit PCM WAV cues from `${BASE_URL}sfx/<cue>.wav`
 *   (mastered by `scripts/assets/make_sfx.py` with 0 ms attack trim, BS.1770 LUFS normalization, and -1 dBTP ceiling).
 * - Before network decode finishes (or in headless/offline contexts), renders instant zero-latency Web Audio
 *   multi-layer procedural synthesis so hits, menu ticks, milestones, FEVER, endings, and announcer cues work
 *   immediately with zero silence or errors.
 */

export const HIT_SOUND_PACKS = ['arcade', 'cyber', 'mechanical', 'crystal', 'drum'] as const;
export type HitSoundPack = (typeof HIT_SOUND_PACKS)[number];

export const HIT_SOUND_PACK_LABELS: Readonly<Record<HitSoundPack, string>> = {
  arcade: '아케이드',
  cyber: '사이버',
  mechanical: '메카니컬',
  crystal: '크리스털',
  drum: '드럼',
};

export const GAME_SFX_IDS = [
  'fever_start',
  'milestone',
  'fx_engage',
  'fx_release',
  'clear',
  'fullcombo',
  'allperfect',
  'crash',
  'rank_stamp',
  'new_record',
] as const;
export type GameSfxId = (typeof GAME_SFX_IDS)[number];

export const ANNOUNCER_CUES = ['ready', 'fever', 'fullcombo', 'allperfect', 'clear', 'crash'] as const;
export type AnnouncerCueId = (typeof ANNOUNCER_CUES)[number];

export type SfxCueKey = `hit_${HitSoundPack}` | `ui_${UiSound}` | `sfx_${GameSfxId}` | `vo_${AnnouncerCueId}`;

export const ALL_SFX_CUES: readonly SfxCueKey[] = [
  ...HIT_SOUND_PACKS.map((p): SfxCueKey => `hit_${p}`),
  'ui_move',
  'ui_up',
  'ui_down',
  'ui_confirm',
  'ui_open',
  'ui_back',
  'ui_start',
  ...GAME_SFX_IDS.map((id): SfxCueKey => `sfx_${id}`),
  ...ANNOUNCER_CUES.map((id): SfxCueKey => `vo_${id}`),
];

/** Resolve a static SFX asset URL relative to Vite's BASE_URL (never hardcoded to `/sfx`). */
export function sfxAssetUrl(cue: SfxCueKey, baseUrl: string = import.meta.env.BASE_URL ?? '/'): string {
  const cleanBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return `${cleanBase}sfx/${cue}.wav`;
}

/** Pitch multiplier for combo milestones (50 -> 1000+). */
export function milestonePitch(combo: number): number {
  if (combo >= 1000) return 1.26;
  if (combo >= 500) return 1.19;
  if (combo >= 200) return 1.12;
  if (combo >= 100) return 1.06;
  return 1.0;
}

/** Pitch multiplier for FEVER overdrive tiers (x2 -> x5). */
export function feverPitch(multiplier: number): number {
  if (multiplier >= 5) return 1.19;
  if (multiplier >= 4) return 1.12;
  if (multiplier >= 3) return 1.06;
  return 1.0;
}

/** Deterministic PRNG for noise buffers so offline/fallback waveforms are repeatable. */
function makeNoiseBuffer(ctx: BaseAudioContext, durationSec: number, seed: number): AudioBuffer {
  const length = Math.max(128, Math.round(ctx.sampleRate * durationSec));
  const buf = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buf.getChannelData(0);
  let state = seed >>> 0 || 1;
  for (let i = 0; i < length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    data[i] = (state / 0x7fffffff) - 1;
  }
  return buf;
}

const noiseCache = new WeakMap<BaseAudioContext, AudioBuffer>();
function sharedNoise(ctx: BaseAudioContext): AudioBuffer {
  let buf = noiseCache.get(ctx);
  if (!buf) {
    buf = makeNoiseBuffer(ctx, 0.35, 0x5f3759df);
    noiseCache.set(ctx, buf);
  }
  return buf;
}

/**
 * Instant zero-latency procedural fallback for the 5 hit sound packs.
 * Works identically on real `AudioContext` and `OfflineAudioContext` for deterministic waveform tests.
 */
export function scheduleHitPackSynth(
  ctx: BaseAudioContext,
  out: AudioNode,
  pack: HitSoundPack,
  when: number = ctx.currentTime,
  gainScale = 1,
): number {
  const t = Math.max(0, when);
  const master = ctx.createGain();
  master.gain.value = Math.max(0, Math.min(1.5, gainScale));
  master.connect(out);

  const addNoise = (bpHz: number, q: number, peak: number, decay: number, delay = 0) => {
    const src = ctx.createBufferSource();
    src.buffer = sharedNoise(ctx);
    const flt = ctx.createBiquadFilter();
    flt.type = 'bandpass';
    flt.frequency.value = bpHz;
    flt.Q.value = q;
    const g = ctx.createGain();
    const s = t + delay;
    g.gain.setValueAtTime(0.0001, s);
    g.gain.linearRampToValueAtTime(peak, s + 0.0004);
    g.gain.exponentialRampToValueAtTime(0.0001, s + decay);
    src.connect(flt).connect(g).connect(master);
    src.start(s);
    src.stop(s + decay + 0.006);
    return s + decay + 0.006;
  };

  const addTone = (type: OscillatorType, f0: number, f1: number, sweepS: number, peak: number, decay: number, delay = 0) => {
    const osc = ctx.createOscillator();
    osc.type = type;
    const s = t + delay;
    osc.frequency.setValueAtTime(f0, s);
    if (f1 !== f0) osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), s + sweepS);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, s);
    g.gain.linearRampToValueAtTime(peak, s + 0.0004);
    g.gain.exponentialRampToValueAtTime(0.0001, s + decay);
    osc.connect(g).connect(master);
    osc.start(s);
    osc.stop(s + decay + 0.006);
    return s + decay + 0.006;
  };

  if (pack === 'arcade') {
    const a = addTone('triangle', 3100, 210, 0.012, 0.56, 0.042);
    const b = addTone('triangle', 980, 720, 0.014, 0.24, 0.032);
    const c = addNoise(4600, 1.2, 0.44, 0.024);
    return Math.max(a, b, c);
  }
  if (pack === 'cyber') {
    const a = addTone('sawtooth', 4600, 1480, 0.016, 0.36, 0.038);
    const b = addTone('triangle', 480, 125, 0.018, 0.44, 0.045);
    const c = addNoise(8200, 1.8, 0.34, 0.016);
    return Math.max(a, b, c);
  }
  if (pack === 'mechanical') {
    const a = addNoise(5200, 1.5, 0.46, 0.011);
    const b = addTone('square', 3420, 2400, 0.008, 0.20, 0.014);
    const c = addNoise(3100, 1.6, 0.32, 0.016, 0.0021);
    const d = addTone('triangle', 360, 145, 0.015, 0.38, 0.036);
    return Math.max(a, b, c, d);
  }
  if (pack === 'crystal') {
    const a = addTone('triangle', 2349.32, 2349.32, 0.01, 0.42, 0.068);
    const b = addTone('triangle', 4705.0, 4705.0, 0.01, 0.24, 0.044);
    const c = addTone('triangle', 920, 440, 0.012, 0.26, 0.028);
    const d = addNoise(9400, 2.2, 0.20, 0.012);
    return Math.max(a, b, c, d);
  }
  // 'drum'
  const a = addTone('triangle', 410, 162, 0.018, 0.48, 0.056);
  const b = addTone('triangle', 1510, 1380, 0.014, 0.28, 0.028);
  const c = addNoise(5400, 1.1, 0.44, 0.042);
  return Math.max(a, b, c);
}

/**
 * Instant zero-latency procedural fallback for gameplay / cinematic / result SFX.
 */
export function scheduleGameSfxSynth(
  ctx: BaseAudioContext,
  out: AudioNode,
  id: GameSfxId,
  when: number = ctx.currentTime,
  opts: { pitch?: number; gain?: number } = {},
): number {
  const t = Math.max(0, when);
  const pitch = Math.max(0.5, Math.min(2.0, opts.pitch ?? 1));
  const master = ctx.createGain();
  master.gain.value = Math.max(0, Math.min(1.5, opts.gain ?? 1));
  master.connect(out);

  const chordNote = (at: number, hz: number, dur: number, peak: number, type: OscillatorType = 'triangle', cutoff = 5200) => {
    const s = t + at;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(hz * pitch, s);
    const flt = ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.frequency.setValueAtTime(Math.min(16000, cutoff * pitch), s);
    flt.frequency.exponentialRampToValueAtTime(Math.max(400, hz * pitch * 1.8), s + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, s);
    g.gain.linearRampToValueAtTime(peak, s + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, s + dur);
    osc.connect(flt).connect(g).connect(master);
    osc.start(s);
    osc.stop(s + dur + 0.01);
    return s + dur + 0.01;
  };

  const sweep = (at: number, f0: number, f1: number, dur: number, peak: number, type: OscillatorType = 'triangle') => {
    const s = t + at;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(f0 * pitch, s);
    osc.frequency.exponentialRampToValueAtTime(Math.max(25, f1 * pitch), s + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, s);
    g.gain.linearRampToValueAtTime(peak, s + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, s + dur);
    osc.connect(g).connect(master);
    osc.start(s);
    osc.stop(s + dur + 0.01);
    return s + dur + 0.01;
  };

  const noiseBurst = (at: number, bpHz: number, q: number, dur: number, peak: number) => {
    const s = t + at;
    const src = ctx.createBufferSource();
    src.buffer = sharedNoise(ctx);
    const flt = ctx.createBiquadFilter();
    flt.type = 'bandpass';
    flt.frequency.value = bpHz;
    flt.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, s);
    g.gain.linearRampToValueAtTime(peak, s + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, s + dur);
    src.connect(flt).connect(g).connect(master);
    src.start(s);
    src.stop(s + dur + 0.01);
    return s + dur + 0.01;
  };

  switch (id) {
    case 'fever_start':
      return Math.max(
        sweep(0, 190, 52, 0.36, 0.42, 'triangle'),
        chordNote(0.01, 587.33, 0.45, 0.22, 'sawtooth', 4800),
        chordNote(0.02, 880.0, 0.45, 0.20, 'sawtooth', 5200),
        chordNote(0.03, 1174.66, 0.50, 0.22, 'triangle', 6800),
        noiseBurst(0, 3200, 1.0, 0.22, 0.22),
      );
    case 'milestone':
      return Math.max(
        chordNote(0.0, 880.0, 0.22, 0.26, 'triangle', 6000),
        chordNote(0.038, 1174.66, 0.24, 0.28, 'triangle', 7000),
        chordNote(0.076, 1318.51, 0.26, 0.30, 'triangle', 7800),
        chordNote(0.114, 1760.0, 0.34, 0.32, 'triangle', 9200),
      );
    case 'fx_engage':
      return Math.max(sweep(0, 640, 2680, 0.065, 0.32, 'triangle'), noiseBurst(0, 5600, 2.0, 0.025, 0.24));
    case 'fx_release':
      return Math.max(sweep(0, 1950, 520, 0.055, 0.28, 'triangle'), noiseBurst(0, 4200, 1.8, 0.032, 0.20));
    case 'clear':
      return Math.max(
        chordNote(0.0, 587.33, 0.55, 0.24, 'triangle', 5000),
        chordNote(0.07, 880.0, 0.58, 0.26, 'triangle', 5800),
        chordNote(0.14, 1174.66, 0.65, 0.28, 'triangle', 6800),
        chordNote(0.22, 1479.98, 0.78, 0.30, 'sawtooth', 4200),
      );
    case 'fullcombo':
      return Math.max(
        chordNote(0.0, 587.33, 0.55, 0.22, 'triangle', 5200),
        chordNote(0.06, 880.0, 0.60, 0.24, 'triangle', 6000),
        chordNote(0.12, 1174.66, 0.68, 0.26, 'triangle', 7000),
        chordNote(0.18, 1479.98, 0.75, 0.26, 'sawtooth', 4800),
        chordNote(0.24, 1760.0, 0.90, 0.30, 'triangle', 8400),
      );
    case 'allperfect':
      return Math.max(
        sweep(0.08, 145, 73.42, 0.40, 0.30, 'triangle'),
        chordNote(0.0, 587.33, 0.60, 0.20, 'triangle', 5600),
        chordNote(0.055, 880.0, 0.65, 0.22, 'triangle', 6400),
        chordNote(0.11, 1174.66, 0.72, 0.24, 'triangle', 7200),
        chordNote(0.165, 1479.98, 0.80, 0.25, 'sawtooth', 5000),
        chordNote(0.22, 1760.0, 0.90, 0.26, 'triangle', 8600),
        chordNote(0.28, 2349.32, 1.05, 0.30, 'triangle', 9800),
      );
    case 'crash':
      return Math.max(
        sweep(0, 150, 34, 0.55, 0.44, 'triangle'),
        sweep(0.01, 360, 42, 0.62, 0.28, 'sawtooth'),
        noiseBurst(0, 4200, 1.1, 0.24, 0.34),
        chordNote(0.02, 3120, 0.14, 0.18, 'triangle', 8000),
        chordNote(0.065, 4480, 0.16, 0.15, 'triangle', 9000),
      );
    case 'rank_stamp':
      return Math.max(
        sweep(0, 175, 48, 0.24, 0.46, 'triangle'),
        chordNote(0, 1174.66, 0.22, 0.28, 'triangle', 6400),
        chordNote(0.004, 1845.0, 0.16, 0.22, 'triangle', 7200),
        noiseBurst(0, 5200, 1.4, 0.045, 0.28),
      );
    case 'new_record':
      return Math.max(
        chordNote(0.0, 1174.66, 0.22, 0.26, 'triangle', 7200),
        chordNote(0.055, 1479.98, 0.24, 0.28, 'triangle', 8200),
        chordNote(0.11, 1760.0, 0.28, 0.30, 'triangle', 9200),
        chordNote(0.17, 2349.32, 0.44, 0.34, 'triangle', 10500),
      );
  }
}

/**
 * Instant zero-latency procedural cyber-vocoder fallback for announcer voice cues.
 */
export function scheduleAnnouncerSynth(
  ctx: BaseAudioContext,
  out: AudioNode,
  cue: AnnouncerCueId,
  when: number = ctx.currentTime,
  gainScale = 1,
): number {
  const t = Math.max(0, when);
  const master = ctx.createGain();
  master.gain.value = Math.max(0, Math.min(1.5, gainScale));
  master.connect(out);

  // [atSec, durSec, f0Start, f0End, formant1Hz, formant2Hz]
  const plans: Record<AnnouncerCueId, readonly (readonly [number, number, number, number, number, number])[]> = {
    ready: [
      [0.0, 0.15, 175, 215, 530, 1840],
      [0.14, 0.23, 225, 285, 320, 2290],
    ],
    fever: [
      [0.0, 0.19, 210, 275, 330, 2320],
      [0.17, 0.26, 265, 225, 490, 1350],
    ],
    fullcombo: [
      [0.0, 0.15, 185, 220, 440, 1020],
      [0.15, 0.17, 220, 265, 640, 1190],
      [0.31, 0.28, 270, 310, 500, 960],
    ],
    allperfect: [
      [0.0, 0.17, 195, 235, 570, 880],
      [0.17, 0.19, 240, 285, 490, 1350],
      [0.35, 0.28, 290, 330, 400, 1990],
    ],
    clear: [
      [0.0, 0.17, 175, 210, 660, 1720],
      [0.17, 0.30, 220, 275, 340, 2250],
    ],
    crash: [
      [0.0, 0.17, 155, 130, 660, 1720],
      [0.16, 0.35, 135, 88, 680, 1680],
    ],
  };

  let end = t;
  for (const [at, dur, f0a, f0b, f1, f2] of plans[cue]) {
    const s = t + at;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(f0a, s);
    osc.frequency.linearRampToValueAtTime(f0b, s + dur);

    const bp1 = ctx.createBiquadFilter();
    bp1.type = 'bandpass';
    bp1.frequency.value = f1;
    bp1.Q.value = 3.6;

    const bp2 = ctx.createBiquadFilter();
    bp2.type = 'bandpass';
    bp2.frequency.value = f2;
    bp2.Q.value = 4.2;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, s);
    env.gain.linearRampToValueAtTime(0.38, s + 0.014);
    env.gain.setValueAtTime(0.32, s + Math.max(0.02, dur - 0.03));
    env.gain.exponentialRampToValueAtTime(0.0001, s + dur);

    osc.connect(bp1).connect(env);
    osc.connect(bp2).connect(env);
    env.connect(master);
    osc.start(s);
    osc.stop(s + dur + 0.01);
    end = Math.max(end, s + dur + 0.01);
  }
  return end;
}

/** Category level trims relative to `AudioEngine.sfxGain` (1.0) so SFX balance cleanly beside music. */
const HIT_GAIN = 0.72;
const GAME_SFX_GAIN = 0.78;
const ANNOUNCER_GAIN = 0.84;

/** Minimum ms between identical game SFX to prevent accidental double-triggers. */
const DEBOUNCE_MS = 45;
/** Chord window (ms) within which simultaneous multi-lane hits gently share headroom. */
const CHORD_WINDOW_MS = 10;

let sfxSeq = 0;

function markTelemetry(cue: SfxCueKey, hitPack?: HitSoundPack, announcer?: AnnouncerCueId): void {
  if (typeof document === 'undefined') return;
  const ds = document.documentElement.dataset;
  ds.sfxLast = `${++sfxSeq}:${cue}`;
  if (hitPack) ds.hitPack = hitPack;
  if (announcer) ds.announcerLast = `${sfxSeq}:${announcer}`;
}

export class SfxBank {
  private readonly buffers = new Map<SfxCueKey, AudioBuffer>();
  private readonly loading = new Map<SfxCueKey, Promise<AudioBuffer | null>>();
  private preloaded = false;
  private lastHitPerfMs = -Infinity;
  private lastStemTime = -Infinity;
  private chordCount = 0;
  private readonly lastCuePerfMs = new Map<string, number>();
  private activeVoice: { src?: AudioBufferSourceNode; gain: GainNode } | null = null;

  constructor(
    private readonly ctx: AudioContext,
    private readonly sfxOut: AudioNode,
  ) {}

  /** Returns the decoded AudioBuffer for `cue` if already loaded, else null. */
  getBuffer(cue: SfxCueKey): AudioBuffer | null {
    return this.buffers.get(cue) ?? null;
  }

  /** Number of decoded buffers currently cached in memory. */
  get loadedCount(): number {
    return this.buffers.size;
  }

  /** Lazily preload all mastered WAV cues in the background (safe to call multiple times). */
  preload(cues: readonly SfxCueKey[] = ALL_SFX_CUES): Promise<void> {
    if (cues === ALL_SFX_CUES && this.preloaded) return Promise.resolve();
    if (cues === ALL_SFX_CUES) this.preloaded = true;
    return Promise.all(cues.map((c) => this.loadCue(c))).then(() => undefined);
  }

  loadCue(cue: SfxCueKey): Promise<AudioBuffer | null> {
    const hit = this.buffers.get(cue);
    if (hit) return Promise.resolve(hit);
    const pending = this.loading.get(cue);
    if (pending) return pending;
    if (typeof fetch !== 'function') return Promise.resolve(null);

    const p = fetch(sfxAssetUrl(cue))
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .then((ab) => (ab ? this.ctx.decodeAudioData(ab) : null))
      .then((buf) => {
        if (buf) this.buffers.set(cue, buf);
        return buf;
      })
      .catch(() => null)
      .finally(() => {
        this.loading.delete(cue);
      });
    this.loading.set(cue, p);
    return p;
  }

  /** Play a decoded buffer directly on `out` at exact context time `when` (zero added delay). */
  playBuffer(cue: SfxCueKey, out: AudioNode, gain: number, playbackRate = 1, when = this.ctx.currentTime): AudioBufferSourceNode | null {
    const buf = this.buffers.get(cue);
    if (!buf) return null;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = playbackRate;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    src.connect(g).connect(out);
    src.start(when);
    return src;
  }

  /** One quiet attack per chord, independent of menu previews and regular key-down sounds. */
  playStemAttack(pack: HitSoundPack): void {
    const now = this.ctx.currentTime;
    if ((now - this.lastStemTime) * 1000 <= CHORD_WINDOW_MS) return;
    this.lastStemTime = now;
    const cue: SfxCueKey = `hit_${pack}`;
    void this.loadCue(cue);
    const gain = HIT_GAIN * 0.23;
    if (!this.playBuffer(cue, this.sfxOut, gain, 1, now)) {
      scheduleHitPackSynth(this.ctx, this.sfxOut, pack, now, gain);
    }
  }

  /** Play one of the 5 commercial hit sound packs with 0 ms attack & chord headroom scaling. */
  playHit(pack: HitSoundPack = 'arcade'): void {
    const cue: SfxCueKey = `hit_${pack}`;
    void this.loadCue(cue);
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - this.lastHitPerfMs <= CHORD_WINDOW_MS) {
      this.chordCount = Math.min(6, this.chordCount + 1);
    } else {
      this.chordCount = 1;
    }
    this.lastHitPerfMs = now;
    // Scale simultaneous chord taps by 1/sqrt(n) so 4K/6K chords stay crisp without clipping softLimiter
    const chordScale = HIT_GAIN / Math.sqrt(this.chordCount);
    const t = this.ctx.currentTime;
    if (!this.playBuffer(cue, this.sfxOut, chordScale, 1, t)) {
      scheduleHitPackSynth(this.ctx, this.sfxOut, pack, t, chordScale);
    }
    markTelemetry(cue, pack);
  }

  /** Play a gameplay, cinematic, or result screen SFX on `sfxOut` (bypasses FxRack). */
  playGameSfx(id: GameSfxId, opts: { pitch?: number; gain?: number } = {}): void {
    const cue: SfxCueKey = `sfx_${id}`;
    void this.loadCue(cue);
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const prev = this.lastCuePerfMs.get(cue) ?? -Infinity;
    if (now - prev < DEBOUNCE_MS) return;
    this.lastCuePerfMs.set(cue, now);

    const pitch = opts.pitch ?? 1;
    const gain = GAME_SFX_GAIN * (opts.gain ?? 1);
    const t = this.ctx.currentTime;
    if (!this.playBuffer(cue, this.sfxOut, gain, pitch, t)) {
      scheduleGameSfxSynth(this.ctx, this.sfxOut, id, t, { pitch, gain });
    }
    markTelemetry(cue);
  }

  /**
   * Play a monophonic announcer voice cue (when `enabled === true`).
   * Smoothly fades out any previous announcer cue in 25 ms so voices never overlap.
   */
  playAnnouncer(cueId: AnnouncerCueId, enabled: boolean): boolean {
    if (!enabled) return false;
    const cue: SfxCueKey = `vo_${cueId}`;
    void this.loadCue(cue);
    const t = this.ctx.currentTime;

    if (this.activeVoice) {
      try {
        const old = this.activeVoice;
        old.gain.gain.cancelScheduledValues(t);
        old.gain.gain.setValueAtTime(old.gain.gain.value, t);
        old.gain.gain.linearRampToValueAtTime(0.0001, t + 0.025);
        old.src?.stop(t + 0.03);
      } catch {
        // already stopped
      }
      this.activeVoice = null;
    }

    const voiceGain = this.ctx.createGain();
    voiceGain.gain.value = ANNOUNCER_GAIN;
    voiceGain.connect(this.sfxOut);

    const buf = this.buffers.get(cue);
    if (buf) {
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(voiceGain);
      src.onended = () => {
        if (this.activeVoice?.src === src) this.activeVoice = null;
      };
      src.start(t);
      this.activeVoice = { src, gain: voiceGain };
    } else {
      scheduleAnnouncerSynth(this.ctx, voiceGain, cueId, t, 1);
      this.activeVoice = { gain: voiceGain };
    }

    markTelemetry(cue, undefined, cueId);
    return true;
  }

  /** Play a high-tech menu UI buffer if already decoded on `this.ctx`; returns true if played. */
  playUiBuffer(sound: UiSound, out: AudioNode, bend = 1, when = this.ctx.currentTime + 0.001): boolean {
    const cue: SfxCueKey = `ui_${sound}`;
    void this.loadCue(cue);
    const buf = this.buffers.get(cue);
    if (!buf) return false;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = bend;
    const g = this.ctx.createGain();
    g.gain.value = 0.65;
    src.connect(g).connect(out);
    src.start(when);
    return true;
  }
}

/**
 * Helper for tests & offline verification: fetch and decode WAV cues into an arbitrary BaseAudioContext.
 */
export async function loadSfxBuffersForContext(
  ctx: BaseAudioContext,
  cues: readonly SfxCueKey[] = ALL_SFX_CUES,
): Promise<Map<SfxCueKey, AudioBuffer>> {
  const map = new Map<SfxCueKey, AudioBuffer>();
  await Promise.all(
    cues.map(async (cue) => {
      try {
        const res = await fetch(sfxAssetUrl(cue));
        if (!res.ok) return;
        const buf = await ctx.decodeAudioData(await res.arrayBuffer());
        map.set(cue, buf);
      } catch {
        // leave uncached
      }
    }),
  );
  return map;
}
