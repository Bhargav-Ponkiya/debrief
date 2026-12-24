import { expect, test } from '@playwright/test';

test('landing page explains the product and offers both paths once the server is ready', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Your documents');
  await expect(page.getByRole('link', { name: 'Use your documents' })).toHaveAttribute('href', '/setup');
  await expect(page.getByRole('button', { name: 'Start a call' })).toBeEnabled({ timeout: 90_000 });
  await expect(page.getByText('Agent right now')).toBeVisible();
});

test('how-it-works and history pages render', async ({ page }) => {
  await page.goto('/how-it-works');
  await expect(page.getByRole('table')).toContainText('No dead air');
  await page.goto('/history');
  await expect(page.getByRole('heading', { name: 'How the agent has evolved' })).toBeVisible();
  await expect(page.getByText(/^v1$/).first()).toBeVisible({ timeout: 90_000 });
});

test('unknown routes show a 404 page', async ({ page }) => {
  await page.goto('/nope/at/all');
  await expect(page.getByRole('heading', { name: 'This page doesn’t exist' })).toBeVisible();
});

test('a full voice call: greeting, conversation, hang up, review', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Start a call' }).click({ timeout: 90_000 });
  await page.getByRole('button', { name: 'Allow microphone and call' }).click();

  const transcript = page.getByRole('list', { name: 'Transcript' });
  // Greeting from the agent.
  await expect(transcript).toContainText('NovaTel', { timeout: 45_000 });
  await expect(page.getByText('Live', { exact: true })).toBeVisible();
  // The fake microphone says it was charged twice; the agent must answer.
  await expect(transcript).toContainText(/charged/i, { timeout: 45_000 });
  await expect(page.getByText(/last reply \d/)).toBeVisible({ timeout: 30_000 });
  // Let the second line (account number) play and get a reply.
  await expect(transcript).toContainText(/1 ?2 ?3 ?4 ?5|one two three/i, { timeout: 45_000 });
  await page.waitForTimeout(6000);

  await page.getByRole('button', { name: 'End call' }).click();
  await expect(page).toHaveURL(/\/calls\/[0-9a-f-]{36}$/, { timeout: 15_000 });
  await expect(page.getByRole('region', { name: 'Score' }).getByText(/out of 100|points checked/)).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText('What the agent learned')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Per-reply latency' })).toBeVisible();

  // The call shows up in this browser's history.
  await page.goto('/history');
  await expect(page.getByRole('link', { name: /agent v\d/ }).first()).toBeVisible();
});
