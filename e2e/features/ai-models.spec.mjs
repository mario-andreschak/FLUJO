import { test, expect } from '@playwright/test';
import { createFeatureBrowserEnvironment } from '../../scripts/feature-surface-acceptance/browser-environment.mjs';
import { closeNotice, cutOff } from './page-checks.mjs';

let environment;

const AIS = [
  { id: 'claude', name: 'claude-sonnet', displayName: 'Claude', provider: 'openrouter', adapter: 'openai', baseUrl: 'https://openrouter.ai/api/v1', ApiKey: 'saved' },
  { id: 'workshop', name: 'qwen', displayName: 'Qwen in the workshop with a rather long name that nobody shortened', provider: 'openai', adapter: 'openai', baseUrl: 'http://127.0.0.1:9/v1', ApiKey: 'saved', folder: 'Trials' },
  { id: 'nokey', name: 'gpt', displayName: 'GPT', provider: 'openrouter', adapter: 'openai', baseUrl: 'https://openrouter.ai/api/v1', ApiKey: '' },
];

test.beforeAll(async ({ playwright }) => {
  environment = await createFeatureBrowserEnvironment({ applicationRoot: process.env.FEATURE_BROWSER_APP_DIR });
  const flujo = await playwright.request.newContext({ baseURL: environment.baseURL });
  for (const ai of AIS) expect((await flujo.post('/api/model', { data: ai })).ok()).toBe(true);
  await flujo.post('/api/model', { data: {
    id: 'both', name: 'policy/both', displayName: 'First Claude, then GPT', provider: 'openai', adapter: 'openai', ApiKey: '',
    fallbackPolicy: { modelIds: ['claude', 'nokey'], triggers: ['rate_limit', 'unavailable', 'timeout'], cooldownSeconds: 60 },
  } });
  await flujo.dispose();
});

test.afterAll(async () => {
  if (!environment) return;
  try {
    await environment.verifyServerSelection();
  } finally {
    await environment.close();
  }
});

const list = page => page.getByRole('main');
const names = page => list(page).locator('[data-model-id]').getByRole('link');
const open = async (page, address = '/models') => {
  await page.goto(`${environment.baseURL}${address}`);
  await expect(page.locator('h1')).toBeAttached();
};

test('a person finds, renames, deletes and brings back an AI with the keyboard alone', async ({ page }) => {
  await closeNotice(page);
  await open(page);
  await names(page).first().focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/edit=claude/);
  const name = page.getByLabel('Name', { exact: true });
  await name.focus();
  await page.keyboard.press('End');
  await page.keyboard.type(' at home');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('heading', { level: 2, name: 'Claude at home' })).toBeVisible();

  const more = page.getByRole('button', { name: 'More for Claude at home' });
  await more.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: 'Delete' }).focus();
  await page.keyboard.press('Enter');
  await expect(names(page).filter({ hasText: 'Claude at home' })).toHaveCount(0);
  await expect(names(page).filter({ hasText: /^GPT/ })).toBeFocused();
  await page.getByRole('button', { name: 'Undo' }).focus();
  await page.keyboard.press('Enter');
  await expect(names(page).first()).toContainText('Claude at home');
  await expect(names(page).first()).toBeFocused();

  await open(page);
  await expect(names(page).first()).toContainText('Claude at home');
  await names(page).first().click();
  await name.fill('Claude');
  await name.blur();
  await expect(page.getByRole('heading', { level: 2, name: 'Claude', exact: true })).toBeVisible();
});

test('old addresses lead to the same places, and Back leads to the list', async ({ page }) => {
  await closeNotice(page);
  await open(page, '/models?add=manual');
  await expect(page.getByRole('dialog', { name: 'Add an AI' }).getByLabel('Address', { exact: true })).toBeVisible();
  await open(page);
  await names(page).nth(1).click();
  await expect(page).toHaveURL(/edit=/);
  await page.goBack();
  await expect(page).toHaveURL(/\/models$/);
  await expect(names(page).first()).toBeVisible();
});

test('an AI far down the list opens where the person is', async ({ page }) => {
  await closeNotice(page);
  await page.setViewportSize({ width: page.viewportSize().width, height: 300 });
  await open(page);
  await names(page).last().click();
  await expect(page.locator('section h2')).toBeInViewport({ ratio: 1 });
});

test('an AI that is opened from the details of another one starts at its top', async ({ page }) => {
  await closeNotice(page);
  await page.setViewportSize({ width: page.viewportSize().width, height: 300 });
  await open(page, '/models?edit=claude');
  await page.locator('section').getByRole('link', { name: 'First Claude, then GPT' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'First Claude, then GPT' })).toBeInViewport({ ratio: 1 });
});

test('"Enter the key" leads to the key at every click, wherever it stands', async ({ page }) => {
  await closeNotice(page);
  await open(page);
  const key = page.getByLabel('Key', { exact: true });
  await list(page).getByRole('button', { name: 'Enter the key' }).first().click();
  await expect(key).toBeFocused();
  await expect(key).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: 'Enter the key' }).last().click();
  await expect(key).toBeFocused();
  await expect(key).toBeInViewport({ ratio: 1 });
});

test('a number is read the way the language writes it', async ({ browser }, { project }) => {
  const context = await browser.newContext({ viewport: project.use.viewport, locale: 'de-DE' });
  const page = await context.newPage();
  await closeNotice(page);
  await open(page, '/models?edit=claude');
  await page.getByRole('button', { name: /^Anmeldung und technische/ }).click();
  const memory = page.locator('[name="contextWindow"]');
  await memory.fill(await memory.getAttribute('placeholder'));
  await expect.poll(async () => (await (await page.request.get(`${environment.baseURL}/api/model`)).json()).find(({ id }) => id === 'claude').contextWindow).toBe(200_000);
  await memory.fill('');
  await context.close();
});

for (const { locale, colorScheme } of [{ locale: 'de-DE', colorScheme: 'light' }, { locale: 'fr-FR', colorScheme: 'dark' }]) {
  test(`no text is cut at any width and at 200 % (${locale}, ${colorScheme})`, async ({ browser }, { project }) => {
    const { width, height } = project.use.viewport;
    for (const viewport of [{ width, height }, { width: Math.max(width / 2, 320), height: height / 2 }]) {
      const context = await browser.newContext({ viewport, locale, colorScheme, reducedMotion: 'reduce' });
      const page = await context.newPage();
      await closeNotice(page);
      for (const address of ['/models', '/models?edit=claude', '/models?edit=workshop', '/models?edit=nokey', '/models?edit=both', '/models?add=1', '/models?add=manual']) {
        await open(page, address);
        const fold = page.getByRole('button', { name: /^(Anmeldung und technische|Technische|Connexion et détails|Détails techniques)/ });
        if (await fold.count()) await fold.first().click();
        await expect.poll(() => cutOff(page), { message: `${address} at ${viewport.width}` }).toEqual([]);
      }
      await context.close();
    }
  });
}
