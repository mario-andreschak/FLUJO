import { test, expect } from '@playwright/test';
import { createFeatureBrowserEnvironment } from '../../scripts/feature-surface-acceptance/browser-environment.mjs';
import { choosePart, cutOff, expectPart } from './page-checks.ts';

let environment;
let chatOfRun;

const AUTOMATIONS = [
  { id: 'news', name: 'Morning news', trigger: { type: 'schedule', cron: '0 8 * * *' }, prompt: 'Say good morning.', saveConversations: true },
  { id: 'invoices', name: 'New invoices from the shared folder of the accounting department', trigger: { type: 'file-watch', path: '/tmp/invoices', events: ['add'] }, folder: 'Office' },
  { id: 'report', name: 'Weekly report', trigger: { type: 'webhook', token: 'only-in-this-check' }, enabled: false, overlapStrategy: 'skip', emergency: true },
];

test.beforeAll(async ({ playwright }) => {
  environment = await createFeatureBrowserEnvironment({ applicationRoot: process.env.FEATURE_BROWSER_APP_DIR });
  const flujo = await playwright.request.newContext({ baseURL: environment.baseURL });
  const flows = await (await flujo.get('/api/flow')).json();
  const { id: flowId } = (Array.isArray(flows) ? flows : flows.flows).find(({ name }) => name === 'FLUJO');
  for (const automation of AUTOMATIONS) {
    expect((await flujo.post('/api/planned-executions', { data: { enabled: true, prompt: '', flowId, ...automation } })).ok()).toBe(true);
  }
  const { record } = await (await flujo.post('/api/planned-executions/news/run')).json();
  chatOfRun = record.conversationId;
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

const PAGE = '/automation/triggers';
const rows = page => page.locator('[data-automation-id]').getByRole('link');
/** The list of chats at the left names the chat of a run after its automation, so a button is looked for on the page itself. */
const pageButton = (page, name) => page.getByRole('main').getByRole('button', { name });
/** What is brought back is opened. */
const expectOpen = async (page, id, name) => {
  await expect(page).toHaveURL(new RegExp(`automation=${id}$`));
  await expect(page.getByRole('heading', { level: 2, name })).toBeVisible();
};
const open = async (page, address = PAGE) => {
  await page.goto(`${environment.baseURL}${address}`);
  await expect(page.locator('h1')).toBeAttached();
};

test('a person opens, switches, deletes and brings back an automation with the keyboard alone', async ({ page }) => {
  await open(page);
  await rows(page).filter({ hasText: 'Morning news' }).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/automation=news/);
  const isOn = page.getByRole('switch', { name: 'Switched on', exact: true });
  await isOn.focus();
  await page.keyboard.press('Space');
  await expect(isOn).not.toBeChecked();
  await page.keyboard.press('Space');
  await expect(isOn).toBeChecked();
  await pageButton(page, 'More for Morning news').focus();
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: 'Delete' }).focus();
  await page.keyboard.press('Enter');
  await expect(rows(page).filter({ hasText: 'Morning news' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).focus();
  await page.keyboard.press('Enter');
  await expectOpen(page, 'news', 'Morning news');
});

test('old addresses lead to the same places, and Back leads to the list', async ({ page }) => {
  await open(page, '/executions?automation=report');
  await expect(page).toHaveURL(/\/automation\/triggers\?automation=report$/);
  await expect(page.getByRole('heading', { level: 2, name: 'Weekly report' })).toBeVisible();
  for (const address of ['/waves', '/automation/waves']) {
    await open(page, address);
    await expectPart(page, 'Day');
  }
  await open(page);
  await rows(page).filter({ hasText: 'Morning news' }).click();
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`${PAGE}$`));
  await expect(rows(page).first()).toBeVisible();
});

test('every sheet closed too early comes back, and its message never lies over the buttons of the next one', async ({ page }) => {
  await open(page);
  for (const text of ['First thought', 'Second thought']) {
    await page.getByRole('button', { name: 'New automation', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'New automation' });
    await sheet.getByLabel('Message to the agent').fill(text);
    await sheet.getByRole('button', { name: 'Create', exact: true }).click({ trial: true, timeout: 5_000 });
    await sheet.getByRole('button', { name: 'Close', exact: true }).first().click({ timeout: 5_000 });
    await expect(sheet).toHaveCount(0);
  }
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  await expect(undo).toHaveCount(2);
  await undo.first().click();
  await expect(page.getByLabel('Message to the agent')).toHaveValue('First thought');
});

test('Back and Delete stay on the page after a change of the tab', async ({ page }) => {
  const isPhone = page.viewportSize().width < 640;
  const openReport = () => rows(page).filter({ hasText: 'Weekly report' }).click();
  await open(page);
  await openReport();
  if (isPhone) await page.getByRole('main').getByRole('button', { name: 'Back', exact: true }).click();
  await choosePart(page, 'Day');
  await pageButton(page, /Morning news/).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Morning news', exact: true }).click();
  await expect(page).toHaveURL(/\?automation=news$/);
  await page.goBack();
  await expectPart(page, 'Day');
  await choosePart(page, 'List');
  if (isPhone) await openReport();
  await page.getByRole('button', { name: 'More for Weekly report' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(page).toHaveURL(new RegExp(`${PAGE}$`));
  await expect(page.getByText(/no longer exists/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expectOpen(page, 'report', 'Weekly report');
});

test('a sheet that is closed too early brings everything back', async ({ page }) => {
  await open(page, `${PAGE}?add=1`);
  const form = page.getByRole('dialog', { name: 'New automation' });
  await form.getByLabel('Message to the agent').fill('Read the news.');
  await page.keyboard.press('Escape');
  await expect(form).toBeHidden();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(form.getByLabel('Message to the agent')).toHaveValue('Read the news.');
});

test('on the map every box is as high as what it says, and the buttons lie over none', async ({ page }) => {
  const automations = `${environment.baseURL}/api/planned-executions`;
  const { execution: { flowId } } = (await (await page.request.get(automations)).json()).executions[0];
  const answer = await page.request.post(automations, {
    data: { id: 'follows', name: 'Follows', enabled: true, prompt: '', flowId, trigger: { type: 'flow-event', source: { executionId: 'news' }, on: ['completed'] } },
  });
  expect(answer.ok(), await answer.text()).toBe(true);
  try {
    await open(page, `${PAGE}?view=map`);
    const map = page.getByTestId('automation-map');
    const box = map.locator('.react-flow__node-mapAgent > div').first();
    await expect(box).toBeVisible();
    const emptyRoom = () => box.evaluate(({ lastElementChild, parentElement }) => parentElement.getBoundingClientRect().bottom - lastElementChild.getBoundingClientRect().bottom);
    await expect.poll(emptyRoom).toBeLessThan(20);
    const [drawing, buttons] = [await map.locator('.react-flow__pane').boundingBox(), await map.locator('.react-flow__controls').boundingBox()];
    expect(buttons.y).toBeGreaterThanOrEqual(drawing.y + drawing.height);
    await expect(map.getByRole('button', { name: 'Zoom in' })).toBeInViewport();
  } finally {
    await page.request.delete(`${automations}/follows`);
  }
});

test('the chat of a run says in words why it ran, and nothing in it is wider than the window', async ({ page }) => {
  await open(page, `/chat?conversation=${chatOfRun}`);
  const message = page.locator('[data-message]').filter({ hasText: 'Say good morning.' });
  await expect(message).toContainText(/Started by hand · Next: /);
  await expect(message.getByText('executionName')).toBeHidden();
  await expect.poll(() => cutOff(page)).toEqual([]);
  await message.getByText('Details', { exact: true }).click();
  await expect(message.getByText('executionName')).toBeVisible();
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('main *')]
    .filter(part => !part.parentElement.closest('pre') && part.getBoundingClientRect().right > innerWidth)
    .map(part => part.outerHTML.slice(0, 100)))).toEqual([]);
});

for (const { locale, colorScheme } of [{ locale: 'de-DE', colorScheme: 'light' }, { locale: 'fr-FR', colorScheme: 'dark' }]) {
  test(`no text is cut at any width and at 200 % (${locale}, ${colorScheme})`, async ({ browser }, { project }) => {
    const { width, height } = project.use.viewport;
    for (const viewport of [{ width, height }, { width: Math.max(width / 2, 320), height: height / 2 }]) {
      const context = await browser.newContext({ viewport, locale, colorScheme, reducedMotion: 'reduce' });
      const page = await context.newPage();
      for (const search of ['', '?automation=invoices', '?automation=report', '?add=1', '?edit=invoices', '?edit=report', '?view=day']) {
        await open(page, `${PAGE}${search}`);
        const folds = page.getByRole('dialog').getByRole('button', { expanded: false });
        while (await folds.count()) await folds.first().click();
        await expect.poll(() => cutOff(page), { message: `${search} at ${viewport.width}` }).toEqual([]);
      }
      await context.close();
    }
  });
}
