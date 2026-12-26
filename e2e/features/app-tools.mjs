import { expect } from '@playwright/test';

/** Opens an app from its row with the keyboard, as a keyboard or screen reader user must. Its details are the answer. */
export async function openApp(page, name) {
  await page.getByRole('main').getByRole('link', { name }).focus();
  await page.keyboard.press('Enter');
  const app = page.getByRole('region', { name, exact: true });
  await expect(app).toBeVisible();
  return app;
}

/** All tools of an app, in the order it lists them. `words` is what the buttons of the page say. */
export async function toolsOf(app, words = { unfold: 'What it can do, one by one', showAll: /^Show all /, open: 'Try' }) {
  const fold = app.getByRole('button', { name: words.unfold, exact: true });
  if (await fold.getAttribute('aria-expanded') === 'false') await fold.click();
  const showAll = app.getByRole('button', { name: words.showAll });
  const tries = app.getByRole('button', { name: new RegExp(`^${words.open}[:：]`) });
  await expect(tries.first()).toBeVisible();
  if (await showAll.count()) await showAll.click();
  return tries;
}

/** The form of one tool, open to try. */
export async function openTool(app, name) {
  await toolsOf(app);
  await app.getByRole('button', { name: `Try: ${name}`, exact: true }).focus();
  await app.page().keyboard.press('Enter');
  const tool = app.getByRole('listitem').filter({ has: app.page().getByRole('button', { name: `Close: ${name}`, exact: true }) });
  await expect(tool).toBeVisible();
  return { form: tool, run: tool.getByRole('button', { name: 'Try', exact: true }) };
}
