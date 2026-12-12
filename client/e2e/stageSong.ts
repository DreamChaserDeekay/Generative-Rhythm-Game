import { expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

/**
 * A song with a form (intro, verses, pre-choruses, choruses, a bridge, an outro: the server's own
 * synthesized one) and a chart of the tests' own made from its analysis, for the plays that show what the
 * stage does over a whole song: this machine has no GPU for the generator, and the demo songs are one
 * section long. The chart follows the song's sounds (its analysed onsets, on the grid), denser where the
 * song is louder, with the sections the analysis found and the camera cues the server makes of the notes.
 */
export const STAGE_SONG = 'Stage Lights';
export const STAGE_BPM = 128;

const venvPython = process.platform === 'win32' ? '../server/.venv/Scripts/python.exe' : '../server/.venv/bin/python';
const python = process.env.GRG_PYTHON ?? (existsSync(venvPython) ? venvPython : 'python');
const DIR = 'test-results/stage-song';

const MAKE_SONG = `
import sys, soundfile as sf
from rhythm_server.synth import make_structured_song
s = make_structured_song(bpm=${STAGE_BPM}, seed=4)
sf.write(sys.argv[1], s.pcm, s.sample_rate, subtype="PCM_16")
`;

const MAKE_CAMERA = `
import sys, json
from rhythm_server.chart.camera_notes import camera_from_notes
from rhythm_server.chart.lanes import lane_infos
d = json.load(open(sys.argv[1]))
print(json.dumps(camera_from_notes(d["notes"], d["timing"], lane_infos(d["keyMode"]), None)))
`;

export interface StageNote {
  beat: number;
  t: number;
  lane: number;
  type: 'tap' | 'hold';
  endBeat?: number;
  endT?: number;
}

interface Onset {
  t: number;
  strength: number;
  pitch: number;
  sustainEnd: number;
  melody: number;
}

interface Analysis {
  durationMs: number;
  timing: { offsetMs: number; tempoMap: { beat: number; bpm: number }[]; meter: { measure: number; beatsPerMeasure: number }[] };
  onsets: Onset[];
  sections: { startBeat: number; endBeat: number; label: string; group: string; energy: number; loopBars?: number; confidence?: number }[];
}

export interface StageSong {
  id: string;
  analysis: Analysis;
}

type SongRow = { id: string; title: string; status: string; hasCover: boolean };

const songs = async (page: Page) => (await (await page.request.get('/api/songs')).json()).songs as SongRow[];

/** The song is in the library (made and uploaded when it is not), analysed, with a jacket; its id and analysis. */
export async function stageSong(page: Page, cover = '../design-mockups/public/covers/2abb268a451c6b58.jpg'): Promise<StageSong> {
  const find = async () => (await songs(page)).find((s) => s.title === STAGE_SONG);
  if (!(await find())) {
    mkdirSync(DIR, { recursive: true });
    const wav = `${DIR}/${STAGE_SONG}.wav`;
    if (!existsSync(wav)) execFileSync(python, ['-c', MAKE_SONG, wav], { env: { ...process.env, PYTHONPATH: '../server' } });
    const res = await page.request.post('/api/songs', { multipart: { file: { name: `${STAGE_SONG}.wav`, mimeType: 'audio/wav', buffer: readFileSync(wav) } } });
    expect(res.ok()).toBe(true);
  }
  await expect.poll(async () => (await find())?.status, { timeout: 120_000 }).toBe('ready');
  const song = (await find())!;
  if (!song.hasCover && existsSync(cover)) {
    await page.request.post(`/api/songs/${song.id}/cover`, { multipart: { file: { name: 'cover.jpg', mimeType: 'image/jpeg', buffer: readFileSync(cover) } } });
  }
  const analysis = (await (await page.request.get(`/api/songs/${song.id}/analysis`)).json()) as Analysis;
  return { id: song.id, analysis };
}

const LEVELS: Record<string, number> = { EASY: 3, NORMAL: 8, HARD: 12, EXPERT: 16, ELITE: 20 };
/** The share of the song's sounds a tier plays, and its finest step (parts of a beat). */
const TIERS: Record<string, { keep: number; step: number; chords: number }> = {
  EASY: { keep: 0.3, step: 1, chords: 0 },
  NORMAL: { keep: 0.5, step: 2, chords: 0.1 },
  HARD: { keep: 0.7, step: 2, chords: 0.25 },
  EXPERT: { keep: 0.9, step: 4, chords: 0.4 },
  ELITE: { keep: 1, step: 4, chords: 0.6 },
};

function laneKinds(keyMode: string): { id: string; kind: string }[] {
  const modes = (JSON.parse(readFileSync('../config/keymodes.json', 'utf8')) as { modes: Record<string, { lanes: { id: string; kind: string }[] }> }).modes;
  return modes[keyMode].lanes;
}

/**
 * The chart's notes: the song's sounds on the tier's grid, the stronger ones first (and more of them where
 * the song is louder), each in a lane after its pitch, a long note where a tune's sound is held a beat or
 * more, a chord on the strong beats; in a mode with side lanes, a long side note over the first bar of every
 * four of the loud sections, left and right in turn.
 */
export function stageNotes(analysis: Analysis, keyMode: string, difficulty: string): StageNote[] {
  const tier = TIERS[difficulty] ?? TIERS.HARD;
  const lanes = laneKinds(keyMode);
  const keys = lanes.map((l, i) => (l.kind === 'side' ? -1 : i)).filter((i) => i >= 0);
  const sides = lanes.map((l, i) => (l.kind === 'side' ? i : -1)).filter((i) => i >= 0);
  const { offsetMs, tempoMap } = analysis.timing;
  const beatMs = 60_000 / tempoMap[0].bpm;
  const ms = (beat: number) => offsetMs + beat * beatMs;
  const beatOf = (t: number) => (t - offsetMs) / beatMs;
  const energyAt = (beat: number) => analysis.sections.find((s) => beat >= s.startBeat && beat < s.endBeat)?.energy ?? 0.5;
  // one sound a grid step: the strongest of those that fall on it
  const steps = new Map<number, Onset>();
  for (const o of analysis.onsets) {
    const at = Math.round(beatOf(o.t) * tier.step);
    if (at < 8 * tier.step) continue;
    const there = steps.get(at);
    if (!there || o.strength > there.strength) steps.set(at, o);
  }
  const ranked = [...steps.values()].map((o) => o.strength).sort((a, b) => a - b);
  const notes: StageNote[] = [];
  const busyUntil = new Array<number>(lanes.length).fill(-1);
  let last = -1;
  for (const [at, o] of [...steps.entries()].sort((a, b) => a[0] - b[0])) {
    const beat = at / tier.step;
    // a louder section keeps more of its sounds
    const keep = Math.min(1, tier.keep * (0.55 + 0.6 * energyAt(beat)));
    const floor = ranked[Math.floor((1 - keep) * (ranked.length - 1))];
    const onBeat = at % tier.step === 0;
    if (o.strength < floor && !(onBeat && beat % 2 === 0)) continue;
    const free = keys.filter((k) => busyUntil[k] < beat - 1e-6);
    if (free.length === 0) continue;
    // its lane after its pitch, never the lane just played where another is free
    const want = keys[Math.abs(Math.round(o.pitch || at * 7)) % keys.length];
    const order = [...free].sort((a, b) => Math.abs(a - want) - Math.abs(b - want));
    const lane = order.find((k) => k !== last) ?? order[0];
    const heldBeats = beatOf(o.sustainEnd) - beat;
    if (o.melody >= 1 && heldBeats >= 1 && tier.step > 1 && free.length > 1) {
      const endBeat = beat + Math.min(4, Math.floor(heldBeats * 2) / 2);
      notes.push({ beat, t: ms(beat), lane, type: 'hold', endBeat, endT: ms(endBeat) });
      busyUntil[lane] = endBeat + 0.5;
    } else {
      notes.push({ beat, t: ms(beat), lane, type: 'tap' });
      busyUntil[lane] = beat;
    }
    last = lane;
    // a chord on the strong beats of the loud parts
    if (onBeat && beat % 4 === 0 && o.strength > 0.3 && energyAt(beat) * tier.chords > 0.2) {
      const other = free.filter((k) => k !== lane).sort((a, b) => Math.abs(b - lane) - Math.abs(a - lane))[0];
      if (other !== undefined) {
        notes.push({ beat, t: ms(beat), lane: other, type: 'tap' });
        busyUntil[other] = beat;
      }
    }
  }
  if (sides.length > 0) {
    let turn = 0;
    for (const s of analysis.sections) {
      if (s.energy < 0.6) continue;
      for (let beat = Math.ceil(s.startBeat / 16) * 16; beat + 4 <= s.endBeat; beat += 16) {
        const lane = sides[turn++ % sides.length];
        notes.push({ beat, t: ms(beat), lane, type: 'hold', endBeat: beat + 3, endT: ms(beat + 3) });
      }
    }
  }
  return notes.sort((a, b) => a.t - b.t || a.lane - b.lane);
}

/** The camera cues the server makes of a chart's notes (as it does for the generator's charts). */
function cameraCues(notes: StageNote[], timing: Analysis['timing'], keyMode: string, key: string): unknown[] {
  mkdirSync(DIR, { recursive: true });
  const out = `${DIR}/camera-${key}.json`;
  if (!existsSync(out)) {
    const input = `${DIR}/notes-${key}.json`;
    writeFileSync(input, JSON.stringify({ notes, timing, keyMode }));
    writeFileSync(out, execFileSync(python, ['-c', MAKE_CAMERA, input], { env: { ...process.env, PYTHONPATH: '../server' }, maxBuffer: 1 << 26 }));
  }
  return JSON.parse(readFileSync(out, 'utf8')) as unknown[];
}

export interface StageChartOptions {
  /** Leaves the server's camera cues out (a chart without `effects`, as an imported one). */
  noEffects?: boolean;
  /** Leaves the sections out (as an imported chart has none). */
  noSections?: boolean;
  /** Changes the chart before it is served. */
  alter?: (chart: { notes: StageNote[]; sections: unknown[]; effects: unknown[] }) => void;
}

/** The chart served for a key mode and tier of the song. */
export function stageChart(song: StageSong, keyMode: string, difficulty: string, options: StageChartOptions = {}) {
  const { analysis } = song;
  const lanes = laneKinds(keyMode).map((l) => l.id);
  const notes = stageNotes(analysis, keyMode, difficulty);
  const durationMs = Math.round(analysis.durationMs);
  const perSecond = Array.from({ length: Math.ceil(durationMs / 1000) }, (_, i) => notes.filter((n) => Math.floor(n.t / 1000) === i).length);
  const avg = Math.round((notes.length / (durationMs / 1000)) * 10) / 10;
  const level = LEVELS[difficulty] ?? 10;
  const key = `${keyMode.replace(/\W/g, '').toLowerCase()}${difficulty.slice(0, 2).toLowerCase()}`;
  const meta = {
    chartId: `stage${song.id.slice(-4)}${key}`,
    songId: song.id,
    audioHash: 'e2e',
    title: STAGE_SONG,
    artist: 'Generative Rhythm (합성)',
    keyMode,
    lanes,
    difficulty,
    level,
    durationMs,
    noteCount: notes.length,
    nps: { avg, peak: Math.max(...perSecond), graph: perSecond, binMs: 1000 },
    rating: level,
    effectiveNps: avg,
    densityLimited: false,
    generator: { seed: 4, version: 'now', analyzer: 'now', params: {} },
  };
  const keys = ['startBeat', 'endBeat', 'label', 'group', 'energy', 'loopBars', 'confidence'] as const;
  const chart = {
    formatVersion: 1,
    meta,
    timing: analysis.timing,
    sections: options.noSections ? [] : analysis.sections.map((s) => Object.fromEntries(keys.filter((k) => k in s).map((k) => [k, s[k]]))),
    effects: options.noEffects ? [] : cameraCues(notes, analysis.timing, keyMode, key),
    notes,
  };
  options.alter?.(chart);
  return chart;
}

/**
 * Answers the requests for the song's charts with the tests' own (stageChart); the other songs' are the
 * server's to answer. Set up before the song select is opened.
 */
export async function serveStageCharts(page: Page, song: StageSong, options: StageChartOptions = {}): Promise<void> {
  await page.route(
    (url) => url.pathname === `/api/songs/${song.id}/charts`,
    (route) => {
      if (route.request().method() !== 'POST') return route.fulfill({ json: { charts: [] } });
      const body = JSON.parse(route.request().postData() ?? '{}') as { keyMode?: string; difficulty?: string; brief?: boolean };
      const chart = stageChart(song, body.keyMode ?? '4K', body.difficulty ?? 'NORMAL', options);
      return route.fulfill({ json: body.brief ? { meta: chart.meta, cached: true } : { chart, cached: true } });
    },
  );
}

/** The song under the cursor of the song select, a key mode and a tier of it chosen. */
export async function pickStageSong(page: Page, keyMode: string, difficulty: string, url = '/'): Promise<void> {
  await page.goto(url);
  const picked = page.locator('.song-item.active .song-title');
  await expect(picked).toBeVisible();
  if ((await picked.textContent()) !== STAGE_SONG) await page.getByTestId('song-item').filter({ hasText: STAGE_SONG }).click();
  await expect(picked).toHaveText(STAGE_SONG);
  await page.getByRole('button', { name: keyMode, exact: true }).click();
  await page.getByRole('button', { name: new RegExp(difficulty) }).first().click();
  await expect(page.getByTestId('chart-level')).toBeVisible({ timeout: 30_000 });
}

/** Where every buffer source starts on its context's clock (the song's start is its time 0): set before the page loads. */
export async function watchSources(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const starts: { when: number; offset: number; length: number; ctx: BaseAudioContext }[] = [];
    (window as unknown as { __starts: typeof starts }).__starts = starts;
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (this: AudioBufferSourceNode, when = 0, offset = 0, duration?: number) {
      starts.push({ when, offset, length: this.buffer?.duration ?? 0, ctx: this.context });
      return duration === undefined ? start.call(this, when, offset) : start.call(this, when, offset, duration);
    };
  });
}

/** How far into the song the play heard now is (ms; NaN before its sources start). */
export function songTime(page: Page): Promise<number> {
  return page.evaluate(() => {
    type Start = { when: number; offset: number; length: number; ctx: AudioContext };
    const all = (window as unknown as { __starts: Start[] }).__starts;
    const song = [...all].reverse().find((s) => s.length > 5);
    if (!song) return NaN;
    const heard = song.ctx.getOutputTimestamp().contextTime ?? song.ctx.currentTime;
    return (heard - (song.when - song.offset)) * 1000;
  });
}

/** Waits until the song heard is `ms` in. */
export async function songAt(page: Page, ms: number): Promise<void> {
  await page.waitForFunction(
    (ms) => {
      type Start = { when: number; offset: number; length: number; ctx: AudioContext };
      const all = (window as unknown as { __starts: Start[] }).__starts;
      const song = [...all].reverse().find((s) => s.length > 5);
      if (!song) return false;
      const heard = song.ctx.getOutputTimestamp().contextTime ?? song.ctx.currentTime;
      return (heard - (song.when - song.offset)) * 1000 >= ms;
    },
    ms,
    { timeout: 240_000, polling: 16 },
  );
}
