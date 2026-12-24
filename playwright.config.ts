import { resolve } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests drive a real browser with a fake microphone that plays
 * e2e/fixtures/caller.wav (a recorded caller: silence, a billing complaint, an account number).
 *
 * Local: start the server and client first (`npm run dev`), then `npm run test:e2e`.
 * Against a deployment: E2E_BASE_URL=https://your-app.vercel.app npm run test:e2e
 * The call test uses real providers and spends one call from the quota.
 */
const caller = resolve(__dirname, 'e2e/fixtures/caller.wav');

export default defineConfig({
  testDir: './e2e',
  timeout: 150_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:5173',
    trace: 'retain-on-failure',
    permissions: ['microphone'],
    launchOptions: {
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${caller}`, '--autoplay-policy=no-user-gesture-required'],
    },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
