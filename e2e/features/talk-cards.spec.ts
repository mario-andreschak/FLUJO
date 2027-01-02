import { test, expect, type Locator, type Page } from '@playwright/test';
import { flujoFor } from '../support/flujo';
import { placeOf } from '../support/placeOf';
import type { DemoName } from '../support/talks/demoChats';
import { openTalk } from '../support/talks/openTalk';

const flujo = flujoFor(test);

async function open(page: Page, demo: DemoName) {
  await openTalk(page, flujo.baseURL, demo);
  await expect(page.locator('[data-message]').first()).toBeVisible();
}

const talk = (page: Page) => page.getByTestId('talk-scroller');
const cards = (page: Page) => talk(page).getByRole('region');

test('everything that waits can be answered with the keyboard alone', async ({ page }) => {
  await open(page, 'needs-you');
  await expect(cards(page)).toHaveCount(9);
  const press = async (...keys: string[]) => { for (const key of keys) await page.keyboard.press(key); };
  const isFocused = (target: Locator) => target.evaluate(node => node === document.activeElement);
  const tabTo = async (target: Locator) => {
    for (let left = 15; left && !await isFocused(target); left -= 1) await press('Tab');
    await expect(target).toBeFocused();
  };
  const goneAfter = async (name: string, act: () => Promise<void>) => {
    const card = page.getByRole('region', { name });
    const next = page.getByRole('region', { name: await card.evaluate(node => {
      const all = [...document.querySelectorAll('[data-asks]')];
      return all[all.indexOf(node) + 1].querySelector('h3')!.textContent!;
    }) });
    await act();
    await expect(card).toHaveCount(0);
    await expect(next).toBeFocused();
    await expect(next).toBeInViewport();
  };

  await page.getByRole('radio', { name: 'On the old server' }).focus();
  await goneAfter('Where should the shop run?', async () => {
    await press('ArrowDown', 'Tab', 'Tab');
    await expect(page.getByRole('radio', { name: 'On the new server' })).toBeChecked();
    await press('Enter');
  });
  await goneAfter('Delete this?', async () => {
    await tabTo(page.getByRole('button', { name: 'Allow', exact: true }));
    await press('Tab', 'Tab', 'Enter');
    await expect(page.getByLabel('What should the AI do instead?')).toBeFocused();
    await page.keyboard.type('Only build it');
    await press('Tab', 'Enter');
  });
  await goneAfter('Parcels needs something from you', async () => {
    await tabTo(page.getByLabel('Street and number'));
    await press('Enter');
    await expect(page.getByLabel('Street and number')).toBeFocused();
    await page.keyboard.type('Main Street 1');
    await press('Tab');
    await press('Space', 'f', 'Enter');
    await expect(page.getByRole('combobox', { name: 'Country' })).toHaveText('France');
    await tabTo(page.getByRole('region', { name: 'Parcels needs something from you' }).getByRole('button', { name: 'Send' }));
    await press('Enter');
  });
  await goneAfter('Check the letter', async () => {
    await tabTo(page.getByRole('button', { name: 'Approve' }));
    await press('Enter');
  });
  await expect(cards(page)).toHaveCount(5);
});

test('a double click answers one card, not also the next one that comes under the pointer', async ({ page }) => {
  await open(page, 'needs-you');
  const card = page.getByRole('region', { name: 'Delete this?' });
  await card.getByRole('button', { name: 'Allow', exact: true }).dblclick({ delay: 60 });
  await expect(card).toHaveCount(0);
  await expect(cards(page)).toHaveCount(8);
});

test('words are found in a chat with 100,000 messages, and the place is loaded and marked', async ({ page }) => {
  await open(page, 'huge');
  await page.keyboard.press('Control+f');
  const field = page.getByRole('searchbox', { name: 'Find in this chat' });
  await expect(field).toBeFocused();
  await expect(page.getByRole('search').getByRole('status')).toHaveText('25,000 messages');
  await page.keyboard.type('"question 77:"');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('search').getByRole('status')).toHaveText('1 of 1');
  const place = talk(page).locator('[data-message]').filter({ hasText: 'Question 77: what' });
  await expect(place).toBeInViewport();
  await expect.poll(() => page.evaluate(() => [...CSS.highlights.get('talk-found') ?? []]
    .map(({ startContainer, startOffset, endOffset }) => (startContainer as Text).data.slice(startOffset, endOffset)))).toContain('Question 77:');
  const colours = await place.getByText('Question 77').evaluate(node =>
    [getComputedStyle(node, '::highlight(talk-found)').backgroundColor, getComputedStyle(node).backgroundColor]);
  expect(colours[0]).not.toBe(colours[1]);

  await page.keyboard.press('Escape');
  await expect(page.getByRole('search')).toHaveCount(0);
  await expect(place).toBeFocused();
  expect(await page.evaluate(() => CSS.highlights.has('talk-found'))).toBe(false);
});

test('going back names the files, and one press brings everything back', async ({ page }) => {
  await open(page, 'cards');
  const answer = talk(page).locator('[data-message]').filter({ hasText: 'Three prices were wrong' }).last();
  await expect(talk(page).getByText('Show me the old and the new logo.')).toBeVisible();
  await answer.focus();
  await answer.getByRole('button', { name: 'Go back to here' }).press('Enter');
  const sheet = page.getByRole('dialog', { name: 'Go back to here' });
  await expect(sheet.getByRole('listitem')).toHaveCount(3);
  await expect(sheet.getByText('will be deleted, it did not exist then')).toBeVisible();
  await sheet.getByRole('button', { name: 'Go back', exact: true }).press('Enter');
  await expect(talk(page).getByText('Show me the old and the new logo.')).toHaveCount(0);
  const undo = page.locator('[aria-live]').filter({ hasText: 'You went back.' }).getByRole('button', { name: 'Undo' });
  await expect(sheet).toHaveCount(0);
  const [said, box] = [await placeOf(undo), await placeOf(page.getByLabel('Message', { exact: true }))];
  expect(said.y + said.height).toBeLessThanOrEqual(box.y);
  await undo.press('Enter');
  await expect(talk(page).getByText('Show me the old and the new logo.')).toBeVisible();
});

test('a workflow that was not allowed is one line and leaves no gap', async ({ page }) => {
  await open(page, 'cards');
  await expect(talk(page).getByRole('button', { name: /^You did not allow:/ })).toHaveCount(2);
  await expect(talk(page).locator('[role=listitem]:empty')).toHaveCount(0);
  const gap = await talk(page).getByRole('listitem').evaluateAll(lines => {
    const placeOfLine = (text: string) => lines.findLast(({ textContent }) => textContent.includes(text))!.getBoundingClientRect();
    return placeOfLine('You did not allow: rm -rf old-prices').top - placeOfLine('Job: Check all prices').bottom;
  });
  expect(Math.round(gap)).toBe(0);
});

test('only the talk scrolls, never the window, however far down its cards are', async ({ page }) => {
  await open(page, 'cards');
  await expect(talk(page).getByRole('button', { name: 'Undo all' })).toBeAttached();
  await talk(page).evaluate(scroller => scroller.scrollTo(0, 0));
  await expect.poll(() => talk(page).evaluate(scroller => scroller.scrollTop)).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBe(0);
});

test.describe('in German', () => {
  test.use({ locale: 'de-DE' });

  test('buttons that do not fit side by side stand below each other, all from the same edge', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await open(page, 'needs-you');
    const rows = () => talk(page).locator('[data-below-each-other]').evaluateAll(found => found.map(row => {
      const buttons = [...row.children].map(button => button.getBoundingClientRect());
      return { edges: new Set(buttons.flatMap(({ left, right }) => [Math.round(left), Math.round(right)])).size, tops: new Set(buttons.map(({ top }) => Math.round(top))).size === buttons.length };
    }));
    await expect.poll(async () => (await rows()).length).toBeGreaterThan(0);
    expect(await rows()).toEqual((await rows()).map(() => ({ edges: 2, tops: true })));
  });

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`every card fits at every width and at 200 %, and no word is cut (${colorScheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      const { width, height } = page.viewportSize()!;
      for (const demo of ['needs-you', 'cards'] as const) {
        await open(page, demo);
        await page.evaluate(() => CSS.registerProperty({ name: '--room', syntax: '<length>', inherits: true, initialValue: '0px' }));
        for (const button of await talk(page).locator('button[aria-expanded=false]').elementHandles()) await button.click();
        for (const size of [{ width, height }, { width: Math.max(width / 2, 320), height: height / 2 }]) {
          await page.setViewportSize(size);
          await expect.poll(() => page.evaluate(() => {
            const sees = (node: Element) => node.checkVisibility() && node.clientWidth > 1;
            const roomBeside = (node: Element) => parseFloat(getComputedStyle(node).getPropertyValue('--room'));
            return [document.documentElement, ...document.querySelectorAll('[data-testid="talk-scroller"], [data-testid="talk-scroller"] *')]
              .filter(node => sees(node) && !node.matches('pre, textarea') && getComputedStyle(node).display !== 'inline'
                && (node.scrollWidth - node.clientWidth > 1 + roomBeside(node) || getComputedStyle(node).overflowY === 'hidden' && node.scrollHeight - node.clientHeight > 2))
              .map(node => `${node.tagName} ${node.className} ${node.textContent.slice(0, 60)}`);
          })).toEqual([]);
        }
        await expect.poll(() => page.evaluate(() => document.getAnimations()
          .filter(animation => animation instanceof CSSAnimation).map(({ effect }) => (effect as KeyframeEffect).target?.className))).toEqual([]);
      }
    });
  }
});
