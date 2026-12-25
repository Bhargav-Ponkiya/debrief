import { expect, test, type Page } from '@playwright/test';

const HANDBOOK = 'client/public/samples/larkspur-cycles-handbook.md';

async function createWorkspace(page: Page, company: string, files: Parameters<ReturnType<Page['locator']>['setInputFiles']>[0]) {
  await page.goto('/setup');
  await page.getByLabel('Company name').fill(company);
  await page.getByLabel('Documents', { exact: true }).setInputFiles(files);
  await page.getByRole('button', { name: 'Create the agent' }).click({ timeout: 90_000 });
  await expect(page).toHaveURL(/\/w\/[0-9a-f-]{36}$/);
}

async function deleteWorkspace(page: Page) {
  await page.getByRole('button', { name: 'Delete this workspace now' }).click();
  await page.getByRole('button', { name: 'Delete workspace' }).click();
  await expect(page).toHaveURL(/\/setup$/);
}

test('a new visitor uploads a document and gets a sourced voice answer within 3 minutes', async ({ page }) => {
  // Starts on the landing page with an awake server; a cold start of the free host comes on top.
  await page.goto('/');
  const startedAt = Date.now();
  await page.getByRole('link', { name: 'Use your documents' }).click();
  await expect(page.getByText('Don’t upload anything confidential or personal.')).toBeVisible();
  await page.getByLabel('Company name').fill('Larkspur Cycles');
  await page.getByLabel('Documents', { exact: true }).setInputFiles(HANDBOOK);
  await page.getByRole('button', { name: 'Create the agent' }).click({ timeout: 90_000 });
  await page.getByRole('button', { name: 'Call your agent' }).click({ timeout: 60_000 });
  const workspaceUrl = page.url().replace(/\/call$/, '');
  await page.getByRole('button', { name: 'Allow microphone and call' }).click();

  // The fake microphone asks what a full service costs.
  const transcript = page.getByRole('list', { name: 'Transcript' });
  await expect(transcript).toContainText('Larkspur Cycles', { timeout: 45_000 });
  await expect(transcript.locator('mark').first()).toContainText('A full service costs $120', { timeout: 45_000 });
  // The agent's own words, not the passage quoted beside them.
  const reply = transcript
    .getByRole('listitem')
    .filter({ has: page.locator('mark') })
    .first()
    .locator('p')
    .first();
  await expect(reply).toContainText('120');
  const seconds = Math.round((Date.now() - startedAt) / 1000);
  test.info().annotations.push({ type: 'landing page to sourced answer', description: `${seconds} s` });
  console.log(`landing page to sourced answer: ${seconds} s`);
  expect(seconds).toBeLessThan(180);

  // The orb follows the sound that is really playing.
  const loudest = await page.getByTestId('orb').evaluate(async (orb) => {
    let max = 0;
    for (let i = 0; i < 60; i++) {
      if (orb.getAttribute('data-state') === 'speaking') max = Math.max(max, Number(getComputedStyle(orb).getPropertyValue('--level')));
      await new Promise((r) => setTimeout(r, 50));
    }
    return max;
  });
  expect(loudest).toBeGreaterThan(0.15);

  // Then it asks something the handbook doesn't say.
  await expect(transcript.getByText('Not in the documents')).toBeVisible({ timeout: 45_000 });
  const form = page.getByRole('form', { name: 'Message to the team' });
  await expect(form.getByLabel('Question for the team')).toHaveValue(/price.?match/i);
  await form.getByLabel(/Email or phone/).fill('visitor@example.com');
  await form.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Sent to the team')).toBeVisible();

  await page.getByRole('button', { name: 'End call' }).click();
  await expect(page).toHaveURL(/\/w\/[0-9a-f-]{36}\/calls\/[0-9a-f-]{36}$/, { timeout: 15_000 });
  await expect(page.getByRole('region', { name: 'Score' }).getByText(/out of 100|points checked/)).toBeVisible({ timeout: 90_000 });
  const replies = page.getByRole('list', { name: 'Replies' });
  await expect(replies.locator('mark').first()).toContainText('A full service costs $120');
  await expect(replies.getByText('Not in the documents').first()).toBeVisible();

  // The missing fact goes on the owner's list, and only the owner's words fill it.
  const missing = page.getByRole('region', { name: 'Missing from your documents' });
  await expect(missing.getByText(/price.?match/i)).toBeVisible();
  await missing.getByRole('link', { name: /^Answer/ }).click();
  const box = page.getByRole('textbox', { name: /^Your answer to: .*price.?match/i });
  await expect(box).toHaveValue('');
  await box.fill('Yes. We match the price of any shop in town if you show us their offer.');
  await page.getByRole('button', { name: 'Save answer' }).click();
  await expect(page.getByText('All answered.')).toBeVisible();

  await page.goto(workspaceUrl);
  await expect(page.getByText('Your answers to callers')).toBeVisible();
  await expect(page.getByText('visitor@example.com')).toBeVisible();
  await expect(page.getByRole('link', { name: /long$/ })).toBeVisible();
  await deleteWorkspace(page);
});

test('the private link opens the workspace elsewhere; the address alone does not', async ({ page, browser, baseURL }) => {
  await createWorkspace(page, 'Fern and Sons', {
    name: 'faq.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('We are open from 9 am to 5 pm on weekdays. The shop is closed at weekends.'),
  });
  await expect(page.getByText('Your agent is ready to answer')).toBeVisible({ timeout: 60_000 });
  const id = page.url().split('/').pop()!;
  const key = await page.evaluate((w) => JSON.parse(localStorage.getItem('debrief.workspaces')!).find((s: { id: string }) => s.id === w).key as string, id);

  const elsewhere = await browser.newContext({ baseURL });
  const other = await elsewhere.newPage();
  await other.goto(`/w/${id}`);
  await expect(other.getByRole('heading', { name: 'Workspace not found' })).toBeVisible();
  await other.goto(`/w/${id}/call`);
  await expect(other.getByRole('heading', { name: 'Workspace not found' })).toBeVisible();

  const sent: string[] = [];
  other.on('request', (r) => sent.push(r.url()));
  await other.goto('/');
  await other.goto(`/w/${id}#key=${key}`);
  await expect(other.getByRole('heading', { name: 'Fern and Sons' })).toBeVisible();
  await expect(other).toHaveURL(new RegExp(`/w/${id}$`)); // the key left the address bar
  expect(sent.filter((u) => new URL(u).pathname.includes(key) || new URL(u).search.includes(key))).toEqual([]);
  await elsewhere.close();
  await deleteWorkspace(page);
});

test('problems with a document are explained and can be cleared', async ({ page }) => {
  await page.goto('/setup');
  await page.getByRole('button', { name: 'Create the agent' }).click({ timeout: 90_000 });
  await expect(page.getByText('Enter a name with at least two letters.')).toBeVisible();
  await page.getByLabel('Documents', { exact: true }).setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from('x') });
  await expect(page.getByText('The agent can read PDF, Markdown and plain text files.')).toBeVisible();

  // Named .pdf, but it isn't one: only the server can tell.
  await createWorkspace(page, 'Fern and Sons', { name: 'broken.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 nothing here') });
  await expect(page.getByText('No text could be read')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Call your agent' })).toBeDisabled();
  await page.getByRole('button', { name: 'Delete broken.pdf' }).click();
  await page.getByRole('button', { name: 'Really delete broken.pdf' }).click();
  await expect(page.getByText('broken.pdf')).toHaveCount(0);

  await expect(page.getByText('0 of 10')).toBeVisible();
  await page.getByLabel('Address of a public web page').fill('http://127.0.0.1:3001/api/health');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByText('Only public http and https pages can be read')).toBeVisible({ timeout: 30_000 });
  await deleteWorkspace(page);
});
