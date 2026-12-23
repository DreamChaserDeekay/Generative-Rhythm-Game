import * as THREE from 'three';

/**
 * Light that keeps its colour where it piles up.
 *
 * Added one on another, lights of any colour end white: each channel reaches its top in turn, and a chord's four
 * hits were one white bar across the lanes. Laid over what is behind them by as much as they are bright
 * (premultiplied, the alpha the brightest channel shown), lights of one colour only get denser, and a light of
 * another colour takes over instead of whitening both. A light alone on the dark lane looks as it did added. It
 * costs nothing: the blend factors are all that differs. In the bloom's linear buffer as well, where an amber hit and
 * a cyan one beside it would add up to a white glow over both.
 */
export const LIGHT_OVER = {
  blending: THREE.CustomBlending,
  blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneMinusSrcAlphaFactor,
  blendSrcAlpha: THREE.OneFactor,
  blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
} as const;

/**
 * How much of what is behind it a light at full brightness covers. The rest shines through and adds to it: all of it
 * covered, a hit in blue was darker than the white judge line it lies on, a patch of paint and not a light, and one
 * hit's own lights did not pile up into its glow.
 */
export const LIGHT_COVER = 0.7;

/**
 * GLSL. `screenLight`: linear light as the screen shows it, with how bright that is (LIGHT_OVER's alpha). Light past
 * full brightness is brought down as a whole: clipped channel by channel, its weaker channels would catch up with
 * the brightest, and it would be white. `lightOut`: what an emitter drawn with LIGHT_OVER writes, on the screen
 * (`srgb` 1) and in the bloom's buffer (0).
 */
export const SCREEN_LIGHT_GLSL = `
vec3 linearToSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}
vec4 screenLight(vec3 lit) {
  float peak = max(lit.r, max(lit.g, lit.b));
  vec3 s = linearToSrgb(lit / max(peak, 1.0));
  return vec4(s, max(s.r, max(s.g, s.b)));
}
vec4 lightOut(vec3 lit, float srgb, float cover) {
  vec4 s = screenLight(lit);
  return srgb > 0.5 ? vec4(s.rgb, cover * s.a) * s.a : vec4(lit, cover * s.a);
}
vec4 lightOut(vec3 lit, float srgb) {
  return lightOut(lit, srgb, ${LIGHT_COVER.toFixed(2)});
}
`;

/** A plain picture of light (a halo) for the bloom's buffer, laid there as `lightOut` lays an emitter. */
export function haloMaterial(params: THREE.MeshBasicMaterialParameters): THREE.MeshBasicMaterial {
  const material = new THREE.MeshBasicMaterial({ ...params, ...LIGHT_OVER });
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <premultiplied_alpha_fragment>',
      `gl_FragColor.rgb *= gl_FragColor.a;
      gl_FragColor.a = ${LIGHT_COVER.toFixed(2)} * sRGBTransferOETF( vec4( vec3( min( max( gl_FragColor.r, max( gl_FragColor.g, gl_FragColor.b ) ), 1.0 ) ), 1.0 ) ).r;`,
    );
  };
  material.customProgramCacheKey = () => 'halo';
  return material;
}
