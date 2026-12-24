import { test, expect } from '@playwright/test';
import { createFeatureBrowserEnvironment } from '../../scripts/feature-surface-acceptance/browser-environment.mjs';

let environment;

test.beforeAll(async () => {
  environment = await createFeatureBrowserEnvironment({ applicationRoot: process.env.FEATURE_BROWSER_APP_DIR });
});

test.afterAll(async () => {
  if (!environment) return;
  try {
    await environment.verifyServerSelection();
  } finally {
    await environment.close();
  }
});

/** Runs in the page, to see what a person sees: where the browser paints something, picture by picture. */
function lookAtEveryPicture() {
  const scroller = () => document.querySelector('[data-testid="talk-scroller"]');
  const topOf = element => element.getBoundingClientRect().top - scroller().getBoundingClientRect().top;
  /**
   * Where the browser paints this element in the column, picture by picture. A new observer reports once, after all
   * other work of the picture, and says where both of them were in that picture.
   */
  const watch = (element, look = (rect, column) => Math.round(rect.top - column.top)) => {
    const seen = new Set();
    let goesOn = true;
    const next = () => {
      const observer = new IntersectionObserver(([entry]) => {
        observer.disconnect();
        seen.add(look(entry.boundingClientRect, entry.rootBounds));
      }, { root: scroller() });
      observer.observe(element);
      if (goesOn) requestAnimationFrame(next);
    };
    next();
    return () => {
      goesOn = false;
      return [...seen];
    };
  };
  const firstVisible = (what = '[data-message]') => [...scroller().querySelectorAll(what)]
    .find(element => topOf(element) >= 0);
  window.look = {
    scroller, watch, firstVisible,
    toTop: element => { scroller().scrollTop += topOf(element); },
    toEnd: () => scroller().scrollHeight - scroller().scrollTop - scroller().clientHeight,
    pictures: count => new Promise(resolve => {
      const next = () => (count -= 1) < 0 ? resolve() : requestAnimationFrame(next);
      next();
    }),
  };
}

async function open(page, demo) {
  await page.addInitScript(lookAtEveryPicture);
  const notice = page.getByRole('alert').filter({ hasText: 'Anonymous daily activity' });
  await page.addLocatorHandler(notice, () => notice.getByRole('button', { name: 'Close' }).click());
  await page.goto(`${environment.baseURL}/chat/new?demo=${demo}`);
  await expect(page.locator('[data-message]').first()).toBeVisible();
  await page.waitForTimeout(500);
}

const goOn = page => page.getByRole('button', { name: 'Go on' }).evaluate(button => button.click());
const talk = page => page.getByTestId('talk-scroller');
const isAtEnd = page => expect.poll(() => page.evaluate(() => window.look.toEnd())).toBeLessThanOrEqual(1);

async function turnWheel(page, by) {
  await talk(page).hover();
  await page.mouse.wheel(0, by);
  await expect.poll(async () => {
    const before = await talk(page).evaluate(node => node.scrollTop);
    await page.evaluate(() => window.look.pictures(4));
    return await talk(page).evaluate(node => node.scrollTop) - before;
  }).toBe(0);
}

/** Watches the first visible block while something happens, and says where all it was painted. */
async function placesOfFirstVisible(page, happens) {
  await page.evaluate(() => {
    window.stopLooking = window.look.watch(window.look.firstVisible('[data-message], p, li, tr'));
  });
  await happens();
  await page.evaluate(() => window.look.pictures(10));
  return page.evaluate(() => window.stopLooking());
}

test('answers that arrive below do not move what the person reads, and the button leads to them', async ({ page }) => {
  await open(page, 'pages');
  await isAtEnd(page);
  await turnWheel(page, -900);
  const places = await placesOfFirstVisible(page, async () => {
    await goOn(page);
    await expect(page.getByRole('button', { name: '20 new' })).toBeVisible();
  });
  expect(places).toHaveLength(1);

  await page.getByRole('button', { name: '20 new' }).click();
  await isAtEnd(page);
  await expect(page.getByRole('button', { name: /new$/ })).toHaveCount(0);
  await expect(page.getByText(/^New answer 20\./)).toBeInViewport();
});

test('older messages that load above never move what the person reads: 5,000 of them, only the near ones held, the focus kept', async ({ page }) => {
  await open(page, 'pages');
  await isAtEnd(page);
  await turnWheel(page, -600);
  const focused = page.locator('[data-message]:focus');
  await page.evaluate(() => window.look.firstVisible().focus());
  const id = await focused.getAttribute('data-message');

  const way = await page.evaluate(async () => {
    const { scroller, firstVisible, watch, pictures } = window.look;
    const read = new Set();
    const jumps = [];
    let most = 0;
    while (read.size < 5000) {
      scroller().scrollTop -= scroller().clientHeight * 4;
      await pictures(1);
      const stop = watch(firstVisible());
      await pictures(6);
      const places = stop();
      if (places.length > 1) jumps.push(places);
      const shown = [...scroller().querySelectorAll('[data-message]')];
      most = Math.max(most, shown.length);
      const before = read.size;
      shown.flatMap(element => element.dataset.message.split(' ')).forEach(message => read.add(message));
      if (read.size === before) await pictures(10);
    }
    return { jumps, most };
  });
  expect(way.jumps).toEqual([]);
  expect(way.most).toBeLessThan(1000);
  await expect(focused).toHaveAttribute('data-message', id);
});

test('messages the person sees never leave the page while they scroll up unevenly', async ({ page }) => {
  await open(page, 'pages');
  await turnWheel(page, -600);
  const lost = await page.evaluate(async () => {
    const { scroller, pictures } = window.look;
    const visible = () => [...scroller().querySelectorAll('[data-message]')].filter(element => {
      const { top, bottom } = element.getBoundingClientRect();
      const view = scroller().getBoundingClientRect();
      return bottom > view.top && top < view.bottom;
    }).map(element => element.dataset.message);
    const gone = [];
    for (let step = 0; step < 600; step += 1) {
      const seen = visible();
      scroller().scrollTop -= 250 + step * 37 % 120;
      await pictures(1);
      gone.push(...seen.filter(id => !scroller().querySelector(`[data-message="${id}"]`)));
    }
    return gone;
  });
  expect(lost).toEqual([]);
});

test('opening and folding work keeps the line the person pressed', async ({ page }) => {
  await open(page, 'pages');
  await turnWheel(page, -700);
  await page.evaluate(() => {
    const top = window.look.scroller().getBoundingClientRect().top;
    const lines = [...window.look.scroller().querySelectorAll('button[aria-expanded]')];
    lines.find(line => line.getBoundingClientRect().top > top + 60).dataset.pressed = '';
    lines.findLast(line => line.getBoundingClientRect().bottom < top).dataset.above = '';
  });
  const pressed = page.locator('[data-pressed]');
  const places = async press => {
    await pressed.evaluate(line => {
      window.stopLooking = window.look.watch(line);
    });
    await press();
    await page.evaluate(() => window.look.pictures(10));
    return page.evaluate(() => window.stopLooking());
  };
  for (const isOpen of ['true', 'false']) {
    expect(await places(() => pressed.click())).toHaveLength(1);
    await expect(pressed).toHaveAttribute('aria-expanded', isOpen);
    expect(await places(() => page.locator('[data-above]').evaluate(line => line.click()))).toHaveLength(1);
    await expect(page.locator('[data-above]')).toHaveAttribute('aria-expanded', isOpen);
  }
});

test('another size of the window, like the keyboard of a phone, keeps the line and the end', async ({ page }) => {
  await open(page, 'pages');
  await isAtEnd(page);
  const { width, height } = page.viewportSize();
  await page.setViewportSize({ width, height: height - 300 });
  await isAtEnd(page);
  await page.setViewportSize({ width, height });
  await isAtEnd(page);

  await turnWheel(page, -900);
  await page.evaluate(() => window.look.toTop(window.look.firstVisible()));
  const places = await placesOfFirstVisible(page, async () => {
    for (const size of [{ width, height: height - 300 }, { width: 340, height }, { width: 520, height: 500 }, { width, height }]) {
      await page.setViewportSize(size);
      await page.evaluate(() => window.look.pictures(6));
    }
  });
  expect(places).toHaveLength(1);
});

test('a picture without a size does not push the text away when it arrives', async ({ page }) => {
  let arrive;
  const arrived = new Promise(resolve => { arrive = resolve; });
  await page.route('**/globe.svg', async route => {
    await arrived;
    await route.fulfill({
      contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"/>',
    });
  });
  await open(page, 'picture');
  const question = page.getByRole('listitem').filter({ hasText: 'What does it show?' });
  await question.evaluate(node => window.look.toTop(node));
  const picture = page.getByRole('img', { name: 'Picture' });
  const before = await picture.evaluate(node => node.getBoundingClientRect().height);
  const places = await placesOfFirstVisible(page, async () => {
    arrive();
    await expect.poll(() => picture.evaluate(node => node.getBoundingClientRect().height)).toBeGreaterThan(before + 100);
  });
  expect(places).toHaveLength(1);
});

/**
 * How long the page worked without a break while something happened in it, in milliseconds, longest first. This is the
 * time the page itself needed the processor: the time on the clock would count other programs on a busy computer too.
 * No step of Playwright falls into it, because Playwright copies the whole page before and after each of its steps.
 */
async function workWithoutBreak(page, happens) {
  const browser = page.context().browser();
  await browser.startTracing(page, { categories: ['-*', 'toplevel', 'blink.user_timing'] });
  await page.evaluate(`(async () => {
    performance.mark('work begins');
    await (${happens})();
    performance.mark('work ends');
  })()`);
  const { traceEvents } = JSON.parse(await browser.stopTracing());
  const [begin, end] = ['work begins', 'work ends'].map(mark => traceEvents.find(({ name }) => name === mark));
  return traceEvents
    .filter(({ name, pid, tid, ts }) => name === 'ThreadControllerImpl::RunTask'
      && pid === begin.pid && tid === begin.tid && ts > begin.ts && ts < end.ts)
    .map(({ tdur = 0 }) => Math.round(tdur / 1000))
    .sort((a, b) => b - a);
}

test('200 words a second in a chat with 100,000 messages: no pause, and the end stays in view', async ({ page }) => {
  await open(page, 'huge');
  await isAtEnd(page);
  await page.evaluate(() => {
    const { scroller, watch } = window.look;
    window.stopLooking = watch(scroller().firstElementChild, (rect, column) => rect.bottom - column.bottom <= 1);
    window.said = [];
    new MutationObserver(() => window.said.push(performance.now()))
      .observe(document.querySelector('[role="log"]'), { childList: true, characterData: true, subtree: true });
  });
  const work = await workWithoutBreak(page, async () => {
    document.querySelector('[aria-label="Go on"]').click();
    const isWritten = () => [...window.look.scroller().querySelectorAll('[data-message]')].at(-1).textContent.includes('That is all of it.');
    while (!isWritten()) await new Promise(resolve => setTimeout(resolve, 250));
  });
  await expect(page.getByRole('button', { name: /steps/ }).last()).toBeVisible();
  await expect(talk(page).getByText('That is all of it.')).toBeInViewport();
  const seen = await page.evaluate(() => ({ isAtEnd: window.stopLooking(), said: window.said }));
  test.info().annotations.push({ type: 'pauses', description: `${work.length} tasks, longest ${work.slice(0, 5).join(', ')} ms` });
  expect(work[0], 'the browser said how long the page worked').toBeGreaterThan(0);
  expect(work[0]).toBeLessThanOrEqual(50);
  expect(seen.isAtEnd).toEqual([true]);

  expect(seen.said.length).toBeGreaterThan(2);
  seen.said.slice(1).forEach((at, index) => expect(at - seen.said[index]).toBeGreaterThan(3500));
  expect(await page.locator('[data-message]').count()).toBeLessThan(400);
  await expect(page.locator('table')).toHaveCount(1);
  await expect(page.locator('table tr')).toHaveCount(401);
  await expect(page.locator('ul:has(> li:nth-child(400))')).toHaveCount(1);
});

const messagesOnThePage = page => talk(page).locator('[data-message]').count();

test('10,000 steps for one question: the question and the answer at once, and the steps as the person comes to them', async ({ page }) => {
  await open(page, 'long');
  await isAtEnd(page);
  await expect(page.getByText('Go through all of the files.')).toBeVisible();
  await expect(page.getByText('I went through all of them.')).toBeVisible();
  await expect(page.getByText('Loading messages')).toHaveCount(0);
  const line = page.getByRole('button', { name: /10,000 steps/ });
  await expect(line).toHaveAttribute('aria-expanded', 'false');
  expect(await messagesOnThePage(page)).toBe(2);

  const work = await workWithoutBreak(page, async () => {
    const { scroller, pictures, watch } = window.look;
    const button = [...scroller().querySelectorAll('button')].find(({ textContent }) => textContent.includes('10,000 steps'));
    window.stopLooking = watch(button);
    button.click();
    await pictures(60);
    window.places = window.stopLooking();
    scroller().scrollTop = scroller().scrollHeight;
    for (let step = 0; step < 200; step += 1) {
      scroller().scrollTop -= 300;
      await pictures(1);
    }
  });
  test.info().annotations.push({ type: 'pauses', description: `opening 10,000 steps: longest ${work.slice(0, 5).join(', ')} ms` });
  expect(await page.evaluate(() => window.places)).toHaveLength(1);
  expect(work[0]).toBeLessThanOrEqual(50);
  expect(await messagesOnThePage(page)).toBeGreaterThan(200);
  expect(await messagesOnThePage(page)).toBeLessThan(1500);
});

test('2,000 more steps in live work that has 10,000: no pause, and only the last ones on the page', async ({ page }) => {
  await open(page, 'work');
  await isAtEnd(page);
  await expect(page.getByText('Go through all of the files.')).toBeVisible();
  await expect(page.getByRole('button', { name: /9,99\d earlier steps/ })).toBeVisible();
  const work = await workWithoutBreak(page, async () => {
    document.querySelector('[aria-label="Go on"]').click();
    const isDone = () => window.look.scroller().textContent.includes('I went through all of them.');
    while (!isDone()) await new Promise(resolve => setTimeout(resolve, 250));
  });
  test.info().annotations.push({ type: 'pauses', description: `2,000 live steps: ${work.length} tasks, longest ${work.slice(0, 5).join(', ')} ms` });
  expect(work[0]).toBeLessThanOrEqual(50);
  await expect(page.getByRole('button', { name: /12,000 steps/ })).toBeVisible();
  await isAtEnd(page);
  expect(await messagesOnThePage(page)).toBe(2);
});

test('the answer stands still when it is finished', async ({ page }) => {
  await open(page, 'stream');
  await goOn(page);
  const places = await page.evaluate(async () => {
    const { scroller, pictures, watch } = window.look;
    const last = () => [...scroller().querySelectorAll('p')].at(-1);
    while (!last()?.textContent.includes('That is all of it.')) await pictures(1);
    const stop = watch(last());
    await new Promise(resolve => setTimeout(resolve, 2500));
    return stop();
  });
  await expect(page.getByRole('button', { name: /steps/ }).last()).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('Thinking')).toHaveCount(0);
  expect(places).toHaveLength(1);
});

test('the talk follows until the person looks further up, and again from the end on', async ({ page }) => {
  await open(page, 'stream');
  await goOn(page);
  await expect(page.getByRole('heading', { name: 'What I found' })).toBeVisible({ timeout: 30_000 });
  await isAtEnd(page);
  await turnWheel(page, -500);
  const button = page.getByRole('button', { name: /new$|Go to the end/ });
  await expect(button).toBeVisible();
  expect(await placesOfFirstVisible(page, () => page.waitForTimeout(1500))).toHaveLength(1);

  await page.mouse.wheel(0, 100_000);
  await expect(button).toHaveCount(0);
  await isAtEnd(page);
  await page.evaluate(() => getSelection().selectAllChildren(window.look.firstVisible('p, li, tr')));
  expect(await placesOfFirstVisible(page, () => page.waitForTimeout(1000))).toHaveLength(1);
  await expect(button).toBeVisible();

  await button.evaluate(node => node.click());
  expect(await page.evaluate(() => getSelection().isCollapsed)).toBe(false);
  await expect(button).toHaveCount(0);
  await page.waitForTimeout(500);
  await isAtEnd(page);
  await page.evaluate(() => getSelection().empty());
  await page.waitForTimeout(500);
  await isAtEnd(page);
});

test('the talk opens where it was left, and else at the first new message', async ({ page }) => {
  await open(page, 'short');
  await expect(page.getByText('New since your last visit')).toBeInViewport();

  await open(page, 'pages');
  await turnWheel(page, -3000);
  const place = () => page.evaluate(() => {
    const element = window.look.firstVisible();
    return [element.dataset.message, Math.round(element.getBoundingClientRect().top)];
  });
  const left = await place();
  await page.waitForTimeout(1000);
  await page.reload();
  await expect(page.locator(`[data-message="${left[0]}"]`)).toBeVisible();
  await expect.poll(place).toEqual(left);
});

test('every message has its actions with the mouse, the keyboard and a finger', async ({ page, browser }) => {
  await open(page, 'short');
  const mine = page.getByRole('listitem').filter({ hasText: 'Then make both changes' });
  const actions = mine.getByRole('group', { name: 'Message actions' });
  const done = page.getByTestId('demo-action');
  await expect(actions).toHaveCount(0);
  await mine.hover();
  await actions.getByRole('button', { name: 'Copy' }).click();
  await expect(done).toHaveText('copy short-2');
  await actions.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Leave out for the AI' }).click();
  await expect(done).toHaveText('leave-out short-2');
  await expect(page.getByRole('menu')).toHaveCount(0);

  await page.getByRole('listitem').filter({ hasText: 'Done. The build now takes' }).focus();
  await expect(actions).toHaveCount(0);
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(mine).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(actions.getByRole('button', { name: 'Copy' })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(done).toHaveText('edit short-2');

  const phone = await browser.newContext({ viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true, locale: 'en-US' });
  try {
    const screen = await phone.newPage();
    await open(screen, 'short');
    const answer = screen.getByRole('listitem').filter({ hasText: 'Done. The build now takes' });
    await answer.tap();
    await answer.getByRole('button', { name: 'Copy' }).tap();
    await expect(screen.getByTestId('demo-action')).toHaveText('copy short-8');

    await open(screen, 'pages');
    const finger = await phone.newCDPSession(screen);
    const before = await talk(screen).evaluate(node => node.scrollTop);
    await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 180, y: 200 }] });
    for (let y = 220; y <= 760; y += 20) {
      await finger.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 180, y }] });
      await screen.waitForTimeout(16);
    }
    await finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    expect(await talk(screen).evaluate(node => node.scrollTop)).toBeLessThan(before - 300);
    await expect(screen.getByRole('group', { name: 'Message actions' })).toHaveCount(0);
  } finally {
    await phone.close();
  }
});

test('helpers show their work inside the step that asked them, as deep as it goes', async ({ page }) => {
  await open(page, 'helpers');
  await page.getByRole('button', { name: /steps?$/ }).click();
  await page.getByRole('button', { name: /^Asked helper researcher/ }).click();
  await page.getByRole('button', { name: /^Asked helper tester/ }).click();
  await expect(page.getByText('Ran npm test')).toBeVisible();

  await page.getByRole('button', { name: /^Asked helper writer/ }).click();
  await expect(page.getByText('Ran npm test')).toHaveCount(2);
  await expect(page.getByText('stopped')).toHaveCount(0);
});

for (const colorScheme of ['light', 'dark']) {
  test(`text, tables and code fit at every width and at 200 % (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.route('**/api/storage?*', async route => {
      const isTheme = new URL(route.request().url()).searchParams.get('key') === 'theme';
      await (isTheme ? route.fulfill({ json: { value: colorScheme } }) : route.continue());
    });
    await open(page, 'rich');
    const { width, height } = page.viewportSize();
    for (const size of [{ width, height }, { width: width / 2, height: height / 2 }]) {
      await page.setViewportSize({ width: Math.max(size.width, 320), height: size.height });
      await expect.poll(() => talk(page).evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    }
    await page.setViewportSize({ width, height });
    const code = page.locator('pre');
    expect(await code.evaluate(node => node.scrollWidth - node.clientWidth)).toBeGreaterThan(0);
    const column = await page.locator('[data-turn]').first().boundingBox();
    expect(column.width).toBeLessThanOrEqual(760);

    const arabic = page.locator('p', { hasText: 'مرحبا' });
    expect(await arabic.evaluate(node => getComputedStyle(node).direction)).toBe('rtl');
    const mine = await page.getByText('Show me everything').boundingBox();
    const answer = await page.getByText('Three things matter here').boundingBox();
    expect(mine.x + mine.width).toBeGreaterThan(column.x + column.width * 0.8);
    expect(answer.x).toBeLessThan(column.x + 40);
    const contrast = await page.getByText('Three things matter here').evaluate(node => {
      const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      const lightness = color => {
        canvas.fillStyle = color;
        canvas.fillRect(0, 0, 1, 1);
        const [red, green, blue] = [...canvas.getImageData(0, 0, 1, 1).data].map(value =>
          value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4);
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
      };
      const [low, high] = [lightness(getComputedStyle(node).color), lightness(getComputedStyle(document.body).backgroundColor)]
        .sort((one, other) => one - other);
      return (high + 0.05) / (low + 0.05);
    });
    expect(contrast).toBeGreaterThan(7);
  });
}
