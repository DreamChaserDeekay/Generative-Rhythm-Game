import { defineConfig } from '@playwright/test';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

/**
 * How smoothly a play runs on this PC (npm run perf, perf/play.perf.ts): the built game from the analysis server,
 * as the desktop app has it, on the PC's own graphics card, in full HD and with the switches the app starts
 * Chromium with. (The E2E tests, playwright.config.ts, draw in software: they tell what is shown, not how fast.)
 */
const port = Number(process.env.GRG_PERF_PORT ?? 8798);
// backslashes on Windows: the web server's command runs in cmd.exe, which reads `../` at a command's start as a switch
const venvPython = process.platform === 'win32' ? '..\\server\\.venv\\Scripts\\python.exe' : '../server/.venv/bin/python';
const python = process.env.GRG_PYTHON ?? (existsSync(venvPython) ? venvPython : 'python');

// the app's graphics modes (GRG_GRAPHICS_MODE asks for one, as for the app itself)
const { MODES, modeOf } = createRequire(import.meta.url)('../desktop/graphicsMode.js') as {
  MODES: Record<string, [string, string?][]>;
  modeOf: (value?: string) => string;
};
const switches = MODES[modeOf(process.env.GRG_GRAPHICS_MODE)].map(([name, value]) => (value ? `--${name}=${value}` : `--${name}`));

export default defineConfig({
  testDir: './perf',
  testMatch: '**/*.perf.ts',
  outputDir: 'test-results/perf-out',
  timeout: 600_000,
  // Cold startup on a busy PC can take more than 5s. This only changes the UI
  // readiness deadline, not the play duration or the reported frame timings.
  expect: { timeout: 30_000 },
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    // (the whole browser without its window: the headless shell the E2E tests run in has no graphics card)
    channel: 'chromium',
    viewport: { width: 1920, height: 1080 },
    launchOptions: {
      // the sound goes out to the PC's own device, which its delay depends on (the play itself is too low to be heard, see the measuring)
      ignoreDefaultArgs: ['--mute-audio'],
      args: [
        '--autoplay-policy=no-user-gesture-required',
        '--enable-gpu',
        '--ignore-gpu-blocklist',
        ...(process.platform === 'win32' && !switches.some((s) => s.startsWith('--use-angle')) ? ['--use-angle=d3d11'] : []),
        ...switches,
        // tells how often the sound came too late for the device (play.perf.ts)
        '--enable-blink-features=AudioContextPlayoutStats',
        // not held to 60 frames a second: how many the PC could draw
        ...(process.env.GRG_PERF_UNCAPPED === '1' ? ['--disable-gpu-vsync', '--disable-frame-rate-limit'] : []),
      ],
    },
  },
  webServer: {
    // (its library is kept from one run to the next: the test song is analysed once)
    command: `"${python}" -m rhythm_server --port ${port} --data test-results/perf-data`,
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: { PYTHONPATH: '../server', GOOGLE_API_KEY: '', GEMINI_API_KEY: '', GOOGLE_CLOUD_PROJECT: '', GRG_STAGE_AI: '0' },
  },
});
