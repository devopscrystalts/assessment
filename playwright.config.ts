import { defineConfig, devices } from '@playwright/test';

/**
 * Browser tests against the real app.
 *
 * No `webServer` block on purpose. Playwright would spawn `npm run dev` through
 * a shell, and on this machine a Git-Bash shell rewrites `API_PREFIX=/api/
 * assessment` into a Windows path, so every route 404s and the failure looks
 * like a broken app rather than a broken shell. Start the stack yourself:
 *
 *     npm run docker:up
 *     npm run dev          # PowerShell
 *     npm run test:e2e
 *
 * These tests are excluded from `npm test` (vitest) — they need a database, a
 * server and a browser, which is a different contract from a unit suite.
 */
export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI ? 'line' : [['list']],
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: 'http://localhost:5178/assessment-engine/',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // A synthetic camera, granted without a prompt. Without it a paper
        // proctored at Standard cannot be sat here at all — `requireCamera` is
        // a hard stop — so the camera-based half of proctoring would be the
        // half no test ever touched.
        permissions: ['camera'],
        launchOptions: {
          args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
        },
      },
    },
  ],
});
