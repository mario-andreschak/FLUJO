import { test, expect, type Page } from '@playwright/test';
import { flujoFor } from '../support/flujo';
import { serveChatPage } from '../support/chatStandIn';
import { createDemoServer, type DemoStart } from '../support/start/demoServer';
import { startDemos } from '../support/start/demos';
import { createInstallation } from '../support/start/installation';
import { cutOff } from './page-checks';

const flujo = flujoFor(test);

const box = (page: Page) => page.getByLabel('Message', { exact: true });

async function open(page: Page, demo: keyof typeof startDemos) {
  const { chat, ...start }: DemoStart & { chat?: string } = startDemos[demo];
  const served = await serveChatPage(createDemoServer(start), createInstallation({ isNew: demo === 'first' }));
  page.once('close', () => { void served.close(); });
  await served.use(page);
  await page.goto(`${flujo.baseURL}/${chat ? `chat?conversation=${chat}` : ''}`);
  await expect(page.locator('textarea').first()).toBeVisible();
}

test('from the first visit to the first answer it takes two clicks', async ({ page }) => {
  await open(page, 'first');
  await box(page).fill('What is in this folder?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Who should answer?' })).toBeFocused();
  await expect(box(page)).toHaveValue('What is in this folder?');
  await page.getByRole('button', { name: 'Claude: Use and send' }).click();
  await expect(page.getByText('Claude Sonnet: What is in this folder?')).toBeVisible();
});

test('the message box stays where it is, whatever comes and goes around it', async ({ page }) => {
  await open(page, 'first');
  const top = () => box(page).evaluate(field => field.getBoundingClientRect().top);
  const first = await top();
  await expect(page.getByRole('group', { name: 'Examples' })).toBeVisible();
  expect(await top()).toBe(first);
  await box(page).fill('Hello');
  await expect(page.getByRole('group', { name: 'Examples' })).toHaveCount(0);
  expect(await top()).toBe(first);
  await page.getByRole('button', { name: 'Who answers: Choose an AI' }).click();
  await expect(page.getByRole('button', { name: 'Claude: Use', exact: true })).toBeVisible();
  expect(await top()).toBe(first);
});

test('the whole way to a connected AI works with the keyboard, and the words are still there', async ({ page }) => {
  await open(page, 'first');
  await box(page).fill('Hello');
  await page.getByRole('button', { name: 'Send', exact: true }).focus();
  await page.keyboard.press('Enter');
  const another = page.getByRole('button', { name: 'Connect', exact: true });
  await another.focus();
  await page.keyboard.press('Enter');

  const sheet = page.getByRole('dialog', { name: 'Connect an AI' });
  await sheet.getByRole('button', { name: /^OpenRouter/ }).focus();
  await page.keyboard.press('Enter');
  await expect(sheet.getByRole('button', { name: 'Back' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(sheet.getByRole('button', { name: /^OpenRouter/ })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(another).toBeFocused();

  await page.getByRole('button', { name: 'Google Antigravity: Use and send' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Gemini: Hello')).toBeVisible();
});

test('a changed setup counts for the next message', async ({ page }) => {
  await open(page, 'setup');
  await page.getByRole('button', { name: 'Who answers: Claude Sonnet' }).click();
  await page.getByRole('button', { name: 'Whole setup' }).click();
  const sheet = page.getByRole('dialog', { name: 'Setup of this chat' });
  await sheet.getByRole('button', { name: /^Who answers/ }).click();
  await sheet.getByRole('button', { name: /^Mail helper/ }).click();
  await expect(sheet.getByRole('button', { name: /^Who answers Mail helper/ })).toBeFocused();
  await page.keyboard.press('Escape');
  await box(page).fill('Sort my mail');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Mail helper: Sort my mail')).toBeVisible();
});

for (const { locale, colorScheme } of [{ locale: 'de-DE', colorScheme: 'light' }, { locale: 'fr-FR', colorScheme: 'dark' }] as const) {
  test(`no text is cut at any width and at 200 % (${locale}, ${colorScheme})`, async ({ browser }, { project }) => {
    const { width, height } = project.use.viewport!;
    for (const viewport of [{ width, height }, { width: Math.max(width / 2, 320), height: height / 2 }]) {
      const context = await browser.newContext({ viewport, locale, colorScheme, reducedMotion: 'reduce' });
      const page = await context.newPage();
      for (const demo of ['start', 'first', 'setup', 'agent'] as const) {
        await open(page, demo);
        const field = page.locator('textarea').first();
        await field.fill('Hallo');
        await expect.poll(() => cutOff(page)).toEqual([]);
        await page.locator('main button[aria-haspopup=dialog]:not([data-menu-button])').first().click();
        const choices = demo === 'first' ? page.locator('#who-should-answer ~ ul') : page.getByRole('dialog');
        await expect(choices).toBeVisible();
        await expect.poll(() => cutOff(page)).toEqual([]);
        await choices.getByRole('button').last().click();
        const sheet = page.getByRole('dialog').filter({ has: page.locator('[data-page]') });
        await expect(sheet).toBeVisible();
        await expect.poll(() => cutOff(page)).toEqual([]);
        const rows = sheet.locator('[data-page]:not([hidden]) button');
        for (let index = 0; index < await rows.count(); index += 1) {
          const opens = await sheet.locator('[data-page]').count();
          await rows.nth(index).click();
          if (await sheet.locator('[data-page]').count() === opens) continue;
          await expect.poll(() => cutOff(page)).toEqual([]);
          await sheet.locator('[data-page]:not([hidden]) button').first().click();
        }
      }
      await context.close();
    }
  });
}
