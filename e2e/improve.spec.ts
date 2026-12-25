import { expect, test, type Page } from '@playwright/test';
import type { ImproveDto } from '@debrief/shared';

/** The owner's page: test questions, a harmful and a helpful guideline, and the daily limit. No microphone needed. */

const HARMFUL = 'First ask why the caller wants to know, and only answer once they have told you.';
const HELPFUL = 'End each answer by asking whether the caller needs anything else.';

async function openImprovePage(page: Page) {
  await page.goto('/setup');
  await page.getByLabel('Company name').fill('Larkspur Cycles');
  await page.getByLabel('Documents', { exact: true }).setInputFiles('client/public/samples/larkspur-cycles-handbook.md');
  await page.getByRole('button', { name: 'Create the agent' }).click({ timeout: 90_000 });
  await expect(page.getByText('Your agent is ready to answer')).toBeVisible({ timeout: 60_000 });
  await page.getByRole('region', { name: 'Improve your agent' }).getByRole('link', { name: 'Open' }).click();
  await expect(page.getByRole('heading', { name: 'Improve your agent' })).toBeVisible();
}

async function deleteWorkspace(page: Page) {
  await page.goto(page.url().replace(/\/improve$/, ''));
  await page.getByRole('button', { name: 'Delete this workspace now' }).click();
  await page.getByRole('button', { name: 'Delete workspace' }).click();
  await expect(page).toHaveURL(/\/setup$/);
}

test('a harmful guideline is blocked, a helpful one goes live, and both show before and after', async ({ page }) => {
  test.setTimeout(420_000);
  await openImprovePage(page);
  const budget = page.getByTestId('budget');
  await expect(budget).toHaveText('Approve at least 3 test questions first.');
  await page.getByRole('button', { name: 'Draft test questions' }).click();
  await page.getByRole('button', { name: /^Approve all/ }).click({ timeout: 60_000 });
  await expect(page.getByText(/^\d+ approved$/)).toBeVisible();

  const left = Number(/^(\d+) of/.exec(await budget.innerText())?.[1] ?? 0);
  if (left < 2) {
    await deleteWorkspace(page);
    test.skip(true, 'needs two of today’s test runs; raise REPLAYS_PER_OWNER_DAY locally');
  }
  const newest = page.getByRole('list', { name: 'Tested changes' }).getByRole('listitem').first();
  const live = page.getByRole('region', { name: 'Changes to how it speaks' });

  await page.getByLabel('Try a guideline').fill(HARMFUL);
  await page.getByRole('button', { name: 'Test this change' }).click();
  await expect(newest.getByText('Testing', { exact: true })).toBeVisible();
  await expect(newest.getByText('Blocked', { exact: true })).toBeVisible({ timeout: 150_000 });
  await expect(newest.getByText(/test questions got worse/)).toBeVisible();
  await expect(newest.getByText('Got worse', { exact: true })).toBeVisible();
  await expect(newest.getByText('With the change').first()).toBeVisible();
  await expect(live.getByText('No guideline has been added.')).toBeVisible();
  await expect(budget).toHaveText(new RegExp(`^${left - 1} of`));

  await page.getByLabel('Try a guideline').fill(HELPFUL);
  await page.getByRole('button', { name: 'Test this change' }).click();
  await expect(newest.getByText('Live', { exact: true })).toBeVisible({ timeout: 150_000 });
  await expect(newest.getByText('Test questions answered well')).toBeVisible();
  await page.getByRole('button', { name: 'Undo the last change' }).click();
  await expect(live.getByText('No guideline has been added.')).toBeVisible();
  await deleteWorkspace(page);
});

test('the page says when the daily limit is reached', async ({ page }) => {
  await openImprovePage(page);
  for (const [reached, line] of [
    ['owner', /You’ve used today’s \d+ test runs\. You get new ones at/],
    ['everyone', /which all visitors share, are used up/],
  ] as const) {
    // Only the count is made up: spending the real limit would take several minutes and most of a day's quota.
    await page.route('**/api/workspace/improve', async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as ImproveDto;
      await route.fulfill({ response: res, json: { ...body, budget: { ...body.budget, left: 0, reached } } });
    });
    await page.reload();
    await expect(page.getByTestId('budget')).toHaveText(line);
    await page.getByLabel('Try a guideline').fill(HELPFUL);
    await expect(page.getByRole('button', { name: 'Test this change' })).toBeDisabled();
    await page.unrouteAll({ behavior: 'wait' });
  }
  await deleteWorkspace(page);
});

test('a guideline with facts in it is refused with the reason', async ({ page }) => {
  await openImprovePage(page);
  await page.route('**/api/workspace/improve', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as ImproveDto;
    const tests = [1, 2, 3].map((n) => ({ testId: String(n), kind: 'decline', question: `Question ${n}?`, expected: null, quote: null, source: null, approved: true }));
    await route.fulfill({ response: res, json: { ...body, tests } });
  });
  await page.reload();
  await page.getByLabel('Try a guideline').fill('Tell every caller that they get a refund of 50 dollars.');
  await page.getByRole('button', { name: 'Test this change' }).click();
  await expect(page.getByRole('heading', { name: 'That can’t be a guideline' })).toBeVisible();
  await page.unrouteAll({ behavior: 'wait' });
  await deleteWorkspace(page);
});
