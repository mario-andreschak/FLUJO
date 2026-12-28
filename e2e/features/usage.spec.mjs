import { test, expect } from '@playwright/test';
import { createFeatureBrowserEnvironment } from '../../scripts/feature-surface-acceptance/browser-environment.mjs';
import { cutOff, expectPart } from './page-checks.ts';
import { writeUsage } from './usage-records.mjs';

let environment;

test.beforeAll(async () => {
  environment = await createFeatureBrowserEnvironment({ applicationRoot: process.env.FEATURE_BROWSER_APP_DIR });
  await writeUsage(environment.dataDir, { days: 40, ais: 2_000 });
});

test.afterAll(async () => {
  if (!environment) return;
  try {
    await environment.verifyServerSelection();
  } finally {
    await environment.close();
  }
});

const open = async (page, address = '/statistics') => {
  await page.goto(`${environment.baseURL}${address}`);
  await expect(page.locator('h1')).toBeAttached();
};

test('a person goes from the week to a day, to an agent and back with the keyboard alone', async ({ page }) => {
  await open(page);
  const bars = page.getByRole('list', { name: 'Read and written per day' }).getByRole('link');
  await expect(bars).toHaveCount(7);
  await expect(async () => {
    await bars.last().focus();
    await page.keyboard.press('ArrowLeft');
    await expect(bars.nth(5)).toBeFocused({ timeout: 1_000 });
  }).toPass();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/from=[\d-]+&to=[\d-]+$/);
  await expect(bars).toHaveCount(0);
  await page.goBack();
  await expect(bars).toHaveCount(7);

  const field = page.locator('[data-tabs]').getByRole('combobox');
  const isField = await field.isVisible();
  await (isField ? field : page.getByRole('tab', { name: 'By AI' })).focus();
  for (const key of isField ? ['Enter', 'ArrowDown', 'Enter'] : ['ArrowRight', 'Enter']) await page.keyboard.press(key);
  const agent = page.getByRole('link', { name: 'Invoice check' });
  await agent.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/statistics\/all\?flowId=invoices$/);
  await expect(page.getByText('Agent: Invoice check')).toBeVisible();
  await page.getByRole('main').getByRole('link', { name: 'Usage', exact: true }).click();
  await expect(page.locator('[data-tabs]').getByText('By agent').or(page.locator('[data-tabs]').getByRole('combobox'))).toBeVisible();
});

test('2,000 AI models can be read to the last one, and other days are one choice away', async ({ page }) => {
  await open(page, '/statistics?period=90');
  const rows = page.getByRole('table', { name: 'By AI' }).getByRole('rowheader');
  await expect(rows).toHaveCount(100);
  await page.getByRole('button', { name: 'Show more' }).click();
  await expect(rows).toHaveCount(200);
  await page.getByRole('button', { name: /^Days:/ }).click();
  await page.getByRole('menuitemradio', { name: 'Last 7 days' }).click();
  await expect(page).toHaveURL(/\/statistics$/);
  await expect(page.getByRole('list', { name: 'Read and written per day' })).toBeVisible();
});

test('a name far down opens the next page at its top, and Back returns to that name', async ({ page }) => {
  await open(page, '/statistics?period=90');
  await page.getByRole('button', { name: 'Show more' }).click();
  const far = page.getByRole('table', { name: 'By AI' }).getByRole('rowheader').nth(170).getByRole('link');
  await far.scrollIntoViewIfNeeded();
  const name = await far.textContent();
  const { y } = await far.boundingBox();
  await far.click();
  await expect(page.getByText(`AI: ${name}`)).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await page.goBack();
  const again = page.getByRole('link', { name, exact: true });
  await expect(again).toBeFocused();
  await expect.poll(async () => Math.abs((await again.boundingBox()).y - y)).toBeLessThan(3);
});

test('services have the names people know, also in older records', async ({ page }) => {
  await open(page, '/statistics/all?show=services&period=90');
  const services = page.getByRole('table', { name: 'AI services' }).getByRole('rowheader');
  for (const name of ['Claude', 'OpenRouter', 'Ollama']) await expect(services.getByText(name, { exact: true })).toBeVisible();
});

test('all numbers can be limited, listed one by one and compared', async ({ page }) => {
  await open(page, '/statistics/all');
  await page.getByRole('button', { name: 'Single tool uses' }).click();
  const sheet = page.getByRole('dialog', { name: 'Single tool uses' });
  await expect(sheet.getByRole('listitem')).toHaveCount(50);
  await sheet.getByRole('button', { name: 'Show more' }).click();
  await expect(sheet.getByRole('listitem')).toHaveCount(100);
  await page.keyboard.press('Escape');
  await page.getByRole('tab', { name: 'Compare versions' }).click();
  for (const [label, name] of [['First version', /^Invoice check \(sion-1\)/], ['Second version', /^Invoice check \(sion-2\)/]]) {
    await page.getByRole('combobox', { name: label }).click();
    await page.getByRole('option', { name }).click();
  }
  await expect(page.getByRole('table', { name: 'The difference' })).toBeVisible();
});

for (const { locale, colorScheme } of [{ locale: 'de-DE', colorScheme: 'light' }, { locale: 'fr-FR', colorScheme: 'dark' }]) {
  test(`no text is cut at any width and at 200 % (${locale}, ${colorScheme})`, async ({ browser }, { project }) => {
    const { width, height } = project.use.viewport;
    for (const viewport of [{ width, height }, { width: Math.max(width / 2, 320), height: height / 2 }]) {
      const context = await browser.newContext({ viewport, locale, colorScheme, reducedMotion: 'reduce' });
      const page = await context.newPage();
      const views = ['models', 'flows', 'automations', 'apps', 'services', 'machines', 'steps', 'helpers', 'compare'];
      for (const address of ['/statistics', '/statistics?by=apps&period=year', '/statistics?by=flows&period=today', '/statistics/all?modelId=ai-1999', ...views.map(view => `/statistics/all?show=${view}`)]) {
        await open(page, address);
        await expect(page.getByRole('tab').first()).toBeVisible();
        await expect.poll(() => cutOff(page), { message: `${address} at ${viewport.width}` }).toEqual([]);
      }
      await context.close();
    }
  });
}
