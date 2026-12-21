/** Smooth side lighting with the original hand, stem and phrase responses.
 * Keep this layer in screen space, separate from the polygons at the lane. */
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

vec3 wingLight(vec2 uv) {
  float side = uv.x < 0.5 ? -1.0 : 1.0;
  float open = side < 0.0 ? uPhrase.y : uPhrase.z;
  float closing = uPhrase.w;
  float fade = smoothstep(0.16, 0.45, abs(uv.x - 0.5));
  float gain = mix(0.14, 1.0, open) * (1.0 - 0.44 * closing);
  float safe = (1.0 - 0.55 * smoothstep(0.72, 1.0, uBright)) * (1.0 - 0.65 * uReducedFlash);

  // Interpolate the strength of neighbouring beats without drawing their positions.
  float slot = uv.y * 7.0;
  int i = (side < 0.0 ? 0 : 8) + min(6, int(slot));
  float k = smoothstep(0.0, 1.0, fract(slot));
  float mark = mix(uMarks[i], uMarks[i+1], k);
  float echo = mix(uEchoes[i], uEchoes[i+1], k) * uPhraseMeta.y;
  float hit = max(0.0, side * uPhraseMeta.x) * (uPerformance.x + uPerformance.y);
  float voice = uPerformance.z + 0.5 * uPerformance.w;

  vec3 tint = mix(uColA, uColB, 0.5 + 0.36 * sin(uPhrase.x + side * 1.6 + uv.y * 2.2));
  if (uMaterial == 0) tint = mix(tint, vec3(0.65, 0.82, 1.0), 0.42);
  if (uMaterial == 1) tint = mix(tint, vec3(1.0, 0.68, 0.37), 0.55);
  if (uMaterial == 2) tint = mix(tint, vec3(0.85, 0.64, 0.98), 0.32);
  if (uMaterial == 3) tint = mix(tint, vec3(0.38, 0.68, 1.0), 0.50);
  if (uMaterial == 4) tint = mix(tint, vec3(1.0, 0.52, 0.26), 0.45);
  if (uMaterial == 5) tint = mix(tint, vec3(0.56, 0.45, 1.0), 0.40);
  if (uMaterial == 7) tint = mix(tint, vec3(0.25, 1.0, 0.68), 0.42);
  tint = mix(tint, uPhraseMeta.w < 0.0 ? uColA : uColB, abs(uPhraseMeta.w) * closing);
  float light = 0.16 + 0.04 * uPhraseMeta.z + 0.045 * hit + 0.025 * voice;
  vec3 memory = uColC * (0.06 * mark + 0.04 * echo + 0.05 * mark * echo);
  return (tint * light + memory) * fade * gain * safe;
}
`;
