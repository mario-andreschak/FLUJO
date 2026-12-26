import type { Page } from '@playwright/test';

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

export const settled = async (page: Page) => {
  await page.waitForLoadState('domcontentloaded');
  await page.locator('main [role="progressbar"]').first().waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => undefined);
  await page.waitForTimeout(120);
  await page.evaluate(() => Promise.all(document.getAnimations()
    .filter(({ effect }) => Number.isFinite(effect?.getComputedTiming().endTime)).map(({ finished }) => finished.catch(() => undefined))));
};

async function unfold(page: Page) {
  const closed = page.locator('main button[aria-expanded="false"]:not([aria-haspopup]):not([role="combobox"])');
  for (let count = await closed.count(), rounds = 0; count > 0 && rounds < 40; count = await closed.count(), rounds += 1) {
    await closed.first().click({ timeout: 2_000 }).catch(() => { rounds = 40; });
    if (page.isClosed()) return;
  }
}

interface Walk {
  /** Opens the page anew. */
  open: () => Promise<void>;
  /** Where the buttons are that this walk presses. */
  within?: string;
  look: (where: string) => Promise<void>;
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
export async function walkThrough(page: Page, address: string, { look, within = 'main', ...walk }: Walk) {
  const seen = new Set<string>();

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

  const placeNow = async () => JSON.stringify([
    page.url(), await opened(page, LAYERS).count(), (await openersOf(await opened(page, SHEETS).count())).slice(0, 40),
  ]);

  const lookBehind = async (way: readonly string[]) => {
    const names = await openersOf(way.length);
    const here = await placeNow();
    let isHere = true;
    for (const name of new Set(names)) {
      if (!isHere && !await goTo(way)) return;
      isHere = false;
      if (!await press(name, way.length) && !(await goTo(way) && await press(name, way.length))) continue;
      const there = await placeNow();
      if (there !== here && !seen.has(there)) {
        seen.add(there);
        await look([address, ...way, name].join(' › '));
        const goesOn = await opened(page, `${SHEETS}, ${MENU_ITEMS}`).count() > 0 && await opened(page, '[role="listbox"]').count() === 0;
        if (way.length + 1 < DEPTH && goesOn) await lookBehind([...way, name]);
      }
      for (let tries = 0; tries < 3 && way.length === 0 && await opened(page, LAYERS).count() > 0; tries += 1) {
        await page.keyboard.press('Escape');
        await page.waitForTimeout(200);
      }
      isHere = await placeNow() === here;
    }
  };

  await goTo([]);
  await look(address);
  await lookBehind([]);
}
