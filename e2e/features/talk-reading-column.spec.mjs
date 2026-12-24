import { test, expect } from '@playwright/test';
import { createFeatureBrowserEnvironment } from '../../scripts/feature-surface-acceptance/browser-environment.mjs';

let environment;

async function messageTopInScroll(scroll, messageId) {
  return scroll.evaluate((node, id) => {
    const message = node.querySelector(`[data-message-id="${id}"]`);
    if (!message) throw new Error(`Message ${id} is not in the page window.`);
    return message.getBoundingClientRect().top - node.getBoundingClientRect().top;
  }, messageId);
}

test.beforeAll(async () => {
  environment = await createFeatureBrowserEnvironment({
    applicationRoot: process.env.FEATURE_BROWSER_APP_DIR,
  });
});

test.afterAll(async () => {
  if (!environment) return;
  try {
    await environment.verifyServerSelection();
  } finally {
    await environment.close();
  }
});

test('the reading column is calm, readable and reachable at every supported width', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(`${environment.baseURL}/chat/new?demo=short`);

  const column = page.getByTestId('talk-reading-column');
  await expect(page.getByRole('list', { name: 'Messages' })).toBeVisible();
  expect(await page.getByRole('listitem').count()).toBeGreaterThanOrEqual(4);
  expect((await column.boundingBox()).width).toBeLessThanOrEqual(760);

  const mine = page.getByTestId('message-u2');
  const answer = page.getByTestId('message-a2');
  const mineBox = await mine.boundingBox();
  const answerBox = await answer.boundingBox();
  expect(mineBox.x).toBeGreaterThan(answerBox.x);
  expect(answerBox.width).toBeGreaterThan(mineBox.width);
  await expect(page.getByText('New since your last visit', { exact: true })).toBeVisible();
  expect(await page.getByRole('separator').count()).toBeGreaterThanOrEqual(3);
  await expect(page.locator('[dir="rtl"]')).toContainText('مرحبا بالعالم');

  const work = page.getByRole('button', { name: /Worked .* steps/ }).last();
  await work.click();
  await expect(page.getByText('Researcher', { exact: true })).toBeVisible();
  await expect(page.getByText('Read notes.md', { exact: true })).toBeVisible();

  const actions = mine.locator('[role="group"][aria-label="Message actions"]');
  await expect(actions).toHaveCSS('visibility', 'hidden');
  await mine.hover();
  await expect(actions).toHaveCSS('visibility', 'visible');
  await answer.hover();
  await expect(actions).toHaveCSS('visibility', 'hidden');
  await mine.focus();
  await expect(actions).toHaveCSS('visibility', 'visible');
  await actions.getByRole('button', { name: 'Copy' }).click();
  await expect(page.getByTestId('last-message-action')).toHaveText('copy:u2');

  await mine.dispatchEvent('pointerup', { pointerType: 'touch', bubbles: true });
  await expect(actions).toHaveCSS('visibility', 'visible');
  await expect(mine.getByText(/\d{1,2}:\d{2}/)).toBeAttached();

  const code = answer.locator('pre').first();
  expect(await code.evaluate(node => node.scrollWidth >= node.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
});

test('older pages, folds and pictures do not move the first visible message or focus', async ({ page }, testInfo) => {
  await page.goto(`${environment.baseURL}/chat/new?demo=pages`);
  const scroll = page.getByTestId('talk-scroll');
  const firstOriginalId = await page.locator('[data-message-id]').first().getAttribute('data-message-id');
  const foldAnchorId = await page.locator('[data-message-id]').nth(3).getAttribute('data-message-id');
  const anchor = page.locator(`[data-message-id="${firstOriginalId}"]`);
  await scroll.dispatchEvent('wheel', { deltaY: -100 });
  await anchor.focus();
  await scroll.evaluate(node => {
    node.scrollTop = 1;
    node.dispatchEvent(new Event('scroll', { bubbles: true }));
  });
  const top = await anchor.evaluate(node => node.getBoundingClientRect().top);

  await expect.poll(async () => Number(await page.getByTestId('loaded-page-count').textContent()))
    .toBeGreaterThanOrEqual(2);
  await expect(anchor).toBeFocused();
  const afterLoad = await anchor.evaluate(node => node.getBoundingClientRect().top);
  expect(Math.abs(afterLoad - top)).toBeLessThanOrEqual(0.5);

  const foldAnchor = page.locator(`[data-message-id="${foldAnchorId}"]`);
  await foldAnchor.focus();
  await foldAnchor.evaluate(node => node.scrollIntoView({ block: 'start' }));
  await scroll.dispatchEvent('scroll');
  const foldAnchorTop = await messageTopInScroll(scroll, foldAnchorId);
  const fold = page.locator(`[data-message-id="${firstOriginalId}"]`)
    .locator('xpath=ancestor::*[@data-turn-id][1]')
    .getByRole('button', { name: /Worked / });
  await fold.evaluate(button => button.click());
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(async () => {
    const afterFold = await messageTopInScroll(scroll, foldAnchorId);
    return Math.abs(afterFold - foldAnchorTop);
  }).toBeLessThanOrEqual(0.5);

  const resized = testInfo.project.name === 'desktop'
    ? { width: 1000, height: 620 }
    : { width: 360, height: 420 };
  const beforeResize = await messageTopInScroll(scroll, foldAnchorId);
  await page.setViewportSize(resized);
  await expect.poll(async () => {
    const afterResize = await messageTopInScroll(scroll, foldAnchorId);
    return Math.abs(afterResize - beforeResize);
  }).toBeLessThanOrEqual(0.5);

  await page.goto(`${environment.baseURL}/chat/new?demo=picture`);
  const pictureAnchor = page.getByTestId('message-u2');
  const pictureScroll = page.getByTestId('talk-scroll');
  await pictureScroll.dispatchEvent('wheel', { deltaY: -100 });
  await pictureAnchor.evaluate(node => node.scrollIntoView({ block: 'start' }));
  await pictureScroll.dispatchEvent('scroll');
  const beforePicture = await messageTopInScroll(pictureScroll, 'u2');
  await expect(page.getByRole('img', { name: 'Generated picture' })).toBeVisible();
  await expect.poll(async () => {
    const afterPicture = await messageTopInScroll(pictureScroll, 'u2');
    return Math.abs(afterPicture - beforePicture);
  }).toBeLessThanOrEqual(0.5);
});

test('following stops when the reader moves up and resumes from the new-message button', async ({ page }) => {
  await page.goto(`${environment.baseURL}/chat/new?demo=stream`);
  const scroll = page.getByTestId('talk-scroll');
  await scroll.evaluate(node => {
    node.scrollTop = 0;
    node.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }));
    node.dispatchEvent(new Event('scroll', { bubbles: true }));
  });
  const anchor = page.locator('[data-message-id]').first();
  const before = await anchor.evaluate(node => node.getBoundingClientRect().top);

  await expect.poll(async () => Number(await page.getByTestId('stream-word-count').textContent()))
    .toBeGreaterThanOrEqual(200);
  const newButton = page.getByRole('button', { name: /↓ \d+ new/ });
  await expect(newButton).toBeVisible();
  expect(Number((await newButton.textContent()).match(/\d+/)?.[0])).toBeGreaterThan(0);
  await expect.poll(async () => {
    const after = await anchor.evaluate(node => node.getBoundingClientRect().top);
    return Math.abs(after - before);
  }).toBeLessThanOrEqual(0.5);

  await newButton.click();
  await expect.poll(() => scroll.evaluate(node => Math.round(node.scrollHeight - node.scrollTop - node.clientHeight))).toBeLessThanOrEqual(1);
  await expect(newButton).toHaveCount(0);
});

test('one hundred thousand messages stay paged and fast while the answer streams', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'The 360 px project is covered by the complete layout test.');
  await page.goto(`${environment.baseURL}/chat/new?demo=huge&autostart=0`);
  await expect(page.getByTestId('total-message-count')).toHaveText('100000');
  expect(await page.locator('[data-message-id]').count()).toBeLessThan(400);

  await page.evaluate(() => {
    window.__talkLongTasks = [];
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) window.__talkLongTasks.push(entry.duration);
    });
    observer.observe({ type: 'longtask', buffered: false });
    window.__talkLongTaskObserver = observer;
  });
  await page.getByRole('button', { name: 'Start fast answer' }).click();
  await expect.poll(async () => Number(await page.getByTestId('stream-word-count').textContent()), {
    timeout: 6000,
  }).toBeGreaterThanOrEqual(400);

  const durations = await page.evaluate(() => {
    window.__talkLongTaskObserver.disconnect();
    return window.__talkLongTasks;
  });
  expect(Math.max(0, ...durations)).toBeLessThanOrEqual(50);
  expect(await page.locator('[data-message-id]').count()).toBeLessThan(400);
});

test('screen-reader announcements are sentence paced and dark reduced-motion zoom stays usable', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.route('**/api/storage?*', async route => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('key') === 'theme') {
      await route.fulfill({ json: { value: 'dark' } });
      return;
    }
    await route.continue();
  });
  await page.goto(`${environment.baseURL}/chat/new?demo=huge&autostart=0`);
  await expect(page.locator('html')).toHaveClass(/dark-theme/);

  const announcer = page.getByTestId('talk-announcer');
  await expect(announcer).toBeAttached();
  await expect(page.getByTestId('start-fast-answer')).toBeAttached();
  const changes = await announcer.evaluate(async (status) => {
    let count = 0;
    const observer = new MutationObserver(() => { count += 1; });
    observer.observe(status, { childList: true, characterData: true, subtree: true });
    document.querySelector('[data-testid="start-fast-answer"]').click();
    await new Promise(resolve => setTimeout(resolve, 4200));
    observer.disconnect();
    return count;
  });
  expect(changes).toBeLessThanOrEqual(2);

  await page.evaluate(() => { document.documentElement.style.zoom = '2'; });
  const scroll = page.getByTestId('talk-scroll');
  expect(await scroll.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await expect(page.getByTestId('running-mark').locator('i')).toHaveCSS('animation-duration', '0s');
  const colors = await page.getByTestId('talk-column').evaluate(node => {
    const style = getComputedStyle(node);
    return [style.backgroundColor, style.color];
  });
  expect(colors[0]).not.toBe('rgba(0, 0, 0, 0)');
  expect(colors[0]).not.toBe(colors[1]);
});
