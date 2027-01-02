// What one person's browser goes through that no person should: a request FLUJO refuses, a window in the way, a red
// line. Opens every page, and presses every button that a page offers.
import { runStep } from '../flujo-drive.mjs';

const REFUSED = [401, 403, 423];
const SETTINGS = ['general', 'notifications', 'access', 'storage', 'people', 'running'];

export const PAGES = [
  '/', '/flows', '/flows?new=agent', '/automation/triggers', '/mcp', '/dashboard', '/models', '/statistics', '/meetings', '/packages', '/harness', '/world', '/docs',
  ...SETTINGS.map((group) => `/settings?section=${group}`),
];

/** Pages that are a window of their own over another page. */
const IS_A_WINDOW = ['/flows?new=agent', '/packages'];

/** Keeps every request of this page that FLUJO refused, until `take` hands them over. */
export function watchRefusals(page) {
  let refused = [];
  page.on('response', (response) => {
    const { pathname } = new URL(response.url());
    if (REFUSED.includes(response.status())) refused.push(`${response.request().method()} ${pathname} (${response.status()})`);
  });
  return () => {
    const seen = [...new Set(refused)];
    refused = [];
    return seen;
  };
}

const nothing = () => {};

/** What stands in the way on this page right now: windows, and lines that say something went wrong. */
async function obstacles(page, route) {
  const windows = IS_A_WINDOW.includes(route) ? [] : await page.getByRole('dialog').filter({ visible: true }).allInnerTexts();
  const lines = await page.locator('.MuiAlert-colorError, [role="alert"]:not(.MuiAlert-colorInfo, .MuiAlert-colorSuccess, #__next-route-announcer__)').filter({ visible: true }).allInnerTexts();
  return [...windows.map((text) => `window "${text}"`), ...lines.filter((text) => text.trim()).map((text) => `red line "${text}"`)]
    .map((text) => text.replace(/\s+/g, ' ').slice(0, 200));
}

/** Opens every page as this person, and throws what they met on the way. */
export async function openEveryPage({ page, baseUrl, inWorkspace, pages = PAGES, lineOnTop }) {
  const taken = watchRefusals(page);
  const problems = [];
  for (const route of pages) {
    await runStep(page, { do: 'goto', route: inWorkspace(route) }, baseUrl, nothing);
    if (!await page.getByText(lineOnTop).count()) problems.push(`${route}: the line "${lineOnTop}" is missing`);
    problems.push(...[...taken(), ...await obstacles(page, route)].map((problem) => `${route}: ${problem}`));
  }
  if (problems.length) throw new Error(problems.join(' · '));
}

const CHANGES = ['textbox', 'spinbutton', 'combobox', 'checkbox', 'switch', 'radio', 'slider'];
/** Chooses which entries of a list are shown. */
const LOOKS = 'Show';

/** Opens pages with one thing on them, each with a text that tells it is there, and throws every field this person could still change. */
export async function seeThatFieldsAreOff({ page, baseUrl, inWorkspace, pages }) {
  const problems = [];
  for (const [route, text] of pages) {
    await runStep(page, { do: 'goto', route: inWorkspace(route) }, baseUrl, nothing);
    await runStep(page, { do: 'expect-text', text }, baseUrl, nothing);
    for (const role of CHANGES) {
      const open = page.locator('main').getByRole(role, { disabled: false }).filter({ visible: true });
      const names = await open.evaluateAll((fields) => fields
        .filter((field) => field.getAttribute('aria-readonly') !== 'true')
        .map((field) => field.getAttribute('aria-label') ?? field.labels?.[0]?.textContent ?? field.outerHTML.slice(0, 100)));
      problems.push(...names.filter((name) => name !== LOOKS).map((name) => `${route}: "${name}" can be changed`));
    }
  }
  if (problems.length) throw new Error(problems.join(' · '));
}

/** What ends the visit, and the big tutorial, which then stands in front of every page until it is done. */
const STOPS_THE_WALK = /^(Sign out|Turn off sign-in|Start$)/;
const SETTLES_MS = 700;

async function namesOf(buttons) {
  const names = await buttons.evaluateAll((elements) => elements
    .filter((element) => element.checkVisibility() && !element.disabled && element.getAttribute('aria-disabled') !== 'true')
    .map((element) => (element.getAttribute('aria-label') ?? element.textContent ?? '').replace(/\s+/g, ' ').trim()));
  return [...new Set(names.filter((name) => name && !STOPS_THE_WALK.test(name)))];
}

/**
 * Opens every page and presses every button it offers, and every entry of the menus they open, each on a freshly
 * opened page. Throws what ended in a refusal. A button that asks something first is pressed, its question is not answered.
 */
export async function pressWhatIsOffered({ page, baseUrl, inWorkspace, pages = PAGES, log = nothing }) {
  const taken = watchRefusals(page);
  const pressed = new Set();
  const problems = [];
  const open = (route) => runStep(page, { do: 'goto', route: inWorkspace(route) }, baseUrl, nothing);
  const press = async (route, path) => {
    await open(route);
    taken();
    for (const { role, name } of path) {
      const button = page.getByRole(role, { name, exact: true }).filter({ visible: true }).first();
      if (!await button.count()) return [];
      await button.click({ timeout: 10_000 }).catch(() => log(`${route}: "${name}" could not be pressed`));
      await page.waitForTimeout(SETTLES_MS);
    }
    problems.push(...taken().map((refusal) => `${route}: "${path.map(({ name }) => name).join('" → "')}" ended in ${refusal}`));
    return namesOf(page.getByRole('menuitem'));
  };
  for (const route of pages) {
    taken();
    await open(route);
    problems.push(...taken().map((refusal) => `${route}: opening it ended in ${refusal}`));
    const names = (await namesOf(page.locator('main, [role="dialog"]').getByRole('button'))).filter((name) => !pressed.has(name));
    log(`${route}: ${names.length} buttons`);
    for (const name of names) {
      pressed.add(name);
      const button = { role: 'button', name };
      for (const entry of await press(route, [button])) await press(route, [button, { role: 'menuitem', name: entry }]);
    }
  }
  if (problems.length) throw new Error(problems.join(' · '));
  return pressed.size;
}
