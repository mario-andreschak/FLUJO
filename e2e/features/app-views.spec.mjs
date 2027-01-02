import { test, expect } from '@playwright/test';
import { openFlujoWithViews } from '../support/flujoWithViews.mjs';

let flujo;

test.beforeAll(async () => {
  test.setTimeout(5 * 60_000);
  flujo = await openFlujoWithViews();
  await flujo.chatSays('first', 'Please show Alpha');
  await flujo.chatSays('first', 'Please show Beta');
  await flujo.chatSays('second', 'Just say hello');
});
test.afterAll(() => flujo?.close());

const isPhone = page => page.viewportSize().width < 600;
/** The page of an app inside its two frames: the one that can be seen in this part of the window. */
const appIn = part => part.locator('section:not([data-away]) > [data-view] iframe').contentFrame().locator('iframe').contentFrame();
const talk = page => page.getByTestId('talk-scroller');
const messageBox = page => page.getByRole('textbox', { name: 'Message' });
const openChat = async (page, id) => {
  await page.goto(`${flujo.baseURL}/chat?conversation=${id}`);
  await expect(messageBox(page)).toBeVisible();
};
const openCard = (page, number) => page.getByRole('button', { name: 'Open', exact: true }).nth(number).click();
/** Chooses in the menu of the view that can be seen. */
const choose = async (page, entry) => {
  await page.locator('[data-side], section', { has: page.locator('[data-view]') })
    .getByRole('button', { name: /^More for / }).filter({ visible: true }).first().click();
  await page.getByRole('menu').getByText(entry, { exact: true }).click();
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
  for (const [entry, name] of [['On the right', 'right'], ['Above the talk', 'top'], ['On the left', 'left'], ['Below the talk', 'bottom']]) {
    await choose(page, entry);
    await expect(side(page, name)).toBeVisible();
    await wasMoved(page);
    await expect(app.getByText('Place: pip')).toBeVisible();
    await shot(page, name);
  }
  await choose(page, 'Full screen');
  await expect(app.getByText('Place: fullscreen')).toBeVisible();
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
    await expect(appIn(talk(page)).getByText('Shows: ')).toBeVisible();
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

  await appIn(first).getByLabel('Words').click();
  await expect.poll(async () => await rank(first) > await rank(second)).toBe(true);
  await appIn(second).getByLabel('Words').click();
  await expect.poll(async () => await rank(second) > await rank(first)).toBe(true);
  await second.getByRole('button', { name: 'Fold away' }).click();
  await expect.poll(async () => (await second.boundingBox()).height).toBeLessThan(60);
  await shot(page, 'window-folded');
});

test('no view beside the chat covers the message box, however large the window is', async ({ page }) => {
  const phone = isPhone(page);
  await openChat(page, 'first');
  await openCard(page, 0);
  /** Whatever somebody points at inside the box belongs to the box itself. */
  const isFree = () => page.locator('[data-tour="chat-input"]').evaluate(box => {
    const { top, left, right, bottom, width, height } = box.getBoundingClientRect();
    const points = [0.03, 0.25, 0.5, 0.75, 0.97].flatMap(x => [0.15, 0.5, 0.85].map(y => document.elementFromPoint(left + width * x, top + height * y)));
    return top >= 0 && left >= 0 && Math.floor(right) <= innerWidth && Math.floor(bottom) <= innerHeight
      && width > 250 && points.every(element => box.contains(element));
  });
  const sizes = phone ? [[390, 844], [360, 640], [320, 568]] : [[1920, 1080], [1280, 720], [1024, 768], [900, 600], [768, 1024], [640, 700]];
  for (const place of phone ? ['Beside the chat'] : ['On the right', 'Below the talk', 'On the left', 'Above the talk']) {
    await choose(page, place);
    if (phone) await page.getByRole('button', { name: 'Back', exact: true }).click();
    for (const isFolded of phone ? [false] : [false, true]) {
      if (isFolded) await page.getByRole('button', { name: 'Fold away' }).click();
      await page.mouse.move(1, 1);
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        await expect.poll(isFree, { message: `${place}, ${isFolded ? 'folded' : 'open'}, ${width} x ${height}` }).toBe(true);
        if (isFolded || phone) await shot(page, `box-${place.split(' ').pop()}-${width}`);
      }
      await page.setViewportSize({ width: sizes[phone ? 0 : 1][0], height: sizes[phone ? 0 : 1][1] });
      if (isFolded) await page.getByRole('button', { name: 'Open again' }).click();
    }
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
  await expect(page.getByText('Below the talk', { exact: true })).toBeVisible();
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

test('on a phone a row leads to the views, which have the whole screen, and Back folds them', async ({ page }) => {
  test.skip(!isPhone(page), 'There is room beside the chat.');
  await openChat(page, 'first');
  await openCard(page, 0);
  await workIn(page);
  await shot(page, 'talk');
  await choose(page, 'Beside the chat');
  await goesOn(page);
  await expect(appIn(page).getByText('Place: fullscreen')).toBeVisible();
  await shot(page, 'whole-screen');
  await page.goBack();
  await expect(messageBox(page)).toBeVisible();
  await shot(page, 'row');
  await page.getByRole('button', { name: '1 view open' }).click();
  await goesOn(page);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByRole('button', { name: '1 view open' })).toBeVisible();
});
