import { test, expect } from '@playwright/test';
import { openFlujoWithViews } from '../support/flujoWithViews.mjs';
import { liesAboveAll } from '../support/liesAboveAll.mjs';

let flujo;

test.beforeAll(async () => {
  test.setTimeout(5 * 60_000);
  flujo = await openFlujoWithViews();
  await flujo.chatSays('first', 'Please show Alpha');
  await flujo.chatSays('first', 'Please show Beta');
  await flujo.chatSays('second', 'Just say hello');
  await flujo.request('/v1/chat/conversations/second', { title: 'About the garden' }, undefined, 'PATCH');
});
test.afterAll(() => flujo?.close());

const isPhone = page => page.viewportSize().width < 600;
/** The page of an app inside its two frames: the one that can be seen in this part of the window. */
const appIn = part => part.locator('section:not([data-away]) > [data-view] iframe').contentFrame().locator('iframe').contentFrame();
const appOf = view => view.locator('iframe').contentFrame().locator('iframe').contentFrame();
const talk = page => page.getByTestId('talk-scroller');
const messageBox = page => page.getByRole('textbox', { name: 'Message' });
const openChat = async (page, id) => {
  await page.goto(`${flujo.baseURL}/chat?conversation=${id}`);
  await expect(messageBox(page)).toBeVisible();
};
/** Opens the view of a card, and waits until it shows something: until then the card still grows. */
const openCard = async (page, number) => {
  await page.getByRole('button', { name: 'Open', exact: true }).nth(number).click();
  await expect(appIn(talk(page)).getByText('Shows: ')).toBeVisible();
};
const inMenu = (page, entry) => page.getByRole('menu').locator('[role^="menuitem"]', { has: page.getByText(entry, { exact: true }) });
/** Chooses in the menu of the view that can be seen. */
const choose = async (page, entry) => {
  await page.locator('[data-side], section', { has: page.locator('[data-view]') })
    .getByRole('button', { name: /^More for / }).filter({ visible: true }).first().click();
  await inMenu(page, entry).click();
  await expect(page.getByRole('menu')).toHaveCount(0);
};
const shot = (page, name) => process.env.VIEW_PICTURES
  && page.screenshot({ path: `${process.env.VIEW_PICTURES}/${test.info().project.name}-${name}.png`, animations: 'disabled' });
const side = (page, name) => page.locator(`[data-side="${name}"][data-open]`);
/** Somebody works in the page of the app, and sees later that it is still the same page. */
const workIn = async page => {
  const app = appIn(page);
  await app.getByRole('button', { name: 'Clicked 0 times' }).click();
  await app.getByLabel('Words').fill('milk and bread');
};
const goesOn = async part => {
  const app = appIn(part);
  await expect(app.getByRole('button', { name: 'Clicked 1 times' })).toBeVisible();
  await expect(app.getByLabel('Words')).toHaveValue('milk and bread');
};
/** It was put elsewhere. Safari cannot move a page alive, so there the app begins again with what it showed. */
const wasMoved = async part => {
  if (test.info().project.name !== 'webkit') return goesOn(part);
  const app = appIn(part);
  await expect(app.getByRole('button', { name: 'Clicked 0 times' })).toBeVisible();
  await expect(app.getByText('Shows: Alpha')).toBeVisible();
  return workIn(part);
};
const pull = async (page, from, x, y) => {
  const { x: left, y: top, width, height } = await from.boundingBox();
  await page.mouse.move(left + width / 2, top + height / 2);
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 12 });
};

test('a view goes on with its clicks and its words wherever the person puts it', async ({ page }) => {
  test.skip(isPhone(page), 'A phone shows one at a time.');
  await openChat(page, 'first');
  await openCard(page, 0);
  const app = appIn(page);
  await expect(app.getByText('Shows: Alpha')).toBeVisible();
  await workIn(page);
  await shot(page, 'talk');
  for (const [entry, name] of [['On the right', 'right'], ['Above the chat', 'top'], ['On the left', 'left'], ['Below the chat', 'bottom']]) {
    await choose(page, entry);
    await expect(side(page, name)).toBeVisible();
    await wasMoved(page);
    await expect(app.getByText('Place: pip')).toBeVisible();
    await shot(page, name);
  }
  await choose(page, 'Full screen');
  await expect(app.getByText('Place: fullscreen')).toBeVisible();
  await expect.poll(() => liesAboveAll(page.locator('[data-fullscreen]'))).toBe(true);
  await shot(page, 'large');
  await page.getByRole('button', { name: 'Exit full screen' }).click();
  await goesOn(page);
  await choose(page, 'In a window');
  await wasMoved(page);
  await expect(app.getByText('Place: pip')).toBeVisible();
  await shot(page, 'window');
  await page.getByRole('link', { name: 'Help' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Help' })).toBeVisible();
  await goesOn(page);
  await shot(page, 'window-on-another-page');
});

test('windows are pulled over each other, and the one somebody works in comes to the front', async ({ page }) => {
  test.skip(isPhone(page), 'A phone shows one at a time.');
  await openChat(page, 'first');
  for (const number of [1, 2]) {
    await openCard(page, 0);
    await choose(page, 'In a window');
    await expect(page.getByText('Shown in a window')).toHaveCount(number);
  }
  const [first, second] = [1, 2].map(number => page.getByRole('region', { name: `Boards ${number}` }));
  const rank = part => part.evaluate(element => Number(getComputedStyle(element).zIndex));
  await expect.poll(async () => await rank(second) > await rank(first)).toBe(true);

  const before = await first.boundingBox();
  await pull(page, first.getByText('Boards 1'), before.x - 260, before.y + 120);
  await page.mouse.up();
  await expect.poll(async () => (await first.boundingBox()).x).toBeLessThan(before.x - 300);
  await expect.poll(async () => await rank(first) > await rank(second)).toBe(true);
  await shot(page, 'windows');

  const corner = second.getByRole('button', { name: 'Size of the window Boards 2' });
  const old = await second.boundingBox();
  await pull(page, corner, old.x + old.width - 80, old.y + old.height - 90);
  await page.mouse.up();
  await expect.poll(async () => Math.round((await second.boundingBox()).width)).toBeLessThan(old.width - 60);

  await appOf(first).getByLabel('Words').click();
  await expect.poll(async () => await rank(first) > await rank(second)).toBe(true);
  await appOf(second).getByLabel('Words').click();
  await expect.poll(async () => await rank(second) > await rank(first)).toBe(true);
  await second.getByRole('button', { name: 'Fold away' }).click();
  await expect.poll(async () => (await second.boundingBox()).height).toBeLessThan(60);
  await shot(page, 'window-folded');
});

/** Whatever somebody points at inside the message box belongs to the box itself. */
const isBoxFree = page => page.locator('[data-tour="chat-input"]').evaluate(box => {
  const { top, left, right, bottom, width, height } = box.getBoundingClientRect();
  const points = [0.03, 0.25, 0.5, 0.75, 0.97].flatMap(x => [0.15, 0.5, 0.85].map(y => document.elementFromPoint(left + width * x, top + height * y)));
  return top >= 0 && left >= 0 && Math.floor(right) <= innerWidth && Math.floor(bottom) <= innerHeight
    && width > 250 && points.every(element => box.contains(element));
});
const SIZES = [[1920, 1080], [1280, 720], [1024, 768], [900, 600], [768, 1024], [640, 700]];

test('no window covers the message box, however small the browser gets, unless somebody pulls it there', async ({ page }) => {
  test.skip(isPhone(page), 'A phone has no windows.');
  await page.setViewportSize({ width: 1920, height: 1080 });
  await openChat(page, 'first');
  for (const number of [1, 2]) {
    await openCard(page, 0);
    await choose(page, 'In a window');
    await expect(page.getByText('Shown in a window')).toHaveCount(number);
  }
  const grow = page.getByRole('button', { name: 'Size of the window Boards 1' });
  const { x, y } = await grow.boundingBox();
  await pull(page, grow, x, 1080 - 190);
  await page.mouse.up();
  await expect.poll(async () => (await grow.boundingBox()).y).toBeGreaterThan(y + 100);
  await page.mouse.move(1, 1);
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => isBoxFree(page), { message: `windows, ${width} x ${height}` }).toBe(true);
    await shot(page, `box-windows-${width}`);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await pull(page, page.getByRole('region', { name: 'Boards 1' }).getByText('Boards 1'), 700, 600);
  await page.mouse.up();
  await expect.poll(() => isBoxFree(page)).toBe(false);
});

test('no view beside the chat covers the message box, however large the window is', async ({ page }) => {
  const phone = isPhone(page);
  await openChat(page, 'first');
  await openCard(page, 0);
  const sizes = phone ? [[390, 844], [360, 640], [320, 568]] : SIZES;
  for (const place of phone ? ['Beside the chat'] : ['On the right', 'Below the chat', 'On the left', 'Above the chat']) {
    await choose(page, place);
    if (phone) await page.getByRole('button', { name: 'Back', exact: true }).click();
    for (const isFolded of phone ? [false] : [false, true]) {
      if (isFolded) await page.getByRole('button', { name: 'Fold away' }).click();
      await page.mouse.move(1, 1);
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        await expect.poll(() => isBoxFree(page), { message: `${place}, ${isFolded ? 'folded' : 'open'}, ${width} x ${height}` }).toBe(true);
        if (isFolded || phone) await shot(page, `box-${place.toLowerCase().replaceAll(' ', '-')}-${width}`);
      }
      await page.setViewportSize({ width: sizes[phone ? 0 : 1][0], height: sizes[phone ? 0 : 1][1] });
      if (isFolded) await page.getByRole('button', { name: 'Open again' }).click();
    }
  }
});

/** How the talk and the views on one side of it share their room, along the line on which the edge between them moves. */
const sharedRoom = (page, name) => side(page, name).evaluate((view, isUpright) => {
  const around = view.parentElement;
  const middle = [...around.children].find(part => part.querySelector('[data-testid="talk-scroller"]'));
  const [all, talk, views] = [around, middle, view].map(part => part.getBoundingClientRect()).map(({ left, right, top, bottom }) => isUpright ? [left, right] : [top, bottom]);
  const length = ([from, to]) => Math.round(to - from);
  return { between: Math.round(Math.max(views[0] - talk[1], talk[0] - views[1])), free: length(all) - length(talk) - length(views), talk: length(talk), views: length(views) };
}, ['left', 'right'].includes(name));

test('views and the talk share the room exactly, and the edge between them moves with the mouse', async ({ page }) => {
  test.skip(isPhone(page), 'There a view has the whole screen.');
  await openChat(page, 'first');
  await openCard(page, 0);
  for (const [entry, name, x, y, least] of [
    ['On the right', 'right', -1, 0, 420], ['On the left', 'left', 1, 0, 420], ['Above the chat', 'top', 0, 1, 280], ['Below the chat', 'bottom', 0, -1, 280],
  ]) {
    await choose(page, entry);
    await expect(side(page, name)).toBeVisible();
    const room = () => sharedRoom(page, name);
    const pullEdge = async by => {
      const edge = side(page, name).getByRole('separator');
      const box = await edge.boundingBox();
      await pull(page, edge, box.x + box.width / 2 + x * by, box.y + box.height / 2 + y * by);
      await page.mouse.up();
      await page.mouse.move(1, 1);
    };
    const before = await room();
    expect(before, name).toMatchObject({ between: 0, free: 0 });
    await pullEdge(-40);
    await expect.poll(room, name).toEqual({ between: 0, free: 0, talk: before.talk + 40, views: before.views - 40 });
    await pullEdge(900);
    await expect.poll(room, name).toEqual({ between: 0, free: 0, talk: least, views: before.talk + before.views - least });
    await page.setViewportSize({ width: 1024, height: 660 });
    await expect.poll(room, name).toMatchObject({ between: 0, free: 0, talk: least });
    await page.setViewportSize({ width: 1280, height: 720 });
  }
});

test('the button of the menu stays free in a small or low window, wherever a view stands', async ({ page }) => {
  test.skip(isPhone(page), 'There a view is a row at the bottom.');
  const places = page.getByRole('navigation', { name: 'Pages', exact: true });
  const isMenuFree = async () => {
    for (const [width, height] of [[900, 600], [640, 700], [720, 450], [844, 390], [640, 360]]) {
      await page.setViewportSize({ width, height });
      await page.getByRole('button', { name: /^Open the menu/ }).click();
      await expect(places).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(places).toHaveCount(0);
    }
    await page.setViewportSize({ width: 1280, height: 720 });
  };
  await openChat(page, 'first');
  await openCard(page, 0);
  for (const place of ['On the left', 'Above the chat', 'In a window']) {
    await choose(page, place);
    await isMenuFree();
  }
  for (const path of ['/settings', '/world']) {
    await page.goto(`${flujo.baseURL}${path}`);
    await expect(appOf(page.getByRole('region', { name: 'Boards' })).getByText('Shows: Alpha')).toBeVisible();
    await isMenuFree();
  }
});

test('tabs are pulled to another side and edges are pulled, across the page of an app too', async ({ page }) => {
  test.skip(isPhone(page), 'A phone shows one at a time.');
  await openChat(page, 'first');
  await openCard(page, 0);
  await choose(page, 'On the right');
  await workIn(side(page, 'right'));
  await openCard(page, 0);
  await expect(appIn(talk(page)).getByText('Shows: Beta')).toBeVisible();
  await page.getByRole('button', { name: 'Beside the chat' }).click();
  await expect(page.getByRole('tab')).toHaveCount(2);
  await shot(page, 'tabs');
  await page.getByRole('button', { name: 'Side by side' }).click();
  await shot(page, 'side-by-side');
  await page.getByRole('button', { name: 'Side by side' }).click();

  const box = await side(page, 'right').boundingBox();
  await pull(page, page.getByRole('tab').first(), box.x + 200, box.y + box.height - 60);
  await expect(page.getByText('Below the chat', { exact: true })).toBeVisible();
  await shot(page, 'pulling');
  await page.mouse.up();
  await expect(side(page, 'bottom')).toBeVisible();
  await expect(side(page, 'right')).toBeVisible();
  await wasMoved(side(page, 'bottom'));
  await shot(page, 'two-sides');

  const before = (await side(page, 'bottom').boundingBox()).height;
  const edge = side(page, 'bottom').getByRole('separator');
  const { x, y } = await edge.boundingBox();
  await pull(page, edge, x + 500, y + 60);
  await page.mouse.up();
  await expect.poll(async () => Math.round((await side(page, 'bottom').boundingBox()).height)).toBeLessThan(before - 40);

  await page.reload();
  await expect(side(page, 'bottom')).toBeVisible();
  await expect(appIn(side(page, 'bottom')).getByText('Shows: ')).toBeVisible();
  expect((await side(page, 'bottom').boundingBox()).height).toBeLessThan(before - 40);
});

test('a closed view leaves nothing behind: no page, no listener and no work in its app', async ({ page }) => {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const heard = new Set();
    window.listeners = () => heard.size;
    const [add, remove] = [window.addEventListener.bind(window), window.removeEventListener.bind(window)];
    window.addEventListener = (type, listener, ...more) => { if (type === 'message') heard.add(listener); add(type, listener, ...more); };
    window.removeEventListener = (type, listener, ...more) => { if (type === 'message') heard.delete(listener); remove(type, listener, ...more); };
  });
  const running = () => [...flujo.app.lives.values()].length;
  await openChat(page, 'first');
  const before = { listeners: await page.evaluate(() => window.listeners()), running: running() };
  for (const number of [0, 1]) {
    await openCard(page, 0);
    await choose(page, isPhone(page) ? 'Beside the chat' : ['On the right', 'In a window'][number]);
    await expect.poll(running).toBe(before.running + number + 1);
    if (isPhone(page)) await page.getByRole('button', { name: 'Back', exact: true }).click();
  }
  expect(await page.evaluate(() => window.listeners())).toBeGreaterThan(before.listeners);
  if (isPhone(page)) await page.getByRole('button', { name: '2 views open' }).click();
  if (isPhone(page)) await choose(page, 'Close');
  else await page.getByRole('region', { name: 'Boards' }).getByRole('button', { name: 'Close Boards' }).click();
  await expect(page.locator('iframe')).toHaveCount(1);
  await choose(page, 'Close');
  await expect(page.locator('iframe')).toHaveCount(0);
  await expect.poll(running).toBe(before.running);
  expect(await page.evaluate(() => window.listeners())).toBe(before.listeners);
  await expect(page.locator('[data-view]')).toHaveCount(0);
});

test('another chat has its own views, and the ones of the first chat go on meanwhile', async ({ page }) => {
  test.skip(isPhone(page), 'The list of the chats is another page there.');
  await openChat(page, 'first');
  await openCard(page, 0);
  await choose(page, 'On the right');
  await workIn(page);
  await page.locator('[data-chat="second"] a').click();
  await expect(page.getByText('Just say hello')).toBeVisible();
  await expect(page.getByRole('tab')).toHaveCount(0);
  await page.locator('[data-chat="first"] a').click();
  await expect(side(page, 'right')).toBeVisible();
  await goesOn(page);
});

/** A tile of the dashboard by the name in its head. */
const tile = (page, name) => page.locator('[data-tile]', { has: page.getByRole('region', { name, exact: true }) });
const openFromColumn = async page => {
  if (isPhone(page)) await page.getByRole('button', { name: /^Open the menu/ }).click();
  await page.getByRole('navigation').getByRole('button', { name: 'Open a view', exact: true }).click();
  return page.getByRole('dialog', { name: 'Open a view' });
};
/** Nobody has to scroll sideways, and only the page itself scrolls. */
const fits = page => page.evaluate(() => {
  const isInside = element => element.closest('[data-view], [role="dialog"]') !== null;
  const scrolls = element => /auto|scroll/.test(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight + 1;
  return {
    sideways: document.documentElement.scrollWidth - innerWidth,
    scrollers: [...document.querySelectorAll('main, main *')].filter(element => !isInside(element) && scrolls(element)).length,
  };
});
const emptyDashboard = async () => {
  const { tiles } = await flujo.request('/api/dashboard');
  if (tiles.length) await flujo.request('/api/dashboard', { removed: tiles.map(({ id }) => id) }, undefined, 'PATCH');
};

test('a view goes on as a tile of the dashboard, every browser shows it, and another chat gets it with what it says', async ({ page, browser }) => {
  test.skip(isPhone(page), 'A phone has no place beside the chat.');
  await emptyDashboard();
  await openChat(page, 'first');
  await openCard(page, 0);
  await expect(appIn(page).getByText('Shows: Alpha')).toBeVisible();
  await workIn(page);
  await choose(page, 'On the dashboard');
  await expect(page.getByText('Shown on the dashboard')).toBeVisible();
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
  await wasMoved(page);
  await page.getByRole('link', { name: 'Help' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Help' })).toBeVisible();
  await page.getByRole('link', { name: 'Dashboard' }).click();
  await wasMoved(page);

  await page.getByRole('button', { name: 'Open a view', exact: true }).last().click();
  await page.getByRole('dialog', { name: 'Open a view' }).getByRole('button', { name: /^Notes/ }).first().click();
  await expect(tile(page, 'Notes')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const [board, notes] = [tile(page, 'Boards'), tile(page, 'Notes')];
  const [left, right] = [await board.boundingBox(), await notes.boundingBox()];
  expect(right.x).toBeGreaterThan(left.x + left.width - 1);
  await pull(page, notes.getByText('Notes', { exact: true }).first(), left.x + 30, left.y + 120);
  await expect(board).toHaveAttribute('data-drop', 'before');
  await shot(page, 'dashboard-pulling');
  await page.mouse.up();
  await expect.poll(async () => (await board.boundingBox()).x).toBeGreaterThan(left.x + 100);
  await goesOn(board);
  const corner = board.getByRole('button', { name: 'Size of Boards' });
  const old = await board.boundingBox();
  await pull(page, corner, old.x + old.width - 20, old.y + old.height + 190);
  await page.mouse.up();
  await expect.poll(async () => (await board.boundingBox()).height).toBeGreaterThan(old.height + 150);
  await goesOn(board);

  const elsewhere = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  try {
    const other = await elsewhere.newPage();
    await other.goto(`${flujo.baseURL}/dashboard`);
    await expect(appIn(tile(other, 'Boards')).getByText('Shows: Alpha')).toBeVisible();
    await expect.poll(async () => (await tile(other, 'Boards').boundingBox()).x).toBeGreaterThan(left.x + 100);
    await other.getByRole('button', { name: 'Close Notes' }).click();
    await expect(tile(page, 'Notes')).toHaveCount(0);
  } finally {
    await elsewhere.close();
  }
  await goesOn(board);

  await board.getByRole('button', { name: 'More for Boards' }).click();
  await inMenu(page, 'Give it to another chat…').click();
  await page.getByRole('dialog').getByRole('button', { name: /^About the garden/ }).click();
  await expect(page).toHaveURL(/conversation=second/);
  await page.getByRole('link', { name: 'Dashboard' }).click();
  await wasMoved(board);
  await appIn(board).getByRole('button', { name: 'Tell it with the next message' }).click();
  await appIn(board).getByRole('button', { name: 'Say it in the chat' }).click();
  await expect.poll(() => flujo.lastAsked()).toContain('Board says: milk and bread');
  expect(flujo.lastAsked()).toContain('Board knows: milk and bread');
  expect(flujo.lastAsked()).toContain('Just say hello');
  expect(flujo.lastAsked()).not.toContain('Please show Alpha');
});

test('every page opens a view from the left column', async ({ page }) => {
  await emptyDashboard();
  for (const path of ['/docs', '/flows', '/chat?conversation=first', '/dashboard']) {
    await page.goto(`${flujo.baseURL}${path}`);
    const chooser = await openFromColumn(page);
    await expect(chooser.getByText(/^\d+ views · \d+ apps?$/)).toBeVisible();
    if (path === '/docs') await shot(page, 'chooser');
    await chooser.getByRole('button', { name: /^Board/ }).first().click();
    await expect(appIn(page).getByText('Shows: everything')).toBeVisible();
    if (path === '/dashboard') await expect(page.locator('[data-tile]')).toHaveCount(1);
    else await choose(page, 'Close');
  }
});

for (const colorScheme of ['light', 'dark']) {
  test(`the dashboard uses the whole window, whatever its size (${colorScheme})`, async ({ page }, { project }) => {
    test.skip(project.name === '360px', 'The sizes are in the test itself.');
    await emptyDashboard();
    await flujo.request('/api/mcp/servers', { name: 'Plans', transport: 'streamable', serverUrl: flujo.app.url, disabled: false, enableMcpApps: true });
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    const sizes = [[1920, 1080], [1280, 720], [768, 1024], [390, 844]];
    const go = async () => {
      await page.goto(`${flujo.baseURL}/dashboard`);
      await expect(page.getByText(/^\d+ views · \d+ apps?$/)).toBeAttached();
      await page.mouse.move(1, 1);
    };
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await go();
      await expect(page.getByRole('heading', { name: 'Keep views of your apps here' })).toBeVisible();
      await shot(page, `dashboard-empty-${colorScheme}-${width}`);
      const [first, second] = await Promise.all(['Boards', 'Plans'].map(name => page.getByRole('region', { name, exact: true }).boundingBox()));
      if (width === 1920) expect(second.y, 'apps with few views stand side by side').toBe(first.y);
      else expect(second.y).toBeGreaterThan(first.y);
      expect(await fits(page), `empty, ${width}`).toEqual({ sideways: 0, scrollers: 0 });
    }
    const view = (name, tool, more) => ({
      id: `tile-${name}`, serverName: 'Boards', uri: `ui://boards/${name.toLowerCase()}`, name, number: 1, width: 2, height: 4,
      ...(tool ? { ask: { toolName: tool, args: tool === 'draw_chart' ? { weeks: 4 } : {} } } : {}), ...more,
    });
    await flujo.request('/api/mcp/servers/Plans', undefined, undefined, 'DELETE');
    await flujo.request('/api/dashboard', { added: [view('Board', 'show_board', { chatId: 'second' }), view('Chart', 'draw_chart'), view('Notes', undefined, { width: 4 })] }, undefined, 'PATCH');
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await go();
      await expect(appIn(tile(page, 'Board')).getByText('Shows: everything')).toBeVisible();
      await expect(tile(page, 'Board').getByRole('button', { name: 'Chat: About the garden' })).toHaveCount(width < 600 ? 0 : 1);
      await shot(page, `dashboard-${colorScheme}-${width}`);
      expect(await fits(page), `with tiles, ${width}`).toEqual({ sideways: 0, scrollers: 0 });
      const boxes = await page.locator('[data-tile]').evaluateAll(tiles => tiles.map(one => one.getBoundingClientRect()).map(({ left, right, top, bottom }) => ({ left, right, top, bottom })));
      const isApart = (one, other) => one.right <= other.left || other.right <= one.left || one.bottom <= other.top || other.bottom <= one.top;
      expect(boxes.every((one, at) => boxes.slice(at + 1).every(other => isApart(one, other)))).toBe(true);
    }
  });
}

test('on a phone a row leads to the views, which have the whole screen, and Back folds them', async ({ page }) => {
  test.skip(!isPhone(page), 'There is room beside the chat.');
  await openChat(page, 'first');
  await openCard(page, 0);
  await workIn(page);
  await shot(page, 'talk');
  await choose(page, 'Beside the chat');
  await goesOn(page);
  await expect(appIn(page).getByText('Place: fullscreen')).toBeVisible();
  await expect.poll(() => liesAboveAll(page.locator('[data-fullscreen]'))).toBe(true);
  await shot(page, 'whole-screen');
  await page.goBack();
  await expect(messageBox(page)).toBeVisible();
  await shot(page, 'row');
  await page.getByRole('button', { name: '1 view open' }).click();
  await goesOn(page);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByRole('button', { name: '1 view open' })).toBeVisible();
});
