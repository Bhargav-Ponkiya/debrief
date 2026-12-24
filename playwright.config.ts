import { resolve } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests drive a real browser with a fake microphone that plays
 * e2e/fixtures/caller.wav (a recorded caller: silence, a billing complaint, an account number).
 *
 * Local: start the server and client first (`npm run dev`), then `npm run test:e2e`.
 * Against a deployment: E2E_BASE_URL=https://your-app.vercel.app npm run test:e2e
 * The two call tests use real providers and spend one call each from the quota.
 */
/** What the fake microphone plays: a billing complaint, or questions about the sample handbook. */
const speaking = (wav: string) => ({
  args: [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${resolve(__dirname, 'e2e/fixtures', wav)}`,
    '--autoplay-policy=no-user-gesture-required',
  ],
});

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
  },
  projects: [
    { name: 'demo', testIgnore: /workspace/, use: { ...devices['Desktop Chrome'], launchOptions: speaking('caller.wav') } },
    { name: 'workspace', testMatch: /workspace/, use: { ...devices['Desktop Chrome'], launchOptions: speaking('caller-documents.wav') } },
  ],
});
