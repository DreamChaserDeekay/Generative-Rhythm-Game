import { describe, expect, it } from 'vitest';
import type { MapperStatus } from '../api/client';
import { autoPrecision } from './SettingsScreen';

const status = (runtime: MapperStatus['runtime']) => ({ state: 'ready', runtime }) as MapperStatus;

describe('autoPrecision', () => {
  it('names what "자동" runs as: the worker’s word, else bf16, fp16 on compute capability 7, fp32', () => {
    expect(autoPrecision(status(undefined))).toBeNull();
    expect(autoPrecision(status({ device: 'cpu' }))).toBe('fp32');
    expect(autoPrecision(status({ device: 'cuda', capability: [8, 9], bf16: true }))).toBe('bf16');
    // installs from before the worker reported it: Volta and Turing (RTX 20xx, GTX 16xx) run fp16
    expect(autoPrecision(status({ device: 'cuda', capability: [7, 5], bf16: false }))).toBe('fp16');
    expect(autoPrecision(status({ device: 'cuda', capability: [6, 1], bf16: false }))).toBe('fp32');
    expect(autoPrecision(status({ device: 'cuda', capability: [7, 5], bf16: false, autoPrecision: 'fp32' }))).toBe('fp32');
    expect(autoPrecision(status({ device: 'cuda' }))).toBeNull();
  });
});
