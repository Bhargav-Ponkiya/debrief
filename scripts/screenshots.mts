/**
 * Captures the UI at 375 / 768 / 1440 px in light and dark themes, including a live call
 * (fake microphone) and its review. Output: audit-screens/after/ (gitignored).
 *
 * Usage: npx tsx scripts/screenshots.mts [baseUrl]   (default http://localhost:5173)
 * Spends one real call per width.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Page } from '@playwright/test';

const BASE = process.argv[2] ?? 'http://localhost:5173';
const OUT = resolve('audit-screens/after');
const WIDTHS = [375, 768, 1440];
const caller = resolve('e2e/fixtures/caller.wav');
mkdirSync(OUT, { recursive: true });

async function both(page: Page, name: string, width: number) {
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
    await page.waitForTimeout(150);
    await page.screenshot({ path: `${OUT}/${name}-${width}-${theme}.png`, fullPage: true });
  }
}

const browser = await chromium.launch({
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${caller}`, '--autoplay-policy=no-user-gesture-required'],
});
for (const width of WIDTHS) {
  const ctx = await browser.newContext({ viewport: { width, height: width < 500 ? 812 : 900 }, permissions: ['microphone'], reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`);
  await page.getByRole('button', { name: 'Start a call' }).waitFor({ state: 'visible' });
  await page.waitForFunction(() => !document.querySelector('button[aria-disabled="true"]'), null, { timeout: 90_000 });
  await both(page, 'home', width);
  for (const [path, name] of [
    ['/how-it-works', 'how'],
    ['/history', 'history'],
    ['/does-not-exist', '404'],
  ] as const) {
    await page.goto(`${BASE}${path}`);
    await page.waitForTimeout(1200);
    await both(page, name, width);
  }

  await page.goto(`${BASE}/call?s=billing_dispute`);
  await both(page, 'call-primer', width);
  await page.getByRole('button', { name: 'Allow microphone and call' }).click();
  const transcript = page.getByRole('list', { name: 'Transcript' });
  await transcript
    .getByText(/charged/i)
    .first()
    .waitFor({ timeout: 60_000 });
  await page.getByText(/last reply \d/).waitFor({ timeout: 30_000 });
  await page.screenshot({ path: `${OUT}/call-live-${width}-dark.png`, fullPage: true });
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'));
  await page.screenshot({ path: `${OUT}/call-live-${width}-light.png`, fullPage: true });
  await page.waitForTimeout(9000);
  await page.getByRole('button', { name: 'End call' }).click();
  await page.waitForURL(/\/calls\//);
  await page.getByText('out of 100').waitFor({ timeout: 90_000 });
  await both(page, 'result', width);
  await page.goto(`${BASE}/history`);
  await page.waitForTimeout(1500);
  await both(page, 'history-with-calls', width);
  // The same visitor from a country without live calls (see shared/src/region.ts).
  const away = await browser.newContext({ viewport: { width, height: width < 500 ? 812 : 900 }, reducedMotion: 'reduce', extraHTTPHeaders: { 'x-vercel-ip-country': 'DE' } });
  const restricted = await away.newPage();
  await restricted.goto(`${BASE}/`);
  await restricted.getByRole('link', { name: 'Play a recorded call' }).first().waitFor();
  await restricted.waitForTimeout(1500);
  await both(restricted, 'restricted-home', width);
  await restricted.goto(`${BASE}/recorded-call`);
  await both(restricted, 'recorded-start', width);
  await restricted.getByRole('slider').fill('39');
  await restricted.getByRole('button', { name: 'Play the call' }).click();
  await restricted.waitForTimeout(2500);
  await restricted.screenshot({ path: `${OUT}/recorded-playing-${width}-light.png` });
  await restricted.getByRole('button', { name: 'Pause' }).click();
  await both(restricted, 'recorded-paused', width);
  const gap = await restricted.getByRole('group', { name: 'Transcript, scrollable' }).evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  if (gap > 2) console.log('transcript is not scrolled to its end', gap);
  await restricted.locator('#review').screenshot({ path: `${OUT}/recorded-review-${width}-light.png` });
  await away.close();

  await ctx.close();
  console.log('captured', width);
}
await browser.close();
