import { defineConfig, devices } from '@playwright/test';

// The meeting room's layout guarantee for the recording-consent prompt,
// in a real browser (jsdom cannot lay out): see consent-layout.e2e.ts.
// Blocking in CI (the meeting-e2e job, frontend-ci.yml); backend-free, it serves
// the library's sources through Vite (harness/). From the repo root:
//   pnpm exec playwright test --config=libs/extensions/meetingus/meeting/e2e/playwright.config.ts
// MEETING_LAYOUT_FULL=1 runs the full matrix (every size, theme, language).
// MEETING_HARNESS_PORT moves the harness off 4291 (another worktree's
// harness may already be serving there, and would be reused).
const PORT = Number(process.env['MEETING_HARNESS_PORT'] || 4291);

export default defineConfig({
  testDir: '.',
  testMatch: '*.e2e.ts',
  outputDir: '../../../../../test-results/meeting-layout',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 1 : 0,
  workers: process.env['CI'] ? 2 : 1,
  timeout: 120_000,
  reporter: process.env['CI'] ? [['github'], ['list']] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}/`,
    ...devices['Desktop Chrome'],
    deviceScaleFactor: 1,
    locale: 'en-GB',
    // CI uploads test-results/meeting-layout when this fails.
    trace: 'retain-on-failure',
  },
  webServer: {
    // Run from this directory (the config's); never pnpm inside the lib.
    command: `node ../../../../../node_modules/vite/bin/vite.js --config harness/vite.config.mts --port ${PORT}`,
    url: `http://127.0.0.1:${PORT}/`,
    timeout: 120_000,
    reuseExistingServer: !process.env['CI'],
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
