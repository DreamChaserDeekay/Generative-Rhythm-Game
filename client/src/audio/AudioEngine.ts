import instrumentsJson from '@config/instruments.json';
import { AudioClock, type SongClock } from './clock';
import { loadFxCore } from './fxCore';
import { SfxBank, type AnnouncerCueId, type GameSfxId, type HitSoundPack } from './sfxBank';
import { scheduleStemCut } from './stemKeysounds';

export type AudioOutputMode = 'low' | 'stable';

/** Ask for the smallest supported device buffer. Keep the original browser
 * policy for drivers that drop samples with a short buffer. */
function openOutput(mode: AudioOutputMode): AudioContext {
  if (mode === 'low') {
    try {
      return new AudioContext({ latencyHint: 0 });
    } catch (err) {
      if (!(err instanceof TypeError || (err instanceof DOMException && err.name === 'NotSupportedError'))) throw err;
    }
  }
  return new AudioContext({ latencyHint: 'interactive' });
}

/** Scheduling margin so `start()` never asks Web Audio to begin in the past. */
const START_MARGIN_SEC = 0.1;
const ANALYSER_FFT = 1024;
/** Ramp where a stem leaves or rejoins the mix (config/instruments.json). */
const CUT_FADE_SEC = instrumentsJson.keysound.fadeMs / 1000;
/** Note keysounds play this much louder than their own level, so a hit stands out over the song. */
const KEYSOUND_BOOST = 1.2;
/** The output is left as it is up to this level; above it a soft shoulder keeps it under full scale. */
const LIMIT_KNEE = 0.9;
/** The limiter's curve covers inputs up to this many times full scale. */
const LIMIT_RANGE = 4;
const LIMIT_POINTS = 4097;
/** A song going out muffled (muffleOut): the low-pass starts open here and ends down here (Hz). */
const MUFFLE_OPEN_HZ = 18000;
const MUFFLE_FLOOR_HZ = 220;
/** The share of a muffled way out the low-pass takes to come down to its cutoff, and the share the song keeps its level for. */
const MUFFLE_CLOSE = 0.35;
const MUFFLE_HOLD = 0.25;
/** A song running down like a tape (tapeStop) keeps its level for this share of the way, then falls silent as it stands still. */
const TAPE_HOLD = 0.55;

/**
 * The output limiter's curve over inputs from -LIMIT_RANGE to LIMIT_RANGE: the input itself up to
 * the knee, then a tanh shoulder that rises toward full scale and never goes past it (1 comes out
 * at 0.976, 1.2 at 0.9995). It shapes each sample, with no latency: a compressor's lookahead would put the
 * music late on the song clock.
 */
export function softLimitCurve(points = LIMIT_POINTS, range = LIMIT_RANGE, knee = LIMIT_KNEE): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(points);
  for (let i = 0; i < points; i++) {
    const x = ((2 * i) / (points - 1) - 1) * range;
    const a = Math.abs(x);
    curve[i] = Math.sign(x) * (a <= knee ? a : knee + (1 - knee) * Math.tanh((a - knee) / (1 - knee)));
  }
  return curve;
}

/** The output limiter, playing into `destination`: connect sources to the node returned. */
export function softLimiter(ctx: BaseAudioContext, destination: AudioNode): AudioNode {
  const input = ctx.createGain();
  // the shaper reads its curve over -1..1
  input.gain.value = 1 / LIMIT_RANGE;
  const shaper = ctx.createWaveShaper();
  shaper.curve = softLimitCurve();
  shaper.oversample = 'none';
  input.connect(shaper).connect(destination);
  return input;
}

export interface BufferPlacement {
  /** Song time (ms) of the buffer's first sample. */
  originMs: number;
  /** Song ms per real ms: the buffer was time-stretched by this factor (practice speed). */
  rate: number;
}

/** A stem taken out of the mix over song-time ranges, where its keysounds play instead. */
export interface StemCut {
  /** Same length and placement as the song buffer. */
  buffer: AudioBuffer;
  /** Song-ms ranges, in order and apart. */
  ranges: readonly (readonly [number, number])[];
}

/**
 * Plays one song buffer and exposes song time on the `performance.now()` timeline.
 * Song time 0 is the first sample of the song; negative values are lead-in. A practice buffer
 * holds only a stretched segment, so it carries its origin and rate.
 *
 * Keysounds of a generated chart take their stems out of the mix: each stem plays as another
 * source, sample-aligned with the mix and phase-inverted, whose gain steps from 0 (mix untouched)
 * to -1 (mix - stem) over the stem's keysound ranges. No accompaniment buffer is needed, and the
 * stems sum to the mix, so the hits put the song back together, the keysounded stems
 * KEYSOUND_BOOST louder. The music and the effects reach the speakers through softLimiter, so
 * those louder keysounds over a loud song do not clip.
 */
export class AudioEngine implements SongClock {
  readonly ctx: AudioContext;
  readonly clock: AudioClock;
  /** Taps the music for the background visualizer. */
  readonly analyser: AnalyserNode;
  /** Note keysounds join the music here (music volume and visualizer), at setKeysoundGain's level. */
  readonly keysoundBus: GainNode;
  /**
   * The menus' sounds join the output here (ui/uiSound.ts), at their own level: beside the music and a play's
   * effects, under the same limiter. One context for all the app's sound: a second one for the menus kept a
   * second stream to the speakers open for the whole run.
   */
  readonly uiBus: GainNode;
  /** Gameplay SFX, hit packs, and announcer voices join here (under sfxVolume & softLimiter, bypassing FxRack). */
  readonly sfxBus: GainNode;
  /** Mastered SFX & announcer sound bank sharing this single AudioContext. */
  readonly sfx: SfxBank;
  private readonly musicGain: GainNode;
  private readonly output: AudioNode;
  private silentClock = false;
  private readonly sfxGain: GainNode;
  private buffer: AudioBuffer | null = null;
  private cuts: StemCut[] = [];
  private placement: BufferPlacement = { originMs: 0, rate: 1 };
  private source: AudioBufferSourceNode | null = null;
  private cutSources: AudioBufferSourceNode[] = [];
  /** The gains that take the stems out of the mix over their keysound ranges. */
  private cutGains: GainNode[] = [];
  private sourceGain: GainNode | null = null;
  /** The low-pass over a song on its muffled way out (muffleOut): there only then, so that a play's music is the buffer as it is. */
  private sourceFilter: BiquadFilterNode | null = null;
  private anchorSec = 0;
  private pausedSongMs: number | null = 0;
  /** Context time from which the music carries the song as it plays from its last start (see playingSince). */
  private startedSec = 0;
  /**
   * What the music passes through after its level, on its way to the visualizer (null: nothing): a play's FX
   * rack (audio/fxRack.ts). The song and the note keysounds are under it together; the effects' sounds and the
   * menus' are not.
   */
  private insert: { input: AudioNode; output: AudioNode } | null = null;

  constructor(mode: AudioOutputMode = 'low') {
    this.ctx = openOutput(mode);
    this.clock = new AudioClock(this.ctx);
    this.musicGain = this.ctx.createGain();
    this.sfxGain = this.ctx.createGain();
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = ANALYSER_FFT;
    this.analyser.smoothingTimeConstant = 0.62;
    this.keysoundBus = this.ctx.createGain();
    this.setKeysoundGain(1);
    const output = softLimiter(this.ctx, this.ctx.destination);
    this.output = output;
    this.keysoundBus.connect(this.musicGain);
    this.musicGain.connect(this.analyser);
    this.analyser.connect(output);
    this.sfxGain.connect(output);
    this.sfxBus = this.sfxGain;
    this.sfx = new SfxBank(this.ctx, this.sfxGain);
    this.uiBus = this.ctx.createGain();
    this.uiBus.connect(output);
    // FX 사운드's worklet (audio/fxCore.ts), ready by the time a play starts; a play without it uses Web Audio's own nodes
    void loadFxCore(this.ctx);
  }

  /** Must be called from a user gesture before playback (autoplay policy). */
  async unlock(): Promise<void> {
    if (this.ctx.state !== 'running') await this.ctx.resume();
    void this.sfx.preload();
  }

  async load(url: string): Promise<AudioBuffer> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`오디오를 불러오지 못했습니다 (${res.status})`);
    return this.ctx.decodeAudioData(await res.arrayBuffer());
  }

  /** `cuts` (stems with the same length and placement as `buffer`) leave the mix to keysounds. */
  setBuffer(buffer: AudioBuffer | null, placement: BufferPlacement = { originMs: 0, rate: 1 }, cuts: readonly StemCut[] = []): void {
    this.stop();
    this.buffer = buffer;
    this.placement = placement;
    this.cuts = buffer ? cuts.filter((c) => c.buffer.length === buffer.length && c.ranges.length > 0) : [];
  }

  get rate(): number {
    return this.placement.rate;
  }

  /** The song's buffer and where it sits on the song's timeline (for what plays parts of it again: the FX rack's retrigger). */
  get songBuffer(): AudioBuffer | null {
    return this.buffer;
  }

  get songPlacement(): BufferPlacement {
    return this.placement;
  }

  /**
   * Context time from which the music carries the song as it plays from its last start: the song is laid anew on
   * the context's time at each start (a pause's restart), and before this the music held something else.
   */
  get playingSince(): number {
    return this.startedSec;
  }

  /**
   * Puts `insert` between the music's level and the visualizer (null: takes it out): the song and the note
   * keysounds go in at its `input` and come out of its `output` from now on. Set as a play starts, taken out as it
   * is left.
   */
  setInsert(insert: { input: AudioNode; output: AudioNode } | null): void {
    this.musicGain.disconnect();
    this.insert?.output.disconnect();
    this.insert = insert;
    if (insert) {
      this.musicGain.connect(insert.input);
      insert.output.connect(this.analyser);
    } else this.musicGain.connect(this.analyser);
  }

  /** Song time at which the buffer ends. */
  get durationMs(): number {
    return this.buffer ? this.placement.originMs + this.buffer.duration * 1000 * this.placement.rate : 0;
  }

  get isPaused(): boolean {
    return this.pausedSongMs !== null;
  }

  /** Start playback so that song time `fromMs` is heard `leadInMs` (real ms) from now. */
  start(fromMs: number, leadInMs: number): void {
    this.stopSource();
    const { originMs, rate } = this.placement;
    const when = this.ctx.currentTime + START_MARGIN_SEC + leadInMs / 1000;
    this.anchorSec = when - fromMs / 1000 / rate;
    this.startedSec = when;
    this.pausedSongMs = null;
    this.routeMusic();
    this.clock.sample();
    if (!this.buffer) return;
    // Position inside the (stretched) buffer, in buffer seconds.
    const bufferSec = (fromMs - originMs) / 1000 / rate;
    const offsetSec = Math.max(0, bufferSec);
    if (offsetSec >= this.buffer.duration) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.buffer;
    const gain = this.ctx.createGain();
    src.connect(gain);
    gain.connect(this.musicGain);
    const at = when + Math.max(0, -bufferSec);
    src.start(at, offsetSec);
    this.source = src;
    this.sourceGain = gain;
    for (const cut of this.cuts) {
      // same start time and offset as the mix: sample-aligned, so the inverted copy cancels exactly
      const stem = this.ctx.createBufferSource();
      stem.buffer = cut.buffer;
      const cutGain = this.ctx.createGain();
      scheduleStemCut(cutGain.gain, cut.ranges, fromMs, at, (ms) => this.contextTimeForSong(ms), CUT_FADE_SEC);
      stem.connect(cutGain);
      cutGain.connect(gain);
      stem.start(at, offsetSec);
      this.cutSources.push(stem);
      this.cutGains.push(cutGain);
    }
  }

  /**
   * The song goes out at a play's end as if a door closed on it: a low-pass comes down over it, to `cutoffHz`
   * and on down, while it fades over `ms`, and it stops. The note keysounds are not under it.
   */
  muffleOut(ms: number, cutoffHz: number): void {
    if (!this.source || !this.sourceGain || this.sourceFilter) return;
    const t = this.ctx.currentTime;
    const end = t + ms / 1000;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(MUFFLE_OPEN_HZ, t);
    filter.frequency.exponentialRampToValueAtTime(cutoffHz, t + (MUFFLE_CLOSE * ms) / 1000);
    filter.frequency.exponentialRampToValueAtTime(MUFFLE_FLOOR_HZ, end);
    this.sourceGain.disconnect();
    this.sourceGain.connect(filter);
    filter.connect(this.musicGain);
    this.sourceFilter = filter;
    const gain = this.sourceGain.gain;
    gain.setValueAtTime(gain.value, t);
    gain.linearRampToValueAtTime(gain.value, t + (MUFFLE_HOLD * ms) / 1000);
    gain.linearRampToValueAtTime(0, end);
    this.stopAt(end + 0.05);
  }

  /**
   * A failed play: the song runs down as a tape does when its motor stops, slower and lower to a standstill
   * over `ms`, and stops. Only what is heard changes: the song clock runs on as it was.
   */
  tapeStop(ms: number): void {
    if (!this.source || !this.sourceGain) return;
    const t = this.ctx.currentTime;
    const end = t + ms / 1000;
    // the stems left to the keysounds come back into the mix (their keysounds end with the play): all of the song runs down
    for (const cut of this.cutGains) {
      cut.gain.cancelScheduledValues(t);
      cut.gain.setValueAtTime(cut.gain.value, t);
      cut.gain.linearRampToValueAtTime(0, t + CUT_FADE_SEC);
    }
    // (they run down with it, so whatever of them is still taken out cancels to the end)
    for (const node of [this.source, ...this.cutSources]) {
      node.playbackRate.setValueAtTime(1, t);
      node.playbackRate.linearRampToValueAtTime(0.001, end);
    }
    const gain = this.sourceGain.gain;
    gain.setValueAtTime(gain.value, t);
    gain.linearRampToValueAtTime(gain.value, t + (TAPE_HOLD * ms) / 1000);
    gain.linearRampToValueAtTime(0, end);
    this.stopAt(end + 0.05);
  }

  /** The song's sources stop at context time `when`. */
  private stopAt(when: number): void {
    for (const node of [this.source, ...this.cutSources]) {
      try {
        node?.stop(when);
      } catch {
        // already stopped
      }
    }
  }

  /** Freeze song time at the current position and stop the audio. */
  pause(perfNow: number = performance.now()): number {
    const at = this.songTimeAtPerf(perfNow);
    this.stopSource();
    this.pausedSongMs = at;
    return at;
  }

  stop(): void {
    this.stopSource();
    this.pausedSongMs = 0;
  }

  songTimeAtPerf(perfMs: number): number {
    if (this.pausedSongMs !== null) return this.pausedSongMs;
    return (this.clock.contextTimeAtPerf(perfMs) - this.anchorSec) * 1000 * this.placement.rate;
  }

  /** AudioContext time at which song time `songMs` plays (to schedule sounds on the song). */
  contextTimeForSong(songMs: number): number {
    return this.anchorSec + songMs / 1000 / this.placement.rate;
  }

  perfAtSongTime(songMs: number): number {
    return this.clock.perfAtContextTime(this.anchorSec + songMs / 1000 / this.placement.rate);
  }

  setMusicVolume(volume: number): void {
    this.musicGain.gain.value = volume;
    this.routeMusic();
  }

  /**
   * Chromium moves silent output to a timer after 30 s. A terminal analyser
   * with live input keeps the device clock running (automatic pull). Use the
   * existing visualizer while a muted song runs. Nothing is added to the
   * signal, and the device can idle again in menus or on pause.
   */
  private routeMusic(playing = this.pausedSongMs === null): void {
    const silent = playing && this.musicGain.gain.value === 0;
    if (silent === this.silentClock) return;
    if (silent) this.analyser.disconnect(this.output);
    else this.analyser.connect(this.output);
    this.silentClock = silent;
  }

  setSfxVolume(volume: number): void {
    this.sfxGain.gain.value = volume;
  }

  /**
   * Level of the note keysounds: `gain` is their own (an imported chart's, which keeps its mix from
   * clipping; 1 for a generated chart's stems), raised by KEYSOUND_BOOST.
   */
  setKeysoundGain(gain: number): void {
    this.keysoundBus.gain.value = gain * KEYSOUND_BOOST;
  }

  /** Short 0 ms-attack percussive hit sound from one of the 5 commercial hit sound packs. */
  playHitSound(pack: HitSoundPack = 'arcade'): void {
    this.sfx.playHit(pack);
  }

  playStemAttack(pack: HitSoundPack): void {
    this.sfx.playStemAttack(pack);
  }

  /** Play a gameplay, cinematic, or result screen SFX on `sfxBus` (bypasses FxRack). */
  playGameSfx(id: GameSfxId, opts?: { pitch?: number; gain?: number }): void {
    this.sfx.playGameSfx(id, opts);
  }

  /** Play a monophonic announcer cue on `sfxBus` when `enabled` is true. */
  playAnnouncer(cue: AnnouncerCueId, enabled: boolean): boolean {
    return this.sfx.playAnnouncer(cue, enabled);
  }

  private stopSource(): void {
    for (const node of [this.source, ...this.cutSources]) {
      if (!node) continue;
      try {
        node.stop();
      } catch {
        // already stopped
      }
      node.disconnect();
    }
    this.sourceGain?.disconnect();
    this.sourceFilter?.disconnect();
    this.sourceFilter = null;
    this.source = null;
    this.routeMusic(false);
    this.cutSources = [];
    this.cutGains = [];
    this.sourceGain = null;
  }
}

let shared: AudioEngine | null = null;
let outputMode: AudioOutputMode = 'low';

/** A context's device buffer cannot change in place. Keep a menu preview
 * alive until leaving the menus, then release the old device before play. */
export function selectAudioOutput(mode: AudioOutputMode, inMenu: boolean): boolean {
  if (outputMode === mode || (inMenu && shared)) return false;
  outputMode = mode;
  if (!shared) return false;
  shared.stop();
  void shared.ctx.close().catch(() => undefined);
  shared = null;
  return true;
}

/** One AudioContext for the whole app; created lazily on the first user gesture. */
export function getAudioEngine(): AudioEngine {
  shared ??= new AudioEngine(outputMode);
  return shared;
}
