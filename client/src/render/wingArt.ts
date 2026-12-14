/** Song-specific glasswork in screen space. Its fine lines never rotate through the playfield. */
export const WING_ART = `
uniform vec4 uForm; // edge normal, negative space and light centroid
uniform int uMaterial;
uniform vec4 uPerformance; // acoustic accent, low end, voice, sustained note
uniform vec4 uPhrase; // seed, opening, closing, last hand
uniform float uMarks[16];
uniform float uEchoes[16];

float engraving(float d, float width) {
  float aa = max(0.0005, fwidth(d));
  return 1.0 - smoothstep(width, width + aa, abs(d));
}

vec3 wingGlass(vec2 uv) {
  float edge = min(uv.x, 1.0 - uv.x);
  if (edge > 0.32) return vec3(0.0);
  float hand = uv.x < 0.5 ? -1.0 : 1.0;
  float fade = (1.0 - smoothstep(0.17, 0.31, edge)) * smoothstep(0.0, 0.04, edge);
  float seed = uPhrase.x;
  float count = 3.0 + 3.0 * (1.0 - uForm.y);
  vec2 q = vec2(edge * uAspect, uv.y - 0.5);
  float tilt = 0.36 * sin(uForm.x) + 0.20 * (uForm.z - 0.5);
  float y = q.y + (uForm.w - 0.5) * 0.22;
  float x = q.x + y * tilt;
  float t = uFlow * 0.11;
  float bass = uPerformance.y;
  float attack = uPerformance.x;
  float held = uPerformance.w;
  float detail = 0.0;
  float wash = 0.0;
  vec3 ink = mix(uColA, uColC, 0.58);
  if (uMaterial == 0) {
    // Quiet reflected crests and a narrow satin wash.
    float f = (y + 0.10 * sin(x * 6.0 + t) + 0.04 * sin(x * 13.0 - t)) * count;
    detail = engraving(fract(f) - 0.5, 0.002) * 0.46;
    wash = pow(0.5 + 0.5 * cos(f * 3.14159), 5.0) * (0.22 + 0.08 * held);
  } else if (uMaterial == 1) {
    float lens = length(vec2(x - 0.12, y - 0.2)) * (count + 1.0);
    float groove = fract(lens) - 0.5;
    detail = engraving(groove, 0.003) * (0.36 + attack * 0.42);
    wash = smoothstep(0.26, 0.5, groove) * (0.3 + 0.14 * cos(t + y * 6.0));
    ink = mix(ink, vec3(1.0, 0.69, 0.39), 0.42);
  } else if (uMaterial == 2) {
    float ribbon = y + 0.19 * sin(x * 4.1 + t) + 0.12 * cos(7.3 * x - t);
    detail = engraving(abs(ribbon) - 0.06, 0.0008) * 0.55;
    wash = exp(-abs(ribbon) * 9.0) * (0.42 + 0.35 * uPerformance.z);
  } else if (uMaterial == 3) {
    vec2 panes = vec2(q.x * (12.0 + count), (y + 0.5) * 25.0);
    float skyline = 11.0 + 6.0 * sin(floor(panes.x) * 4.35 + uForm.x);
    vec2 cell = abs(fract(panes) - 0.5);
    float lit = step(0.1, sin(dot(floor(panes), vec2(4.71, 7.32))));
    detail = step(panes.y, skyline) * lit * (1.0 - smoothstep(0.2, 0.27, max(cell.x, cell.y))) * (0.48 + 0.16 * bass);
    wash = 0.35 * exp(-abs(panes.y - skyline) * 0.38);
  } else if (uMaterial == 4) {
    float seam = fract((y + x * 0.76) * (count + 3.0)) - 0.5;
    detail = engraving(seam, 0.012) * (0.48 + 0.42 * attack);
    wash = 0.32 * smoothstep(0.1, 0.5, seam) * (0.75 + 0.25 * sin(375.0 * y));
  } else if (uMaterial == 5) {
    float face = fract(abs(x - 0.21) * count + abs(y) * 2.4) - 0.5;
    detail = engraving(face, 0.004) * 0.78;
    wash = smoothstep(0.03, 0.5, face) * (0.32 + 0.12 * cos(t + y * 4.0));
  } else if (uMaterial == 6) {
    float trace = fract((x + 0.18 * abs(y)) * (count + 2.0)) - 0.5;
    float dash = 0.5 + 0.5 * sin(y * 42.0 - t * 3.0);
    detail = engraving(trace, 0.005) * (0.31 + 0.56 * dash);
    wash = 0.18 * (1.0 - smoothstep(0.0, 0.32, abs(trace))) * (1.0 + bass);
  } else {
    float weave = min(abs(fract((y + 0.8 * x) * count) - 0.5), abs(fract((y - 0.8 * x) * count) - 0.5));
    detail = engraving(weave, 0.004) * (0.4 + 0.42 * attack);
    wash = 0.30 * smoothstep(0.14, 0.36, weave);
  }

  // Facets are stationary. The jacket reflection stays at the outside even during a spin.
  float spine = q.x - (0.13 + 0.065 * sin(6.0 * y + seed + tilt) + 0.08 * abs(y));
  float pane = 1.0 - smoothstep(0.042, 0.046, abs(spine));
  vec3 glass = pic(clamp(vec2(uv.x + 0.12 * tilt, uv.y), 0.01, 0.99), 0.7 + 1.5 * uReducedFlash);
  vec3 shape = ink * (detail + wash) + glass * pane * 0.40;
  float row = clamp(uv.y * 10.0 - 1.0, 0.0, 7.999);
  int slot = int(row) + (hand > 0.0 ? 8 : 0);
  float mark = uMarks[slot];
  float echo = uEchoes[slot];
  float dy = abs(fract(row) - 0.5) * 0.10;
  float d = abs(spine) + dy * (1.0 - 0.52 * mark);
  float core = 1.0 - smoothstep(0.004, 0.007, d);
  float halo = engraving(d - 0.014, 0.0008);
  vec3 gems = mix(uColC, vec3(1.0), 0.32) * (mark * core + echo * halo * 0.9);
  float open = mix(0.28, 1.0, uPhrase.y) * (1.0 - 0.65 * uPhrase.z);
  float line = engraving(spine, 0.0005) * (0.28 + 0.14 * max(0.0, hand * uPhrase.w));
  return fade * (shape * open * 0.66 + ink * line + gems);
}
`;
