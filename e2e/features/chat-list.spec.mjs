import { promises as fs } from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { createFeatureBrowserEnvironment } from '../../scripts/feature-surface-acceptance/browser-environment.mjs';
import { CONVERSATION_SUMMARY_VERSION } from '../../src/shared/types/conversationSummary';
import { workWithoutBreak } from './workWithoutBreak.mjs';

const CHATS = 10_000;
const MINUTE = 60_000;
let environment;

/** The chats, and the list FLUJO has saved of them, so that it does not have to read every chat first. */
async function writeChats(dataDir) {
  const db = path.join(dataDir, 'workspaces', 'default-workspace', 'db');
  const folder = path.join(db, 'conversations');
  await fs.mkdir(folder, { recursive: true });
  const now = Date.now();
  const saved = {};
  const write = async (id, title, at, more = {}) => {
    const facts = { title, flowId: 'agent', status: 'completed', createdAt: at, updatedAt: at, lastUserMessageAt: at };
    const file = path.join(folder, `${id}.json`);
    await fs.writeFile(file, JSON.stringify({ conversationId: id, messages: [], ...facts, ...more }));
    const { mtimeMs, size } = await fs.stat(file);
    if (!more.status) saved[id] = { summary: { id, ...facts, ...more }, file: { mtimeMs, size } };
  };
  await write('waiting', 'Publish the release notes of version 3.52 on every page', now - MINUTE, {
    status: 'awaiting_tool_approval',
    pendingToolCalls: [{ id: 'call-1', type: 'function', function: { name: 'publish_page', arguments: '{}' } }],
  });
  for (const name of ['Reader', 'Writer', 'Tester']) {
    await write(`helper-${name}`, name, now - 30 * MINUTE * 61, { parentConversationId: 'chat-60', rootConversationId: 'chat-60' });
  }
  for (let start = 0; start < CHATS; start += 500) {
    await Promise.all(Array.from({ length: 500 }, (_, index) => {
      const number = start + index;
      return write(`chat-${number}`, `Chat ${number}`, now - 30 * MINUTE * (number + 1));
    }));
  }
  await fs.writeFile(path.join(db, 'conversation-index.json'),
    JSON.stringify({ summaryVersion: CONVERSATION_SUMMARY_VERSION, chats: saved }));
}

test.beforeAll(async () => {
  test.setTimeout(10 * MINUTE);
  environment = await createFeatureBrowserEnvironment({
    applicationRoot: process.env.FEATURE_BROWSER_APP_DIR, seed: writeChats,
  });
  await expect.poll(async () => (await environment.request('/v1/chat/conversations/list?limit=1')).total,
    { timeout: 5 * MINUTE }).toBe(CHATS + 1);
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
}

async function open(page) {
  await page.goto(`${environment.baseURL}/chat/new`);
  await openList(page);
  await expect(rowOf(page, 'waiting')).toBeVisible();
  await expect(rowOf(page, 'chat-0')).toBeVisible();
}

const scroller = page => list(page).locator('xpath=..');

test('10,000 chats scroll without a stutter and without an empty place', async ({ page }) => {
  await open(page);
  await scroller(page).hover();
  await page.evaluate(() => {
    window.nextPicture = () => new Promise(resolve => { requestAnimationFrame(resolve); });
    window.box = document.querySelector('section section').parentElement.closest('section').parentElement;
    window.emptyPictures = 0;
    const look = () => {
      const { left, top, width, height } = window.box.getBoundingClientRect();
      const isEmpty = [0.1, 0.5, 0.9].some(part =>
        !document.elementsFromPoint(left + width / 2, top + height * part).some(element => element.closest('section section')));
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
    await expect(page.getByRole('heading', { name: 'Pinned' })).toHaveCount(0);
    await page.mouse.move(900, 400);
    await expect(page.getByRole('heading', { name: 'Pinned' })).toBeVisible();
    await expect(page.locator('section section', { hasText: 'Pinned' }).locator('[data-chat]')).toHaveCount(2);
  } finally {
    await pin(null);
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
  await page.goto(`${environment.baseURL}/chat/new`);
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
  await page.getByRole('button', { name: 'Undo' }).click();
  for (const id of ['chat-6', 'chat-7', 'chat-8']) await expect(rowOf(page, id)).toBeVisible();
  await page.reload();
  await openList(page);
  await expect(rowOf(page, 'chat-5')).toContainText('A better name');
  for (const id of ['chat-6', 'chat-7', 'chat-8']) await expect(rowOf(page, id)).toBeVisible();
  answerDeletion();
  await change('chat-5', 'Chat 5');
});

test('the search finds a chat far below, and the arrows open it', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Search chats' }).click();
  await page.keyboard.type('chat 987');
  const found = list(page).getByRole('status');
  await expect(found).toHaveText('20 chats');
  await page.keyboard.type('6');
  await expect(found).toHaveText('1 chat');
  await page.keyboard.press('Backspace');
  await expect(found).toHaveText('20 chats');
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
  await scroller(page).evaluate(node => { node.scrollTop = 1_000; });
  await expect(rowOf(page, 'chat-0')).toHaveCount(0);
  // Whole in the middle of the list, so that the click has nothing to scroll.
  const row = rowOf(page, await scroller(page).evaluate(node => {
    const { top, height } = node.getBoundingClientRect();
    return [...node.querySelectorAll('[data-chat]')].find(each => each.getBoundingClientRect().top > top + height / 2).dataset.chat;
  }));
  await expect(row).toBeInViewport({ ratio: 1 });
  const before = await row.boundingBox();
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Pin' }).click();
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
  await expect.poll(async () => Math.abs(written - Number.parseInt(await list(page).getByRole('status').textContent(), 10))).toBeLessThan(10);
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
      await page.goto(`${environment.baseURL}/chat/new`);
      if (!isWide(page)) await page.locator('header button').first().click();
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
