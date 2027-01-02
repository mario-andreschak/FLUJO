import type { Page } from '@playwright/test';

interface CutText {
  mark: string;
  text: string;
  how: string;
}

/** Runs in the page: marks every element whose text a person cannot see completely, and says how it is cut. */
function findCutTexts(): CutText[] {
  const TOLERANCE = 1.5;
  window.scrollTo(0, window.scrollY);
  const found = new Map<HTMLElement, string>();
  const styleOf = (element: Element) => getComputedStyle(element);
  const lettersOf = (element: HTMLElement) => (element.innerText || element.textContent || '').trim();

  const isMeantToBeSeen = (element: HTMLElement) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    && !element.closest('[aria-hidden="true"], svg, canvas, iframe, noscript, .cm-editor, pre, code');

  const isOnlyForScreenReaders = (element: Element) => {
    for (let node: Element | null = element; node; node = node.parentElement) {
      const { width, height } = node.getBoundingClientRect();
      if (width <= 1.5 && height <= 1.5 && styleOf(node).overflow === 'hidden') return true;
      if (styleOf(node).clipPath === 'inset(50%)') return true;
    }
    return false;
  };

  /** Without the blank at the end of a line: where blanks are kept, it hangs out of its box and nobody sees it. */
  const placesOf = (text: Text, element: HTMLElement): DOMRect[] => {
    const range = document.createRange();
    if (styleOf(element).whiteSpace !== 'pre-wrap') {
      range.selectNodeContents(text);
      return [...range.getClientRects()];
    }
    return [...text.data.matchAll(/\S+/g)].flatMap(({ 0: word, index }) => {
      range.setStart(text, index);
      range.setEnd(text, index + word.length);
      return [...range.getClientRects()];
    });
  };

  const howItIsCut = (text: Text, element: HTMLElement): string | undefined => {
    const lines = placesOf(text, element).filter(({ width, height }) => width > 0.5 && height > 0.5);
    if (lines.length === 0) return undefined;
    const onTop = document.elementFromPoint(lines[0].left + 3, lines[0].top + lines[0].height / 2);
    if (onTop && !onTop.contains(element) && !element.contains(onTop)) return undefined;
    const [left, right] = [Math.min(...lines.map(line => line.left)), Math.max(...lines.map(line => line.right))];
    const [top, bottom] = [Math.min(...lines.map(line => line.top)), Math.max(...lines.map(line => line.bottom))];
    const lineHeight = Math.max(...lines.map(line => line.height));
    let scrollsX = false;
    let scrollsY = false;
    let isInBlock = false;
    let leavesFlow = false;
    for (let box: HTMLElement | null = element; box && box !== document.body; box = box.parentElement) {
      const style = styleOf(box);
      if (leavesFlow && style.position === 'static') continue;
      leavesFlow = style.position === 'absolute';
      const place = box.getBoundingClientRect();
      const isBlock = !style.display.startsWith('inline') || style.display !== 'inline';
      if (isBlock && !isInBlock) {
        isInBlock = true;
        if (!scrollsX && style.overflowX === 'visible' && (right > place.right + TOLERANCE || left < place.left - TOLERANCE)) return 'sticks out of its place';
      }
      if (box.matches('button, a, [role="button"], [role="tab"], [role="menuitem"], [role="option"], .MuiChip-root') && style.display !== 'inline'
        && (bottom > place.bottom + lineHeight * 0.3 || top < place.top - lineHeight * 0.3)) return 'is higher than its control';
      if (['auto', 'scroll'].includes(style.overflowX)) scrollsX = true;
      if (['auto', 'scroll'].includes(style.overflowY)) scrollsY = true;
      const clips = (overflow: string) => overflow === 'hidden' || overflow === 'clip';
      if (!scrollsX && clips(style.overflowX) && (right > place.right + TOLERANCE || left < place.left - TOLERANCE)) return 'is cut at the side';
      if (!scrollsY && clips(style.overflowY) && (bottom > place.bottom + lineHeight * 0.3 || top < place.top - lineHeight * 0.3)) return 'is cut below';
      if (style.position === 'fixed') return !scrollsX && (right > window.innerWidth + TOLERANCE || left < -TOLERANCE) ? 'leaves the window' : undefined;
    }
    return !scrollsX && (right > window.innerWidth + TOLERANCE || left < -TOLERANCE) ? 'leaves the window' : undefined;
  };

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
    const element = text.parentElement;
    if (!element || !text.data.trim() || element.matches('script, style, option') || !isMeantToBeSeen(element) || isOnlyForScreenReaders(element)) continue;
    const how = howItIsCut(text, element);
    if (how && !found.has(element)) found.set(element, how);
  }

  const pen = document.createElement('canvas').getContext('2d')!;
  for (const field of document.querySelectorAll<HTMLInputElement>('input[placeholder]')) {
    const { font, paddingLeft, paddingRight } = styleOf(field);
    pen.font = font;
    const room = field.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
    if (!field.value && room > 1 && pen.measureText(field.placeholder).width > room + TOLERANCE) found.set(field, 'does not fit in its field');
  }

  return [...found].map(([element, how], index) => {
    element.dataset.cutText = String(index);
    return { mark: String(index), how, text: element instanceof HTMLInputElement ? element.placeholder : lettersOf(element) };
  });
}

/** Nothing moves any more. */
export async function stillness(page: Page) {
  await page.waitForTimeout(120);
  await page.waitForFunction(() => document.fonts.status === 'loaded'
    && document.getAnimations().every(({ playState, effect }) => playState !== 'running' || effect?.getComputedTiming().endTime === Infinity), undefined, { timeout: 2_000 })
    .catch(() => undefined);
}

/** Another layer lies on it, such as the details of a chat on a phone: nobody sees it now, wherever the page is scrolled. */
const isCovered = (page: Page, { mark }: CutText) => page.locator(`[data-cut-text="${mark}"]`).first().evaluate(element => {
  element.scrollIntoView({ block: 'center' });
  const { left, top, height } = element.getBoundingClientRect();
  const onTop = document.elementFromPoint(left + 3, top + height / 2);
  return onTop !== null && !onTop.contains(element) && !element.contains(onTop);
});

/**
 * A name that is shortened is fine when the pointer on it brings the whole one, as `CutText` does. When the page moves it
 * away from under the pointer, the pointer goes there once more, as a person's would.
 */
async function showsItAll(page: Page, { mark, text }: CutText): Promise<boolean> {
  const pointAtIt = async () => {
    await page.locator(`[data-cut-text="${mark}"]`).first().hover({ timeout: 1_000 });
    await page.getByRole('tooltip').filter({ hasText: text }).first().waitFor({ timeout: 1_500 });
    return true;
  };
  try {
    return await pointAtIt().catch(pointAtIt);
  } catch {
    return false;
  } finally {
    await page.mouse.move(0, 0);
  }
}

/** Every text on the page that a person cannot read completely, with what cuts it. Each is told once: `known` keeps them. */
export async function cutTexts(page: Page, known: Set<string>): Promise<string[]> {
  const find = async () => (await page.evaluate(findCutTexts)).filter(({ text }) => !known.has(text));
  if ((await find()).length > 0) await stillness(page);
  const cut: string[] = [];
  for (const one of await find()) {
    if (await isCovered(page, one)) continue;
    known.add(one.text);
    if (!await showsItAll(page, one)) cut.push(`„${one.text.slice(0, 160)}“ ${one.how}`);
  }
  await page.evaluate(() => document.querySelectorAll<HTMLElement>('[data-cut-text]').forEach(element => { delete element.dataset.cutText; }));
  const wider = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  return wider > 1 ? [...cut, `the page is ${wider} px wider than the window`] : cut;
}
