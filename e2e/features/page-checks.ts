import type { Page } from '@playwright/test';

/** Texts that are cut off and a page that is wider than its window. */
export const cutOff = (page: Page): Promise<string[]> => page.evaluate(() => {
  const isCut = (node: HTMLElement) => node.clientWidth > 1
    && node.scrollWidth > node.clientWidth + 1
    && getComputedStyle(node).overflowX !== 'visible'
    && !node.matches('input, textarea')
    && node.textContent?.trim() !== '';
  const cut = [...document.querySelectorAll<HTMLElement>('main *, [role="dialog"] *')].filter(isCut).map(node => node.textContent ?? '');
  const { scrollWidth, clientWidth } = document.documentElement;
  return [...cut, ...(scrollWidth > clientWidth ? [`page ${scrollWidth} > ${clientWidth}`] : [])];
});
