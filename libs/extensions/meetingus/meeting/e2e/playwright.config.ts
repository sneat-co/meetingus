import { defineConfig, devices } from '@playwright/test';

// The meeting room's layout guarantee for the recording-consent prompt,
// in a real browser (jsdom cannot lay out): see consent-layout.e2e.ts.
// Blocking in CI (the e2e-smoke job, build-nx.yml); backend-free, it serves
// the library's sources through Vite (harness/). From the repo root:
//   pnpm exec playwright test --config=libs/meeting/e2e/playwright.config.ts
// MEETING_LAYOUT_FULL=1 runs the full matrix (every size, theme, language).
export default defineConfig({
  testDir: '.',
  testMatch: '*.e2e.ts',
  outputDir: '../../../test-results/meeting-layout',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 1 : 0,
  workers: process.env['CI'] ? 2 : 1,
  timeout: 120_000,
  reporter: process.env['CI'] ? [['github'], ['list']] : 'list',
  use: {
    baseURL: 'http://127.0.0.1:4291/',
    ...devices['Desktop Chrome'],
    deviceScaleFactor: 1,
    locale: 'en-GB',
    // CI uploads test-results/meeting-layout when this fails.
    trace: 'retain-on-failure',
  },
  webServer: {
    // Run from this directory (the config's); never pnpm inside the lib.
    command:
      'node ../../../node_modules/vite/bin/vite.js --config harness/vite.config.mts',
    url: 'http://127.0.0.1:4291/',
    timeout: 120_000,
    reuseExistingServer: !process.env['CI'],
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
