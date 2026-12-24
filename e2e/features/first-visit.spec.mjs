import { test, expect } from '@playwright/test';
import { createFeatureBrowserEnvironment } from '../../scripts/feature-surface-acceptance/browser-environment.mjs';

let environment;

test.beforeAll(async () => {
  environment = await createFeatureBrowserEnvironment({ applicationRoot: process.env.FEATURE_BROWSER_APP_DIR, firstVisit: true });
});

test.afterAll(() => environment?.close());

test('the note about daily activity covers nothing and stays until it is closed', async ({ page }) => {
  await page.goto(`${environment.baseURL}/chat/new`);
  const notice = page.getByRole('alert').filter({ hasText: 'Anonymous daily activity sharing is on' });
  await expect(notice).toBeInViewport({ ratio: 1 });

  const field = page.locator('textarea').first();
  await field.click();
  await field.fill('Hello');
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await expect(send).toBeInViewport({ ratio: 1 });
  for (const button of await page.locator('main').getByRole('button').all()) {
    if (await button.isEnabled()) await button.click({ trial: true });
  }

  const { y } = await field.boundingBox();
  await page.waitForTimeout(21_000);
  await expect(notice).toBeVisible();
  await notice.getByRole('button', { name: 'Close' }).click();
  await expect(notice).toHaveCount(0);
  expect((await field.boundingBox()).y).toBeLessThanOrEqual(y);
  await expect(field).toHaveValue('Hello');
});
