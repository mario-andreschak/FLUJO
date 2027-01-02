import { test, expect, type Locator, type Page } from '@playwright/test';
import { flujoFor } from '../support/flujo';
import { placeOf } from '../support/placeOf';
import type { DemoName } from '../support/talks/demoChats';
import { openTalk } from '../support/talks/openTalk';
import { placesOfFirstVisible } from './pictures.mjs';
import { workWithoutBreak } from './workWithoutBreak';

const hoursToMidday = 12 - new Date().getUTCHours();
/** Long work goes back some hours, and a new day in it would be a line of its own. In these zones `-` is east. */
test.use({ timezoneId: `Etc/GMT${hoursToMidday > 0 ? '-' : '+'}${Math.abs(hoursToMidday)}` });

const flujo = flujoFor(test);

async function open(page: Page, demo: DemoName) {
  await openTalk(page, flujo.baseURL, demo);
  await expect(page.locator('[data-message]').first()).toBeVisible();
  await page.waitForTimeout(500);
}

const goOn = (page: Page) => page.evaluate(() => window.goOn());
const talk = (page: Page) => page.getByTestId('talk-scroller');
const isAtEnd = (page: Page) => expect.poll(() => page.evaluate(() => window.look.toEnd())).toBeLessThanOrEqual(1);

async function turnWheel(page: Page, by: number) {
  await talk(page).hover();
  await page.mouse.wheel(0, by);
  await expect.poll(async () => {
    const before = await talk(page).evaluate(node => node.scrollTop);
    await page.evaluate(() => window.look.pictures(4));
    return await talk(page).evaluate(node => node.scrollTop) - before;
  }).toBe(0);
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
      const shown = [...scroller().querySelectorAll<HTMLElement>('[data-message]')];
      most = Math.max(most, shown.length);
      const before = read.size;
      shown.flatMap(element => element.dataset.message!.split(' ')).forEach(message => read.add(message));
      if (read.size === before) await pictures(10);
    }
    return { jumps, most };
  });
  expect(way.jumps).toEqual([]);
  expect(way.most).toBeLessThan(1000);
  await expect(focused).toHaveAttribute('data-message', id!);
});

test('messages the person sees never leave the page while they scroll up unevenly', async ({ page }) => {
  await open(page, 'pages');
  await turnWheel(page, -600);
  const lost = await page.evaluate(async () => {
    const { scroller, pictures } = window.look;
    const visible = () => [...scroller().querySelectorAll<HTMLElement>('[data-message]')].filter(element => {
      const { top, bottom } = element.getBoundingClientRect();
      const view = scroller().getBoundingClientRect();
      return bottom > view.top && top < view.bottom;
    }).map(element => element.dataset.message);
    const gone: unknown[] = [];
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
    const lines = [...window.look.scroller().querySelectorAll<HTMLElement>('button[aria-expanded]:not([aria-haspopup])')];
    lines.find(line => line.getBoundingClientRect().top > top)!.dataset.pressed = '';
    lines.findLast(line => line.getBoundingClientRect().bottom < top)!.dataset.above = '';
  });
  const pressed = page.locator('[data-pressed]');
  const places = async (press: () => Promise<unknown>) => {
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
    expect(await places(() => page.locator('[data-above]').evaluate((line: HTMLElement) => line.click()))).toHaveLength(1);
    await expect(page.locator('[data-above]')).toHaveAttribute('aria-expanded', isOpen);
  }
});

test('the keyboard shows the full words of a cut step, until Escape or until the step is open and says them itself', async ({ page }) => {
  test.skip(page.viewportSize()!.width > 1000, 'No step of this talk is cut on a wide page.');
  await open(page, 'long');
  await page.getByRole('button', { name: /10,000 actions/ }).click();
  await expect.poll(() => page.locator('li > button[aria-expanded]').count()).toBeGreaterThan(10);
  await page.keyboard.press('Tab');
  await page.evaluate(() => {
    const steps = [...window.look.scroller().querySelectorAll<HTMLElement>('li > button[aria-expanded="false"]')];
    steps.findLast(step => [...step.querySelectorAll('span')].some(({ scrollWidth, clientWidth }) => clientWidth > 0 && scrollWidth > clientWidth + 1))!.dataset.cut = '';
  });
  const step = page.locator('[data-cut]');
  const hint = page.getByRole('tooltip');
  await step.focus();
  await expect(hint).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(hint).toHaveCount(0);
  await step.blur();
  await step.focus();
  await expect(hint).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(step).toHaveAttribute('aria-expanded', 'true');
  await expect(hint).toHaveCount(0);
});

test('another size of the window, like the keyboard of a phone, keeps the line and the end', async ({ page }) => {
  await open(page, 'pages');
  await isAtEnd(page);
  const { width, height } = page.viewportSize()!;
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
  let arrive: () => void = () => undefined;
  const arrived = new Promise<void>(resolve => { arrive = resolve; });
  await page.route('**/icons/app-192.png?*', async route => {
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

test('200 words a second in a chat with 100,000 messages: no pause, and the end stays in view', async ({ page }) => {
  await open(page, 'huge');
  await isAtEnd(page);
  await page.evaluate(() => {
    const { scroller, watch } = window.look;
    window.stopLooking = watch(scroller().firstElementChild!, (rect, column) => rect.bottom - column.bottom <= 1);
    window.said = [];
    new MutationObserver(() => window.said.push(performance.now()))
      .observe(document.querySelector('[role="log"]')!, { childList: true, characterData: true, subtree: true });
  });
  const work = await workWithoutBreak(page, async () => {
    void window.goOn();
    const isWritten = () => [...window.look.scroller().querySelectorAll('[data-message]')].at(-1)!.textContent.includes('That is all of it.');
    while (!isWritten()) await new Promise(resolve => setTimeout(resolve, 250));
  });
  await expect(page.getByRole('button', { name: /actions/ }).last()).toBeVisible();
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

/** So many messages come from the server at once. */
const ONE_READING = 60;
const messagesOnThePage = (page: Page) => talk(page).locator('[data-message]').count();

test('10,000 steps for one question: the question and the answer at once, and the steps as the person comes to them', async ({ page }) => {
  await open(page, 'long');
  await isAtEnd(page);
  await expect(page.getByText('Go through all of the files.')).toBeVisible();
  await expect(page.getByText('I went through all of them.')).toBeVisible();
  await expect(page.getByText('Loading messages')).toHaveCount(0);
  const line = page.getByRole('button', { name: /10,000 actions/ });
  await expect(line).toHaveAttribute('aria-expanded', 'false');
  expect(await messagesOnThePage(page)).toBe(2);

  const work = await workWithoutBreak(page, async () => {
    const { scroller, pictures, watch } = window.look;
    const button = [...scroller().querySelectorAll('button')].find(({ textContent }) => textContent.includes('10,000 actions'))!;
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
  expect(await messagesOnThePage(page)).toBeGreaterThan(ONE_READING);
  expect(await messagesOnThePage(page)).toBeLessThan(1500);
});

for (const [demo, steps] of [['commands', '300'], ['many-commands', '10,000']] as const) {
  test(`${steps} steps of one kind are one line, and stay open while the person reads through them`, async ({ page }) => {
    let requests = 0;
    page.on('request', request => { requests += request.url().includes('/messages') ? 1 : 0; });
    await open(page, demo);
    await page.getByRole('button', { name: new RegExp(`${steps} actions`) }).click();
    const group = page.getByRole('button', { name: /^Ran \d+ commands/ });
    await expect(group).toHaveCount(1);
    await expect(group).toHaveText(/more actions in between/);
    expect(await group.evaluate(line => [line, ...line.querySelectorAll('span')].filter(part => part.scrollWidth > part.clientWidth).map(part => part.textContent))).toEqual([]);
    const before = requests;
    const [line] = await placesOfFirstVisible(page, () => page.waitForTimeout(5_000));
    expect(line).toBeDefined();
    expect(requests).toBe(before);
    expect(before).toBeLessThan(6);
    await expect(group).toHaveCount(1);

    await group.click();
    const closed = page.getByRole('button', { name: /^Ran \d+ commands/, expanded: false });
    for (const by of [-4000, 4000]) {
      for (let turn = 0; turn < 15; turn += 1) {
        await turnWheel(page, by);
        await expect(closed).toHaveCount(0);
      }
    }
  });
}

test('2,000 more steps in live work that has 10,000: no pause, and only the last ones on the page', async ({ page }) => {
  await open(page, 'work');
  await isAtEnd(page);
  await expect(page.getByText('Go through all of the files.')).toBeVisible();
  await expect(page.getByRole('button', { name: /9,99\d earlier actions/ })).toBeVisible();
  const work = await workWithoutBreak(page, async () => {
    void window.goOn();
    const isDone = () => window.look.scroller().textContent.includes('I went through all of them.');
    while (!isDone()) await new Promise(resolve => setTimeout(resolve, 250));
  });
  test.info().annotations.push({ type: 'pauses', description: `2,000 live steps: ${work.length} tasks, longest ${work.slice(0, 5).join(', ')} ms` });
  expect(work[0]).toBeLessThanOrEqual(50);
  await expect(page.getByRole('button', { name: /12,000 actions/ })).toBeVisible();
  await isAtEnd(page);
  expect(await messagesOnThePage(page)).toBe(2);
});

test('the button to the end also leads to the last own message and to the beginning', async ({ page }) => {
  await open(page, 'pages');
  await isAtEnd(page);
  await turnWheel(page, -6_000);
  const goTo = async (place: string) => {
    await page.getByRole('button', { name: 'Go to the end' }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: place }).click();
  };
  await goTo('Go to my last message');
  await expect(page.getByText(/^Question 5000:/)).toBeInViewport();
  await turnWheel(page, -6_000);
  await goTo('Go to the beginning');
  await expect(page.getByText(/^Question 1:/)).toBeInViewport();
});

test('code is wider than the text where the window has the room, and the person makes the whole chat wider', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await open(page, 'rich');
  const widthOf = (what: Locator) => what.evaluate(element => Math.round(element.getBoundingClientRect().width));
  const text = page.getByText('Three things matter here');
  const code = page.locator('[data-message] div:has(> [data-text-block] > code)').last();
  const field = page.locator('textarea').first();
  const [words, lines] = [await widthOf(text), await widthOf(code)];
  expect(words).toBeLessThan(800);
  expect(lines).toBeGreaterThan(words + 200);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);

  await page.locator('[data-chat] header [aria-haspopup="menu"]').click();
  await page.getByRole('menuitem', { name: 'View' }).click();
  await page.getByRole('menuitemradio', { name: 'The whole window' }).click();
  await expect.poll(() => widthOf(text)).toBeGreaterThan(1400);
  expect(await widthOf(field)).toBeGreaterThan(1400);
  await page.reload();
  await expect.poll(() => widthOf(text)).toBeGreaterThan(1400);
});

test('the answer stands still when it is finished', async ({ page }) => {
  await open(page, 'stream');
  await goOn(page);
  const places = await page.evaluate(async () => {
    const { scroller, pictures, watch } = window.look;
    const last = () => [...scroller().querySelectorAll('p')].at(-1);
    while (!last()?.textContent.includes('That is all of it.')) await pictures(1);
    const stop = watch(last()!);
    await new Promise(resolve => setTimeout(resolve, 2500));
    return stop();
  });
  await expect(page.getByRole('button', { name: /actions/ }).last()).toHaveAttribute('aria-expanded', 'false');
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
  await page.evaluate(() => getSelection()!.selectAllChildren(window.look.firstVisible('p, li, tr')));
  expect(await placesOfFirstVisible(page, () => page.waitForTimeout(1000))).toHaveLength(1);
  await expect(button).toBeVisible();

  await button.evaluate((node: HTMLElement) => node.click());
  expect(await page.evaluate(() => getSelection()!.isCollapsed)).toBe(false);
  await expect(button).toHaveCount(0);
  await page.waitForTimeout(500);
  await isAtEnd(page);
  await page.evaluate(() => getSelection()!.empty());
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
  const actions = mine.getByRole('toolbar', { name: 'Message actions' });
  await expect(actions).toHaveCount(0);
  await mine.hover();
  await actions.getByRole('button', { name: 'Copy' }).click();
  await expect(actions.getByText('Copied')).toBeAttached();
  await actions.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Leave out for the AI' }).click();
  await expect(mine.getByText('The AI does not see this message')).toBeVisible();
  await expect(page.getByRole('menu')).toHaveCount(0);

  await page.getByRole('listitem').filter({ hasText: 'Done. The build now takes' }).focus();
  await expect(actions).toHaveCount(0);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(mine).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(actions.getByRole('button', { name: 'Copy' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Change your message')).toBeFocused();

  const phone = await browser.newContext({ viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true, locale: 'en-US' });
  try {
    const screen = await phone.newPage();
    await open(screen, 'short');
    const answer = screen.getByRole('listitem').filter({ hasText: 'Done. The build now takes' });
    await answer.tap();
    await answer.getByRole('button', { name: 'Copy' }).tap();
    await expect(answer.getByText('Copied')).toBeAttached();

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
    await expect(screen.getByRole('toolbar', { name: 'Message actions' })).toHaveCount(0);
  } finally {
    await phone.close();
  }
});

test('helpers show their work inside the step that asked them, as deep as it goes', async ({ page }) => {
  await open(page, 'helpers');
  const writer = page.getByRole('button', { name: /^Helper writer is working/ });
  await writer.click();
  await expect(page.getByText('Running npm test')).toBeVisible();
  await expect(page.getByText('stopped')).toHaveCount(0);

  await page.getByRole('button', { name: /^Worked/ }).click();
  await page.getByRole('button', { name: /^Asked helper researcher/ }).click();
  await page.getByRole('button', { name: /^Asked helper tester/ }).click();
  await expect(page.getByText('Ran npm test')).toBeVisible();
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`text, tables and code fit at every width and at 200 % (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.route('**/api/storage?*', async route => {
      const isTheme = new URL(route.request().url()).searchParams.get('key') === 'theme';
      await (isTheme ? route.fulfill({ json: { value: colorScheme } }) : route.continue());
    });
    await open(page, 'rich');
    const { width, height } = page.viewportSize()!;
    for (const size of [{ width, height }, { width: width / 2, height: height / 2 }]) {
      await page.setViewportSize({ width: Math.max(size.width, 320), height: size.height });
      await expect.poll(() => talk(page).evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    }
    await page.setViewportSize({ width, height });
    const code = page.locator('pre');
    expect(await code.evaluate(node => node.scrollWidth - node.clientWidth)).toBeGreaterThan(0);

    const arabic = page.locator('p', { hasText: 'مرحبا' });
    expect(await arabic.evaluate(node => getComputedStyle(node).direction)).toBe('rtl');
    // The menu beside the talk comes back a moment after the window is wide again, and moves the column.
    await expect(async () => {
      const [turn, mine, answer] = await Promise.all([page.locator('[data-turn]').first(),
        page.getByText('Show me everything'), page.getByText('Three things matter here')].map(placeOf));
      expect(turn.width).toBeLessThanOrEqual(760);
      expect(mine.x + mine.width).toBeGreaterThan(turn.x + turn.width * 0.8);
      expect(answer.x).toBeLessThan(turn.x + 40);
    }).toPass();
    const contrast = await page.getByText('Three things matter here').evaluate(node => {
      const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      const lightness = (color: string) => {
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
