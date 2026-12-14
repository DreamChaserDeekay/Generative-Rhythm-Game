import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ALL_SFX_CUES,
  ANNOUNCER_CUES,
  GAME_SFX_IDS,
  HIT_SOUND_PACK_LABELS,
  HIT_SOUND_PACKS,
  SfxBank,
  feverPitch,
  milestonePitch,
  scheduleAnnouncerSynth,
  scheduleGameSfxSynth,
  scheduleHitPackSynth,
  sfxAssetUrl,
} from './sfxBank';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../settings/settings';

interface MockAudioEnv {
  ctx: AudioContext;
  out: AudioNode;
  oscillators: { type: string; started: number; stopped: number }[];
  bufferSources: { buffer: AudioBuffer | null; rate: number; started: number; stopped: number }[];
  gains: { value: number; ramps: number[] }[];
}

function createMockAudioEnv(): MockAudioEnv {
  const oscillators: MockAudioEnv['oscillators'] = [];
  const bufferSources: MockAudioEnv['bufferSources'] = [];
  const gains: MockAudioEnv['gains'] = [];

  const mkParam = (init = 0) => {
    const p = {
      value: init,
      setValueAtTime: (v: number) => {
        p.value = v;
      },
      linearRampToValueAtTime: (v: number) => {
        p.value = v;
      },
      exponentialRampToValueAtTime: (v: number) => {
        p.value = v;
      },
      setTargetAtTime: () => undefined,
      cancelScheduledValues: () => undefined,
    };
    return p;
  };

  const ctx = {
    sampleRate: 48_000,
    currentTime: 1.5,
    createGain: () => {
      const rec = { value: 1, ramps: [] as number[] };
      gains.push(rec);
      const param = mkParam(1);
      const origLin = param.linearRampToValueAtTime;
      param.linearRampToValueAtTime = (v: number) => {
        rec.ramps.push(v);
        origLin(v);
      };
      return {
        gain: new Proxy(param, {
          set(target, prop, val) {
            if (prop === 'value') rec.value = Number(val);
            (target as Record<string | symbol, unknown>)[prop] = val;
            return true;
          },
        }),
        connect: (n: unknown) => n,
        disconnect: () => undefined,
      };
    },
    createOscillator: () => {
      const rec = { type: 'sine', started: -1, stopped: -1 };
      oscillators.push(rec);
      return {
        set type(v: string) {
          rec.type = v;
        },
        get type() {
          return rec.type;
        },
        frequency: mkParam(440),
        connect: (n: unknown) => n,
        start: (t = 0) => {
          rec.started = t;
        },
        stop: (t = 0) => {
          rec.stopped = t;
        },
      };
    },
    createBiquadFilter: () => ({
      type: 'lowpass',
      frequency: mkParam(1000),
      Q: mkParam(1),
      connect: (n: unknown) => n,
    }),
    createBuffer: (ch: number, len: number, sr: number) => ({
      numberOfChannels: ch,
      length: len,
      sampleRate: sr,
      duration: len / sr,
      getChannelData: () => new Float32Array(len),
    }),
    createBufferSource: () => {
      const rec = { buffer: null as AudioBuffer | null, rate: 1, started: -1, stopped: -1 };
      bufferSources.push(rec);
      return {
        set buffer(b: AudioBuffer | null) {
          rec.buffer = b;
        },
        get buffer() {
          return rec.buffer;
        },
        playbackRate: new Proxy(mkParam(1), {
          set(target, prop, val) {
            if (prop === 'value') rec.rate = Number(val);
            (target as Record<string | symbol, unknown>)[prop] = val;
            return true;
          },
        }),
        onended: null as (() => void) | null,
        connect: (n: unknown) => n,
        start: (t = 0) => {
          rec.started = t;
        },
        stop: (t = 0) => {
          rec.stopped = t;
        },
      };
    },
  } as unknown as AudioContext;

  return { ctx, out: { connect: () => undefined } as unknown as AudioNode, oscillators, bufferSources, gains };
}

describe('Phase 6 SfxBank & audio asset contract', () => {
  it('defines 5 hit sound packs, 7 UI cues, 10 game SFX cues, and 6 announcer cues (28 total)', () => {
    expect(HIT_SOUND_PACKS).toEqual(['arcade', 'cyber', 'mechanical', 'crystal', 'drum']);
    for (const p of HIT_SOUND_PACKS) expect(HIT_SOUND_PACK_LABELS[p].length).toBeGreaterThan(0);
    expect(GAME_SFX_IDS).toHaveLength(10);
    expect(ANNOUNCER_CUES).toHaveLength(6);
    expect(ALL_SFX_CUES).toHaveLength(28);
  });

  it('resolves asset URLs relative to BASE_URL without hardcoding root /sfx', () => {
    expect(sfxAssetUrl('hit_arcade', '/')).toBe('/sfx/hit_arcade.wav');
    expect(sfxAssetUrl('vo_fever', '/game/sub')).toBe('/game/sub/sfx/vo_fever.wav');
    expect(sfxAssetUrl('sfx_clear', '/game/sub/')).toBe('/game/sub/sfx/sfx_clear.wav');
  });

  it('scales combo milestone and FEVER pitches monotonically by tier', () => {
    expect(milestonePitch(50)).toBe(1.0);
    expect(milestonePitch(100)).toBeGreaterThan(milestonePitch(50));
    expect(milestonePitch(200)).toBeGreaterThan(milestonePitch(100));
    expect(milestonePitch(500)).toBeGreaterThan(milestonePitch(200));
    expect(milestonePitch(1000)).toBeGreaterThan(milestonePitch(500));

    expect(feverPitch(2)).toBe(1.0);
    expect(feverPitch(3)).toBeGreaterThan(feverPitch(2));
    expect(feverPitch(4)).toBeGreaterThan(feverPitch(3));
    expect(feverPitch(5)).toBeGreaterThan(feverPitch(4));
  });

  it('validates client/public/sfx/manifest.json and all 28 mastered WAV files on disk', () => {
    const sfxDir = path.resolve(__dirname, '../../public/sfx');
    const manifestPath = path.join(sfxDir, 'manifest.json');
    expect(fs.existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as {
      sampleRate: number;
      truePeakCeilingDb: number;
      cues: Record<string, { file: string; category: string; attackMs: number; lufs: number; peakDbfs: number; bytes: number }>;
    };
    expect(manifest.sampleRate).toBe(48_000);
    expect(manifest.truePeakCeilingDb).toBe(-1.2);
    expect(Object.keys(manifest.cues).sort()).toEqual([...ALL_SFX_CUES].sort());

    for (const cue of ALL_SFX_CUES) {
      const m = manifest.cues[cue];
      const filePath = path.join(sfxDir, m.file);
      expect(fs.existsSync(filePath), `missing ${m.file}`).toBe(true);
      expect(fs.statSync(filePath).size).toBe(m.bytes);
      expect(m.peakDbfs).toBeLessThanOrEqual(-1.2);
      expect(m.attackMs).toBeLessThan(m.category === 'hit' ? 1.0 : 2.0);
    }
  });

  it('synthesizes instant fallback audio for every hit pack, game SFX, and announcer cue cleanly', () => {
    const env = createMockAudioEnv();
    for (const pack of HIT_SOUND_PACKS) {
      const end = scheduleHitPackSynth(env.ctx, env.out, pack, 2.0, 0.8);
      expect(end).toBeGreaterThan(2.02);
      expect(end).toBeLessThan(2.15);
    }
    for (const id of GAME_SFX_IDS) {
      const end = scheduleGameSfxSynth(env.ctx, env.out, id, 2.0, { pitch: 1.05, gain: 0.7 });
      expect(end).toBeGreaterThan(2.03);
    }
    for (const cue of ANNOUNCER_CUES) {
      const end = scheduleAnnouncerSynth(env.ctx, env.out, cue, 2.0, 0.8);
      expect(end).toBeGreaterThan(2.35);
    }
    expect(env.oscillators.every((o) => o.stopped > o.started)).toBe(true);
  });

  it('gates announcer voices strictly when disabled and enforces monophonic fade-out on replacement', () => {
    const env = createMockAudioEnv();
    const bank = new SfxBank(env.ctx, env.out);

    // Disabled -> plays nothing
    expect(bank.playAnnouncer('ready', false)).toBe(false);
    expect(env.oscillators).toHaveLength(0);
    expect(env.gains).toHaveLength(0);

    // Enabled -> schedules voice
    expect(bank.playAnnouncer('fever', true)).toBe(true);
    const firstOscCount = env.oscillators.length;
    expect(firstOscCount).toBeGreaterThan(0);

    // Second announcer cue replaces first monophonically (fades prior voice gain down to ~0)
    expect(bank.playAnnouncer('crash', true)).toBe(true);
    expect(env.oscillators.length).toBeGreaterThan(firstOscCount);
    expect(env.gains[0].ramps).toContain(0.0001);
  });

  it('plays one subtle stem attack for simultaneous notes', () => {
    const env = createMockAudioEnv();
    const bank = new SfxBank(env.ctx, env.out);
    bank.playStemAttack('arcade');
    const before = env.gains.length;
    expect(before).toBeGreaterThan(0);
    bank.playStemAttack('arcade');
    expect(env.gains.length).toBe(before);
    expect(DEFAULT_SETTINGS.stemAttack).toBe(false);
  });

  it('scales simultaneous chord hit taps by 1/sqrt(n) to prevent limiter distortion', () => {
    const env = createMockAudioEnv();
    const bank = new SfxBank(env.ctx, env.out);
    bank.playHit('arcade');
    const gain1 = env.gains[0].value;
    const before2 = env.gains.length;
    bank.playHit('arcade');
    const gain2 = env.gains[before2].value;
    expect(gain2).toBeLessThan(gain1);
    expect(gain2).toBeCloseTo(gain1 / Math.sqrt(2), 3);
  });

  it('sanitizes hitSoundPack and announcerVoice settings safely', () => {
    expect(DEFAULT_SETTINGS.hitSoundPack).toBe('arcade');
    // Announcer defaults OFF while procedural fallback voice assets are shipped
    expect(DEFAULT_SETTINGS.announcerVoice).toBe(false);

    expect(sanitizeSettings({ hitSoundPack: 'crystal', announcerVoice: true })).toMatchObject({
      hitSoundPack: 'crystal',
      announcerVoice: true,
    });
    expect(
      sanitizeSettings({
        hitSoundPack: 'invalid_pack' as unknown as (typeof HIT_SOUND_PACKS)[number],
        announcerVoice: 'yes' as unknown as boolean,
      }),
    ).toMatchObject({
      hitSoundPack: 'arcade',
      announcerVoice: false,
    });
  });
});
