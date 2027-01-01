import { expect, type Page, type Request } from '@playwright/test';
import { stillness } from './cutTexts';

const OPENERS = 'button, [role="button"], [role="combobox"], [role="tab"]';
/** A fold opens in its own place. The details of a chat open beside the chat or over it, so they are a place of their own. */
const FOLDS = 'button[aria-expanded="false"]:not([aria-haspopup], [role="combobox"], [aria-controls="chat-details"])';
const SHEETS = '[role="dialog"], [role="alertdialog"]';
const MENU_ITEMS = '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]';
const CANNOT_BE_PRESSED = ':disabled, [aria-disabled="true"], [aria-selected="true"], [aria-expanded="true"]';
/** A menu of a sheet of a page is the last thing the walk opens. */
const DEPTH = 3;
const IS_GONE = 'it is not there any more';

/** What lies on top: a menu, a list or a sheet, or the page itself when nothing is open. */
interface Place {
  path: string;
  isOpened: boolean;
  /** Two that have the same name are the same place, whatever opened them. */
  name: string;
  /** What can be pressed here. Of rows that are alike, and of names that differ by a number, there is one. */
  buttons: string[];
  /** Everything above in one line: whoever looked at it once has seen it. */
  look: string;
}

/** Says what lies on top now, and marks its buttons by their number. */
const placeNow = (page: Page, within: string): Promise<Place> => page.evaluate(([openers, sheets, items, unpressable, inside]) => {
  const all = (what: string, from: ParentNode = document) => [...from.querySelectorAll<HTMLElement>(what)];
  const kindOf = (text = '') => text.replaceAll('\u200b', '').trim().split('\n')[0].trim().replace(/\d+/g, '#').slice(0, 60);
  const isThere = (element: Element) => element.checkVisibility({ visibilityProperty: true }) && !element.closest('[inert]');
  const labelOf = (element: HTMLElement) => element.getAttribute('aria-label')
    || (element.getAttribute('aria-labelledby') ?? '').split(' ').map(id => document.getElementById(id)?.innerText ?? '').join(' ').trim();
  const isLikeTheFirst = (element: Element) => (
    element.closest('li, [role="listitem"], [role="row"]')?.previousElementSibling?.querySelector(openers) != null);

  const opened = all(`${sheets}, [role="menu"], [role="listbox"]`)
    .filter(layer => isThere(layer) && !(layer.matches('[role="listbox"]') && layer.parentElement?.closest(`main, ${sheets}`))).at(-1);
  const isMenu = opened?.matches('[role="menu"]') ?? false;
  all('[data-opener]').forEach(element => { delete element.dataset.opener; });
  const found = [...new Set((opened ? [opened] : all(inside)).flatMap(part => all(isMenu ? items : openers, part)))]
    .filter(element => isThere(element) && !element.matches(unpressable) && (isMenu || !isLikeTheFirst(element)));
  const buttons: string[] = [];
  for (const element of found) {
    const name = kindOf(element.getAttribute('aria-label') || element.innerText) || element.getAttribute('role') || 'button';
    if (buttons.includes(name)) continue;
    element.dataset.opener = String(buttons.length);
    buttons.push(name);
  }
  const nameOf = (layer: HTMLElement) => kindOf(labelOf(layer)) || (isMenu ? buttons.join(' ')
    : kindOf(all('h1, h2, h3', layer)[0]?.innerText) || layer.innerText.replaceAll('\n', ' ').slice(0, 200));
  const name = opened ? nameOf(opened) : '';
  const path = window.location.pathname;
  return { path, isOpened: opened !== undefined, name, buttons, look: JSON.stringify([path, name, buttons]) };
}, [OPENERS, SHEETS, MENU_ITEMS, CANNOT_BE_PRESSED, within] as const);

/**
 * Waits until a page has got everything it asked for and nothing moves any more. An answer that takes longer than
 * `patienceMs` belongs to what FLUJO keeps open all the time, such as the news of all chats: nobody waits for it again.
 */
export function settledIn(page: Page, patienceMs = 2_000): () => Promise<void> {
  const asked = new Map<Request, number>();
  const staysOpen = new Set<string>();
  const pathOf = (request: Request) => new URL(request.url()).pathname;
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) asked.clear();
    asked.set(request, Date.now());
  });
  const hasEnded = (request: Request) => { asked.delete(request); };
  page.on('requestfinished', hasEnded);
  page.on('requestfailed', hasEnded);
  const isWaiting = () => {
    for (const [request, since] of asked) if (Date.now() - since > patienceMs) staysOpen.add(pathOf(request));
    return [...asked.keys()].some(request => !staysOpen.has(pathOf(request)));
  };
  return async () => {
    await page.waitForLoadState('domcontentloaded');
    do await stillness(page); while (isWaiting());
  };
}

/** Opens what is folded, and the folds inside. */
async function unfold(page: Page, within: string) {
  const openFolds = () => page.evaluate(([folds, inside]) => {
    const closed = [...new Set([...document.querySelectorAll<HTMLElement>(inside)].flatMap(part => [...part.querySelectorAll<HTMLElement>(folds)]))]
      .filter(fold => fold.checkVisibility({ visibilityProperty: true }) && !fold.closest('[inert]') && !fold.matches(':disabled, [aria-disabled="true"]'));
    closed.forEach(fold => fold.click());
    return closed.length;
  }, [FOLDS, within] as const);
  let before = 0;
  for (let count = await openFolds(); count > 0 && count !== before; count = await openFolds()) {
    before = count;
    await stillness(page);
  }
}

interface Walk {
  /** Opens the page like the first visit, whatever happened in this window before. */
  open: () => Promise<void>;
  /** Everything the page asked for has come: `settledIn(page)`. */
  settled: () => Promise<void>;
  /** Where the folds and the buttons are that this walk opens. */
  within?: string;
  look: (where: string) => Promise<void>;
  /** A button could not be pressed, so nobody looked at what it opens. */
  notPressed: (where: string, why: string) => void;
  /** What was opened before, also by another window or at another address of the same page. It is not opened twice. */
  seen: Set<string>;
  /** From now on nothing that is pressed changes anything. */
  onlyLook: (isOn: boolean) => void;
}

/** Why Playwright could not press it, in one line. */
const whyNot = ({ message }: Error) => {
  const lines = message.replace(/\u001b\[[0-9;]*m/g, '').split('\n').map(line => line.trim());
  return lines.find(line => /intercepts pointer|not visible|not stable|outside of the viewport|not enabled|detached/.test(line)) ?? lines[0];
};

/** What is pressed behind a button: of the same menu or sheet only what was not there before, unless the button itself just says something else now. */
const newIn = (there: Place, here: Place) => {
  if (there.name !== here.name) return there.buttons;
  const news = there.buttons.filter(button => !here.buttons.includes(button));
  return news.length === 1 && there.buttons.length === here.buttons.length ? [] : news;
};

/** Shows a page as it stands there once it has loaded, with everything that was folded. */
export async function showPage(page: Page, { open, settled, onlyLook, within = 'main' }: Pick<Walk, 'open' | 'settled' | 'onlyLook' | 'within'>) {
  // What the page before still saves while it is left goes nowhere either.
  await page.goto('about:blank');
  onlyLook(false);
  await open();
  await settled();
  await unfold(page, within);
  await settled();
  onlyLook(true);
}

/** Shows a page as `showPage` does, and one after the other everything that a button on it, on its sheets or in its menus opens. */
export async function walkThrough(page: Page, address: string, { look, notPressed, seen, within = 'main', ...walk }: Walk) {
  const isNew = (what: string) => !seen.has(what) && Boolean(seen.add(what));
  const now = () => placeNow(page, within);

  /** Nothing, or why it could not be pressed. Some buttons are there only once their list has loaded. */
  const press = async (button: string): Promise<string | undefined> => {
    let at = -1;
    await expect.poll(async () => { at = (await now()).buttons.indexOf(button); return at; }, { timeout: 2_000 })
      .toBeGreaterThanOrEqual(0).catch(() => undefined);
    if (at < 0) return IS_GONE;
    const problem = await page.locator(`[data-opener="${at}"]`).click({ timeout: 2_000 }).then(() => undefined, whyNot);
    await walk.settled();
    return problem;
  };

  /** Opens the page anew and goes to a place by the buttons that lead there. */
  const goTo = async (way: readonly string[]): Promise<string | undefined> => {
    await showPage(page, { ...walk, within });
    for (const button of way) {
      const problem = await press(button);
      if (problem) return `„${button}“ before it: ${problem}`;
    }
    return undefined;
  };

  /** Closes what lies over a place until one of its buttons can be pressed again. */
  const comesBackTo = async ({ path, name }: Place, button: string): Promise<boolean> => {
    for (let tries = 0; tries < DEPTH; tries += 1) {
      const here = await now();
      if (here.path !== path) return false;
      if (here.name === name) return here.buttons.includes(button);
      if (!here.isOpened) return false;
      await page.keyboard.press('Escape');
      await stillness(page);
    }
    return false;
  };

  const lookBehind = async (way: readonly string[], here: Place, buttons = here.buttons) => {
    for (const button of buttons) {
      if (!isNew([here.path, within, here.name, button].join('\n'))) continue;
      const where = [address, ...way, button].join(' › ');
      if (!(await comesBackTo(here, button) && await press(button) === undefined)) {
        const isLost = await goTo(way);
        const problem = isLost ?? await press(button);
        const wasOnlyPassing = problem !== undefined && here.isOpened && (await now()).name !== here.name;
        if (problem && !wasOnlyPassing) notPressed(where, problem);
        if (isLost || wasOnlyPassing) return;
        if (problem) continue;
      }
      const there = await now();
      if (!isNew(there.look)) continue;
      await look(where);
      if (there.isOpened && way.length + 1 < DEPTH) await lookBehind([...way, button], there, newIn(there, here));
    }
  };

  await goTo([]);
  const here = await now();
  if (isNew(here.look)) await look(address);
  await lookBehind([], here);
}
