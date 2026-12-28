import { test, expect } from '@playwright/test';
import { createFeatureBrowserEnvironment } from '../../scripts/feature-surface-acceptance/browser-environment.mjs';
import { openApp, openTool } from './app-tools.mjs';
import { cutOff } from './page-checks.ts';

let environment;

const LONG_NAME = 'Calendar of the whole family with a rather long name that nobody shortened';
const program = { transport: 'stdio', command: 'no-such-program', args: [], env: {} };
const APPS = [
  { ...program, name: 'Weather' },
  { ...program, name: 'Mail', disabled: true, folder: 'Work', env: { MAIL_KEY: '' }, requiredValues: ['MAIL_KEY'] },
  { name: LONG_NAME, transport: 'streamable', serverUrl: 'http://127.0.0.1:9/a-rather-long-address-that-nobody-shortened-either/mcp', env: {} },
];

test.beforeAll(async ({ playwright }) => {
  environment = await createFeatureBrowserEnvironment({ applicationRoot: process.env.FEATURE_BROWSER_APP_DIR });
  const flujo = await playwright.request.newContext({ baseURL: environment.baseURL });
  for (const app of APPS) expect((await flujo.post('/api/mcp/servers', { data: { disabled: false, ...app } })).ok()).toBe(true);
  await flujo.dispose();
});

test.afterAll(async () => {
  await environment?.close();
});

const rowOf = (page, name) => page.getByRole('main').getByRole('link', { name: new RegExp(`^${name}`) });
const open = async (page, address = '/mcp') => {
  await page.goto(`${environment.baseURL}${address}`);
  await expect(page.locator('h1')).toBeAttached();
};

test('a person renames, deletes and brings back an app with the keyboard alone', async ({ page }) => {
  await open(page);
  const app = await openApp(page, 'Mail');
  await expect(page).toHaveURL(/server=Mail/);
  await app.getByLabel('Name', { exact: true }).focus();
  await page.keyboard.press('End');
  await page.keyboard.type(' at home');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('heading', { level: 2, name: 'Mail at home' })).toBeVisible();

  await page.getByRole('button', { name: 'More for Mail at home' }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: 'Delete' }).focus();
  await page.keyboard.press('Enter');
  await expect(rowOf(page, 'Mail at home')).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).focus();
  await page.keyboard.press('Enter');
  await expect(rowOf(page, 'Mail at home')).toBeVisible();

  await open(page, `/mcp?server=${encodeURIComponent('Mail at home')}`);
  const name = page.getByLabel('Name', { exact: true });
  await name.fill('Mail');
  await name.blur();
  await expect(page.getByRole('heading', { level: 2, name: 'Mail', exact: true })).toBeVisible();
});

test('a pasted command becomes an app, and one that does not start says why', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Add an app' }).click();
  await page.getByLabel('What do you need? Or paste an address, a GitHub link or a command').fill('python3 /no-such-folder/tides.py');
  await page.keyboard.press('Enter');
  const app = page.getByRole('region', { name: 'tides', exact: true });
  await expect(app.getByText('Does not start', { exact: true })).toBeVisible();
  await expect(app.getByText(/^Python cannot find the file .*tides\.py\./)).toBeVisible();
});

test('old addresses lead to the same places, and Back leads to the list', async ({ page }) => {
  await open(page, '/mcp?app=Weather');
  await expect(page.getByRole('region', { name: 'Weather', exact: true })).toBeVisible();
  await open(page, '/mcp?add=1');
  await expect(page.getByRole('dialog', { name: 'Add an app' })).toBeVisible();
  await open(page);
  await rowOf(page, 'Weather').click();
  await expect(page).toHaveURL(/server=Weather/);
  await page.goBack();
  await expect(page).toHaveURL(/\/mcp$/);
  await expect(rowOf(page, 'Weather')).toBeVisible();
});

test('a press lands on its button, also when what the app can do arrives at that moment', async ({ page }) => {
  let arrive;
  const pressed = new Promise((resolve) => { arrive = resolve; });
  await page.route(/\/api\/mcp\/servers\/filesystem\/resources/, async (route) => {
    const answer = await route.fetch();
    await pressed;
    await route.fulfill({ response: answer });
  });
  await environment.request('/api/mcp/servers/filesystem', { disabled: false }, 15_000, 'PUT');
  await open(page, '/mcp?server=filesystem');
  const app = page.getByRole('region', { name: 'Files', exact: true });
  const others = app.getByRole('button', { name: 'Others may use it' });
  await app.getByRole('button', { name: 'What it can do, one by one' }).click();
  await expect(app.getByText('Loading…', { exact: true })).toBeVisible();
  await others.hover();
  await page.mouse.down();
  const arrived = page.waitForResponse(/\/api\/mcp\/servers\/filesystem\/resources/);
  arrive();
  await (await arrived).finished();
  await page.evaluate(() => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); }));
  await page.mouse.up();
  await expect(app.getByRole('switch', { name: 'Let programs outside FLUJO use it' })).toBeVisible();
  await expect(app.getByRole('heading', { name: 'Tools' })).toBeVisible();
  await environment.request('/api/mcp/servers/filesystem', { disabled: true }, 15_000, 'PUT');
});

test('a tool with a long hint and a long value stays inside the window', async ({ page }) => {
  await environment.request('/api/mcp/servers/filesystem', { disabled: false }, 15_000, 'PUT');
  await open(page, '/mcp?server=filesystem');
  const { form } = await openTool(page.getByRole('region', { name: 'Files', exact: true }), 'list_dir');
  const field = form.getByRole('textbox', { name: /^path/ });
  await expect(field).toBeVisible();
  const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(await sideways()).toBe(0);
  await field.click();
  await page.keyboard.type('/a/folder/far/down/the/tree'.repeat(12));
  await expect(field).toContainText('/a/folder');
  expect(await sideways()).toBe(0);
  await environment.request('/api/mcp/servers/filesystem', { disabled: true }, 15_000, 'PUT');
});

test('an app far down the list opens where the person is', async ({ page }) => {
  await page.setViewportSize({ width: page.viewportSize().width, height: 300 });
  await open(page);
  await rowOf(page, 'Mail').click();
  await expect(page.getByRole('heading', { level: 2, name: 'Mail', exact: true })).toBeInViewport({ ratio: 1 });
});

for (const { locale, colorScheme } of [{ locale: 'de-DE', colorScheme: 'light' }, { locale: 'fr-FR', colorScheme: 'dark' }]) {
  test(`no text is cut at any width and at 200 % (${locale}, ${colorScheme})`, async ({ browser }, { project }) => {
    const { width, height } = project.use.viewport;
    for (const viewport of [{ width, height }, { width: Math.max(width / 2, 320), height: height / 2 }]) {
      const context = await browser.newContext({ viewport, locale, colorScheme, reducedMotion: 'reduce' });
      const page = await context.newPage();
      for (const address of ['/mcp', '/mcp?server=Weather', '/mcp?server=Mail', `/mcp?server=${encodeURIComponent(LONG_NAME)}`, '/mcp?add=1', '/mcp?add=myself', '/mcp?add=ai']) {
        await open(page, address);
        const fold = page.getByRole('button', { name: /^(Technische Details|Détails techniques)/ });
        if (await fold.count()) await fold.first().click();
        await expect.poll(() => cutOff(page), { message: `${address} at ${viewport.width}` }).toEqual([]);
      }
      await context.close();
    }
  });
}
