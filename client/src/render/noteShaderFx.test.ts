import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  createNoteShaderUniforms,
  noteShaderFragmentDecl,
  noteShaderFragmentSnippet,
  noteShaderVertexDecl,
  noteShaderVertexHook,
  updateNoteShaderUniforms,
  type NoteShaderMode,
} from './noteShaderFx';
import { ART_LONGS, ART_MATERIALS, ART_NOTES, ART_SIDES } from './styleArt';
import { parseManifest } from './skinArt';

const MODES: readonly NoteShaderMode[] = ['tap', 'long-idle', 'long-held', 'side-tap', 'side-idle', 'side-held'];
const MEDIA = fileURLToPath(new URL('../../public/media/', import.meta.url));

describe('Phase 7A noteShaderFx real-time commercial note/long/side shaders', () => {
  it('freezes shader time & energy to 0 under still (prefers-reduced-motion) and calms under reducedFlash', () => {
    const u = createNoteShaderUniforms(-1.2, 42);
    updateNoteShaderUniforms(u, 12_345, 0.85, 0.9, -1.2, 42, true, false);
    expect(u.uNoteTime.value).toBe(0);
    expect(u.uNoteEnergy.value).toBe(0);
    expect(u.uNoteJudgeZ.value).toBe(-1.2);
    expect(u.uNoteTrackLen.value).toBe(42);

    updateNoteShaderUniforms(u, 12_345, 0.9, 1.0, -1.2, 42, false, true);
    expect(u.uNoteTime.value).toBe(0);
    expect(u.uNoteEnergy.value).toBeLessThanOrEqual(0.2);

    updateNoteShaderUniforms(u, 12_345, 0.8, 0.8, -1.2, 42, false, false, true);
    expect(u.uNoteTime.value).toBeCloseTo(12.345, 6);
    expect(u.uNoteEnergy.value).toBeGreaterThan(0.8);
    expect(u.uNoteEnergy.value).toBeLessThanOrEqual(1.0);

    // Paused (moving=false): holds uNoteTime steady while keeping static neon energy intact
    updateNoteShaderUniforms(u, 19_999, 0.8, 0.8, -1.2, 42, false, false, false);
    expect(u.uNoteTime.value).toBeCloseTo(12.345, 6);
    expect(u.uNoteEnergy.value).toBeGreaterThan(0.8);
  });

  it('produces valid GLSL hooks for every mode and keeps all sRGB outputs clamped to [0, 1]', () => {
    for (const mode of MODES) {
      const fDecl = noteShaderFragmentDecl(mode);
      const fSnip = noteShaderFragmentSnippet(mode);
      expect(fDecl).toContain('uniform float uNoteTime;');
      expect(fDecl).toContain('uniform float uNoteEnergy;');
      expect(fSnip).toContain('if ( uNoteEnergy > 0.001 )');
      expect(fSnip).toContain('vec3( 1.0 )');
      if (mode === 'tap') {
        expect(noteShaderVertexDecl(mode)).toContain('varying float vNoteWorldZ;');
        expect(noteShaderVertexHook(mode)).toContain('vNoteWorldZ = noteWorldPos.z;');
        expect(fDecl).toContain('varying float vNoteWorldZ;');
      } else {
        expect(noteShaderVertexDecl(mode)).toBe('');
        expect(noteShaderVertexHook(mode)).toBe('');
      }
    }
  });

  it('manifest covers every upgraded note, material, long note, and side FX texture with expected dimensions', () => {
    const manifest = parseManifest(JSON.parse(readFileSync(join(MEDIA, 'manifest.json'), 'utf-8')))!;
    for (const note of ART_NOTES) {
      expect(manifest.textures[`notes/${note}`]?.size, `notes/${note}`).toEqual([1024, 256]);
    }
    for (const mat of ART_MATERIALS) {
      expect(manifest.textures[`notes/${mat}`]?.size, `notes/${mat}`).toEqual([512, 512]);
    }
    for (const long of Object.keys(ART_LONGS)) {
      expect(manifest.textures[`longs/${long}`]?.size, `longs/${long}`).toEqual([512, 256]);
    }
    for (const side of ART_SIDES) {
      const expected = side === 'bar' ? [1024, 512] : [256, 128];
      expect(manifest.textures[`side/${side}`]?.size, `side/${side}`).toEqual(expected);
    }
  });
});
