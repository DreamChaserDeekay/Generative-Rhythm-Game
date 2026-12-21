
export type KeyModeId = '4K' | '4K+FX' | '5K' | '6K' | '6K+FX' | '8K';

export type NoteType = 'tap' | 'hold';

/** Separated instrument stems (analysis), the source a note follows. */
export type StemName = 'drums' | 'bass' | 'vocals' | 'other';
export const STEM_NAMES: StemName[] = ['drums', 'bass', 'vocals', 'other'];
/** Audio tracks are independent of the four source classes saved in charts. */
export type AudioTrack = StemName | 'guitar' | 'piano';
export const AUDIO_TRACKS: AudioTrack[] = [...STEM_NAMES, 'guitar', 'piano'];

/** A note as stored in chart JSON. `t`/`endT` are ms on the canonical audio timeline. */
export interface ChartNote {
  beat: number;
  t: number;
  lane: number;
  type: NoteType;
  endBeat?: number;
  endT?: number;
  /** Stem whose sound the note follows (charts generated from stem analysis). */
  src?: StemName;
  /** Where the note's own sound in `src` ends, ms (generator 0.9.51): its keysound stops here. */
  srcEnd?: number;
  /** Keysound (index into `Chart.sounds`) played when the note is pressed (imported BMS/bmson). */
  snd?: number;
  /** Start that many ms into the sound (bmson channels that continue a sliced stem). */
  so?: number;
  /** Stop the sound after that many ms (the next start of the same sound). */
  sl?: number;
}

/** A keysound that plays on its own, whatever the player does (BMS background channel). */
export interface ChartBgmEvent {
  beat: number;
  t: number;
  snd: number;
  so?: number;
  sl?: number;
}

/**
 * SDVX-style camera cue: `tilt` eases the track to `value` (-1..1), `zoom` is a pulse (0..1),
 * `view` eases to a held zoom level (-1 wider .. 1 closer, 0 normal).
 * `swing` leans the track (-1 .. 1) and brings it back level within its duration.
 * `dive` eases to a held camera height (0 normal .. 1 lowest, toward the track about the judge line).
 */
export interface ChartEffect {
  beat: number;
  t: number;
  type: 'tilt' | 'zoom' | 'view' | 'swing' | 'dive';
  value: number;
  durationBeats: number;
}

export interface TempoPoint {
  beat: number;
  bpm: number;
}

export interface MeterPoint {
  measure: number;
  beatsPerMeasure: number;
}

/** Scroll stop (BMS/bmson): the beat clock pauses for `durationMs` at `beat`. */
export interface StopPoint {
  beat: number;
  durationMs: number;
}

export interface ChartTiming {
  /** Time (ms) of beat 0. */
  offsetMs: number;
  tempoMap: TempoPoint[];
  meter: MeterPoint[];
  stops?: StopPoint[];
}

export interface ChartSection {
  startBeat: number;
  endBeat?: number;
  /** intro, verse, pre-chorus, chorus, bridge, drop or outro. */
  label: string;
  /** Repetition group: sections with the same letter play the same music. */
  group?: string;
  energy: number;
  /** The section's bars repeat after this many. */
  loopBars?: number;
  /** 0..1: how clear the analysed boundary and group are (1 = set by the user). */
  confidence?: number;
}

/** Section consistency of a chart (server difficulty/consistency.py): shares 0..1. */
export interface ChartConsistency {
  /** Note times shared by a section's bar and the bar one loop later. */
  loopRhythm: number | null;
  /** Of those shared times, the ones with the same lanes. */
  loopLane: number | null;
  /** Note times a repeated section shares with its first occurrence. */
  repeatSelect: number | null;
  /** Of those, the ones with the same lanes (repeatLaneMirror also counts mirrored repeats). */
  repeatLane: number | null;
  repeatLaneMirror?: number | null;
  /** Distinct bars per bar of a section (low = the section repeats its loop). */
  barVariety: number | null;
  laneEntropy: number | null;
}

/** Pattern profile of a chart (server difficulty/patterns.py): shares of its key notes. */
export interface PatternSummary {
  stairs: number;
  trills: number;
  chords: number;
  jacks: number;
  /** Notes pressed while a long note is held on another lane. */
  holdTaps: number;
  /** Share of fast moves that jump three lanes or more. */
  leaps: number;
}

export interface ChartMeta {
  chartId: string;
  audioHash: string;
  title: string;
  artist: string;
  keyMode: KeyModeId;
  lanes: string[];
  difficulty: string;
  level: number;
  songId?: string;
  durationMs?: number;
  skillset?: Record<string, number>;
  /** Share of the key notes in each pattern (stairs, trills, leaps are measured in fast runs). */
  patterns?: PatternSummary;
  /** Main keysound stem shown in the chart info and the share of notes following each stem. */
  keysound?: { stem: StemName; share: number; shares: Record<StemName, number> } | null;
  repeatConsistency?: number | null;
  consistency?: ChartConsistency | null;
  /** Where the chart came from: generated (absent), edited in the editor or imported from a file. */
  source?: { kind: 'generated' | 'edited' | 'imported'; format?: 'osu' | 'bms' | 'bmson'; file?: string; from?: string };
  /** Display name of an edited/imported chart (osu! Version, BMS difficulty …). */
  chartName?: string;
  /** The level an imported chart's file gives it (BMS #PLAYLEVEL), as written; `level` is our estimate. */
  sourceLevel?: string;
  /** Gain applied to the keysounds of an imported chart so the full mix does not clip. */
  keysoundGain?: number;
  generator?: {
    version: string;
    analyzer: string;
    seed: number;
    params: Record<string, unknown>;
    /** An adapter actually merged for this chart, independent of today's settings. */
    lora?: { tag: string; r?: number | null; alpha?: number | null };
    audioFollow?: { version: number; moved: number; joined: number; relaned: number; phaseMs?: number };
  };
}

export interface Chart {
  formatVersion: 1;
  meta: ChartMeta;
  timing: ChartTiming;
  sections?: ChartSection[];
  effects?: ChartEffect[];
  notes: ChartNote[];
  /** Keysound file names of an imported chart (`snd` indexes into it). */
  sounds?: string[];
  /** Background keysound events of an imported chart. */
  bgm?: ChartBgmEvent[];
}
