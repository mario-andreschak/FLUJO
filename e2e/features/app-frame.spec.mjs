import { test, expect } from '@playwright/test';
import { connectionsEndOffline } from '../support/connectionsEndOffline.ts';
import { CHATS, MINUTE, openWithManyChats } from './manyChats.mjs';
import { workWithoutBreak } from './workWithoutBreak.ts';

const PLACES = [
  ['Agents', '/flows'], ['Automations', '/automation/triggers'], ['Apps', '/mcp'], ['AI models', '/models'],
  ['Machines', '/fleet'], ['Usage', '/statistics'], ['Settings', '/settings'], ['Help', '/docs'],
];
const PAGES_WITH_HEAD = [
  ...PLACES.map(([, path]) => path), '/phone', '/statistics/all', '/docs/api', '/personas', '/harness',
  '/automation/triggers?view=day', '/automation/triggers?view=map', '/executions',
];
const PAGES = ['/', ...PAGES_WITH_HEAD, '/chat', '/world', '/no-such-page'];
const WORKING = 50;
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
const isPhone = page => page.viewportSize().width < 600;
const rowOf = (page, id) => page.locator(`[data-chat="${id}"]`);
const places = page => page.getByRole('navigation', { name: 'Pages', exact: true });
const placeOf = (page, name) => page.getByRole('navigation').getByRole('link', { name, exact: true });
const menuButton = page => page.getByRole('button', { name: /^Open the menu/ });
const open = async (page, path) => {
  await page.goto(environment.baseURL + path);
  await expect(page.locator('main h1')).toBeVisible();
};
const openColumn = async page => {
  if (!isWide(page)) await menuButton(page).click();
  await expect(places(page)).toBeVisible();
};
/** The chats with helpers stand in the column, so it is open on their page in a narrow window too. */
const wayToThePages = (page, path) => isWide(page) || path === '/chain-chat' ? places(page) : menuButton(page);
const seen = page => page.evaluate(() => ({
  title: document.title,
  mains: document.querySelectorAll('main').length,
  headings: document.querySelectorAll('h1').length,
  tooWide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
}));

test('every page stands in the one frame, with one title and one main part, and none is wider than its window', async ({ page }) => {
  test.setTimeout(6 * MINUTE);
  const { width, height } = page.viewportSize();
  for (const zoom of [1, 2]) {
    await page.setViewportSize({ width: Math.max(320, width / zoom), height: height / zoom });
    for (const path of PAGES) {
      await open(page, path);
      await expect(wayToThePages(page, path), path).toBeVisible();
      await expect.poll(async () => ({ path, ...await seen(page) })).toEqual(
        { path, title: expect.stringMatching(path === '/' ? /^\(1\) FLUJO$/ : /^\(1\) .*FLUJO$/), mains: 1, headings: 1, tooWide: 0 },
      );
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await expect(wayToThePages(page, path), path).toBeInViewport({ ratio: 1 });
    }
  }
});

test('Start with room for all it shows, and a chat, are as high as their window, above the landscape too', async ({ page }) => {
  await open(page, '/');
  await expect(page.locator('html[data-living-scene="home"]')).toBeAttached();
  await expect(page.getByRole('region', { name: 'Waiting or working' })).toBeVisible();
  expect(await page.locator('main').evaluate(main => {
    const own = main.getBoundingClientRect();
    const available = main.parentElement.getBoundingClientRect();
    return [Math.round(own.left - available.left), Math.round(available.right - own.right)];
  })).toEqual([0, 0]);
  const heights = () => page.evaluate(() => [document.documentElement.scrollHeight, innerHeight]);
  const { width, height } = page.viewportSize();
  await page.setViewportSize({ width, height: 1_000 });
  await expect.poll(heights).toEqual([1_000, 1_000]);
  await page.setViewportSize({ width, height });
  await openColumn(page);
  await rowOf(page, 'chat-0').getByRole('link').click();
  await expect(page.getByTestId('talk-scroller')).toBeVisible();
  expect(await heights()).toEqual([height, height]);
});

test('a page asked for while FLUJO cannot be reached opens when it can be again', async ({ page, context }) => {
  await connectionsEndOffline(context);
  await open(page, '/docs');
  await expect.poll(() => page.evaluate(() => performance.getEntriesByType('resource').some(({ name }) => name.includes('/beside.'))), 'the notice is loaded').toBe(true);
  await context.setOffline(true);
  await expect(page.getByText('FLUJO cannot be reached right now', { exact: false })).toBeVisible({ timeout: 6_000 });
  await openColumn(page);
  await page.evaluate(() => { window.isStillThisFlujo = true; });
  await placeOf(page, 'Settings').click();
  await page.waitForTimeout(3_000);
  await expect(isWide(page) ? places(page) : menuButton(page)).toBeVisible();
  await context.setOffline(false);
  await expect(page).toHaveURL(/\/settings/);
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  await expect(page.getByText('FLUJO cannot be reached right now', { exact: false })).toHaveCount(0);
  expect(await page.evaluate(() => window.isStillThisFlujo)).toBe(true);
});

test('signing in has no frame', async ({ page }) => {
  await page.route('**/api/workspaces*', route => route.fulfill({ status: 401, json: { code: 'ACCOUNT_SIGN_IN_REQUIRED' } }));
  await page.goto(`${environment.baseURL}/owner/login`);
  await expect(page.getByRole('heading', { name: 'Sign in to FLUJO' })).toBeVisible();
  await expect(page.getByRole('navigation')).toHaveCount(0);
  await expect(menuButton(page)).toHaveCount(0);
});

test('the column stays while the pages change: its place, its one connection, and nothing is asked again', async ({ page }) => {
  test.skip(!isWide(page), 'There the column goes away with each choice.');
  const asked = [];
  const listening = new Set();
  page.on('request', request => {
    const { pathname, search } = new URL(request.url());
    if (pathname.startsWith('/v1/chat/')) asked.push(pathname + search);
    if (pathname === '/v1/chat/stream') listening.add(request);
  });
  for (const end of ['requestfailed', 'requestfinished']) page.on(end, request => listening.delete(request));
  await open(page, '/docs');
  await expect(rowOf(page, 'chat-0')).toBeVisible();
  await page.evaluate(() => {
    window.columnOfStart = document.querySelector('nav').parentElement;
    window.box = document.querySelector('[data-chat]').closest('nav ~ div');
    window.box.scrollTop = 1_500;
  });
  await expect(rowOf(page, 'chat-0')).toHaveCount(0);
  const streams = () => asked.filter(path => path.startsWith('/v1/chat/stream') && !path.includes('changes=only'));
  await expect.poll(() => streams().length).toBe(1);
  const before = new Set(asked);
  for (const [name, path] of PLACES) {
    await placeOf(page, name).click();
    await expect(page).toHaveURL(environment.baseURL + path);
    await expect(placeOf(page, name)).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('main h1')).toBeVisible();
  }
  expect(asked.slice(before.size).filter(path => before.has(path))).toEqual([]);
  await expect.poll(() => listening.size).toBe(1);
  // Only the page of the machines has more to hear. Its connection takes over from the first, with the numbers that one had.
  expect(streams().slice(1)).toEqual([expect.stringMatching(/\?list=\d+&matters=\d+.*&fleet=/)]);
  expect(await page.evaluate(() => [window.columnOfStart.isConnected, window.box.isConnected, window.box.scrollTop]))
    .toEqual([true, true, 1_500]);
  await page.goBack();
  await expect(placeOf(page, 'Settings')).toHaveAttribute('aria-current', 'page');
  await expect(page).toHaveURL(`${environment.baseURL}/settings`);
});

test('what several parts of a page show is asked for once', async ({ page }) => {
  test.skip(!isWide(page), 'The parts are the same on every screen.');
  const once = /^\/api\/(encryption\/secure|accounts\/session|avatar\/world|ultrateam|flow\/[^/]+\/use)$|^\/v1\/(meetings|chat\/conversations\/[^/]+\/(goal|workflows))$/;
  let asked = [];
  page.on('request', request => {
    const { pathname } = new URL(request.url());
    if (once.test(pathname)) asked.push(`${request.method()} ${pathname}`);
  });
  for (const [path, questions] of [['/', 2], ['/flows', 3], ['/models', 2], ['/mcp', 2], ['/world', 3], ['/chat?conversation=chat-0', 6]]) {
    asked = [];
    await open(page, path);
    await expect.poll(() => new Set(asked).size, path).toBeGreaterThanOrEqual(questions);
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.waitForTimeout(1_000);
    expect(asked, path).toEqual([...new Set(asked)]);
  }
});

/** Clicks on a page in the column. Says when its entry was marked and when its head stood there instead of the page before. */
const headAfterClick = (page, name) => page.evaluate(async wanted => {
  const link = [...document.querySelectorAll('nav a')].find(({ textContent }) => textContent === wanted);
  const head = () => [...document.querySelectorAll('main h1')].filter(({ offsetParent }) => offsetParent).map(({ textContent }) => textContent).join();
  const began = performance.now();
  link.click();
  await Promise.resolve();
  const isMarkedAtOnce = !link.isConnected || link.getAttribute('aria-current') === 'page';
  while (head() !== wanted) await new Promise(resolve => { setTimeout(resolve, 1); });
  return { isMarkedAtOnce, after: performance.now() - began };
}, name);

test('the styles of the first page leave room for its words', async ({ request }) => {
  const first = await (await request.get(environment.baseURL)).text();
  const styles = first.match(/<link rel="stylesheet"[^>]*>/g);
  expect(styles, 'A browser asks for six files at a time. See START_FILES in next.config.mjs.').toHaveLength(1);
});

test('a click shows at once where it leads while the page is held back, and the last click counts', async ({ page }) => {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route(({ pathname, searchParams }) => ['/mcp', '/models'].includes(pathname) && searchParams.has('_rsc'), async route => {
    await held;
    await route.continue();
  });
  await open(page, '/docs');
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await openColumn(page);
  expect(await headAfterClick(page, 'Apps')).toEqual({ isMarkedAtOnce: true, after: expect.any(Number) });
  await expect(page.locator('main').getByRole('status')).toBeInViewport();
  await expect(page.getByRole('heading', { name: 'Ask FLUJO' })).toBeHidden();
  await expect(page).toHaveURL(`${environment.baseURL}/docs`);
  await openColumn(page);
  const second = await headAfterClick(page, 'AI models');
  expect(second.isMarkedAtOnce).toBe(true);
  expect(second.after).toBeLessThan(100);
  release();
  await expect(page).toHaveURL(`${environment.baseURL}/models`);
  await expect(page.locator('main')).not.toHaveAttribute('data-next-comes');
  await expect(page.locator('main h1')).toHaveText('AI models');
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Ask FLUJO' })).toBeVisible();
  await page.goForward();
  await expect(page.locator('main h1')).toHaveText('AI models');
  await expect(page).toHaveURL(`${environment.baseURL}/models`);
});

/** What a person reads above a page, and where. */
const headOf = page => page.evaluate(() => {
  const title = [...document.querySelectorAll('main h1')].find(({ offsetParent }) => offsetParent);
  const { x, y } = title.getBoundingClientRect();
  return { title: title.textContent, lead: title.closest('header').querySelector('p')?.textContent, x: Math.round(x), y: Math.round(y) };
});

test('the head that comes first is the head of the page', async ({ page }) => {
  test.setTimeout(4 * MINUTE);
  let held = Promise.resolve();
  await page.route(({ searchParams }) => searchParams.has('_rsc'), async route => {
    await held;
    await route.continue();
  });
  const heads = {};
  for (const path of PAGES_WITH_HEAD) {
    let release;
    held = new Promise(resolve => { release = resolve; });
    await open(page, path === '/docs' ? '/settings' : '/docs');
    await page.evaluate(address => window.next.router.push(address), path);
    const comes = page.locator('main[data-next-comes]');
    await expect(comes, path).toBeVisible();
    const first = await headOf(page);
    release();
    await expect(comes, path).toHaveCount(0);
    await expect(page.locator('main h1')).toBeVisible();
    heads[path] = { first, then: await headOf(page) };
  }
  const differ = Object.entries(heads).filter(([, { first, then }]) => JSON.stringify(first) !== JSON.stringify(then));
  expect(Object.fromEntries(differ), 'What ui/places.ts says of a page is what the page says.').toEqual({});
});

test('a page is there within 100 ms', async ({ page }) => {
  test.skip(!isWide(page), 'The same work as in a wide window, behind one more click.');
  const asked = [];
  page.on('request', request => { if (request.url().includes('_rsc=')) asked.push(new URL(request.url()).pathname); });
  await open(page, '/docs');
  await expect.poll(() => new Set(asked).size).toBeGreaterThanOrEqual(PLACES.length);
  await page.waitForLoadState('networkidle');
  const work = {};
  for (const [name, path] of [...PLACES, ...PLACES]) {
    const tasks = await workWithoutBreak(page, `async () => {
      const link = [...document.querySelectorAll('nav a')].find(({ ariaLabel, textContent }) => (ariaLabel ?? textContent) === '${name}');
      const before = document.querySelector('main').firstElementChild;
      link.click();
      while (before.isConnected || location.pathname !== '${path}') {
        await new Promise(resolve => { requestAnimationFrame(resolve); });
      }
      await new Promise(resolve => { requestAnimationFrame(resolve); });
    }`);
    work[name] = tasks.reduce((sum, task) => sum + task, 0);
    await page.waitForLoadState('networkidle');
  }
  test.info().annotations.push({ type: 'page change', description: `${JSON.stringify(work)} ms of work` });
  for (const [name, ms] of Object.entries(work)) expect(ms, name).toBeLessThan(100);
});

test(`the column does nothing at rest with ${WORKING} chats that work, and typing in its search is quick`, async ({ page }) => {
  test.skip(!isWide(page), 'The same list as in a wide window.');
  await page.route('**/v1/chat/conversations/list*', async route => {
    const response = await route.fetch();
    const answer = await response.json();
    if (!new URL(route.request().url()).searchParams.has('q')) {
      answer.groups.working = Array.from({ length: WORKING }, (_, index) => ({
        id: `works-${index}`, title: `Work ${index}`, flowId: 'agent', status: 'running', createdAt: index, updatedAt: index,
      }));
    }
    await route.fulfill({ response, json: answer });
  });
  await open(page, '/docs');
  await expect(page.getByRole('heading', { name: 'Working' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => {
    window.changes = [];
    new MutationObserver(records => window.changes.push(...records.map(({ type, target }) => `${type} ${target.textContent}`)))
      .observe(document.querySelector('nav').parentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  const isOutOfSight = Array.from({ length: WORKING }, (_, index) => `chat-${5_000 + index}`);
  let work;
  try {
    const rest = workWithoutBreak(page, async () => {
      await new Promise(resolve => { setTimeout(resolve, 5_000); });
    });
    await Promise.all(isOutOfSight.map(id => environment.request(`/v1/chat/conversations/${id}`, { title: `${id}, at work` }, undefined, 'PATCH')));
    work = await rest;
    expect(await page.evaluate(() => window.changes)).toEqual([]);
  } finally {
    await Promise.all(isOutOfSight.map(id => environment.request(`/v1/chat/conversations/${id}`, { title: `Chat ${id.slice(5)}` }, undefined, 'PATCH')));
  }
  expect(work[0]).toBeLessThan(50);

  await page.getByRole('button', { name: 'Search chats' }).click();
  await expect(page.getByRole('searchbox')).toBeFocused();
  const typing = await workWithoutBreak(page, async () => {
    const field = document.activeElement;
    const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    for (const word of ['c', 'ch', 'cha', 'chat', 'chat ', 'chat 9', 'chat 98', 'chat 987']) {
      set.call(field, word);
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(resolve => { setTimeout(resolve, 80); });
    }
  });
  await expect(rowOf(page, 'chat-987')).toBeVisible();
  test.info().annotations.push({
    type: 'column',
    description: `5 s of rest with ${CHATS} chats and ${WORKING} changes out of sight: ${work.reduce((sum, task) => sum + task, 0)} ms of work; longest pause while typing: ${typing[0]} ms`,
  });
  expect(typing[0]).toBeLessThan(50);
});

test('the page stands where it belongs from its first picture on', async ({ page }) => {
  test.skip(!isWide(page), 'Without a column beside the page nothing can move it.');
  await page.addInitScript(() => {
    window.edges = new Set();
    window.colours = new Set();
    const look = () => {
      const loading = document.querySelector('.app-loading');
      const main = document.querySelector('main');
      if (loading || main) window.colours.add(getComputedStyle(document.body).backgroundColor);
      if (loading) window.edges.add(parseFloat(getComputedStyle(loading).paddingLeft) - parseFloat(getComputedStyle(loading).paddingRight));
      if (main) window.edges.add(Math.round(main.getBoundingClientRect().left));
      requestAnimationFrame(look);
    };
    look();
  });
  const edges = async path => {
    await open(page, path);
    await expect(places(page)).toBeVisible();
    return page.evaluate(() => [...window.edges]);
  };
  expect(await edges('/docs')).toEqual([264]);
  await page.evaluate(() => window.localStorage.setItem('flujo-ui:frame:width', '384'));
  expect(await edges('/docs')).toEqual([384]);
  await page.getByRole('button', { name: 'Make the column narrow' }).click();
  expect(await edges('/flows')).toEqual([57]);
  expect(await edges('/world')).toEqual([57]);
  await page.getByRole('button', { name: 'Make the column wide' }).click();
  expect(await edges('/world')).toEqual([384]);
  expect(await edges('/flows')).toEqual([57]);
  await page.emulateMedia({ colorScheme: 'dark' });
  await open(page, '/docs');
  expect(await page.evaluate(() => [...window.colours])).toHaveLength(1);
});

test('beside the widest column every page still has its room', async ({ page }) => {
  test.skip(!isWide(page), 'There the column does not stand beside the page.');
  test.setTimeout(3 * MINUTE);
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.addInitScript(() => window.localStorage.setItem('flujo-ui:frame:width', '900'));
  await open(page, '/');
  await expect(page.getByRole('separator', { name: 'Width of the column' })).toHaveAttribute('aria-valuemax', '264');
  for (const path of PAGES) {
    await open(page, path);
    await expect.poll(async () => ({ path, tooWide: (await seen(page)).tooWide })).toEqual({ path, tooWide: 0 });
  }
});

test('with the keyboard alone: past the column to the page, and into the menu and out of it', async ({ page }) => {
  await open(page, '/settings');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toBeFocused();
  await expect(page).toHaveURL(/\/settings/);
  if (isWide(page)) return;

  const button = page.getByRole('button', { name: 'Open the menu, 1 thing needs you' });
  await button.focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('dialog', { name: 'Left column' });
  await expect(menu).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(button).toBeFocused();

  await page.keyboard.press('Enter');
  await menu.getByRole('link', { name: 'Help' }).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/docs$/);
  await expect(menu).toHaveCount(0);

  const link = page.getByRole('main').getByRole('link', { name: 'Show me how' });
  const isSeen = () => link.evaluate(element => {
    const { left, top, width } = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(left + width / 2, top + 1));
  });
  await link.evaluate(element => window.scrollBy(0, element.getBoundingClientRect().top - 4));
  await expect.poll(isSeen).toBe(false);
  await link.focus();
  await expect.poll(isSeen).toBe(true);
});

test('the tour can be followed with the keyboard, also where the column is behind the menu button', async ({ page }) => {
  await open(page, '/docs');
  await page.getByRole('button', { name: 'Start the tour' }).focus();
  await page.keyboard.press('Enter');
  const next = page.getByRole('button', { name: 'Next', exact: true });
  await expect(page).toHaveURL(`${environment.baseURL}/`);
  await expect(page.getByRole('dialog', { name: 'Your AI models are always here' })).toBeVisible();
  await expect(next).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(`${environment.baseURL}/models`);
  await expect(next).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  const back = page.getByRole('button', { name: 'Back', exact: true });
  await expect(back).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(`${environment.baseURL}/`);
  await expect(next).toBeFocused();
});

const openApp = async within => {
  await within.getByRole('button', { name: 'What it can do, one by one', exact: true }).click();
  await within.getByRole('button', { name: 'Look: Synthetic receipt App', exact: true }).click();
  await within.getByRole('button', { name: 'Open it', exact: true }).click();
  const app = within.getByTestId('global-mcp-app-host');
  await expect(app.locator('iframe')).toBeInViewport();
  return app;
};
const APPS_PAGE = `/mcp?server=${encodeURIComponent('Feature HTTP fixture')}`;

/** The same app, as one that may stand beside a page. */
const openDocked = async page => {
  await page.route('**/resources/read?*', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace("['inline',", "['inline','pip',") });
  });
  await open(page, APPS_PAGE);
  await openApp(page);
  const app = page.getByTestId('dev-canvas-dock');
  await expect(app).toBeVisible();
  return app;
};
const pullEdge = async (page, x, y) => {
  const edge = await page.getByRole('separator', { name: 'Resize app canvas' }).boundingBox();
  const from = [edge.x + edge.width / 2, edge.y + edge.height / 2];
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(from[0] + x, from[1] + y, { steps: 4 });
  await page.mouse.up();
};

test('an app beside the page takes exactly the room the page leaves, and gets wider by its edge', async ({ page }) => {
  test.skip(!isWide(page), 'There an app stands under the page.');
  const room = () => page.evaluate(() => {
    const app = document.querySelector('[data-testid="dev-canvas-dock"]').getBoundingClientRect();
    const main = document.querySelector('main');
    const { left, right } = main.getBoundingClientRect();
    const { marginLeft, marginRight } = getComputedStyle(main);
    const [start, end] = [left - parseFloat(marginLeft), right + parseFloat(marginRight)];
    return { app: Math.round(app.width), between: Math.round(app.left - end), page: Math.round(end - start) };
  });
  await page.addInitScript(() => window.localStorage.setItem('flujo-mcp-canvas-placement:app-shell', 'right'));
  await openDocked(page);
  await expect.poll(room).toEqual({ app: 560, between: 0, page: 456 });
  await pullEdge(page, -60, 0);
  await expect.poll(room).toEqual({ app: 620, between: 0, page: 396 });
  await pullEdge(page, -500, 0);
  await expect.poll(room).toEqual({ app: 696, between: 0, page: 320 });
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect.poll(room).toEqual({ app: 440, between: 0, page: 320 });
});

test('an app under the page gets higher by its edge, and leaves the menu button free in a low window', async ({ page }) => {
  test.skip(isPhone(page), 'There an app is a page of its own.');
  const app = await openDocked(page);
  const { height } = await app.boundingBox();
  await pullEdge(page, 0, -60);
  await expect.poll(async () => (await app.boundingBox()).height).toBe(height + 60);
  const usual = page.viewportSize();
  const isMenuFree = async () => {
    for (const [width, low] of [[720, 450], [844, 390], [640, 360]]) {
      await page.setViewportSize({ width, height: low });
      await menuButton(page).click();
      await expect(places(page)).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(places(page)).toHaveCount(0);
    }
    await page.setViewportSize(usual);
  };
  await isMenuFree();
  await openColumn(page);
  await rowOf(page, 'chat-0').getByRole('link').click();
  await expect(page).toHaveURL(/conversation=chat-0/);
  await isMenuFree();
  await openColumn(page);
  await placeOf(page, 'Settings').click();
  await page.getByRole('main').getByRole('link', { name: 'Open the world' }).click();
  await expect(page).toHaveURL(/\/world$/);
  await expect(app).toBeVisible();
  await isMenuFree();
});

test('an app in full screen lies above everything else, and an app opens in the panel of the World too', async ({ page }) => {
  const isOnTop = async () => {
    const full = page.locator('[data-fullscreen="true"]');
    await expect(full).toBeVisible();
    return full.evaluate(element => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return [0.01, 0.5, 0.99].flatMap(x => [0.01, 0.5, 0.99].map(y => [left + x * width, top + y * height]))
        .every(([x, y]) => element.contains(document.elementFromPoint(x, y)));
    });
  };
  await open(page, APPS_PAGE);
  const app = await openApp(page);
  if (isPhone(page)) {
    await expect.poll(isOnTop).toBe(true);
    await page.goBack();
    await expect(app.locator('iframe')).toBeHidden();
    await expect(page).toHaveURL(environment.baseURL + APPS_PAGE);
    await app.getByRole('button', { name: 'Close', exact: true }).click();
  } else for (const view of [page.getByRole('main'), app]) {
    await view.getByRole('button', { name: 'Full screen', exact: true }).click();
    await expect.poll(isOnTop).toBe(true);
    await view.getByRole('button', { name: 'Exit full screen', exact: true }).click();
  }

  await page.evaluate(address => {
    const panel = Object.assign(document.createElement('iframe'), { src: address, name: 'panel', width: 700, height: 600 });
    panel.dataset.flujoAvatarPanel = 'true';
    document.body.replaceChildren(panel);
  }, environment.baseURL + APPS_PAGE);
  await openApp(page.frameLocator('iframe[name="panel"]'));
});

test('"New chat" in the World opens a new chat in its panel', async ({ page }) => {
  await open(page, '/world');
  await page.getByRole('button', { name: 'Explore my world' }).first().click();
  await page.getByRole('button', { name: /^Connector Harbor/ }).click();
  await page.getByRole('button', { name: 'Quick actions' }).click();
  await page.getByRole('menuitem', { name: 'New chat' }).click();
  const panel = page.frameLocator('iframe[data-flujo-avatar-panel]');
  await expect(panel.getByRole('heading', { name: 'What should we do?' })).toBeVisible();
  await expect(panel.getByRole('textbox', { name: 'Message' })).toBeVisible();
});

test('a chat in the column opens on the page of the chats, and Back returns', async ({ page }) => {
  await open(page, '/docs');
  await openColumn(page);
  await rowOf(page, 'chat-0').getByRole('link').click();
  await expect(page).toHaveURL(/\/chat\?conversation=chat-0/);
  await openColumn(page);
  await expect(page.getByRole('button', { name: 'New chat' }).or(page.getByRole('link', { name: 'New chat' })).first()).toBeVisible();
  await page.goto(`${environment.baseURL}/docs`);
  await openColumn(page);
  await placeOf(page, 'Agents').click();
  await expect(page).toHaveURL(/\/flows$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/docs$/);
});

test('whoever chooses another workspace while a chat is open arrives there and stays', async ({ page, request }) => {
  const workspaces = `${environment.baseURL}/api/workspaces`;
  expect((await request.post(workspaces, { data: { name: 'garden' } })).status()).toBeLessThan(300);
  try {
    await page.goto(`${environment.baseURL}/chat?conversation=chat-0`);
    await openColumn(page);
    await page.getByRole('button', { name: /^Current workspace/ }).click();
    await page.getByRole('dialog', { name: 'Workspaces' }).getByText('garden', { exact: true }).click();
    await expect(page).toHaveURL(/\/chat\?workspace=garden$/);
    await openColumn(page);
    await expect(page.getByRole('button', { name: 'Current workspace: garden' })).toBeVisible();
    await page.reload();
    await openColumn(page);
    await expect(page.getByRole('button', { name: 'Current workspace: garden' })).toBeVisible();
  } finally {
    await request.delete(workspaces, { data: { name: 'garden' } });
  }
});

for (const [locale, colorScheme] of [['de', 'light'], ['fr', 'dark'], ['es', 'light'], ['it', 'dark'], ['pt', 'light'], ['zh', 'dark']]) {
  test(`the names of the pages fit on every page (${locale}, ${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.addInitScript(value => window.localStorage.setItem('flujo.locale', value), locale);
    const { width, height } = page.viewportSize();
    for (const zoom of [1, 2]) {
      await page.setViewportSize({ width: Math.max(320, width / zoom), height: height / zoom });
      for (const path of ['/personas', '/automation/triggers', '/statistics']) {
        await open(page, path);
        if (!isWide(page)) await page.locator('[data-menu-button]:visible').click();
        await expect(page.locator('nav [aria-current="page"]')).toBeVisible();
        const cut = await page.locator('nav').locator('a, span').evaluateAll(parts => parts
          .filter(part => part.scrollWidth > part.clientWidth + 1 && getComputedStyle(part).display !== 'inline')
          .map(({ textContent }) => textContent));
        expect(cut, path).toEqual([]);
      }
    }
  });
}
