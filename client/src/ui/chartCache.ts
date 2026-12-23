import { useSyncExternalStore } from 'react';
import { api, ApiError, type ChartRequest, type ServerChart, type Song } from '../api/client';
import type { KeyModeId } from '../engine/types';

/** What a generated chart is made of: the song as analysed, its difficulty, the options and the pattern. */
export interface ChartSpec {
  songId: string;
  /** The song's analysis as it stands (a new analysis or edited sections make other charts). */
  analysis: string;
  keyMode: KeyModeId;
  difficulty: string;
  targetLevel: number | null;
  /** The pattern made with 새 패턴 (null: the default one). */
  seed: number | null;
  /** The generation options as the generator gets them. */
  params: Record<string, unknown>;
}

/** A chart as the song select names it before its notes are needed. */
/**
 * What every generated chart is asked for besides its key mode and difficulty: the generator's own
 * defaults, spelled out (they are part of a chart's identity, so the records made before the
 * generation options were taken out of the game are still the same charts').
 */
export const GENERATION_PARAMS: Record<string, unknown> = Object.freeze({ style: 'balanced', rhythmSource: 'auto' });

export interface ChartBrief {
  chartId: string;
  level: number;
  noteCount: number;
  /** The seed it was made with (the default pattern's too; none for a chart not generated). */
  seed: number | null;
  /** Not made yet (Mapperatorinator makes a chart when it is opened): `level` is the one it aims at. */
  predicted?: boolean;
  /** Mapperatorinator is making it now, or it waits its turn (the other tiers of a key mode opened). */
  making?: boolean;
  queued?: boolean;
}

// The song list asks for the key of every tier of every song it shows: the parts of a key that are
// objects are written once per object (a song as listed, the options of the moment).
const stamps = new WeakMap<object, string>();
const paramsTexts = new WeakMap<object, string>();

/** The song's analysis as charts depend on it. */
export function analysisStamp(song: Pick<Song, 'analyzedAt' | 'sections'>): string {
  let stamp = stamps.get(song);
  if (stamp === undefined) {
    stamp = `${song.analyzedAt ?? ''}:${JSON.stringify(song.sections ?? null)}`;
    stamps.set(song, stamp);
  }
  return stamp;
}

function paramsText(params: Record<string, unknown>): string {
  let text = paramsTexts.get(params);
  if (text === undefined) {
    text = JSON.stringify(params);
    paramsTexts.set(params, text);
  }
  return text;
}

export function chartKey(spec: ChartSpec): string {
  const { songId, analysis, keyMode, difficulty, targetLevel, seed, params } = spec;
  return JSON.stringify([songId, analysis, keyMode, difficulty, targetLevel, seed, paramsText(params)]);
}

const SAVED = 'saved:';

/** The key of a saved (edited or imported) chart, which is known by its id. */
export const savedChartKey = (chartId: string) => `${SAVED}${chartId}`;

/** The server makes no chart of that key: a tier the song does not have (a saved chart that is gone is not one). */
export const tierAbsent = (store: Pick<ChartStore, 'failure'>, key: string): boolean => !key.startsWith(SAVED) && store.failure(key) === 404;

export function requestOf(spec: ChartSpec): ChartRequest {
  return { keyMode: spec.keyMode, difficulty: spec.difficulty, targetLevel: spec.targetLevel, seed: spec.seed, params: spec.params };
}

/** How Mapperatorinator made a chart (its meta.generator), or null for the built-in generator's. */
export function aiMaking(
  meta: ServerChart['meta'],
): {
  seconds: number | null;
  model: string | null;
  precision: string | null;
  encoder: string | null;
  /** Whose timing the chart has: the app's analysis ('app', the default) or the model's own timing pass ('model'). */
  timing: 'app' | 'model' | null;
  device: string | null;
} | null {
  const g = meta.generator as
    | { name?: string; model?: string; seconds?: number; wallSeconds?: number; precision?: string; encoder?: string; timing?: 'app' | 'model'; device?: string }
    | undefined;
  if (g?.name !== 'mapperatorinator') return null;
  return {
    // Older saved charts only recorded the time spent inside the worker.
    seconds: typeof g.wallSeconds === 'number' && Number.isFinite(g.wallSeconds) && g.wallSeconds >= 0
      ? g.wallSeconds
      : typeof g.seconds === 'number' ? g.seconds : null,
    model: g.model ?? null,
    precision: g.precision ?? null,
    // the encoder's precision when it differs from the rest (fp16 runs the encoder in fp32)
    encoder: g.encoder ?? null,
    timing: g.timing ?? null,
    device: g.device ?? null,
  };
}

/** "v32 · fp16(인코더 fp32) · 83초", "v32 · fp32 · 모델 박자 · 120초": what the chart info says about an AI chart's making. */
export function aiMakingLabel(meta: ServerChart['meta']): string | null {
  const ai = aiMaking(meta);
  if (!ai) return null;
  const precision = ai.precision === null ? null : `${ai.precision}${ai.encoder && ai.encoder !== ai.precision ? `(인코더 ${ai.encoder})` : ''}`;
  // the model's own timing is the exception worth naming: the chart's BPM is then the model's, not the app's
  const timing = ai.timing === 'model' ? '모델 박자' : null;
  const model = ai.model && meta.generator?.lora?.tag ? `${ai.model} + LoRA` : ai.model;
  const follow = meta.generator?.audioFollow;
  const alignment = follow ? (follow.moved || follow.relaned || follow.phaseMs ? '음원 보정' : '원안 유지') : null;
  return [model, precision, timing, alignment, ai.seconds !== null ? `${Math.round(ai.seconds)}초` : null].filter((x) => x !== null).join(' · ');
}

export function briefOf(meta: ServerChart['meta']): ChartBrief {
  const brief: ChartBrief = { chartId: meta.chartId, level: meta.level, noteCount: meta.noteCount, seed: meta.generator?.seed ?? null };
  const ai = meta as { predicted?: boolean; making?: boolean; queued?: boolean };
  if (ai.predicted) {
    brief.predicted = true;
    if (ai.making) brief.making = true;
    if (ai.queued) brief.queued = true;
  }
  return brief;
}

/** So many briefs (a few numbers each) and whole charts are kept, the oldest going first. */
const BRIEFS_KEPT = 4000;
const CHARTS_KEPT = 8;
/** So many briefs of generated charts outlive a restart (the ones asked for last), under the generator's version. */
export const BRIEFS_STORED = 2000;
export const BRIEFS_STORAGE_KEY = 'grg.briefs.v1';
/** In the generator the server names when its charts are Mapperatorinator's. */
const AI_GENERATOR = '+mapper-';
/** Answers that asking again will not change (a bad request, no such chart, one that cannot be made). */
const LASTING_FAILURES = new Set([400, 404, 422]);

interface Fetchers {
  chart: (spec: ChartSpec) => Promise<ServerChart>;
  meta: (spec: ChartSpec) => Promise<ServerChart['meta']>;
  saved: (chartId: string) => Promise<ServerChart>;
}

/**
 * The charts of the song select: the brief of every chart asked for, and the last few whole
 * charts, kept across the song select's visits (a play, the settings). A request is made once
 * however many ask for it. One the server refused for good (LASTING_FAILURES) is not made again
 * until it is asked for anew (`retry`); one that found the server or the network down is made
 * again the next time it is asked for (the song select asks once per visit of a song). Once the
 * server names its generator (`remember`), the briefs of generated charts also outlive a restart.
 */
export class ChartStore {
  private readonly briefs = new Map<string, ChartBrief>();
  /** The generator version the briefs are of (null: not heard yet, nothing is stored). */
  private generator: string | null = null;
  private readonly charts = new Map<string, ServerChart>();
  /** The requests that failed, with the server's status (0: no answer). */
  private readonly failed = new Map<string, number>();
  private readonly pending = new Map<string, Promise<unknown>>();
  private readonly listeners = new Set<() => void>();
  private version = 0;
  /**
   * The charts the player asked the server to make and that are not back yet (Enter on a tier, a
   * new pattern), by chart key. Kept here, not in the song select: the server goes on making them
   * while another screen is up, and the plate still says so when the song select is back.
   */
  private readonly asked = new Map<string, number>();

  constructor(private readonly fetchers: Fetchers) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Changes with everything stored (React re-renders on it). */
  readonly getVersion = (): number => this.version;

  /** Marks a chart asked for (on) or back (off). */
  markMaking(key: string, on: boolean): void {
    if (on === this.asked.has(key)) return;
    if (on) this.asked.set(key, performance.now());
    else this.asked.delete(key);
    this.changed();
  }

  /** The player asked for this chart and it is not back yet. */
  isMaking(key: string): boolean {
    return this.asked.has(key);
  }

  /** Local request time includes queueing and survives a visit to another screen. */
  makingSince(key: string): number | null {
    return this.asked.get(key) ?? null;
  }

  /** Some chart asked for is not back yet. */
  get makingAny(): boolean {
    return this.asked.size > 0;
  }

  brief(key: string): ChartBrief | null {
    return this.briefs.get(key) ?? null;
  }

  /** A whole chart kept (null: not loaded, or let go). */
  chart(key: string): ServerChart | null {
    return this.charts.get(key) ?? null;
  }

  /** Charts come from Mapperatorinator (the server's generator says so): a chart is made when it is opened, not ahead. */
  get aiCharts(): boolean {
    return this.generator?.includes(AI_GENERATOR) ?? false;
  }

  /**
   * Asks again for the brief of a chart not made yet (Mapperatorinator): it may be made now, or
   * being made, or waiting its turn. A known brief of a made chart is kept as it is.
   */
  refreshBrief(spec: ChartSpec): Promise<ChartBrief | null> {
    const key = chartKey(spec);
    const known = this.briefs.get(key);
    if (known && !known.predicted) return Promise.resolve(known);
    return this.once(`refresh:${key}`, async () => {
      try {
        this.keepBrief(key, briefOf(await this.fetchers.meta(spec)));
        this.changed();
      } catch {
        // the next round asks again
      }
      return this.briefs.get(key) ?? null;
    });
  }

  /** The request for it failed (and was not made again since). */
  hasFailed(key: string): boolean {
    return this.failed.has(key);
  }

  /** How the request for it failed: the server's status (0: no answer), null when it did not. */
  failure(key: string): number | null {
    return this.failed.get(key) ?? null;
  }

  /**
   * The server's generator (its version and AI settings): the briefs stored under it come back (the
   * song list shows their levels at once), and from now on what comes in is stored under it. Under
   * another one a chart Mapperatorinator has made stays its tier's (`keepsMade`): only what was not
   * made or refused is asked for again. Of any other generator everything goes.
   */
  remember(generator: string): void {
    if (generator === this.generator) return;
    // changed in this run (the AI settings, a server updated): what does not outlive it goes as well,
    // the saved charts (known by their id) stay
    const before = this.generator;
    const keeps = before === null || keepsMade(before, generator);
    const mine = [...this.briefs].filter(([key, brief]) => before === null || key.startsWith(SAVED) || (keeps && !brief.predicted));
    if (before !== null) {
      for (const key of [...this.failed.keys()]) if (!key.startsWith(SAVED)) this.failed.delete(key);
      if (!keeps) for (const key of [...this.charts.keys()]) if (!key.startsWith(SAVED)) this.charts.delete(key);
    }
    this.generator = generator;
    this.briefs.clear();
    for (const [key, brief] of [...storedBriefs(generator), ...mine]) this.keepBrief(key, brief, false);
    this.saveBriefs();
    this.changed();
  }

  /** Stores a chart (and its brief) under the key of what it was made of. */
  put(key: string, chart: ServerChart): void {
    this.failed.delete(key);
    this.keepBrief(key, briefOf(chart.meta));
    this.keepChart(key, chart);
    this.changed();
  }

  /** The whole generated chart of `spec` (after its brief, when that is on its way: one generation). */
  loadChart(spec: ChartSpec, retry = false): Promise<ServerChart | null> {
    const key = chartKey(spec);
    const brief = this.pending.get(`brief:${key}`);
    return this.load(
      key,
      async () => {
        await brief;
        return this.fetchers.chart(spec);
      },
      retry,
    );
  }

  /** A saved chart, by its id. */
  loadSaved(chartId: string, retry = false): Promise<ServerChart | null> {
    return this.load(savedChartKey(chartId), () => this.fetchers.saved(chartId), retry);
  }

  /** The brief of the generated chart of `spec` (the server makes the chart all the same). */
  loadBrief(spec: ChartSpec): Promise<ChartBrief | null> {
    const key = chartKey(spec);
    const known = this.briefs.get(key);
    if (known) {
      // the one asked for last goes last (stored with the next brief that comes in, kept the longest)
      this.keepBrief(key, known, false);
      return Promise.resolve(known);
    }
    const whole = this.pending.get(key);
    if (whole) return whole.then(() => this.briefs.get(key) ?? null);
    if (!this.pending.has(`brief:${key}`) && !this.askAgain(key, false)) return Promise.resolve(null);
    return this.once(`brief:${key}`, async () => {
      try {
        this.keepBrief(key, briefOf(await this.fetchers.meta(spec)));
        this.changed();
      } catch (e) {
        this.fail(key, e);
      }
      return this.briefs.get(key) ?? null;
    });
  }

  private load(key: string, fetch: () => Promise<ServerChart>, retry: boolean): Promise<ServerChart | null> {
    const kept = this.charts.get(key);
    if (kept) {
      // the one used last goes last (the first is let go first)
      this.keepChart(key, kept);
      return Promise.resolve(kept);
    }
    const running = this.pending.get(key) as Promise<ServerChart | null> | undefined;
    // one asking anew waits for the request under way, and asks again when it failed (to hear why)
    if (running) return retry ? running.then((c) => c ?? this.load(key, fetch, true)) : running;
    if (!this.askAgain(key, retry)) return Promise.resolve(null);
    return this.once(key, async () => {
      try {
        this.put(key, await fetch());
      } catch (e) {
        this.fail(key, e);
        // the one who asked anew hears why; the song select's own requests fail quietly
        if (retry) throw e;
      }
      return this.charts.get(key) ?? null;
    });
  }

  /**
   * Whether a chart that failed is asked for again: always when asked anew, else unless the server
   * refused it for good. Its failure is forgotten then (its plate is worked out again).
   */
  private askAgain(key: string, retry: boolean): boolean {
    const status = this.failed.get(key);
    if (status === undefined) return true;
    if (!retry && LASTING_FAILURES.has(status)) return false;
    this.failed.delete(key);
    this.changed();
    return true;
  }

  private fail(key: string, e: unknown): void {
    this.failed.set(key, e instanceof ApiError ? e.status : 0);
    this.changed();
  }

  // (nothing shows a request under way: starting one changes nothing anyone renders)
  private once<T>(key: string, run: () => Promise<T>): Promise<T> {
    const running = this.pending.get(key) as Promise<T> | undefined;
    if (running) return running;
    const promise = run().finally(() => this.pending.delete(key));
    this.pending.set(key, promise);
    return promise;
  }

  private keepBrief(key: string, brief: ChartBrief, save = true): void {
    this.briefs.delete(key);
    this.briefs.set(key, brief);
    while (this.briefs.size > BRIEFS_KEPT) this.briefs.delete(this.briefs.keys().next().value as string);
    if (save && !key.startsWith(SAVED)) this.saveBriefs();
  }

  /** The most recent briefs of generated charts, to the browser's storage (a saved chart is known by its id, and can be deleted). */
  private saveBriefs(): void {
    if (this.generator === null) return;
    const briefs = [...this.briefs].filter(([key]) => !key.startsWith(SAVED)).slice(-BRIEFS_STORED);
    try {
      localStorage.setItem(BRIEFS_STORAGE_KEY, JSON.stringify({ generator: this.generator, briefs }));
    } catch {
      // storage unavailable or full: the briefs stay for this run only
    }
  }

  private keepChart(key: string, chart: ServerChart): void {
    this.charts.delete(key);
    this.charts.set(key, chart);
    while (this.charts.size > CHARTS_KEPT) this.charts.delete(this.charts.keys().next().value as string);
  }

  private changed(): void {
    this.version++;
    for (const listener of this.listeners) listener();
  }
}

/**
 * Both are Mapperatorinator, under other AI settings or in another version: the server answers a tier
 * with the chart it has made for it all the same (server: made_before in api/app.py), so what is
 * known of a made chart holds under the other one too.
 */
function keepsMade(before: string, now: string): boolean {
  return before.includes(AI_GENERATOR) && now.includes(AI_GENERATOR);
}

/**
 * The briefs stored for `generator`, oldest first: all of those stored under it, the made charts' of
 * those stored under another it `keepsMade` of (none of any other generator, or of a storage that is
 * unreadable).
 */
function storedBriefs(generator: string): [string, ChartBrief][] {
  try {
    const stored = JSON.parse(localStorage.getItem(BRIEFS_STORAGE_KEY) ?? 'null') as { generator?: unknown; briefs?: unknown } | null;
    if (typeof stored?.generator !== 'string' || !Array.isArray(stored.briefs)) return [];
    const same = stored.generator === generator;
    if (!same && !keepsMade(stored.generator, generator)) return [];
    return stored.briefs
      .filter((e): e is [string, ChartBrief] => Array.isArray(e) && typeof e[0] === 'string' && typeof e[1]?.level === 'number' && (same || !e[1].predicted))
      .slice(-BRIEFS_STORED);
  } catch {
    return [];
  }
}

export const chartStore = new ChartStore({
  chart: async (spec) => (await api.generate(spec.songId, requestOf(spec))).chart,
  meta: (spec) => api.chartMeta(spec.songId, requestOf(spec)),
  saved: (chartId) => api.chart(chartId),
});

/** The chart store's version: a component re-renders when a chart or a brief comes in. */
export function useChartStore(): number {
  return useSyncExternalStore(chartStore.subscribe, chartStore.getVersion);
}
