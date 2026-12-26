import { test, expect, type Page } from '@playwright/test';
import { flujoFor } from '../support/flujo';
import { answerForDetails } from './detailsServer.mjs';
import { createDetailsDemo } from '../support/talks/detailsDemo';
import { placeOf } from '../support/placeOf';
import { openTalk } from '../support/talks/openTalk';
import { placesOfFirstVisible } from './pictures.mjs';

const flujo = flujoFor(test);

const panel = (page: Page) => page.locator('#chat-details');
const button = (page: Page) => page.locator('[aria-controls="chat-details"]');
const tab = (page: Page, name: string) => panel(page).getByRole('tab', { name, exact: true });

async function open(page: Page, { locale = 'en', ...options }: { locale?: string; isPaused?: boolean } = {}) {
  await page.addInitScript(language => localStorage.setItem('flujo.locale', language), locale);
  const server = await answerForDetails(page, options);
  await openTalk(page, flujo.baseURL, 'details', createDetailsDemo());
  await expect(page.locator('[data-message]').first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.look.toEnd())).toBeLessThanOrEqual(1);
  return server;
}

/** Up into the talk, with a message at the upper edge. */
async function readFurtherUp(page: Page) {
  await page.getByTestId('talk-scroller').hover();
  await page.mouse.wheel(0, -700);
  await expect.poll(() => page.evaluate(() => window.look.toEnd())).toBeGreaterThan(300);
  await page.evaluate(() => window.look.pictures(10));
}

for (const width of [1280, 1199, 600]) {
  test(`opening, widening and closing the panel moves nothing of the talk at ${width} px`, async ({ page }, { project }) => {
    test.skip(project.name !== 'desktop', 'The size is set here.');
    await page.setViewportSize({ width, height: 800 });
    await open(page);
    await readFurtherUp(page);
    const places = await placesOfFirstVisible(page, async () => {
      await button(page).click();
      await expect(panel(page)).toBeVisible();
      const edge = await placeOf(panel(page).getByRole('separator'));
      await page.mouse.move(edge.x + 5, 400);
      await page.mouse.down();
      await page.mouse.move(edge.x - 200, 400, { steps: 8 });
      await page.mouse.up();
      await page.evaluate(() => window.look.pictures(4));
      await panel(page).getByRole('button', { name: 'Close details' }).click();
      await expect(panel(page)).toBeHidden();
    });
    expect(places).toHaveLength(1);
  });
}

test('stands beside the talk from 1200 px on, over it below that, and fills the page of a phone', async ({ page }, { project }) => {
  test.skip(project.name !== 'desktop', 'The size is set here.');
  await open(page);
  await button(page).click();
  type Places = { details: Awaited<ReturnType<typeof placeOf>>; endOfTalk: number };
  const both = async (width: number, areRight: (places: Places) => void) => {
    await page.setViewportSize({ width, height: 800 });
    await expect(async () => {
      const [talk, details] = await Promise.all([page.getByTestId('talk-scroller'), panel(page)].map(placeOf));
      areRight({ details, endOfTalk: talk.x + talk.width });
    }).toPass();
  };
  await both(1200, ({ details, endOfTalk }) => {
    expect(details).toMatchObject({ x: 820, width: 380 });
    expect(endOfTalk).toBeLessThanOrEqual(820);
  });
  await both(1199, ({ details, endOfTalk }) => {
    expect(details.width).toBe(380);
    expect(endOfTalk).toBe(1199);
  });
  await both(599, ({ details }) => expect(details).toMatchObject({ x: 0, width: 599 }));
});

test('a long name gives way to the folder and the buttons beside it', async ({ page }, { project }) => {
  test.skip(project.name !== 'desktop', 'On a phone the details cover the name.');
  const demo = createDetailsDemo();
  await answerForDetails(page, {});
  await openTalk(page, flujo.baseURL, 'details', { ...demo, api: { ...demo.api, async openChat(...asked) {
    const chat = await demo.api.openChat(...asked);
    return { ...chat, row: { ...chat.row, title: 'Donaudampfschifffahrtsgesellschaftskapitänsmütze '.repeat(4) } };
  } } });
  await button(page).click();
  await expect(panel(page)).toBeVisible();
  const cutParts = page.locator('header', { has: page.getByRole('heading', { level: 1 }) }).evaluate(head => {
    const parts = [...head.children].map(part => part.getBoundingClientRect());
    return [
      ...parts.filter((part, index) => index > 0 && part.left < parts[index - 1].right).map(part => `${part.left} stands over the part before it`),
      ...[...head.querySelectorAll('button')].filter(part => part.scrollWidth > part.clientWidth).map(part => `${part.textContent} is cut`),
    ];
  });
  expect(await cutParts).toEqual([]);
});

for (const { width, most } of [{ width: 1280, most: 596 }, { width: 768, most: 720 }]) {
  test(`its edge goes where it is moved at ${width} px, and stays where it is when it is only pressed`, async ({ page }, { project }) => {
    test.skip(project.name !== 'desktop', 'The size is set here.');
    await page.setViewportSize({ width, height: 800 });
    await open(page);
    await button(page).click();
    const edge = panel(page).getByRole('separator');
    const panelWidth = async () => (await placeOf(panel(page))).width;
    await edge.focus();
    await page.keyboard.press('ArrowLeft');
    await expect.poll(panelWidth).toBe(396);
    const { x } = await placeOf(edge);
    await page.mouse.move(x + 5, 400);
    await page.mouse.down();
    await page.mouse.move(x - 95, 400, { steps: 5 });
    await page.mouse.up();
    await expect.poll(panelWidth).toBe(496);
    await page.keyboard.press('End');
    await expect.poll(panelWidth).toBe(most);
    await page.setViewportSize({ width: 620, height: 800 });
    await expect.poll(panelWidth).toBe(572);
    await page.mouse.click((await placeOf(edge)).x + 5, 400);
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(panelWidth).toBe(most);
  });
}

test('comes back after a reload with its part, its width and what was opened', async ({ page }) => {
  await open(page);
  await button(page).click();
  const { width } = page.viewportSize()!;
  if (width >= 600) {
    await panel(page).getByRole('separator').focus();
    await page.keyboard.press('ArrowLeft');
  }
  await tab(page, 'Files').click();
  const file = panel(page).getByRole('button', { name: /page\.tsx/ });
  await file.click();
  await panel(page).getByRole('button', { name: 'Back' }).click();
  await expect(file).toBeFocused();
  await file.click();
  await expect(panel(page).getByRole('group', { name: 'Differences' })).toBeVisible();
  await page.reload();
  if (width < 600) {
    await expect(page.getByTestId('talk-scroller')).toBeVisible();
    await expect(panel(page)).toBeHidden();
    await button(page).click();
  }
  await expect(panel(page).getByRole('heading', { name: 'page.tsx' })).toBeVisible();
  await expect(panel(page).getByRole('group', { name: 'Differences' })).toBeVisible();
  expect((await placeOf(panel(page))).width).toBe(width >= 600 ? 396 : width);
  await panel(page).getByRole('button', { name: 'Back' }).click();
  await expect(tab(page, 'Files')).toHaveAttribute('aria-selected', 'true');
  await expect(panel(page)).toBeFocused();
});

test('goes with the work by itself, and asks for nothing while nothing changes', async ({ page }) => {
  await page.clock.install();
  const { seen } = await open(page);
  await button(page).click();
  await expect(panel(page).getByRole('heading', { name: 'To do · 2 of 5' })).toBeVisible();
  await expect(panel(page).getByRole('button', { name: /Faster start page/ })).toBeVisible();
  await expect(panel(page).getByRole('button', { name: /Reads app\/scripts\.ts/ })).toBeVisible();
  for (const [part, shown] of [['Files', /page\.tsx/], ['Steps', 'Ran npm run measure -- --page start'], ['AI', 'Requests · 24'], ['Test', 'Pause at my next message']] as const) {
    await tab(page, part).click();
    await expect(panel(page).getByText(shown).first()).toBeVisible();
    const before = seen.length;
    await page.clock.runFor(120_000);
    expect(seen.slice(before)).toEqual([]);
  }
  await tab(page, 'Progress').click();
  await panel(page).getByRole('button', { name: /Faster start page/ }).click();
  await panel(page).getByRole('button', { name: 'Members (2)' }).click();
  await expect(panel(page).getByRole('listitem', { name: 'reviewer' })).toBeVisible();
  const before = seen.length;
  await page.clock.runFor(120_000);
  expect(seen.slice(before)).toEqual([]);
  await panel(page).getByRole('button', { name: 'Back' }).click();
  await page.evaluate(() => window.goOn());
  await page.clock.runFor(10_000);
  await expect(panel(page).getByRole('heading', { name: 'To do · 5 of 5' })).toBeVisible();
});

test('leads from the connected chats to the chat of a helper, and from the card of this chat back to its talk', async ({ page }) => {
  await open(page);
  await button(page).click();
  await panel(page).getByRole('button', { name: 'Show all of them' }).click();
  const connected = panel(page).getByRole('listitem');
  await expect(connected).toHaveCount(3);
  const pictures = panel(page).getByRole('button', { name: /Pictures/ });
  await pictures.click();
  await expect(panel(page).getByText(/Everything is smaller now/)).toBeVisible();
  await panel(page).getByRole('button', { name: 'Back', exact: true }).click();
  await panel(page).getByRole('button', { name: /Main chat · This chat/ }).click();
  await expect(panel(page)).toBeHidden();
  await expect(button(page)).toBeFocused();
  await expect(page.getByTestId('talk-scroller')).toHaveCount(1);
  await button(page).click();
  await expect(pictures).toBeVisible();
});

test('is reached, used and left with the keyboard alone', async ({ page }) => {
  await open(page);
  await button(page).focus();
  await page.keyboard.press('Enter');
  await expect(panel(page)).toBeVisible();
  await tab(page, 'Progress').focus();
  await page.keyboard.press('ArrowRight');
  await expect(tab(page, 'Files')).toBeFocused();
  const file = panel(page).getByRole('button', { name: /page\.tsx/ });
  await file.focus();
  await page.keyboard.press('Enter');
  await expect(panel(page).getByRole('button', { name: 'Back' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(file).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
  await expect(button(page)).toBeFocused();
});

for (const { locale, zoom } of [{ locale: 'en', zoom: 1 }, { locale: 'de', zoom: 1 }, { locale: 'de', zoom: 2 }]) {
  test(`cuts no text in any part (${locale}, ${zoom * 100} %)`, async ({ page }) => {
    const { width, height } = page.viewportSize()!;
    await page.setViewportSize({ width: Math.max(320, width / zoom), height: height / zoom });
    await open(page, { locale });
    await button(page).click();
    const reachesOut = () => panel(page).evaluate(element => {
      const { left, right } = element.getBoundingClientRect();
      return [...element.querySelectorAll('button, h2, h3, p, li, [role=tab], [role=combobox]')]
        .filter(part => part.checkVisibility() && !part.closest('.react-flow'))
        .filter(part => part.getBoundingClientRect().right > right + 1 || part.getBoundingClientRect().left < left - 1)
        .map(part => part.textContent);
    });
    const brokenWords = () => panel(page).evaluate(element => [...element.querySelectorAll('button')].flatMap(button => {
      const texts = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
      const broken: string[] = [];
      while (texts.nextNode()) {
        for (const { 0: word, index } of (texts.currentNode as Text).data.matchAll(/\p{L}+/gu)) {
          const place = document.createRange();
          place.setStart(texts.currentNode, index);
          place.setEnd(texts.currentNode, index + word.length);
          if (new Set([...place.getClientRects()].map(({ top }) => Math.round(top))).size > 1) broken.push(word);
        }
      }
      return broken;
    }));
    const tabs = panel(page).getByRole('tab');
    for (let index = await tabs.count() - 1; index >= 0; index -= 1) {
      await tabs.nth(index).click();
      await expect(panel(page).getByRole('tabpanel').getByRole('heading').first()).toBeVisible();
      await expect(panel(page).getByText(/^(Loading|Wird geladen)$/)).toHaveCount(0);
      expect(await reachesOut()).toEqual([]);
      expect(await brokenWords()).toEqual([]);
    }
    await panel(page).getByRole('button', { name: /Faster start page/ }).click();
    for (const part of [/^(Members|Mitglieder) \(2\)$/, /^lead/, /^reviewer/, /^(Messages|Nachrichten) \(0\)$/]) await panel(page).getByRole('button', { name: part }).click();
    await expect(panel(page).getByRole('combobox')).toHaveCount(4);
    expect(await reachesOut()).toEqual([]);
    expect(await brokenWords()).toEqual([]);
  });
}

test('holds the debugger below each other, with everything to press in view', async ({ page }) => {
  await open(page, { isPaused: true });
  await button(page).click();
  await tab(page, 'Test').click();
  const pane = panel(page).getByRole('tabpanel');
  for (const name of [/One step further/, /^Go on/, /^Stop/]) await expect(pane.getByRole('button', { name })).toBeInViewport();
  expect(await pane.evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0);
  const { shown, all } = await pane.locator('pre').first().evaluate(element => ({ shown: element.clientHeight, all: element.scrollHeight }));
  expect(all).toBeGreaterThan(2_000);
  expect(shown).toBeLessThan(page.viewportSize()!.height / 2);
});
