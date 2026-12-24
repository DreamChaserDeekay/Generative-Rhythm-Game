import { accentsOf, high90, soundsOf, turnBeat, type Accent } from './sound';
import { notesBetween, PHRASE_BARS, quiet, type Bar, type Scene, type SceneKind, type Structure } from './structure';
import { VISUAL_PROFILE_SPECS, type VisualProfile } from './visualProfile';

/**
 * A song's show: what the stage does over it, worked out once from what the chart tells of the song
 * (stage/structure.ts) and the same every time it is played. The direction follows what people who make
 * such shows by hand do (docs/STAGE_DIRECTION.md: the effect maps of A Dance of Fire and Ice, Sound Voltex's
 * lane camera, stage lighting to music):
 *
 * - a baseline that leaves room: a verse shows the beat lightly, and only a chorus or a drop has it all;
 * - tension before a peak (the view closes in, the colour drains, the bars close, the backdrop goes dark for
 *   the last beat) and one hit on its first beat (a flash, the view thrown wide and settling, a shake), each
 *   peak's its own;
 * - one slow move through a quiet stretch, never a busy one;
 * - a phrase's head changes one thing, and its last beats wind up for the next;
 * - the light and the pace go with what is heard (stage/sound.ts): down with the song where it falls away, back on the
 *   beat it comes back on, and the beat is shown on the sounds that are struck hardest, as hard as they are;
 * - what the notes themselves do is shown: a chord lands harder, a long note draws the view in, a side note
 *   leans the lane as Sound Voltex's lasers do;
 * - nothing that costs a note its reading: the judge line never moves (the camera turns about it), the big
 *   turns come only where no note is on its way, the busier the notes the less the lane leans, the backdrop
 *   alone goes dark, and no flash follows another within FLASH_GAP_MS.
 *
 * The show is two things: tracks, what holds over a stretch and moves from one value to the next (the view's
 * base, the look), and hits, what happens at a moment and passes (a beat's bump, a drop's flash). Both are
 * read at any song time by sample.ts with no memory of the time before: a pause, a practice loop or a seek
 * shows the same picture.
 */
export type StageLevel = 'low' | 'standard' | 'high';

export type Ease = 'linear' | 'in' | 'out' | 'inOut' | 'inCubic' | 'outCubic' | 'inExpo' | 'outExpo' | 'step';

/** How far along a move is at `x` of its time (0..1), by its ease. */
export function eased(ease: Ease | undefined, x: number): number {
  const t = Math.min(1, Math.max(0, x));
  switch (ease) {
    case 'in':
      return t * t;
    case 'out':
      return 1 - (1 - t) * (1 - t);
    case 'inCubic':
      return t * t * t;
    case 'outCubic':
      return 1 - (1 - t) ** 3;
    case 'inExpo':
      return t <= 0 ? 0 : 2 ** (10 * t - 10);
    case 'outExpo':
      return t >= 1 ? 1 : 1 - 2 ** (-10 * t);
    case 'inOut':
      return t * t * (3 - 2 * t);
    case 'step':
      return t >= 1 ? 1 : 0;
    default:
      return t;
  }
}

/** A track's value from `t` on, come to from the value before by `ease` (step: at once, at `t`). */
export interface Key {
  t: number;
  v: number;
  ease?: Ease;
}

/**
 * What holds over a stretch:
 *   zoom       how much closer the view is (0 as the camera is set; 0.1 about a tenth closer, -0.1 wider)
 *   roll       the lane's lean (degrees, + clockwise)
 *   pitch      the camera down toward the lane (+ degrees) or up over it
 *   sat        the colour (1 as it is, 0 grey)
 *   hue        the colour turned (degrees)
 *   vignette   the corners darkened (0..1)
 *   letterbox  the bars at the top and bottom (0 open .. 1 closed as far as they go)
 *   lines      the speed lines at the edges (0..1)
 *   dim        the backdrop darkened (0 as set .. 1 black)
 *   wash       the song's colour over the whole picture (0..1)
 *   speed      how fast the backdrop moves (1 its own pace)
 *   glow       the backdrop's light (0 its dimmest .. 1)
 *   tremor     a shake that stays (0..1): tension
 */
export const TRACKS = ['zoom', 'roll', 'pitch', 'sat', 'hue', 'vignette', 'letterbox', 'lines', 'dim', 'wash', 'speed', 'glow', 'tremor'] as const;
export type TrackName = (typeof TRACKS)[number];

/**
 * What happens at a moment (`a` how much, `ms` how long it takes to pass, `dir` which way):
 *   bump    the view jumps closer and eases back (a beat)
 *   punch   the view is thrown wide and settles (a drop)
 *   push    the view draws in over `ms` and lets go (a long note, a phrase's last beats)
 *   kick    the lane snaps to a lean and settles level
 *   lean    the lane leans over `ms` and comes back (a side long note)
 *   spin    the lane turns right round over `ms`
 *   shake   the picture shakes, less and less
 *   flash   light over the whole picture, gone in `ms` (tone 0 white, 1 the song's colour)
 *   burst   light thrown out of the lane's far end, running out along the lane's own lines to the screen's edges
 *           (a ring laid flat on the screen did not sit with a lane seen from below: the user, 2026-12-11)
 *   chroma  the colours pulled apart for a moment (px)
 *   pulse   the backdrop's beat
 *   invert  the picture in negative for a moment
 */
export type HitKind = 'bump' | 'punch' | 'push' | 'kick' | 'lean' | 'spin' | 'shake' | 'flash' | 'burst' | 'chroma' | 'pulse' | 'invert';

export interface Hit {
  t: number;
  kind: HitKind;
  a: number;
  ms: number;
  dir?: number;
  tone?: number;
}

/** What the backdrop shows (stage/backdrop.ts draws them from the song's jacket). */
export const BACKDROPS = ['drift', 'kaleido', 'tunnel', 'prism'] as const;
export type BackdropScene = (typeof BACKDROPS)[number];

/** The backdrop from `t` on: come to over `fadeMs` (0: cut), drawn in its `variant`. */
export interface BackdropCue {
  t: number;
  scene: BackdropScene;
  fadeMs: number;
  variant: number;
}

/** Indices are also the lens selectors in jacketArt.ts. */
export const SHOT_MODES = ['tiltShiftDrift', 'lowAnglePlane', 'focusRack', 'parallaxOrbit',
  'whipMacro', 'dollyParallax', 'curvedWide', 'dutchGrade', 'prismSweep'] as const;
export type ShotMode = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
export interface ShotCue {
  t0: number;
  t1: number;
  mode: ShotMode;
  poiFrom: number;
  poiTo: number;
  zoomFrom: number;
  zoomTo: number;
  tiltX: number;
  tiltY: number;
  angleDeg: number;
  grade: number;
  transMs: number;
  whip: boolean;
  whipDirX: number;
  whipDirY: number;
  /** Builds can level out, outros land wide, and chorus cuts alternate travel direction. */
  framing?: 'build' | 'outro' | 'chorusIn' | 'chorusOut';
  /** A verse's camera steps on with the bars: how much of its move it has made (0..1) by each bar line, the shot's end the last. */
  steps?: readonly { t: number; at: number }[];
  /** How much of a bar's step is made at once, off the bar line and by the middle of the bar (0: an even pace .. 1). */
  surge?: number;
}

/** A song's own way with the show, from its seed: which backdrop its scenes get, which way it leans first, the order of its drops' hits and its choruses' moves. */
export interface Theme {
  seed: number;
  backdrops: Record<SceneKind, BackdropScene>;
  alternatePeak?: BackdropScene;
  dir: 1 | -1;
  drops: number[];
  moves: number[];
  /** How far the colour turns in a peak (degrees). */
  hue: number;
}

export interface Show {
  level: StageLevel;
  theme: Theme;
  tracks: Record<TrackName, Key[]>;
  /** In time order. */
  hits: Hit[];
  backdrops: BackdropCue[];
  shots: ShotCue[];
  /** The longest a hit takes to pass (ms): how far back a reader looks for the hits still showing. */
  reachMs: number;
  /** The most the view holds for a stretch (not a moment's hit): what the HUD keeps clear of. */
  held: { roll: number; zoom: number; pitch: number };
}

export interface ShowOptions {
  level: StageLevel;
  /** The chart's own number: the same chart, the same show. */
  seed: number;
  /** 번쩍임 줄이기: no flash but the faintest, no negative, no colours pulled apart. */
  reducedFlash?: boolean;
  /** false: no spin even at a level that has them (the camera is turned too far down for a whole turn: director.ts). */
  spins?: boolean;
  /** Genre/mood visual direction profile (defaults to 'electronic_cyber' for full arcade dynamics). */
  visualProfile?: VisualProfile;
}

/** No flash begins within this of another (ms): two a second at the very most (the limit is three). */
export const FLASH_GAP_MS = 500;
/** A beat shorter than this (ms; over 180 BPM) is shown on every other beat: nothing of the show's comes more than three times a second. */
export const BEAT_MIN_MS = 334;
/** Nor do the beats taken from the song's own sounds (ms: three a second and no more), and no two of them are closer than this many beats, nor two breaths of a quiet stretch than that. */
const ACCENT_MIN_MS = 333;
const ACCENT_BEATS = 0.75;
const BREATH_BEATS = 1.5;
/** A beat of the backdrop's within FLASH_GAP_MS of a harder one has no more light than this: it beats and is no flash of its own. */
export const BETWEEN_BEATS = 0.35;
/** A build's last bar beats on the half beats too where those are this long at least (ms). */
const HALF_BEAT_MIN_MS = 160;
/** The values a track rests at. */
export const NEUTRAL: Record<TrackName, number> = { zoom: 0, roll: 0, pitch: 0, sat: 1, hue: 0, vignette: 0, letterbox: 0, lines: 0, dim: 0, wash: 0, speed: 1, glow: 0.3, tremor: 0 };

/** How much of the camera's moves and of the light a level shows. */
const LEVELS: Record<StageLevel, { camera: number; light: number; spins: boolean; negative: boolean; chroma: number }> = {
  low: { camera: 0.55, light: 0.6, spins: false, negative: false, chroma: 0 },
  standard: { camera: 1, light: 1, spins: false, negative: false, chroma: 1 },
  high: { camera: 1.5, light: 1.15, spins: true, negative: true, chroma: 1.4 },
};

/** What each kind of scene holds (the camera's values at the standard level). */
const LOOKS: Record<SceneKind, Partial<Record<TrackName, number>>> = {
  intro: { zoom: -0.05, pitch: -2, sat: 0.8, vignette: 0.45, letterbox: 0.7, dim: 0.25, speed: 0.5, glow: 0.05 },
  calm: { zoom: -0.03, pitch: -1.5, sat: 0.85, vignette: 0.35, dim: 0.15, wash: 0.04, speed: 0.6, glow: 0.12 },
  groove: { sat: 1, vignette: 0.2, wash: 0.06, speed: 1, glow: 0.32 },
  build: { sat: 1, vignette: 0.2, wash: 0.06, speed: 1, glow: 0.3 },
  peak: { zoom: 0.02, pitch: 3, sat: 1.25, vignette: 0.12, lines: 0.12, wash: 0.12, speed: 1.8, glow: 0.75 },
  break: { zoom: -0.16, pitch: -4, sat: 0.7, vignette: 0.45, letterbox: 0.6, dim: 0.2, wash: 0.08, speed: 0.4, glow: 0.15 },
  outro: { zoom: -0.06, pitch: -2, sat: 0.75, vignette: 0.4, dim: 0.2, wash: 0.04, speed: 0.5, glow: 0.1 },
};
/** Where a build ends up, from the look it starts with. */
const BUILD_END: Partial<Record<TrackName, number>> = { zoom: 0.14, pitch: 2.5, sat: 0.35, vignette: 0.6, letterbox: 0.8, lines: 0.8, dim: 0.3, wash: 0, speed: 2.6, glow: 0.15, tremor: 0.5 };
/** A chorus on the way to the song's climax has this much of what the climax has over a verse: all of it is the climax's alone. */
const CHORUS_SHARE = 0.6;
const CHORUS_LOOK = Object.fromEntries(
  TRACKS.map((track) => {
    const verse = LOOKS.groove[track] ?? NEUTRAL[track];
    return [track, verse + CHORUS_SHARE * ((LOOKS.peak[track] ?? NEUTRAL[track]) - verse)];
  }),
) as Record<TrackName, number>;
const lookOf = (scene: Scene): Partial<Record<TrackName, number>> => (scene.climax === false ? CHORUS_LOOK : LOOKS[scene.kind]);
/** The tracks that are the camera's (a level's `camera` share), and the look's that follow its `light`. */
const CAMERA_TRACKS: ReadonlySet<TrackName> = new Set(['zoom', 'roll', 'pitch', 'tremor']);
/** The backdrop's light and colour: these go at once where the song does. */
const LIGHT_TRACKS: ReadonlySet<TrackName> = new Set(['glow', 'dim', 'sat', 'wash', 'vignette', 'speed']);

/**
 * How far a scene's light goes with the song (its glow for a whole level's difference, stage/sound.ts), measured from
 * what the song's bars of its kind have on average: a scene keeps its place among the others, and within it a bar that
 * falls away is darker and one that has more is brighter.
 */
const FOLLOW: Record<SceneKind, number> = { intro: 0.65, calm: 0.65, groove: 0.6, build: 0, peak: 0.9, break: 0.65, outro: 0.4 };
/** The kinds of scene that are measured together. */
const MEASURE: Record<SceneKind, number> = { intro: 0, calm: 0, break: 0, outro: 0, groove: 1, peak: 2, build: 3 };
/** …and its pace (the share of it for a whole level's difference), from this much of the scene's own to that: a tunnel is not to race. */
const FOLLOW_PACE = 0.9;
const PACE_LEAST = 0.35;
const PACE_MOST = 1.15;
/** A bar this much of a level under its scene's kind begins to lose colour and to go dark; this much further under, it has lost all it does. */
const FADE_FROM = 0.2;
const FADE_OVER = 0.5;
const FADE_DIM = 0.25;
const FADE_SAT = 0.25;
/** A bar's light moves only for this much of a change in it (below it the song is as loud as it was). */
const LIGHT_STEP = 0.045;
/** A level's change this large from one bar to the next is heard at once: it is shown on the very beat it comes on. */
const TURN = 0.2;
/** A bar this much of a level under its kind has no phrase's flash and no sway: there is nothing in the song to go with them. */
const HUSH = 0.22;

/** How far the lane leans in each kind of scene (degrees, standard level). */
const LEAN: Partial<Record<SceneKind, number>> = { groove: 2.5, peak: 4.5 };
/** A quiet stretch's one slow move: from this lean to its opposite (degrees), where it is long enough (ms). */
const DRIFT_DEG = 3;
const DRIFT_MIN_MS = 6000;

/** A small seeded generator (mulberry32): the same seed, the same numbers. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A number from a text (a chart's id): FNV-1a. */
export function seedOf(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const LENS_ZOOMS = [[1.8, 2.3], [1.65, 2.05], [1.55, 1.85], [1.7, 2.15],
  [2.1, 2.65], [1.75, 2.25], [1.4, 1.75], [1.65, 2.1], [1.8, 2.3]];

/** Deal every available view before a repeat, including across a reshuffle. */
function deck<T extends number>(items: readonly T[], random: () => number) {
  let left: T[] = [];
  return (exclude = -1, other = -1): T => {
    const eligible = (v: T) => v !== exclude && v !== other;
    let i = left.findIndex(eligible);
    if (i < 0) {
      left = shuffled(items, random);
      i = left.findIndex(eligible);
    }
    return left.splice(i, 1)[0];
  };
}

/** What the backdrop shows over a stretch of bars: a scene of the song, or a part of a long chorus. */
interface View {
  scene: BackdropScene;
  bar0: number;
  bar1: number;
  peak: boolean;
}

/** A part of a long chorus is best about this long (ms); so much more or less is as good, and none after the first is shorter than this. */
const PART_MS = 16_000;
const PART_LEEWAY_MS = 5_000;
const PART_MIN_MS = 7_000;

/**
 * The bars a chorus's backdrop changes on (its first bar always, its end not): the heads of its phrases. The bar the
 * climax opens on comes before any other, then every eighth bar, and among those the ones where a new section begins
 * or the song's level turns.
 */
function chorusParts(s: Structure, scenes: readonly Scene[]): number[] {
  const end = scenes[scenes.length - 1].bar1;
  const levels = s.heard?.levels;
  const heads: { bar: number; cost: number }[] = [];
  scenes.forEach((scene, i) => {
    const opens = scene.climax && !scenes[i - 1]?.climax ? 1 : 0.15;
    for (let bar = scene.bar0; bar < scene.bar1; bar += PHRASE_BARS) {
      const turns = levels && bar > 0 ? Math.abs(levels[bar] - levels[bar - 1]) >= TURN / 2 : false;
      heads.push({ bar, cost: ((bar - scene.bar0) % (2 * PHRASE_BARS) === 0 ? 0 : 0.3) - (bar === scene.bar0 ? opens : 0) - (turns ? 0.15 : 0) });
    }
  });
  heads.push({ bar: end, cost: 0 });
  const best = heads.map((_, i) => (i === 0 ? 0 : Infinity));
  const from = heads.map(() => 0);
  for (let i = 1; i < heads.length; i++) {
    for (let k = 0; k < i; k++) {
      const ms = s.bars[heads[i].bar - 1].t1 - s.bars[heads[k].bar].t0;
      if (ms < PART_MIN_MS && k > 0) continue;
      const off = Math.max(0, Math.abs(ms - PART_MS) - PART_LEEWAY_MS) / PART_LEEWAY_MS;
      const cost = best[k] + off * off + 0.02 + heads[i].cost;
      if (cost < best[i]) {
        best[i] = cost;
        from[i] = k;
      }
    }
  }
  const out: number[] = [];
  for (let i = from[heads.length - 1]; ; i = from[i]) {
    out.push(heads[i].bar);
    if (i === 0) return out.reverse();
  }
}

/**
 * The backdrop's pictures over the song. Consecutive chorus and drop labels are often fragments of a single refrain:
 * they are one chorus, and the next one's picture comes only after a scene that is none. Where the song's profile has
 * two pictures for its choruses they take turns, from one chorus to the next and within one that is long, and so that
 * the climax opens on the first of them.
 */
function viewsOf(s: Structure, theme: Theme): View[] {
  const out: View[] = [];
  const pictures = theme.alternatePeak ? [theme.backdrops.peak, theme.alternatePeak] : [theme.backdrops.peak];
  let chorus = 0;
  for (let i = 0; i < s.scenes.length; i++) {
    const { kind, bar0, bar1 } = s.scenes[i];
    if (kind !== 'peak') {
      out.push({ scene: theme.backdrops[kind], bar0, bar1, peak: false });
      continue;
    }
    let last = i;
    while (s.scenes[last + 1]?.kind === 'peak') last++;
    const scenes = s.scenes.slice(i, last + 1);
    const first = chorus++ % pictures.length;
    const parts = pictures.length > 1 ? chorusParts(s, scenes) : [];
    if (parts.length > 1) {
      parts.forEach((bar, k) => out.push({ scene: pictures[(first + k) % pictures.length], bar0: bar, bar1: parts[k + 1] ?? scenes[scenes.length - 1].bar1, peak: true }));
    } else for (const scene of scenes) out.push({ scene: pictures[first], bar0: scene.bar0, bar1: scene.bar1, peak: true });
    i = last;
  }
  const climax = s.scenes.find((scene) => scene.climax);
  if (climax && out.find((v) => climax.bar0 < v.bar1)?.scene === pictures[1]) {
    for (const v of out) if (v.peak) v.scene = v.scene === pictures[0] ? pictures[1] : pictures[0];
  }
  return out;
}

function cutEnd(s: Structure, b: number, bar1: number, fast: boolean): number {
  const twoBars = b + 1 < bar1 && s.bars[b + 1].t1 - s.bars[b].t0 >= 2400;
  return Math.min(bar1, b + (fast && twoBars ? 2 : PHRASE_BARS));
}

/** Cut on actual bar boundaries, including meter and tempo changes. No cover
 * pixels or playback history are needed to reconstruct this timeline. */
export function planShots(s: Structure, options: ShowOptions, theme = themeOf(options.seed, options.visualProfile),
  views: readonly View[] = viewsOf(s, theme)): ShotCue[] {
  const shots: ShotCue[] = [];
  if (options.visualProfile === 'classical') return shots;
  const soft = options.reducedFlash || options.visualProfile === 'jazz_lounge';
  const random = seeded(options.seed ^ 0x4d564341);
  const verse = deck([0, 1, 2, 3] as const, random);
  const first = deck([4, 5, 6] as const, random);
  const full = deck([4, 5, 6, 7, 8] as const, random);
  const subject = deck([0, 1, 2, 3, 4], random);
  // An A→B move looks very similar in reverse. Prefer the least recently
  // visited pair and avoid following a cut with the same starting subject.
  const lastPair = new Int32Array(25).fill(-1);
  function destination(from: number): number {
    let to = -1, oldest = Infinity;
    const start = Math.floor(random() * 5);
    for (let i = 0; i < 5; i++) {
      const candidate = (start + i) % 5;
      const used = lastPair[5 * from + candidate];
      if (candidate !== from && used < oldest) {
        to = candidate;
        oldest = used;
      }
    }
    lastPair[5 * from + to] = lastPair[5 * to + from] = shots.length;
    return to;
  }
  let firstMode = -1, firstPoi = -1, graded = -4, verseEnd = 0;
  const { bars, tempo } = s;
  for (const scene of s.scenes) {
    const { kind, bar0, bar1 } = scene;
    if (kind !== 'groove' && kind !== 'peak' && kind !== 'build' && kind !== 'outro') continue;
    // Alternate choruses get a separate edit below, preserving every existing build and verse.
    const backdrop = theme.backdrops[kind];
    if (backdrop === 'tunnel') continue;
    const peak = kind === 'peak';
    const buildEdit = kind === 'build' && backdrop === 'kaleido';
    const fastCuts = buildEdit || peak;
    const framing = kind === 'outro' || (kind === 'build' && !buildEdit) ? kind : undefined;
    const late = peak && ((scene.peak ?? 0) > 0 || scene.lastPeak === true);
    const strength = late ? 1.15 : peak ? 0.75 : 1;
    for (let b = bar0; b < bar1;) {
      const t0 = bars[b].t0;
      const beat = Math.max(1, tempo.beatToMs(bars[b].beat + 1) - t0);
      const end = framing ? bar1 : cutEnd(s, b, bar1, fastCuts);
      const prev = shots.at(-1);
      const newVerse = kind === 'groove' && b === bar0;
      let mode: ShotMode;
      let from: number, to: number, z0: number, z1: number;
      if (framing) {
        mode = prev?.mode === 1 ? 0 : 1;
        let target = prev?.poiFrom === verseEnd ? prev.poiTo : verseEnd;
        if (prev?.poiFrom === target) target = target === 0 ? 1 : 0;
        from = to = kind === 'build' ? target : 5;
        z0 = kind === 'build' ? 1.7 : 1.3;
        z1 = kind === 'build' ? 2.55 : 1.3;
      } else {
        mode = fastCuts ? (buildEdit || late ? full : first)(prev?.mode, shots.length - graded < 4 ? 7 : -1)
          : verse(prev?.mode, newVerse ? firstMode : -1);
        from = subject(prev?.poiFrom, newVerse ? firstPoi : -1);
        to = destination(from);
        if (newVerse) {
          firstMode = mode;
          firstPoi = from;
        }
        if (kind === 'groove') verseEnd = to;
        [z0, z1] = LENS_ZOOMS[mode];
        if (late) z1 += (z1 - z0) * 0.15;
      }
      if (mode === 7) graded = shots.length;
      const direction = random() * 2 * Math.PI;
      const sign = random() < 0.5 ? -1 : 1;
      const planar = (mode === 1 || mode === 7) && kind !== 'outro';
      const tilt = planar ? (0.6 + random() * 0.4) * Math.min(1, strength) : 0;
      const angle = kind === 'outro' ? 0 : mode === 7 ? 9 + random() * 4 : (1 + random() * 3) * strength;
      const trans = fastCuts ? Math.max(130, Math.min(185, beat * 0.35)) : Math.max(550, Math.min(950, beat * 1.5));
      const steps = kind === 'groove' && end - b > 1 ? barSteps(s, b, end) : undefined;
      shots.push({
        t0, t1: bars[end - 1].t1, mode, poiFrom: from, poiTo: to, zoomFrom: z0, zoomTo: z1,
        tiltX: sign * 0.36 * tilt, tiltY: (random() < 0.5 ? -0.32 : 0.32) * tilt,
        angleDeg: sign * angle, grade: mode === 7 ? (soft ? 0.3 : 0.65) : 0,
        transMs: soft ? Math.max(450, trans) : trans, whip: fastCuts && !soft,
        whipDirX: Math.cos(direction), whipDirY: Math.sin(direction),
        framing, steps, surge: steps && (soft ? SURGE_SOFT : SURGE),
      });
      b = end;
    }
  }
  if (theme.alternatePeak === 'kaleido') addChorusShots(s, options, views, shots);
  return shots;
}

/** How much of a bar's step a verse's camera makes at once (ShotCue.surge), and how much where cuts and moves are to be soft. */
const SURGE = 0.62;
const SURGE_SOFT = 0.3;

/** A verse's camera goes on by a step a bar: as far as any other's, or less where the song has less in it. */
function barSteps(s: Structure, bar0: number, bar1: number): { t: number; at: number }[] {
  const share: number[] = [];
  for (let bar = bar0; bar < bar1; bar++) share.push(0.3 + 0.7 * (s.heard?.levels[bar] ?? 1));
  const all = share.reduce((sum, x) => sum + x, 0);
  let made = 0;
  const steps = share.map((x, i) => {
    const at = made / all;
    made += x;
    return { t: s.bars[bar0 + i].t0, at };
  });
  steps.push({ t: s.bars[bar1 - 1].t1, at: 1 });
  return steps;
}

/** Open on a close-up, pull back to reveal the print, then reverse on the
 * following cut. Keep one camera rhythm across adjacent analysis segments. */
function addChorusShots(s: Structure, options: ShowOptions, views: readonly View[], shots: ShotCue[]): void {
  const random = seeded(options.seed ^ 0x43484f52);
  const lens = deck([4, 5, 6, 7, 8] as const, random);
  const subject = deck([0, 1, 2, 3, 4], random);
  const cuts: ShotCue[] = [];
  let next = 0;
  for (let i = 0; i < views.length; i++) {
    const { peak, scene, bar0 } = views[i];
    if (!peak || scene !== 'kaleido') continue;
    while (views[i + 1]?.peak && views[i + 1].scene === scene) i++;
    const { bar1 } = views[i];
    while (next < shots.length && shots[next].t0 < s.bars[bar0].t0) next++;
    let prev = shots[next - 1];
    let pull = true;
    for (let b = bar0; b < bar1;) {
      const end = cutEnd(s, b, bar1, true);
      const after = end === bar1 ? shots[next] : undefined;
      const mode = lens(prev?.mode, after?.mode);
      const from = subject(prev?.poiFrom, after?.poiFrom);
      const to = subject(from);
      const [zoomFrom, zoomTo] = LENS_ZOOMS[mode];
      const { t0, beat } = s.bars[b];
      const beatMs = s.tempo.beatToMs(beat + 1) - t0;
      const sign = pull ? 1 : -1;
      const dir = random() * 2 * Math.PI;
      const soft = !!options.reducedFlash;
      prev = {
        t0, t1: s.bars[end - 1].t1, mode, poiFrom: from, poiTo: to, zoomFrom, zoomTo,
        tiltX: mode === 7 ? sign * 0.32 : 0, tiltY: mode === 7 ? -sign * 0.24 : 0,
        angleDeg: sign * (mode === 7 ? 11 : 3 + 2 * random()), grade: 0,
        transMs: soft ? 450 : Math.max(130, Math.min(185, beatMs * 0.35)),
        whip: !soft, whipDirX: Math.cos(dir), whipDirY: Math.sin(dir),
        framing: pull ? 'chorusOut' : 'chorusIn',
      };
      cuts.push(prev);
      b = end;
      pull = !pull;
    }
  }
  shots.push(...cuts);
  shots.sort((a, b) => a.t0 - b.t0);
}

/** A song's theme from its seed and optional genre visual profile. */
export function themeOf(seed: number, visualProfile: VisualProfile = 'electronic_cyber'): Theme {
  const random = seeded(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)];
  const spec = VISUAL_PROFILE_SPECS[visualProfile];
  // Verses and peaks use different scenes when the profile allows it.
  // calmer genre profiles (classical / jazz_lounge) constrain scenes to serene drift & soft prism.
  const groove = pick(spec.grooveScenes);
  const peakPool = spec.peakScenes.filter((s) => s !== groove);
  const peak = pick(peakPool.length > 0 ? peakPool : spec.peakScenes);
  return {
    seed,
    backdrops: { intro: 'drift', calm: 'drift', groove, build: spec.buildScene, peak, break: 'drift', outro: 'drift' },
    alternatePeak: spec.alternatePeak,
    dir: random() < 0.5 ? 1 : -1,
    drops: shuffled([0, 1, 2, 3], random),
    moves: shuffled([0, 1, 2], random),
    hue: pick([10, 14, -12, 18, -16]),
  };
}

/** The song ms of every beat of a bar (its first is the bar line). */
export function beatsOfBar(s: Structure, bar: Bar): number[] {
  const out: number[] = [];
  for (let k = 0; k < Math.ceil(bar.beats - 1e-6); k++) out.push(s.tempo.beatToMs(bar.beat + k));
  return out;
}

/** A move the one before it has left no room for takes this long at least (ms), or its own time if that is shorter. */
const SQUEEZED_MS = 160;

/** The plan as it is put together: keys appended in time order per track, hits in any order. */
class Plan {
  readonly tracks = Object.fromEntries(TRACKS.map((name) => [name, [] as Key[]])) as Record<TrackName, Key[]>;
  readonly hits: Hit[] = [];
  readonly backdrops: BackdropCue[] = [];

  /** The value a track holds as its last key leaves it. */
  last(track: TrackName): number {
    const keys = this.tracks[track];
    return keys.length > 0 ? keys[keys.length - 1].v : NEUTRAL[track];
  }

  /**
   * The track as it is at `t`, with whatever it was still to do after `t` taken off: a move under way ends there, at
   * what it has come to by then (over its shorter time by its own ease).
   */
  private cutAt(track: TrackName, t: number): void {
    const keys = this.tracks[track];
    let at = keys.length - 1;
    while (at >= 0 && keys[at].t > t) at--;
    const from = keys[at];
    const to = keys[at + 1];
    keys.length = at + 1;
    if (!from || !to || to.ease === 'step' || to.ease === undefined || !(to.t > from.t)) return;
    const v = from.v + (to.v - from.v) * eased(to.ease, (t - from.t) / (to.t - from.t));
    if (v !== from.v) keys.push({ t, v, ease: to.ease });
  }

  /** From `t` the track moves to `v` over `ms` (0: at once). */
  to(track: TrackName, t: number, v: number, ms: number, ease: Ease = 'inOut'): void {
    const keys = this.tracks[track];
    // (a jump is at its own moment, whatever the move before it still had to do: a drop's look is there on its
    // first beat. A move left no room, squeezed to end a moment after `t`, would hold the jump back until then:
    // the bars of a one-bar intro still closed over the drop's first beat, opening after it.)
    if (!(ms > 0) && keys.length > 0 && keys[keys.length - 1].t > t) this.cutAt(track, t);
    const from = this.last(track);
    if (from === v && keys.length > 0) return;
    // (a move that starts before the last one has ended starts where that one ends, and ends when it was to;
    // one left no room by the move before it still takes a moment: only a move asked for in no time is a jump)
    const start = keys.length > 0 ? Math.max(t, keys[keys.length - 1].t) : t;
    const end = ms > 0 ? Math.max(start + Math.min(ms, SQUEEZED_MS), t + ms) : start;
    if (end - start <= 0) keys.push({ t: start, v, ease: 'step' });
    else {
      keys.push({ t: start, v: from, ease: 'step' });
      keys.push({ t: end, v, ease });
    }
  }

  hit(kind: HitKind, t: number, a: number, ms: number, extra: { dir?: number; tone?: number } = {}): void {
    if (!(a > 0) || !(ms > 0) || !Number.isFinite(t)) return;
    this.hits.push({ t, kind, a, ms, ...extra });
  }

  /** A beat of the backdrop's that those round it make room for (no harder than it, and too close for three a second). */
  beatAlone(t: number, a: number, ms: number): void {
    for (let i = this.hits.length - 1; i >= 0; i--) {
      const h = this.hits[i];
      if (h.kind === 'pulse' && h.a <= a && Math.abs(h.t - t) < ACCENT_MIN_MS) this.hits.splice(i, 1);
    }
    this.hit('pulse', t, a, ms);
  }
}

/** How far the busy notes of a bar take the lane's lean down (1: all of it .. 0.45). */
function calmFor(bar: Bar | undefined): number {
  if (!bar) return 1;
  return 1 - 0.55 * Math.min(1, Math.max(0, (bar.density - 2) / 4));
}

/** Which way a phrase leans: away from the hand that has more of its notes, else the other way from the last. */
function leanDir(s: Structure, t0: number, t1: number, fallback: number): number {
  let sum = 0;
  let count = 0;
  for (const h of s.holds) {
    if (h.t0 >= t1) break;
    if (h.t0 >= t0 && h.side === 0) {
      sum += h.x;
      count++;
    }
  }
  if (count < 2 || Math.abs(sum / count) < 0.15) return fallback;
  return sum > 0 ? -1 : 1;
}

/**
 * The show of a chart. Every amount below is the standard level's; a level's share and what it leaves out
 * (LEVELS) are applied as the plan is put together.
 */
export function planShow(s: Structure, options: ShowOptions): Show {
  const profile = options.visualProfile ?? 'electronic_cyber';
  const profSpec = VISUAL_PROFILE_SPECS[profile];
  const baseLevel = LEVELS[options.level];
  const level = {
    camera: baseLevel.camera * profSpec.cameraMul,
    light: baseLevel.light * profSpec.lightMul,
    spins: options.spins === false ? false : baseLevel.spins && profSpec.allowSpins,
    negative: baseLevel.negative && profSpec.allowInvert,
    chroma: baseLevel.chroma * profSpec.chromaMul,
  };
  const theme = themeOf(options.seed, profile);
  const views = viewsOf(s, theme);
  const plan = new Plan();
  const cam = level.camera;
  const light = level.light * (options.reducedFlash ? 0.35 : 1);
  const { bars, scenes, tempo } = s;
  const beatMs = (t: number) => {
    const beat = tempo.msToBeat(t);
    return Math.max(1, tempo.beatToMs(beat + 1) - tempo.beatToMs(beat));
  };
  /** A camera track's value at this level (the look's as they are). */
  const amount = (track: TrackName, v: number) => (CAMERA_TRACKS.has(track) ? v * cam : v);
  const heard = listen(s);
  let dir: number = theme.dir;
  let backdropVariant = 0;

  scenes.forEach((scene, index) => {
    const before: Scene | undefined = scenes[index - 1];
    const after: Scene | undefined = scenes[index + 1];
    const beat = beatMs(scene.t0);
    const bar = bars[scene.bar0];
    const barMs = bar.t1 - bar.t0;
    const sceneBars = bars.slice(scene.bar0, scene.bar1);
    const look = lookOf(scene);
    const drop = scene.kind === 'peak' && before?.kind !== 'peak';
    // ── the look held: a peak's at once on its first beat, the others' come to over a bar (up: half of one), and so
    // is a chorus's right after the climax
    const up = before ? scene.energy > before.energy : true;
    // (and where the song itself falls away or comes back all at once, so does the light)
    const sudden = before !== undefined && heard !== null && Math.abs(heard.step(scene.bar0)) >= TURN;
    const past = scene.climax === false && before?.climax === true;
    const fade = past ? barMs : scene.kind === 'peak' || index === 0 ? 0 : up ? barMs / 2 : barMs;
    const opening = heard?.look(scene, scene.bar0);
    for (const track of TRACKS) {
      if (track === 'roll' || track === 'tremor') continue;
      // (a build moves on from the look before it: see below)
      if (scene.kind === 'build' && BUILD_END[track] !== undefined) continue;
      const v = amount(track, opening?.[track as HeardTrack] ?? look[track] ?? NEUTRAL[track]);
      // (the camera comes to a peak's pose over a beat: its hit is the drop's own)
      plan.to(track, scene.t0, v, scene.kind === 'peak' && CAMERA_TRACKS.has(track) ? beat : sudden && LIGHT_TRACKS.has(track) ? Math.min(fade, beat) : fade, 'outCubic');
    }
    plan.to('tremor', scene.t0, 0, 0);
    if (scene.kind === 'peak') plan.to('hue', scene.t0, scene.peak !== undefined && scene.peak % 2 === 1 ? -theme.hue : theme.hue, 0);
    // ── the backdrop: cut to on a rise, faded to on a fall; a peak's differs from the one before, and a long
    // chorus goes on to its next picture with a cut
    for (const view of views) {
      if (view.bar0 < scene.bar0 || view.bar0 >= scene.bar1) continue;
      if (view.peak) backdropVariant++;
      const rawFadeMs = up || view.bar0 > scene.bar0 ? Math.min(200, beat / 2) : sudden ? 2 * beat : barMs;
      plan.backdrops.push({ t: bars[view.bar0].t0, scene: view.scene, fadeMs: view.bar0 === 0 ? 0 : Math.max(rawFadeMs, profSpec.minFadeMs), variant: backdropVariant });
    }

    if (scene.kind === 'intro' || scene.kind === 'calm' || scene.kind === 'break' || scene.kind === 'outro') {
      // one slow move through a quiet stretch, and the backdrop's breath on each bar line
      if (scene.t1 - scene.t0 >= DRIFT_MIN_MS) {
        // (over to one side in its first bar, then slowly across to the other: where it has more than that bar)
        const rest = scene.t1 - scene.t0 - barMs;
        plan.to('roll', scene.t0, -dir * DRIFT_DEG * cam, barMs, 'inOut');
        if (rest >= beat) plan.to('roll', scene.t0 + barMs, dir * DRIFT_DEG * cam, rest, 'inOut');
        dir = -dir;
      } else plan.to('roll', scene.t0, 0, barMs, 'inOut');
      if (heard) {
        follow(plan, bars, heard, scene, beatMs);
        // (a breath on what is struck here and there, on the bar line where nothing is)
        for (const { t, strength } of heard.beats(scene.bar0, scene.bar1, after ? beat : 0, BREATH_BEATS * beat)) {
          const line = sceneBars.some((b) => Math.abs(b.t0 - t) <= 1);
          if (strength > 0 || line) plan.hit('pulse', t, Math.max(line ? 0.25 : 0, 0.15 + 0.35 * strength), Math.min(900, BREATH_BEATS * beat));
        }
      } else for (const b of sceneBars) plan.hit('pulse', b.t0, scene.kind === 'calm' ? 0.4 : 0.3, Math.min(900, (b.t1 - b.t0) * 0.6));
      if (scene.kind === 'intro' && after) {
        // the bars open as the song gets under way, and the view comes down to it
        plan.to('letterbox', Math.max(scene.t0, scene.t1 - 2 * beat), 0, 2 * beat, 'inOut');
      }
      if (scene.kind === 'outro') {
        // the colour slowly goes, and the bars close over its last two bars: where it has the room for them (a
        // close of a bar or less after a final hit only comes down to its look: nothing snaps shut as the play ends)
        const room = scene.t1 - scene.t0 - barMs;
        if (room >= beat) {
          plan.to('sat', scene.t0 + barMs, 0.6, room, 'linear');
          plan.to('letterbox', Math.max(scene.t0 + barMs, scene.t1 - 2 * barMs), 0.9, Math.min(2 * barMs, room), 'inOut');
        }
      }
      return;
    }

    if (scene.kind === 'build') {
      // tension: level, closing in faster and faster, the colour draining, the bars closing, the backdrop rushing
      plan.to('roll', scene.t0, 0, Math.min(barMs, scene.t1 - scene.t0), 'inOut');
      const span = scene.t1 - scene.t0;
      const hard = options.level === 'high';
      const lastBeat = beatMs(scene.t1 - 1);
      for (const track of TRACKS) {
        const end = BUILD_END[track];
        if (end === undefined) continue;
        const v = track === 'sat' && hard ? 0.12 : amount(track, end);
        // (the backdrop's light is there a beat early: its last beat is the breath's)
        const over = track === 'dim' || track === 'glow' ? Math.max(0, span - lastBeat) : span;
        plan.to(track, scene.t0, v, over, track === 'zoom' || track === 'lines' || track === 'tremor' ? 'inCubic' : 'in');
      }
      // the backdrop's beat doubles toward the end: on the beats (the song's own, where it is heard), then the half
      // beats of the last bar
      for (const { t, strength } of heard?.beats(scene.bar0, scene.bar1 - 1, 0, ACCENT_BEATS * beat) ?? []) {
        plan.hit('pulse', t, (0.35 + (0.4 * (t - scene.t0)) / span) * (0.6 + 0.6 * strength), beatMs(t) * 0.5);
      }
      sceneBars.forEach((b, i) => {
        const lastBar = i === sceneBars.length - 1;
        const share = (i + 1) / sceneBars.length;
        if (heard && !lastBar) return;
        beatsOfBar(s, b).forEach((t, k) => {
          const ms = beatMs(t);
          if (ms < BEAT_MIN_MS && k % 2 === 1) return;
          plan.hit('pulse', t, 0.35 + 0.4 * share, ms * 0.5);
          // (the half beats' are small: a breath of the backdrop's light, well under what counts as a flash)
          if (lastBar && ms / 2 >= HALF_BEAT_MIN_MS) plan.hit('pulse', t + ms / 2, 0.3 + 0.3 * share, ms * 0.3);
        });
      });
      // the last beat holds its breath: the backdrop goes dark (the lane and its notes stay as they are)
      plan.to('dim', scene.t1 - lastBeat, 1, lastBeat * 0.35, 'out');
      plan.to('glow', scene.t1 - lastBeat, 0, lastBeat * 0.35, 'out');
      return;
    }

    // ── groove and peak: the beat, the phrases, and a peak's first hit
    const peak = scene.kind === 'peak';
    const lean = (LEAN[scene.kind] ?? 0) * cam;
    // (later peaks have more: the first is at four fifths, the climax at a fifth over: the last, where the sound does not say)
    const rise = peak ? (scene.climax ?? (scene.lastPeak && (scene.peak ?? 0) > 0) ? 1.2 : scene.peak === 0 ? 0.85 : 1) : 1;
    if (drop) dropHit(plan, s, scene, theme, { cam, light, rise, level, reducedFlash: options.reducedFlash ?? false, allowShake: profSpec.allowShake, beat });
    else if (peak) {
      // one peak straight into the next: a phrase head's hit, a little more
      plan.hit('flash', scene.t0, 0.3 * light, 380, { tone: 1 });
      plan.hit('punch', scene.t0, 0.08 * cam, 520);
      plan.hit('burst', scene.t0, 0.8, 620);
    }
    if (peak) {
      // the colour bursts in and settles
      plan.to('sat', scene.t0, 1.6, 0);
      plan.to('sat', scene.t0, opening?.sat ?? look.sat ?? 1, 2 * beat, 'out');
    }
    // ── what is heard of it: the light and the pace go with the song, and the beat falls on its strong sounds
    const returns = heard ? follow(plan, bars, heard, scene, beatMs) : [];
    for (const t of returns) {
      plan.hit('pulse', t, peak ? 1.2 : 0.9, beatMs(t) * 0.8);
      plan.hit('burst', t, peak ? 0.8 : 0.45, 620);
      if (peak) {
        plan.hit('flash', t, 0.25 * light, 360, { tone: 1 });
        plan.hit('punch', t, 0.05 * cam, 480);
      }
    }
    const hushed = (at: number) => heard !== null && heard.over(scene.kind, at) <= -HUSH;
    // (a phrase's head is always among them, and the next scene's first beat has the room before it)
    const heads = sceneBars.filter((_, i) => i % PHRASE_BARS === 0).map((b) => b.t0);
    const beats = heard?.beats(scene.bar0, scene.bar1, after ? ACCENT_BEATS * beat : 0, ACCENT_BEATS * beat, [...heads, ...returns]);
    if (beats) onSounds(plan, scene, beats, { peak, cam, rise, beatMs });
    const phrases = Math.ceil(sceneBars.length / PHRASE_BARS);
    for (let p = 0; p < phrases; p++) {
      const head = sceneBars[p * PHRASE_BARS];
      const phraseBars = sceneBars.slice(p * PHRASE_BARS, (p + 1) * PHRASE_BARS);
      const end = phraseBars[phraseBars.length - 1].t1;
      const move = peak ? theme.moves[p % theme.moves.length] : -1;
      const calm = calmFor(head);
      // which way this phrase leans: away from the busier hand, else the other way from the last
      dir = leanDir(s, head.t0, end, -dir);
      const headBeat = beatMs(head.t0);
      if (p > 0 || !drop) {
        // a phrase's head: the lean changes with a kick; a peak's also flashes in the song's colour, every other one harder
        plan.hit('kick', head.t0, (peak ? 3.5 : 2) * cam * calm * rise, 380, { dir });
        const hush = hushed(scene.bar0 + p * PHRASE_BARS);
        if (!hush) plan.hit('pulse', head.t0, 1, headBeat * 0.8);
        if (peak && p > 0 && !hush) {
          const strong = p % 2 === 0;
          plan.hit('flash', head.t0, (strong ? 0.3 : 0.2) * light, 340, { tone: 1 });
          plan.hit('burst', head.t0, strong ? 0.8 : 0.5, 560);
          if (strong && profSpec.allowShake) plan.hit('shake', head.t0, 0.35 * cam, 320);
        }
      }
      if (move === 2) {
        // a chorus that leans: one way for half the phrase, then the other
        const half = phraseBars[Math.floor(phraseBars.length / 2)] ?? head;
        plan.to('roll', head.t0, dir * lean * 1.15 * calm, headBeat, 'outCubic');
        if (half !== head) {
          plan.to('roll', half.t0, -dir * lean * 1.15 * calm, headBeat, 'outCubic');
          plan.hit('kick', half.t0, 3 * cam * calm * rise, 360, { dir: -dir });
        }
      } else plan.to('roll', head.t0, dir * lean * calm, headBeat, 'outCubic');

      phraseBars.forEach((b, i) => {
        const times = beatsOfBar(s, b);
        const still = calmFor(b);
        const hush = hushed(scene.bar0 + p * PHRASE_BARS + i);
        times.forEach((t, k) => {
          const ms = beatMs(t);
          const strong = k % 2 === 0;
          // (a tempo too fast to show every beat of: the strong ones)
          if (ms < BEAT_MIN_MS && !strong) return;
          if (peak) {
            // every beat: the view jumps closer and eases back, the backdrop with it (a peak's first beat has its own hit)
            if (!beats) {
              if (t !== scene.t0) plan.hit('bump', t, (strong ? 0.06 : 0.04) * cam * rise, Math.min(300, ms * 0.55));
              plan.hit('pulse', t, strong ? 0.85 : 0.6, ms * 0.6);
            }
            // a chorus that sways: the lane kicks one way and the other on the off beats
            if (move === 1 && !strong && !hush) plan.hit('kick', t, 2.6 * cam * still * rise, Math.min(340, ms * 0.7), { dir: k % 4 === 1 ? dir : -dir });
          } else {
            // a verse: the bar line, lightly; the backdrop on every beat
            if (k === 0 && !hush) plan.hit('bump', t, 0.028 * cam, Math.min(280, ms * 0.5));
            if (!beats) plan.hit('pulse', t, k === 0 ? 0.6 : 0.35, ms * 0.55);
          }
        });
        // a phrase's last beats wind up for the next: the view draws in, and lets go on its head
        const lastOfPhrase = i === phraseBars.length - 1 && phraseBars.length === PHRASE_BARS;
        const more = p + 1 < phrases || after?.kind === 'peak' || after?.kind === 'groove';
        if (lastOfPhrase && more && times.length >= 2) {
          const from = times[Math.max(0, times.length - 2)];
          const turn = level.spins && peak && p % 2 === 1 && quiet(s.instants, b.t0 + 0.5 * beatMs(b.t0), b.t1 - 1);
          if (turn) {
            // a bar with no note on its way: the lane turns right round, out wide and back
            plan.hit('spin', b.t0, 1, (b.t1 - b.t0) * 0.9, { dir });
            plan.hit('punch', b.t0, 0.1 * cam, b.t1 - b.t0);
          } else plan.hit('push', from, (peak ? 0.06 : 0.035) * cam, b.t1 - from);
        }
      });
    }
  });

  noteHits(plan, s, { cam, light, level: options.level, allowShake: profSpec.allowShake });
  ending(plan, s, { cam, light });

  // ── the light kept within its bounds: no flash within FLASH_GAP_MS of a stronger one
  const flashes = plan.hits.filter((h) => h.kind === 'flash' || h.kind === 'invert').sort((a, b) => b.a - a.a || a.t - b.t);
  const kept: Hit[] = [];
  // (a negative and the flash of the same moment are one light: the picture in negative, then the flash dying)
  const together = (a: Hit, b: Hit) => a.kind !== b.kind && Math.abs(a.t - b.t) <= 1;
  for (const f of flashes) if (!kept.some((k) => Math.abs(k.t - f.t) < FLASH_GAP_MS && !together(k, f))) kept.push(f);
  const dropped = new Set(flashes.filter((f) => !kept.includes(f)));
  // and of the hits of one kind at one moment (a beat that is also a phrase's head, a chord on a bar line), the strongest alone
  const strongest = new Map<string, Hit>();
  for (const h of plan.hits) {
    if (!ONE_AT_A_TIME.has(h.kind)) continue;
    const key = `${h.kind}:${Math.round(h.t)}`;
    const other = strongest.get(key);
    if (!other || h.a > other.a) {
      if (other) dropped.add(other);
      strongest.set(key, h);
    } else dropped.add(h);
  }
  // and nothing is performed to an empty lane: after the last note only the backdrop still breathes with the song
  const over = Number.isFinite(s.lastMs) ? s.lastMs + 1 : Infinity;
  const hits = plan.hits.filter((h) => !dropped.has(h) && (h.t <= over || h.kind === 'pulse')).sort((a, b) => a.t - b.t);
  spaceBeats(hits.filter((h) => h.kind === 'pulse'));
  for (const track of TRACKS) plan.tracks[track].sort((a, b) => a.t - b.t);

  const most = (track: TrackName) => plan.tracks[track].reduce((m, k) => Math.max(m, Math.abs(k.v)), 0);
  return {
    level: options.level,
    theme,
    tracks: plan.tracks,
    hits,
    backdrops: plan.backdrops,
    shots: planShots(s, options, theme, views),
    reachMs: hits.reduce((m, h) => Math.max(m, reachOf(h)), 0),
    held: { roll: most('roll'), zoom: plan.tracks.zoom.reduce((m, k) => Math.max(m, k.v), 0), pitch: plan.tracks.pitch.reduce((m, k) => Math.max(m, k.v), 0) },
  };
}

/** Of the backdrop's beats (in time order) those too close to a harder one give way to it (BETWEEN_BEATS). */
function spaceBeats(beats: Hit[]): void {
  const full = new Set<Hit>();
  // (a beat of just that length is no closer, whatever its last decimals)
  const close = (i: number, by: number) => {
    for (let k = i + by; k >= 0 && k < beats.length && Math.abs(beats[k].t - beats[i].t) < FLASH_GAP_MS - 1; k += by) if (full.has(beats[k])) return true;
    return false;
  };
  const byForce = beats.map((_, i) => i).sort((a, b) => beats[b].a - beats[a].a || a - b);
  for (const i of byForce) {
    if (close(i, -1) || close(i, 1)) beats[i].a = Math.min(beats[i].a, BETWEEN_BEATS);
    else full.add(beats[i]);
  }
}

/** The tracks of a scene's look that go with what is heard. */
type HeardTrack = 'glow' | 'speed' | 'dim' | 'sat';
const HEARD_TRACKS: readonly HeardTrack[] = ['glow', 'speed', 'dim', 'sat'];

/** A song's own sound as the show asks for it. */
interface Listening {
  /** How much louder a bar is than the one before it. */
  step(bar: number): number;
  /** How much louder a bar is than the song's bars of that kind of scene are on average. */
  over(kind: SceneKind, bar: number): number;
  /** A scene's look as it is in that bar. */
  look(scene: Scene, bar: number): Record<HeardTrack, number>;
  /** The beat the song's level turns on, coming into that bar. */
  turn(bar: number): number;
  /**
   * The moments the beat falls on from one bar up to (not with) another, but for the last `clearMs` of them: no two
   * closer than `gapMs`, `sure` among them, each as strong as it is beside the song's strong sounds (0..1).
   */
  beats(bar0: number, bar1: number, clearMs: number, gapMs: number, sure?: readonly number[]): Accent[];
}

function listen(s: Structure): Listening | null {
  if (!s.heard) return null;
  const { sound, levels } = s.heard;
  const { bars, tempo } = s;
  const sums = [0, 0, 0, 0], counts = [0, 0, 0, 0];
  for (const { kind, bar0, bar1 } of s.scenes) {
    for (let bar = bar0; bar < bar1; bar++) {
      if (bars[bar].t1 <= s.firstMs || bars[bar].t0 >= s.lastMs) continue;
      sums[MEASURE[kind]] += levels[bar];
      counts[MEASURE[kind]]++;
    }
  }
  const usual = sums.map((sum, i) => (counts[i] > 0 ? sum / counts[i] : 0.5));
  const over = (kind: SceneKind, bar: number) => levels[bar] - usual[MEASURE[kind]];
  const sounds = soundsOf(sound);
  const hard = high90(sounds.map((x) => x.strength)) || 1;
  return {
    over,
    step: (bar) => (bar > 0 ? levels[bar] - levels[bar - 1] : 0),
    look: (scene, bar) => {
      const more = over(scene.kind, bar);
      const lost = Math.min(1, Math.max(0, (-more - FADE_FROM) / FADE_OVER));
      const base = (track: TrackName) => lookOf(scene)[track] ?? NEUTRAL[track];
      return {
        glow: Math.min(1, Math.max(0, base('glow') + FOLLOW[scene.kind] * more)),
        speed: base('speed') * Math.min(PACE_MOST, Math.max(PACE_LEAST, 1 + FOLLOW_PACE * more)),
        dim: Math.min(1, base('dim') + FADE_DIM * lost),
        sat: base('sat') * (1 - FADE_SAT * lost),
      };
    },
    turn: (bar) => turnBeat(sound, tempo, bars, bar, levels[bar] > levels[bar - 1]),
    beats: (bar0, bar1, clearMs, gapMs, sure) => {
      if (bar1 <= bar0) return [];
      const gap = Math.max(ACCENT_MIN_MS, gapMs);
      const t1 = bars[bar1 - 1].t1 - (clearMs > 0 ? Math.max(ACCENT_MIN_MS, clearMs) : 0);
      return accentsOf(sounds, tempo, bars.slice(bar0, bar1), { t0: bars[bar0].t0, t1, gapMs: gap, sure }).map(({ t, strength }) => ({ t, strength: Math.min(1, strength / hard) }));
    },
  };
}

/**
 * The scene's light, pace and colour bar by bar as the song goes: eased into where it only grows or eases off, dropped
 * within a beat where it falls away, and there at once on the beat it comes back on. Those last are handed back: the
 * moments the song returns in the middle of a scene.
 */
function follow(plan: Plan, bars: readonly Bar[], heard: Listening, scene: Scene, beatMs: (t: number) => number): number[] {
  const returns: number[] = [];
  const moves: { t: number; ms: number; look: Record<HeardTrack, number> }[] = [];
  let held = heard.look(scene, scene.bar0);
  let lowest = heard.over(scene.kind, scene.bar0);
  for (let bar = scene.bar0 + 1; bar < scene.bar1; bar++) {
    const step = heard.step(bar);
    const turns = Math.abs(step) >= TURN;
    if (!turns && Math.abs(heard.look(scene, bar).glow - held.glow) < LIGHT_STEP) {
      lowest = Math.min(lowest, heard.over(scene.kind, bar));
      continue;
    }
    const last = moves[moves.length - 1];
    const t = Math.max(turns ? heard.turn(bar) : bars[bar].t0, (last?.t ?? scene.t0) + 1);
    // (a turn in the middle of a bar shows as two steps: it goes all the way at once)
    if (turns && bar + 1 < scene.bar1 && heard.step(bar + 1) * step > 0 && Math.abs(heard.step(bar + 1)) >= TURN / 2) bar++;
    const over = heard.over(scene.kind, bar);
    const back = turns && step > 0;
    if (back && over - lowest >= TURN && over > -HUSH) returns.push(t);
    lowest = back ? over : Math.min(lowest, over);
    held = heard.look(scene, bar);
    moves.push({ t, ms: back ? 0 : turns ? beatMs(t) : (bars[bar].t1 - bars[bar].t0) * (step > 0 ? 0.5 : 1), look: held });
  }
  // (the way out of a song has a colour of its own: planShow)
  const tracks = scene.kind === 'outro' ? HEARD_TRACKS.filter((track) => track !== 'sat') : HEARD_TRACKS;
  moves.forEach(({ t, ms, look }, i) => {
    const room = (moves[i + 1]?.t ?? Infinity) - t;
    for (const track of tracks) plan.to(track, t, look[track], Math.min(ms, room), 'outCubic');
  });
  return returns;
}

/** The beat on the song's own strong sounds: the backdrop's, and in a peak the view's with it, each as hard as its sound. */
function onSounds(plan: Plan, scene: Scene, beats: readonly Accent[], c: { peak: boolean; cam: number; rise: number; beatMs: (t: number) => number }): void {
  for (const { t, strength } of beats) {
    const ms = c.beatMs(t);
    if (c.peak) {
      if (t !== scene.t0) plan.hit('bump', t, (0.02 + 0.045 * strength) * c.cam * c.rise, Math.min(300, ms * 0.55));
      plan.hit('pulse', t, 0.3 + 0.7 * strength, Math.max(260, ms * 0.6));
    } else plan.hit('pulse', t, 0.2 + 0.5 * strength, Math.max(240, ms * 0.55));
  }
}

/** The hits of which only the strongest of a moment is kept. */
const ONE_AT_A_TIME: ReadonlySet<HitKind> = new Set(['bump', 'pulse', 'burst', 'shake']);

/** How long after it begins a hit still shows (ms): a push and a lean let go after their time. */
export function reachOf(h: Hit): number {
  return h.kind === 'push' ? h.ms + PUSH_RELEASE_MS : h.kind === 'lean' ? h.ms + LEAN_RELEASE_MS : h.kind === 'spin' ? h.ms * 1.4 : h.ms;
}
/** A push lets go over this (ms), a lean comes back over this. */
export const PUSH_RELEASE_MS = 260;
export const LEAN_RELEASE_MS = 420;

interface DropContext {
  cam: number;
  light: number;
  rise: number;
  level: (typeof LEVELS)[StageLevel];
  reducedFlash: boolean;
  allowShake: boolean;
  beat: number;
}

/**
 * A peak's first beat. Each of a song's peaks has its own hit, in the order its theme gives:
 *   0  the impact: white light, the view thrown wide, a kick and a shake
 *   1  the slam: the view jumps in, the song's colour, the colours pulled apart (the picture in negative for a moment at the high level)
 *   2  the twist: the lane snaps far over and settles (right round at the high level, where no note is on its way)
 *   3  the flare: a long white light dying into the colour, a slow wide throw
 */
function dropHit(plan: Plan, s: Structure, scene: Scene, theme: Theme, c: DropContext): void {
  const t = scene.t0;
  const kind = theme.drops[(scene.peak ?? 0) % theme.drops.length];
  const dir = (scene.peak ?? 0) % 2 === 0 ? theme.dir : -theme.dir;
  const cam = c.cam * c.rise;
  const chroma = c.reducedFlash ? 0 : c.level.chroma;
  plan.hit('pulse', t, 1.4, c.beat);
  plan.hit('burst', t, 1, 720);
  if (kind === 0) {
    plan.hit('flash', t, 0.55 * c.light, 420, { tone: 0 });
    plan.hit('punch', t, 0.16 * cam, 720);
    plan.hit('kick', t, 6 * cam, 460, { dir });
    if (c.allowShake) plan.hit('shake', t, 0.7 * cam, 460);
    plan.hit('chroma', t, 7 * chroma, 220);
  } else if (kind === 1) {
    plan.hit('flash', t, 0.42 * c.light, 360, { tone: 1 });
    plan.hit('bump', t, 0.2 * cam, 400);
    plan.hit('kick', t, 5 * cam, 420, { dir: -dir });
    if (c.allowShake) plan.hit('shake', t, 0.8 * cam, 420);
    plan.hit('chroma', t, 10 * chroma, 260);
    if (c.level.negative && !c.reducedFlash) plan.hit('invert', t, 1, 70);
  } else if (kind === 2) {
    const bar = s.bars[scene.bar0];
    const clear = c.level.spins && quiet(s.instants, t + 0.4 * c.beat, bar.t1 - 1);
    plan.hit('flash', t, 0.45 * c.light, 400, { tone: 0 });
    if (clear) plan.hit('spin', t, 1, (bar.t1 - bar.t0) * 0.85, { dir });
    else plan.hit('kick', t, 12 * cam, 620, { dir });
    plan.hit('punch', t, 0.12 * cam, 680);
    if (c.allowShake) plan.hit('shake', t, 0.5 * cam, 380);
    plan.hit('chroma', t, 6 * chroma, 200);
  } else {
    plan.hit('flash', t, 0.7 * c.light, 900, { tone: 0 });
    plan.hit('punch', t, 0.1 * cam, 900);
    plan.hit('kick', t, 3 * cam, 500, { dir });
  }
}

/**
 * What the notes themselves do, in the song's going and its peaks: a chord lands harder (a shake, and outside a
 * peak, whose every beat bumps already, a bump), a long note draws the view in while it is held, a side long
 * note leans the lane its way as it is held (Sound Voltex's lasers), a side tap kicks it.
 */
function noteHits(plan: Plan, s: Structure, c: { cam: number; light: number; level: StageLevel; allowShake: boolean }): void {
  const sceneAt = (t: number) => s.scenes.find((x) => t >= x.t0 && t < x.t1);
  // a chord worth a hit: three keys at once where the chart has chords of four and more, else two
  const largest = s.instants.reduce((m, i) => Math.max(m, i.keys), 0);
  const chord = largest >= 4 ? 3 : 2;
  let lastAccent = -Infinity;
  for (const i of s.instants) {
    const scene = sceneAt(i.t);
    if (!scene || (scene.kind !== 'groove' && scene.kind !== 'peak' && scene.kind !== 'build')) continue;
    const beat = Math.max(1, s.tempo.beatToMs(s.tempo.msToBeat(i.t) + 1) - i.t);
    if (i.left + i.right > 0 && i.left !== i.right) plan.hit('kick', i.t, 2.2 * c.cam, 300, { dir: i.right > i.left ? 1 : -1 });
    if (i.keys >= chord && i.t - lastAccent >= 0.75 * beat) {
      lastAccent = i.t;
      if (c.allowShake) plan.hit('shake', i.t, Math.min(0.5, 0.13 * i.keys) * c.cam, 260);
      if (scene.kind !== 'peak') plan.hit('bump', i.t, Math.min(0.05, 0.013 * i.keys) * c.cam, 220);
    }
  }
  for (const h of s.holds) {
    const scene = sceneAt(h.t0);
    if (!scene || scene.kind === 'intro' || scene.kind === 'outro') continue;
    const beat = Math.max(1, s.tempo.beatToMs(s.tempo.msToBeat(h.t0) + 1) - h.t0);
    const ms = h.t1 - h.t0;
    if (ms < 2 * beat - 1) continue;
    if (h.side !== 0) {
      // (the lean starts half a beat ahead of the note, as the lane tilts ahead of a laser)
      plan.hit('lean', h.t0 - beat / 2, 4.5 * c.cam, ms + beat / 2, { dir: h.side });
      plan.hit('push', h.t0, 0.03 * c.cam, ms);
    } else if (scene.kind === 'groove' || scene.kind === 'peak') plan.hit('push', h.t0, 0.035 * c.cam, ms);
  }
}

/**
 * The last note: the view jumps right in on it with a light and a burst, then the colour goes and the view backs
 * away (a song that ends there; one that goes on has its outro's look for that: structure.ts afterNotes).
 *
 * A play that ends on a long note has two last moments: the note is struck (what the song does there: the hit
 * above, on its start) and, a beat or more later, it is let go, which is where the play itself ends. That end has
 * a close of its own: light out of the lane's far end and a breath of the song's colour as the note is let go,
 * less than the hit on its start (nothing sounds there), and never a white flash.
 */
function ending(plan: Plan, s: Structure, c: { cam: number; light: number }): void {
  if (!Number.isFinite(s.lastMs) || s.instants.length === 0) return;
  const t = s.instants[s.instants.length - 1].t;
  // (only where it ends on a note that stands alone: a last note among many others is one of a run)
  if (notesBetween(s.instants, t - 250, t) <= 2) {
    plan.hit('bump', t, 0.12 * c.cam, 900);
    plan.hit('flash', t, 0.35 * c.light, 500, { tone: 0 });
    plan.hit('burst', t, 1, 800);
    plan.beatAlone(t, 1.2, 900);
  }
  // the end of a note held past the last one's start by a beat or more (no note begins under it: `t` is the last)
  const beat = Math.max(1, s.tempo.beatToMs(s.tempo.msToBeat(t) + 1) - s.tempo.beatToMs(s.tempo.msToBeat(t)));
  if (s.lastMs - t >= beat - 1) {
    plan.hit('burst', s.lastMs, 0.85, 700);
    plan.beatAlone(s.lastMs, 1, 800);
    plan.hit('bump', s.lastMs, 0.06 * c.cam, 600);
    plan.hit('flash', s.lastMs, 0.2 * c.light, 420, { tone: 1 });
  }
  // (where the song goes on after its last note, the bars after it are an outro: its look is the close)
  if (s.scenes[s.scenes.length - 1]?.kind === 'outro') return;
  const after = Math.max(s.lastMs, t) + 200;
  plan.to('sat', after, 0.55, 1500, 'inOut');
  plan.to('zoom', after, -0.05 * c.cam, 1800, 'inOut');
  plan.to('roll', after, 0, 900, 'inOut');
  plan.to('lines', after, 0, 400, 'out');
  plan.to('glow', after, 0.1, 1500, 'inOut');
  plan.to('speed', after, 0.4, 1500, 'inOut');
}
