import { existsSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HOUSE_PICTURES, TURN_MOST_DEG, TURN_STEP_DEG, housePicture } from './housePictures';
import { turnHue } from './palette';

describe('the stage’s house pictures', () => {
  it('every name has its file, and every file its name', () => {
    const files = readdirSync('public/backdrops')
      .filter((f) => f.endsWith('.webp'))
      .map((f) => f.replace(/\.webp$/, ''))
      .sort();
    expect(files).toEqual([...HOUSE_PICTURES].sort());
    for (const name of HOUSE_PICTURES) expect(existsSync(`../assets-src/backdrops/${name}.jpg`)).toBe(true);
  });

  it('a song has the same picture and the same turn of its colours every time', () => {
    const a = housePicture(3868173531);
    expect(housePicture(3868173531)).toEqual(a);
    expect(a.url).toBe(`/backdrops/${a.name}.webp`);
    expect(Math.abs(a.turn) % TURN_STEP_DEG).toBe(0);
    expect(Math.abs(a.turn)).toBeLessThanOrEqual(TURN_MOST_DEG);
  });

  it('over many songs every picture is used, in every turn of its colours', () => {
    const seen = new Map<string, Set<number>>();
    // (song numbers as the show makes them of an id: spread over 32 bits)
    let n = 0x9e3779b9;
    for (let i = 0; i < 4000; i++) {
      n = (Math.imul(n ^ (n >>> 15), 0x2c1b3c6d) + 0x297a2d39) >>> 0;
      const { name, turn } = housePicture(n);
      if (!seen.has(name)) seen.set(name, new Set());
      seen.get(name)!.add(turn);
    }
    expect([...seen.keys()].sort()).toEqual([...HOUSE_PICTURES].sort());
    for (const turns of seen.values()) expect([...turns].sort((x, y) => x - y)).toEqual([-60, -30, 0, 30, 60]);
  });
});

describe('turning a picture’s colours', () => {
  it('a third of the way round, red is green, green blue; greys and what shows through stay', () => {
    const px = [255, 0, 0, 255, 0, 255, 0, 200, 90, 90, 90, 255, 0, 0, 0, 0];
    turnHue(px, 120);
    expect(px).toEqual([0, 255, 0, 255, 0, 0, 255, 200, 90, 90, 90, 255, 0, 0, 0, 0]);
  });

  it('a colour is as vivid and as bright after it as before', () => {
    const px = [200, 80, 40, 255];
    turnHue(px, 30);
    expect(Math.max(px[0], px[1], px[2])).toBe(200);
    expect(Math.min(px[0], px[1], px[2])).toBe(40);
    expect(px[3]).toBe(255);
  });

  it('a turn the other way is the same as the rest of the way round', () => {
    const back = [200, 80, 40, 255];
    const round = [200, 80, 40, 255];
    turnHue(back, -60);
    turnHue(round, 300);
    expect(back).toEqual(round);
  });

  it('no turn, and a whole turn, change nothing', () => {
    const px = [200, 80, 40, 255, 10, 220, 130, 255];
    const before = [...px];
    turnHue(px, 0);
    expect(px).toEqual(before);
    turnHue(px, 360);
    expect(px).toEqual(before);
  });
});
