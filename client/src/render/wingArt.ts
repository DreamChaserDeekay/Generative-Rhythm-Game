/**
 * Song-specific outer-wing architectural glasswork, 8 genre visual worlds, and interactive phrase-memory
 * constellation (Phases 4, 5 & 6).
 *
 * Strictly stays outside the center note highway (`edge <= 0.34`, zero playfield overlap, stationary in
 * screen space so lane spins never sweep high-contrast edges across falling notes). Splits quiet structural
 * glass (`return` -> linear) from crisp fwidth-antialiased HDR emissive filigree & resonance motifs
 * (`out wingEmissive`) so player-performed chorus traces remain clearly legible even at default brightness
 * while automatically damping under high brightness (`uBright -> 1.0`), `uReducedFlash`, and `still`.
 */
export const WING_ART = `
uniform vec4 uForm;        // edge normal angle, negative space, light centroid x, y
uniform vec4 uForm2;       // anisotropy (straight vs curve), symmetry, contrast, complexity
uniform float uChroma;     // 0 = monochrome/B&W film jacket, 1 = vivid saturated cover
uniform int uMaterial;     // 0=water, 1=brass, 2=silk, 3=windows, 4=metal, 5=facets, 6=circuit, 7=breaks
uniform vec4 uPerformance; // acoustic accent/attack, low end/bass, voice/vocals, sustained note/hold
uniform vec4 uPhrase;      // seed, openL (0..1), openR (0..1), closing (0..1)
uniform vec4 uPhraseMeta;  // lastHand (-1/0/+1), repriseMix (0..1), activeShare (0..1), finale stem tint
uniform float uMarks[16];
uniform float uEchoes[16];

float engraving(float d, float width) {
  float aa = max(0.00055, fwidth(d));
  return 1.0 - smoothstep(width, width + aa, abs(d));
}

// Crisp segment SDF for connecting performed constellation nodes along the outer wing arch
float sdSeg2(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h);
}

// Spine X position in outer-wing metric coordinates (q.x = edge * uAspect, y = q.y)
float wingSpineX(float y, float seed, float tilt, float aniso, float symPhase, float closing) {
  float wave = sin(6.0 * y + seed + tilt + symPhase);
  float pleat = abs(fract((y + 0.5) * 2.2 + seed * 0.25) - 0.5) * 2.0 - 0.5;
  // Straight/diagonal jackets produce folded architectural facets; curved jackets produce organic arches
  float curve = mix(wave * 0.068, pleat * 0.095, clamp(aniso, 0.0, 1.0));
  float arch = 0.145 + curve + 0.075 * abs(y);
  // Outro closing smoothly folds the outer motif inward toward a tight crest silhouette
  return mix(arch, 0.095 + 0.025 * abs(y), clamp(closing, 0.0, 1.0));
}

vec3 wingGlass(vec2 uv, out vec3 wingEmissive) {
  wingEmissive = vec3(0.0);
  float edge = min(uv.x, 1.0 - uv.x);
  if (edge > 0.34) return vec3(0.0);

  float hand = uv.x < 0.5 ? -1.0 : 1.0;
  float fade = (1.0 - smoothstep(0.18, 0.33, edge)) * smoothstep(0.0, 0.032, edge);
  float hiBright = smoothstep(0.72, 1.0, uBright);
  float seed = uPhrase.x;
  float openSide = hand < 0.0 ? uPhrase.y : uPhrase.z;
  float closing = uPhrase.w;
  float lastHand = uPhraseMeta.x;
  float repriseMix = uPhraseMeta.y;
  float activeShare = uPhraseMeta.z;

  float aniso = uForm2.x;
  float sym = uForm2.y;
  float contrast = uForm2.z;
  float complex = uForm2.w;
  float mono = smoothstep(0.18, 0.06, uChroma);

  float count = 3.0 + 3.2 * (1.0 - uForm.y) + 1.4 * complex;
  vec2 q = vec2(edge * uAspect, uv.y - 0.5);
  // Asymmetric jackets create counter-balanced left/right architectural tilt; symmetric jackets mirror cleanly
  float symPhase = (1.0 - sym) * hand * 1.15;
  float tilt = (0.34 * sin(uForm.x) + 0.18 * (uForm.z - 0.5)) * mix(1.0, hand, 1.0 - sym);
  float y = q.y + (uForm.w - 0.5) * 0.20;
  float x = q.x + y * tilt;
  float t = uFlow * 0.10;
  float attack = uPerformance.x;
  float bass = uPerformance.y;
  float voice = uPerformance.z;
  float held = uPerformance.w;

  float detail = 0.0;
  float wash = 0.0;
  float emDetail = 0.0;
  vec3 ink = mix(uColA, uColC, 0.56);
  // Monochrome jackets keep restrained silver ink with a single clean accent hue
  vec3 silver = vec3(0.84, 0.88, 0.93);
  ink = mix(ink, mix(silver, uColC, 0.28), mono * 0.72);
  vec3 emCol = mix(uColC, vec3(1.0), 0.32);

  if (uMaterial == 0) {
    // 0: WATER (Classical / Piano) — subtle washi paper grain, interfering water caustics & quiet sustain reflection
    float waveA = y + 0.085 * sin(x * 5.8 + t * 0.85 + symPhase) + 0.035 * sin(x * 12.5 - t * 0.65);
    float waveB = y + 0.060 * cos(x * 7.2 - t * 0.55) - 0.025 * sin(x * 16.0 + t * 0.45);
    float fA = waveA * count;
    float fB = waveB * (count * 0.75 + 1.0);
    float paperGrain = 0.06 * sin(uv.y * 220.0 + sin(uv.x * 140.0) * 1.5);
    detail = engraving(fract(fA) - 0.5, 0.0018) * 0.48 + engraving(fract(fB) - 0.5, 0.0012) * 0.26;
    wash = (pow(0.5 + 0.5 * cos(fA * 3.14159), 4.5) * (0.26 + 0.16 * held) + max(0.0, paperGrain)) * (0.78 + 0.22 * held);
    emDetail = engraving(fract(fA) - 0.5, 0.0015) * (0.28 + 0.24 * held);
    ink = mix(ink, vec3(0.82, 0.91, 1.0), 0.26);
  } else if (uMaterial == 1) {
    // 1: BRASS (Jazz) — warm analog film grain, concentric brass reflections & swing-attack amber bokeh spots
    vec2 centerA = vec2(0.14, 0.18 * hand * (1.0 - sym) + 0.12);
    vec2 centerB = vec2(0.24, -0.22);
    float lensA = length(vec2(x, y) - centerA) * (count + 1.2);
    float groove = fract(lensA) - 0.5;
    float rBokeh1 = length(vec2(q.x - 0.18, y - 0.20 - 0.04 * sin(t * 0.7)));
    float rBokeh2 = length(vec2(q.x - 0.11, y + 0.24 + 0.03 * cos(t * 0.6)));
    float bokeh = smoothstep(0.11, 0.03, rBokeh1) * (0.34 + 0.36 * attack)
                + smoothstep(0.085, 0.02, rBokeh2) * (0.28 + 0.26 * bass);
    float bokehRim = engraving(rBokeh1 - 0.095, 0.0016) * (0.45 + 0.40 * attack)
                   + engraving(rBokeh2 - 0.072, 0.0014) * 0.38;
    float film = 0.05 * (0.5 + 0.5 * sin(uv.y * 310.0 + t * 2.0));
    detail = engraving(groove, 0.0026) * (0.36 + 0.44 * attack) + bokehRim;
    wash = smoothstep(0.22, 0.5, groove) * (0.28 + 0.14 * cos(t + y * 5.0)) + bokeh + film;
    emDetail = bokehRim * (0.55 + 0.45 * attack) + bokeh * 0.35;
    ink = mix(ink, vec3(1.0, 0.72, 0.40), 0.48);
    emCol = mix(emCol, vec3(1.0, 0.80, 0.48), 0.55);
  } else if (uMaterial == 2) {
    // 2: SILK (Ballad) — dual sheer luminous aurora ribbons breathing with vocal phrasing
    float ribA = y + 0.18 * sin(x * 3.8 + t * 0.9 + symPhase) + 0.10 * cos(6.8 * x - t * 0.7);
    float ribB = y - 0.16 * cos(x * 4.6 - t * 0.65) + 0.08 * sin(8.2 * x + t * 0.55) - 0.14;
    detail = engraving(abs(ribA) - 0.055, 0.0010) * 0.58 + engraving(abs(ribB) - 0.042, 0.0009) * 0.42;
    wash = exp(-abs(ribA) * 7.5) * (0.44 + 0.40 * voice) + exp(-abs(ribB) * 9.5) * (0.30 + 0.26 * held);
    emDetail = (engraving(abs(ribA) - 0.055, 0.0012) + engraving(abs(ribB) - 0.042, 0.0010)) * (0.42 + 0.42 * voice);
    emCol = mix(emCol, vec3(0.95, 0.86, 1.0), 0.35);
  } else if (uMaterial == 3) {
    // 3: WINDOWS (City Pop) — two-depth parallax urban night skyline, lit window grids & horizon neon reflection
    float horizonY = -0.14;
    float above = step(horizonY, y);
    float yRel = abs(y - horizonY);
    // Near skyline towers
    vec2 panes = vec2(q.x * (13.0 + count * 0.8), yRel * 28.0);
    float colId = floor(panes.x);
    float skyline = 9.0 + 7.0 * (0.5 + 0.5 * sin(colId * 3.85 + uForm.x * 2.0 + seed * 3.0));
    vec2 cell = abs(fract(panes) - 0.5);
    float lit = step(0.18, sin(dot(floor(panes), vec2(5.17, 8.43)) + seed * 5.0));
    float winRect = (1.0 - smoothstep(0.22, 0.30, max(cell.x, cell.y))) * step(panes.y, skyline);
    float towerEdge = engraving(fract(panes.x), 0.025) * step(panes.y, skyline) * 0.28;
    // Far skyline silhouette
    float farCol = floor(q.x * 8.0 + 0.35);
    float farSky = 13.0 + 5.0 * (0.5 + 0.5 * cos(farCol * 5.2 + seed * 2.0));
    float farSil = step(panes.y, farSky) * (1.0 - step(panes.y, skyline)) * 0.22;
    float reflectFade = mix(0.45 * exp(-yRel * 4.5), 1.0, above);
    float horizonLine = engraving(y - horizonY, 0.0018) * (0.65 + 0.35 * bass);
    detail = (winRect * lit * (0.56 + 0.26 * bass) + towerEdge) * reflectFade + horizonLine;
    wash = (0.34 * exp(-abs(panes.y - skyline) * 0.36) + farSil) * reflectFade + 0.28 * exp(-yRel * 8.0);
    emDetail = (winRect * lit * 0.45 * (0.7 + 0.4 * bass) + horizonLine * 0.9) * reflectFade;
    ink = mix(ink, vec3(0.45, 0.82, 1.0), 0.25);
    emCol = mix(emCol, vec3(1.0, 0.48, 0.84), 0.35);
  } else if (uMaterial == 4) {
    // 4: METAL (Rock / Metal) — fractured brushed steel armor plates, diagonal rivet slits & sharp drum/guitar attack glints
    float diag = (y + x * 0.82) * (count + 2.8);
    float seam = fract(diag) - 0.5;
    float crossCut = fract((y - x * 0.45) * (count * 0.55 + 1.5)) - 0.5;
    float brushed = 0.72 + 0.28 * sin(340.0 * y + 18.0 * floor(diag));
    float plateRim = engraving(seam, 0.011) * (0.52 + 0.50 * attack) + engraving(crossCut, 0.006) * 0.36;
    detail = plateRim;
    wash = 0.34 * smoothstep(0.06, 0.48, seam) * brushed * (0.85 + 0.30 * contrast);
    emDetail = (engraving(seam, 0.004) * (0.45 + 0.65 * attack) + engraving(crossCut, 0.003) * 0.30);
    ink = mix(ink, vec3(0.86, 0.74, 0.68), 0.28);
    emCol = mix(emCol, vec3(1.0, 0.64, 0.36), 0.38);
  } else if (uMaterial == 5) {
    // 5: FACETS (Trance) — nested rotating crystalline polyhedra & deep spatial refraction layers
    float a1 = t * 0.25 * hand;
    vec2 rp = mat2(cos(a1), -sin(a1), sin(a1), cos(a1)) * vec2(x - 0.19, y);
    float faceA = fract(abs(rp.x) * (count * 0.9) + abs(rp.y) * 2.5) - 0.5;
    float faceB = fract(max(abs(x - 0.20), abs(y) * 0.72) * (count + 1.5)) - 0.5;
    detail = engraving(faceA, 0.0035) * 0.78 + engraving(faceB, 0.0028) * 0.52;
    wash = smoothstep(0.02, 0.48, faceA) * (0.34 + 0.14 * cos(t + y * 4.0)) + smoothstep(0.18, 0.48, faceB) * 0.18;
    emDetail = (engraving(faceA, 0.003) * 0.62 + engraving(faceB, 0.0022) * 0.44) * (0.72 + 0.36 * uPulse);
  } else if (uMaterial == 6) {
    // 6: CIRCUIT (Hardcore / Electronic) — crisp 45-deg PCB bus traces, data packets & kick-synced nodes
    float bus = (x + 0.22 * abs(y)) * (count + 2.4);
    float trace = fract(bus) - 0.5;
    float branch = fract((y + floor(bus) * 0.17) * (count + 3.0)) - 0.5;
    float dash = 0.5 + 0.5 * sin(y * 38.0 - t * 3.2 + floor(bus) * 1.9);
    float node = exp(-pow(trace * 14.0, 2.0)) * exp(-pow(branch * 14.0, 2.0));
    detail = engraving(trace, 0.0045) * (0.34 + 0.58 * dash) + engraving(branch, 0.0024) * 0.28 + node * 0.65;
    wash = 0.20 * (1.0 - smoothstep(0.0, 0.30, abs(trace))) * (1.0 + 0.9 * bass);
    emDetail = (engraving(trace, 0.0032) * (0.35 + 0.45 * dash) + node * (0.55 + 0.55 * bass));
  } else {
    // 7: BREAKS (Drum & Bass) — intersecting +/-38-deg parallax cut layers & breakbeat attack edge slices
    float diagA = fract((y + 0.78 * x + t * 0.18) * (count + 0.6)) - 0.5;
    float diagB = fract((y - 0.78 * x - t * 0.14) * (count + 0.6)) - 0.5;
    float weave = min(abs(diagA), abs(diagB));
    float slice = smoothstep(0.28, 0.50, abs(diagA - diagB));
    detail = engraving(weave, 0.0038) * (0.45 + 0.50 * attack);
    wash = 0.32 * smoothstep(0.10, 0.36, weave) + 0.18 * slice * (0.6 + 0.5 * bass);
    emDetail = engraving(weave, 0.003) * (0.45 + 0.55 * attack) * (0.7 + 0.3 * slice);
  }

  // Stationary outer architectural glass pane reflecting the album cover (never sweeps across falling notes)
  float spine = q.x - wingSpineX(y, seed, tilt, aniso, symPhase, closing);
  float paneHalfW = mix(0.048, 0.022, closing);
  float pane = 1.0 - smoothstep(paneHalfW - 0.004, paneHalfW + 0.004, abs(spine));
  float paneRim = engraving(abs(spine) - paneHalfW, 0.0012);
  vec3 glass = pic(clamp(vec2(uv.x + 0.12 * tilt, uv.y), 0.01, 0.99), 0.85 + 1.5 * hiBright + 1.5 * uReducedFlash);
  glass = mix(glass, vec3(dot(glass, vec3(0.2126, 0.7152, 0.0722))), mono * 0.78);
  vec3 shape = ink * (detail + wash) + glass * pane * (0.42 + 0.12 * contrast);

  // ── Phase 5: Player-Performed Phrase Memory & Reprise Resonance Constellation ─────────
  // 8 musical bar-phase positions along each outer wing arch (0..7 left, 8..15 right)
  int baseSlot = hand < 0.0 ? 0 : 8;
  float gemCore = 0.0;
  float gemEcho = 0.0;
  float gemResonance = 0.0;
  float constellLine = 0.0;
  float echoLine = 0.0;

  vec2 prevNode = vec2(0.0);
  float prevMark = 0.0;
  float prevEcho = 0.0;
  for (int i = 0; i < 8; i++) {
    float fi = float(i);
    // Outro closing smoothly compresses the 8 vertical nodes toward the center crest
    float ny = mix(-0.36 + (fi / 7.0) * 0.72, -0.18 + (fi / 7.0) * 0.36, closing);
    float nx = wingSpineX(ny, seed, tilt, aniso, symPhase, closing);
    vec2 nodePos = vec2(nx, ny);
    float mark = uMarks[baseSlot + i];
    float echo = uEchoes[baseSlot + i] * repriseMix;

    if (mark > 0.02 || echo > 0.02) {
      vec2 dp = vec2(q.x - nodePos.x, y - nodePos.y);
      // Diamond crystal SDF scaled by performed note/hold duration
      float dDiam = abs(dp.x) + abs(dp.y);
      float rad = 0.009 + 0.010 * mark;
      if (mark > 0.02) {
        gemCore += (1.0 - smoothstep(rad * 0.45, rad, dDiam)) * mark;
        gemCore += engraving(dDiam - rad * 1.45, 0.0011) * mark * 0.75;
      }
      if (echo > 0.02) {
        float echoRad = 0.014 + 0.009 * echo;
        gemEcho += engraving(dDiam - echoRad, 0.0012) * echo;
      }
      // Reprise Resonance: when the player re-performs a slot remembered from the first chorus,
      // an expanded concentric double-diamond halo blooms cleanly at that architectural vertex!
      if (mark > 0.05 && echo > 0.05) {
        float resRad = 0.024 + 0.008 * min(mark, echo);
        gemResonance += engraving(dDiam - resRad, 0.0014) * min(1.0, mark * echo * 1.6);
      }
    }

    // Constellation polyline connecting consecutive performed / remembered vertices
    if (i > 0) {
      if (mark > 0.04 && prevMark > 0.04) {
        float segD = sdSeg2(vec2(q.x, y), prevNode, nodePos);
        constellLine = max(constellLine, engraving(segD, 0.0010) * min(mark, prevMark));
      }
      if (echo > 0.04 && prevEcho > 0.04) {
        float segD = sdSeg2(vec2(q.x, y), prevNode, nodePos);
        echoLine = max(echoLine, engraving(segD, 0.0008) * min(echo, prevEcho));
      }
    }
    prevNode = nodePos;
    prevMark = mark;
    prevEcho = echo;
  }

  // Smooth opening curtain from first-hit hand side; intro starts as a single luminous contour spine
  float openGain = mix(0.18, 1.0, smoothstep(0.0, 1.0, openSide)) * (1.0 - 0.48 * closing);
  float spineHighlight = engraving(spine, 0.00075) * (0.34 + 0.22 * max(0.0, hand * lastHand) + 0.24 * activeShare);
  float glassRim = paneRim * (0.28 + 0.30 * openSide) * (1.0 - 0.35 * closing);

  vec3 markCol = mix(uColC, vec3(1.0), 0.38);
  // Settle into one jacket colour as the motif folds. No per-hit gain change.
  markCol = mix(markCol, uPhraseMeta.w < 0.0 ? uColA : uColB, abs(uPhraseMeta.w) * closing * 0.32);
  vec3 echoCol = mix(uColA, vec3(0.82, 0.94, 1.0), 0.45);
  vec3 resCol = mix(vec3(1.0, 0.88, 0.56), uColC, 0.32);

  vec3 gems = markCol * (gemCore * 0.68 + constellLine * 0.56)
            + echoCol * (gemEcho * 0.72 + echoLine * 0.44)
            + resCol * (gemResonance * 0.88);

  // Subtle HUD-card breathing zone dampening near mid-wing so SCORE/FEVER readouts stay effortless to scan
  float hudClear = 1.0 - 0.24 * exp(-pow((uv.y - 0.52) / 0.22, 2.0));

  // HDR emissive wing filigree: clearly visible at default brightness (0.35), strictly damped at hiBright & reducedFlash
  float emSafety = (1.0 - 0.58 * hiBright) * (1.0 - 0.68 * uReducedFlash);
  wingEmissive = fade * emSafety * hudClear * (
    emCol * (emDetail * openGain * 0.46 + spineHighlight * 0.66 + glassRim * 0.50)
    + gems * (0.62 + 0.22 * repriseMix)
  );

  return fade * (shape * openGain * 0.68 + ink * (spineHighlight + glassRim * 0.38) + gems * 0.44 * hudClear);
}
`;
