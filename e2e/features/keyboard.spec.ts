import { test, expect, type Page } from '@playwright/test';
import { flujoFor } from '../support/flujo';
import { answerForDetails } from './detailsServer.mjs';
import { createDetailsDemo } from '../support/talks/detailsDemo';
import { openTalk } from '../support/talks/openTalk';

const flujo = flujoFor(test);

const AIS = ['Sam', 'Sam at home', 'Max'].map((displayName, index) => ({
  id: `ai-${index}`, name: 'qwen', displayName, provider: 'openai', adapter: 'openai', baseUrl: 'http://127.0.0.1:9/v1', ApiKey: 'saved',
}));

test.beforeAll(async ({ playwright }) => {
  const api = await playwright.request.newContext({ baseURL: flujo.baseURL });
  for (const data of AIS) expect((await api.post('/api/model', { data })).ok()).toBe(true);
  await api.dispose();
});

const box = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true });
const details = (page: Page) => page.locator('#chat-details');
const detailsButton = (page: Page) => page.locator('[aria-controls="chat-details"]');

async function openChat(page: Page) {
  await answerForDetails(page, {});
  await openTalk(page, flujo.baseURL, 'details', createDetailsDemo());
  await expect(page.locator('[data-message]').first()).toBeVisible();
}

/** Who has the focus, and whether a ring around it or around what it stands in shows it, or the line of an edge one can move. */
const focusNow = (page: Page) => page.evaluate(() => {
  const focused = document.activeElement as HTMLElement;
  const hasRing = (element: Element) => {
    const { outlineStyle, outlineWidth } = getComputedStyle(element);
    return outlineStyle !== 'none' && parseFloat(outlineWidth) >= 2;
  };
  const line = getComputedStyle(focused, '::after');
  const hasLine = line.content !== 'none' && [line.borderLeftWidth, line.borderTopWidth].some(width => parseFloat(width) >= 2);
  const isPlaceToReadFrom = focused.matches('body, [role="dialog"]');
  const around: Element[] = [];
  for (let element: Element | null = focused; element && around.length < 5; element = element.parentElement) around.push(element);
  const { width, height } = focused.getBoundingClientRect();
  return {
    name: focused.getAttribute('aria-label') ?? focused.textContent?.trim().slice(0, 40) ?? '',
    isSeen: isPlaceToReadFrom || width * height === 0 || hasLine || around.some(hasRing),
  };
});

for (const forcedColors of ['none', 'active'] as const) {
  test(`shows every focus on the way through a page, forced colours: ${forcedColors}`, async ({ page }) => {
    await page.emulateMedia({ forcedColors });
    for (const address of ['/chat', '/models?edit=ai-0', '/models?add=manual', '/flows', '/flows?create=1', '/mcp?add=1', '/settings']) {
      await page.goto(`${flujo.baseURL}${address}`);
      await expect(page.locator('h1').first()).toBeAttached();
      await page.locator('body').press('Tab');
      const unseen = new Set<string>();
      for (let step = 0; step < 45; step += 1) {
        const { name, isSeen } = await focusNow(page);
        if (!isSeen) unseen.add(name);
        await page.keyboard.press('Tab');
      }
      expect([address, ...unseen]).toEqual([address]);
    }
  });
}

test('shows in high contrast what is open and what is chosen', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await page.goto(`${flujo.baseURL}/models?edit=ai-1`);
  await expect(page.getByRole('heading', { level: 2, name: 'Sam at home' })).toBeVisible();
  const background = (selector: string) => page.locator(selector).first().evaluate(element => getComputedStyle(element).backgroundColor);
  expect(await background('[data-model-id="ai-1"] [aria-current]')).not.toBe(await background('[data-model-id="ai-0"] a'));
  await page.goto(`${flujo.baseURL}/models?add=manual`);
  await page.getByRole('combobox', { name: 'Service' }).first().press('Enter');
  const chosen = page.getByRole('option', { selected: true });
  await expect(chosen).toBeVisible();
  expect(await chosen.evaluate(element => getComputedStyle(element).backgroundColor))
    .not.toBe(await page.getByRole('option', { selected: false }).first().evaluate(element => getComputedStyle(element).backgroundColor));
  const main = page.getByRole('dialog', { name: 'Add an AI', includeHidden: true }).getByRole('button', { name: 'Add', exact: true, includeHidden: true });
  expect(await main.evaluate(element => getComputedStyle(element).borderTopWidth)).toBe('1px');
});

test('a chat is a few stops from its title to the message box, however long it is', async ({ page }) => {
  await openChat(page);
  await page.locator('main h1 button').focus();
  const stops: string[] = [];
  while (!await box(page).evaluate(field => field === document.activeElement)) {
    await page.keyboard.press('Tab');
    stops.push((await focusNow(page)).name);
    expect(stops.length, stops.join(' › ')).toBeLessThan(12);
  }
  const message = page.locator('[data-message]:focus');
  for (let step = 0; step < 12 && !await message.count(); step += 1) await page.keyboard.press('Shift+Tab');
  await expect(message).toBeVisible();
  const last = await message.getAttribute('data-message');
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('[role="listitem"], button') !== null)).toBe(true);
  await expect(page.locator(`[data-message="${last}"]`)).not.toBeFocused();
});

/** The message with the focus, and which of its edges can be seen once the talk stands still. */
const focusedMessage = (page: Page) => page.getByTestId('talk-scroller').evaluate(async scroller => {
  for (let still = 0, before = scroller.scrollTop; still < 5; still = scroller.scrollTop === before ? still + 1 : 0) {
    before = scroller.scrollTop;
    await new Promise(requestAnimationFrame);
  }
  const message = document.activeElement!.closest('[data-message]')!;
  const { top, bottom, height } = message.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  return {
    id: message.getAttribute('data-message'), isTall: height > view.height,
    showsBegin: top >= view.top - 1 && top < view.bottom, showsEnd: bottom <= view.bottom + 1 && bottom > view.top,
  };
});

test('the arrow keys show all of a long answer before they go on', async ({ page }, { project }) => {
  test.skip(project.name !== 'desktop', 'The size is set here.');
  await page.setViewportSize({ width: 640, height: 360 });
  await openTalk(page, flujo.baseURL, 'picture');
  await expect(page.locator('[data-message]').last()).toBeVisible();
  await box(page).focus();
  const message = page.locator('[data-message]:focus');
  for (let step = 0; step < 12 && !await message.count(); step += 1) await page.keyboard.press('Shift+Tab');

  const goThrough = async (key: 'ArrowUp' | 'ArrowDown') => {
    const start = await focusedMessage(page);
    for (let now = start; ;) {
      await page.keyboard.press(key);
      const next = await focusedMessage(page);
      if (next.id !== start.id) return { left: now, next };
      now = next;
    }
  };
  const last = await goThrough('ArrowUp');
  expect(last.left).toMatchObject({ isTall: true, showsBegin: true });
  const earlier = await goThrough('ArrowUp');
  expect(earlier.next).toMatchObject({ isTall: true, showsBegin: false, showsEnd: true });
  await goThrough('ArrowUp');
  const down = await goThrough('ArrowDown');
  expect(down.next).toMatchObject({ isTall: true, showsBegin: true, showsEnd: false });
  expect((await goThrough('ArrowDown')).left).toMatchObject({ isTall: true, showsEnd: true });
});

test('leads to the message box with the second link of the page', async ({ page }) => {
  await openChat(page);
  await page.getByRole('link', { name: 'Skip to content' }).focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'To the message box' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(box(page)).toBeFocused();
});

test('keeps the focus in the details that lie over the talk, and gives it back', async ({ page }, { project }) => {
  test.skip(project.name !== 'desktop', 'The size is set here.');
  await page.setViewportSize({ width: 640, height: 360 });
  await openChat(page);
  await detailsButton(page).focus();
  await page.keyboard.press('Enter');
  await expect(details(page)).toBeFocused();
  for (let step = 0; step < 30; step += 1) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.closest('[inert]'))).toBeNull();
  }
  await details(page).getByRole('tab').first().focus();
  await page.keyboard.press('Escape');
  await expect(details(page)).toBeHidden();
  await expect(detailsButton(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await page.reload();
  await expect(page.getByTestId('talk-scroller')).toBeVisible();
  await expect(details(page)).toBeHidden();
  await detailsButton(page).click();
  await page.mouse.click(20, 200);
  await expect(details(page)).toBeHidden();
});

test('makes room when the focus goes under the details', async ({ page }, { project }) => {
  test.skip(project.name !== 'desktop', 'The size is set here.');
  await page.setViewportSize({ width: 1000, height: 700 });
  await openChat(page);
  await detailsButton(page).click();
  await expect(details(page)).toBeFocused();
  await box(page).click({ position: { x: 20, y: 10 } });
  await expect(details(page)).toBeVisible();
  await detailsButton(page).focus();
  await expect(details(page)).toBeHidden();
});
