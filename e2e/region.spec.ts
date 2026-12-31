import { expect, test } from '@playwright/test';

/**
 * Local only: the dev server lets a request choose its country with x-vercel-ip-country, which Vercel
 * sets itself in production. No live call is made, so these spend no quota.
 */
test.skip(!!process.env.E2E_BASE_URL, 'a deployment decides the country itself');

for (const [country, line] of [
  ['DE', /can’t serve the EEA, UK or Switzerland/],
  ['CN', /isn’t offered there/],
  ['XX', /couldn’t tell your country/],
] as const) {
  test.describe(`visitor from ${country}`, () => {
    test.use({ extraHTTPHeaders: { 'x-vercel-ip-country': country } });

    test('is told why, and gets a recorded call with its review', async ({ page }) => {
      await page.goto('/');
      await expect(page.getByText(line)).toHaveCount(1);
      await expect(page.getByRole('button', { name: 'Start a call' })).toHaveCount(0);
      await page.getByRole('link', { name: 'Play a recorded call' }).first().click();
      await expect(page).toHaveURL(/\/recorded-call$/);

      await page.getByRole('button', { name: 'Play the call' }).click();
      const soFar = page.getByRole('region', { name: 'Transcript so far' });
      await expect(soFar).toContainText('reached Larkspur Cycles');
      await page.getByRole('slider', { name: 'Position in the call' }).fill('45');
      await expect(soFar).toContainText("I can't find that in the documents I have");
      await expect(page.getByText('out of 100', { exact: true })).toBeVisible();
      await expect(page.getByText('Do you offer riding lessons for children?')).toBeVisible();
    });

    test('is offered the recorded call instead of an upload', async ({ page }) => {
      await page.goto('/setup');
      await expect(page.getByRole('heading', { name: 'Uploads and live calls are off in your region' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Choose a file' })).toHaveCount(0);
      await expect(page.getByRole('main').getByRole('link', { name: 'Play a recorded call' })).toBeVisible();
    });

    test('cannot reach a live call or an upload by URL or by calling the API', async ({ page }) => {
      await page.goto('/call');
      await expect(page).toHaveURL(/\/recorded-call$/);
      const refused = await page.evaluate(async () => {
        const session = localStorage.getItem('debrief.session')!;
        const { token } = await (await fetch('/api/region', { headers: { 'x-debrief-session': session } })).json();
        const attempt = async (region: string, path = '/api/calls') => {
          const res = await fetch(path, { method: 'POST', headers: { 'x-debrief-session': session, 'x-debrief-region': region } });
          return [res.status, (await res.json()).code];
        };
        return [
          await attempt(token),
          await attempt('US'),
          await attempt(token, '/api/workspaces'),
          await attempt(token, '/api/workspace/documents'),
          await attempt(token, '/api/workspace/links'),
          await attempt(token, '/api/workspace/tests/draft'),
          await attempt(token, '/api/workspace/trials'),
        ];
      });
      expect(refused).toEqual([
        [451, 'REGION_RESTRICTED'],
        [451, 'REGION_RESTRICTED'],
        [451, 'REGION_RESTRICTED'],
        [451, 'REGION_RESTRICTED'],
        [451, 'REGION_RESTRICTED'],
        [451, 'REGION_RESTRICTED'],
        [451, 'REGION_RESTRICTED'],
      ]);
    });
  });
}

test('the recorded call works while the API is asleep', async ({ browser }) => {
  const context = await browser.newContext({ extraHTTPHeaders: { 'x-vercel-ip-country': 'FR' } });
  const page = await context.newPage();
  await page.route(/\/api\/(health|status|prompt|calls)/, (route) => route.abort());
  await page.goto('/');
  await page.getByRole('link', { name: 'Play a recorded call' }).first().click();
  await page.getByRole('button', { name: 'Play the call' }).click();
  await expect(page.getByRole('region', { name: 'Transcript so far' })).toContainText('reached Larkspur Cycles');
  await expect(page.getByText('Waking the server')).toHaveCount(0);
  await context.close();
});
