import type { ReadingPlace } from '../store';

interface Held {
  element: Element;
  top: number;
}

export interface TalkScrollOptions {
  /** Whether the newest messages are loaded. Only then the end of what is loaded is the end of the talk. */
  hasEnd: () => boolean;
  /** The view stays at the end while the talk grows, or it does not any more. */
  onFollowing: (following: boolean) => void;
  /** The person scrolled, or the talk has another size. */
  onMoved: () => void;
}

function isInLine(element: Element): boolean {
  return getComputedStyle(element).display.startsWith('inline');
}

/** Where this message is shown: as a text, or as a step it called for or that it is the result of. */
export function messageElement(content: Element, messageId: string): HTMLElement | null {
  return content.querySelector<HTMLElement>(`[data-message~="${CSS.escape(messageId)}"]`);
}

/**
 * Keeps the talk where the person reads. Whatever changes its size, the first visible block stays where it is; when
 * the person is at the end, the end stays in view instead. `settle` puts it right and runs after every change of the
 * talk, before the browser paints it, and after every scroll. What a scroll moved is told from what a change moved by
 * the position it left the view at last time, so nothing has to know why something changed.
 */
export function createTalkScroll(scroller: HTMLElement, content: HTMLElement, options: TalkScrollOptions) {
  const end = () => Math.max(0, scroller.scrollHeight - scroller.clientHeight);

  let following = true;
  let position = scroller.scrollTop;
  let lastEnd = end();
  let held: Held[] = [];
  let wish: ReadingPlace | undefined;

  const where = () => Math.min(Math.max(scroller.scrollTop, 0), end());
  const topOf = (element: Element) => element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  const isSelecting = () => {
    const selection = document.getSelection();
    return selection !== null && !selection.isCollapsed && content.contains(selection.anchorNode);
  };

  /** The block at the upper edge, the blocks around it for when it is gone, and the next one when the edge cuts it. */
  const atUpperEdge = () => {
    const line = scroller.getBoundingClientRect().top;
    const blocks: Held[] = [];
    let below: Element | undefined;
    let candidates = [...content.querySelectorAll(':scope > [data-turn]')];
    for (;;) {
      const index = candidates.findIndex(element => element.getBoundingClientRect().bottom > line && !isInLine(element));
      if (index < 0) return { blocks, below };
      const element = candidates[index];
      const top = topOf(element);
      blocks.push({ element, top });
      if (top >= 0) return { blocks, below: undefined };
      below = candidates.slice(index + 1).find(next => !isInLine(next)) ?? below;
      candidates = [...element.children];
    }
  };

  /** A text that the upper edge cuts can get more lines or fewer, so the first block that starts in view is held. */
  const firstVisible = (): Held[] => {
    const { blocks, below } = atUpperEdge();
    const top = below ? topOf(below) : -1;
    return below && top >= 0 && top < scroller.clientHeight ? [...blocks, { element: below, top }] : blocks;
  };

  const setFollowing = (next: boolean) => {
    if (next === following) return;
    following = next;
    options.onFollowing(next);
  };

  const settle = () => {
    const isCut = position > end();
    const moved = isCut ? 0 : where() - position;
    if (moved !== 0) wish = undefined;
    const wished = wish && messageElement(content, wish.messageId);
    const selecting = isSelecting();
    const hasEnd = options.hasEnd();
    // Text may have come since the person scrolled down to the end they saw.
    const reachedEnd = hasEnd && moved > 0 && where() >= lastEnd - 1;
    let follow = reachedEnd || (following && moved >= 0);
    const staysAtEnd = follow && hasEnd && !selecting;

    let shift = 0;
    const kept = held.findLast(({ element }) => content.contains(element));
    if (wished) shift = topOf(wished) - wish!.offset;
    else if (staysAtEnd) shift = end() - where();
    else if (kept) shift = topOf(kept.element) - (kept.top - moved);
    if (Math.abs(shift) >= 0.5) scroller.scrollTop += shift;

    const isAtEnd = hasEnd && end() - where() <= 1;
    if (wished) {
      wish = undefined;
      follow = isAtEnd;
    } else if (isAtEnd) follow ||= moved >= 0;
    else if (selecting) follow = false;
    position = where();
    lastEnd = end();
    const standsStill = moved === 0 && !wished && kept === held.at(-1) && kept !== undefined
      && Math.abs(topOf(kept.element) - kept.top) < 1;
    if (staysAtEnd) held = [];
    else if (standsStill) held = held.map(one => one === kept ? one : { ...one, top: topOf(one.element) });
    else held = firstVisible();
    setFollowing(follow);
    options.onMoved();
  };

  const observer = new ResizeObserver(settle);
  observer.observe(scroller);
  observer.observe(content);
  scroller.addEventListener('scroll', settle, { passive: true });
  document.addEventListener('selectionchange', settle);

  return {
    settle,
    isSelecting,
    isFollowing: () => following,
    /** Goes to this message as soon as it is there, unless the person scrolls before. */
    goTo(place: ReadingPlace) {
      wish = place;
      settle();
    },
    /** The message to go to that is not shown yet. */
    waitsFor: () => wish?.messageId,
    goToEnd() {
      wish = undefined;
      held = [];
      setFollowing(true);
      settle();
    },
    /** The next change is one the person makes here, like opening a step: it must not move away from them. */
    hold() {
      held = atUpperEdge().blocks;
      setFollowing(false);
    },
    /** The message that is read now and where it stands, or nothing at the end. */
    place(): ReadingPlace | undefined {
      if (following) return undefined;
      const line = scroller.getBoundingClientRect().top;
      const message = [...content.querySelectorAll<HTMLElement>('[data-message]')]
        .find(element => element.getBoundingClientRect().bottom > line);
      return message && { messageId: message.dataset.message!.split(' ')[0], offset: topOf(message) };
    },
    /** The newest message that is visible, or was scrolled past. */
    lastSeen(): string | undefined {
      const { bottom } = scroller.getBoundingClientRect();
      return [...content.querySelectorAll<HTMLElement>('[data-message]')]
        .findLast(element => element.getBoundingClientRect().top < bottom)?.dataset.message!.split(' ').at(-1);
    },
    /** How far each turn is from what is visible: its nearest side, its top and its bottom, in heights of the view. */
    distances(): Map<string, { nearest: number; top: number; bottom: number }> {
      const view = scroller.getBoundingClientRect();
      const height = Math.max(view.height, 1);
      const away = (top: number, bottom: number) => Math.max(view.top - bottom, top - view.bottom, 0) / height;
      return new Map([...content.querySelectorAll<HTMLElement>(':scope > [data-turn]')].map(element => {
        const { top, bottom } = element.getBoundingClientRect();
        const holdsFocus = element.contains(document.activeElement);
        return [element.dataset.turn!, {
          nearest: holdsFocus ? 0 : away(top, bottom), top: away(top, top), bottom: away(bottom, bottom),
        }];
      }));
    },
    stop() {
      observer.disconnect();
      scroller.removeEventListener('scroll', settle);
      document.removeEventListener('selectionchange', settle);
    },
  };
}

export type TalkScroll = ReturnType<typeof createTalkScroll>;
