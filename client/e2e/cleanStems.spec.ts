import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeSongs, songInfo } from './songSelect';

// Independent of a model download, real HTMLMediaElement and Web Audio decoders.
function tone(hz: number) {
  const sr = 16000;
  const pcm = Buffer.alloc(sr * 2 * 12);
  for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(3000 * Math.sin(2 * Math.PI * i * hz / sr)), 2 * i);
  const wav = Buffer.alloc(44);
  wav.write('RIFF');
  wav.writeUInt32LE(36 + pcm.length, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sr, 24);
  wav.writeUInt32LE(sr * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([wav, pcm]);
}

test('song settings: separate once, audition one instrument, restore the mix and bypass clean keysounds', async ({ page }) => {
  const [song] = fakeSongs(1, 'ready');
  // Chromium downloads go straight to the server and may bypass route.fulfill.
  // Seed only the isolated e2e library, with actual FLAC and ZIP responses.
  const response = await page.request.post('/api/songs', {
    multipart: { file: { name: 'clean-stems-e2e.wav', mimeType: 'audio/wav', buffer: tone(440) } },
  });
  expect(response.ok()).toBe(true);
  const imported = await response.json();
  song.id = imported.song.id;
  song.audioHash = imported.song.audioHash;
  const base = '/api/songs/' + song.id;
  const folder = join('test-results', 'e2e-data', 'songs', song.id, 'bs-sw-stereo-1');
  const config = JSON.parse(readFileSync('../config/analysis.json', 'utf8'));
  const revision = 'bs-sw-stereo-1-take1';
  const flac = Buffer.from(await (await page.request.get(base + '/audio')).body());
  expect(flac.subarray(0, 4).toString()).toBe('fLaC');
  const names = ['bass', 'drums', 'other', 'vocals', 'guitar', 'piano'];
  mkdirSync(folder, { recursive: true });
  for (const k of names) writeFileSync(join(folder, k + '.flac'), flac);
  writeFileSync(join(folder, 'manifest.json'), JSON.stringify({
    revision, device: 'cpu', audioHash: song.audioHash, names, frames: 44100 * 12, sampleRate: 44100,
    sha256: config.ml.models.roformer.sha256, hopMs: 20, melody: 'g'.repeat(600),
    sizes: Object.fromEntries(names.map((k) => [k, flac.length])),
  }));
  const requests: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route((url) => url.pathname === '/api/songs', (route) => route.fulfill({ json: { songs: [song] } }));
  let state = 'idle';
  let enabled = true;
  let starts = 0;
  let first = true;
  await page.route((url) => url.pathname === base + '/separation', (route) => {
    if (first) {
      first = false;
      return route.fulfill({ status: 503 });
    }
    const action = route.request().postDataJSON()?.action;
    if (action === 'start') {
      starts++;
      state = 'running';
    } else if (action === 'disable' || action === 'enable') enabled = action === 'enable';
    else if (action === 'cancel') state = 'idle';
    else if (state === 'running' && starts === 2) state = 'ready';
    return route.fulfill({ json: {
      state, device: 'cpu', step: '악기 분리', fraction: 0.45, enabled, available: true, downloadBytes: 699412152,
      names, revision, melody: 'ggppoo', hopMs: 100,
    } });
  });
  await page.route((url) => url.pathname === base + '/separation/piano', (route) => route.fulfill({ status: 404 }));
  page.on('request', (req) => {
    const path = new URL(req.url()).pathname;
    if (path.startsWith(base + '/')) requests.push(path.split('/').pop()!);
  });
  await page.goto('/');
  await expect(page.getByTestId('song-item')).toHaveCount(1);
  await songInfo(page, 'manage');
  await page.getByTestId('separation-retry').click();
  const start = page.getByTestId('separation-start');
  await start.click();
  await expect(page.getByTestId('stem-separation')).toContainText('45%');
  await page.getByTestId('separation-cancel').click();
  await start.click();
  await expect(page.getByTestId('separation-use')).toHaveAttribute('aria-pressed', 'true');
  const position = () => page.evaluate(async (id) => {
    const path = '/src/audio/songPreview.ts';
    const { menuMusic } = (await import(/* @vite-ignore */ path)) as typeof import('../src/audio/songPreview');
    return menuMusic.songMs(id) ?? 0;
  }, song.id);
  await expect.poll(position).toBeGreaterThan(500);
  const before = await position();
  await page.getByTestId('solo-guitar').click();
  await expect.poll(() => requests.includes('guitar')).toBe(true);
  await expect.poll(position).toBeGreaterThanOrEqual(before - 100);
  await expect(page.getByTestId('stem-download')).toHaveAttribute('href', /separation\/guitar\?rev=bs-sw-stereo-1-take1/);
  await page.screenshot({ path: 'test-results/clean-stems/solo.png' });
  for (const [id, suffix] of [['stem-download', 'guitar.flac'], ['stems-download', 'stems.zip']]) {
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId(id).click()]);
    expect(download.suggestedFilename()).toContain(suffix);
    expect(await download.failure()).toBeNull();
    const file = readFileSync(await download.path());
    expect(file.subarray(0, 2).toString()).toBe(suffix.endsWith('zip') ? 'PK' : 'fL');
  }
  await page.getByTestId('solo-piano').click();
  await expect(page.getByTestId('solo-mix')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('stem-separation')).toContainText('원곡으로 돌아왔습니다.');
  await page.getByTestId('solo-guitar').click();
  await expect.poll(position).toBeGreaterThan(0);
  await page.getByTestId('separation-use').click();
  await expect(page.getByTestId('separation-use')).toHaveAttribute('aria-pressed', 'false');
  const plays = requests.filter((k) => k === 'audio').length;
  await page.keyboard.press('Escape');
  await expect.poll(() => requests.filter((k) => k === 'audio').length).toBeGreaterThan(plays);
  expect(errors).toEqual([]);
  if (imported.created) await page.request.delete(base);
});

test('keysound audio uses disjoint tracks, drops a partial set and avoids stale buffers on regeneration', async ({ page }) => {
  const base = '/api/songs/split-test';
  let revision = '1';
  const reads: string[] = [];
  await page.route((url) => url.pathname.startsWith(base), (route) => {
    const url = new URL(route.request().url());
    const name = url.pathname.split('/').pop()!;
    if (name === 'separation') return route.fulfill({ json: { state: 'ready', enabled: true, revision, melody: 'gpo', hopMs: 100 } });
    reads.push(name + (url.searchParams.get('rev') ?? ''));
    if (revision === '3' && name === 'piano') return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: 'audio/wav', body: tone(440) });
  });
  await page.goto('/');
  const load = () => page.evaluate(async () => {
    const path = '/src/audio/bufferCache.ts';
    const { stemBuffers } = (await import(/* @vite-ignore */ path)) as typeof import('../src/audio/bufferCache');
    const notes = [0, 100].map((t) => ({ lane: 0, beat: t / 500, t, type: 'tap', src: 'other' } as const));
    const result = await stemBuffers('split-test', ['other'], notes);
    return { tracks: [...result.buffers.keys()], map: result.route?.melody ?? null };
  });
  expect(await load()).toEqual({ tracks: ['guitar', 'piano'], map: 'gpo' });
  await load();
  expect(reads.sort()).toEqual(['guitar1', 'piano1']);
  revision = '2';
  await load();
  expect(reads).toContain('piano2');
  revision = '3';
  expect(await load()).toEqual({ tracks: ['other'], map: null });
  expect(reads).toContain('other');
});
