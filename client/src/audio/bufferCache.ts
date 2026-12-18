import { api } from '../api/client';
import type { AudioTrack, Chart, StemName } from '../engine/types';
import { getAudioEngine } from './AudioEngine';
import { audioTrack, type MelodyRoute } from './stemKeysounds';
import { loadKeysoundBank, renderBgm, type KeysoundBank } from './keysounds';

const MAX_ENTRIES = 3;
/** One song's stems, including separate piano and guitar if in use. */
const MAX_STEM_ENTRIES = 6;
const MAX_KEYSOUND_ENTRIES = 2;
const cache = new Map<string, Promise<AudioBuffer>>();
const stems = new Map<string, Promise<AudioBuffer>>();
const banks = new Map<string, Promise<KeysoundBank>>();
const bgms = new Map<string, Promise<AudioBuffer>>();

function lru<T>(map: Map<string, Promise<T>>, key: string, make: () => Promise<T>, max: number): Promise<T> {
  const hit = map.get(key);
  if (hit) {
    map.delete(key);
    map.set(key, hit);
    return hit;
  }
  const loading = make();
  loading.catch(() => {
    if (map.get(key) === loading) map.delete(key);
  });
  map.set(key, loading);
  while (map.size > max) map.delete(map.keys().next().value as string);
  return loading;
}

/** Keysound sprite of an imported song. */
export function keysoundBank(songId: string): Promise<KeysoundBank> {
  return lru(banks, songId, () => loadKeysoundBank(songId), MAX_KEYSOUND_ENTRIES);
}

/** The chart's background keysounds rendered into one buffer (the play's song audio). */
export function keysoundBgm(songId: string, chart: Chart): Promise<AudioBuffer> {
  const last = Math.max(0, ...chart.notes.map((n) => n.endT ?? n.t), ...(chart.bgm ?? []).map((e) => e.t));
  const duration = Math.max(chart.meta.durationMs ?? 0, last + 2000);
  return lru(bgms, chart.meta.chartId, async () => renderBgm(chart, await keysoundBank(songId), duration), MAX_KEYSOUND_ENTRIES);
}

function cached(key: string, url: string): Promise<AudioBuffer> {
  return lru(cache, key, () => getAudioEngine().load(url), MAX_ENTRIES);
}

/** Decoded canonical audio for a song, kept for quick retries. */
export function songBuffer(songId: string): Promise<AudioBuffer> {
  return cached(songId, api.audioUrl(songId));
}

/** Decoded stem audio (the server separates it on first request). */
export function stemBuffer(songId: string, stem: StemName): Promise<AudioBuffer> {
  return lru(stems, `${songId}:${stem}`, () => getAudioEngine().load(api.stemUrl(songId, stem)), MAX_STEM_ENTRIES);
}

export interface LoadedStems {
  buffers: Map<AudioTrack, AudioBuffer>;
  route?: MelodyRoute;
}

/** Decode only the tracks a chart uses. Never mix a partial HQ set with a
 * four-track 'other' that already contains the guitar and piano. */
export async function stemBuffers(songId: string, names: readonly StemName[], notes: Chart['notes']): Promise<LoadedStems> {
  try {
    const info = await api.separation(songId, true);
    if (info.state === 'ready' && info.enabled && info.melody && info.hopMs) {
      const route = { melody: info.melody, hopMs: info.hopMs };
      const tracks = new Set<AudioTrack>();
      for (const n of notes) {
        if (n.src && names.includes(n.src)) tracks.add(audioTrack(n, route)!);
      }
      const loaded = await Promise.all([...tracks].map(async (track) => {
        const key = `${songId}:${info.revision}:${track}`;
        const buffer = await lru(stems, key, () => getAudioEngine().load(api.trackUrl(songId, track, info.revision)), MAX_STEM_ENTRIES);
        return [track, buffer] as const;
      }));
      return { buffers: new Map(loaded), route };
    }
  } catch {
    // A missing upgrade, an older server or a failed decode still plays the original set.
  }
  const buffers = await Promise.all(names.map((n) => stemBuffer(songId, n)));
  return { buffers: new Map(names.map((n, i) => [n, buffers[i]])) };
}

export function forgetSongBuffer(songId: string): void {
  cache.delete(songId);
  for (const key of [...stems.keys()]) if (key.startsWith(`${songId}:`)) stems.delete(key);
  banks.delete(songId);
}
