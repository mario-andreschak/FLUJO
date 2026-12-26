import type { Page } from '@playwright/test';

/** Texts a person sees cut off and a page that is wider than its window. */
export const cutOff = (page: Page): Promise<string[]> => page.evaluate(() => {
  const isCut = (node: HTMLElement) => node.checkVisibility()
    && node.clientWidth > 1
    && node.scrollWidth > node.clientWidth + 1
    && getComputedStyle(node).overflowX !== 'visible'
    && !node.matches('input, textarea')
    && node.textContent?.trim() !== '';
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
