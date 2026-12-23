import * as THREE from 'three';
import { cameraConfig, type CameraPreset, type KeyModeConfig } from '../engine/config';
import type { ScrollModel } from '../engine/scroll';
import type { SessionNote } from '../engine/session';
import type { CameraPoseFx } from './cameraFx';
import { PostPipeline, type FxQuality, type PostFrameParams } from './postFx';
import { StageBackdropPass, type BackdropPassOptions } from './stageBackdropPass';
import type { VisualProfile } from '../stage/visualProfile';
import { CHORD_WINDOW_MS, chordShare, GRADE_VFX_PROFILES, HitVfxSystem, MISS_COLOR, type HitGrade, type InstrumentVoice } from './hitVfx';
import { HoldVfxSystem, type HoldVfxStats } from './holdVfx';
import { JudgeRippleFx } from './judgeRippleFx';
import { ImpactMask } from './impactMask';
import type { HudOverlap } from './hudOverlap';
import { CyberStage3D, type CyberStageOptions, type CyberStageStats } from './cyberStage';
import { FxRibbon3D, type FxVisualStats } from './fxRibbon3d';
import { CinematicFx3D, feverTierOf, type CinematicFxStats, type EndingCinematicState } from './cinematicFx';
import { createEmblemTextures, type EmblemTextureSet } from './emblemTextures';
import { beamGaps, createKeyBeamMaterial, tintKeyBeam } from './keyBeamFx';
import { createNoteShaderUniforms, updateNoteShaderUniforms } from './noteShaderFx';
import { createVfxTextures, type VfxTextureSet } from './vfxTextures';
import type { AudioReactorFrame } from '../audio/audioReactor';
import type { FxVisual } from '../audio/fxRack';
import type { StageDirective } from '../stage/aiDirector';
import type { StageState } from '../stage/sample';
import type { StageFrame } from './stageFx';
import { footDrop, readNotePicture, readStandees, STAGES, standeeBoxes, standeeCanvas, stickerCanvas, stickerShape, type StageView, type StickerShape } from './standees';
import { DECK_GAP, DECK_PICTURE_STRETCH, deckFromPicture, deckKeys, deckReadouts, GEAR_FLOORS, GEAR_JUDGE, judgeOf, paintLitKey, type DeckReadouts, type DeckMark, type FloorView, paintBorder, paintFace, type DeckSpec, type KeyKind, paintPressedKey, type DeckKey, type SideLook } from './deckArt';
import {
  cameraPose,
  computeTrackGeometry,
  fogStartZ,
  JUDGE_LINE_Y,
  noteSpan,
  type CameraPose,
  type LaneGeom,
  type NoteSpan,
  type SideNotes,
  type TrackGeometry,
} from './layout';
import { FEVER_COLORS, laneLight } from './palette';
import { clearShare, clearTo, haloMaterial } from './lightBlend';
import { cardThrough, drawOnce, programsBuilt, settled, until } from './firstDraw';
import { FrameWatch, notePart, reportError, type PlayPhase } from './frameWatch';
import { activeTrail, setActiveTrail, Trail } from './trail';
import { disposeSkinArt, flipbookBlendInto, flipbookOffsetInto, hitFrame, type Flipbook, type FlipbookBlend, type MediaEffects, type MediaTexture, type SkinArt } from './skinArt';
import { burstPoses, hitHeat, holdPoses, LAYER_BURST_MS, LAYER_ROOM, layerMaterial, layerUniforms, setPoses, type LayerSpec, type LayerUniforms } from './layerFx';
import { hex, laneColorsFor, type Skin, type SkinStyle } from './skins';
import { beatClock, DECK_PICTURE_PX, GEAR_LIGHTS, GearLightLayer, type BeatClock, type GearLightReactive } from './gearLights';
import { artPartsOf, borderLookOf, ledSpritesOf, sideBarArtOf, gearArtOf, HIT_SLOTS, isArtHit, longPaintOf, NOTE_WIDTH, notePaintOf, platePaintOf, type StyleImages } from './styleArt';
import {
  DOTS_ACROSS,
  DOTS_LONG,
  dotsNote,
  effectSheet,
  gradientTexture,
  isLogoNote,
  judgeGlowTexture,
  lightMaterial,
  laneDepthOf,
  NOTE_STRETCH,
  noteDepthOf,
  noteThicknessOf,
  paintTexture,
  setNoteEmblem,
  shadowReach,
  sheetOffsetInto,
  SIDE_FLASH_LINE,
  SIDE_PICTURES,
  sideDotsBody,
  sideDotsEnd,
  sideDotsTap,
  sideTap,
  tintMaterial,
  type EffectSheet,
  type FrameBlend,
  type HitStyle,
  type LongPaint,
  type NoteMark,
  type NotePaint,
  type Paint,
  type SidePart,
} from './tintArt';
import { context2d, type PaintCanvas, paintCanvas, type PaintTexture, drawingCanvas } from './paintCanvas';

const MISSED_COLOR = 0x4a5068;
const WHITE = new THREE.Color(0xffffff);
/** How far toward white a lane's colour goes on an effect sheet in colours of its own (see tinge). */
const PLAIN_WHITE = 0.7;
/** Long notes: a held one is lit (tintMaterial's gain: about 1.22 times as bright in its middle tones), a broken one dim. */
const HOLD_BRIGHTNESS = { idle: 1, held: 1.6, missed: 1 } as const;
const HOLD_OPACITY = { idle: 1, held: 1, missed: 0.4 } as const;
const HOLD_STATES = ['idle', 'held', 'missed'] as const;
/**
 * How far the track (and the deck on it) extends below the judgement line, toward the camera: a
 * far, low camera (the plane one) shows a long way down it.
 */
const TRACK_TAIL = 16;
/** A border's picture (a gear frame's tile) is painted BORDER_SCALE canvas px to a plane px. */
const BORDER_SCALE = 4;

/**
 * One of the track's borders in the gear's `look`, `railPx` wide: a tile `tilePx` long repeating down
 * it, mirrored at every other so that a grain runs on without a seam (mipmapped: far up the track it
 * is a px or two); `lit`, as it looks in FEVER.
 */
function borderTexture(look: SideLook, railPx: number, tilePx: number, side: -1 | 1, lit = false): PaintTexture {
  const canvas = paintCanvas();
  canvas.width = Math.max(2, Math.round(railPx * BORDER_SCALE));
  canvas.height = Math.max(2, Math.round(tilePx * BORDER_SCALE));
  paintBorder(context2d(canvas), canvas.width, canvas.height, look, side, BORDER_SCALE, lit);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapT = THREE.MirroredRepeatWrapping;
  texture.anisotropy = 8;
  return texture;
}

/**
 * Twin CNC anodized laser emitter end-cap bracket mounted flush at each rail junction of the judge line
 * (Phase 7B): painted pointing inward (+x) and rotated 180° for the opposite rail so winding stays FrontSide.
 */
function judgeEmitterTexture(lineHex: string, coreHex: string): PaintTexture {
  const canvas = paintCanvas();
  canvas.width = 64;
  canvas.height = 64;
  const g = context2d(canvas);
  // Chamfered dark gunmetal emitter housing anchored to the outer rail (x=0..42)
  g.beginPath();
  g.moveTo(0, 6);
  g.lineTo(30, 6);
  g.lineTo(44, 18);
  g.lineTo(44, 46);
  g.lineTo(30, 58);
  g.lineTo(0, 58);
  g.closePath();
  const metal = g.createLinearGradient(0, 6, 0, 58);
  metal.addColorStop(0, '#4f5869');
  metal.addColorStop(0.28, '#282e39');
  metal.addColorStop(0.75, '#191d26');
  metal.addColorStop(1, '#0e1117');
  g.fillStyle = metal;
  g.fill();
  g.lineWidth = 2;
  g.strokeStyle = 'rgba(255,255,255,0.28)';
  g.stroke();
  // Optical laser lens flare emerging horizontally toward +x into the judge line
  const flare = g.createRadialGradient(42, 32, 2, 42, 32, 24);
  flare.addColorStop(0, coreHex);
  flare.addColorStop(0.35, lineHex);
  flare.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = flare;
  g.fillRect(18, 8, 46, 48);
  // Recessed glowing emitter aperture prism slit
  g.fillStyle = lineHex;
  g.fillRect(14, 24, 34, 16);
  g.fillStyle = coreHex;
  g.fillRect(18, 28, 36, 8);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
const NOTE_HEIGHT = 0.2;
/** A bar note is this deep on the track (the coin and the stars as deep as keeps their shape: fitNoteDepth). */
const NOTE_DEPTH = 0.7;
const SIDE_NOTE_HEIGHT = 0.12;
const BEAM_LENGTH = 10;
const MISSED_VISIBLE_MS = 400;
const EFFECT_MS = 240;
/** A note's picture lies this share of the note's height over the track. */
const PICTURE_LIFT = 0.05;
/**
 * A note drawn as a picture is a solid slab (slabGeometry): this share of its height thick under its
 * picture (a long note's body and ends, scaled 1 high, SLAB_LONG thick), its walls drawn by
 * SLAB_SLICES copies of the picture.
 */
const SLAB_DEPTH = 0.45;
const SLAB_SLICES = 7;
/**
 * A long note's ends: the share of their picture, from its outer edge, their walls take (the rest only
 * ever lies under their top, or under the body next to them).
 */
const END_WALL = 0.6;
/**
 * A slab's walls: how bright just under its top edge (catching the light) and at its foot, how much
 * lighter on the side the light comes from (the left) and darker on the other, and the share of a
 * tap's picture, from its near edge, they take (from in front their far part never shows).
 */
const WALL_TOP = 0.74;
const WALL_FOOT = 0.3;
const WALL_LIT = 0.16;
const WALL_CROP = 0.55;
/** Where a key note's picture would lie over the track with no walls (a note is lifted half its walls over it: noteLift). */
export const NOTE_Y = NOTE_HEIGHT * PICTURE_LIFT;

/**
 * How far a note's picture is lifted over where it would lie: half the walls that hang under it (`wall`,
 * their depth). A note is its picture and the walls under it, and the two together, not the picture
 * alone, are centred on the note's time as the eye sees them: the bar line and the judge line run
 * through the middle of the whole note (DJMAX RESPECT V since v492: "MAX 100% when the centre of the
 * judgment line meets the centre of the note"). With the picture alone on the line, the walls hung under
 * it and an on-beat note looked hung under its bar line. Seen from the camera, a point half the walls
 * over the line at the picture's far edge and one half the walls under it at the foot's near edge lie
 * either side of the line's point as much (the view is near enough to straight over so short a reach).
 */
export function noteLift(wall: number): number {
  return wall / 2;
}
/**
 * The judge line and its halo lie on the notes, a hair over them so they draw over them: a tap's
 * middle (its picture and its walls together, see noteLift) meets the line's at its time, in every camera. The covers lie over the notes; the opaque
 * deck over what runs on under it (notes, bar lines, long notes and their ends) about as far over
 * the line as ever, so its edge keeps its place under the line; its lights on it.
 */
export const LINE_Y = NOTE_Y + 0.001;
const COVER_Y = 0.016;
const DECK_Y = 0.022;
/** The px of a deck key's shade when held down (deckArt.paintPressedKey), across and along. */
const PRESS_KEY_PX = [64, 256] as const;
/** The px of a gear's picture laid over the lanes (deckArt.GEAR_FLOORS), across and along the track. */
const FLOOR_PICTURE_PX = [1024, 2048] as const;
/** That picture's rows are moved for another camera than the default one this many at a time (paintFloor). */
const FLOOR_BAND = 16;
/** The px of a cut cap's picture when lit (deckArt.paintLitKey: CRYSTAL's), square. */
const LIT_GEM_PX = 192;
/** How fast a deck key held down comes back up once its lane's key is let go (ms to fall to 1/e). */
export const KEY_RISE_MS = 40;

/** How far down a deck key is (1 all the way, 0 up): all the way at once while `held`, coming back up over KEY_RISE_MS once let go. */
export function pressLevel(level: number, held: boolean, dt: number): number {
  return held ? 1 : level * Math.exp(-dt / KEY_RISE_MS);
}
/** How long the band of light running down a picked gear's frames is, a share of the frame (sweepBorders). */
const SWEEP_SHARE = 0.16;
/**
 * The hot spots running along a picked gear's judge line (shimmerJudge): how long each is (world
 * units), how many seconds it takes to cross, which way it runs, how bright its middle gets and
 * where in its run it starts.
 */
const SHINES = [
  { length: 2.4, period: 2.6, dir: 1, peak: 0.75, phase: 0 },
  { length: 1.6, period: 3.7, dir: -1, peak: 0.5, phase: 0.45 },
] as const;
/** Clip-plane constant that keeps everything (plane effectively disabled). */
const FAR_AWAY = 1e4;
/**
 * Bar lines keep about this thickness on screen (CSS px) all the way up the track (a fixed depth
 * on the track thinned to nothing in the distance), at this opacity of the track's bar colour.
 */
export const BAR_LINE_PX = 4;
const BAR_LINE_OPACITY = 0.95;
/** Track units per px of the approved sheets (73.65 px to a unit at the judge line). */
const PX = 1 / 73.65;
/** Hits and holds are drawn this much larger than lane-sized (1.2 times the first sheets). */
const FX_SCALE = 1.2;
const HIT_SIZE = 1.5 * FX_SCALE;
const HOLD_SIZE = 1.1 * FX_SCALE;
/** A flipbook burst, the burst glowing under a held note's sparks, and the sparks: their size in lanes (before FX_SCALE). */
const BURST_SIZE = 2.1;
const CORE_SIZE = 1.6;
const SPARKS_SIZE = 2.4;
/** Small hit effects (설정 → 타격 효과 크기 → 작게) keep within about this many lanes across. */
const SMALL_HIT_LANES = 1.2;
/** Large ones (크게) are drawn this many times the usual size, still cut at the rails. */
const LARGE_HIT = 1.4;
/** The lane colour mixed into the track under coloured lanes (white keys apart), and under side lanes of their own. */
const LANE_TINT = 0.07;
const SIDE_TINT = 0.1;
/** The lane dividers: white, at this much over whatever the track shows. */
const DIVIDER_LIGHT = 0.1;
/** How much of the stage behind shows through the track's floor and through the gear's deck (0: none, 1: all of it). */
const FLOOR_CLEAR = 0.35;
const DECK_CLEAR = 0.28;
/** The floor runs on this far under the deck's top edge, so no light comes through between the two (world units). */
const FLOOR_UNDER_DECK = 0.03;
/** The FEVER tint over the track: steady, faint enough to keep the lane colours. */
const FEVER_TINT = 0.09;
/** An effect lying on the track is drawn longer along it until it looks at least this tall for its width. */
const EFFECT_ASPECT = 0.7;
/** The frame of a code effect shown while a long note is held (its early, bright part). */
const HOLD_FRAME = 2;
/** The frame of a flipbook burst that glows under a held long note's sparks (its late, small part). */
const HOLD_BURST_FRAME = 13;
/**
 * While a long note is held its glow breathes (BREATHE larger and smaller, BREATHE_HZ times a second)
 * and kicks up at each tick of its combo (holdTick: TICK_KICK larger at once, gone over about
 * TICK_FADE_MS), and at most every TICK_GAP_MS a small burst (TICK_SIZE of a hit's, TICK_GAIN as
 * bright) plays on it.
 */
const BREATHE = 0.05;
const BREATHE_HZ = 5;
const TICK_KICK = 0.25;
const TICK_FADE_MS = 90;
const TICK_GAP_MS = 180;
const TICK_SIZE = 0.72;
const TICK_GAIN = 0.55;
/** How white the middle of a held note's light is (of 1): its lane's colour shows for as long as it is held. */
const HOLD_HOT = 0.5;
/**
 * What tells the player a note was hit is what the first frame on the screen shows: a hit's flipbook
 * starts at its brightest (Flipbook.peak), is drawn PUNCH larger at once, back to its size over
 * PUNCH_MS, and a flash lights the lane's judge line (lineFlash): brightest in its first frame, gone
 * after FLASH_MS, as wide as the lane and FLASH_DEPTH lanes deep (the line FLASH_LINE of the way
 * down it: its light rises up the lane), as bright as FLASH_GAIN at most. None of the two under
 * 번쩍임 줄이기, nor on a long note's ticks (its glow kicks at each: TICK_KICK).
 */
const PUNCH = 0.2;
const PUNCH_MS = 100;
const FLASH_MS = 100;
const FLASH_DEPTH = 2.4;
const FLASH_LINE = 0.78;
const FLASH_GAIN = 0.9;
/** How much smaller a hit is as one of a chord, at none of its light (chordShare): neighbours keep off each other. */
const CHORD_SHRINK = 0.35;
/** The flash's picture at its brightest (of 1), and the light from which its material draws it white, as hot as the hit is (hitHeat). */
const FLASH_PEAK = 0.8;
const FLASH_CORE = 0.4;
/**
 * The light flowing down a held long note into the judge line (drawFlows), from the note's far end
 * (or the track's, where the note reaches past it): how fast it runs (track units a second), how long
 * one run of its picture is, and its share of the note's width.
 */
const FLOW_SPEED = 12;
const FLOW_TILE = 3.2;
const FLOW_WIDTH = 0.8;
/** How bright its light is from which on it is white (lightMaterial). */
const FLOW_CORE = 0.5;
/** Rows of a flow's quad along the note: its light fades out toward its far end (vertex alpha). */
const FLOW_ROWS = 8;
/** Note pictures are drawn this many px deep. */
const NOTE_PICTURE_PX = 96;
/** The coin's and the stars' depth moves in steps this deep (track units), see fitNoteDepth. */
const NOTE_DEPTH_STEP = 0.05;
/** A fitted preview keeps the far end of the track no higher than this share of the height. */
export const FIT_TRACK_END_Y = 0.06;
/** Picture px per plane px of the deck under the judge line. */
const DECK_PICTURE = 2;
/**
 * The deck's picture is painted for the room under the judge line in steps of this many plane px,
 * and painted again only once the layout has held for this many frames: painting and uploading it
 * takes a frame, and a box that keeps changing size (the settings' preview beside its help) would
 * take one every time. Until then the picture it has is stretched to the new room.
 */
const DECK_STEP = 16;
const DECK_SETTLE_FRAMES = 20;
/** A play waits no longer than this before it starts for the pictures still on their way, and for its programs to be built (prepare). */
const PICTURES_WAIT_MS = 4000;
const PROGRAMS_WAIT_MS = 15_000;
/** How often the canvas is told what the renderer holds (tell). */
const TELL_EVERY_MS = 1000;
/** While a chart's camera move goes on, its pose is noted on the trail this often (trace). */
const CAMERA_TOLD_MS = 400;
/**
 * After the canvas has lost its WebGL context a canvas of the track's own is tried for a new one this often,
 * for this long (recover); past that the browser's own restore of the lost canvas is what brings the track back.
 */
const RECOVER_EVERY_MS = 50;
const RECOVER_FOR_MS = 4000;
/** The event the track's own canvas sends once the track is drawn on it (the desktop app's log: desktop/preload.js). */
export const TRACK_RECOVERED = 'grg-track-recovered';
/**
 * The hit effects' quads, made when the renderer is built: so many a lane. An effect lasts 0.4 s at
 * most, so three a lane are not used up but by a run no hand plays; should they be, the one that began
 * first gives way.
 */
const HITS_PER_LANE = 3;
/** Round things on the deck are drawn up to this much longer along the track than across it (see deckStretch). */
const MAX_DECK_STRETCH = 3.5;
/** The most the perspective cameras flatten the deck (about 1.3; the plane camera flattens it far more). */
const PERSPECTIVE_STRETCH = 1.3;
/** The deck's stretch is the camera's flattening at the middle of a band this many plane px under the deck's top (see deckStretch). */
const STRETCH_TOP = 8;
/**
 * Side lanes laid over the keys (반쪽 덮기): their notes are bars across this share of their half
 * (the two halves' bars stay apart, and off the rails), lying under the key notes. A side tap
 * reaches SIDE_EDGE past the far and near edges of a key tap at its time, so its bright edges show
 * above and below a chord of key notes over it; their long notes' head and end are bands this deep
 * (track units), within that reach.
 */
const SIDE_SPAN = 0.96;
const SIDE_EDGE = 0.18;
const SIDE_END = 0.16;
const SIDE_Y = 0.009;
/** Their key beam lights the whole half: this share of a key's, so the keys' notes in it stay clear. */
const SIDE_BEAM = 0.25;
/**
 * Their hits and holds: a flash across the half on the judge line, with light rising a short way
 * up it, this deep (track units, before the effects' stretch); 작게 makes it this much shallower
 * and 크게 LARGE_HIT times deeper (as wide as the half still: that is the side lane).
 */
const SIDE_FLASH = 2.0;
const SMALL_SIDE_FLASH = 0.6;
interface DeckLayout {
  /** The room the picture is painted for and all of the deck (track units), and how much longer along the track round things on it are drawn. */
  room: number;
  depth: number;
  stretch: number;
  /** How much of the deck the screen shows (track units, from its top edge to the screen's bottom edge): DeckSpec.shown. */
  shown: number;
}

/** The flare of a lane as it lights (stageFx): its colour over its length, this strong at the judge line when it comes on. */
const STAGE_FLARE = 0.38;

export interface FeverFrame {
  active: boolean;
  multiplier: number;
  /** 0..1 of the fever time left. */
  remaining: number;
}

export interface PostStageFrame {
  /** Stage show state at this frame (null when stageFx is off). */
  state: StageState | null;
  /** Song main palette RGB (0..1) for atmospheric wash. */
  washColor: readonly [number, number, number];
  /** Whether gameplay is actively running (drives backdrop flow and adaptive quality watch). */
  moving: boolean;
  /** Phase 3 real-time 4-band FFT + onset flux reactor snapshot (optional; absent when paused/offline). */
  audio?: AudioReactorFrame | null;
  /** Phase 3 per-song AI Stage Director section directive (optional). */
  directive?: StageDirective | null;
  /** Phase 4 live audio FX visual snapshot (`fx.visualAt(songNow)`, optional). */
  fx?: FxVisual | null;
  /** Master visibility gate for outer 3D stage arena & shader backdrop (`stageFx !== 'off' && stageBackdrop`). */
  stageArena?: boolean;
  /** Gameplay stage FX gate (`stageFx !== 'off'`); when false, ending cinematics remain preserved. */
  stageFxEnabled?: boolean;
  /** Player HI_SPEED-derived velocity factor (0.25..2.75) strictly proportional to note scroll speed. */
  stageSpeed?: number;
  /** Instantaneous musical note density (0..1, or -1 if unavailable) driving ambient particle density. */
  noteDensity?: number;
  /** Beat-grid rhythm impulse (0..1) pulsing particle density & groove speed on each beat. */
  beatPulse?: number;
  /** Genre/material visual world index (0..7: water, brass, silk, windows, metal, facets, circuit, breaks). */
  materialIndex?: number;
}

export interface TrackFrame {
  /** Display time (song time + visual offset). */
  timeMs: number;
  scroll: ScrollModel;
  notes: readonly Readonly<SessionNote>[];
  heldNote: (lane: number) => number | null;
  keyDown: (lane: number) => boolean;
  barTimes: readonly number[];
  fever: FeverFrame;
  /** Camera tilt and zoom from the chart's effects (absent = neutral camera). */
  camera?: CameraPoseFx;
  /** A play's start or end as it shows on the track (absent: the track as it plays). */
  stage?: StageFrame;
  /** Phase 5 ending / TRACK CRASH cinematic state (absent/null during normal gameplay). */
  ending?: EndingCinematicState | null;
  /** Stage show + backdrop state fed into the unified HDR post-processing pipeline. */
  post?: PostStageFrame;
  textOverlap?: HudOverlap;
}

/** Plane px per track unit of the HUD lying on the track: the approved sheets' px. */
export const HUD_UNIT = 1 / PX;

/**
 * The track as the HUD lies on it. Plane px are HUD_UNIT to a track unit, from the middle of the
 * judge line: x to the right, y toward the camera (up the track is negative).
 */
export interface HudPlane {
  /** Row-major 3×3 homography from plane px (x, y, 1) to screen px (times w). */
  h: number[];
  /** Half the track's width, and how far outside it the gear's rails or walls reach. */
  halfWidth: number;
  sideOut: number;
  /** Where the track ends up it (plane y). */
  far: number;
  /** The readouts the gear's deck houses: their windows, plane px (x from the track's middle, y from the judge line toward the camera); null where it houses none. */
  deck: (DeckReadouts & { /** They lie on the display of the deck's panel (a painting), not in windows drawn in code. */ panel: boolean }) | null;
  /**
   * Where up the track (plane px from the judge line) this camera shows what the default camera (SDVX) shows `up`
   * plane px up it: at the same share of the way, on the screen, from the judge line to the top of the lanes (see
   * likeCamera). The combo, the judgement and the gauge are laid there, so they stand as high on the screen and
   * the gauge is as long on it whichever camera is picked.
   */
  like: (up: number) => number;
}

/** The camera the HUD's heights over the track are measured on (HudPlane.like): the default one. */
const HUD_CAMERA: CameraPreset = cameraConfig.presets[cameraConfig.default];

/**
 * The homography of the HUD's plane (HUD_UNIT plane px to a track unit, from the middle of the judge
 * line at `lineZ`) as `camera` (its matrices up to date) shows it on a `width`×`height` screen.
 */
export function planeHomography(camera: THREE.Camera, width: number, height: number, lineZ: number): number[] {
  const view = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  const [W, H] = [width / 2, height / 2];
  // clip space of one plane px across, one toward the camera, and the origin; then screen px
  const [a, b, c] = [
    [PX, 0, 0, 0],
    [0, 0, PX, 0],
    [0, 0, lineZ, 1],
  ].map(([x, y, z, w]) => {
    const v = new THREE.Vector4(x, y, z, w).applyMatrix4(view);
    return [W * (v.x + v.w), H * (v.w - v.y), v.w];
  });
  return [a[0], b[0], c[0], a[1], b[1], c[1], a[2], b[2], c[2]];
}

export interface CoverLayout {
  sudden: number;
  hidden: number;
  lift: number;
}

/** How large hit and hold effects are drawn: larger than usual, the usual size, small (about a lane), or none. */
export type HitEffectSize = 'large' | 'normal' | 'small' | 'off';

export interface TrackRendererOptions {
  mode: KeyModeConfig;
  camera: CameraPreset;
  trackWidth: number;
  trackLength: number;
  reducedFlash: boolean;
  covers: CoverLayout;
  skin: Skin;
  /** The parts' pictures and the hit's flipbooks (loadSkinArt); the renderer owns and disposes them. Parts left out are drawn in code. */
  art?: SkinArt | null;
  /** A line across the track at every bar (default on). */
  barLines?: boolean;
  /** Key beams' length as a share of BEAM_LENGTH (default 1, 0 = none). */
  keyBeamLength?: number;
  /** Hit and hold effects larger than the usual size, at it (default), about a lane wide, or none. */
  hitEffectSize?: HitEffectSize;
  /** Side notes in lanes of their own at the edges (default), or as bars over half the key lanes (DJMAX's side tracks). */
  sideNotes?: SideNotes;
  /** Every lane's colour (the settings' note colours); without it, the track's (laneColorsFor). */
  laneColors?: readonly number[];
  /**
   * A preview's framing: the field of view is set so the judge line spans this share of the
   * canvas width, whatever its shape (play keeps the camera preset's own). Either way the view
   * is moved up or down until the judge line sits at JUDGE_LINE_Y of the height.
   */
  fitWidth?: number;
  /** HDR Bloom & GPU Post-Processing quality preset (default 'low' so previews/editors stay lightweight). */
  fxQuality?: FxQuality;
  /** Whether 동작 줄이기 (prefers-reduced-motion) is active (suppresses shockwave refraction). */
  still?: boolean;
  particles?: CyberStageOptions['particles'];
  /** Force HDR post-processing even on software renderers (tests / captures). */
  forcePostFx?: boolean;
  /** Notified when runtime adaptive quality steps down (including to 'low' bypass). */
  onPostQualityChange?: (quality: FxQuality, hdrActive: boolean) => void;
}

/** What a lane's notes are drawn as: a side lane's, or a key's by its colour (the families mark it). */
function noteKindOf(lane: Pick<LaneGeom, 'kind' | 'color'>): NoteMark {
  if (lane.kind !== 'key') return lane.kind;
  return lane.color === 'blue' || lane.color === 'gold' ? lane.color : 'white';
}

/** An effect lying on the track: a hit (played once) or the sparks of a held long note. */
interface EffectQuad {
  mesh: THREE.Mesh;
  /** Own copy of the sheet (sharing its image), so each quad shows its own frame. */
  texture: THREE.Texture;
  material: THREE.MeshBasicMaterial;
  /** The colour of its light, which its glow is in: the material's is white over a picture in colours of its own. */
  light: THREE.Color;
  start: number;
  lane: number;
  /** A burst's size and brightness, shares of a hit's (a held note's tick plays a smaller, fainter one). */
  size: number;
  gain: number;
  /** Its share of a single hit's light, where it is one of a chord (chordShare). */
  share: number;
  /** How hot its judgement burns (hitHeat). */
  heat: number;
  /** A burst that starts larger (a hit's: PUNCH), not a tick's. */
  punch: boolean;
  /** A flipbook's quad: its frame is mixed with the next (lightMaterial). */
  blend: FrameBlend | null;
  /** A layered hit's quad (layerFx.ts): the poses of its layers, written each frame. */
  layers: LayerUniforms | null;
}

const barNear = new THREE.Vector3();
const barFar = new THREE.Vector3();

/** Depth on the track floor at `z` that `camera` (matrices up to date) shows BAR_LINE_PX tall on a `cssHeight` canvas. */
export function barLineDepth(camera: THREE.Camera, z: number, cssHeight: number): number {
  const step = 0.1;
  const near = barNear.set(0, 0, z).project(camera);
  const far = barFar.set(0, 0, z - step).project(camera);
  const px = (Math.abs(near.y - far.y) * cssHeight) / 2;
  return px > 1e-6 ? Math.min(2, Math.max(0.02, (step * BAR_LINE_PX) / px)) : 0.05;
}

/**
 * The plane preset's camera. Its rays are parallel, so the rails stay parallel on the screen and
 * the notes keep one speed all the way down the track. It takes a field of view and an aspect as
 * the perspective cameras do (the framing, a chart's zoom, a preview's fit and a resize set them
 * alike, then updateProjectionMatrix) and shows as much as a perspective camera with that field
 * of view would `depth` away, at its target.
 */
export class PlaneCamera extends THREE.OrthographicCamera {
  private lens: { fov: number; aspect: number; depth: number };

  /** Without arguments (as clone() makes one) a whole view too, until copy() gives it the source's. */
  constructor(fov = 50, aspect = 1, depth = 1) {
    super();
    this.lens = { fov, aspect, depth };
    this.size();
    this.updateProjectionMatrix();
  }

  get depth(): number {
    return this.lens.depth;
  }

  get fov(): number {
    return this.lens.fov;
  }

  set fov(fov: number) {
    this.lens.fov = fov;
    this.size();
  }

  get aspect(): number {
    return this.lens.aspect;
  }

  set aspect(aspect: number) {
    this.lens.aspect = aspect;
    this.size();
  }

  copy(source: PlaneCamera, recursive?: boolean): this {
    super.copy(source, recursive);
    this.lens = { ...source.lens };
    return this;
  }

  /**
   * The view's box for the field of view and aspect: set with them rather than in
   * updateProjectionMatrix, which OrthographicCamera's constructor calls before this one's fields exist.
   */
  private size(): void {
    const half = this.lens.depth * Math.tan(THREE.MathUtils.degToRad(this.lens.fov) / 2);
    this.top = half;
    this.bottom = -half;
    this.right = half * this.lens.aspect;
    this.left = -this.right;
  }
}

/** A preset's camera: the plane preset's looks along parallel rays, the others from an eye. */
export type TrackCamera = THREE.PerspectiveCamera | PlaneCamera;

/** A camera in `pose` for a screen of `aspect`, its world matrices and projection up to date. */
export function poseCamera(pose: CameraPose, aspect: number): TrackCamera {
  const position = new THREE.Vector3(...pose.position);
  const target = new THREE.Vector3(...pose.target);
  const camera = pose.orthographic ? new PlaneCamera(pose.fov, aspect, position.distanceTo(target)) : new THREE.PerspectiveCamera(pose.fov, aspect);
  camera.position.copy(position);
  camera.lookAt(target);
  camera.updateMatrixWorld();
  return camera;
}

/**
 * A preview's field of view for `camera` (in its preset's pose, its world matrices up to date): the
 * judge line (at `lineY` of the height) spans `fitWidth` of the width, and the whole track lies above
 * it down from FIT_TRACK_END_Y of the height, whichever needs the wider view.
 */
export function fitFov(camera: TrackCamera, track: Pick<TrackGeometry, 'width' | 'length'>, fitWidth: number, lineY = JUDGE_LINE_Y): number {
  const half = track.width / 2;
  // a point of the track as the field of view measures it: up and across the view per unit away
  // from the eye, or per unit of the plane camera's depth (its rays are parallel)
  const view = (x: number, z: number) => {
    const v = new THREE.Vector3(x, 0, z).applyMatrix4(camera.matrixWorldInverse);
    const depth = camera instanceof PlaneCamera ? camera.depth : -v.z;
    return new THREE.Vector2(v.x / depth, v.y / depth);
  };
  const [a, b] = [view(-half, 0), view(half, 0)];
  const spread = b.x - a.x;
  // the whole track in the box as well: a high camera's far end would otherwise leave it at the
  // top, and the notes would seem to start halfway down
  const [line, end] = [view(0, 0), view(0, -track.length)];
  const rise = end.y - line.y;
  const tanHalf = Math.max(spread / (2 * fitWidth * camera.aspect), rise / (2 * (lineY - FIT_TRACK_END_Y)));
  return THREE.MathUtils.radToDeg(2 * Math.atan(tanHalf));
}

const frameLine = new THREE.Vector3();
/** The track's cross axis: a dive circles the judge line along it. */
const DIVE_AXIS = new THREE.Vector3(1, 0, 0);
const frameAxis = new THREE.Vector3();

/** Height on the screen (0 top … 1 bottom) where `camera` shows the middle of the track at `z`. */
function lineScreenY(camera: THREE.Camera, z: number): number {
  return (1 - frameLine.set(0, 0, z).project(camera).y) / 2;
}

/**
 * A camera's framing before a chart's zoom and roll (see baseFrame): how far the view moves (a
 * share of the height) to put the (unlifted) judge line at the camera's height for it (JUDGE_LINE_Y,
 * or the preset's own: CameraPose.lineY), and the height on the screen where the judge line, LIFT
 * included, then lies.
 */
export interface CameraFrame {
  shift: number;
  lineY: number;
}

/**
 * The framing of `camera` (its world matrices up to date, in its preset's pose) at `fov`, with the
 * judge line at `lineZ` (LIFT raises it) and the unlifted line at `lineY` of the height. It changes
 * only with the camera, the screen and LIFT, so the renderer keeps it while a chart's zoom and roll
 * move the view frame by frame.
 */
export function baseFrame(camera: TrackCamera, fov: number, lineZ = 0, lineY = JUDGE_LINE_Y): CameraFrame {
  camera.fov = fov;
  camera.clearViewOffset();
  camera.updateProjectionMatrix();
  const shift = lineScreenY(camera, 0) - lineY;
  return { shift, lineY: lineScreenY(camera, lineZ) - shift };
}

/**
 * Frames `camera` (its world matrices up to date, in its preset's pose) for a `width`×`height`
 * screen: the view moves up or down, the perspective unchanged, until the (unlifted) judge line
 * sits at JUDGE_LINE_Y of the height at `fov` (`base`). A chart's zoom (`fovScale`) and roll then
 * turn the track about the middle of the judge line at `lineZ`, which stays where it is; its dive
 * (`pitch`) brings the camera down toward the track about the line. `shiftX`, `shiftY` (px) then move the
 * whole picture across and down, the line with it: a shake.
 */
export function frameCamera(
  camera: TrackCamera,
  fov: number,
  fovScale: number,
  roll: number,
  width: number,
  height: number,
  lineZ = 0,
  base: CameraFrame = baseFrame(camera, fov, lineZ),
  pitch = 0,
  shiftX = 0,
  shiftY = 0,
): void {
  if (pitch !== 0) {
    // a dive: the camera circles the judge line itself (the track's cross axis through it) toward
    // the track, so every point of the line stays where it is and the track beyond it lies flatter
    const pivot = frameLine.set(0, 0, lineZ);
    camera.position.sub(pivot).applyAxisAngle(DIVE_AXIS, pitch).add(pivot);
    camera.rotateOnWorldAxis(DIVE_AXIS, pitch);
    camera.updateMatrixWorld();
  }
  // zoomed in, the picture grows about the middle of the view: it moves again so that the line is
  // where it was (a narrower field of view scales every height from the middle by the same factor)
  const grow = Math.tan(THREE.MathUtils.degToRad(fov) / 2) / Math.tan(THREE.MathUtils.degToRad(fov * fovScale) / 2);
  const zoomed = (1 - grow * (1 - 2 * (base.lineY + base.shift))) / 2;
  camera.fov = fov * fovScale;
  // (the view is a window on the picture: moved left and up, it shows the picture moved right and down)
  camera.setViewOffset(width, height, -shiftX, (zoomed - base.lineY) * height - shiftY, width, height);
  camera.updateProjectionMatrix();
  if (roll === 0) return;
  if (camera instanceof PlaneCamera) {
    // parallel rays have no eye to turn about: the camera circles the line's middle about its own
    // direction, which keeps that point where it is and turns the picture about it
    const pivot = frameLine.set(0, 0, lineZ);
    const axis = camera.getWorldDirection(frameAxis).negate();
    camera.position.sub(pivot).applyAxisAngle(axis, roll).add(pivot);
    camera.rotateOnWorldAxis(axis, roll);
  } else {
    // about the ray from the camera through the line's middle: that point stays put on the screen
    const axis = frameLine.set(0, 0, lineZ).applyMatrix4(camera.matrixWorldInverse).normalize().negate();
    camera.rotateOnAxis(axis, roll);
  }
  camera.updateMatrixWorld();
}

/** How tall a small square lying on the track at `z` looks for its width on a `width`×`height` screen, as `camera` shows it. */
export function trackAspectOf(camera: THREE.Camera, z: number, width: number, height: number): number {
  camera.updateMatrixWorld();
  const a = new THREE.Vector3(-0.25, 0, z).project(camera);
  const b = new THREE.Vector3(0.25, 0, z).project(camera);
  const c = new THREE.Vector3(0, 0, z - 0.25).project(camera);
  const d = new THREE.Vector3(0, 0, z + 0.25).project(camera);
  const across = Math.abs(b.x - a.x) * width;
  const along = Math.abs(d.y - c.y) * height;
  return across > 1e-6 ? along / across : 1;
}

/** Where the bottom edge of the screen meets the track (z) as `camera` shows it: no further toward the camera than TRACK_TAIL. */
export function screenBottomZOf(camera: THREE.Camera): number {
  camera.updateMatrixWorld();
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(0, -1), camera);
  const hit = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
  return hit ? Math.min(hit.z, TRACK_TAIL) : TRACK_TAIL;
}

/**
 * Where up the track a camera in `pose` shows what the `reference` camera shows `up` plane px up it (HudPlane.like):
 * at the same share of the way, on the screen, from the judge line (at `lineZ`) to the top of the lanes as the
 * screen shows them (their far end, `length` up the track, or the screen's own top). Both cameras as they frame
 * the track on a screen of `aspect` without a chart's zoom and roll, this one at `fov` (a preview fitted to its
 * box has its own). The reference camera itself gives `up` back.
 */
export function likeCamera(reference: CameraPose, pose: CameraPose, fov: number, aspect: number, lineZ: number, length: number): (up: number) => number {
  const same = (['position', 'target'] as const).every((k) => reference[k].every((v, i) => v === pose[k][i]));
  if (same && reference.fov === fov && reference.orthographic === pose.orthographic && reference.lineY === pose.lineY) return (up) => up;
  // the height on the screen (a share of it, 0 its top) of a point of the track's middle, on a camera in its pose
  const heights = (of: CameraPose, at: number) => {
    const camera = poseCamera(of, aspect);
    const frame = baseFrame(camera, at, lineZ, of.lineY);
    return (z: number) => lineScreenY(camera, z) - frame.shift;
  };
  const [ref, own] = [heights(reference, reference.fov), heights(pose, fov)];
  // from the judge line to the top of the lanes as the screen shows them: their far end, or the screen's own top
  const span = (y: (z: number) => number) => [y(lineZ), Math.max(0, y(-length))] as const;
  const [refLine, refTop] = span(ref);
  const [line, top] = span(own);
  return (up) => {
    const share = (refLine - ref(lineZ - up * PX)) / Math.max(refLine - refTop, 1e-6);
    const height = line - share * (line - top);
    // the track rises on the screen all the way up it: halve the way to where it is at that height
    let [near, far] = [lineZ, -length];
    for (let i = 0; i < 40; i++) {
      const mid = (near + far) / 2;
      if (own(mid) > height) near = mid;
      else far = mid;
    }
    return (lineZ - (near + far) / 2) / PX;
  };
}

/**
 * How a camera in `pose` shows the lanes next to how the `reference` camera does, for a gear's picture laid over
 * them (deckArt.FloorView): where the reference camera shows what this one shows a share of the way up the lanes
 * (likeCamera, the other way round), how much less the track narrows for it there, and how much taller for their
 * width at the judge line (at `lineZ`) the reference camera shows the lanes. Both cameras as they frame the track
 * on a screen of `aspect` without a chart's zoom and roll, this one at `fov`. Null for the reference camera itself.
 */
export function floorViewOf(reference: CameraPose, pose: CameraPose, fov: number, aspect: number, lineZ: number, track: Pick<TrackGeometry, 'width' | 'length'>): FloorView | null {
  const same = (['position', 'target'] as const).every((k) => reference[k].every((v, i) => v === pose[k][i]));
  if (same && reference.fov === fov && reference.orthographic === pose.orthographic && reference.lineY === pose.lineY) return null;
  const { width, length } = track;
  // a camera's lanes on the screen: from the judge line to their top (their far end, or the screen's own top), a
  // share of the screen's height, and how wide the track is at `z`, in screen heights
  const lanes = (of: CameraPose, at: number) => {
    const camera = poseCamera(of, aspect);
    const frame = baseFrame(camera, at, lineZ, of.lineY);
    const y = (z: number) => lineScreenY(camera, z) - frame.shift;
    const p = new THREE.Vector3();
    const wide = (z: number) => {
      const right = p.set(width / 2, 0, z).project(camera).x;
      return ((right - p.set(-width / 2, 0, z).project(camera).x) / 2) * aspect;
    };
    return { tall: y(lineZ) - Math.max(0, y(-length)), wide };
  };
  const [ref, own] = [lanes(reference, reference.fov), lanes(pose, fov)];
  const there = likeCamera(reference, pose, fov, aspect, lineZ, length);
  const back = likeCamera({ ...pose, fov }, reference, reference.fov, aspect, lineZ, length);
  return {
    asDefault: (up) => (back((up * length) / PX) * PX) / length,
    spread: (up) => {
      const z = up * length;
      return ref.wide(lineZ - z) / ref.wide(lineZ) / (own.wide(lineZ - there(z / PX) * PX) / own.wide(lineZ));
    },
    aspect: ref.tall / ref.wide(lineZ) / (own.tall / own.wide(lineZ)),
  };
}

/**
 * How much longer along the track than across it round things on the deck are drawn (DeckSpec.stretch),
 * so they look round where the camera flattens the track: `flatten(band)`, the camera's flattening at
 * the middle of a band `band` plane px deep (about a third of the `room` the screen shows, 40 to 72
 * px) STRETCH_TOP under the deck's top, in twentieths, from 1 up to MAX_DECK_STRETCH.
 */
export function deckStretch(room: number, flatten: (band: number) => number): number {
  const band = Math.min(72, Math.max(40, Math.round(room * 0.36)));
  return Math.round(Math.min(MAX_DECK_STRETCH, Math.max(1, flatten(band))) * 20) / 20;
}

/**
 * Where notes let through the judge line are cut (z): `offset` under the line, where LIFT's cover
 * starts; the line lowered toward the gear (판정선 위치 under 0) cuts them at the gear, which stays
 * where it is (`offset` under the unlifted line, at z 0).
 */
export function notesEndZ(judgeZ: number, offset: number): number {
  return Math.min(judgeZ, 0) + offset;
}

/** What a lane over the deck is: a white key or another (PIANO's keys follow them). */
function keyKind(lane: LaneGeom): KeyKind {
  return lane.color === 'white' ? 'white' : 'other';
}

/** Renders the SDVX-style track with Three.js. */
export class TrackRenderer {
  readonly geometry: TrackGeometry;
  /** The parts drawn from art (render/styleArt.ts), e.g. "notes long side gear hit"; empty when all are drawn in code. */
  readonly artParts: string;
  /** The parts drawn from the player's own packs (SkinArt.packed), for the canvas's data-custom. */
  readonly packedParts: string;
  /** Not for good: after a loss of the graphics the track goes on on a renderer of a new canvas (recover). */
  private renderer: THREE.WebGLRenderer;
  /** The canvas the page gave: its place in the page, its data- attributes and classes. The track is drawn on it until its context is lost. */
  private readonly pageCanvas: HTMLCanvasElement;
  /** The classes it came with (the ones put on it later, a failed play's, are the look the track's own canvas takes as well). */
  private readonly pageClasses: ReadonlySet<string>;
  /** After a loss: the track's own canvas, laid over the page's and drawn on since. */
  private ownCanvas: HTMLCanvasElement | null = null;
  private classWatch: MutationObserver | null = null;
  /** The try for a new context that is under way, and, once one is had, when the loss was (until the first frame on it is drawn). */
  private recoverTimer: number | null = null;
  private recoveredFrom: { since: number; context: number; warm: number; frames: number } | null = null;
  private readonly scene = new THREE.Scene();
  /** Made afresh for each preset (setCamera): the plane one is of another kind. */
  private camera!: TrackCamera;
  private pose!: CameraPose;
  /** The screen's width over its height (16:9 until the first resize). */
  private aspect = 16 / 9;
  /** Colour of each lane: the note colours picked, or the track's (laneColorsFor). */
  private laneColors: number[];
  /** The colour of each lane's light (laneLight): its best hits' and its held notes'. */
  private laneLights: number[] = [];
  /** Under the coloured lanes, their colour on the floor: recoloured with the lanes (setLaneColors). */
  private readonly floorTints: { lane: number; material: THREE.MeshBasicMaterial }[] = [];
  /** Materials of colours no lane has any more: let go after the next frame (see setLaneColors). */
  private readonly staleMaterials: THREE.Material[] = [];
  private readonly skin: Skin;
  private readonly style: SkinStyle;
  /** The hit effect picked, or none when the settings turn them off. */
  private readonly hit: HitStyle | 'none';
  /** How much each effect is drawn: 1, LARGE_HIT for large ones, or less to keep a small one within SMALL_HIT_LANES. */
  private readonly fxFit: { hit: number; hold: number; burst: number; core: number; sparks: number };
  private readonly reducedFlash: boolean;
  private readonly stillMotion: boolean;
  private readonly post: PostPipeline;
  private backdropPass: StageBackdropPass | null = null;
  /** Dedicated 1/2-res additive HDR bloom emitter scene (light sources only; never notes or gears). */
  private readonly bloomScene = new THREE.Scene();
  private readonly bloomStripTex: THREE.Texture;
  private readonly bloomRadialPool: MeshPool;
  private readonly bloomStripPool: MeshPool;
  /** Phase 2 commercial VFX systems (textures, 3D hit shockwaves/pillars/flares/sparks, judge ripple, shader beams). */
  private readonly vfxTextures: VfxTextureSet;
  private readonly hitVfx: HitVfxSystem;
  private readonly holdVfx: HoldVfxSystem;
  private readonly judgeRipple: JudgeRippleFx;
  /** Phase 3 outer-track 3D cyber arena stage (spotlights/lasers, neon gates, 3D EQ pillars, 3D warp beams, rail underglow). */
  private readonly cyberStage: CyberStage3D;
  /** Phase 4 3D side FX energy ribbons & outer plasma arcs synchronized to `FxRack.visualAt`. */
  private readonly fxRibbon: FxRibbon3D;
  /** Phase 5 Gemini 2K emblem masks & 3D cinematics (milestones, FEVER shock/x2-x5 crests, clear/FC/AP, TRACK CRASH shatter). */
  private readonly emblemTextures: EmblemTextureSet;
  private readonly cinematicFx: CinematicFx3D;
  private readonly beamMats: THREE.RawShaderMaterial[] = [];
  /** Per beam, the lanes whose notes come down over it: its own, and with half-width side notes those it shares its floor with. */
  private readonly beamUnder: boolean[][] = [];
  private clipFarWorldZ = -1e4;
  private clipNearWorldZ = 1e4;
  private readonly defaultWash: readonly [number, number, number] = [0.22, 0.89, 1];
  private readonly postParams: PostFrameParams = {
    stage: null,
    washColor: [0.22, 0.89, 1],
    centerX: 0.5,
    centerY: 0.9,
    reducedFlash: false,
    still: false,
    cssHeight: 720,
    perfNow: 0,
    moving: false,
    fx: null,
  };
  /** Cached dataset telemetry values so DOM attributes are written only when they change. */
  private readonly lastPostData = {
    chroma: '',
    invert: '',
    flash: '',
    backdropPx: '',
    cyberStage: '',
    stageArch: '',
    stageWarp: '',
    fxVisual: '__unset__',
    feverTier: '__unset__',
    cinematic: '__unset__',
    lastInstrument: '',
    stageMaterial: '',
  };
  private readonly barLines: boolean;
  private readonly fitWidth: number | null;
  private readonly noteGeometry: THREE.BufferGeometry;
  /** The note style's thickness (noteThicknessOf) and how far a long note's body and ends are lifted (noteLift). */
  private readonly noteThick: number;
  private readonly longLift: number;
  /** A plain bar's depth, and the notes' as drawn: the coin's and the stars' keep their shape at the judge line (see fitNoteDepth). */
  private readonly barDepth: number;
  private noteDepth: number;
  /** Each lane's notes' depth: a key lane's noteDepth; a side lane's as keeps the families' shape (see laneDepthOf). */
  private laneDepths: number[];
  /** A side tap laid over the keys: deeper than a key tap (see SIDE_EDGE). */
  private sideNoteDepth: number;
  /** Half the deepest note's depth: a note is in view once its time is this far past the track's far end. */
  private noteReach: number;
  private readonly basePosition = new THREE.Vector3();
  private readonly baseQuaternion = new THREE.Quaternion();
  private baseFov = 40;
  private readonly appliedFx = { roll: 0, fovScale: 1, pitch: 0, shiftX: 0, shiftY: 0 };
  /** The view's framing before the chart's zoom and roll (see baseFrame): made again when the camera, the screen or LIFT changes. */
  private frame: CameraFrame | null = null;
  private readonly flatGeometry = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  /**
   * A long note's body as a slab (scaled 1 high) as thick as its taps: its walls copies of its picture's
   * two long edges only (longBodyGeometry), so a see-through body is not darkened by copies under it.
   */
  private readonly longBodyShape: THREE.BufferGeometry;
  /**
   * A long note's ends as slabs as thick as the body, their walls taking the outer part of their picture
   * (END_WALL): the head's show in front of it, the tail's beyond it, and none is drawn over the body.
   */
  private readonly longEndShape: THREE.BufferGeometry;
  /** Far plane hides what SUDDEN+ covers; near plane hides HIDDEN+ and everything under LIFT. */
  private readonly farClip = new THREE.Plane(new THREE.Vector3(0, 0, 1), FAR_AWAY);
  private readonly nearClip = new THREE.Plane(new THREE.Vector3(0, 0, -1), FAR_AWAY);
  private readonly clipPlanes = [this.farClip, this.nearClip];
  /** Ends the floor and all that lies on it where the deck begins (layoutDeck): the deck shows the stage behind it, not them. */
  private readonly deckClip = new THREE.Plane(new THREE.Vector3(0, 0, -1), FAR_AWAY);
  private readonly floorClip = [this.deckClip];
  private readonly floorMaterial = clearTo(new THREE.MeshBasicMaterial({ vertexColors: true, clippingPlanes: this.floorClip }), FLOOR_CLEAR);
  private readonly noteTextures = new Map<NoteMark, THREE.Texture>();
  private readonly noteMaterials = new Map<string, THREE.MeshBasicMaterial>();
  private readonly noteFxUniforms = createNoteShaderUniforms();
  private readonly bodyMaterials = new Map<string, THREE.MeshBasicMaterial>();
  private readonly endMaterials = new Map<string, THREE.MeshBasicMaterial>();
  private readonly notePool: MeshPool;
  private readonly bodyPool: MeshPool;
  private readonly endPool: MeshPool;
  private readonly barPool: MeshPool;
  /** Side notes laid over the keys (see placeSideTap): taps and long notes' ends, and long notes' bodies. */
  private readonly sidePool: MeshPool;
  private readonly sideBodyPool: MeshPool;
  private readonly sideMaterials = new Map<string, THREE.MeshBasicMaterial>();
  private readonly sideTextures = new Map<SidePart, THREE.Texture>();
  /** Hits of the side lanes laid over the keys (see sideFlash), reused once they finish, and how deep they are drawn. */
  private readonly flashes: EffectQuad[] = [];
  private readonly flashDepth: number;
  private readonly long: LongPaint;
  private readonly longBody: THREE.Texture;
  private readonly longEnd: THREE.Texture;
  /** The long note's pictures while held, where its style has its own (drawn from art). */
  private readonly longHeld: { body: THREE.Texture; end: THREE.Texture } | null = null;
  /** How wide a long note's ends are for its body (their outline may reach past it: a star's points). */
  private readonly longEndWidth: number;
  /** The pictures the style's parts draw from (styleArt.ts), and the paints made with them. */
  private readonly images: StyleImages;
  private readonly notePaint: NotePaint;
  private readonly platePaint: (g: CanvasRenderingContext2D, s: DeckSpec) => void;
  /** The track's borders: the gear's frame, as wide as it is. */
  private readonly borderLook: SideLook;
  /** The hit effect plays its flipbooks (drawn from art). */
  private readonly flipbook: boolean;
  /** Side notes drawn as an LED panel's dots (SideStyle 'dots'), and their long notes' pictures in lanes of their own. */
  private readonly sideDots: boolean;
  private dotsLong: { body: THREE.Texture; end: THREE.Texture } | null = null;
  private readonly beams: THREE.Mesh[] = [];
  private beamLength: number;
  private readonly beamLevels: number[] = [];
  private readonly mask: ImpactMask;
  /** Hit effects lying on the track, reused once they finish. */
  private readonly hits: EffectQuad[] = [];
  /** Per lane, the flash on its judge line at a hit (lineFlash): none under 번쩍임 줄이기, nor on a side lane laid over the keys (sideFlash is its). */
  private readonly lineFlashes: (EffectQuad | null)[] = [];
  private readonly keyMarks: { mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>; at: number; miss: boolean }[] = [];
  /** Per lane, what shows while a long note is held there (with sparks, a late frame of the burst under them). */
  private readonly holds: EffectQuad[] = [];
  private readonly holdCores: EffectQuad[] = [];
  /** A side lane laid over the keys: the band of light across its half while one of its long notes is held. */
  private readonly bands: (EffectQuad | null)[] = [];
  /** When each lane's held long note last ticked, and last played a tick's burst (holdTick). */
  private readonly tickAt: number[] = [];
  private readonly tickBurstAt: number[] = [];
  /** The light flowing down each lane's held long note (drawFlows), and where that note's body ends up the track. */
  private readonly flows: THREE.Mesh[] = [];
  private readonly heldFar: (number | null)[] = [];
  private flowTexture: THREE.Texture | null = null;
  private readonly hitSheet: EffectSheet | null;
  /** The hit's flipbooks; empty when it is drawn in code. */
  private readonly art: SkinArt['slots'];
  private readonly artSource: SkinArt | null;
  private readonly artEffects: MediaEffects;
  /** Textures made here (pictures, mirrored rails, per-effect copies). */
  private readonly ownedTextures: THREE.Texture[] = [];
  private readonly glowTexture = radialTexture();
  private readonly judgeGroup = new THREE.Group();
  /**
   * How many times longer along the track the judge line and its glow are drawn, so they look as
   * thick in every camera (the plane camera flattens the track: see layoutDeck). The lanes between
   * the line and the gear are a stretch of the track like any other, so 판정선 위치 −20 %
   * (GEAR_JUDGE.gap) puts the line on the gear in every camera.
   */
  private judgeFit = 1;
  /** Where HIDDEN+ cuts the notes off (z), or null while it is off: the deck does (see setCovers). */
  private hiddenCut: number | null = null;
  /** The judge line's glow, and its material. */
  private readonly judgeGlow: THREE.Mesh;
  private readonly judgeGlowMaterial: THREE.MeshBasicMaterial;
  /** A gear's frame looks otherwise in FEVER: each border's material with its picture at rest and lit. */
  private readonly borderMaps: [THREE.MeshBasicMaterial, THREE.Texture, THREE.Texture][] = [];
  /**
   * A picked gear's frame lit as it is in FEVER over a band that runs down the track from its far
   * end to the gear on every bar: the band's texture (an alpha map) and the axis it runs along on
   * its face (v: the frame's top, far end at 1; u: a wall's inner face, the far end at 1 or, flip, at 0).
   */
  private readonly sweeps: { band: THREE.Texture; axis: 'u' | 'v'; flip: boolean }[] = [];
  /** The gear's lights over its deck (gearLights.ts), and where its deck's top is (z). */
  private readonly gearLights: GearLightLayer;
  /** The gear's keys that go down with their lanes (PIANO's): a shade over each, shown while its lane's key is held. */
  private pressKeys: { mesh: THREE.Mesh; material: THREE.MeshBasicMaterial; texture: PaintTexture; lane: number; level: number }[] = [];
  private deckTopZ = 0;
  /** A hot spot running along the judge line, and its glow's own opacity (the shimmer is about it). */
  private readonly judgeShines: THREE.Mesh[] = [];
  private judgeGlowBase = 1;
  /** The glow's depth on the track, which wavers (shimmerJudge). */
  private judgeGlowDepth = 0;
  private readonly feverOverlay: THREE.Mesh;
  /** The FEVER colour the frames and the judge line's glow have now (null: none). */
  private feverShown: number | null = null;
  private readonly suddenCover: THREE.Mesh;
  private readonly suddenEdge: THREE.Mesh;
  private readonly hiddenCover: THREE.Mesh;
  private readonly hiddenEdge: THREE.Mesh;
  private readonly liftCover: THREE.Mesh;
  private readonly deck: THREE.Mesh;
  /** What the deck's picture is painted for, and a layout waiting to be painted (at the next frame). */
  private deckPainted = '';
  private deckPending: DeckLayout | null = null;
  private deckWait = 0;
  /** Bumped whenever the camera or the gear's layout changes: the HUD lying on the track moves then. */
  private planeVersion = 0;
  /** What the frame's effects and lights are worked out into (nothing new made for them every frame). */
  private readonly uv: [number, number] = [0, 0];
  private readonly blendAt: FlipbookBlend = { offset: [0, 0], step: [0, 0], mix: 0 };
  private readonly clockAt: BeatClock = { bar: 0, beat: 0, seconds: 0, fever: false };
  private readonly gearReactiveAt: GearLightReactive = { bass: 0, onset: 0, feverLevel: 0, still: false, moving: false };
  /** Frames drawn (render), and the HUD's plane as last worked out in one of them, for its view (hudPlane). */
  private renders = 0;
  private planeMemo: HudPlane | null = null;
  private planeMemoFrame = -1;
  private planeMemoVersion = -1;
  /** Effects are this much longer along the track than across it (see EFFECT_ASPECT). */
  private stretch = 1;
  /** Where the note being placed lies (see noteSpan), kept to spare an object per note and frame. */
  private readonly extent: NoteSpan = { near: 0, far: 0 };
  private judgeZ = 0;
  /** The gear's picture laid over the lanes, where it has one (deckArt.GEAR_FLOORS). */
  private floorMap: THREE.Texture | null = null;
  /** That picture's canvas, and the camera, the field of view and the LIFT it is painted for (paintFloor). */
  private floorCanvas: PaintCanvas | null = null;
  private floorPainted = '';
  /** The deck's readout windows as it was last laid out (deck px), null where it houses none. */
  private readouts: DeckReadouts | null = null;
  private firstLive = 0;
  private lastFrameMs = 0;
  /** When the canvas was last told what the renderer holds (tell). */
  private toldAt = -Infinity;
  /** What the track did in its last seconds (trail.ts): put on the canvas when it loses its WebGL context. */
  private readonly trail = new Trail();
  /** A play's frames watched for the desktop app's log (frameWatch.ts): stalls, and the pulse of frames going on. */
  private readonly watch = new FrameWatch(this.trail);
  /** The song's time the last frame drew (ms). */
  private drawnMs = 0;
  /** Whether a note on a lane the track does not have has been told (strayNote). */
  private strayTold = false;
  private cssWidth = 1;
  private cssHeight = 1;
  /**
   * The figures standing at the gear's two sides, where the gear has a stage (standees.ts): the
   * pictures that come with the build, drawn on the screen's own plane before the track, so the gear covers
   * what stands behind it. They move with the view (a chart's zoom and roll) as the gear does.
   */
  private readonly stageScene = new THREE.Scene();
  private readonly stageCamera = new THREE.OrthographicCamera(0, 1, 1, 0, -1, 1);
  private readonly stageGroup = new THREE.Group();
  /** `rest`: where each stands while the view is at rest (its middle, its lower corners across and its lower edge; stage px, y up). */
  private standees: { mesh: THREE.Mesh; aspect: number; shape?: StickerShape; rest?: { x: number; y: number; left: number; right: number; bottom: number } }[] = [];
  private stageLoads = 0;
  /** As stageLoads, for the notes' mark (loadNoteMark). */
  private markLoads = 0;
  /** The view the figures were last placed for (hudVersion), and the screen and judge line of their resting places. */
  private stagePlaced = -1;
  private stageBase: { key: string; ends: [THREE.Vector2, THREE.Vector2] } | null = null;
  private disposed = false;

  /**
   * What a play's start and end lay over each lane with a floor (stageFx), made when first drawn: the dark over
   * it while it is out, and the flare of its lighting.
   */
  private stageLanes: { lane: number; shade: THREE.Mesh; flare: THREE.Mesh }[] | null = null;
  /** The light that rises along a lane as it comes on (setLaneLight); a plain fade without it. */
  private laneLight: THREE.Texture | null = null;
  /** The last frame drew a start or an end: the next one without it puts the track back as it plays. */
  private staged = false;
  /** The pictures on their way when the track was made (prepare waits for them), and whether the track was handed to the graphics card (warm). */
  private readonly coming: Promise<unknown>[] = [];
  private warmed = false;
  /** How far each lane has dropped away in this frame (a failed play's; null: none has): what is on a dropped lane is not drawn. */
  private gone: readonly number[] | null = null;

  constructor(canvas: HTMLCanvasElement, options: TrackRendererOptions) {
    this.geometry = computeTrackGeometry(options.mode, options.trackWidth, options.trackLength, options.sideNotes);
    this.mask = new ImpactMask(this.geometry.lanes);
    this.skin = options.skin;
    this.style = options.skin.style;
    this.hit = options.hitEffectSize === 'off' ? 'none' : this.style.hit;
    this.artSource = options.art ?? null;
    this.art = { ...options.art?.slots };
    this.artEffects = options.art?.effects ?? { reducedFlashOpacity: 0.45, reducedFlashScale: 0.8 };
    this.prepareArt();
    this.images = options.art?.images ?? {};
    this.notePaint = notePaintOf(this.style.note, this.images);
    this.platePaint = platePaintOf(this.style, this.images);
    this.borderLook = borderLookOf(this.style, this.images);
    this.laneColors = options.laneColors?.length === options.mode.lanes.length ? [...options.laneColors] : laneColorsFor(options.skin, options.mode);
    // the notes' pictures laid on the track as slabs, their tops just above it (a mesh is lifted half its
    // height), and lifted half their walls more: the whole note is centred on its time (noteLift)
    const thick = noteThicknessOf(this.style.note);
    this.noteThick = thick;
    this.noteGeometry = slabGeometry(PICTURE_LIFT - 0.5, SLAB_DEPTH * thick, WALL_CROP);
    this.barDepth = NOTE_DEPTH;
    this.noteDepth = this.barDepth;
    this.laneDepths = this.lanesDeep(this.barDepth);
    this.sideNoteDepth = this.noteDepth + 2 * SIDE_EDGE;
    this.noteReach = this.deepestNote() / 2;
    this.reducedFlash = options.reducedFlash;
    this.stillMotion = options.still ?? false;
    this.barLines = options.barLines ?? true;
    this.fitWidth = options.fitWidth ?? null;
    this.beamLength = BEAM_LENGTH * (options.keyBeamLength ?? 1);
    this.long = longPaintOf(this.style.note, this.images);
    // as thick as a tap of the style
    const longThick = NOTE_HEIGHT * SLAB_DEPTH * thick;
    this.longLift = noteLift(longThick);
    this.longBodyShape = longBodyGeometry(longThick, this.long.wall ?? LONG_WALL);
    this.longEndShape = endSlabGeometry(longThick, END_WALL);
    this.longEndWidth = this.long.endWidth ?? 1;
    const px = this.long.px ?? 64;
    const endPx = Math.round(px * this.longEndWidth);
    const longPictures = (body: Paint, end: Paint) => {
      const b = this.own(paintTexture(px, Math.round(px * this.long.tile), body));
      b.wrapT = THREE.RepeatWrapping;
      return { body: b, end: this.own(paintTexture(endPx, Math.max(4, Math.round(px * this.long.endDepth)), end)) };
    };
    ({ body: this.longBody, end: this.longEnd } = longPictures(this.long.body, this.long.end));
    if (this.long.held) this.longHeld = longPictures(this.long.held.body, this.long.held.end);
    this.sideDots = this.style.side === 'dots';
    const hit = this.hit;
    // a hit drawn from art draws its code stand-in while its flipbooks are missing
    this.flipbook = isArtHit(hit) && Boolean(this.art.hitBurst);
    this.packedParts = (options.art?.packed ?? []).join(' ');
    this.artParts = [...artPartsOf(this.style, this.images), ...(this.flipbook ? ['hit'] : [])].join(' ');
    this.hitSheet = hit === 'none' || this.flipbook ? null : effectSheet(hit);
    this.laneLights = this.lightsOf(this.laneColors);
    if (this.hitSheet) this.own(this.hitSheet.texture);
    const fit = (lanes: number) => (options.hitEffectSize === 'small' ? Math.min(1, SMALL_HIT_LANES / lanes) : options.hitEffectSize === 'large' ? LARGE_HIT : 1);
    const reach = this.hitSheet?.reach ?? 1;
    this.fxFit = {
      hit: fit(reach * HIT_SIZE),
      hold: fit(reach * HOLD_SIZE),
      burst: fit(BURST_SIZE * FX_SCALE),
      core: fit(CORE_SIZE * FX_SCALE),
      sparks: fit(SPARKS_SIZE * FX_SCALE),
    };
    this.flashDepth = SIDE_FLASH * (options.hitEffectSize === 'small' ? SMALL_SIDE_FLASH : options.hitEffectSize === 'large' ? LARGE_HIT : 1);
    this.pageCanvas = canvas;
    this.pageClasses = new Set(canvas.classList);
    this.renderer = this.makeRenderer(canvas);
    this.post = new PostPipeline(this.renderer, {
      quality: options.fxQuality ?? 'low',
      force: options.forcePostFx,
      onQualityChange: (q) => {
        if (!this.post.active && this.backdropPass) {
          this.backdropPass.dispose();
          this.backdropPass = null;
          this.pageCanvas.dataset.stageBackdrop = 'off';
          delete this.pageCanvas.dataset.stagePicture;
        }
        this.syncPostTelemetry();
        options.onPostQualityChange?.(q, this.post.active);
      },
    });
    this.bloomStripTex = this.own(linearFadeTexture());
    this.bloomRadialPool = new MeshPool(this.bloomScene, () => {
      const mat = haloMaterial({
        map: this.glowTexture,
        color: 0xffffff,
        transparent: true,
        opacity: 1,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      });
      return new THREE.Mesh(this.flatGeometry, mat);
    });
    this.bloomStripPool = new MeshPool(this.bloomScene, () => {
      const mat = haloMaterial({
        map: this.bloomStripTex,
        color: 0xffffff,
        transparent: true,
        opacity: 1,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
        clippingPlanes: this.clipPlanes,
      });
      return new THREE.Mesh(this.flatGeometry, mat);
    });
    this.vfxTextures = createVfxTextures(this.coming);
    const vfxSizeScale = options.hitEffectSize === 'small' ? 0.68 : options.hitEffectSize === 'large' ? 1.28 : 1;
    this.hitVfx = new HitVfxSystem(this.scene, this.bloomScene, this.vfxTextures, {
      reducedFlash: this.reducedFlash,
      sizeScale: vfxSizeScale,
      enabled: this.hit !== 'none',
    });
    this.holdVfx = new HoldVfxSystem(
      this.scene,
      this.bloomScene,
      this.vfxTextures,
      this.geometry.lanes.map((l) => ({
        lane: l.index,
        x: l.x,
        width: l.width,
        over: Boolean(l.over),
        color: this.laneLights[l.index],
      })),
      {
        reducedFlash: this.reducedFlash,
        still: this.stillMotion,
        sizeScale: this.hit === 'none' ? 0 : vfxSizeScale,
      },
    );
    this.judgeRipple = new JudgeRippleFx(this.flatGeometry, this.hit !== 'none', this.reducedFlash);
    this.judgeGroup.add(this.judgeRipple.sceneMesh);
    this.bloomScene.add(this.judgeRipple.bloomMesh);
    this.cyberStage = new CyberStage3D(this.scene, this.bloomScene, this.vfxTextures, {
      particles: options.particles,
      trackWidth: this.geometry.width,
      trackLength: this.geometry.length,
      railOuter: this.railPx * PX,
      reducedFlash: this.reducedFlash,
      still: this.stillMotion,
    });
    this.fxRibbon = new FxRibbon3D(this.scene, this.bloomScene, this.vfxTextures, {
      trackWidth: this.geometry.width,
      trackLength: this.geometry.length,
      railOuter: this.railPx * PX,
      reducedFlash: this.reducedFlash,
      still: this.stillMotion,
    });
    this.emblemTextures = createEmblemTextures(this.coming);
    this.cinematicFx = new CinematicFx3D(
      {
        trackWidth: this.geometry.width,
        trackLength: this.geometry.length,
        reducedFlash: this.reducedFlash,
        still: this.stillMotion,
      },
      this.vfxTextures,
      this.emblemTextures,
    );
    this.scene.add(this.cinematicFx.sceneGroup);
    this.bloomScene.add(this.cinematicFx.bloomGroup);
    // (for the desktop app's log of a lost graphics process, with what tell keeps here)
    canvas.dataset.skin = `${this.style.deck}/${this.style.note}/${this.style.hit}`;
    setActiveTrail(this.trail);
    this.stageGroup.matrixAutoUpdate = false;
    this.stageScene.add(this.stageGroup);
    this.setCamera(options.camera);

    this.buildTrack();
    this.feverOverlay = this.flat(0xffffff, 0, 1.5, { additive: true });
    this.feverOverlay.scale.set(this.geometry.width, 1, this.geometry.length);
    this.feverOverlay.position.set(0, 0.008, -this.geometry.length / 2);
    this.feverOverlay.visible = false;
    this.judgeGlow = this.buildJudgementLine();
    this.judgeGlowMaterial = this.judgeGlow.material as THREE.MeshBasicMaterial;
    this.syncPostTelemetry();
    this.buildBeams();

    const coverWidth = this.geometry.width + 0.34;
    const coverColor = hex(this.skin.colors.cover);
    const edgeColor = hex(this.skin.colors.coverEdge);
    this.suddenCover = this.flat(coverColor, 0.97, 9);
    this.hiddenCover = this.flat(coverColor, 0.97, 9);
    this.liftCover = this.flat(coverColor, 0.98, 9);
    this.suddenEdge = this.flat(edgeColor, 0.9, 9.2, { fog: false });
    this.hiddenEdge = this.flat(edgeColor, 0.9, 9.2, { fog: false });
    for (const m of [this.suddenCover, this.hiddenCover, this.liftCover, this.suddenEdge, this.hiddenEdge]) m.scale.x = coverWidth;
    this.deck = this.buildDeck();
    this.gearLights = new GearLightLayer(GEAR_LIGHTS[this.style.deck](), this.flatGeometry, this.reducedFlash);
    this.scene.add(this.gearLights.group);
    this.buildJudgeShine();
    this.setCovers(options.covers);

    this.notePool = new MeshPool(this.scene, () => {
      const mesh = new THREE.Mesh(this.noteGeometry, this.noteMaterial(this.laneColors[0], 'white'));
      mesh.renderOrder = 4;
      return mesh;
    });
    this.bodyPool = new MeshPool(this.scene, () => {
      // each body has its own UVs: the picture repeats along the note
      const mesh = new THREE.Mesh(this.longBodyShape.clone(), this.bodyMaterial(this.laneColors[0], 'idle'));
      mesh.renderOrder = 3;
      return mesh;
    });
    this.endPool = new MeshPool(this.scene, () => {
      const mesh = new THREE.Mesh(this.longEndShape, this.endMaterial(this.laneColors[0], 'idle'));
      mesh.renderOrder = 3.1;
      return mesh;
    });
    const barMaterial = new THREE.MeshBasicMaterial({
      color: hex(this.skin.colors.bar),
      transparent: true,
      opacity: BAR_LINE_OPACITY,
      depthWrite: false,
      clippingPlanes: this.clipPlanes,
    });
    this.barPool = new MeshPool(this.scene, () => {
      const mesh = new THREE.Mesh(this.flatGeometry, barMaterial);
      mesh.renderOrder = 2;
      return mesh;
    });
    // side notes over the keys lie under the key notes and long notes, over the bar lines; the key
    // beams are added over them
    this.sideBodyPool = new MeshPool(this.scene, () => {
      const mesh = new THREE.Mesh(this.flatGeometry.clone(), this.sideMaterial('body', this.laneColors[0], 'idle'));
      mesh.renderOrder = 2.2;
      return mesh;
    });
    this.sidePool = new MeshPool(this.scene, () => {
      const mesh = new THREE.Mesh(this.flatGeometry, this.sideMaterial('tap', this.laneColors[0], 'idle'));
      mesh.renderOrder = 2.3;
      return mesh;
    });
    this.primeHits();
    // the build's pictures: what stands by the gear, and the mark the notes are cut in (standees.ts)
    if (STAGES[this.style.deck]) this.coming.push(this.loadStandees());
    if (isLogoNote(this.style.note)) this.coming.push(this.loadNoteMark());
  }

  /** The hit effects' quads, all of them (see HITS_PER_LANE): none where the hit is off or has no picture. */
  private primeHits(): void {
    const burst = this.flipbook ? this.art.hitBurst : undefined;
    const source = burst?.texture ?? this.hitSheet?.texture;
    if (this.hit === 'none' || !source) return;
    for (let i = this.geometry.lanes.length * HITS_PER_LANE; i > 0; i--) {
      const h = this.effectQuad(source, burst ? burst.spec.flipbook ?? null : this.hitSheet, 0.8, burst?.spec);
      h.mesh.visible = false;
      this.hits.push(h);
    }
    if (this.reducedFlash) return;
    const flash = this.own(lineFlashTexture());
    for (const lane of this.geometry.lanes) this.lineFlashes.push(lane.over ? null : this.lineFlashQuad(flash));
  }

  /**
   * Everything the track can show made ready before its play begins, behind the loading card: the pictures on
   * their way are waited for (`also`: the play's own), what is made at its first showing is made now, and the
   * graphics card is given all of it (warm) and has drawn each thing once (firstDraw.ts). The page is free while
   * the driver builds the programs. A track that is not prepared (the settings' preview, the editor's) is handed
   * over at its first frame; should the waits run out, what is left comes when it is first drawn.
   */
  async prepare(also: readonly Promise<unknown>[] = []): Promise<void> {
    const told: string[] = [];
    let from = performance.now();
    const took = (part: string) => {
      const now = performance.now();
      told.push(`${part}=${Math.round(now - from)}`);
      from = now;
    };
    try {
      await settled([...this.coming, ...also, ...(this.backdropPass ? [this.backdropPass.pictured] : [])], PICTURES_WAIT_MS);
      took('pictures');
      if (this.disposed) return;
      if (this.deckPending) this.paintDeckPicture(this.deckPending);
      this.stageLanes ??= this.buildStageLanes();
      this.warm();
      took('warm');
      await until(() => this.disposed || programsBuilt(this.renderer), PROGRAMS_WAIT_MS);
      took('built');
      if (this.disposed) return;
      this.drawAllOnce();
      took('drawn');
      const through = cardThrough(this.renderer.getContext() as WebGL2RenderingContext);
      await until(() => this.disposed || through(), PROGRAMS_WAIT_MS);
      took('through');
    } catch (error) {
      // the play begins all the same: its first frame does what is left
      reportError('track:prepare', error);
    }
    if (this.disposed) return;
    // (how long each part of it took, ms: for the tests, the measuring and the desktop app's log)
    this.pageCanvas.dataset.prepared = told.join(' ');
  }

  /** One of every note the lanes can show, hidden: a tap, and a long note idle, held and missed, in the materials they are drawn with in the song. */
  private everyNote(): THREE.Group {
    const notes = new THREE.Group();
    notes.visible = false;
    const taken = new Set<THREE.Material>();
    const take = (geometry: THREE.BufferGeometry, material: THREE.Material) => {
      if (taken.has(material)) return;
      taken.add(material);
      notes.add(new THREE.Mesh(geometry, material));
    };
    this.geometry.lanes.forEach((lane, i) => {
      const inState = (state: (typeof HOLD_STATES)[number]) => (state === 'missed' ? MISSED_COLOR : this.laneColors[i]);
      const dots = this.sideDots && lane.kind === 'side';
      for (const color of [this.laneColors[i], MISSED_COLOR]) {
        if (lane.over) take(this.flatGeometry, this.sideMaterial('tap', color, 'idle'));
        else take(this.noteGeometry, this.noteMaterial(color, noteKindOf(lane)));
      }
      for (const state of HOLD_STATES) {
        if (lane.over) for (const part of ['body', 'end'] as const) take(this.flatGeometry, this.sideMaterial(part, inState(state), state));
        else {
          take(this.longBodyShape, this.bodyMaterial(inState(state), state, dots));
          take(this.longEndShape, this.endMaterial(inState(state), state, dots));
        }
      }
    });
    return notes;
  }

  /** Each scene drawn once where it is drawn in the play, everything in it shown, and the canvas cleared of it. */
  private drawAllOnce(): void {
    const { renderer, backdropPass } = this;
    const notes = this.everyNote();
    this.scene.add(notes);
    drawOnce(renderer, this.stageScene, this.stageCamera, null);
    drawOnce(renderer, this.scene, this.camera, null);
    this.scene.remove(notes);
    if (this.post.active) {
      const { backdrop, bloom } = this.post.targets();
      if (backdropPass && backdrop) drawOnce(renderer, backdropPass.scene, backdropPass.camera, backdrop);
      if (bloom) drawOnce(renderer, this.bloomScene, this.camera, bloom);
      this.post.drawOnce(renderer);
    }
    renderer.setRenderTarget(null);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
  }

  /**
   * Has the graphics card take, before the first frame is drawn, every picture the track can show and
   * every program it is drawn with. Left to itself the renderer hands a picture over the first time it
   * is drawn, and compiles a program the first time a thing of its kind is: the hit effect's sheet at
   * the first note hit, a long note's and its effect's at the first long note, in the middle of the
   * song. One of each pooled thing is made for it (hidden), so that its kind is there to be compiled, and
   * every note the lanes can show is in the scene for it. A program is another one for the screen than for a
   * target of the HDR pipeline: each scene's are built with the target set that it is drawn into.
   */
  private warm(): void {
    this.warmed = true;
    this.trail.note('warm');
    const notes = this.everyNote();
    this.scene.add(notes);
    for (const pool of [this.notePool, this.bodyPool, this.endPool, this.barPool, this.sideBodyPool, this.sidePool, this.bloomRadialPool, this.bloomStripPool]) pool.prime();
    const seen = new Set<THREE.Texture>();
    const take = (texture: THREE.Texture | null | undefined) => {
      const image = texture?.image as { complete?: boolean; width?: number } | null | undefined;
      // (a picture still loading is handed over when it is drawn, as before)
      if (!texture || seen.has(texture) || !image || image.complete === false || !image.width) return;
      seen.add(texture);
      this.renderer.initTexture(texture);
    };
    for (const scene of [this.scene, this.stageScene]) {
      scene.traverse((object) => {
        const material = (object as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        for (const m of Array.isArray(material) ? material : material ? [material] : []) {
          take((m as THREE.MeshBasicMaterial).map);
          take((m as THREE.MeshBasicMaterial).alphaMap);
        }
      });
    }
    for (const texture of this.ownedTextures) take(texture);
    for (const texture of [this.vfxTextures.noise, this.vfxTextures.flow, this.vfxTextures.ring, this.vfxTextures.flare]) take(texture);
    for (const texture of [this.emblemTextures.fever, this.emblemTextures.milestone, this.emblemTextures.clear, this.emblemTextures.crash]) take(texture);
    this.renderer.compile(this.scene, this.camera);
    this.scene.remove(notes);
    this.renderer.compile(this.stageScene, this.stageCamera);
    if (this.post.active) {
      const { backdrop, bloom } = this.post.targets();
      this.renderer.setRenderTarget(bloom ?? backdrop);
      this.renderer.compile(this.bloomScene, this.camera);
      if (this.backdropPass) this.renderer.compile(this.backdropPass.scene, this.backdropPass.camera);
      this.renderer.setRenderTarget(null);
    }
    this.post.warm(this.renderer);
  }

  /** Whether the unified WebGL2 HDR + Selective Dual-Kawase Bloom pipeline is currently active. */
  get hdrActive(): boolean {
    return this.post.active;
  }

  /** Current post-processing mode ('hdr' | 'bypass' | 'off'). */
  get postMode(): 'hdr' | 'bypass' | 'off' {
    return this.post.mode;
  }

  /** Attaches or removes the integrated HDR stage backdrop pass inside this renderer's single WebGL2 context. */
  setBackdrop(options: BackdropPassOptions | null): void {
    this.backdropPass?.dispose();
    this.backdropPass = null;
    if (!options || !this.post.active) {
      this.pageCanvas.dataset.stageBackdrop = 'off';
      delete this.pageCanvas.dataset.stagePicture;
      return;
    }
    const onPicture = (name: string) => {
      this.pageCanvas.dataset.stagePicture = name;
      options.onPicture?.(name);
    };
    this.backdropPass = new StageBackdropPass({ ...options, still: this.stillMotion, onPicture });
    this.pageCanvas.dataset.stageBackdrop = 'on';
    this.pageCanvas.dataset.stagePicture = this.backdropPass.pictureKind;
  }

  /** Updates the integrated backdrop's genre visual profile dynamically (when stage-script resolves). */
  setBackdropProfile(profile: VisualProfile): void {
    this.backdropPass?.setVisualProfile(profile);
  }

  private syncPostTelemetry(): void {
    this.pageCanvas.dataset.postFx = this.post.mode;
    this.pageCanvas.dataset.fxQuality = this.post.profile.quality;
    const bp = this.post.backdropResolution;
    if (bp !== this.lastPostData.backdropPx) {
      this.lastPostData.backdropPx = bp;
      if (bp) this.pageCanvas.dataset.backdropPx = bp;
      else delete this.pageCanvas.dataset.backdropPx;
    }
  }

  /** Emits a radial HDR glow into `bloomScene` (linear space, zero allocation). */
  private emitRadialBloom(x: number, y: number, z: number, sx: number, sz: number, color: THREE.Color | number, energy: number): void {
    if (energy <= 0.008) return;
    const mesh = this.bloomRadialPool.next();
    mesh.position.set(x, y, z);
    mesh.scale.set(sx, 1, sz);
    const mat = mesh.material as THREE.MeshBasicMaterial;
    if (typeof color === 'number') mat.color.setHex(color);
    else mat.color.copy(color);
    mat.color.multiplyScalar(energy);
    mat.opacity = 1;
  }

  /** Emits a linear-fade strip HDR glow along the track into `bloomScene` (respects SUDDEN+/HIDDEN+). */
  private emitStripBloom(x: number, y: number, z: number, sx: number, sz: number, color: THREE.Color | number, energy: number): void {
    if (energy <= 0.008 || sz <= 0.01) return;
    const mesh = this.bloomStripPool.next();
    mesh.position.set(x, y, z);
    mesh.scale.set(sx, 1, sz);
    const mat = mesh.material as THREE.MeshBasicMaterial;
    if (typeof color === 'number') mat.color.setHex(color);
    else mat.color.copy(color);
    mat.color.multiplyScalar(energy);
    mat.opacity = 1;
  }

  /**
   * Populates the dedicated 1/2-res HDR `bloomScene` strictly from active light emitters
   * (judge line, shimmers, hits, line/side flashes, holds, flows, beams, intro flares).
   * Notes, gears, floor, lane tints, bar lines, and covers are NEVER added here -> 0/255 SDR bloom bleed.
   */
  private populateBloomScene(): void {
    this.bloomRadialPool.begin();
    this.bloomStripPool.begin();
    const scale = this.post.profile.emissiveScale * (this.reducedFlash ? 0.45 : 1);
    if (scale <= 0.001) {
      this.bloomRadialPool.end();
      this.bloomStripPool.end();
      return;
    }

    // 1) Judge line neon core glow & specular shimmers (subtle tight laser glow right along the line)
    if (this.judgeGroup.visible) {
      const lineScaleX = this.judgeGroup.scale.x;
      this.emitRadialBloom(
        0,
        LINE_Y,
        this.judgeZ,
        this.geometry.width * 1.04 * lineScaleX,
        0.24 * this.judgeFit,
        this.judgeGlowMaterial.color,
        0.34 * scale,
      );
      for (const shine of this.judgeShines) {
        if (!shine.visible) continue;
        const sm = shine.material as THREE.MeshBasicMaterial;
        if (sm.opacity <= 0.01) continue;
        this.emitRadialBloom(
          shine.position.x * lineScaleX,
          LINE_Y,
          this.judgeZ,
          shine.scale.x * 1.15 * lineScaleX,
          0.32 * this.judgeFit,
          sm.color,
          0.62 * sm.opacity * scale,
        );
      }
    }

    // 2) Active hit bursts (subtle support halo — Phase 2 HitVfxSystem supplies the primary 3D HDR bloom)
    for (const h of this.hits) {
      if (!h.mesh.visible || h.material.opacity <= 0.01) continue;
      this.emitRadialBloom(
        h.mesh.position.x,
        0.03,
        h.mesh.position.z,
        h.mesh.scale.x * 0.52,
        h.mesh.scale.z * 0.52,
        h.light,
        0.38 * h.material.opacity * scale * (1 - 0.86 * this.mask.impact[h.lane]),
      );
    }

    // 3) Judge line hit flashes (horizontal lane impact flare support)
    for (const f of this.lineFlashes) {
      if (!f || !f.mesh.visible || f.material.opacity <= 0.01) continue;
      this.emitRadialBloom(
        f.mesh.position.x,
        0.03,
        this.judgeZ,
        f.mesh.scale.x * 1.15,
        Math.min(f.mesh.scale.z * 0.38, 0.72 * this.stretch),
        f.light,
        0.42 * f.material.opacity * scale * (1 - 0.86 * this.mask.impact[f.lane]),
      );
    }

    // 4) Side lane hit flashes & held side bands
    for (const f of this.flashes) {
      if (!f.mesh.visible || f.material.opacity <= 0.01) continue;
      this.emitRadialBloom(
        f.mesh.position.x,
        0.03,
        this.judgeZ,
        f.mesh.scale.x * 1.05,
        Math.min(f.mesh.scale.z * 0.55, 1.1 * this.stretch),
        f.light,
        1.25 * f.material.opacity * scale * (1 - 0.9 * this.mask.impact[f.lane]),
      );
    }
    for (const b of this.bands) {
      if (!b || !b.mesh.visible || b.material.opacity <= 0.01) continue;
      this.emitRadialBloom(
        b.mesh.position.x,
        0.03,
        this.judgeZ,
        b.mesh.scale.x * 1.02,
        Math.min(b.mesh.scale.z * 0.5, 0.9 * this.stretch),
        b.light,
        0.95 * b.material.opacity * scale,
      );
    }

    // 5) Active held long-note glows & cores
    for (const h of this.holds) {
      if (!h.mesh.visible || h.material.opacity <= 0.01) continue;
      this.emitRadialBloom(
        h.mesh.position.x,
        0.03,
        this.judgeZ,
        h.mesh.scale.x * 0.58,
        h.mesh.scale.z * 0.58,
        h.light,
        0.95 * h.material.opacity * scale,
      );
    }
    for (const c of this.holdCores) {
      if (!c.mesh.visible || c.material.opacity <= 0.01) continue;
      this.emitRadialBloom(
        c.mesh.position.x,
        0.03,
        this.judgeZ,
        c.mesh.scale.x * 0.65,
        c.mesh.scale.z * 0.65,
        c.light,
        0.85 * c.material.opacity * scale,
      );
    }

    // 6) Held long-note energy flows & pressed key beams (clipped by SUDDEN+/HIDDEN+)
    this.flows.forEach((mesh, lane) => {
      if (!mesh.visible) return;
      const mat = mesh.material as THREE.MeshBasicMaterial;
      if (mat.opacity <= 0.01) return;
      this.emitStripBloom(
        mesh.position.x,
        0.024,
        mesh.position.z,
        mesh.scale.x * 1.15,
        mesh.scale.z,
        this.laneLights[lane],
        0.4 * mat.opacity * scale,
      );
    });
    this.beams.forEach((beam, lane) => {
      if (!beam.visible) return;
      // the glow is too wide to leave room around a note as the beam does, so all of it holds back near one
      const level = (this.beamLevels[lane] ?? 0) * this.beamMats[lane].uniforms.uGain.value * (1 - 0.8 * this.mask.beam[lane]);
      if (level <= 0.01) return;
      this.emitStripBloom(
        beam.position.x,
        0.015,
        beam.position.z,
        beam.scale.x * 1.05,
        beam.scale.z,
        this.laneColors[lane],
        0.1 * level * scale,
      );
    });

    // 7) Intro stage lane flares
    if (this.stageLanes) {
      for (const s of this.stageLanes) {
        if (!s.flare.visible) continue;
        const fm = s.flare.material as THREE.MeshBasicMaterial;
        if (fm.opacity <= 0.01) continue;
        this.emitStripBloom(
          s.flare.position.x,
          0.025,
          s.flare.position.z,
          s.flare.scale.x,
          s.flare.scale.z,
          this.laneColors[s.lane],
          1.35 * fm.opacity * scale,
        );
      }
    }

    this.bloomRadialPool.end();
    this.bloomStripPool.end();
  }

  setCamera(preset: CameraPreset): void {
    this.pose = cameraPose(preset);
    const camera = poseCamera(this.pose, this.aspect);
    this.camera = camera;
    this.baseFov = this.pose.fov;
    this.basePosition.copy(camera.position);
    this.baseQuaternion.copy(camera.quaternion);
    this.appliedFx.roll = 0;
    this.appliedFx.fovScale = 1;
    this.appliedFx.pitch = 0;
    this.appliedFx.shiftX = 0;
    this.appliedFx.shiftY = 0;
    this.frame = null;
    const far = new THREE.Vector3(0, 0, -this.geometry.length).distanceTo(camera.position);
    const mid = new THREE.Vector3(0, 0, fogStartZ(preset, this.geometry.length)).distanceTo(camera.position);
    // depth resolution where the track is (its layers lie a few hundredths apart, the judge line a
    // thousandth over the notes): a perspective camera's falls off past its near plane, which at 0.1
    // would leave them fighting; the plane camera's is even, so it spans just the track and what
    // stands on it (a roll moves that camera across its view, never nearer)
    if (camera instanceof PlaneCamera) {
      const depth = (z: number) => -new THREE.Vector3(0, 0, z).applyMatrix4(camera.matrixWorldInverse).z;
      camera.near = depth(TRACK_TAIL + 3) - 10;
      camera.far = depth(-this.geometry.length) + 10;
    } else {
      camera.near = Math.max(0.1, camera.position.length() / 4);
      camera.far = Math.max(500, far * 1.5);
    }
    this.frameView();
    this.scene.fog = new THREE.Fog(hex(this.skin?.colors.fog ?? '#060a1a'), mid, far);
    this.paintFloor();
    if (this.deck) this.layoutDeck();
  }

  /** Key beams' length as a share of the usual one (0 = none). */
  setKeyBeamLength(share: number): void {
    this.beamLength = BEAM_LENGTH * share;
    this.placeBeams();
  }

  /** Key beams rise from the judge line (LIFT moves it) as far as their length. */
  private placeBeams(): void {
    for (const beam of this.beams) {
      beam.scale.z = Math.max(this.beamLength, 1e-3);
      beam.position.z = this.judgeZ - this.beamLength / 2;
    }
  }

  /** Moves SUDDEN+ / HIDDEN+ / LIFT (all shares, see settings). */
  setCovers(c: CoverLayout): void {
    const L = this.geometry.length;
    this.judgeZ = -c.lift * L;
    const travel = L + this.judgeZ;
    this.judgeGroup.position.z = this.judgeZ;
    // the gear's picture on the lanes ends at the line (buildTrack)
    if (this.floorMap) this.floorMap.offset.y = (this.judgeZ - TRACK_TAIL) / L;
    this.paintFloor();
    this.placeBeams();

    const suddenZ = this.judgeZ - travel * (1 - c.sudden);
    const hiddenZ = this.judgeZ - travel * c.hidden;
    // notes come into view at the track's far end (they take no fog), cut there rather than popping up
    this.farClip.constant = c.sudden > 0 ? -suddenZ : L;
    this.clipFarWorldZ = c.sudden > 0 ? suddenZ : -L;
    this.clipNearWorldZ = c.hidden > 0 ? hiddenZ : 1e4;
    // Missed notes run on past the judgement line (under LIFT, under its cover) as far as the deck,
    // which hides them: cut where it starts (under LIFT, where LIFT's cover starts: see layoutDeck)
    this.hiddenCut = c.hidden > 0 ? hiddenZ : null;

    this.span(this.suddenCover, -L - 0.5, suddenZ, c.sudden > 0);
    this.span(this.suddenEdge, suddenZ - 0.06, suddenZ + 0.06, c.sudden > 0);
    this.span(this.hiddenCover, hiddenZ, this.judgeZ, c.hidden > 0);
    this.span(this.hiddenEdge, hiddenZ - 0.06, hiddenZ + 0.06, c.hidden > 0);
    // a chart's zoom and roll turn about the (lifted) judge line
    this.frame = null;
    if (this.appliedFx.roll !== 0 || this.appliedFx.fovScale !== 1 || this.appliedFx.pitch !== 0 || this.appliedFx.shiftX !== 0 || this.appliedFx.shiftY !== 0) this.frameView();
    this.layoutDeck();
  }

  resize(cssWidth: number, cssHeight: number): void {
    this.cssWidth = Math.max(1, cssWidth);
    this.cssHeight = Math.max(1, cssHeight);
    this.trail.note(`resize ${Math.round(cssWidth)}x${Math.round(cssHeight)}`);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(this.cssWidth, this.cssHeight, false);
    this.post.resize(this.cssWidth, this.cssHeight, dpr);
    this.syncPostTelemetry();
    this.layOwnCanvas();
    this.aspect = this.cssWidth / this.cssHeight;
    this.camera.aspect = this.aspect;
    this.frame = null;
    this.frameView();
    this.paintFloor();
    this.layoutDeck();
  }

  /**
   * Moves the view up or down, the perspective unchanged, until the (unlifted) judge line sits at
   * JUDGE_LINE_Y of the height, leaving the gear room under it; the chart's zoom and roll turn
   * about the judge line (see frameCamera). The framing without them is kept until the camera, the
   * screen or LIFT changes, so a zoom pulse only moves the view from it.
   */
  private frameView(): void {
    // the plane camera's roll moves it as well as turning it (see frameCamera)
    this.camera.position.copy(this.basePosition);
    this.camera.quaternion.copy(this.baseQuaternion);
    this.camera.updateMatrixWorld();
    if (!this.frame) this.frame = this.unzoomedFrame();
    const { fovScale, roll, pitch, shiftX, shiftY } = this.appliedFx;
    frameCamera(this.camera, this.baseFov, fovScale, roll, this.cssWidth, this.cssHeight, this.judgeZ, this.frame, pitch, shiftX * this.cssHeight, shiftY * this.cssHeight);
  }

  /**
   * The view's framing without the chart's zoom and roll. A preview (`fitWidth`) first sets the
   * field of view that makes the judge line span that share of the width with the whole track above it.
   */
  private unzoomedFrame(): CameraFrame {
    if (this.fitWidth !== null) this.baseFov = fitFov(this.camera, this.geometry, this.fitWidth, this.pose.lineY);
    return baseFrame(this.camera, this.baseFov, this.judgeZ, this.pose.lineY);
  }

  /**
   * Where the far end of the track (the middle of its end) stands on the screen in the preset's own
   * framing, with no chart's zoom, roll or dive and no entrance move: shares of the width and height
   * (0 left / top). Read only: the play's start card sends its jacket there.
   */
  trackEndOnScreen(): { x: number; y: number } {
    const camera = poseCamera(this.pose, this.aspect);
    camera.position.copy(this.basePosition);
    camera.quaternion.copy(this.baseQuaternion);
    camera.updateMatrixWorld();
    const frame = baseFrame(camera, this.baseFov, this.judgeZ, this.pose.lineY);
    frameCamera(camera, this.baseFov, 1, 0, this.cssWidth, this.cssHeight, this.judgeZ, frame);
    const end = new THREE.Vector3(0, 0, -this.geometry.length).project(camera);
    return { x: (end.x + 1) / 2, y: (1 - end.y) / 2 };
  }

  /**
   * Where the far end of the track stands on the screen as the camera has it now (the frame last framed: a
   * chart's zoom, roll and dive, a shake, the way in of a start): shares of the width and height (0 left / top).
   * One object, filled in again each call: what is drawn round the track's far end (the stage's backdrop) asks
   * each frame.
   */
  trackEndNow(): { x: number; y: number } {
    this.camera.updateMatrixWorld();
    const end = frameLine.set(0, 0, -this.geometry.length).project(this.camera);
    this.endNow.x = (end.x + 1) / 2;
    this.endNow.y = (1 - end.y) / 2;
    return this.endNow;
  }
  private readonly endNow = { x: 0.5, y: 0 };

  /** Changes whenever the HUD lying on the track has to move (see hudPlane). */
  get hudVersion(): number {
    return this.planeVersion;
  }

  /**
   * The track plane as the camera shows it now (its tilt and zoom included), for the HUD on it. While the camera
   * moves it is asked for twice a frame (the figures by the gear as the frame is drawn, then the HUD): worked out
   * once for the frame and the view it was asked in (renders, planeVersion).
   */
  hudPlane(): HudPlane {
    if (this.planeMemo && this.planeMemoFrame === this.renders && this.planeMemoVersion === this.planeVersion) return this.planeMemo;
    this.camera.updateMatrixWorld();
    this.planeMemo = this.planeAs(this.camera);
    this.planeMemoFrame = this.renders;
    this.planeMemoVersion = this.planeVersion;
    return this.planeMemo;
  }

  /**
   * The track plane as the camera would show it in the chart's pose `fx`, whatever its tilt and zoom
   * are now: for what the HUD keeps clear of all through the play (see CameraFx.peak).
   */
  hudPlaneAt(fx: CameraPoseFx): HudPlane {
    if (!this.frame) this.frameView();
    const camera = poseCamera(this.pose, this.aspect);
    frameCamera(camera, this.baseFov, fx.fovScale, fx.roll, this.cssWidth, this.cssHeight, this.judgeZ, this.frame!, fx.pitch ?? 0, (fx.shiftX ?? 0) * this.cssHeight, (fx.shiftY ?? 0) * this.cssHeight);
    return this.planeAs(camera);
  }

  /** How wide the track's borders are (plane px): the gear's frame as wide as it is. */
  private get railPx(): number {
    return this.borderLook.width;
  }

  /** Whether the gear's deck is laid with its panel (the painting of its lower part: deckArt.DECK_PANELS), its picture loaded. */
  private get panelled(): boolean {
    return Boolean(gearArtOf(this.style.deck, this.images).panel);
  }

  /** The deck's readout windows on the HUD's plane (see HudPlane.deck). */
  private deckWindows(): HudPlane['deck'] {
    const r = this.readouts;
    if (!r) return null;
    const left = -this.geometry.width / 2 / PX;
    const top = (this.deckTopZ - this.judgeZ) / PX;
    const move = (b: { x: number; y: number; w: number; h: number }) => ({ x: left + b.x, y: top + b.y, w: b.w, h: b.h });
    return { speed: move(r.speed), score: move(r.score), panel: this.panelled };
  }

  private planeAs(camera: TrackCamera): HudPlane {
    const { width, length } = this.geometry;
    const railOuter = this.railPx * PX;
    // the gear's frame stands up: seen from the camera its top reaches further out over the plane
    // than its foot (a camera from far straight on, the plane one, sees no more of it)
    const lift = this.wallLift;
    const eye = camera instanceof THREE.PerspectiveCamera ? camera.position.y : 0;
    const lean = lift > 0 && eye > lift ? ((width / 2 + railOuter) * lift) / (eye - lift) : 0;
    return {
      h: planeHomography(camera, this.cssWidth, this.cssHeight, this.judgeZ),
      halfWidth: width / 2 / PX,
      sideOut: (railOuter + lean) / PX,
      far: (-length - this.judgeZ) / PX,
      deck: this.deckWindows(),
      like: this.likeDefault(),
    };
  }

  /** See HudPlane.like. */
  private likeDefault(): (up: number) => number {
    return likeCamera(cameraPose(HUD_CAMERA), this.pose, this.baseFov, this.aspect, this.judgeZ, this.geometry.length);
  }

  /** Forget per-run state before replaying a chart. */
  reset(): void {
    this.firstLive = 0;
    this.beamLevels.fill(0);
    this.mask.begin();
    for (const h of this.hits) h.mesh.visible = false;
    for (const f of this.flashes) f.mesh.visible = false;
    for (const f of this.lineFlashes) if (f) f.mesh.visible = false;
    this.keyMarks.forEach(({ mesh }) => { mesh.visible = false; });
    this.hitVfx.reset();
    this.holdVfx.reset();
    this.judgeRipple.reset();
    this.cyberStage.reset();
    this.fxRibbon.reset();
    this.cinematicFx.reset();
    this.backdropPass?.resetChoreography();
  }

  /** Fires a Phase 5 outer-arena 3D combo milestone light burst (50/100/200/500/1000+). */
  triggerComboMilestone(milestone: number, perfNow = performance.now()): boolean {
    return this.cinematicFx.triggerMilestone(milestone, perfNow);
  }

  /** Fires a Phase 5 3D hollow FEVER activation shockwave for multiplier x2..x5. */
  triggerFeverShock(multiplier: number, perfNow = performance.now()): boolean {
    return this.cinematicFx.triggerFeverShock(feverTierOf(true, multiplier), perfNow);
  }

  /** Telemetry snapshot of Phase 5 3D cinematics (for verification/tests). */
  get cinematicStats(): CinematicFxStats {
    return this.cinematicFx.stats;
  }

  /** Telemetry snapshot of Phase 4 3D side FX energy ribbons & plasma arcs (for verification/tests). */
  get fxVisualStats(): FxVisualStats {
    return this.fxRibbon.stats;
  }

  /** Telemetry snapshot of Phase 3 outer-track 3D cyber arena & 3D warp beams (for verification/tests). */
  get cyberStageStats(): CyberStageStats {
    return this.cyberStage.stats;
  }

  /** Telemetry snapshot of Phase 2 volumetric VFX & GPU Instanced spark pools (for verification/tests). */
  get vfxStats(): {
    emittedSparks: number;
    activeSparks: boolean;
    activeShockwaves: number;
    activePillars: number;
    activeFlares: number;
    rippleCount: number;
    activeRipples: boolean;
    lastGrade: HitGrade | '';
    lastInstrument: InstrumentVoice;
    lastChordCount: number;
  } {
    return {
      emittedSparks: this.hitVfx.sparks.emittedCount,
      activeSparks: this.hitVfx.sparks.hasActive,
      activeShockwaves: this.hitVfx.activeShockwaves,
      activePillars: this.hitVfx.activePillars,
      activeFlares: this.hitVfx.activeFlares,
      rippleCount: this.judgeRipple.count,
      activeRipples: this.judgeRipple.hasActive,
      lastGrade: this.hitVfx.lastGrade,
      lastInstrument: this.hitVfx.lastInstrument,
      lastChordCount: this.hitVfx.lastChordCount,
    };
  }

  /** Telemetry snapshot of Phase 7C 3D Hold Vortex & Helical Energy Column (for verification/tests). */
  get holdVfxStats(): HoldVfxStats {
    return this.holdVfx.stats;
  }

  /** A key pressed: its beam and the wave it sends up the rails. */
  keyPress(lane: number, perfNow: number): void {
    const g = this.geometry.lanes[lane];
    if (!g || !this.geometry.width) return;
    // Session events also catch a complete tap between two rendered frames.
    this.beamLevels[lane] = (this.reducedFlash ? 0.3 : 0.56) * (g.over ? SIDE_BEAM : 1);
    this.cyberStage.triggerRailKeyPulse(g.x / (this.geometry.width * 0.5), 0.68, perfNow, lane);
  }

  /**
   * A hit on the judge line of a lane, differentiated by judgement `grade` and chords. `color`: the judgement's, which
   * a hit short of the best one shines in; the best shines in its lane's (laneLight).
   */
  hitEffect(
    lane: number,
    color: number,
    perfNow: number,
    grade: HitGrade = 'max100',
    pressed = false,
    instrument: InstrumentVoice = 'default',
  ): void {
    if (this.hit === 'none') return;
    const laneGeo = this.geometry.lanes[lane];
    if (!laneGeo) return this.strayNote(lane);
    this.trail.tally('hits', perfNow);

    const light = grade === 'max100' ? this.laneLights[lane] : color;
    const lowQ = !this.post.active;
    const vfx = this.hitVfx.trigger(lane, laneGeo.x, laneGeo.width, this.geometry.width, this.judgeZ, light, grade, perfNow, lowQ, instrument);
    if (vfx.instrument !== this.lastPostData.lastInstrument) {
      this.lastPostData.lastInstrument = vfx.instrument;
      this.pageCanvas.dataset.lastInstrument = vfx.instrument;
    }
    const originU = laneGeo.x / this.geometry.width + 0.5;
    this.judgeRipple.trigger(originU, vfx.tint, vfx.rippleStrength, grade === 'miss', perfNow);
    if (pressed && grade !== 'miss') {
      const sideBias = this.geometry.width > 0 ? laneGeo.x / (this.geometry.width * 0.5) : 0;
      const railStrength = grade === 'max100' ? 1.0 : grade === 'max90' ? 0.82 : 0.58;
      this.cyberStage.triggerRailKeyPulse(sideBias, railStrength, perfNow, lane, true, vfx.instrument, vfx.chordCount);
    }

    if (grade === 'miss') return;
    const heat = GRADE_VFX_PROFILES[grade].heat;
    if (grade === 'good') {
      this.burst(lane, light, perfNow, this.flipbook ? 0.72 : 0.64, this.flipbook ? 0.58 : 0.44, false, heat);
      this.shareChord(vfx.chordCount, perfNow);
      return;
    }
    const isMax100 = grade === 'max100';
    // a side lane laid over the keys: the band of light across its half, and a burst as wide as the half in the middle of it
    if (laneGeo.over) this.sideFlash(lane, light, perfNow);
    else this.lineFlash(lane, light, perfNow, heat);
    // Preserve custom skin flipbooks at full native strength; keep default procedural sheet lean so 3D VFX rings stay crisp
    const size = this.flipbook ? (isMax100 ? 1 : 0.88) : isMax100 ? 0.82 : 0.72;
    const gain = this.flipbook ? (isMax100 ? 1 : 0.74) : isMax100 ? 0.62 : 0.46;
    this.burst(lane, light, perfNow, size, gain, true, heat);
    this.shareChord(vfx.chordCount, perfNow);
  }

  /** The effects of the `count` lanes struck now, the first of them too, each at its share of a single hit's light. */
  private shareChord(count: number, perfNow: number): void {
    if (count < 2) return;
    const share = chordShare(count);
    for (const quads of [this.hits, this.lineFlashes, this.flashes]) {
      for (const q of quads) if (q?.mesh.visible && perfNow - q.start <= CHORD_WINDOW_MS) q.share = share;
    }
  }

  /** Distinct crimson error shatter & localized glitch ripple when a note is missed/broken. */
  missEffect(lane: number, perfNow: number): void {
    this.hitEffect(lane, MISS_COLOR, perfNow, 'miss');
    this.keyMark(lane, perfNow, true);
  }

  releaseEffect(lane: number, perfNow: number): void {
    this.keyMark(lane, perfNow, false);
    if (this.hit !== 'none') {
      this.holdVfx.triggerRelease(lane, perfNow);
      const g = this.geometry.lanes[lane];
      if (g && this.geometry.width > 0) this.cyberStage.triggerRailRelease(g.x / (this.geometry.width * 0.5));
    }
  }

  /** A lane-local error survives a simultaneous MAX on another key. Releases close toward the key centre. */
  private keyMark(lane: number, at: number, miss: boolean): void {
    if (this.hit === 'none' || !this.geometry.lanes[lane]) return;
    let mark = this.keyMarks[lane];
    if (!mark) {
      const material = new THREE.MeshBasicMaterial({ transparent: true, depthTest: false, depthWrite: false, fog: false });
      const mesh = new THREE.Mesh(this.flatGeometry, material);
      mesh.renderOrder = 18;
      this.scene.add(mesh);
      mark = this.keyMarks[lane] = { mesh, at, miss };
    }
    if (!miss && mark.miss && mark.mesh.visible && at - mark.at < 160) return;
    mark.at = at;
    mark.miss = miss;
    mark.mesh.visible = true;
    mark.mesh.material.color.setHex(miss ? 0xff4366 : this.laneColors[lane]);
  }

  /**
   * A tick of a held long note's combo: its glow kicks up (drawHolds) and, no more often than
   * TICK_GAP_MS, a smaller, fainter burst + ember sparks play on it (none under 번쩍임 줄이기).
   */
  holdTick(lane: number, perfNow: number): void {
    if (this.hit === 'none' || this.stillMotion || lane < 0 || lane >= this.tickAt.length) return;
    this.tickAt[lane] = perfNow;
    if (this.reducedFlash || perfNow - this.tickBurstAt[lane] < TICK_GAP_MS) return;
    this.tickBurstAt[lane] = perfNow;
    const laneGeo = this.geometry.lanes[lane];
    if (laneGeo) {
      this.hitVfx.triggerHoldTick(laneGeo.x, laneGeo.width, this.judgeZ, this.laneLights[lane], perfNow, !this.post.active);
      this.holdVfx.triggerTick(lane, perfNow);
    }
    this.burst(lane, this.laneLights[lane], perfNow, TICK_SIZE, TICK_GAIN, false, HOLD_HOT);
  }

  /** The colour of each lane's light (laneLight): the lane's, or on hits in colours of their own (MediaTexture.plain) the hits'. */
  private lightsOf(colors: readonly number[]): number[] {
    const hit = this.flipbook ? this.art.hitBurst?.spec : undefined;
    return colors.map((own) => laneLight(hit?.plain ? hit.tone ?? 0xffffff : own));
  }

  /**
   * An effect's colour: the light's it is given; on a code sheet in colours of its own (EffectSheet.plain), white
   * tinged with it, so the sheet's colours show; on a flipbook in colours of its own (MediaTexture.plain: the skins'
   * hits), white, the flipbook's colours as they are.
   */
  private tinge({ material, light }: EffectQuad, color: number): void {
    material.color.copy(light.setHex(color));
    const image = material.map?.image;
    if (this.hitSheet?.plain && image === this.hitSheet.texture.image) material.color.lerp(WHITE, PLAIN_WHITE);
    else if (HIT_SLOTS.some((slot) => this.art[slot]?.spec.plain && this.art[slot]?.texture.image === image)) material.color.copy(WHITE);
  }

  /** A burst on the judge line of a lane, `size` and `gain` shares of a hit's (in the middle of a side lane's half). */
  private burst(lane: number, color: number, perfNow: number, size: number, gain: number, punch: boolean, heat: number): void {
    // one of the quads made with the renderer (primeHits): a free one, else the one that began first.
    // None is made here: a quad's copy of the sheet marks the sheet changed, and the whole of it
    // (1536 px a side) went to the graphics card again for every quad a denser passage called for
    let h = this.hits.find((x) => !x.mesh.visible);
    if (!h) h = this.hits.reduce<EffectQuad | undefined>((first, x) => (!first || x.start < first.start ? x : first), undefined);
    if (!h) return;
    this.tinge(h, color);
    h.start = perfNow;
    h.lane = lane;
    h.size = size;
    h.gain = gain;
    h.share = 1;
    h.heat = heat;
    h.punch = punch && !this.reducedFlash;
    h.mesh.visible = true;
    this.drawHit(h, perfNow);
  }

  /**
   * The parts of a frame, drawn one after the other. Each on its own: one that throws is told (frameWatch.ts:
   * a page-error line in the desktop app's log, once, then counted) and the others are drawn all the same,
   * so that a part gone wrong does not hold the whole track still while the song goes on. How long each
   * worked is kept for the line of a stall that follows the frame ("slow=track:draw=805": notePart).
   */
  private readonly steps: readonly (readonly [string, (frame: TrackFrame, perfNow: number, dt: number) => void])[] = [
    [
      'deck',
      () => {
        if (this.deckPending && (!this.deckPictured || ++this.deckWait >= DECK_SETTLE_FRAMES)) this.paintDeckPicture(this.deckPending);
      },
    ],
    [
      'notes',
      (frame, perfNow) => {
        this.gone = frame.stage && frame.stage.crack > 0 ? frame.stage.drop : null;
        updateNoteShaderUniforms(
          this.noteFxUniforms,
          perfNow,
          frame.post?.audio?.bass ?? 0,
          frame.fever.active ? Math.min(1, 0.35 + frame.fever.multiplier * 0.14) : 0,
          this.judgeZ,
          this.geometry.length,
          this.stillMotion,
          this.reducedFlash,
          frame.post ? frame.post.moving : true,
        );
        this.drawNotes(frame);
      },
    ],
    ['flows', (frame) => this.drawFlows(frame)],
    ['bars', (frame) => this.drawBars(frame)],
    ['beams', (frame, perfNow, dt) => this.drawBeams(frame, perfNow, dt)],
    ['keys', (frame, _perfNow, dt) => this.drawPressKeys(frame, dt)],
    [
      'holds',
      (frame, perfNow) => {
        this.drawHolds(frame, perfNow);
        const feverLvl = frame.fever.active ? Math.min(1, Math.max(0.25, (frame.fever.multiplier - 1) * 0.25)) : 0;
        this.holdVfx.update(
          (l) => frame.heldNote(l) !== null,
          this.judgeZ,
          this.stretch,
          perfNow,
          frame.post ? frame.post.moving : true,
          this.post.active,
          this.post.profile.emissiveScale,
          feverLvl,
          this.mask,
        );
      },
    ],
    [
      'hits',
      (_frame, perfNow) => {
        this.drawHits(perfNow);
        this.hitVfx.update(perfNow, this.aspect, this.stretch, this.camera, this.post.active, this.post.profile.emissiveScale, this.mask);
        const rippleDepth = (judgeOf(this.style.deck).height + 36) * PX * this.judgeFit;
        this.judgeRipple.update(
          perfNow,
          this.geometry.width,
          rippleDepth,
          this.judgeZ,
          LINE_Y,
          this.judgeGroup.visible,
          this.judgeGroup.scale.x,
          this.post.active,
          this.post.profile.emissiveScale,
        );
      },
    ],
    ['fever', (frame) => this.drawFever(frame)],
    [
      'lights',
      (frame) => {
        const clock = beatClock(frame.timeMs, frame.barTimes, frame.fever.active, this.clockAt);
        const r = this.gearReactiveAt;
        r.bass = frame.post?.audio?.bass ?? 0;
        r.onset = frame.post?.audio?.onset ?? 0;
        r.feverLevel = frame.fever.active ? Math.min(1, Math.max(0.25, (frame.fever.multiplier - 1) * 0.25)) : 0;
        r.still = this.stillMotion;
        r.moving = frame.post?.moving ?? false;
        this.gearLights.update(clock, r);
        this.sweepBorders(clock);
        this.shimmerJudge(clock, r.moving ? r.bass : 0);
      },
    ],
    ['stage', (frame) => this.drawStage(frame.stage)],
    ['camera', (frame) => this.applyCameraFx(frame.camera)],
    [
      'draw',
      (frame, perfNow) => {
        // what stands by the gear: figures behind it (drawn first), stickers over its near corners (drawn last)
        const staged = this.standees.length > 0;
        const over = staged && STAGES[this.style.deck]?.kind === 'stickers';
        if (staged && this.stagePlaced !== this.planeVersion) this.placeStandees();

        const postState = frame.post?.state ?? null;
        const stageArena = frame.post?.stageArena ?? (postState !== null);
        const stageFxEnabled = frame.post?.stageFxEnabled ?? true;
        const stageSpeed = frame.post?.stageSpeed ?? 1.0;
        const noteDensity = frame.post?.noteDensity ?? -1;
        const moving = frame.post?.moving ?? false;
        const beatPhase = ((this.clockAt.beat % 1) + 1) % 1;
        const beatPulse = frame.post?.beatPulse ?? (moving ? Math.exp(-beatPhase * 4.5) : 0);
        const hasBackdrop = this.backdropPass !== null && this.post.active && postState !== null && stageArena;
        const flash = postState?.flash ?? 0;
        this.floorMaterial.blendAlpha = clearShare(FLOOR_CLEAR, flash);
        (this.deck.material as THREE.MeshBasicMaterial).blendAlpha = clearShare(DECK_CLEAR, flash);
        const feverTier = feverTierOf(frame.fever.active, frame.fever.multiplier);

        let holdLeft = 0;
        let holdRight = 0;
        for (const g of this.geometry.lanes) {
          if (frame.heldNote(g.index) !== null) {
            if (g.x <= 0.001) holdLeft = 1;
            if (g.x >= -0.001) holdRight = 1;
          }
        }
        const materialIdx = frame.post?.materialIndex ?? this.backdropPass?.materialIndex ?? 6;
        const matName = this.backdropPass?.materialName ?? String(materialIdx);
        if (matName !== this.lastPostData.stageMaterial) {
          this.lastPostData.stageMaterial = matName;
          this.pageCanvas.dataset.stageMaterial = matName;
        }
        const fxVisual = frame.post?.fx ?? null;
        this.fxRibbon.update(fxVisual, perfNow, this.post.active, this.post.profile.emissiveScale, this.post.profile.quality);
        const fxs = this.fxRibbon.stats;
        const fxTag = fxs.active ? `${fxs.leftKind}:${fxs.rightKind}` : '';
        if (fxTag !== this.lastPostData.fxVisual) {
          this.lastPostData.fxVisual = fxTag;
          this.pageCanvas.dataset.fxVisual = fxTag;
        }

        this.cyberStage.update(
          postState,
          frame.post?.audio ?? null,
          frame.post?.directive ?? null,
          perfNow,
          moving,
          this.post.active,
          this.post.profile.emissiveScale,
          this.post.profile.quality,
          feverTier,
          stageArena,
          stageSpeed,
          noteDensity,
          beatPulse,
          materialIdx,
          [holdLeft, holdRight],
          [fxs.leftEnergy, fxs.rightEnergy],
        );
        const cs = this.cyberStage.stats;
        const csState = cs.active ? 'on' : 'off';
        const csWarp = cs.warpIntensity.toFixed(2);
        if (csState !== this.lastPostData.cyberStage) {
          this.lastPostData.cyberStage = csState;
          this.pageCanvas.dataset.cyberStage = csState;
        }
        if (cs.active && cs.architecture !== this.lastPostData.stageArch) {
          this.lastPostData.stageArch = cs.architecture;
          this.pageCanvas.dataset.stageArch = cs.architecture;
        }
        if (csWarp !== this.lastPostData.stageWarp) {
          this.lastPostData.stageWarp = csWarp;
          this.pageCanvas.dataset.stageWarp = csWarp;
        }
        const ftStr = feverTier > 0 ? String(Math.max(2, Math.min(5, frame.fever.multiplier))) : '0';
        if (ftStr !== this.lastPostData.feverTier) {
          this.lastPostData.feverTier = ftStr;
          this.pageCanvas.dataset.feverTier = ftStr;
        }

        this.cinematicFx.update(
          perfNow,
          feverTier,
          frame.stage,
          frame.ending,
          this.post.active,
          this.post.profile.emissiveScale,
          this.post.profile.quality,
          stageFxEnabled,
        );
        const cin = this.cinematicFx.stats;
        const cinTag = !cin.active
          ? ''
          : cin.shatterActive
            ? 'crash'
            : cin.endingKind !== 'none'
              ? `end:${cin.endingKind}`
              : cin.feverShockActive
                ? `fever:x${Math.max(2, frame.fever.multiplier)}`
                : cin.milestoneActive
                  ? `milestone:t${cin.milestoneTier}`
                  : cin.introActive
                    ? 'intro'
                    : cin.feverTier > 0
                      ? `aura:x${Math.max(2, frame.fever.multiplier)}`
                      : '';
        if (cinTag !== this.lastPostData.cinematic) {
          this.lastPostData.cinematic = cinTag;
          this.pageCanvas.dataset.cinematic = cinTag;
        }

        if (this.post.active) {
          const end = this.trackEndNow();
          const cx = Math.min(2.5, Math.max(-1.5, end.x));
          const cy = 1 - Math.min(2.5, Math.max(-1.5, end.y));
          const p = this.postParams;
          p.stage = postState;
          p.washColor = frame.post?.washColor ?? this.defaultWash;
          p.centerX = cx;
          p.centerY = cy;
          p.reducedFlash = this.reducedFlash;
          p.still = this.stillMotion;
          p.cssHeight = this.cssHeight;
          p.perfNow = perfNow;
          p.moving = frame.post?.moving ?? false;
          p.fx = fxVisual;

          // Step 1: Render integrated HDR backdrop (with backdrop-only shockwave & FX tape-stop flow) into capped backdropTarget
          let drewBackdrop = false;
          if (hasBackdrop && this.backdropPass && postState && this.post.beginBackdrop(this.renderer)) {
            this.backdropPass.setCenter(end.x, end.y);
            this.backdropPass.render(
              this.renderer,
              postState,
              this.aspect,
              perfNow,
              p.moving,
              this.post.profile.emissiveScale,
              fxVisual?.tapeStop ?? 0,
              stageSpeed,
              frame.post?.directive?.visualProfile,
            );
            drewBackdrop = true;
          }

          // Step 2: Present bloomed HDR backdrop behind the 3D track, or clear transparent over DOM BGA/jacket
          if (drewBackdrop) {
            this.post.presentBackdrop(this.renderer, p);
          } else {
            this.renderer.setRenderTarget(null);
            this.renderer.setClearColor(0x000000, 0);
            this.renderer.clear();
          }

          // Step 3: Draw standees & 3D track/notes/gears DIRECTLY to screen (exact 1:1 native sRGB blending & MSAA)
          if (staged && !over) this.renderer.render(this.stageScene, this.stageCamera);
          this.renderer.render(this.scene, this.camera);
          if (over) this.renderer.render(this.stageScene, this.stageCamera);

          // Step 4..6: Render dedicated 3D bloomScene (light emitters only) -> Dual-Kawase -> Additive overlay
          if (this.post.beginBloom(this.renderer)) {
            this.populateBloomScene();
            this.renderer.render(this.bloomScene, this.camera);
            this.post.finishBloom(this.renderer, p);
          }

          // Write telemetry attributes only when values change (zero redundant DOM writes)
          const chromaStr = String(this.post.lastChromaPx);
          const invertStr = this.post.lastInvert ? '1' : '0';
          const flashStr = (postState?.flash ?? 0).toFixed(3);
          const bpStr = this.post.backdropResolution;
          if (chromaStr !== this.lastPostData.chroma) {
            this.lastPostData.chroma = chromaStr;
            this.pageCanvas.dataset.postChroma = chromaStr;
          }
          if (invertStr !== this.lastPostData.invert) {
            this.lastPostData.invert = invertStr;
            this.pageCanvas.dataset.postInvert = invertStr;
          }
          if (flashStr !== this.lastPostData.flash) {
            this.lastPostData.flash = flashStr;
            this.pageCanvas.dataset.stageFlash = flashStr;
          }
          if (bpStr !== this.lastPostData.backdropPx) {
            this.lastPostData.backdropPx = bpStr;
            if (bpStr) this.pageCanvas.dataset.backdropPx = bpStr;
          }
        } else {
          this.renderer.setRenderTarget(null);
          this.renderer.setClearColor(0x000000, 0);
          this.renderer.clear();
          if (staged && !over) this.renderer.render(this.stageScene, this.stageCamera);
          this.renderer.render(this.scene, this.camera);
          if (over) this.renderer.render(this.stageScene, this.stageCamera);
        }
      },
    ],
    [
      'after',
      (frame, perfNow) => {
        if (this.staleMaterials.length > 0) {
          this.trail.note(`materials:dispose ${this.staleMaterials.length}`, perfNow);
          for (const m of this.staleMaterials) m.dispose();
          this.staleMaterials.length = 0;
        }
        this.trace(frame, perfNow);
        if (perfNow - this.toldAt >= TELL_EVERY_MS) this.tell(frame, perfNow);
        if (this.recoveredFrom !== null) this.tellRecovered(frame, perfNow);
      },
    ],
  ];

  /** The parts' names as they are told ("track:notes"). */
  private readonly stepNames = this.steps.map(([name]) => `track:${name}`);

  render(frame: TrackFrame, perfNow: number): void {
    this.renders++;
    this.trail.frame(perfNow);
    this.renderer.info.reset();
    const first = this.lastFrameMs === 0;
    const dt = this.lastFrameMs > 0 ? Math.min(100, perfNow - this.lastFrameMs) : 16;
    this.lastFrameMs = perfNow;
    this.drawnMs = frame.timeMs;
    if (first && !this.warmed) {
      const from = performance.now();
      try {
        this.warm();
      } catch (error) {
        reportError('track:warm', error);
      }
      notePart('track:warm', performance.now() - from);
    }
    for (let i = 0; i < this.steps.length; i++) {
      const from = performance.now();
      try {
        this.steps[i][1](frame, perfNow, dt);
      } catch (error) {
        reportError(this.stepNames[i], error);
      }
      notePart(this.stepNames[i], performance.now() - from);
    }
  }

  /**
   * A frame of the play has run to its end (the play's own word, after everything it does in a frame): its
   * timestamp, the play's state, and when the play began to work on it (the page's clock). The frames are
   * watched from here for the desktop app's log (frameWatch.ts): a stall is told once they go on, and the app
   * is sent a pulse while they come. The gear shown in the settings and the editor's track are not plays:
   * nothing calls this for them, and nothing is watched.
   */
  frameDone(perfNow: number, state: PlayPhase, startedAt?: number): void {
    this.watch.done(perfNow, state, this.drawnMs, this.aboutStall, startedAt);
  }

  /** What is told with a stall of what the page keeps on the play's canvas: the skin, the stage of the play, what the renderer holds. */
  private readonly aboutStall = (): Record<string, string> => {
    const { style, stage, gfx } = this.pageCanvas.dataset;
    return { ...(style ? { style } : {}), ...(stage ? { stage } : {}), ...(gfx ? { gfx } : {}) };
  };

  /**
   * The track is drawn on its own canvas after a loss: how long it was gone, for the log and the trail. Told
   * at the second frame: the first is then on the screen (its drawing is only asked for when it is drawn).
   */
  private tellRecovered(frame: TrackFrame, perfNow: number): void {
    const from = this.recoveredFrom;
    if (!from || ++from.frames < 2) return;
    const gone = Math.round(perfNow - from.since);
    this.recoveredFrom = null;
    this.tell(frame, perfNow);
    this.pageCanvas.dataset.recoveredMs = String(gone);
    // (of that time: until a new context could be had, and the handing of every picture and program to it)
    this.pageCanvas.dataset.recovered = `context=${from.context} warm=${from.warm}`;
    this.trail.note(`recovered ${gone}ms`);
    this.tellOwnCanvas();
    this.ownCanvas?.dispatchEvent(new CustomEvent(TRACK_RECOVERED, { bubbles: true }));
  }

  /** The track's own canvas is told what the page's is (its data- attributes, for the log), but not that it was left. */
  private tellOwnCanvas(): void {
    if (!this.ownCanvas) return;
    const { retired: _retired, ...data } = { ...this.pageCanvas.dataset };
    Object.assign(this.ownCanvas.dataset, data);
  }

  /**
   * Notes on the trail what is other in this frame than in the last (trail.ts): the FEVER, the stage's show, a
   * chart's camera move, what the renderer holds (a picture handed to the card, a program built), how much it
   * drew, the canvas's size. A dozen comparisons a frame, nothing drawn; told only if the graphics are lost.
   */
  private trace(frame: TrackFrame, perfNow: number): void {
    const t = this.trail;
    const { memory, render, programs } = this.renderer.info;
    const canvas = this.renderer.domElement;
    t.watch('fever', frame.fever.active ? `x${frame.fever.multiplier}` : 'off', perfNow);
    t.watch('stage', !frame.stage ? 'play' : frame.stage.crack > 0 ? 'fail' : 'show', perfNow);
    const fx = this.appliedFx;
    const moved = fx.roll !== 0 || fx.fovScale !== 1 || fx.pitch !== 0;
    t.watch('cam', moved ? 'moved' : 'rest', perfNow);
    if (moved) t.sample('cam', `roll=${fx.roll.toFixed(2)} fov=${fx.fovScale.toFixed(2)} pitch=${fx.pitch.toFixed(2)}`, CAMERA_TOLD_MS, perfNow);
    t.watch('tex', memory.textures, perfNow);
    t.watch('geo', memory.geometries, perfNow);
    t.watch('prog', programs?.length ?? 0, perfNow);
    t.level('calls', render.calls, perfNow);
    t.watch('px', `${canvas.width}x${canvas.height}`, perfNow);
  }

  /**
   * The canvas lost its WebGL context (the graphics process went, or the driver took the context away): what
   * the track did in the seconds before is put on the canvas, where the desktop app reads it for its log
   * (desktop/preload.js reads the canvas's data- attributes a moment after the loss).
   */
  private readonly onContextLost = (event: Event): void => {
    const lost = event.target as HTMLCanvasElement;
    // (a canvas the track has left: the browser's doings with it are no loss of the track's)
    if (lost !== this.renderer.domElement) return;
    const now = performance.now();
    const heap = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize;
    const data = this.pageCanvas.dataset;
    data.trailFrames = [this.trail.frames(now), heap ? `heapMB=${Math.round(heap / 1048576)}` : '', `page=${document.visibilityState}`, `focus=${document.hasFocus() ? 1 : 0}`].filter(Boolean).join(' ');
    data.trailEvents = this.trail.told(now);
    // (the log reads the canvas that lost its context: the track's own is told what the page's is)
    if (lost !== this.pageCanvas) this.tellOwnCanvas();
    this.trail.note('context:lost', now);
    this.recover(now);
  };

  private readonly onContextRestored = (): void => this.trail.note('context:restored');

  /** A renderer on `canvas` (with `context` when the canvas has one already), set up as the track draws. */
  private makeRenderer(canvas: HTMLCanvasElement, context?: WebGL2RenderingContext): THREE.WebGLRenderer {
    const renderer = new THREE.WebGLRenderer({ canvas, context, antialias: true, alpha: true, powerPreference: 'high-performance' });
    // (a frame's draw calls are counted over all of its scenes: tell, trace)
    renderer.info.autoReset = false;
    renderer.setClearColor(0x000000, 0);
    renderer.localClippingEnabled = true;
    // the stage's figures are drawn first and the track over them (draw)
    renderer.autoClear = false;
    canvas.addEventListener('webglcontextlost', this.onContextLost);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored);
    return renderer;
  }

  /**
   * The canvas the track is drawn on lost its WebGL context (the graphics process went). The browser gives a
   * lost canvas a context back no sooner than a second later, a wait of its own that nothing shortens, and only
   * then is the track handed to the card again: the gear is gone for all of that. A canvas that never had a
   * context gets one as soon as the graphics process is up again, a tenth of a second or two. So a canvas of
   * the track's own is tried for one every few frames; once it has one it is laid over the page's canvas and
   * the track is drawn on it from then on (adopt). Should the browser be first, or none be had in a few
   * seconds, the lost canvas's own restore brings the track back as before.
   */
  private recover(since: number): void {
    if (this.recoverTimer !== null) window.clearTimeout(this.recoverTimer);
    const lostRenderer = this.renderer;
    const attempt = (): void => {
      this.recoverTimer = null;
      if (this.disposed || this.renderer !== lostRenderer) return;
      const now = performance.now();
      if (!lostRenderer.getContext().isContextLost() || now - since > RECOVER_FOR_MS) return;
      const canvas = drawingCanvas();
      // (as the renderer asks for its own)
      const context = canvas.getContext('webgl2', { alpha: true, depth: true, stencil: false, antialias: true, premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
      if (!context || context.isContextLost() || !this.adopt(canvas, context, since)) this.recoverTimer = window.setTimeout(attempt, RECOVER_EVERY_MS);
    };
    this.recoverTimer = window.setTimeout(attempt, RECOVER_EVERY_MS);
  }

  /**
   * The track moves onto `canvas`, which has a WebGL context: a renderer is made on it, the canvas is laid
   * over the page's (its box, nothing of the pointer's), and every picture and program is handed to the card
   * at once (warm) so that the next frame is whole. The renderer of the lost canvas lets go; a canvas of the
   * track's own that was lost in its turn leaves the page. False when the renderer could not be made.
   */
  private adopt(canvas: HTMLCanvasElement, context: WebGL2RenderingContext, since: number): boolean {
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = this.makeRenderer(canvas, context);
    } catch {
      return false;
    }
    const left = this.renderer;
    const leftCanvas = left.domElement;
    canvas.className = 'track-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    this.pageCanvas.after(canvas);
    this.renderer = renderer;
    this.ownCanvas = canvas;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dpr);
    renderer.setSize(this.cssWidth, this.cssHeight, false);
    this.post.rebindContext(renderer);
    this.post.resize(this.cssWidth, this.cssHeight, dpr);
    this.backdropPass?.onContextRestored();
    this.vfxTextures.onContextRestored();
    this.emblemTextures.onContextRestored();
    this.syncPostTelemetry();
    this.layOwnCanvas();
    this.classWatch ??= new MutationObserver(() => this.layOwnCanvas());
    this.classWatch.observe(this.pageCanvas, { attributes: true, attributeFilter: ['class'] });
    // the canvas left behind: told to the log as left (its context coming back, or going again, is not the track's),
    // its listeners off, and, the page's, kept in its place with next to nothing behind it
    leftCanvas.dataset.retired = '1';
    leftCanvas.removeEventListener('webglcontextlost', this.onContextLost);
    leftCanvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    left.dispose();
    if (leftCanvas !== this.pageCanvas) leftCanvas.remove();
    else {
      // (where the page lays it by its own size, not the picture's: else it is left as large as it was)
      const [width, height, box] = [leftCanvas.width, leftCanvas.height, `${leftCanvas.offsetWidth}x${leftCanvas.offsetHeight}`];
      [leftCanvas.width, leftCanvas.height] = [1, 1];
      if (`${leftCanvas.offsetWidth}x${leftCanvas.offsetHeight}` !== box) [leftCanvas.width, leftCanvas.height] = [width, height];
    }
    this.trail.note('canvas:new');
    // (how long the graphics took to be there again, and how long the handing over took: for the log)
    const before = performance.now();
    this.warm();
    this.recoveredFrom = { since, context: Math.round(before - since), warm: Math.round(performance.now() - before), frames: 0 };
    return true;
  }

  /** The track's own canvas over the page's: the same box, and the look the page's was given since it came (a failed play's). */
  private layOwnCanvas(): void {
    const [own, page] = [this.ownCanvas, this.pageCanvas];
    if (!own) return;
    own.style.cssText = `position:absolute;display:block;margin:0;pointer-events:none;left:${page.offsetLeft}px;top:${page.offsetTop}px;width:${page.offsetWidth}px;height:${page.offsetHeight}px`;
    own.className = ['track-canvas', ...[...page.classList].filter((name) => !this.pageClasses.has(name))].join(' ');
  }

  /**
   * Keeps on the canvas, once a second, where the song is and what the renderer holds: the desktop app
   * writes the canvas's data- attributes down when its WebGL context is lost (desktop/preload.js,
   * graphics.log), so that a loss that comes at the same place of a song every time can be told from
   * what was on the track then. Two attributes a second, nothing drawn.
   */
  private tell(frame: TrackFrame, perfNow: number): void {
    this.toldAt = perfNow;
    const { memory, render, programs } = this.renderer.info;
    const fx = this.appliedFx;
    const data = this.pageCanvas.dataset;
    data.songMs = String(Math.round(frame.timeMs));
    data.gfx = [
      `tex=${memory.textures}`,
      `geo=${memory.geometries}`,
      `prog=${programs?.length ?? 0}`,
      `calls=${render.calls}`,
      `tri=${render.triangles}`,
      `fever=${frame.fever.active ? 1 : 0}`,
      `roll=${fx.roll.toFixed(2)}`,
      `fov=${fx.fovScale.toFixed(2)}`,
      `pitch=${fx.pitch.toFixed(2)}`,
      `px=${this.renderer.domElement.width}x${this.renderer.domElement.height}`,
    ].join(' ');
  }

  /**
   * Every lane's colour, on a running renderer (a colour being picked in the settings): the notes and
   * long notes take it from the next frame, the floor and the key beams at once.
   */
  setLaneColors(colors: readonly number[]): void {
    if (colors.length !== this.laneColors.length || colors.every((c, i) => c === this.laneColors[i])) return;
    this.laneColors = [...colors];
    this.laneLights = this.lightsOf(colors);
    for (const { lane, material } of this.floorTints) material.color.setHex(this.laneColors[lane]);
    this.beamMats.forEach((mat, lane) => tintKeyBeam(mat, this.laneColors[lane]));
    this.holdVfx.setLaneColors(this.laneLights);
    // the cached materials are made again in the new colours; the old ones go once a frame has
    // drawn with the new (their shaders stay compiled in between)
    for (const cache of [this.noteMaterials, this.bodyMaterials, this.endMaterials, this.sideMaterials]) {
      cache.forEach((m) => this.staleMaterials.push(m));
      cache.clear();
    }
  }

  /**
   * A play's start or end on the track (stageFx): each lane's floor dark while it is out and flaring as it
   * lights, the judge line as far as it is drawn from its middle, and a failed play's lanes cracked and
   * dropping away. Without one the track is put back as it plays, once.
   */
  /**
   * The light that rises along a lane as it comes on at a play's start: a picture of grey light on black
   * (endArt), its bottom at the judge line, added in the lane's colour. It may come while the lanes are
   * already lit: they take it at once.
   */
  setLaneLight(picture: HTMLImageElement): void {
    if (this.disposed || this.laneLight) return;
    const texture = this.own(new THREE.Texture(picture));
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;
    this.laneLight = texture;
    for (const s of this.stageLanes ?? []) {
      const material = s.flare.material as THREE.MeshBasicMaterial;
      material.map = texture;
      material.needsUpdate = true;
    }
  }

  private drawStage(stage: StageFrame | undefined): void {
    if (!stage) {
      if (!this.staged) return;
      this.staged = false;
      for (const s of this.stageLanes ?? []) s.shade.visible = s.flare.visible = false;
      this.judgeGroup.visible = true;
      this.judgeGroup.scale.x = 1;
      return;
    }
    this.staged = true;
    const length = this.geometry.length;
    for (const s of (this.stageLanes ??= this.buildStageLanes())) {
      const dark = stage.dark[s.lane] ?? 0;
      s.shade.visible = dark > 0.004;
      (s.shade.material as THREE.MeshBasicMaterial).opacity = dark;
      const flare = (stage.flare[s.lane] ?? 0) * STAGE_FLARE;
      s.flare.visible = flare > 0.004;
      (s.flare.material as THREE.MeshBasicMaterial).opacity = flare;
      // from the judge line, wherever 판정선 위치 has it
      s.flare.position.z = this.judgeZ - length / 2;
    }
    this.judgeGroup.visible = stage.line > 0.004;
    this.judgeGroup.scale.x = Math.max(stage.line, 0.004);
    // Legacy flat-lane crack/drop shards are retired in favor of Phase 5 CinematicFx3D 3D crystal TRACK CRASH shatter
    // so song-end failure never renders two overlapping break effects.
  }

  /**
   * Retained as a compatibility no-op: TRACK CRASH shatter is rendered exclusively by Phase 5 `CinematicFx3D`
   * (64 3D tumbling crystal shards + 48 electric sparks) without overlapping legacy flat-lane crack quads.
   */
  setCracks(_picture: HTMLImageElement, _frames = 1): void {
    // intentionally no-op
  }

  /** The dark and the flare of each lane with a floor: over its floor, tint, dividers, bar lines and key beam, under the notes. */
  private buildStageLanes(): { lane: number; shade: THREE.Mesh; flare: THREE.Mesh }[] {
    const { length, lanes } = this.geometry;
    const fade = this.laneLight ?? this.own(linearFadeTexture());
    return lanes
      .filter((lane) => !lane.over)
      .map((lane) => {
        const shade = this.flat(0x000000, 0, 2.6);
        shade.scale.set(lane.width, 1, length + TRACK_TAIL);
        shade.position.set(lane.x, 0.007, (TRACK_TAIL - length) / 2);
        shade.visible = false;
        (shade.material as THREE.Material).clippingPlanes = this.floorClip;
        const flare = new THREE.Mesh(
          this.flatGeometry,
          new THREE.MeshBasicMaterial({ map: fade, color: this.laneColors[lane.index], transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }),
        );
        flare.scale.set(lane.width, 1, length);
        flare.position.set(lane.x, 0.0075, this.judgeZ - length / 2);
        flare.renderOrder = 2.65;
        flare.visible = false;
        this.scene.add(flare);
        return { lane: lane.index, shade, flare };
      });
  }

  private applyCameraFx(fx: CameraPoseFx | undefined): void {
    const roll = fx?.roll ?? 0;
    const fovScale = fx?.fovScale ?? 1;
    const pitch = fx?.pitch ?? 0;
    const shiftX = fx?.shiftX ?? 0;
    const shiftY = fx?.shiftY ?? 0;
    const applied = this.appliedFx;
    if (roll === applied.roll && fovScale === applied.fovScale && pitch === applied.pitch && shiftX === applied.shiftX && shiftY === applied.shiftY) return;
    applied.roll = roll;
    applied.fovScale = fovScale;
    applied.pitch = pitch;
    applied.shiftX = shiftX;
    applied.shiftY = shiftY;
    this.planeVersion++;
    // the view is framed again (from the kept framing): the zoomed or rolled track keeps the judge line where it is
    this.frameView();
  }

  /** Loads the pictures of the gear's stage. */
  private async loadStandees(): Promise<void> {
    const load = ++this.stageLoads;
    const files = await readStandees(this.style.deck);
    const pictures = await Promise.all(files.map((f) => createImageBitmap(f.blob).catch(() => null)));
    if (this.disposed || load !== this.stageLoads) {
      pictures.forEach((b) => b?.close());
      return;
    }
    this.clearStandees();
    const stickers = STAGES[this.style.deck]?.kind === 'stickers';
    for (const picture of pictures) {
      if (!picture) continue;
      const canvas = stickers ? stickerCanvas(picture) : standeeCanvas(picture);
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      const material = new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
      this.stageGroup.add(mesh);
      // a sticker's picture has its rim's room round it, and is laid by its own outline
      this.standees.push({ mesh, aspect: canvas.width / canvas.height, shape: stickers ? stickerShape(canvas) : undefined });
      picture.close();
    }
    this.stagePlaced = -1;
    this.stageBase = null;
  }

  /**
   * Loads the mark the notes are cut in (the AI companies' notes: the build's picture, kept under the
   * note style's name) and has the notes painted again.
   */
  private async loadNoteMark(): Promise<void> {
    const style = this.style.note;
    if (!isLogoNote(style)) return;
    const load = ++this.markLoads;
    const file = await readNotePicture(style);
    const picture = file ? await createImageBitmap(file.blob).catch(() => null) : null;
    if (this.disposed || load !== this.markLoads) {
      picture?.close();
      return;
    }
    setNoteEmblem(style, picture);
    this.pageCanvas.dataset.mark = picture ? '1' : '0';
    this.dropNotePictures();
    // the long note's ends are cut in the mark's outline too: painted again into the textures they have
    repaint(this.longEnd, this.long.end);
    if (this.longHeld && this.long.held) repaint(this.longHeld.end, this.long.held.end);
  }

  /** Drops the notes' pictures and what was made of them: they are painted again when next shown. */
  private dropNotePictures(): void {
    for (const [textures, materials] of [
      [this.noteTextures, this.noteMaterials],
      [this.sideTextures, this.sideMaterials],
    ] as [Map<unknown, THREE.Texture>, Map<string, THREE.Material>][]) {
      textures.forEach((t) => {
        t.dispose();
        const at = this.ownedTextures.indexOf(t);
        if (at >= 0) this.ownedTextures.splice(at, 1);
      });
      textures.clear();
      materials.forEach((m) => m.dispose());
      materials.clear();
    }
  }

  private clearStandees(): void {
    for (const { mesh } of this.standees) {
      this.stageGroup.remove(mesh);
      const material = mesh.material as THREE.MeshBasicMaterial;
      material.map?.dispose();
      material.dispose();
      mesh.geometry.dispose();
    }
    this.standees = [];
  }

  /** How many figures stand by the gear now (for tests and the settings). */
  get standeeCount(): number {
    return this.standees.filter((f) => f.mesh.visible).length;
  }

  /**
   * Places the figures: where they stand while the view is at rest (standeeBoxes, from the gear's outer
   * edges as the unzoomed, unrolled view shows them), then moved as the chart's zoom and roll move the
   * gear on the screen (the judge line's two ends tell how: a turn, a size and a shift), each brought
   * back down onto the screen's bottom where that lifts it (footDrop).
   */
  private placeStandees(): void {
    this.stagePlaced = this.planeVersion;
    const [W, H] = [this.cssWidth, this.cssHeight];
    const point = (plane: HudPlane, x: number, y: number) => {
      const h = plane.h;
      const w = h[6] * x + h[7] * y + h[8];
      return new THREE.Vector2((h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w);
    };
    const key = `${W}x${H}:${this.judgeZ}:${this.baseFov}:${this.standees.map((f) => f.aspect.toFixed(4)).join(',')}`;
    if (this.stageBase?.key !== key) {
      const rest = this.hudPlaneAt({ roll: 0, fovScale: 1 });
      const out = rest.halfWidth + rest.sideOut;
      // the gear's outer edges: at the judge line, and run on to the screen's bottom
      const DOWN = 120;
      const edges = ([-1, 1] as const).map((side) => {
        const [a, b] = [point(rest, side * out, 0), point(rest, side * out, DOWN)];
        const t = b.y !== a.y ? (H - a.y) / (b.y - a.y) : 0;
        return { line: a.x, bottom: a.x + (b.x - a.x) * t, y: a.y };
      });
      const view: StageView = { width: W, height: H, lineY: edges[0].y, line: [edges[0].line, edges[1].line], bottom: [edges[0].bottom, edges[1].bottom] };
      const boxes = standeeBoxes(this.standees.map((f) => f.aspect), view, STAGES[this.style.deck]?.kind, this.standees.map((f) => f.shape));
      this.standees.forEach((standee, i) => {
        const { mesh } = standee;
        const box = boxes[i];
        mesh.visible = box !== null;
        standee.rest = undefined;
        if (!box) return;
        // the stage's plane is the screen's, its y up
        standee.rest = { x: box.x + box.w / 2, y: H - (box.y + box.h / 2), left: box.x, right: box.x + box.w, bottom: H - (box.y + box.h) };
        mesh.position.set(standee.rest.x, standee.rest.y, 0);
        mesh.scale.set(box.w, box.h, 1);
        mesh.renderOrder = box.front ? 2 : 1;
      });
      // how many stand (not shown: for tests; the canvas's data-stage is the play's own, see PlayController)
      this.pageCanvas.dataset.standees = String(this.standeeCount);
      this.stageCamera.right = W;
      this.stageCamera.top = H;
      this.stageCamera.updateProjectionMatrix();
      this.stageBase = { key, ends: [point(rest, -rest.halfWidth, 0), point(rest, rest.halfWidth, 0)] };
    }
    // as the view moves the judge line's ends, so the figures
    const now = this.hudPlane();
    const [p0, p1] = this.stageBase.ends.map((p) => new THREE.Vector2(p.x, H - p.y));
    const [q0, q1] = [point(now, -now.halfWidth, 0), point(now, now.halfWidth, 0)].map((p) => new THREE.Vector2(p.x, H - p.y));
    const [from, to] = [p1.clone().sub(p0), q1.clone().sub(q0)];
    const size = from.length() > 0 ? to.length() / from.length() : 1;
    const turn = Math.atan2(to.y, to.x) - Math.atan2(from.y, from.x);
    const [cos, sin] = [Math.cos(turn) * size, Math.sin(turn) * size];
    // x' = q0 + R S (x - p0)
    const ty = q0.y - (sin * p0.x + cos * p0.y);
    this.stageGroup.matrix.set(cos, -sin, 0, q0.x - (cos * p0.x - sin * p0.y), sin, cos, 0, ty, 0, 0, 1, 0, 0, 0, 0, 1);
    this.stageGroup.matrixWorldNeedsUpdate = true;
    // ... but each keeps standing on the screen's bottom, so the screen under it never shows empty (footDrop)
    for (const { mesh, rest } of this.standees) {
      if (!mesh.visible || !rest) continue;
      const [dx, dy] = footDrop(rest.left, rest.right, rest.bottom, cos, sin, ty);
      mesh.position.set(rest.x + dx, rest.y + dy, 0);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.watch.stop();
    if (activeTrail() === this.trail) setActiveTrail(null);
    if (this.recoverTimer !== null) window.clearTimeout(this.recoverTimer);
    this.classWatch?.disconnect();
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.onContextRestored);
    this.ownCanvas?.remove();
    this.clearStandees();
    this.gearLights.dispose();
    this.layPressKeys([], [], 0);
    this.hitVfx.dispose();
    this.holdVfx.dispose();
    this.judgeRipple.dispose();
    this.cyberStage.dispose();
    this.fxRibbon.dispose();
    this.cinematicFx.dispose();
    this.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.Sprite) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach((m: THREE.Material) => m.dispose());
        if (obj instanceof THREE.Mesh && obj.geometry !== this.flatGeometry) obj.geometry.dispose();
      }
    });
    this.bloomScene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach((m: THREE.Material) => m.dispose());
      }
    });
    for (const cache of [this.noteMaterials, this.bodyMaterials, this.endMaterials, this.sideMaterials]) cache.forEach((m) => m.dispose());
    for (const m of this.staleMaterials) m.dispose();
    (this.deck.material as THREE.MeshBasicMaterial).map?.dispose();
    this.flatGeometry.dispose();
    this.longBodyShape.dispose();
    this.longEndShape.dispose();
    this.glowTexture.dispose();
    this.ownedTextures.forEach((t) => t.dispose());
    this.vfxTextures.dispose();
    this.emblemTextures.dispose();
    disposeSkinArt(this.artSource);
    this.backdropPass?.dispose();
    this.backdropPass = null;
    this.post.dispose();
    this.renderer.dispose();
  }

  /**
   * A note on a lane the track does not have (a chart whose lanes are not its key mode's) is not drawn, nor
   * its hits: said once for the desktop app's log (frameWatch.ts), not thrown at every frame it is in view.
   */
  private strayNote(lane: number): void {
    if (this.strayTold) return;
    this.strayTold = true;
    reportError('track:notes', new Error(`a note on lane ${lane}: the track has ${this.geometry.lanes.length} lanes`));
  }

  private drawNotes(frame: TrackFrame): void {
    const { notes, timeMs, scroll } = frame;
    frame.textOverlap?.begin();
    const L = this.geometry.length;
    const z = (t: number) => scroll.z(t, timeMs);
    while (this.firstLive < notes.length && isGone(notes[this.firstLive], timeMs)) this.firstLive++;

    this.notePool.begin();
    this.mask.begin();
    this.bodyPool.begin();
    this.endPool.begin();
    this.sidePool.begin();
    this.sideBodyPool.begin();
    this.heldFar.fill(null);
    for (let i = this.firstLive; i < notes.length; i++) {
      const n = notes[i];
      // in view once its near edge passes the far end (the far clip cuts the rest)
      if (scroll.distance(n.t, timeMs) > scroll.travel + this.noteReach) break;
      // a lane that has dropped away takes its notes with it
      if (this.gone && this.gone[n.lane] > 0) continue;
      const lane = this.geometry.lanes[n.lane];
      if (!lane) {
        this.strayNote(n.lane);
        continue;
      }
      const color = this.laneColors[n.lane];
      const height = lane.kind === 'side' ? SIDE_NOTE_HEIGHT : NOTE_HEIGHT;
      const kind = noteKindOf(lane);
      // Make room for heads and hold releases before they enter the impact area (also prevents rapid-stream judge-line flash buildup).
      const next = !n.headDone ? n.t : !n.tailDone && !n.broken ? n.endT : Infinity;
      this.mask.observe(n.lane, n.t - timeMs, next - timeMs);
      if (n.type === 'tap') {
        if (!n.headDone) {
          if (lane.over) this.placeSideTap(lane, z(n.t), color);
          else this.placeNote(lane.x, lane.width, z(n.t), this.laneDepths[n.lane], color, height, kind);
          if (frame.textOverlap) this.markOverlap(frame.textOverlap, n.lane, this.extent);
        } else if (n.broken && n.t > timeMs - MISSED_VISIBLE_MS) {
          if (lane.over) this.placeSideTap(lane, z(n.t), MISSED_COLOR);
          else this.placeNote(lane.x, lane.width, z(n.t), this.laneDepths[n.lane], MISSED_COLOR, height, kind);
        }
        continue;
      }
      const held = frame.heldNote(n.lane) === n.index;
      if (n.tailDone && !n.broken) continue;
      if (n.broken && n.endT < timeMs - MISSED_VISIBLE_MS) continue;
      // from the near edge of a tap at its start to the far edge of a tap at its end (a side tap's
      // over the keys)
      const span = noteSpan(z(n.t), lane.over ? this.sideNoteDepth : this.laneDepths[n.lane], z(n.endT), held ? this.judgeZ : null, this.extent);
      const tailZ = Math.max(-L, span.far);
      if (span.near <= tailZ) continue;
      if (!n.broken && frame.textOverlap) this.markOverlap(frame.textOverlap, n.lane, span);
      const state = n.broken ? 'missed' : held ? 'held' : 'idle';
      if (lane.over) this.placeSideLong(lane, span.near, tailZ, span.far, n.broken ? MISSED_COLOR : color, state);
      else this.placeLong(lane, span.near, tailZ, span.far, n.broken ? MISSED_COLOR : color, state);
    }
    this.notePool.end();
    this.mask.finish();
    this.bodyPool.end();
    this.endPool.end();
    this.sidePool.end();
    this.sideBodyPool.end();
  }

  /** Only the visible part can cover a label. Both tap painters populate the shared extent. */
  private markOverlap(text: HudOverlap, lane: number, span: NoteSpan): void {
    text.note(lane, (this.judgeZ - Math.min(span.near, this.clipNearWorldZ)) * HUD_UNIT,
      (this.judgeZ - Math.max(span.far, this.clipFarWorldZ)) * HUD_UNIT);
  }

  /** A tap note centred on `z`: where noteSpan puts a long note's ends, so a chord lines up. */
  private placeNote(x: number, laneWidth: number, z: number, depth: number, color: number, height: number, kind: NoteMark): void {
    const mesh = this.notePool.next();
    mesh.material = this.noteMaterial(color, kind);
    const { near, far } = noteSpan(z, depth, z, null, this.extent);
    mesh.scale.set(laneWidth * NOTE_WIDTH, height, near - far);
    // (its walls are SLAB_DEPTH × the style's thickness of its height deep: half of them over the track)
    mesh.position.set(x, height / 2 + noteLift(height * SLAB_DEPTH * this.noteThick), (near + far) / 2);
  }

  /**
   * A long note is its body alone (a head or tail drawn like a tap note reads as one more note):
   * the body between its two ends (see noteSpan), which close it with the style's outline. While
   * its real tail is still beyond the track's far end (`realTailZ` past `tailZ`) the body is open
   * there: the far clip cuts it, as no outline must show an end that is not there.
   */
  private placeLong(lane: LaneGeom, headZ: number, tailZ: number, realTailZ: number, color: number, state: 'idle' | 'held' | 'missed'): void {
    if (state === 'held') this.heldFar[lane.index] = tailZ;
    // a side lane's long note of dots (SideStyle 'dots') is the side style's, not the note style's
    const dots = this.sideDots && lane.kind === 'side';
    const paint = dots ? DOTS_LONG : this.long;
    const width = lane.width * paint.width;
    const open = realTailZ < tailZ;
    const end = Math.min(paint.endDepth * width, (headZ - tailZ) / (open ? 1 : 2));
    const body = this.bodyPool.next();
    body.material = this.bodyMaterial(color, state, dots);
    const near = headZ - end;
    const far = open ? tailZ : tailZ + end;
    body.visible = near > far;
    body.scale.set(width, 1, Math.max(0.001, near - far));
    body.position.set(lane.x, 0.02 + this.longLift, (near + far) / 2);
    this.setBodyUv(body, width * paint.tile, near, far, realTailZ);
    if (end <= 0) return;
    const capWidth = dots ? width : width * this.longEndWidth;
    this.placeLongEnd(lane.x, capWidth, headZ - end / 2, end, color, state, true, dots);
    if (!open) this.placeLongEnd(lane.x, capWidth, tailZ + end / 2, end, color, state, false, dots);
  }

  /**
   * One end of a long note, `end` deep at `z`; the picture's top is its outer edge. The head is the
   * picture mirrored along the track (its outer edge toward the camera, its left still on the left, lit
   * as the body is), drawn over the body; the tail is drawn under it, so the body covers its walls.
   */
  private placeLongEnd(x: number, width: number, z: number, end: number, color: number, state: 'idle' | 'held' | 'missed', head: boolean, dots: boolean): void {
    const cap = this.endPool.next();
    cap.material = this.endMaterial(color, state, dots);
    cap.scale.set(width, 1, head ? -end : end);
    cap.renderOrder = head ? 3.1 : 2.95;
    cap.position.set(x, 0.021 + this.longLift, z);
  }

  /**
   * A side note laid over the keys (반쪽 덮기): a see-through bar across its half, under the key
   * notes, centred on its time as a tap is (see noteSpan) and bright along both edges, which reach
   * past a key tap at its time (SIDE_EDGE): its time reads whatever key notes lie over it.
   */
  private placeSideTap(lane: LaneGeom, z: number, color: number): void {
    const bar = this.sidePool.next();
    bar.material = this.sideMaterial('tap', color, 'idle');
    const { near, far } = noteSpan(z, this.sideNoteDepth, z, null, this.extent);
    bar.scale.set(lane.width * SIDE_SPAN, 1, near - far);
    bar.rotation.y = 0;
    bar.position.set(lane.x, SIDE_Y, (near + far) / 2);
  }

  /**
   * A side long note laid over the keys: a fainter body across its half between two bright bands at
   * its head and end, from the near edge of a side tap at its start to the far edge of one at its end
   * (so key notes on its head or end leave the bands showing), open at the far end while its real
   * tail is beyond it, as placeLong's.
   */
  private placeSideLong(lane: LaneGeom, headZ: number, tailZ: number, realTailZ: number, color: number, state: 'idle' | 'held' | 'missed'): void {
    const width = lane.width * SIDE_SPAN;
    const open = realTailZ < tailZ;
    const end = Math.min(SIDE_END, (headZ - tailZ) / (open ? 1 : 2));
    const body = this.sideBodyPool.next();
    body.material = this.sideMaterial('body', color, state);
    const near = headZ - end;
    const far = open ? tailZ : tailZ + end;
    body.visible = near > far;
    body.scale.set(width, 1, Math.max(0.001, near - far));
    body.position.set(lane.x, SIDE_Y, (near + far) / 2);
    this.setBodyUv(body, width, near, far, realTailZ);
    this.placeSideEnd(lane.x, width, headZ - end / 2, end, color, state, true);
    if (!open) this.placeSideEnd(lane.x, width, tailZ + end / 2, end, color, state, false);
  }

  /** A side long note's head or end band, `end` deep at `z` (as placeLongEnd). */
  private placeSideEnd(x: number, width: number, z: number, end: number, color: number, state: 'idle' | 'held' | 'missed', head: boolean): void {
    const cap = this.sidePool.next();
    cap.material = this.sideMaterial('end', color, state);
    cap.scale.set(width, 1, end);
    cap.rotation.y = head ? Math.PI : 0;
    cap.position.set(x, SIDE_Y, z);
  }

  /** A part of the side notes laid over the keys, in `color` (cached per colour and state). */
  private sideMaterial(part: Exclude<SidePart, 'flash'>, color: number, state: 'idle' | 'held' | 'missed'): THREE.MeshBasicMaterial {
    const key = `${part}:${color}:${state}`;
    let m = this.sideMaterials.get(key);
    if (!m) {
      const fxMode =
        state === 'missed' || part === 'end' || this.sideDots
          ? undefined
          : part === 'tap'
            ? ('side-tap' as const)
            : state === 'held'
              ? ('side-held' as const)
              : ('side-idle' as const);
      m = tintMaterial(
        { color, map: this.sideTexture(part), transparent: true, opacity: HOLD_OPACITY[state], depthWrite: false, clippingPlanes: this.clipPlanes, fog: false },
        { gain: HOLD_BRIGHTNESS[state], fx: fxMode ? { mode: fxMode, uniforms: this.noteFxUniforms } : undefined },
      );
      this.sideMaterials.set(key, m);
    }
    return m;
  }

  /**
   * A side note's picture, painted for the bar's proportions over a half of this track (square px);
   * a long note's body tiles seamlessly vertically so holographic weave patterns stay crisp.
   */
  private sideTexture(part: SidePart): THREE.Texture {
    let texture = this.sideTextures.get(part);
    if (!texture) {
      const across = (this.geometry.width / 2) * SIDE_SPAN;
      const w = 512;
      // dots repeat along a body as across it (square px); bar bodies keep 128px seamless tile height for holographic detail
      const dots = this.sideDots && part !== 'flash';
      const h = part === 'body' ? (dots ? w : 128) : Math.max(8, Math.round((w * { tap: this.sideNoteDepth, end: SIDE_END, flash: SIDE_FLASH }[part]) / across));
      const key = this.geometry.lanes.find((l) => l.kind === 'key');
      const cols = Math.max(8, Math.round((across / (key?.width ?? 1)) * DOTS_ACROSS));
      // drawn from their pictures where they loaded (styleArt's ART_SIDES): the bar's parts, the dots' LEDs laid out here
      const led = dots ? ledSpritesOf(this.images) : undefined;
      const bar = dots || part === 'flash' ? undefined : sideBarArtOf(this.images);
      const paint = dots
        ? { tap: sideDotsTap(SIDE_EDGE / this.sideNoteDepth, cols, led), body: sideDotsBody(cols, led), end: sideDotsEnd(cols, led) }[part as Exclude<SidePart, 'flash'>]
        : bar
          ? bar[part as Exclude<SidePart, 'flash'>]
          : part === 'tap'
            ? sideTap(SIDE_EDGE / this.sideNoteDepth)
            : SIDE_PICTURES[part];
      texture = this.own(paintTexture(w, h, paint));
      if (part === 'body') texture.wrapT = THREE.RepeatWrapping;
      this.sideTextures.set(part, texture);
    }
    return texture;
  }

  /** The body picture is pinned to the note's real tail, so it travels with the note (also while held). */
  private setBodyUv(mesh: THREE.Mesh, tile: number, nearZ: number, farZ: number, tailZ: number): void {
    const vNear = (nearZ - tailZ) / tile;
    const vFar = (farZ - tailZ) / tile;
    const uv = mesh.geometry.getAttribute('uv') as THREE.BufferAttribute;
    // PlaneGeometry(1, 1) laid flat, and each quad of a body's slab: vertices 0 and 1 are its far edge, 2 and 3 its near edge (its u is its own)
    for (let q = 0; q < uv.count; q += 4) {
      uv.setY(q, vFar);
      uv.setY(q + 1, vFar);
      uv.setY(q + 2, vNear);
      uv.setY(q + 3, vNear);
    }
    uv.needsUpdate = true;
  }

  private drawBars(frame: TrackFrame): void {
    const { scroll, timeMs } = frame;
    this.barPool.begin();
    if (this.barLines) {
      this.camera.updateMatrixWorld();
      for (const t of frame.barTimes) {
        if (t < timeMs - 300) continue;
        if (scroll.distance(t, timeMs) > scroll.travel) break;
        const z = scroll.z(t, timeMs);
        const bar = this.barPool.next();
        bar.scale.set(this.geometry.width, 1, barLineDepth(this.camera, z, this.cssHeight));
        bar.position.set(0, 0.012, z);
      }
    }
    this.barPool.end();
  }

  private drawBeams(frame: TrackFrame, perfNow: number, dt: number): void {
    const decay = Math.exp(-dt / 70);
    const peak = this.reducedFlash ? 0.3 : 0.56;
    const nowSec = this.stillMotion ? 0 : perfNow / 1000;
    const z = (t: number) => frame.scroll.z(t, frame.timeMs);
    this.beams.forEach((beam, lane) => {
      const down = frame.keyDown(lane);
      const level = down ? (this.geometry.lanes[lane].over ? peak * SIDE_BEAM : peak) : this.beamLevels[lane] * decay;
      this.beamLevels[lane] = level;
      const visible = level > 0.01 && this.beamLength > 0;
      beam.visible = visible;
      if (visible) {
        const u = this.beamMats[lane].uniforms;
        u.uLevel.value = level;
        u.uTime.value = nowSec;
        u.uClipFarZ.value = this.clipFarWorldZ;
        u.uClipNearZ.value = this.clipNearWorldZ;
        beamGaps(frame.notes, this.firstLive, this.beamUnder[lane], z, this.judgeZ - this.beamLength, u.uGaps.value);
      }
    });
  }

  /**
   * Lays a shade over each of the deck's keys that go down with their lanes (`keys`, plane px; `laneOf`
   * the track's lane of each of the deck's lanes), painted once (deckArt.paintPressedKey); none clears
   * them.
   */
  private layPressKeys(keys: readonly DeckKey[], laneOf: readonly number[], width: number): void {
    for (const k of this.pressKeys) {
      k.mesh.removeFromParent();
      k.material.dispose();
      k.texture.dispose();
    }
    this.pressKeys = keys.map((key) => {
      const canvas = paintCanvas();
      canvas.width = PRESS_KEY_PX[0];
      canvas.height = PRESS_KEY_PX[1];
      const share = { left: key.notch.left / key.box.w, right: key.notch.right / key.box.w, depth: key.notch.depth / key.box.h };
      const g = context2d(canvas);
      if (key.lit) {
        // a cap is about as deep as it is wide: its picture square (a cut one finer: its ridges are hairlines)
        if (key.gem) canvas.width = LIT_GEM_PX;
        canvas.height = canvas.width;
        paintLitKey(g, canvas.width, canvas.height, key);
      } else paintPressedKey(g, canvas.width, canvas.height, share);
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      const material = new THREE.MeshBasicMaterial({ map: texture, transparent: true, opacity: 0, depthWrite: false, depthTest: false, fog: false });
      const mesh = new THREE.Mesh(this.flatGeometry, material);
      // over the deck, under its lights
      mesh.renderOrder = 9.055;
      mesh.visible = false;
      mesh.scale.set(key.box.w * PX, 1, key.box.h * PX);
      mesh.position.set(-width / 2 + (key.box.x + key.box.w / 2) * PX, DECK_Y + 0.0004, this.deckTopZ + (key.box.y + key.box.h / 2) * PX);
      this.scene.add(mesh);
      return { mesh, material, texture, lane: laneOf[key.lane], level: 0 };
    });
  }

  /** The deck's keys go down at once while their lane's key is held and come back up over a few frames (pressLevel). */
  private drawPressKeys(frame: TrackFrame, dt: number): void {
    for (const k of this.pressKeys) {
      k.level = pressLevel(k.level, frame.keyDown(k.lane), dt);
      k.material.opacity = k.level;
      k.mesh.visible = k.level > 0.01;
    }
  }

  /**
   * While a long note is held, its lane shows the hit's hold flipbook over a glow (or the start of its
   * hit effect), breathing and kicking up at each tick of its combo (holdTick); a side lane laid over
   * the keys shows them as large as its half, over a band of light across it.
   */
  private drawHolds(frame: TrackFrame, perfNow: number): void {
    const sparks = this.flipbook ? this.art.hitHold : undefined;
    this.holds.forEach((h, lane) => {
      const held = frame.heldNote(lane) !== null;
      const g = this.geometry.lanes[lane];
      const band = this.bands[lane];
      const core = this.holdCores[lane];
      h.mesh.visible = held;
      if (band) band.mesh.visible = held;
      if (core) core.mesh.visible = held;
      if (!held) return;
      const w = Math.min(g.width, 1.6);
      const dim = this.reducedFlash ? this.artEffects.reducedFlashOpacity : 1;
      const flash = this.reducedFlash ? this.artEffects.reducedFlashScale : 1;
      const calmHold = this.reducedFlash || this.stillMotion;
      const kick = calmHold ? 0 : Math.exp(-(perfNow - this.tickAt[lane]) / TICK_FADE_MS);
      const swell = (calmHold ? 1 : 1 + BREATHE * Math.sin(2 * Math.PI * BREATHE_HZ * (frame.timeMs / 1000) + lane)) * (1 + TICK_KICK * kick);
      if (band) {
        // its hit's flash across the half, shallower and steady (see sideFlash), in its own colour
        const pulse = calmHold ? 1 : 1 + 0.06 * Math.sin(frame.timeMs / 45);
        const depth = this.flashDepth * 0.7 * pulse * (1 + 0.2 * kick) * this.stretch;
        band.mesh.scale.set(g.width * SIDE_SPAN, 1, depth);
        band.mesh.position.set(g.x, 0.03, this.judgeZ + depth * (0.5 - SIDE_FLASH_LINE));
        band.material.color.copy(band.light.setHex(this.laneLights[lane]));
        band.material.opacity = (0.4 + 0.3 * kick) * dim;
      }
      if (core) {
        const book = this.art.hitBurst?.spec.flipbook;
        if (book) {
          const [u, v] = flipbookOffsetInto(book, HOLD_BURST_FRAME, this.uv);
          core.texture.offset.set(u, v);
          if (core.blend) core.blend.hot.value = HOLD_HOT;
        }
        const size = w * CORE_SIZE * FX_SCALE * flash * this.fxFit.core * (this.art.hitBurst?.spec.span ?? 1) * swell;
        core.mesh.scale.set(size, 1, size * this.stretch);
        core.mesh.position.set(g.x, 0.029, this.judgeZ + size * this.stretch * ((this.art.hitBurst?.spec.anchorY ?? 0.5) - 0.5));
        this.tinge(core, this.laneLights[lane]);
        core.material.opacity = dim * (0.85 + 0.15 * kick);
      }
      if (sparks?.spec.layers && h.layers) {
        // each lane at another moment of the loop, so neighbouring lights do not move in step
        const holdTimeMs = this.stillMotion ? 0 : frame.timeMs;
        setPoses(h.layers, holdPoses(holdTimeMs + lane * 700, sparks.spec.layers));
        h.layers.hot.value = HOLD_HOT;
        const size = w * SPARKS_SIZE * FX_SCALE * flash * this.fxFit.sparks * (sparks.spec.span ?? 1) * (1 + 0.5 * TICK_KICK * kick);
        const depth = size * this.stretch;
        h.mesh.scale.set(size * LAYER_ROOM, 1, depth * LAYER_ROOM);
        h.mesh.position.set(g.x, 0.03, this.judgeZ + depth * ((sparks.spec.anchorY ?? 0.5) - 0.5));
        this.tinge(h, this.laneLights[lane]);
        h.material.opacity = dim;
        return;
      }
      if (sparks?.spec.flipbook) {
        const book = sparks.spec.flipbook;
        // each lane starts at another frame, so neighbouring sparks do not move in step
        const holdTimeMs = this.stillMotion ? 0 : frame.timeMs;
        const n = (holdTimeMs / 1000) * book.fps + lane * 5;
        this.showFrame(h, book, ((n % book.frames) + book.frames) % book.frames);
        if (h.blend) h.blend.hot.value = HOLD_HOT;
        // the sparks play about the judge line (where the sheet says it crosses them)
        const size = w * SPARKS_SIZE * FX_SCALE * flash * this.fxFit.sparks * (sparks.spec.span ?? 1) * (1 + 0.5 * TICK_KICK * kick);
        const depth = size * this.stretch;
        const anchor = sparks.spec.anchorY ?? 0.15;
        h.mesh.scale.set(size, 1, depth);
        h.mesh.position.set(g.x, 0.03, this.judgeZ + depth * (anchor - 0.5));
        this.tinge(h, this.laneLights[lane]);
        h.material.opacity = dim;
        return;
      }
      const sheet = this.hitSheet;
      if (!sheet) {
        h.mesh.visible = false;
        return;
      }
      const [u, v] = sheetOffsetInto(sheet, HOLD_FRAME, this.uv);
      h.texture.offset.set(u, v);
      const pulse = (calmHold ? 1 : 1 + 0.06 * Math.sin(frame.timeMs / 45)) * this.fxFit.hold;
      const across = sheet.size[0] * w * HOLD_SIZE * pulse;
      const depth = sheet.size[1] * w * HOLD_SIZE * pulse * this.stretch;
      h.mesh.scale.set(across, 1, depth);
      h.mesh.position.set(g.x, 0.03, this.judgeZ + depth * (0.5 - sheet.centre));
      this.tinge(h, this.laneLights[lane]);
      h.material.opacity = 0.75 * dim;
    });
  }

  /**
   * The light flowing down each held long note into the judge line: from the line all the way up the
   * note's body (fading out toward its far end), running toward the line faster than the notes scroll.
   */
  private drawFlows(frame: TrackFrame): void {
    this.flows.forEach((mesh, lane) => {
      const far = this.heldFar[lane];
      const g = this.geometry.lanes[lane];
      const near = this.judgeZ;
      const top = far === null ? near : far;
      mesh.visible = near - top > 0.05;
      if (!mesh.visible) return;
      mesh.scale.set(g.width * this.long.width * FLOW_WIDTH, 1, near - top);
      mesh.position.set(g.x, 0.023, (near + top) / 2);
      const material = mesh.material as THREE.MeshBasicMaterial;
      material.color.setHex(this.laneLights[lane]);
      material.opacity = this.reducedFlash ? this.artEffects.reducedFlashOpacity : 1;
      // the picture runs along the track toward the line: v follows the world's z, shifted with time
      const run = this.stillMotion ? 0 : (FLOW_SPEED * frame.timeMs) / 1000;
      const pos = mesh.geometry.getAttribute('position');
      const uv = mesh.geometry.getAttribute('uv') as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) uv.setY(i, (top + (pos.getZ(i) + 0.5) * (near - top) - run) / FLOW_TILE);
      uv.needsUpdate = true;
    });
  }

  /** A held long note's flowing light (drawFlows): light on black, fading out toward its far end. */
  private flowQuad(): THREE.Mesh {
    this.flowTexture ??= this.own(flowTexture());
    const geometry = new THREE.PlaneGeometry(1, 1, 1, FLOW_ROWS).rotateX(-Math.PI / 2);
    const pos = geometry.getAttribute('position');
    const colors = new Float32Array(pos.count * 4);
    for (let i = 0; i < pos.count; i++) {
      // 1 at the line, none at the far end, and still half as bright a quarter of the way down from it:
      // the light shows up the whole note, however long it is
      const near = pos.getZ(i) + 0.5;
      colors.set([1, 1, 1, Math.sqrt(near)], i * 4);
    }
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 4));
    // (white down its middle: over a body of its own colour it would not show)
    const material = lightMaterial({ map: this.flowTexture, transparent: true, depthWrite: false, depthTest: false, vertexColors: true, clippingPlanes: this.clipPlanes, fog: false }, FLOW_CORE);
    const mesh = new THREE.Mesh(geometry, material);
    // over the long notes and their ends, under the taps
    mesh.renderOrder = 3.2;
    mesh.visible = false;
    this.scene.add(mesh);
    return mesh;
  }

  private drawHits(perfNow: number): void {
    this.keyMarks.forEach(({ mesh, at, miss }, lane) => {
      if (!mesh.visible) return;
      const p = Math.max(0, (perfNow - at) / (miss ? 340 : 190));
      if (p >= 1) {
        mesh.visible = false;
        return;
      }
      const g = this.geometry.lanes[lane];
      const shrink = miss || this.stillMotion ? 1 : 1 - p * p;
      mesh.scale.set(Math.min(g.width, 2.4) * (miss ? 0.54 : 0.84) * shrink, 1, 0.095 * this.stretch);
      mesh.position.set(g.x, 0.07, this.judgeZ + (g.over ? 0.63 : 0.38) * this.stretch);
      mesh.material.opacity = (this.reducedFlash ? 0.6 : 0.94) * Math.min(1, (1 - p) * 2);
    });
    for (const h of this.hits) if (h.mesh.visible) this.drawHit(h, perfNow);
    for (const f of this.flashes) if (f.mesh.visible) this.drawSideFlash(f, perfNow);
    for (const f of this.lineFlashes) if (f?.mesh.visible) this.drawLineFlash(f, perfNow);
  }

  /**
   * The flash on a lane's judge line at a hit: there in the frame the hit is drawn in, at its brightest,
   * and gone FLASH_MS later (see PUNCH). In the colour the hit's effect is drawn in: `color`, or the colour
   * of its sheet's own light (MediaTexture.tone); as bright and as white as the hit is hot.
   */
  private lineFlash(lane: number, color: number, perfNow: number, heat: number): void {
    const f = this.lineFlashes[lane];
    if (!f) return;
    const burst = this.flipbook ? this.art.hitBurst : undefined;
    f.material.color.copy(f.light.setHex(burst?.spec.plain ? burst.spec.tone ?? 0xffffff : color));
    if (this.hitSheet?.plain) f.material.color.lerp(WHITE, PLAIN_WHITE);
    f.gain = 0.6 + 0.4 * heat;
    f.share = 1;
    f.heat = heat;
    f.start = perfNow;
    f.mesh.visible = true;
    this.drawLineFlash(f, perfNow);
  }

  private drawLineFlash(f: EffectQuad, perfNow: number): void {
    const p = Math.max(0, perfNow - f.start) / FLASH_MS;
    if (p >= 1) {
      f.mesh.visible = false;
      return;
    }
    const g = this.geometry.lanes[f.lane];
    // as deep as the hits' size has it (작게 shallower, 크게 deeper, as a side lane's flash)
    const depth = Math.min(g.width, 1.6) * FLASH_DEPTH * (this.flashDepth / SIDE_FLASH) * this.stretch;
    f.mesh.scale.set(g.width, 1, depth);
    f.mesh.position.set(g.x, 0.03, this.judgeZ + depth * (0.5 - FLASH_LINE));
    // (the light is added in linear light: a third of it still looks more than half as bright, so it falls fast)
    f.material.opacity = FLASH_GAIN * f.gain * f.share * (1 - p) ** 3 * (1 - 0.78 * this.mask.impact[f.lane]);
    if (f.blend) f.blend.hot.value = hitHeat(perfNow - f.start, f.heat) * f.share;
  }

  /** A lane's flash on the judge line (lineFlash): one picture for all, no frames. */
  private lineFlashQuad(texture: THREE.Texture): EffectQuad {
    const blend = { step: new THREE.Vector2(), mix: { value: 0 }, hot: { value: 1 } };
    const material = lightMaterial({ map: texture, transparent: true, depthWrite: false, depthTest: false, fog: false }, FLASH_CORE, blend);
    const mesh = new THREE.Mesh(this.flatGeometry, material);
    mesh.renderOrder = 9.95;
    mesh.visible = false;
    this.scene.add(mesh);
    return { mesh, texture, material, light: new THREE.Color(), start: 0, lane: this.lineFlashes.length, size: 1, gain: 1, share: 1, heat: 1, punch: false, blend, layers: null };
  }

  /** Shows a flipbook's quad at `frame` (a frame and a share of the way to the next: the two are mixed). */
  private showFrame(h: EffectQuad, book: Flipbook, frame: number): void {
    const at = flipbookBlendInto(book, frame, this.blendAt);
    h.texture.offset.set(at.offset[0], at.offset[1]);
    if (!h.blend) return;
    h.blend.step.set(at.step[0], at.step[1]);
    h.blend.mix.value = at.mix;
  }

  /**
   * A hit of a side lane laid over the keys: a flash across its half on the judge line, with light
   * rising a short way up it, that fades out as a hit effect does (the hit's own effect is a lane's
   * size). It is added under the keys' own effects, which show over it in a chord.
   */
  private sideFlash(lane: number, color: number, perfNow: number): void {
    let f = this.flashes.find((x) => !x.mesh.visible);
    if (!f) {
      f = this.flashQuad();
      this.flashes.push(f);
    }
    f.material.color.copy(f.light.setHex(color));
    f.share = 1;
    f.start = perfNow;
    f.lane = lane;
    f.mesh.visible = true;
    this.drawSideFlash(f, perfNow);
  }

  private drawSideFlash(f: EffectQuad, perfNow: number): void {
    const p = (perfNow - f.start) / EFFECT_MS;
    if (p >= 1) {
      f.mesh.visible = false;
      return;
    }
    const g = this.geometry.lanes[f.lane];
    const dim = this.reducedFlash ? this.artEffects.reducedFlashOpacity : 1;
    // its light rises a little further up the track as it fades
    const depth = this.flashDepth * (1 + 0.3 * p) * this.stretch;
    f.mesh.scale.set(g.width * SIDE_SPAN, 1, depth);
    f.mesh.position.set(g.x, 0.03, this.judgeZ + depth * (0.5 - SIDE_FLASH_LINE));
    f.material.opacity = dim * f.share * (1 - p) * (1 - 0.92 * this.mask.impact[f.lane]);
  }

  /** The flash lying across a half at the judge line (a side lane's hit or hold over the keys): one picture for all, no frames. */
  private flashQuad(): EffectQuad {
    const texture = this.sideTexture('flash');
    const material = tintMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
      fog: false,
    });
    const mesh = new THREE.Mesh(this.flatGeometry, material);
    mesh.renderOrder = 9.9;
    mesh.visible = false;
    this.scene.add(mesh);
    return { mesh, texture, material, light: new THREE.Color(), start: 0, lane: 0, size: 1, gain: 1, share: 1, heat: 1, punch: false, blend: null, layers: null };
  }

  /**
   * A hit plays its frames once, from its brightest (Flipbook.peak), lying on the track at the judge line;
   * then its quad is free again. It starts PUNCH larger and is back to its size PUNCH_MS later.
   */
  private drawHit(h: EffectQuad, perfNow: number): void {
    const burst = this.flipbook ? this.art.hitBurst : undefined;
    const book = burst?.spec.flipbook;
    const frames = book?.frames ?? this.hitSheet?.frames ?? 16;
    const elapsed = Math.max(0, perfNow - h.start);
    if (h.layers && burst) return this.drawLayeredHit(h, burst.spec, elapsed);
    const frame = book ? hitFrame(book, elapsed) : (elapsed / EFFECT_MS) * frames;
    if (frame >= frames) {
      h.mesh.visible = false;
      return;
    }
    const g = this.geometry.lanes[h.lane];
    const w = Math.min(g.width, 1.6);
    const p = frame / frames;
    const dim = this.reducedFlash ? this.artEffects.reducedFlashOpacity : 1;
    const punch = this.hitScale(h, elapsed);
    const rp = this.mask.impact[h.lane];
    if (book) {
      this.showFrame(h, book, frame);
      if (h.blend) h.blend.hot.value = hitHeat(elapsed, h.heat) * h.share;
      // a frame has room round the effect (its span): the effect itself is BURST_SIZE lanes
      const size = w * BURST_SIZE * FX_SCALE * (this.reducedFlash ? this.artEffects.reducedFlashScale : 1) * this.fxFit.burst * (burst?.spec.span ?? 1) * h.size * punch * (1 - 0.32 * rp);
      const depth = size * this.stretch;
      h.mesh.scale.set(size, 1, depth);
      // the judge line crosses the sheet at its anchor (the middle unless it says)
      h.mesh.position.set(g.x, 0.03, this.judgeZ + depth * ((burst?.spec.anchorY ?? 0.5) - 0.5));
      // the sheet fades by itself; its last frames fade out too, so the effect does not cut off
      h.material.opacity = dim * h.gain * h.share * Math.min(1, (1 - p) / 0.3) * (1 - 0.68 * rp);
      return;
    }
    const sheet = this.hitSheet as EffectSheet;
    const [u, v] = sheetOffsetInto(sheet, frame, this.uv);
    h.texture.offset.set(u, v);
    const scale = (this.reducedFlash ? 0.8 : 1) * this.fxFit.hit * h.size * punch * (1 - 0.28 * rp);
    const across = sheet.size[0] * w * HIT_SIZE * scale;
    const depth = sheet.size[1] * w * HIT_SIZE * scale * this.stretch;
    h.mesh.scale.set(across, 1, depth);
    h.mesh.position.set(g.x, 0.03, this.judgeZ + depth * (0.5 - sheet.centre));
    h.material.opacity = dim * h.gain * h.share * (1 - 0.68 * rp);
  }

  /** How large a hit is `elapsed` ms after it, of its own size: PUNCH larger at first, smaller as one of a chord. */
  private hitScale(h: EffectQuad, elapsed: number): number {
    const punch = h.punch ? 1 + PUNCH * (1 - Math.min(1, elapsed / PUNCH_MS)) ** 2 : 1;
    return punch * (1 - CHORD_SHRINK * (1 - h.share));
  }

  /** A hit drawn from layers (layerFx.ts): as large as a sheet's, in a quad LAYER_ROOM larger for its layers to grow into. */
  private drawLayeredHit(h: EffectQuad, spec: MediaTexture, elapsed: number): void {
    if (elapsed >= LAYER_BURST_MS || !h.layers) {
      h.mesh.visible = false;
      return;
    }
    setPoses(h.layers, burstPoses(elapsed, spec.layers as LayerSpec));
    h.layers.hot.value = hitHeat(elapsed, h.heat) * h.share;
    const g = this.geometry.lanes[h.lane];
    const w = Math.min(g.width, 1.6);
    const dim = this.reducedFlash ? this.artEffects.reducedFlashOpacity : 1;
    const punch = this.hitScale(h, elapsed);
    const rp = this.mask.impact[h.lane];
    const size = w * BURST_SIZE * FX_SCALE * (this.reducedFlash ? this.artEffects.reducedFlashScale : 1) * this.fxFit.burst * (spec.span ?? 1) * h.size * punch * (1 - 0.32 * rp);
    const depth = size * this.stretch;
    h.mesh.scale.set(size * LAYER_ROOM, 1, depth * LAYER_ROOM);
    h.mesh.position.set(g.x, 0.03, this.judgeZ + depth * ((spec.anchorY ?? 0.5) - 0.5));
    h.material.opacity = dim * h.gain * h.share * (1 - 0.68 * rp);
  }

  /**
   * A quad lying on the track that shows one frame of a sheet (its own copy of the texture). Nothing
   * cuts it: a wide effect on an outer lane reaches past the rails, and the whole of it shows.
   * `core`: how bright a flipbook's light must be to stay white (see lightMaterial).
   */
  private effectQuad(source: THREE.Texture, book: { cols: number; rows: number } | null, core: number, spec?: MediaTexture): EffectQuad {
    const texture = this.own(source.clone());
    if (spec?.layers) return this.layerQuad(texture, spec, core);
    if (book) texture.repeat.set(1 / book.cols, 1 / book.rows);
    // code sheets are tint pictures; a flipbook texture is light on black
    const params: THREE.MeshBasicMaterialParameters = {
      map: texture,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
      fog: false,
    };
    const blend = source !== this.hitSheet?.texture ? { step: new THREE.Vector2(), mix: { value: 0 }, hot: { value: 1 } } : null;
    const material = blend ? lightMaterial(params, core, blend) : this.hitSheet?.plain ? new THREE.MeshBasicMaterial(params) : tintMaterial(params);
    const mesh = new THREE.Mesh(this.flatGeometry, material);
    mesh.renderOrder = 10;
    mesh.visible = false;
    this.scene.add(mesh);
    return { mesh, texture, material, light: new THREE.Color(), start: 0, lane: 0, size: 1, gain: 1, share: 1, heat: 1, punch: false, blend, layers: null };
  }

  /** A quad of a hit drawn from still layers (layerFx.ts): the whole atlas, its cells picked in the shader. */
  private layerQuad(texture: THREE.Texture, spec: MediaTexture, core: number): EffectQuad {
    const atlas = spec.layers as LayerSpec;
    const layers = layerUniforms(atlas);
    // (half a pixel of a cell: a layer's edge never reads its neighbour's)
    const inset = 0.5 / (spec.size[0] / atlas.cols);
    const material = layerMaterial({ map: texture, transparent: true, depthWrite: false, depthTest: false, fog: false }, core, layers, inset);
    const mesh = new THREE.Mesh(this.flatGeometry, material);
    mesh.renderOrder = 10;
    mesh.visible = false;
    this.scene.add(mesh);
    return { mesh, texture, material, light: new THREE.Color(), start: 0, lane: 0, size: 1, gain: 1, share: 1, heat: 1, punch: false, blend: null, layers };
  }

  private drawFever(frame: TrackFrame): void {
    const { active, multiplier, remaining } = frame.fever;
    const overlay = this.feverOverlay.material as THREE.MeshBasicMaterial;
    this.feverOverlay.visible = active;
    const tint = FEVER_COLORS[Math.min(5, Math.max(2, multiplier))] ?? FEVER_COLORS[2];
    if (active) {
      overlay.color.setHex(tint);
      // steady (a pulse of its own, off the beat, only distracts); it fades out over the last
      // fifth of the fever so its end is readable
      overlay.opacity = FEVER_TINT * Math.min(1, remaining * 5);
    }
    const shown = active ? tint : null;
    if (shown === this.feverShown) return;
    this.feverShown = shown;
    for (const [m, idle, lit] of this.borderMaps) m.map = shown === null ? idle : lit;
    this.judgeGlowMaterial.color.setHex(shown ?? hex(judgeOf(this.style.deck).glow));
  }

  /** A frame's look in FEVER (`lit`) shown through a band along `axis` that sweepBorders moves (SWEEP_SHARE of the frame long). */
  private sweepMaterial(lit: THREE.Texture, axis: 'u' | 'v', flip: boolean): THREE.MeshBasicMaterial {
    const band = this.own(bandTexture(axis));
    if (axis === 'v') band.repeat.set(1, 1 / SWEEP_SHARE);
    else band.repeat.set(1 / SWEEP_SHARE, 1);
    this.sweeps.push({ band, axis, flip });
    return new THREE.MeshBasicMaterial({ map: lit, alphaMap: band, transparent: true, opacity: this.reducedFlash ? 0.45 : 0.9, depthWrite: false });
  }

  /**
   * The frames' sweep: once a bar (every other bar under 번쩍임 줄이기, and dimmer: sweepMaterial)
   * the band runs from the track's far end down to the gear, starting and ending past them.
   */
  private sweepBorders(c: BeatClock): void {
    if (this.sweeps.length === 0) return;
    if (this.stillMotion) {
      for (const s of this.sweeps) {
        if (s.axis === 'v') s.band.offset.set(0, -1);
        else s.band.offset.set(-1, 0);
      }
      return;
    }
    const p = this.reducedFlash ? (c.bar / 2) - Math.floor(c.bar / 2) : c.bar - Math.floor(c.bar);
    // the band's middle, 1 at the far end: from a band past it to a band past the near end
    const at = 1 + SWEEP_SHARE - p * (1 + 2 * SWEEP_SHARE);
    for (const s of this.sweeps) {
      const c0 = s.flip ? 1 - at : at;
      if (s.axis === 'v') s.band.offset.set(0, 0.5 - c0 * s.band.repeat.y);
      else s.band.offset.set(0.5 - c0 * s.band.repeat.x, 0);
    }
  }

  /** The judge line's hot spots: glows running along it, each its own way (shimmerJudge). */
  private buildJudgeShine(): void {
    this.judgeGlowBase = this.judgeGlowMaterial.opacity;
    this.judgeGlowDepth = this.judgeGlow.scale.z;
    for (const s of SHINES) {
      const shine = new THREE.Mesh(
        this.flatGeometry,
        new THREE.MeshBasicMaterial({ map: this.glowTexture, color: this.judgeGlowMaterial.color, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }),
      );
      shine.scale.set(s.length, 1, (GEAR_JUDGE.height + 2 * shadowReach(GEAR_JUDGE.blur)) * PX * 0.85);
      shine.position.set(0, LINE_Y + 0.0002, 0);
      shine.renderOrder = 9.53;
      this.judgeGroup.add(shine);
      this.judgeShines.push(shine);
    }
  }

  /**
   * The judge line as a laser: its glow flickering and its breadth wavering (slowly and less under
   * 번쩍임 줄이기), and hot spots running along it both ways; its line as it is.
   */
  private shimmerJudge(c: BeatClock, audioBass = 0): void {
    const glow = this.judgeGlowMaterial;
    if (this.stillMotion) {
      glow.opacity = this.judgeGlowBase * 0.86;
      this.judgeGlow.scale.z = this.judgeGlowDepth;
      for (const shine of this.judgeShines) {
        (shine.material as THREE.MeshBasicMaterial).opacity = 0;
      }
      return;
    }
    const t = c.seconds;
    const calm = this.reducedFlash;
    const bassLift = calm ? 0 : Math.max(0, Math.min(1, audioBass)) * 0.14;
    const wave = (hz: number, phase = 0) => Math.sin(2 * Math.PI * hz * t + phase);
    const flicker = calm ? 0.05 * wave(0.5) : 0.13 * wave(7.3) + 0.09 * wave(11.9, 1.3) + 0.08 * wave(2.7, 0.4);
    glow.opacity = Math.min(1, this.judgeGlowBase * (0.86 + flicker + bassLift));
    this.judgeGlow.scale.z = this.judgeGlowDepth * (1 + (calm ? 0.03 * wave(0.5) : 0.1 * wave(1.9) + 0.05 * wave(5.3, 0.7) + bassLift * 0.4));
    SHINES.forEach((s, i) => {
      const shine = this.judgeShines[i];
      const at = t / s.period + s.phase;
      const run = at - Math.floor(at);
      // within the line: its glow never spills past the line's ends
      shine.position.x = s.dir * (run - 0.5) * (this.geometry.width - s.length * 0.7);
      const material = shine.material as THREE.MeshBasicMaterial;
      material.color.copy(glow.color);
      material.opacity = (calm ? 0.2 * s.peak : s.peak) * Math.sin(Math.PI * run);
    });
  }

  private buildTrack(): void {
    const { width, length, lanes } = this.geometry;
    const base = new THREE.PlaneGeometry(width + 0.3, length + TRACK_TAIL, 1, 24).rotateX(-Math.PI / 2);
    base.translate(0, 0, (TRACK_TAIL - length) / 2);
    const pos = base.getAttribute('position');
    const colors = new Float32Array(pos.count * 3);
    const c = new THREE.Color();
    // near to far as the sheets' CSS gradient runs: in sRGB
    const near = new THREE.Color(hex(this.skin.colors.trackNear)).convertLinearToSRGB();
    const far = new THREE.Color(hex(this.skin.colors.trackFar)).convertLinearToSRGB();
    for (let i = 0; i < pos.count; i++) {
      const depth = Math.min(1, Math.max(0, -pos.getZ(i) / length));
      c.copy(near).lerp(far, depth).convertSRGBToLinear();
      c.toArray(colors, i * 3);
    }
    base.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const track = new THREE.Mesh(base, this.floorMaterial);
    // (before the stage's own lights: those that run under the track stay behind it by their depth)
    track.renderOrder = -2;
    this.scene.add(track);
    // the gear's picture laid very faintly over the lanes (deckArt.GEAR_FLOORS), from the far end to the
    // judge line and its last row on from there under the gear: over the floor, under the lanes' tints,
    // the dividers and everything that moves
    if (GEAR_FLOORS[this.style.deck]) {
      const canvas = paintCanvas();
      [canvas.width, canvas.height] = FLOOR_PICTURE_PX;
      const map = this.own(new THREE.CanvasTexture(canvas));
      map.colorSpace = THREE.SRGBColorSpace;
      map.anisotropy = 8;
      // the picture as long as the track, its last row at the judge line (setCovers: LIFT moves it) and on from there
      map.repeat.set(1, (length + TRACK_TAIL) / length);
      map.offset.set(0, -TRACK_TAIL / length);
      this.floorMap = map;
      this.floorCanvas = canvas;
      this.floorPainted = '';
      this.paintFloor();
      const picture = new THREE.Mesh(this.flatGeometry, new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, clippingPlanes: this.floorClip }));
      picture.scale.set(width, 1, length + TRACK_TAIL);
      picture.position.set(0, 0.003, (TRACK_TAIL - length) / 2);
      picture.renderOrder = 0.5;
      this.scene.add(picture);
    }

    const strip = (x: number, w: number, color: number, opacity: number, order = 1) => {
      const mesh = this.flat(color, opacity, order);
      mesh.scale.set(w, 1, length + TRACK_TAIL);
      mesh.position.set(x, 0.005, (TRACK_TAIL - length) / 2);
      const material = mesh.material as THREE.MeshBasicMaterial;
      material.clippingPlanes = this.floorClip;
      return material;
    };
    // the lane colour shows faintly under coloured lanes (white ones stay the track's); side lanes
    // laid over the keys have no floor of their own
    const floorLanes = lanes.filter((lane) => !lane.over);
    floorLanes.forEach((lane) => {
      const tint = lane.kind === 'side' ? SIDE_TINT : lane.kind === 'key' && lane.color === 'white' ? 0 : LANE_TINT;
      if (tint > 0) this.floorTints.push({ lane: lane.index, material: strip(lane.x, lane.width, this.laneColors[lane.index], tint) });
    });
    for (let i = 1; i < floorLanes.length; i++) {
      const sideEdge = floorLanes[i].kind === 'side' || floorLanes[i - 1].kind === 'side';
      strip(floorLanes[i].x - floorLanes[i].width / 2, sideEdge ? 0.05 : 0.025, 0xffffff, DIVIDER_LIGHT);
    }
    this.buildRails();
  }

  /**
   * Paints the gear's picture over the lanes (deckArt.GEAR_FLOORS) for the camera as it frames them: as the default
   * camera needs it, and for another one its rows then moved to where that camera shows them as far up the lanes
   * (deckArt.FloorView, floorViewOf), so the picture fills the lanes alike whichever camera is picked. Painted
   * again only when the camera, a preview's field of view or LIFT changes: nothing is done frame by frame.
   */
  private paintFloor(): void {
    const floor = GEAR_FLOORS[this.style.deck];
    const [canvas, map] = [this.floorCanvas, this.floorMap];
    if (!floor || !canvas || !map) return;
    const painted = JSON.stringify([this.pose, this.baseFov, this.judgeZ]);
    if (painted === this.floorPainted) return;
    this.floorPainted = painted;
    this.trail.note('floor:paint');
    const { width, length } = this.geometry;
    const [w, h] = [canvas.width, canvas.height];
    // round things in it are drawn longer along the track, as the notes' marks are (the picture's px
    // are not square on the track, and the camera flattens it)
    const st = (h / length / (w / width)) * NOTE_STRETCH;
    const g = context2d(canvas);
    g.clearRect(0, 0, w, h);
    const view = floorViewOf(cameraPose(HUD_CAMERA), this.pose, this.baseFov, this.aspect, this.judgeZ, this.geometry);
    if (!view) floor(g, w, h, st);
    else {
      const source = paintCanvas();
      [source.width, source.height] = [w, h];
      floor(context2d(source), w, h, st, view);
      // the row of the default camera's picture that comes to lie at this picture's row `y`
      const from = (y: number) => h * (1 - view.asDefault(1 - y / h));
      g.imageSmoothingQuality = 'high';
      for (let y = 0; y < h; y += FLOOR_BAND) {
        const [top, end] = [from(y), from(y + FLOOR_BAND)];
        g.drawImage(source, 0, top, w, Math.max(end - top, 0.01), 0, y, w, FLOOR_BAND);
      }
    }
    map.needsUpdate = true;
  }

  /**
   * The track's borders, its two edges from the far end past the gear: the gear's frame
   * (styleArt.borderLookOf), as wide as it is, a picture repeating down them that changes in FEVER
   * (its lights lit) and a band of that light running down it on every bar (sweepBorders), standing
   * as a wall beside the lanes (buildWall).
   */
  private buildRails(): void {
    const { width, length } = this.geometry;
    const look = this.borderLook;
    const railPx = this.railPx;
    const tile = look.tile;
    const w = railPx * PX;
    // the frame stands as a wall beside the lanes, its top this high
    const lift = this.wallLift;
    for (const side of [-1, 1] as const) {
      const x = side * (width / 2 + w / 2);
      const z = (TRACK_TAIL - length) / 2;
      const repeat = (length + TRACK_TAIL) / (tile * PX);
      const map = this.own(borderTexture(look, railPx, tile, side));
      map.repeat.set(1, repeat);
      const material = new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false });
      const mesh = new THREE.Mesh(this.flatGeometry, material);
      mesh.scale.set(w, 1, length + TRACK_TAIL);
      mesh.position.set(x, 0.006 + lift, z);
      mesh.renderOrder = 1;
      this.scene.add(mesh);
      const lit = this.own(borderTexture(look, railPx, tile, side, true));
      lit.repeat.set(1, repeat);
      this.borderMaps.push([material, map, lit]);
      const sweep = new THREE.Mesh(this.flatGeometry, this.sweepMaterial(lit, 'v', false));
      sweep.scale.copy(mesh.scale);
      sweep.position.set(x, mesh.position.y + 0.0003, z);
      sweep.renderOrder = 1.01;
      this.scene.add(sweep);
      if (lift > 0) this.buildWall(look, side, lift, tile, z);
    }
  }

  /** How high the gear's frame stands beside the lanes (world units). */
  private get wallLift(): number {
    return this.borderLook.height * PX;
  }

  /**
   * The gear's frame on `side` standing `lift` high: its inner face down to the track at the
   * lanes' edge (paintFace: the left one turned from the light, the right one toward it), with a
   * look of its own in FEVER, and the shade the wall throws on the lanes, the light coming from the
   * top-left: the left one's across them, a dark line at the right one's foot. All of it drawn
   * under the notes and bar lines (renderOrder), the deck painting its own shade (deckArt.wallShade).
   */
  private buildWall(look: SideLook, side: -1 | 1, lift: number, tile: number, z: number): void {
    const { width, length } = this.geometry;
    const along = length + TRACK_TAIL;
    const faceTexture = (lit: boolean): PaintTexture => {
      const canvas = paintCanvas();
      canvas.width = Math.max(2, Math.round(tile * BORDER_SCALE));
      canvas.height = Math.max(2, Math.round((lift / PX) * BORDER_SCALE));
      paintFace(context2d(canvas), canvas.width, canvas.height, look, side, BORDER_SCALE, lit);
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.wrapS = THREE.MirroredRepeatWrapping;
      texture.anisotropy = 8;
      texture.repeat.set(along / (tile * PX), 1);
      return this.own(texture);
    };
    const map = faceTexture(false);
    const material = new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false });
    // a plane turned to face the lanes: its width runs along the track, its height up the wall
    const face = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
    face.rotation.y = side < 0 ? Math.PI / 2 : -Math.PI / 2;
    face.scale.set(along, lift, 1);
    face.position.set((side * width) / 2, lift / 2, z);
    face.renderOrder = 0.98;
    this.scene.add(face);
    const lit = faceTexture(true);
    this.borderMaps.push([material, map, lit]);
    // the face's u runs to the far end on the left wall, to the near end on the right one
    const sweep = new THREE.Mesh(face.geometry, this.sweepMaterial(lit, 'u', side > 0));
    sweep.rotation.copy(face.rotation);
    sweep.scale.copy(face.scale);
    sweep.position.set(face.position.x - side * 0.0003, face.position.y, face.position.z);
    sweep.renderOrder = 0.985;
    this.scene.add(sweep);
    const reach = side < 0 ? lift * 1.4 : lift * 0.35;
    const shade = this.own(gradientTexture(side < 0 ? [[0, 'rgba(0,0,0,0.42)'], [1, 'rgba(0,0,0,0)']] : [[0, 'rgba(0,0,0,0)'], [1, 'rgba(0,0,0,0.3)']]));
    const strip = new THREE.Mesh(this.flatGeometry, new THREE.MeshBasicMaterial({ map: shade, transparent: true, depthWrite: false, clippingPlanes: this.floorClip }));
    strip.scale.set(reach, 1, along);
    strip.position.set(side * (width / 2 - reach / 2), 0.0062, z);
    strip.renderOrder = 1.25;
    this.scene.add(strip);
  }

  /**
   * How far under the middle of the unlifted judge line the deck starts (plane px): 3 px under the line
   * (judgeFit times, as the line is), then the gap where the lanes run on (DECK_GAP). A line lowered
   * further than that gap (판정선 위치 under −12 %) takes the deck down with it, so the line is on the
   * gear and never under it: at −20 % (GEAR_JUDGE.gap) the deck is where it always was at that setting.
   */
  private get deckOffset(): number {
    const lowered = Math.min(GEAR_JUDGE.gap, Math.max(0, this.judgeZ / PX));
    return (GEAR_JUDGE.height / 2 + 3) * this.judgeFit + Math.max(DECK_GAP, lowered);
  }

  /**
   * The judge line, thick and red with a light core down its middle (GEAR_JUDGE), and its glow above
   * and below it, all of it showing in the gap over the deck. Transparent so it sorts after the
   * covers (renderOrder) and stays on top of them.
   */
  private buildJudgementLine(): THREE.Mesh {
    const { width } = this.geometry;
    const j = judgeOf(this.style.deck);
    const line = new THREE.Mesh(this.flatGeometry, new THREE.MeshBasicMaterial({ color: hex(j.line), transparent: true, depthWrite: false }));
    // between the rails: it never runs over the gear's edges
    line.scale.set(width, 1, j.height * PX);
    line.position.set(0, LINE_Y, 0);
    line.renderOrder = 9.5;
    this.judgeGroup.add(line);
    // a crisp high-energy optical filament down the laser bar's middle
    const core = new THREE.Mesh(this.flatGeometry, new THREE.MeshBasicMaterial({ color: hex(j.core), transparent: true, depthWrite: false }));
    core.scale.set(width, 1, j.height * 0.34 * PX);
    core.position.set(0, LINE_Y, 0);
    // over the hits' lights (flares 10.6): they cover what they lie on (LIGHT_OVER), and the line would be cut at each
    core.renderOrder = 10.7;
    this.judgeGroup.add(core);
    // CNC anodized laser emitter end-cap brackets mounted flush at both rail junctions (0px line shift)
    const emitterTex = this.own(judgeEmitterTexture(j.line, j.core));
    const emitterMat = new THREE.MeshBasicMaterial({ map: emitterTex, transparent: true, depthWrite: false, fog: false });
    for (const side of [-1, 1] as const) {
      const cap = new THREE.Mesh(this.flatGeometry, emitterMat);
      cap.scale.set(0.36, 1, j.height * 2.15 * PX);
      cap.rotation.y = side < 0 ? 0 : Math.PI;
      cap.position.set(side * (width / 2 - 0.08), LINE_Y + 0.0005, 0);
      cap.renderOrder = 9.54;
      this.judgeGroup.add(cap);
    }
    this.scene.add(this.judgeGroup);
    // the sheets' box-shadow (0 0 <blur>px at 80 %) above and below the line
    const glow = new THREE.Mesh(
      this.flatGeometry,
      tintMaterial({
        map: this.own(judgeGlowTexture(width / PX, j.height, j.blur, 0.8)),
        color: hex(j.glow),
        transparent: true,
        opacity: this.reducedFlash ? 0.6 : 1,
        depthWrite: false,
        fog: false,
      }),
    );
    glow.scale.set(width, 1, (j.height + 2 * shadowReach(j.blur)) * PX);
    glow.position.set(0, LINE_Y, 0);
    glow.renderOrder = 9.45;
    this.judgeGroup.add(glow);
    return glow;
  }

  private buildBeams(): void {
    this.geometry.lanes.forEach((lane) => {
      const mat = createKeyBeamMaterial(this.vfxTextures, this.laneColors[lane.index], lane.index, Boolean(lane.over), this.reducedFlash);
      this.beamMats.push(mat);
      const beam = new THREE.Mesh(this.flatGeometry, mat);
      beam.scale.set(lane.width * 0.96, 1, Math.max(this.beamLength, 1e-3));
      beam.position.set(lane.x, 0.04, this.judgeZ - this.beamLength / 2);
      // under the notes, as the sheets draw it: a pressed lane never washes its notes out
      beam.renderOrder = 2.5;
      beam.visible = false;
      this.scene.add(beam);
      this.beams.push(beam);
      this.beamUnder.push(this.geometry.lanes.map((other) => Math.abs(other.x - lane.x) < (other.width + lane.width) / 2 - 1e-5));
      this.beamLevels.push(0);
      // what a held long note shows: the hit's hold flipbook over a glow, or the start of its hit
      // effect (a side lane over the keys: as large as its half, over a band across it), and the
      // light flowing down the note into the line
      const hold = this.flipbook ? this.art.hitHold : undefined;
      const source = hold?.texture ?? this.hitSheet?.texture;
      if (source) this.holds.push(this.effectQuad(source, hold ? hold.spec.flipbook ?? null : this.hitSheet, 0.7, hold?.spec));
      this.bands.push(source && lane.over ? this.flashQuad() : null);
      const burst = this.art.hitBurst;
      // (a hold flipbook with a core of its own takes none of the burst's)
      if (hold?.spec.flipbook && !hold.spec.cored && burst?.spec.flipbook) this.holdCores.push(this.effectQuad(burst.texture, burst.spec.flipbook, 0.8));
      this.tickAt.push(-Infinity);
      this.tickBurstAt.push(-Infinity);
      this.heldFar.push(null);
      if (source && !lane.over) this.flows[lane.index] = this.flowQuad();
    });
  }

  /**
   * The deck under the judge line, its picture painted in layoutDeck. It is drawn after what runs under it (renderOrder) and over it whatever the depth buffer holds:
   * the track's long strips reach behind the camera, and their depth near it can come out nearer
   * than the deck's, a few hundredths over them. Its own depth hides the judge line's halo under it.
   * Its picture is opaque, and the stage behind shows through all of it alike (DECK_CLEAR).
   */
  private buildDeck(): THREE.Mesh {
    const material = clearTo(new THREE.MeshBasicMaterial({ fog: false, depthFunc: THREE.AlwaysDepth }), DECK_CLEAR);
    const deck = new THREE.Mesh(this.flatGeometry, material);
    deck.renderOrder = 9.05;
    this.scene.add(deck);
    return deck;
  }

  /**
   * Puts the deck under the judge line, as deep as the camera shows (and more, for a tilted camera).
   * It stays where it is (the unlifted line at z 0): LIFT raises the line away from it and covers the
   * lanes between them, as SUDDEN+ covers the far end. Its picture is painted for that room in a later
   * frame (see DECK_SETTLE_FRAMES).
   */
  private layoutDeck(): void {
    if (!this.deck) return;
    this.fitNoteDepth();
    const { width } = this.geometry;
    // the judge line and the gap under it as deep on the screen in every camera: drawn longer along
    // the track where the camera flattens it, as round things on the deck are (deckStretch)
    this.judgeFit = Math.max(1, Math.round((0.85 / this.trackAspect(this.judgeZ) / PERSPECTIVE_STRETCH) * 20) / 20);
    this.judgeGroup.scale.z = this.judgeFit;
    const top = this.deckOffset * PX;
    this.nearClip.constant = this.hiddenCut ?? notesEndZ(this.judgeZ, this.deckOffset * PX);
    // LIFT's cover over the lanes from the gap under the raised line down to the gear
    this.span(this.liftCover, this.judgeZ + this.deckOffset * PX, top, this.judgeZ < 0);
    const shown = Math.max(this.screenBottomZ(), top + 0.4) - top;
    const room = Math.max(DECK_STEP, Math.floor(shown / PX / DECK_STEP) * DECK_STEP) * PX;
    const depth = room + 2 + DECK_STEP * PX;
    this.deck.scale.set(width, 1, depth);
    this.deck.position.set(0, DECK_Y, top + depth / 2);
    this.deckTopZ = top;
    this.deckClip.constant = top + FLOOR_UNDER_DECK;
    this.planeVersion++;
    // round things on the deck look round, drawn longer along the track where the camera flattens it
    const stretch = deckStretch(Math.round(room / PX), (band) => 0.85 / this.trackAspect(top + STRETCH_TOP * PX + (band * PX) / 2));
    this.readouts = deckReadouts(this.style.deck, { width: width / PX, room: room / PX, stretch, shown: shown / PX }, this.panelled);
    // a skin's panel is laid as deep as the screen shows the deck (deckArt.panelSpan): to half a px
    const painted = `${Math.round(room / PX)}|${stretch}|${Math.round((shown / PX) * 2)}`;
    if (painted !== this.deckPainted) {
      this.deckPainted = painted;
      this.deckPending = { room, depth, stretch, shown };
      this.deckWait = 0;
    }
    // effects lying on the track are drawn longer where the camera flattens it
    this.stretch = Math.min(2.6, Math.max(1, EFFECT_ASPECT / this.trackAspect(this.judgeZ)));
  }

  /**
   * The notes that are no bar (the companies' marks) as deep as keeps their shape at the judge line for this camera and screen
   * (see noteDepthOf), in steps, so a window being resized paints their pictures again only now and
   * then: a new depth drops the pictures made for the old one.
   */
  private fitNoteDepth(): void {
    const depth = noteDepthOf(this.style.note, this.barDepth, this.keyLane.width * NOTE_WIDTH, 1 / this.trackAspect(this.judgeZ));
    const stepped = Math.round(depth / NOTE_DEPTH_STEP) * NOTE_DEPTH_STEP;
    if (Math.abs(stepped - this.noteDepth) < 1e-9) return;
    this.noteDepth = stepped;
    this.laneDepths = this.lanesDeep(stepped);
    this.sideNoteDepth = stepped + 2 * SIDE_EDGE;
    this.noteReach = this.deepestNote() / 2;
    this.dropNotePictures();
  }

  /** A key lane: the notes of the others are drawn after its. */
  private get keyLane(): LaneGeom {
    return this.geometry.lanes.find((l) => l.kind === 'key') ?? this.geometry.lanes[0];
  }

  /** Each lane's notes' depth for key notes `depth` deep (see laneDepthOf). */
  private lanesDeep(depth: number): number[] {
    return this.geometry.lanes.map((l) => laneDepthOf(this.style.note, depth, l.width / this.keyLane.width, this.barDepth));
  }

  /** The deepest note on the track: a note is in view once its time is half this past the track's far end. */
  private deepestNote(): number {
    return Math.max(...this.geometry.lanes.map((l, i) => (l.over ? this.sideNoteDepth : this.laneDepths[i])));
  }

  /** Whether the deck has a picture yet (the first is painted at once). */
  private get deckPictured(): boolean {
    return Boolean((this.deck.material as THREE.MeshBasicMaterial).map);
  }

  /** The deck's picture: the gear's plate for `room` of it on the screen. */
  private paintDeckPicture(d: DeckLayout): void {
    this.deckPending = null;
    this.trail.note('deck:paint');
    const { width, lanes } = this.geometry;
    const canvas = paintCanvas();
    const scale = Math.min(DECK_PICTURE, 2048 / (width / PX), 2048 / (d.depth / PX));
    canvas.width = Math.round((width / PX) * scale);
    canvas.height = Math.round((d.depth / PX) * scale);
    // opaque to its last px (what shows through the deck is its blending's, see clearTo)
    const g = context2d(canvas, { alpha: false });
    g.scale(scale, scale);
    const left = (l: LaneGeom) => (l.x - l.width / 2 + width / 2) / PX;
    // where a gear's plate drawn in code puts the parts its lights shine on
    const marks: DeckMark[] = [];
    const spec: DeckSpec = {
      width: width / PX,
      room: d.room / PX,
      depth: d.depth / PX,
      stretch: d.stretch,
      shown: d.shown / PX,
      lanes: lanes.filter((l) => !l.over).map((l) => ({ left: left(l), width: l.width / PX, kind: keyKind(l), ...(l.kind === 'side' ? { side: true } : {}) })),
      sides: lanes.filter((l) => l.over).map((l) => ({ left: left(l), width: l.width / PX })),
      marks,
    };
    this.platePaint(g, spec);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    // seen from close by, never much smaller than painted: no mipmaps to make on every upload; but
    // a camera that flattens the track (the plane one) shows it many times shorter along it, where
    // its thin lines would come and go without them
    const flattened = d.stretch > PERSPECTIVE_STRETCH;
    texture.generateMipmaps = flattened;
    texture.minFilter = flattened ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
    texture.anisotropy = 4;
    const material = this.deck.material as THREE.MeshBasicMaterial;
    material.map?.dispose();
    material.map = texture;
    material.needsUpdate = true;
    // over the deck's picture, as it is laid on the deck (deckArt.deckPicture), or over what its plate drew in code
    const pictured = deckFromPicture(this.style.deck, spec, gearArtOf(this.style.deck, this.images));
    this.layPressKeys(
      deckKeys(this.style.deck, spec, pictured),
      lanes.filter((l) => !l.over).map((l) => l.index),
      width,
    );
    // the gear's lights where its picture shows the parts, or on the parts its plate drawn in code marked (plane px)
    const across = width / DECK_PICTURE_PX;
    if (pictured) this.gearLights.place({ left: -width / 2, top: this.deckTopZ, across, along: (across * d.stretch) / DECK_PICTURE_STRETCH, y: DECK_Y }, null);
    else this.gearLights.place({ left: -width / 2, top: this.deckTopZ, across: PX, along: PX, y: DECK_Y }, marks);
  }

  /** How tall a small square lying on the track at `z` looks for its width on the screen. */
  private trackAspect(z: number): number {
    return trackAspectOf(this.camera, z, this.cssWidth, this.cssHeight);
  }

  /** Where the bottom edge of the screen meets the track (z), without the chart's camera effects. */
  private screenBottomZ(): number {
    return screenBottomZOf(this.camera);
  }

  /** A flat (XZ) quad added to the scene. */
  private flat(color: number, opacity: number, order: number, o: { additive?: boolean; fog?: boolean } = {}): THREE.Mesh {
    const mesh = new THREE.Mesh(
      this.flatGeometry,
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity,
        depthWrite: false,
        fog: o.fog ?? true,
        blending: o.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      }),
    );
    mesh.renderOrder = order;
    this.scene.add(mesh);
    return mesh;
  }

  /** Stretch a flat cover quad between two z values. */
  private span(mesh: THREE.Mesh, zFrom: number, zTo: number, visible: boolean): void {
    mesh.visible = visible && zTo > zFrom;
    mesh.scale.z = Math.max(0.001, zTo - zFrom);
    mesh.position.set(0, COVER_Y, (zFrom + zTo) / 2);
  }

  /** The note picture of a lane kind, drawn for its notes' proportions. */
  private noteTexture(kind: NoteMark): THREE.Texture {
    let texture = this.noteTextures.get(kind);
    if (!texture) {
      const lane = this.geometry.lanes.find((l) => noteKindOf(l) === kind) ?? this.geometry.lanes[0];
      const h = NOTE_PICTURE_PX;
      const w = Math.round(Math.min(512, Math.max(32, (h * lane.width * NOTE_WIDTH) / this.laneDepths[lane.index])));
      const paint = this.notePaint;
      texture = this.own(paintTexture(w, h, kind === 'side' && this.sideDots ? dotsNote : (g, pw, ph) => paint(g, pw, ph, kind)));
      this.noteTextures.set(kind, texture);
    }
    return texture;
  }

  private noteMaterial(color: number, kind: NoteMark): THREE.MeshBasicMaterial {
    const key = `${kind}:${color}`;
    let m = this.noteMaterials.get(key);
    if (!m) {
      // the picture's alpha is the note's outline; no fog: a note reads at full strength from the
      // moment it comes into view (the floor keeps it); a slab's walls reach under the track
      // (slabGeometry): nothing that lies on it hides them
      m = tintMaterial(
        { color, vertexColors: true, clippingPlanes: this.clipPlanes, transparent: true, depthTest: false, fog: false, map: this.noteTexture(kind), alphaTest: 0.02 },
        { fx: { mode: 'tap', uniforms: this.noteFxUniforms } },
      );
      this.noteMaterials.set(key, m);
    }
    return m;
  }

  /** Filtering and frame size of the hit's flipbooks, set before they are first uploaded (a texture without frames is left out). */
  private prepareArt(): void {
    for (const slot of HIT_SLOTS) {
      const art = this.art[slot];
      if (!art) continue;
      // one mip level per lookup, not two: half the texture reads, which a software renderer (SwiftShader) feels
      art.texture.minFilter = THREE.LinearMipmapNearestFilter;
      if (art.spec.flipbook) art.texture.repeat.set(1 / art.spec.flipbook.cols, 1 / art.spec.flipbook.rows);
      // an atlas of layers is read whole: its cells are picked in the shader (layerFx.ts)
      else if (!art.spec.layers) delete this.art[slot];
    }
  }

  private own<T extends THREE.Texture>(texture: T): T {
    this.ownedTextures.push(texture);
    return texture;
  }

  private bodyMaterial(color: number, state: 'idle' | 'held' | 'missed', dots = false): THREE.MeshBasicMaterial {
    const key = `${dots ? 'dots:' : ''}${color}:${state}`;
    let m = this.bodyMaterials.get(key);
    if (!m) {
      const params: THREE.MeshBasicMaterialParameters = {
        color,
        map: dots ? this.dotsLongTextures().body : state === 'held' && this.longHeld ? this.longHeld.body : this.longBody,
        transparent: true,
        opacity: HOLD_OPACITY[state],
        depthWrite: false,
        // its walls reach under the track (slabGeometry): nothing that lies on it hides them
        depthTest: false,
        vertexColors: true,
        clippingPlanes: this.clipPlanes,
        fog: false,
      };
      const fxMode = dots || state === 'missed' ? undefined : state === 'held' ? ('long-held' as const) : ('long-idle' as const);
      m = tintMaterial(params, {
        gain: HOLD_BRIGHTNESS[state],
        fx: fxMode ? { mode: fxMode, uniforms: this.noteFxUniforms } : undefined,
      });
      this.bodyMaterials.set(key, m);
    }
    return m;
  }

  private endMaterial(color: number, state: 'idle' | 'held' | 'missed', dots = false): THREE.MeshBasicMaterial {
    const key = `${dots ? 'dots:' : ''}${color}:${state}`;
    let m = this.endMaterials.get(key);
    if (!m) {
      const map = dots ? this.dotsLongTextures().end : state === 'held' && this.longHeld ? this.longHeld.end : this.longEnd;
      m = tintMaterial(
        // both sides: the head is its picture mirrored (placeLongEnd)
        { color, map, transparent: true, opacity: HOLD_OPACITY[state], depthWrite: false, depthTest: false, vertexColors: true, clippingPlanes: this.clipPlanes, fog: false, side: THREE.DoubleSide },
        { gain: HOLD_BRIGHTNESS[state] },
      );
      this.endMaterials.set(key, m);
    }
    return m;
  }

  /** The pictures of a side lane's long note of dots, painted at its first. */
  private dotsLongTextures(): { body: THREE.Texture; end: THREE.Texture } {
    if (!this.dotsLong) {
      const body = this.own(paintTexture(64, Math.round(64 * DOTS_LONG.tile), DOTS_LONG.body));
      body.wrapT = THREE.RepeatWrapping;
      this.dotsLong = { body, end: this.own(paintTexture(64, Math.max(4, Math.round(64 * DOTS_LONG.endDepth)), DOTS_LONG.end)) };
    }
    return this.dotsLong;
  }
}

function isGone(n: Readonly<SessionNote>, timeMs: number): boolean {
  return n.headDone && n.tailDone && n.endT < timeMs - MISSED_VISIBLE_MS - 100;
}

/**
 * A note's picture as a solid slab, `depth` thick under its top at `top` (a 1 × 1 picture laid flat,
 * as flatGeometry): the picture on top and SLAB_SLICES copies of it under it, each lower and darker
 * (vertex colours), down to its foot. From above and in front the copies show past the top's near
 * edge and sides as the slab's walls, shaded as they turn from the light (lighter on the left, the
 * side the light comes from), and the top hides the rest. The layers are drawn foot first (index
 * order) with no depth test: a slab reaches under the track, whose floor must not hide its walls, and
 * the notes are see-through, so they are drawn far to near and a nearer slab covers a farther one.
 * `crop`: the share of the picture, from its near edge, a wall layer takes (0: all of it); the rest
 * of a layer would only ever lie under the top. `slices`: how many copies make its walls (0: none,
 * the picture alone lying flat: a see-through thing has no walls to show).
 */
export function slabGeometry(top: number, depth: number, crop: number, slices = SLAB_SLICES): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const index: number[] = [];
  const layer = (y: number, share: number, shade: number, lit: number) => {
    const first = positions.length / 3;
    const zFar = 0.5 - share;
    // as PlaneGeometry(1, 1) laid flat: far left, far right, near left, near right
    for (const [x, z, u, v] of [
      [-0.5, zFar, 0, share],
      [0.5, zFar, 1, share],
      [-0.5, 0.5, 0, 0],
      [0.5, 0.5, 1, 0],
    ]) {
      positions.push(x, y, z);
      uvs.push(u, v);
      const c = Math.min(1, shade * (1 - 2 * x * lit));
      colors.push(c, c, c);
    }
    index.push(first, first + 2, first + 1, first + 2, first + 3, first + 1);
  };
  for (let i = slices; i >= 1; i--) {
    const shade = WALL_TOP + ((WALL_FOOT - WALL_TOP) * (i - 1)) / Math.max(1, slices - 1);
    layer(top - (depth * i) / slices, crop > 0 ? crop : 1, shade, WALL_LIT);
  }
  layer(top, 1, 1, 0);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(index);
  geometry.computeBoundingSphere();
  return geometry;
}

/** The share of a long note's body, from each long edge, its walls take (LongPaint.wall). */
const LONG_WALL = 0.12;

/** One wall layer's quad: x from x0 to x1 at height y, z from zFar to zNear, its picture u0…u1 and v vFar…vNear, shaded. */
function quad(out: { positions: number[]; uvs: number[]; colors: number[]; index: number[] }, x0: number, x1: number, y: number, zFar: number, zNear: number, u0: number, u1: number, vFar: number, vNear: number, shade: number, lit: number): void {
  const first = out.positions.length / 3;
  for (const [x, z, u, v] of [
    [x0, zFar, u0, vFar],
    [x1, zFar, u1, vFar],
    [x0, zNear, u0, vNear],
    [x1, zNear, u1, vNear],
  ]) {
    out.positions.push(x, y, z);
    out.uvs.push(u, v);
    const c = Math.min(1, shade * (1 - 2 * x * lit));
    out.colors.push(c, c, c);
  }
  out.index.push(first, first + 2, first + 1, first + 2, first + 3, first + 1);
}

function built(out: { positions: number[]; uvs: number[]; colors: number[]; index: number[] }): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(out.positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(out.uvs, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(out.colors, 3));
  geometry.setIndex(out.index);
  geometry.computeBoundingSphere();
  return geometry;
}

const wallShade = (i: number, slices: number) => WALL_TOP + ((WALL_FOOT - WALL_TOP) * (i - 1)) / Math.max(1, slices - 1);

/**
 * A long note's body as a slab `depth` thick under its top (at 0; scaled 1 high): its picture on top and,
 * under it, SLAB_SLICES copies of its two long edges (`edge` of its width each), lower and darker, which
 * show past the top's side as its wall. Only the edges are copied: a see-through body keeps its light
 * (copies of all of it would stack under it), and the body's ends are hidden by the long note's ends.
 * Every quad's UVs run far to near as flatGeometry's (vertices 0 and 1 far), so the body's picture is
 * scrolled by setting their v alone.
 */
export function longBodyGeometry(depth: number, edge: number, slices = SLAB_SLICES): THREE.BufferGeometry {
  const out = { positions: [], uvs: [], colors: [], index: [] };
  for (let i = slices; i >= 1; i--) {
    const [y, shade] = [-(depth * i) / slices, wallShade(i, slices)];
    quad(out, -0.5, -0.5 + edge, y, -0.5, 0.5, 0, edge, 1, 0, shade, WALL_LIT);
    quad(out, 0.5 - edge, 0.5, y, -0.5, 0.5, 1 - edge, 1, 1, 0, shade, WALL_LIT);
  }
  quad(out, -0.5, 0.5, 0, -0.5, 0.5, 0, 1, 1, 0, 1, 0);
  return built(out);
}

/**
 * A long note's end as a slab `depth` thick under its top (at 0): its picture on top (its outer edge, the
 * picture's top, at the far side: z -0.5) and SLAB_SLICES copies of its outer `outer` under it, which
 * show past its outline as its walls.
 */
export function endSlabGeometry(depth: number, outer: number, slices = SLAB_SLICES): THREE.BufferGeometry {
  const out = { positions: [], uvs: [], colors: [], index: [] };
  for (let i = slices; i >= 1; i--) quad(out, -0.5, 0.5, -(depth * i) / slices, -0.5, -0.5 + outer, 0, 1, 1, 1 - outer, wallShade(i, slices), WALL_LIT);
  quad(out, -0.5, 0.5, 0, -0.5, 0.5, 0, 1, 1, 0, 1, 0);
  return built(out);
}

/** Paints a canvas texture's picture again into its own canvas (no new canvas, nothing new on the card: the same texture is sent again). */
function repaint(texture: THREE.Texture, paint: Paint): void {
  const canvas = texture.image as HTMLCanvasElement | OffscreenCanvas | null;
  if (!canvas || !('getContext' in canvas)) return;
  const g = context2d(canvas as never);
  g.clearRect(0, 0, canvas.width, canvas.height);
  paint(g, canvas.width, canvas.height);
  texture.needsUpdate = true;
}

/**
 * A soft band of light across a gear frame's sweep: grey levels (an alpha map reads the green), dark
 * at both ends so the texture's clamped edge shows nothing, along v (a frame's top) or u (a wall's face).
 */
function bandTexture(axis: 'u' | 'v'): PaintTexture {
  const canvas = paintCanvas();
  canvas.width = axis === 'u' ? 256 : 4;
  canvas.height = axis === 'u' ? 4 : 256;
  const ctx = context2d(canvas);
  const g = axis === 'u' ? ctx.createLinearGradient(0, 0, 256, 0) : ctx.createLinearGradient(0, 0, 0, 256);
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    const v = Math.round(255 * Math.exp(-(((t - 0.5) / 0.2) ** 2)) * Math.min(1, Math.min(t, 1 - t) * 12));
    g.addColorStop(t, `rgb(${v},${v},${v})`);
  }
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return new THREE.CanvasTexture(canvas);
}

/**
 * The light flowing down a held long note (drawFlows): streaks running toward the judge line, each
 * brightest at its head (toward the line) with a long tail fading behind it, bright down the middle
 * of the note and soft to its sides, repeating along it (light on black, white: the material
 * colours it). Canvas top is v = 1, the far end of a run: a streak's head lies below its tail.
 */
function flowTexture(): THREE.Texture {
  const [w, h] = [32, 256];
  const canvas = paintCanvas();
  canvas.width = w;
  canvas.height = h;
  const ctx = context2d(canvas);
  const image = ctx.createImageData(w, h);
  // each streak's head (share of a run, from its near end), its tail's length and its brightness
  const streaks = [
    [0.12, 0.3, 0.75],
    [0.45, 0.2, 0.5],
    [0.74, 0.34, 0.65],
  ];
  for (let y = 0; y < h; y++) {
    // v from the near end of a run (the bottom of the canvas)
    const v = 1 - (y + 0.5) / h;
    let along = 0.1;
    for (const [head, tail, bright] of streaks) {
      // ahead of the head (toward the line) it ends quickly; behind it, it fades out slowly
      let d = v - head;
      d -= Math.round(d);
      along += bright * (d >= 0 ? Math.exp(-((d / 0.04) ** 2)) : Math.exp(d / tail));
    }
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w - 0.5;
      const across = Math.exp(-((u / 0.15) ** 2)) + 0.25 * Math.exp(-((u / 0.32) ** 2));
      const level = Math.round(255 * Math.min(1, across * Math.min(1, along)));
      const i = (y * w + x) * 4;
      image.data[i] = image.data[i + 1] = image.data[i + 2] = level;
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * The flash on a lane's judge line at a hit (lineFlash): a bar of light across the lane on the line, white-hot
 * along its middle, in a glow, with light rising from it a short way up the lane and a little falling under
 * it; it fades out toward the lane's sides, so neighbouring lanes' flashes meet without a seam (light on black,
 * white: the material colours it). Canvas top is the far edge; the line lies FLASH_LINE of the way down.
 */
function lineFlashTexture(): THREE.Texture {
  const [w, h] = [128, 256];
  const canvas = paintCanvas();
  canvas.width = w;
  canvas.height = h;
  const ctx = context2d(canvas);
  const image = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++) {
    // from the line, in shares of the depth (up the lane is negative)
    const d = (y + 0.5) / h - FLASH_LINE;
    const core = Math.exp(-((d / 0.03) ** 2));
    const glow = 0.55 * Math.exp(-((d / 0.085) ** 2));
    const rise = d < 0 ? 0.5 * Math.exp(d / 0.24) : 0.3 * Math.exp(-d / 0.06);
    // nothing at the far edge nor at the near one: the quad ends in no line
    const ends = Math.min(1, (y + 0.5) / (h * 0.14), (h - y - 0.5) / (h * 0.08));
    for (let x = 0; x < w; x++) {
      const u = Math.abs((x + 0.5) / w - 0.5) * 2;
      // the bar reaches the lane's sides; the light rising from it is a little brighter up the lane's middle
      const bar = 1 - Math.max(0, (u - 0.88) / 0.12) ** 2;
      const mid = 0.8 + 0.2 * Math.exp(-((u / 0.6) ** 2));
      // (never as bright as the light that stays white in lightMaterial: the flash keeps its colour, and the
      // hit's own white core over it does not grow into a white bar as wide as the lane)
      const level = Math.round(255 * Math.min(FLASH_PEAK, (core + glow + rise * mid) * bar) * ends);
      const i = (y * w + x) * 4;
      image.data[i] = image.data[i + 1] = image.data[i + 2] = level;
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  // seen from low over the track: its thin bar would blur away without
  texture.anisotropy = 8;
  return texture;
}

function radialTexture(): THREE.Texture {
  const size = 128;
  const canvas = paintCanvas();
  canvas.width = canvas.height = size;
  const ctx = context2d(canvas);
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.55)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * Cracks over the lanes, the picture's top at the track's far end: breaks running across the track, more of them
 * toward the judge line where the track is seen largest, each a jagged line with branches, dark with a light
 * core so that they show on a dark floor and on a light one. The same every time.
 */
export function crackCanvas(w: number, h: number): PaintCanvas {
  const canvas = paintCanvas();
  canvas.width = w;
  canvas.height = h;
  const g = context2d(canvas);
  let seed = 0x2f6e2b1;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const lines: { points: [number, number][]; width: number }[] = [];
  const run = (x: number, y: number, angle: number, length: number, width: number, depth: number): void => {
    const points: [number, number][] = [[x, y]];
    const steps = Math.max(3, Math.round(length / 56));
    for (let i = 0; i < steps; i++) {
      // straight for a while, then a sharp turn
      angle += random() < 0.3 ? (random() < 0.5 ? 1 : -1) * (0.5 + random() * 0.7) : (random() - 0.5) * 0.4;
      x += (Math.cos(angle) * length) / steps;
      y += (Math.sin(angle) * length) / steps;
      points.push([x, y]);
      if (depth > 0 && random() < 0.27) run(x, y, angle + (random() < 0.5 ? 1 : -1) * (0.5 + random() * 0.7), length * 0.5, width * 0.6, depth - 1);
    }
    lines.push({ points, width });
  };
  const breaks = 9;
  for (let k = 0; k < breaks; k++) {
    const y = h * (1 - ((k + random()) / breaks) ** 1.5);
    const fromLeft = random() < 0.5;
    run(fromLeft ? -0.05 * w : 1.05 * w, y, fromLeft ? (random() - 0.5) * 0.7 : Math.PI + (random() - 0.5) * 0.7, w * (0.7 + random() * 0.6), 1, 2);
  }
  g.lineJoin = 'miter';
  g.lineCap = 'butt';
  for (const [style, breadth] of [['rgba(0,0,0,0.88)', 8], ['rgba(255,255,255,0.92)', 3]] as const) {
    g.strokeStyle = style;
    for (const line of lines) {
      g.lineWidth = breadth * line.width;
      g.beginPath();
      line.points.forEach(([x, y], i) => (i === 0 ? g.moveTo(x, y) : g.lineTo(x, y)));
      g.stroke();
    }
  }
  return canvas;
}

/** Fades from opaque at the judgement line to transparent at the far end (canvas top maps to -z). */
function linearFadeTexture(): THREE.Texture {
  const canvas = paintCanvas();
  canvas.width = 4;
  canvas.height = 128;
  const ctx = context2d(canvas);
  const g = ctx.createLinearGradient(0, 0, 0, 128);
  g.addColorStop(0, 'rgba(255,255,255,0)');
  g.addColorStop(1, 'rgba(255,255,255,1)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 4, 128);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Reuses meshes frame to frame; `end()` hides whatever was not used this frame. */
class MeshPool {
  private readonly meshes: THREE.Mesh[] = [];
  private used = 0;
  private readonly scene: THREE.Scene;
  private readonly factory: () => THREE.Mesh;

  constructor(scene: THREE.Scene, factory: () => THREE.Mesh) {
    this.scene = scene;
    this.factory = factory;
  }

  /** Makes the pool's first mesh, should it have none, and leaves it hidden: its kind is in the scene then, to be compiled before it is needed. */
  prime(): void {
    if (this.meshes.length > 0) return;
    const mesh = this.factory();
    mesh.visible = false;
    this.scene.add(mesh);
    this.meshes.push(mesh);
  }

  begin(): void {
    this.used = 0;
  }

  next(): THREE.Mesh {
    if (this.used === this.meshes.length) {
      const mesh = this.factory();
      this.scene.add(mesh);
      this.meshes.push(mesh);
    }
    const mesh = this.meshes[this.used++];
    mesh.visible = true;
    return mesh;
  }

  end(): void {
    for (let i = this.used; i < this.meshes.length; i++) this.meshes[i].visible = false;
  }
}
