import { expect, type Page } from '@playwright/test';

/** Texts a person sees cut off and a page that is wider than its window. A name may be short on a button that has the whole name. */
export const cutOff = (page: Page): Promise<string[]> => page.evaluate(() => {
  const isCut = (node: HTMLElement) => node.checkVisibility()
    && node.clientWidth > 1
    && node.scrollWidth > node.clientWidth + 1
    && getComputedStyle(node).overflowX !== 'visible'
    && !node.matches('input, textarea')
    && node.textContent?.trim() !== ''
    && !node.closest('button[aria-label]')?.ariaLabel?.includes(node.textContent ?? '');
  const cut = [...document.querySelectorAll<HTMLElement>('main *, [role="dialog"] *')].filter(isCut).map(node => node.textContent ?? '');
  const pen = document.createElement('canvas').getContext('2d')!;
  for (const field of document.querySelectorAll<HTMLInputElement>('main input, [role="dialog"] input')) {
    const { font, paddingLeft, paddingRight } = getComputedStyle(field);
    pen.font = font;
    const room = field.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
    if (!field.value && room > 1 && pen.measureText(field.placeholder).width > room) cut.push(field.placeholder);
  }
  const { scrollWidth, clientWidth } = document.documentElement;
  return [...cut, ...(scrollWidth > clientWidth ? [`page ${scrollWidth} > ${clientWidth}`] : [])];
});

/** What chooses between the parts of a page: tabs, or one choice field where they have no room, as on a phone. */
const partOf = (page: Page, name: string) => ({
  tab: page.locator('[data-tabs]').getByRole('tab', { name }),
  field: page.locator('[data-tabs]').getByRole('combobox'),
});

export async function choosePart(page: Page, name: string): Promise<void> {
  const { tab, field } = partOf(page, name);
  await expect(tab.or(field)).toBeVisible();
  if (await tab.isVisible()) return tab.click();
  await field.click();
  await page.getByRole('option', { name }).click();
}

export async function expectPart(page: Page, name: string): Promise<void> {
  const { tab, field } = partOf(page, name);
  await expect(tab.and(page.getByRole('tab', { selected: true })).or(field.filter({ hasText: name }))).toBeVisible();
}
