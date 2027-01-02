import { test, expect } from '@playwright/test';
import { CHATS, MINUTE, openWithManyChats } from './manyChats.mjs';
import { workWithoutBreak } from './workWithoutBreak.ts';

let environment;

test.beforeAll(async () => {
  test.setTimeout(10 * MINUTE);
  environment = await openWithManyChats();
});

test.afterAll(async () => {
  if (!environment) return;
  try {
    await environment.verifyServerSelection();
  } finally {
    await environment.close();
  }
});

const isWide = page => page.viewportSize().width >= 1000;
const rows = page => page.locator('[data-chat]');
const rowOf = (page, id) => page.locator(`[data-chat="${id}"]`);
const list = page => page.getByRole('region', { name: 'Chats' });
const pin = pinned => environment.request('/v1/chat/conversations/marks',
  { updates: ['chat-50', 'chat-51'].map(id => ({ id, marks: { pinned } })) }, undefined, 'PATCH');
const change = (id, title) => environment.request(`/v1/chat/conversations/${id}`, { title }, undefined, 'PATCH');

async function openList(page) {
  if (!isWide(page)) await page.getByRole('button', { name: /^Open the menu/ }).click();
  await expect(rows(page).first()).toBeVisible();
  // The menu slides in, and a place measured on the way is none a chat keeps.
  await list(page).evaluate(async node => {
    await Promise.all(document.getAnimations().filter(({ effect }) => effect?.target?.contains(node))
      .map(({ finished }) => finished.catch(() => undefined)));
  });
}

async function open(page) {
  await page.goto(`${environment.baseURL}/chat`);
  await openList(page);
  await expect(rowOf(page, 'waiting')).toBeVisible();
  await expect(rowOf(page, 'chat-0')).toBeVisible();
}

const scroller = page => list(page).locator('xpath=..');

test('10,000 chats scroll without a stutter and without an empty place', async ({ page }) => {
  await open(page);
  await scroller(page).hover();
  await scroller(page).evaluate(box => {
    window.nextPicture = () => new Promise(resolve => { requestAnimationFrame(resolve); });
    window.box = box;
    window.emptyPictures = 0;
    const look = () => {
      const { left, top, width, height } = box.getBoundingClientRect();
      const isEmpty = [0.1, 0.5, 0.9].some(part => !document.elementsFromPoint(left + width / 2, top + height * part)
        .some(element => box.contains(element) && element.closest('section section')));
      if (isEmpty) window.emptyPictures += 1;
      requestAnimationFrame(look);
    };
    look();
  });
  const scrolling = await workWithoutBreak(page, async () => {
    while (window.box.scrollTop < 60_000) {
      window.box.scrollTop += 400;
      await window.nextPicture();
    }
  });
  expect(await rows(page).count()).toBeLessThan(100);

  await page.evaluate(async last => {
    while (!document.querySelector(`[data-chat="${last}"]`)) {
      window.box.scrollTop = window.box.scrollHeight;
      await window.nextPicture();
    }
  }, `chat-${CHATS - 1}`);
  const renaming = workWithoutBreak(page, async () => {
    while (!window.box.textContent.includes('The last but one')) await window.nextPicture();
  });
  await change(`chat-${CHATS - 2}`, 'The last but one');
  let work;
  try {
    work = { scrolling, renaming: await renaming };
  } finally {
    await change(`chat-${CHATS - 2}`, `Chat ${CHATS - 2}`);
  }
  for (const [name, tasks] of Object.entries(work)) {
    test.info().annotations.push({ type: 'pauses', description: `${name}: longest ${tasks.slice(0, 5).join(', ')} ms` });
    expect(tasks[0]).toBeLessThanOrEqual(50);
  }
  expect(await page.evaluate(() => window.emptyPictures)).toBe(0);
});

test('no chat moves away under the pointer, and it stands where it belongs when the pointer leaves', async ({ page }) => {
  test.skip(!isWide(page), 'A finger does not rest over a list.');
  await open(page);
  await rowOf(page, 'chat-3').hover();
  const before = await rowOf(page, 'chat-3').boundingBox();
  await pin(true);
  await change('chat-3', 'Chat 3, renamed');
  try {
    await expect(rowOf(page, 'chat-3')).toContainText('Chat 3, renamed');
    expect(await rowOf(page, 'chat-3').boundingBox()).toEqual(before);
    await expect(page.getByRole('heading', { name: 'Starred' })).toHaveCount(0);
    await page.mouse.move(900, 400);
    await expect(page.getByRole('heading', { name: 'Starred' })).toBeVisible();
    await expect(page.locator('section section', { hasText: 'Starred' }).locator('[data-chat]')).toHaveCount(2);
  } finally {
    await pin(null);
    await change('chat-3', 'Chat 3');
  }
});

test('no chat moves when FLUJO has read the last of the older ones', async ({ page }) => {
  await page.route('**/v1/chat/conversations/list?*', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), isReading: true } });
  });
  await open(page);
  const note = page.getByText(/^Older chats are still being read/);
  await expect(note).toBeVisible();
  const before = await rowOf(page, 'chat-3').boundingBox();
  await change('chat-3', 'Chat 3, renamed');
  try {
    await expect(rowOf(page, 'chat-3')).toContainText('Chat 3, renamed');
    await expect(note).toHaveCount(0);
    expect(await rowOf(page, 'chat-3').boundingBox()).toEqual(before);
  } finally {
    await change('chat-3', 'Chat 3');
  }
});

test('a chat stands still while its helpers open and close, however far down the list is', async ({ page }) => {
  await open(page);
  const row = rowOf(page, 'chat-60');
  await scroller(page).evaluate(async node => {
    while (!document.querySelector('[data-chat="chat-60"]')) {
      node.scrollTop += 200;
      await new Promise(resolve => { requestAnimationFrame(resolve); });
    }
    const place = document.querySelector('[data-chat="chat-60"]').getBoundingClientRect().top;
    node.scrollTop += place - node.getBoundingClientRect().top - 100;
  });
  const helpers = row.getByRole('button', { name: /^3 helpers/ });
  await helpers.hover();
  const before = await row.boundingBox();
  await helpers.click();
  await expect(rowOf(page, 'helper-Reader')).toBeVisible();
  expect(await row.boundingBox()).toEqual(before);
  await helpers.click();
  await expect(rowOf(page, 'helper-Reader')).toHaveCount(0);
  expect(await row.boundingBox()).toEqual(before);
});

test('the list of the last visit is in the first picture, before the server answers', async ({ page }) => {
  await open(page);
  await page.goto('about:blank');
  let letGo;
  const held = new Promise(resolve => { letGo = resolve; });
  await page.route('**/v1/chat/conversations/list*', async route => {
    await held;
    await route.continue();
  });
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      if (window.columnAt === undefined && document.querySelector('[role="separator"], header button')) {
        window.columnAt = performance.now();
      }
      if (window.rowsAt === undefined && document.querySelector('[data-chat]')) {
        window.rowsAt = performance.now();
        observer.disconnect();
      }
    });
    observer.observe(document, { childList: true, subtree: true });
  });
  await page.goto(`${environment.baseURL}/chat`);
  await openList(page);
  await expect(rowOf(page, 'waiting')).toBeVisible();
  if (isWide(page)) {
    expect(await page.evaluate(() => window.rowsAt - window.columnAt)).toBeLessThanOrEqual(17);
  }
  letGo();
  await expect(rowOf(page, 'chat-0')).toBeVisible();
});

test('a chat is renamed, chosen, deleted and brought back', async ({ page }) => {
  await open(page);
  let answerDeletion;
  const reloaded = new Promise(resolve => { answerDeletion = resolve; });
  await page.route('**/v1/chat/conversations/delete*', async route => {
    const response = await route.fetch();
    await reloaded;
    await route.fulfill({ response }).catch(() => undefined);
  });
  const isTouch = !isWide(page);
  const menuOf = async id => {
    if (isTouch) await rowOf(page, id).hover();
    await rowOf(page, id).click({ button: 'right' });
  };
  await menuOf('chat-5');
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.getByRole('textbox', { name: 'Name of the chat' }).fill('A better name');
  await page.keyboard.press('Enter');
  await expect(rowOf(page, 'chat-5')).toContainText('A better name');
  await expect(rowOf(page, 'chat-5').getByRole('link')).toBeFocused();

  await rowOf(page, 'chat-6').click({ modifiers: ['ControlOrMeta'] });
  await rowOf(page, 'chat-8').click({ modifiers: ['Shift'] });
  await expect(page.getByRole('status').filter({ hasText: '3 chosen' })).toBeVisible();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  for (const id of ['chat-6', 'chat-7', 'chat-8']) await expect(rowOf(page, id)).toHaveCount(0);
  const undo = page.getByRole('button', { name: 'Undo' });
  await expect(undo).toBeVisible();
  const [said, box] = await Promise.all([undo, page.locator('main').getByLabel('Message', { exact: true })].map(part => part.boundingBox()));
  expect(said.y).toBeGreaterThan(box.y + box.height);
  await undo.click();
  for (const id of ['chat-6', 'chat-7', 'chat-8']) await expect(rowOf(page, id)).toBeVisible();
  await page.reload();
  await openList(page);
  await expect(rowOf(page, 'chat-5')).toContainText('A better name');
  for (const id of ['chat-6', 'chat-7', 'chat-8']) await expect(rowOf(page, id)).toBeVisible();
  answerDeletion();
  await change('chat-5', 'Chat 5');
});

test('a deleted chat leaves the person in the box of a new one, on a phone in the list, and one key brings it back', async ({ page }) => {
  const row = list(page).locator('[data-chat="chat-5"]');
  await open(page);
  await row.getByRole('link').click();
  await expect(page).toHaveURL(/chat-5/);
  await page.locator('main h1 button').press('Enter');
  await page.getByRole('textbox', { name: 'Name of the chat' }).fill('Chat 5, renamed');
  await page.keyboard.press('Enter');
  await expect(page.locator('main h1').getByRole('button', { name: 'Chat 5, renamed' })).toBeFocused();
  await openList(page);
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete' }).press('Enter');
  await expect(row).toHaveCount(0);
  if (isWide(page)) await expect(page.locator('main').getByLabel('Message', { exact: true })).toBeFocused();
  await expect(rows(page).first()).toBeVisible();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(row).toBeVisible();
  // The row is back at once, the chat on the server a moment later.
  await expect(() => change('chat-5', 'Chat 5')).toPass();
});

test('the search finds a chat far below, and the arrows open it', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Search chats' }).click();
  await expect(page.getByRole('searchbox')).toBeFocused();
  await page.keyboard.type('chat 987');
  const found = list(page).getByRole('status').filter({ hasNotText: 'Elsewhere in FLUJO' });
  await expect(found).toHaveText(/^20 of [\d,]+ chats$/);
  await page.keyboard.type('6');
  await expect(found).toHaveText(/^1 of [\d,]+ chats$/);
  await page.keyboard.press('Backspace');
  await expect(found).toHaveText(/^20 of [\d,]+ chats$/);
  await page.keyboard.type('6');
  await expect(rows(page)).toHaveCount(1);
  await expect(rowOf(page, 'chat-9876')).toBeVisible();
  await rowOf(page, 'chat-9876').getByRole('link').focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/conversation=chat-9876/);
});

test('a search begins with its first chat, and afterwards the list stands where it stood', async ({ page }) => {
  await open(page);
  const place = () => scroller(page).evaluate(node => node.scrollTop);
  await scroller(page).evaluate(node => { node.scrollTop = 1_500; });
  await expect(rowOf(page, 'chat-0')).toHaveCount(0);
  await page.getByRole('button', { name: 'Search chats' }).click();
  await expect(page.getByRole('searchbox')).toBeFocused();
  const before = await place();
  expect(before).toBeGreaterThan(1_000);
  await page.keyboard.type('chat 98');
  await expect(rowOf(page, 'chat-98')).toBeInViewport();
  expect(await place()).toBe(0);
  await page.keyboard.press('Escape');
  await expect(rowOf(page, 'chat-0')).toHaveCount(0);
  await expect.poll(place).toBe(before);
});

test('what did not work is seen wherever the list stands, and no chat moves for it', async ({ page }) => {
  await open(page);
  await page.route('**/v1/chat/conversations/marks*', route => route.fulfill({ status: 403, json: { error: 'No' } }));
  await scroller(page).evaluate(node => { node.scrollTop = 1_500; });
  await expect(rowOf(page, 'chat-0')).toHaveCount(0);
  // Whole in the middle of the list, so that the click has nothing to scroll.
  const row = rowOf(page, await scroller(page).evaluate(node => {
    const { top, height } = node.getBoundingClientRect();
    return [...node.querySelectorAll('[data-chat]')].find(each => each.getBoundingClientRect().top > top + height / 2).dataset.chat;
  }));
  await expect(row).toBeInViewport({ ratio: 1 });
  const before = await row.boundingBox();
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Star' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'This change was not saved' })).toBeInViewport({ ratio: 1 });
  expect(await row.boundingBox()).toEqual(before);
});

test('a day is typed into the filter with the keys', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'More for the chat list' }).click();
  await page.getByRole('menuitem', { name: 'Filter and group…' }).click();
  const field = page.getByLabel('From');
  const day = new Date(Date.now() - 10 * 24 * 60 * MINUTE).toISOString().slice(0, 10);
  const [year, month, date] = day.split('-');
  await field.pressSequentially(`${month}${date}${year}`);
  await expect(field).toHaveValue(day);
  await page.keyboard.press('Escape');
  // One chat every half hour since that day began, apart from the few that the checks before this one deleted.
  const written = Math.floor((Date.now() - new Date(`${day}T00:00`)) / (30 * MINUTE));
  const found = async () => Number.parseInt((await list(page).getByRole('status').textContent()).split(' · ').at(-1), 10);
  await expect.poll(async () => Math.abs(written - await found())).toBeLessThan(10);
});

const headingOf = (page, name) => list(page).getByRole('heading', { name }).getByRole('button');

test('every heading says how many chats stand below it, closes and opens at once, and stays closed after a reload', async ({ page }) => {
  await open(page);
  const numbers = () => list(page).locator('h3 button').evaluateAll(buttons => buttons.map(button => Number(button.textContent.split('· ')[1].replace(',', ''))));
  await page.getByRole('button', { name: 'Filter and group' }).click();
  await expect(page.getByRole('button', { name: 'Close all' })).toBeVisible();
  const closing = await workWithoutBreak(page, async () => {
    [...document.querySelectorAll('[role="dialog"] button')].find(button => button.textContent === 'Close all').click();
    await new Promise(resolve => { requestAnimationFrame(() => setTimeout(resolve, 0)); });
  });
  test.info().annotations.push({ type: 'pauses', description: `closing all: longest ${closing.slice(0, 3).join(', ')} ms` });
  expect(closing[0]).toBeLessThanOrEqual(50);
  await page.keyboard.press('Escape');
  await expect(rowOf(page, 'chat-0')).toHaveCount(0);
  await expect(rowOf(page, 'waiting')).toBeVisible();
  const total = (await environment.request('/v1/chat/conversations/list?limit=1')).total;
  await expect.poll(async () => (await numbers()).reduce((sum, count) => sum + count, 0)).toBe(total - 1);

  await page.reload();
  await openList(page);
  await expect(rowOf(page, 'waiting')).toBeVisible();
  await expect(rowOf(page, 'chat-0')).toHaveCount(0);
  await headingOf(page, 'Yesterday').click();
  await expect(rows(page).nth(5)).toBeVisible();
  await expect(headingOf(page, 'Yesterday')).toHaveAttribute('aria-expanded', 'true');
});

test('Stop and the star of a row come and go without moving anything', async ({ page }) => {
  test.skip(!isWide(page), 'A finger does not rest over a list.');
  await open(page);
  const row = rowOf(page, 'chat-4');
  const places = () => list(page).evaluate(node => [...node.querySelectorAll('[data-part="title"], [data-chat], h3')]
    .map(part => { const { x, y, width, height } = part.getBoundingClientRect(); return [x, y, width, height]; }));
  const before = await places();
  await row.hover();
  await expect(row.getByRole('button', { name: 'Star Chat 4' })).toBeVisible();
  expect(await places()).toEqual(before);
  await row.getByRole('button', { name: 'Star Chat 4' }).click();
  await expect(row.getByRole('button', { name: 'Unstar Chat 4' })).toBeVisible();
  expect(await places()).toEqual(before);
  await row.getByRole('button', { name: 'Unstar Chat 4' }).click();
  await expect(row.getByRole('button', { name: 'Star Chat 4' })).toBeVisible();
});

test('the filter stays after a reload, and a link opens a chat it hides and shows its row', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Filter and group' }).click();
  await page.getByRole('button', { name: '7 days' }).click();
  await page.keyboard.press('Escape');
  const line = list(page).getByText(/^7 days · \d+ of [\d,]+ chats$/);
  await expect(line).toBeVisible();
  await page.goto(`${environment.baseURL}/chat?conversation=chat-900`);
  await openList(page);
  await expect(line).toBeVisible();
  await expect(list(page).locator('[data-chat="chat-900"]')).toBeInViewport();
  await expect(rowOf(page, 'chat-0')).toBeVisible();
  await list(page).getByRole('button', { name: 'Show all chats' }).click();
  await expect(line).toHaveCount(0);
});

test('all of the filter can be reached in a low window, also when its choices arrive late', async ({ page }) => {
  const height = 600;
  await page.setViewportSize({ width: page.viewportSize().width, height });
  const { promise: arrived, resolve: arrive } = Promise.withResolvers();
  await page.route('**/v1/chat/conversations/filters*', async route => {
    await arrived;
    const two = name => [1, 2].map(number => ({ value: `${name}-${number}`, name: `${name} ${number}` }));
    await route.fulfill({ json: { agent: two('Agent'), ai: two('AI'), folder: two('Folder'), machine: two('Computer') } });
  });
  await open(page);
  await page.getByRole('button', { name: 'More for the chat list' }).click();
  await page.getByRole('menuitem', { name: 'Filter and group…' }).click();
  const filter = page.getByRole('dialog', { name: 'Filter and group' });
  await expect(filter.getByLabel('To', { exact: true })).toBeVisible();
  arrive();
  await expect(filter.getByLabel('Agent')).toBeVisible();
  await filter.getByLabel('To', { exact: true }).click();
  const { y, height: size } = await filter.boundingBox();
  expect(y + size).toBeLessThanOrEqual(height);
});

test('the column is as wide as it was made, also after a reload', async ({ page }) => {
  test.skip(!isWide(page), 'There the column lies over the page.');
  await open(page);
  const edge = page.getByRole('separator', { name: 'Width of the column' });
  const width = async () => Math.round((await edge.locator('xpath=..').boundingBox()).width);
  expect(await width()).toBe(264);
  const { x, y, width: grip } = await edge.boundingBox();
  await page.mouse.move(x + grip / 2, y + 300);
  await page.mouse.down();
  await page.mouse.move(x + grip / 2 + 60, y + 320, { steps: 5 });
  await page.mouse.move(x + grip / 2 + 120, y + 320, { steps: 5 });
  await page.mouse.up();
  expect(await width()).toBe(384);
  await page.reload();
  await expect(rows(page).first()).toBeVisible();
  expect(await width()).toBe(384);
  await page.getByRole('button', { name: 'Make the column narrow' }).click();
  await expect(rows(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Make the column wide' })).toBeFocused();
  for (let stop = 0; stop < 3; stop += 1) await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Agents' })).toBeFocused();
  await expect(page.getByRole('tooltip', { name: 'Agents' })).toBeVisible();
  await page.getByRole('button', { name: 'Make the column wide' }).click();
  await expect(rows(page).first()).toBeVisible();
});

for (const locale of ['en', 'es', 'de', 'fr', 'it', 'pt', 'zh']) {
  test(`every word of the column fits, also at 200 % (${locale})`, async ({ page }) => {
    await page.addInitScript(value => window.localStorage.setItem('flujo.locale', value), locale);
    const { width, height } = page.viewportSize();
    for (const zoom of [1, 2]) {
      await page.setViewportSize({ width: Math.max(320, width / zoom), height: height / zoom });
      await page.goto(`${environment.baseURL}/chat`);
      if (!isWide(page)) await page.locator('[data-menu-button]:visible').click();
      await expect(rowOf(page, 'waiting')).toBeVisible();
      const cut = await page.evaluate(() => {
        const column = document.querySelector('[role="dialog"], [role="separator"]')?.closest('[role="dialog"]')
          ?? document.querySelector('[role="separator"]').parentElement;
        const box = column.getBoundingClientRect();
        const mayEnd = '[data-part="title"], [data-part="second"], .sr-only, h2';
        return [...column.querySelectorAll('a, button, span, h3, li')].filter(element => {
          if (element.closest(mayEnd) || !element.getClientRects().length) return false;
          const { left, right } = element.getBoundingClientRect();
          return element.scrollWidth > element.clientWidth + 1 && getComputedStyle(element).display !== 'inline'
            || left < box.left - 1 || right > box.right + 1;
        }).map(element => element.outerHTML.slice(0, 200));
      });
      expect(cut).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    }
  });
}
