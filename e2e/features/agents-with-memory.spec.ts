import { test, expect, type Page } from '@playwright/test';
import { cutTexts } from '../support/cutTexts';
import { flujoFor } from '../support/flujo';
import { allowanceOfTeam, fillTeam, prepareTeam, startAiOfTeam } from '../support/teamWithMemory';

const MINUTE = 60_000;
const SCREENS = [[1920, 1080], [1280, 800], [768, 1024], [375, 812]] as const;

const flujo = flujoFor(test);
let ai: Awaited<ReturnType<typeof startAiOfTeam>>;
let roleVersionId = '';
const team: string[] = [];

const prepare = async () => { roleVersionId ||= await prepareTeam(flujo.request, ai.model); };
/** The team of the test before goes on, and a test that runs alone makes its own. */
async function growTo(size: number) {
  await prepare();
  team.push(...await fillTeam(flujo.request, roleVersionId, team.length, size));
}
const open = async (page: Page, address = '/personas') => {
  await page.route(/\/api\/model\/allowance/, (route) => route.fulfill({ json: allowanceOfTeam(team) }));
  await page.goto(flujo.baseURL + address);
  await expect(page.locator('main h1')).toBeVisible();
};
const card = (page: Page, name: string | RegExp) => page.getByRole('article', { name, exact: typeof name === 'string' });
const cards = (page: Page) => page.getByRole('main').getByRole('article');
const filter = (page: Page, group: string) => page.getByRole('button', { name: new RegExp(`^${group} \\d+$`) });

/** In light and dark on every screen, to be looked at. */
async function takePictures(page: Page, name: string) {
  if (test.info().project.name !== 'desktop') return;
  const before = page.viewportSize()!;
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    for (const [width, height] of SCREENS) {
      await page.setViewportSize({ width, height });
      await expect(cards(page).first()).toBeVisible();
      await page.screenshot({ path: test.info().outputPath(`${name}-${width}-${colorScheme}.png`) });
    }
  }
  await page.emulateMedia({ colorScheme: null });
  await page.setViewportSize(before);
}

test.beforeAll(async () => { ai = await startAiOfTeam(); });
test.afterAll(() => ai?.close());

test('while there is none, the page says what one is, first asks for an AI, and then makes an example with one click', async ({ page }) => {
  await open(page);
  await expect(page.getByText('No agent with memory yet.')).toBeVisible();
  await expect(page.getByRole('main').getByRole('link', { name: 'Connect an AI' })).toBeVisible();
  await expect(card(page, 'Project keeper').getByRole('button', { name: 'Make this one' })).toBeDisabled();
  await prepare();
  await card(page, 'Project keeper').getByRole('button', { name: 'Make this one' }).click();
  await expect(card(page, 'Project keeper').getByRole('button', { name: 'Chat' })).toBeVisible();
  const { width } = (await card(page, 'Project keeper').boundingBox())!;
  expect(width).toBeLessThanOrEqual(720);
  await page.getByRole('button', { name: 'More for Project keeper' }).click();
  await page.getByRole('menuitem', { name: 'Delete agent' }).click();
  await expect(page.getByText('No agent with memory yet.')).toBeVisible();
});

test('one agent asks, and its question is answered on its card', async ({ page }) => {
  await growTo(1);
  await open(page);
  const nora = card(page, 'Nora');
  await expect(nora.getByText('Which picture goes on top?')).toBeVisible();
  await takePictures(page, 'one');
  await nora.getByRole('radio', { name: 'The new workshop' }).check();
  await nora.getByRole('button', { name: 'Send' }).click();
  await expect(nora.getByText('Which picture goes on top?')).toHaveCount(0);
  await expect(nora.getByRole('region', { name: 'Done lately' }).getByRole('link')).toBeVisible();
  await expect(filter(page, 'Need you')).toHaveCount(0);
});

test('a team of eight shows who needs the person first, and each is settled on its card', async ({ page }) => {
  test.setTimeout(5 * MINUTE);
  await growTo(8);
  await open(page);
  await expect(card(page, 'Order desk').getByRole('button', { name: 'Allow', exact: true })).toBeVisible();
  await expect(card(page, 'Travel planner').getByRole('region', { name: 'Now' }).getByText('Compare the hotels in Lyon')).toBeVisible();
  await expect(card(page, 'Travel planner').getByRole('region', { name: 'Next' }).getByText('1 more')).toBeVisible();
  await expect(card(page, 'Travel planner').getByText('54% left')).toBeVisible();
  await expect(card(page, 'Language coach').getByText('Paused')).toBeVisible();
  await takePictures(page, 'eight');

  await card(page, 'Nora').getByRole('button', { name: /54% left/ }).click();
  await expect(card(page, 'Nora').getByText('71% left')).toBeVisible();
  await card(page, 'Garden diary').getByRole('button', { name: 'Give a task' }).click();
  const sheet = page.getByRole('dialog', { name: 'Task for Garden diary' });
  await sheet.getByLabel('What is to be done?').fill('Water the beds');
  await sheet.getByRole('button', { name: 'Start' }).click();
  await expect(card(page, 'Garden diary').getByRole('region', { name: 'Done lately' }).getByText('Water the beds')).toBeVisible();
  await card(page, 'Order desk').getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(card(page, 'Order desk').getByRole('region', { name: 'Needs you' })).toHaveCount(0);
  await card(page, 'Ledger').getByRole('button', { name: 'Go on' }).click();
  await expect(card(page, 'Ledger').getByRole('region', { name: 'Done lately' }).getByText('Send the invoices of December')).toBeVisible();
  await expect(filter(page, 'Need you')).toHaveCount(0);

  await filter(page, 'Paused').click();
  await expect(cards(page)).toHaveCount(1);
  await page.reload();
  await expect(cards(page)).toHaveCount(1);
  await page.goBack();
  await expect(cards(page)).toHaveCount(8);
});

test('cards beside each other are equally high with their buttons in one line, and no text is cut', async ({ browser }) => {
  test.setTimeout(5 * MINUTE);
  await growTo(8);
  for (const locale of ['en-US', 'de-DE', 'fr-FR']) {
    const context = await browser.newContext({ locale });
    const page = await context.newPage();
    await open(page);
    await expect(cards(page)).toHaveCount(8);
    for (const width of [1920, 1280, 768, 360]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(() => cutTexts(page, new Set()), `${locale} ${width}`).toEqual([]);
      const places = await cards(page).evaluateAll((all) => all.map((one) => {
        const { top, bottom } = one.getBoundingClientRect();
        return { top: Math.round(top), bottom: Math.round(bottom), buttons: Math.round([...one.querySelectorAll('footer > :last-child')].at(-1)!.getBoundingClientRect().bottom) };
      }));
      for (const one of places) {
        expect(places.filter(({ top }) => top === one.top), `${locale} ${width}`).toEqual(places.filter(({ top }) => top === one.top).map(() => one));
      }
    }
    await context.close();
  }
});

test('no card changes its place while the pointer is on one', async ({ page }) => {
  await growTo(8);
  await open(page);
  await expect(cards(page)).toHaveCount(8);
  const names = () => cards(page).evaluateAll((all) => all.map((one) => one.getAttribute('aria-label')));
  const before = await names();
  expect(before.at(-1)).toBe('Language coach');
  await card(page, 'Language coach').hover();
  await flujo.request(`/v1/personas/${team[7]}`, { lifecycleState: 'idle' }, MINUTE, 'PATCH');
  await expect(filter(page, 'Paused')).toHaveCount(0);
  await expect(card(page, 'Language coach').getByText('Paused')).toHaveCount(0);
  expect(await names()).toEqual(before);
  await page.mouse.move(0, 0);
  await expect(page.getByRole('heading', { level: 2, name: 'Paused' })).toHaveCount(0);
  await flujo.request(`/v1/personas/${team[7]}`, { lifecycleState: 'sleeping' }, MINUTE, 'PATCH');
});

test('forty are all reached by scrolling, and found by what they are for', async ({ page }) => {
  test.setTimeout(10 * MINUTE);
  await growTo(40);
  await open(page);
  await expect(filter(page, 'All')).toHaveText(/40$/);
  await takePictures(page, 'forty');
  await expect(async () => {
    await cards(page).last().scrollIntoViewIfNeeded();
    await expect(cards(page)).toHaveCount(40, { timeout: 1_000 });
  }).toPass();
  await page.getByRole('searchbox', { name: 'Search agents' }).fill('accounting');
  await expect(cards(page)).toHaveCount(5);
});
