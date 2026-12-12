/**
 * Phase 7A Real-Time Commercial Note, Long-Note & Side-FX GLSL Shader Layer (`noteShaderFx.ts`).
 *
 * Injects zero-extra-draw-call commercial arcade polish directly into `tintMaterial()` while
 * strictly preserving every skin's unique texture, sRGB lane-color identity, `SUDDEN+`/`HIDDEN+`
 * clipping planes, SDR 1:1 parity across quality tiers, and `still`/`reducedFlash` accessibility:
 *
 *  - `tap`       : Judge-approach diagonal optical bevel specular sweep + subtle lower timing-edge glint.
 *  - `long-idle` : Twin luminous neon side-rail tubes + gentle upward holographic energy stream.
 *  - `long-held` : Electrified high-speed upward plasma chevron flow + bright white-core edge tubes.
 *  - `side-tap`  : Crisp holographic cyber-glass horizontal specular sheen on FX tap bars.
 *  - `side-idle` : Glowing chamfered left/right FX laser brackets + delicate transparent micro-scanlines.
 *  - `side-held` : Energized FX laser brackets + rhythmic holographic weave pulse (keeps key notes underneath >= 7:1).
 *
 * All outputs remain strictly inside [0, 1] SDR sRGB (no HDR bloom washout on notes) and identically
 * match across `low`/`medium`/`high`/`ultra` quality presets (0/255 A/B SDR drift).
 */

export type NoteShaderMode = 'tap' | 'long-idle' | 'long-held' | 'side-tap' | 'side-idle' | 'side-held';

export interface NoteShaderUniforms {
  uNoteTime: { value: number };
  uNoteEnergy: { value: number };
  uNoteJudgeZ: { value: number };
  uNoteTrackLen: { value: number };
}

export interface NoteShaderFxBinding {
  mode: NoteShaderMode;
  uniforms: NoteShaderUniforms;
}

export function createNoteShaderUniforms(judgeZ = 0, trackLen = 40): NoteShaderUniforms {
  return {
    uNoteTime: { value: 0 },
    uNoteEnergy: { value: 0 },
    uNoteJudgeZ: { value: judgeZ },
    uNoteTrackLen: { value: Math.max(1, trackLen) },
  };
}

export function updateNoteShaderUniforms(
  u: NoteShaderUniforms,
  perfNow: number,
  audioBass: number,
  fever: number,
  judgeZ: number,
  trackLen: number,
  still: boolean,
  reducedFlash: boolean,
  moving = true,
): void {
  u.uNoteJudgeZ.value = judgeZ;
  u.uNoteTrackLen.value = Math.max(1, trackLen);
  if (still) {
    u.uNoteTime.value = 0;
    u.uNoteEnergy.value = 0;
    return;
  }
  if (moving) u.uNoteTime.value = perfNow * 0.001;
  if (reducedFlash) {
    // Calm, static micro-sheen with zero flashing or periodic oscillation
    u.uNoteTime.value = 0;
    u.uNoteEnergy.value = 0.18;
    return;
  }
  const bass = Math.max(0, Math.min(1, audioBass));
  const fev = Math.max(0, Math.min(1, fever));
  u.uNoteEnergy.value = Math.min(1.0, 0.72 + bass * 0.2 + fev * 0.14);
}

/** Vertex shader declarations added only when a mode requires world-space Z (tap approach glint). */
export function noteShaderVertexDecl(mode: NoteShaderMode): string {
  return mode === 'tap' ? 'varying float vNoteWorldZ;\n' : '';
}

/** Vertex shader world-Z capture inserted immediately after `#include <project_vertex>`. */
export function noteShaderVertexHook(mode: NoteShaderMode): string {
  return mode === 'tap'
    ? 'vec4 noteWorldPos = modelMatrix * vec4( transformed, 1.0 );\nvNoteWorldZ = noteWorldPos.z;\n'
    : '';
}

/** Fragment shader uniform & varying declarations for `tintMaterial`. */
export function noteShaderFragmentDecl(mode: NoteShaderMode): string {
  return (
    'uniform float uNoteTime;\n' +
    'uniform float uNoteEnergy;\n' +
    'uniform float uNoteJudgeZ;\n' +
    'uniform float uNoteTrackLen;\n' +
    (mode === 'tap' ? 'varying float vNoteWorldZ;\n' : '')
  );
}

/**
 * Fragment shader sRGB enhancement snippet applied to `tinted` (`vec3` in sRGB 0..1)
 * and `tintTexel.a` inside `tintMaterial()` immediately before `sRGBTransferEOTF`.
 */
export function noteShaderFragmentSnippet(mode: NoteShaderMode): string {
  switch (mode) {
    case 'tap':
      return `
        if ( uNoteEnergy > 0.001 ) {
          float approach = smoothstep( uNoteJudgeZ - uNoteTrackLen * 0.36, uNoteJudgeZ + 0.15, vNoteWorldZ );
          float diag = vMapUv.x * 0.85 + vMapUv.y * 0.35;
          float phase = fract( vNoteWorldZ * 0.14 );
          float glint = exp( -pow( ( diag - phase ) * 7.2, 2.0 ) );
          float judgeEdge = smoothstep( 0.22, 0.0, vMapUv.y ) * 0.11;
          float lift = ( glint * 0.16 + judgeEdge ) * approach * uNoteEnergy;
          tinted = min( mix( tinted, vec3( 1.0 ), lift * 0.78 ) + tintTo * ( lift * 0.26 ), vec3( 1.0 ) );
        }
      `;
    case 'long-idle':
      return `
        if ( uNoteEnergy > 0.001 ) {
          float edgeDist = min( vMapUv.x, 1.0 - vMapUv.x );
          float rail = exp( -pow( max( 0.0, edgeDist - 0.045 ) * 26.0, 2.0 ) );
          float flow = 0.5 + 0.5 * sin( vMapUv.y * 6.28318 * 1.5 - uNoteTime * 6.8 );
          float chevY = fract( vMapUv.y * 1.25 - uNoteTime * 1.15 );
          float chev = exp( -pow( ( chevY - 0.5 - abs( vMapUv.x - 0.5 ) * 0.42 ) * 7.0, 2.0 ) );
          float coreMask = smoothstep( 0.48, 0.12, abs( vMapUv.x - 0.5 ) );
          float lift = ( rail * 0.14 + ( chev * 0.055 + flow * 0.025 ) * coreMask ) * uNoteEnergy;
          tinted = min( tinted + mix( tintTo, vec3( 1.0 ), 0.55 ) * lift, vec3( 1.0 ) );
        }
      `;
    case 'long-held':
      return `
        if ( uNoteEnergy > 0.001 ) {
          float edgeDist = min( vMapUv.x, 1.0 - vMapUv.x );
          float rail = exp( -pow( max( 0.0, edgeDist - 0.045 ) * 22.0, 2.0 ) );
          float flow = 0.5 + 0.5 * sin( vMapUv.y * 6.28318 * 2.0 - uNoteTime * 18.5 );
          float chevY = fract( vMapUv.y * 1.6 - uNoteTime * 3.1 );
          float chev = exp( -pow( ( chevY - 0.5 - abs( vMapUv.x - 0.5 ) * 0.45 ) * 7.5, 2.0 ) );
          float coreMask = smoothstep( 0.46, 0.05, abs( vMapUv.x - 0.5 ) );
          float boost = ( rail * 0.28 + ( chev * 0.24 + flow * 0.11 ) * coreMask ) * uNoteEnergy;
          tinted = min( mix( tinted, vec3( 1.0 ), boost * 0.65 ) + tintTo * ( boost * 0.35 ), vec3( 1.0 ) );
        }
      `;
    case 'side-tap':
      return `
        if ( uNoteEnergy > 0.001 ) {
          float edgeDist = min( vMapUv.x, 1.0 - vMapUv.x );
          float bracket = exp( -pow( max( 0.0, edgeDist - 0.03 ) * 30.0, 2.0 ) );
          float sheen = exp( -pow( ( vMapUv.x - fract( uNoteTime * 0.6 ) ) * 6.5, 2.0 ) ) * 0.14;
          float lift = ( bracket * 0.16 + sheen ) * uNoteEnergy;
          tinted = min( mix( tinted, vec3( 1.0 ), lift * 0.72 ), vec3( 1.0 ) );
        }
      `;
    case 'side-idle':
      return `
        if ( uNoteEnergy > 0.001 ) {
          float edgeDist = min( vMapUv.x, 1.0 - vMapUv.x );
          float bracket = exp( -pow( max( 0.0, edgeDist - 0.025 ) * 36.0, 2.0 ) );
          float scan = 0.5 + 0.5 * sin( ( vMapUv.y * 18.0 + abs( vMapUv.x - 0.5 ) * 10.0 ) - uNoteTime * 5.2 );
          float lift = ( bracket * 0.22 + scan * 0.025 ) * uNoteEnergy;
          tinted = min( tinted + mix( tintTo, vec3( 1.0 ), 0.62 ) * lift, vec3( 1.0 ) );
        }
      `;
    case 'side-held':
      return `
        if ( uNoteEnergy > 0.001 ) {
          float edgeDist = min( vMapUv.x, 1.0 - vMapUv.x );
          float bracket = exp( -pow( max( 0.0, edgeDist - 0.028 ) * 30.0, 2.0 ) );
          float scan = 0.5 + 0.5 * sin( ( vMapUv.y * 22.0 + abs( vMapUv.x - 0.5 ) * 12.0 ) - uNoteTime * 14.0 );
          // Keep interior subtle so overlapping key notes underneath stay >= 7.0:1 WCAG contrast
          float lift = ( bracket * 0.34 + scan * 0.04 ) * uNoteEnergy;
          tinted = min( mix( tinted, vec3( 1.0 ), lift * 0.52 ) + tintTo * ( lift * 0.28 ), vec3( 1.0 ) );
        }
      `;
  }
}
