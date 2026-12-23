import type { GearStyle } from './deckArt';
import { DEFAULT_HUD_TYPE, type HudType, type SkinStyle } from './skins';

/**
 * What a picked gear brings to the HUD beside the track, as its object would print it: the
 * judgement and combo type (unless the player keeps the track's own, 기본: 설정 → 기어·노트 → 판정·콤보
 * 글꼴), and the gauge's name. The gauge's look, the score panel's housing and the readouts' digits are the
 * gear's in the HUD's styles (styles.css: .hud[data-gear]).
 */

/** Which type writes the judgement and the combo: the picked gear's, or the track's own (기본; saved as 'skin'). */
export type HudTypeSource = 'gear' | 'skin';
export const HUD_TYPE_SOURCES: HudTypeSource[] = ['gear', 'skin'];

/**
 * PRISM (크리스털): slanted geometric letters cut into flat planes at one angle, white, pale ice blue,
 * steel blue and a touch of lavender, a ground edge of white along their tops and a thin navy outline;
 * "MAX" in the white planes, its percent in ice blue, lower ones steel blue then lavender, a break ruby
 * with one crack (HudType.fill);
 * SKY (하늘): a rounded, friendly italic, white easing to sky blue at its foot, in a thin navy outline;
 * "MAX" in white, its percent cyan, lower ones sky blue then periwinkle, a break a sunset coral (HudType.fill);
 * FIRE (파이어스타터): a tall, tight italic as a tour poster's, white-hot at its top easing through orange
 * to red at its foot in a black outline; "MAX" in chrome, its percent the same heat, lower ones cooling
 * to amber, rose and ash, a break a cold steel (HudType.fill);
 * GPT: a clean heavy sans in plain white, "MAX" white and its percent its green; GEMINI: a rounded geometric sans filled
 * blue through violet to pink across, "MAX" white (HudType.fill); GROK: heavy monospaced digits, all white in black;
 * CLAUDE: a bold old-style serif, cream easing to terracotta at its foot, "MAX" cream (HudType.fill);
 * AQUA (아쿠아): a squared technical italic, white in an aqua outline, "MAX" white and its percent aqua easing
 * to hot pink across (HudType.fill);
 * STEEL (스틸): a rounded sans as a panel's lettering, white easing to a pale steel at its foot, "MAX" white
 * and its percent steel blue (HudType.fill);
 * NOIR (레드라인): a wide squared display type, white with a red copy of itself a little to its right, "MAX"
 * white and its percent red (HudType.fill);
 * WIRE (화이트 라인): rounded letters drawn as thin white outlines, hollow, "MAX" hollow and its percent solid
 * white (HudType.fill);
 * ASTRAL (별밤): elegant roman capitals, white easing to moon blue at their foot, COMBO gold, "MAX" white and its
 * percent gold (HudType.fill);
 * STANDARD: white condensed digits, "MAX" in white and its percent in the gear's cyan;
 * PIANO: ivory in a Didone's bold italic, as a score prints its dynamics, outlined in ebony over a
 * brass bar, "MAX" in white and its percent brass.
 */
export const GEAR_TYPES: Record<GearStyle, HudType> = {
  prism: { font: 'Exo 2', size: 42, combo: 60, tracking: 0.03, max: '#7cc8ff', outline: '#101a3d', stroke: 5, split: true, comboColor: '#ffffff', fill: 'crystal' },
  sky: { font: 'Nunito', size: 42, combo: 62, tracking: 0.02, max: '#3fe3e6', outline: '#0c1c33', stroke: 5, split: true, comboColor: '#ffffff', fill: 'sky' },
  fire: { font: 'Barlow Condensed Italic', size: 48, combo: 70, tracking: 0.01, max: '#ff7a1a', outline: '#0b0b0d', stroke: 6, split: true, comboColor: '#ffffff', fill: 'fire' },
  gpt: { font: 'Pretendard Variable', size: 40, combo: 60, tracking: 0, max: '#2fd6ab', outline: '#0d0d0d', stroke: 5, split: true, comboColor: '#ffffff' },
  gemini: { font: 'Outfit', size: 42, combo: 62, tracking: 0.01, max: '#8ab4f8', outline: '#131314', stroke: 5, split: true, comboColor: '#ffffff', fill: 'gemini' },
  grok: { font: 'JetBrains Mono', size: 37, combo: 56, tracking: 0, max: '#ffffff', outline: '#000000', stroke: 5, comboColor: '#ffffff' },
  claude: { font: 'Source Serif 4', size: 42, combo: 62, tracking: 0.01, max: '#f08a63', outline: '#141413', stroke: 5, split: true, comboColor: '#fff6ee', fill: 'claude' },
  aqua: { font: 'Chakra Petch', size: 42, combo: 60, tracking: 0.02, max: '#22e0e6', outline: '#0a7f8a', stroke: 5, split: true, comboColor: '#ffffff', fill: 'aqua' },
  steel: { font: 'M PLUS Rounded 1c', size: 40, combo: 60, tracking: 0.02, max: '#58aaf0', outline: '#10151b', stroke: 5, split: true, comboColor: '#ffffff', fill: 'steel' },
  noir: { font: 'Orbitron', size: 36, combo: 54, tracking: 0.06, max: '#ff1a2b', outline: '#000000', stroke: 5, split: true, comboColor: '#ffffff', fill: 'noir' },
  wire: { font: 'Outfit', size: 42, combo: 62, tracking: 0.04, max: '#ffffff', outline: '#ffffff', stroke: 3, split: true, comboColor: '#ffffff', fill: 'wire' },
  astral: { font: 'Cinzel', size: 40, combo: 60, tracking: 0.05, max: '#f2c14e', outline: '#0a1230', stroke: 5, split: true, comboColor: '#ffffff', fill: 'astral' },
  standard: { font: 'Barlow Condensed', size: 44, combo: 64, tracking: 0.04, max: '#37e2ff', outline: '#0b0c10', stroke: 6, split: true },
  piano: { font: 'Bodoni Moda', size: 44, combo: 62, tracking: 0.02, max: '#e2bf72', outline: '#0a0909', stroke: 5, split: true, bar: '#c9a45c', comboColor: '#f6f0e3' },
};

/**
 * The name each gear prints by its gauge: none but the piano's FORTE (2026-11-26, the user's pick: every other
 * gear's said FEVER, under the FEVER meter's own FEVER; the gauge's kind is written under its percent already).
 */
export const GAUGE_NAMES: Record<GearStyle, string | null> = {
  prism: null,
  sky: null,
  fire: null,
  gpt: null,
  gemini: null,
  grok: null,
  claude: null,
  aqua: null,
  steel: null,
  noir: null,
  wire: null,
  astral: null,
  standard: null,
  piano: 'FORTE',
};

/** The judgement and combo type of a play: the gear's, unless the player keeps the track's own. */
export function hudTypeFor(style: Pick<SkinStyle, 'deck'>, source: HudTypeSource): HudType {
  return source === 'gear' ? GEAR_TYPES[style.deck] : DEFAULT_HUD_TYPE;
}
