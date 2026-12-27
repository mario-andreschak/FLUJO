import type { Page } from '@playwright/test';
import { stillness } from './cutTexts';

const OPENERS = 'button, [role="button"], [role="combobox"], [role="tab"]';
const SHEETS = '[role="dialog"], [role="alertdialog"]';
const LAYERS = `${SHEETS}, [role="menu"], [role="listbox"]`;
const MENU_ITEMS = '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]';
/** A menu of a sheet of a page is the last thing the walk opens. */
const DEPTH = 3;

const firstLine = (text: string) => text.split('\n')[0].trim();

/** Marks what can be opened from here, once for rows that are alike, and names it. */
const markOpeners = (page: Page, within: string) => page.evaluate(([openers, inside]) => {
  document.querySelectorAll<HTMLElement>('[data-opener]').forEach(element => { delete element.dataset.opener; });
  const isLikeTheFirst = (element: Element) => {
    const row = element.closest('li, [role="listitem"], [role="row"]');
    return row?.previousElementSibling?.querySelector(openers) != null;
  };
  return [...document.querySelectorAll<HTMLElement>(inside)].flatMap(part => [...part.querySelectorAll<HTMLElement>(openers)])
    .filter((element, index, all) => all.indexOf(element) === index && element.checkVisibility() && !element.matches(':disabled, [aria-disabled="true"], [aria-selected="true"]') && !isLikeTheFirst(element))
    .map((element, index) => {
      element.dataset.opener = String(index);
      return (element.getAttribute('aria-label') || element.innerText || element.getAttribute('role') || 'button').trim().slice(0, 60);
    });
}, [OPENERS, within] as const);

const settled = async (page: Page) => {
  await page.waitForLoadState('domcontentloaded');
  await page.locator('[role="progressbar"]:not([aria-valuenow])').first().waitFor({ state: 'hidden', timeout: 1_000 }).catch(() => undefined);
  await stillness(page);
};

/** Opens what is folded, and the folds inside. */
async function unfold(page: Page) {
  const closed = page.locator('main button[aria-expanded="false"]:not([aria-haspopup]):not([role="combobox"])');
  let before = 0;
  for (let count = await closed.count(); count > 0 && count !== before; count = await closed.count()) {
    before = count;
    for (let at = count - 1; at >= 0; at -= 1) await closed.nth(at).click({ timeout: 1_000 }).catch(() => undefined);
  }
}

interface Walk {
  /** Opens the page anew. */
  open: () => Promise<void>;
  /** Where the buttons are that this walk presses. */
  within?: string;
  look: (where: string) => Promise<void>;
  /** A button could not be pressed, so nobody looked at what it opens. */
  notPressed: (where: string) => void;
  /** What was opened before, also at another address of the same page. It is not opened twice. */
  seen: Set<string>;
  /** From now on nothing that is pressed changes anything. */
  onlyLook: (isOn: boolean) => void;
}

const opened = (page: Page, what: string) => page.locator(what).filter({ visible: true });

/** Shows a page as it stands there once it has loaded, with everything that was folded. */
export async function showPage(page: Page, { open, onlyLook }: Pick<Walk, 'open' | 'onlyLook'>) {
  onlyLook(false);
  await open();
  await settled(page);
  await unfold(page);
  await settled(page);
  onlyLook(true);
}

/** Shows a page as `showPage` does, and one after the other everything that a button on it, on its sheets or in its menus opens. */
export async function walkThrough(page: Page, address: string, { look, notPressed, seen, within = 'main', ...walk }: Walk) {
  /** Goes to a place by the buttons that lead there. Nothing when one of them is not there (any more). */
  const goTo = async (way: readonly string[]): Promise<boolean> => {
    await showPage(page, walk);
    for (const [depth, name] of way.entries()) {
      if (!await press(name, depth)) return false;
    }
    return true;
  };

  const openersOf = async (depth: number): Promise<string[]> => (await opened(page, MENU_ITEMS).count() > 0
    ? (await opened(page, MENU_ITEMS).allInnerTexts()).map(firstLine)
    : markOpeners(page, depth === 0 ? within : SHEETS));

  const press = async (name: string, depth: number): Promise<boolean> => {
    const isMenu = await opened(page, MENU_ITEMS).count() > 0;
    const at = (await openersOf(depth)).indexOf(name);
    if (at < 0) return false;
    const control = isMenu ? opened(page, MENU_ITEMS).nth(at) : page.locator(`[data-opener="${at}"]`);
    const isPressed = await control.click({ timeout: 2_000 }).then(() => true, () => false);
    await settled(page);
    return isPressed;
  };

  const layers = () => opened(page, LAYERS).count();
  const placeNow = async (depth: number) => JSON.stringify([new URL(page.url()).pathname, await layers(), await openersOf(depth)]);

  const lookBehind = async (way: readonly string[]) => {
    const depth = way.length;
    const names = new Set(await openersOf(depth));
    const { pathname } = new URL(page.url());
    const layersHere = await layers();
    seen.add(await placeNow(depth));

    const comeBack = async () => {
      for (let tries = 0; tries < 3 && await layers() > layersHere; tries += 1) {
        await page.keyboard.press('Escape');
        await stillness(page);
      }
      if (new URL(page.url()).pathname !== pathname) return false;
      if (await layers() === 0) for (const [at, name] of way.entries()) await press(name, at);
      return await layers() === layersHere;
    };

    for (const name of names) {
      const button = [pathname, ...way, name].join('\n');
      const where = [address, ...way, name].join(' › ');
      if (seen.has(button)) continue;
      seen.add(button);
      const isPressed = await comeBack() && await press(name, depth);
      if (!isPressed && !(await goTo(way) && await press(name, depth))) {
        notPressed(where);
        continue;
      }
      const there = await placeNow(depth + 1);
      if (seen.has(there)) continue;
      seen.add(there);
      await look(where);
      const leadsOn = await opened(page, `${SHEETS}, ${MENU_ITEMS}`).count() > 0 && await opened(page, '[role="listbox"]').count() === 0;
      const [firstHere] = names;
      const [firstThere] = await openersOf(depth + 1);
      if (depth + 1 < DEPTH && leadsOn && firstThere !== firstHere) await lookBehind([...way, name]);
    }
  };

  await goTo([]);
  await look(address);
  await lookBehind([]);
}
