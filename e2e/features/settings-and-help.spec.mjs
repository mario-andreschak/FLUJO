import { test, expect } from '@playwright/test';
import { createFeatureBrowserEnvironment } from '../../scripts/feature-surface-acceptance/browser-environment.mjs';
import { connectStubModel } from '../../scripts/feature-steps/setups.mjs';
import { STUB_FINAL_PREFIX, startStubModel } from '../../scripts/first-journey/stub-model.mjs';
import { cutOff } from './cutOff.mjs';

const GROUPS = ['general', 'notifications', 'access', 'storage', 'people', 'running'];
let environment;

test.beforeAll(async () => {
  environment = await createFeatureBrowserEnvironment({ applicationRoot: process.env.FEATURE_BROWSER_APP_DIR });
});

test.afterAll(async () => {
  if (!environment) return;
  try {
    await environment.verifyServerSelection();
  } finally {
    await environment.close();
  }
});

const open = async (page, path) => {
  await page.goto(environment.baseURL + path);
  await expect(page.locator('main h2').first()).toBeVisible();
};

test('a choice is saved by itself and is there after loading the page again', async ({ page }) => {
  await open(page, '/settings?section=access');
  const ask = page.getByRole('switch', { name: 'Ask before a view of an app opens' });
  const before = await ask.isChecked();
  await ask.click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  await page.reload();
  await expect(ask).toBeChecked({ checked: !before });
  await ask.click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
});

test('the search finds a setting in any group, with the keyboard alone', async ({ page }) => {
  await open(page, '/settings');
  await page.getByRole('searchbox', { name: 'Search settings' }).focus();
  await page.keyboard.type('results long');
  await expect(page.getByRole('combobox', { name: 'Shorten long results of tools' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Appearance' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Appearance' })).toBeVisible();
});

test('addresses of earlier versions lead to where things are now', async ({ page }) => {
  await open(page, '/settings?section=theme');
  await expect(page.getByRole('combobox', { name: 'Colours' })).toBeInViewport();
  await open(page, '/docs#models');
  await expect(page).toHaveURL(/\/docs\/api#models$/);
  await open(page, '/settings?section=onboarding');
  await expect(page.getByRole('button', { name: 'Start the tour' })).toBeInViewport();
});

test('a question on the help page is answered in a chat', async ({ page }) => {
  await open(page, '/docs');
  await expect(page.getByRole('link', { name: 'Add an AI model' })).toBeVisible();
  const stub = await startStubModel();
  try {
    await connectStubModel({ baseUrl: environment.baseURL, stub });
    await page.reload();
    await page.getByRole('textbox', { name: 'Ask FLUJO' }).fill('How do I add an app?');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/chat\?conversation=/);
    await expect(page.getByText('How do I add an app?').filter({ visible: true }).first()).toBeVisible();
    await expect(page.getByText(STUB_FINAL_PREFIX).filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
  } finally {
    await stub.close();
  }
});

for (const { locale, colorScheme } of [{ locale: 'de-DE', colorScheme: 'light' }, { locale: 'fr-FR', colorScheme: 'dark' }]) {
  test(`no text is cut at any width and at 200 % (${locale}, ${colorScheme})`, async ({ browser }, { project }) => {
    const { width, height } = project.use.viewport;
    for (const viewport of [{ width, height }, { width: Math.max(width / 2, 320), height: height / 2 }]) {
      const context = await browser.newContext({ viewport, locale, colorScheme, reducedMotion: 'reduce' });
      const page = await context.newPage();
      for (const path of [...GROUPS.map(group => `/settings?section=${group}`), '/docs']) {
        await open(page, path);
        const closedFolds = page.locator('main button[aria-expanded="false"]');
        while (await closedFolds.count()) await closedFolds.first().click();
        await expect.poll(() => cutOff(page), path).toEqual([]);
      }
      await context.close();
    }
  });
}
