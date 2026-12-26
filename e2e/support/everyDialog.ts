import type { Page } from '@playwright/test';

const OPENERS = 'button, [role="button"], [role="combobox"], [role="tab"]';
const LAYERS = '[role="dialog"], [role="menu"], [role="listbox"], [role="alertdialog"]';
const ITEMS = '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]';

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

/** Shows a page, and one after the other everything that a button on it or an entry of its menus opens. */
export async function walkThrough(page: Page, address: string, { open, look, onlyLook, within = 'main' }: Walk) {
  const start = async () => {
    onlyLook(false);
    await open();
    await settled(page);
    await unfold(page);
    await settled(page);
    onlyLook(true);
    return markOpeners(page, within);
  };
  const openers = await start();
  await look(address);
  const home = page.url();
  let isHome = true;

  const goHome = async () => {
    if (isHome) return;
    await start();
    isHome = true;
  };
  const press = async (selector: string) => {
    await page.locator(selector).first().click({ timeout: 2_000 });
    await settled(page);
  };
  const closeLayers = async () => {
    for (let tries = 0; tries < 3 && await page.locator(LAYERS).filter({ visible: true }).count() > 0; tries += 1) {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(250);
    }
    isHome = page.url() === home && await page.locator(LAYERS).filter({ visible: true }).count() === 0;
  };

  for (const [index, name] of openers.entries()) {
    const opener = `[data-opener="${index}"]`;
    try {
      await goHome();
      await press(opener);
      await look(`${address} › ${name}`);
      const items = await page.locator(ITEMS).filter({ visible: true }).allInnerTexts();
      for (const [at, item] of items.entries()) {
        if (await page.locator(ITEMS).filter({ visible: true }).count() !== items.length) {
          await closeLayers();
          await goHome();
          await press(opener);
        }
        await page.locator(ITEMS).filter({ visible: true }).nth(at).click({ timeout: 2_000 });
        await settled(page);
        await look(`${address} › ${name} › ${item.split('\n')[0]}`);
        isHome = false;
        await closeLayers();
      }
      await closeLayers();
      if (await page.locator(opener).count() === 0) isHome = false;
    } catch (error) {
      if (page.isClosed()) throw error;
      isHome = false;
    }
  }
}
