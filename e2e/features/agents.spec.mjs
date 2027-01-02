import { test, expect } from '@playwright/test';
import { createFeatureBrowserEnvironment } from '../../scripts/feature-surface-acceptance/browser-environment.mjs';
import { choosePart, cutOff } from './page-checks.ts';

let environment;

const step = (id, type, label, properties = {}, y = 0) => ({ id, type, position: { x: 0, y }, data: { label, type, properties } });
const way = (source, sourceHandle, target, targetHandle) => ({ id: `${source}-${target}`, type: 'custom', source, sourceHandle, target, targetHandle });
const agent = (id, name, prompt, more = {}) => ({
  id, name,
  nodes: [step(`${id}-start`, 'start', 'Start'), step(`${id}-ai`, 'process', 'Write it', { promptTemplate: prompt }, 180), step(`${id}-end`, 'finish', 'End', {}, 360)],
  edges: [way(`${id}-start`, 'start-bottom', `${id}-ai`, 'process-top'), way(`${id}-ai`, 'process-bottom', `${id}-end`, 'finish-top')],
  ...more,
});
const AGENTS = [
  agent('report', 'Weekly report', 'Write the weekly report.'),
  agent('invoices', 'Invoices of the accounting department from the shared folder', 'Sort the new invoices.', { folder: 'Office' }),
];
/** A step of each kind, without a name of its own, two ways deep. */
const KINDS = ['process', 'human', 'subflow', 'static', 'signal'];
const IN_WAYS = {
  id: 'ways', name: 'Many ways',
  nodes: [step('ways-start', 'start', 'Start'), step('first', 'process', 'Sort it'), step('second', 'process', 'Sort it again'), ...KINDS.map(type => step(`ways-${type}`, type, '')), step('ways-end', 'finish', 'End')],
  edges: [
    way('ways-start', 'start-bottom', 'first', 'process-top'), way('first', 'process-bottom', 'second', 'process-top'), way('first', 'process-bottom', 'ways-end', 'finish-top'),
    ...KINDS.map(type => way('second', 'process-bottom', `ways-${type}`, `${type}-top`)),
  ],
};
const TEMPLATE = { name: 'Reader', prompt: 'You read books aloud.' };

test.beforeAll(async ({ playwright }) => {
  environment = await createFeatureBrowserEnvironment({ applicationRoot: process.env.FEATURE_BROWSER_APP_DIR });
  const flujo = await playwright.request.newContext({ baseURL: environment.baseURL });
  for (const data of [...AGENTS, IN_WAYS]) expect((await flujo.post('/api/flow', { data })).ok()).toBe(true);
  expect((await flujo.post('/v1/roles', { data: TEMPLATE })).ok()).toBe(true);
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

const row = (page, name) => page.getByRole('main').getByRole('listitem').getByRole('link', { name });
const open = async (page, address = '/flows') => {
  await page.goto(`${environment.baseURL}${address}`);
  await expect(page.locator('h1')).toBeAttached();
};

test('a person opens, deletes and brings back an agent with the keyboard alone', async ({ page }) => {
  await open(page);
  await row(page, /^Weekly report/).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/flow=report/);
  await page.getByRole('button', { name: 'More for Weekly report' }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: 'Delete' }).focus();
  await page.keyboard.press('Enter');
  await expect(row(page, /^Weekly report/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).focus();
  await page.keyboard.press('Enter');
  await expect(row(page, /^Weekly report/)).toHaveCount(1);
});

test('what a person writes is saved by itself, and another window shows it without a reload', async ({ page, context }) => {
  const other = await context.newPage();
  await open(other, '/flows?flow=report&mode=edit&step=report-ai');
  await open(page, '/flows?flow=report&mode=edit&step=report-ai');
  const words = `Three lines are enough, ${test.info().project.name}.`;
  await page.getByRole('textbox', { name: 'What should it do?' }).fill(words);
  await expect(other.getByRole('textbox', { name: 'What should it do?' })).toHaveText(words);
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'What should it do?' })).toHaveText(words);
});

test('an older version comes back in one click, and what was written until then with Undo', async ({ page }) => {
  await open(page, '/flows?flow=report&mode=edit&step=report-ai');
  const text = page.getByRole('textbox', { name: 'What should it do?' });
  const words = `Twenty minutes of work, ${test.info().project.name}.`;
  await text.fill(words);
  await choosePart(page, 'Versions');
  await page.getByRole('button', { name: 'Use this version' }).last().click();
  await expect(page.getByText(/^Back to the version of/)).toBeVisible();
  await choosePart(page, 'Build');
  await expect(text).not.toHaveText(words);
  await page.getByRole('button', { name: /^Undo/ }).click();
  await expect(text).toHaveText(words);
});

test('a test on "Improve" that is not started yet stays, in another tab of the agent and after a reload', async ({ page }) => {
  await open(page, '/flows?flow=report&mode=edit&tab=improve');
  const words = 'What does Monday need?';
  const asked = page.getByRole('textbox', { name: 'What is asked' });
  await page.getByRole('button', { name: 'Add an example' }).click();
  await asked.fill(words);
  await choosePart(page, 'Build');
  await expect(asked).toHaveCount(0);
  await choosePart(page, 'Improve');
  await expect(asked).toHaveValue(words);
  await page.reload();
  await expect(asked).toHaveValue(words);
  await page.getByRole('button', { name: 'Start over' }).click();
  await expect(asked).toHaveCount(0);
});

test('old addresses lead to the same places, and Back leads to the list', async ({ page }) => {
  for (const [address, sheet] of [['/flows?create=assistant', 'New agent'], ['/roles', 'Start from a template'], ['/roles/new', 'New template'], ['/packages', 'Install a ready-made agent']]) {
    await open(page, address);
    await expect(page.getByRole('dialog', { name: sheet })).toBeVisible();
    await expect(page).toHaveURL(/\/flows\?/);
  }
  await open(page, '/personas');
  await expect(page.getByText('No agent with memory yet.')).toBeVisible();
  await open(page);
  await row(page, /^Invoices/).click();
  await expect(page).toHaveURL(/flow=invoices/);
  await page.goBack();
  await expect(page).toHaveURL(/\/flows$/);
  await expect(row(page, /^Invoices/)).toBeVisible();
});

test('"Try it" opens one try with exactly this agent, also when another one has a star, which is no chat in the list, and Back closes it again on a phone', async ({ page }, { project }) => {
  const chatsWith = async agent => {
    const { groups, rows } = await environment.request('/v1/chat/conversations/list');
    return [...groups.needsYou, ...groups.working, ...rows].filter(({ flowId }) => flowId === agent).length;
  };
  const triesOf = async agent => (await environment.request(`/api/flow/${agent}/tries`)).tries.length;
  await environment.request('/api/flow/report', { favorite: true }, undefined, 'PATCH');
  const [tried, listed, starred] = [await triesOf('invoices'), await chatsWith('invoices'), await triesOf('report')];
  await open(page);
  await row(page, /^Invoices/).click();
  await page.getByRole('main').getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByRole('button', { name: 'Try it' }).click();
  const talk = page.frameLocator('iframe[data-flujo-avatar-panel]');
  await expect(talk.getByRole('button', { name: /^Who answers: Invoices/ })).toBeVisible();
  await talk.getByRole('textbox', { name: 'Message' }).fill('Which ones are new?');
  await talk.getByRole('textbox', { name: 'Message' }).press('Enter');
  await expect.poll(() => triesOf('invoices')).toBe(tried + 1);
  await expect(talk.getByRole('listitem').getByText('Which ones are new?')).toBeVisible();
  expect([await triesOf('invoices'), await chatsWith('invoices'), await triesOf('report')]).toEqual([tried + 1, listed, starred]);
  if (project.name === '360px') {
    await page.goBack();
    await expect(page.locator('iframe[data-flujo-avatar-panel]')).toHaveCount(0);
    await expect(page).toHaveURL(/flow=invoices&mode=edit$/);
  }
  await environment.request('/api/flow/report', { favorite: false }, undefined, 'PATCH');
});

test('"Try it" has a box of its own: what stands on Start stays there, with who answers it', async ({ page }) => {
  const words = 'My half written question';
  const box = place => place.getByRole('textbox', { name: 'Message' });
  const isStartAsBefore = async () => {
    await open(page, '/');
    await expect(box(page)).toHaveValue(words);
    await expect(page.getByRole('button', { name: /^Who answers: Weekly report/ })).toBeVisible();
  };
  const tryIt = async () => {
    await open(page, '/flows?flow=invoices&mode=edit');
    await page.getByRole('button', { name: 'Try it' }).click();
    const panel = page.frameLocator('iframe[data-flujo-avatar-panel]');
    await expect(panel.getByRole('button', { name: /^Who answers: Invoices/ })).toBeVisible();
    return panel;
  };
  await open(page, '/chat?flow=report');
  await box(page).fill(words);
  await isStartAsBefore();
  await expect(box(await tryIt())).toHaveValue('');
  await isStartAsBefore();
  const panel = await tryIt();
  await box(panel).fill('Only a test');
  await box(panel).press('Enter');
  await expect(panel.getByRole('listitem').getByText('Only a test')).toBeVisible();
  await isStartAsBefore();
  await box(page).fill('');
});

test('the map can be read when it opens, and shows the steps again after an undo', async ({ page }) => {
  await open(page, '/flows?flow=invoices&mode=edit&view=map');
  const box = page.locator('.react-flow__node').filter({ hasText: 'Write it' });
  const isReadable = () => expect.poll(() => box.evaluate(step => {
    const map = step.closest('.react-flow').getBoundingClientRect();
    const at = step.getBoundingClientRect();
    const isInside = at.left < map.right && at.right > map.left && at.top < map.bottom && at.bottom > map.top;
    const name = [...step.querySelectorAll('*')].find(({ childElementCount, textContent }) => !childElementCount && textContent === 'Write it');
    return isInside ? parseFloat(getComputedStyle(name).fontSize) * at.width / step.offsetWidth : 0;
  })).toBeGreaterThanOrEqual(11.9);
  await isReadable();
  await box.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Remove' }).click();
  await expect(box).toHaveCount(0);
  await page.getByRole('button', { name: /^Undo/ }).click();
  await isReadable();
});

test('the list keeps its search and its place while somebody looks into an agent', async ({ page }) => {
  await open(page);
  await page.getByRole('searchbox', { name: 'Search', exact: true }).fill('invoices');
  await row(page, /^Invoices/).click();
  await page.getByRole('main').getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: /^Invoices/ })).toBeVisible();
  await page.goBack();
  await page.goBack();
  await expect(page.getByRole('searchbox', { name: 'Search', exact: true })).toHaveValue('invoices');
  await expect(row(page, /^Weekly report/)).toHaveCount(0);
});

for (const locale of ['de-DE', 'es-ES', 'fr-FR']) {
  test(`steps deep in the ways of an agent show the whole names FLUJO gives them, also on a small laptop (${locale})`, async ({ browser }, { project }) => {
    const width = project.name === '360px' ? 360 : 1024;
    const context = await browser.newContext({ viewport: { width, height: 768 }, locale, reducedMotion: 'reduce' });
    const page = await context.newPage();
    await open(page, `/flows?flow=ways&mode=edit${width === 1024 ? '&step=second' : ''}`);
    const names = page.locator('[data-pane="list"] [data-row-text] > :first-child');
    await expect(names).toHaveCount(KINDS.length + 2);
    await expect.poll(() => names.evaluateAll(all => all.filter(name => name.scrollHeight > name.clientHeight + 2).map(name => name.textContent))).toEqual([]);
    await context.close();
  });
}

for (const { locale, colorScheme } of [{ locale: 'de-DE', colorScheme: 'light' }, { locale: 'fr-FR', colorScheme: 'dark' }]) {
  test(`no text is cut at any width and at 200 % (${locale}, ${colorScheme})`, async ({ browser }, { project }) => {
    const { width, height } = project.use.viewport;
    for (const viewport of [{ width, height }, { width: Math.max(width / 2, 320), height: height / 2 }]) {
      const context = await browser.newContext({ viewport, locale, colorScheme, reducedMotion: 'reduce' });
      const page = await context.newPage();
      const ofAgent = '?flow=invoices&mode=edit';
      for (const search of ['', '?flow=invoices', '?show=memory', '?new=agent', '?new=template', '?new=memory', '?new=package', `${ofAgent}&step=invoices-ai`, `${ofAgent}&tab=improve`, `${ofAgent}&tab=versions`, `${ofAgent}&tab=share`]) {
        await open(page, `/flows${search}`);
        const folds = page.getByRole('main').getByRole('button', { expanded: false }).filter({ visible: true });
        while (!search.includes('new=') && await folds.count()) await folds.first().click();
        await expect.poll(() => cutOff(page), { message: `${search} at ${viewport.width}` }).toEqual([]);
      }
      await context.close();
    }
  });
}
