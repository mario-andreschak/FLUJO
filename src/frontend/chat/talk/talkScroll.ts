import type { ReadingPlace } from '../store';
import type { MessagesInView } from './pageWindow';
import type { PageWish } from './types';

/** Heights of the view between what is visible and missing messages, below which they are read. */
const READ_AHEAD = 3;
/** Heights of the view behind which messages are let go. More than one page further than what is read ahead. */
const KEPT = 12;

const SHOWN_FOR = 2000;
const ROOM_ABOVE = 16;

interface Held {
  element: Element;
  /** The message it shows, to find it again when it is painted anew at another place. */
  messageId?: string;
  top: number;
}

export interface TalkScrollOptions {
  /** Whether the first messages are loaded. */
  hasBegin: () => boolean;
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

function messagesOf(element: Element): string[] {
  return (element as HTMLElement).dataset.message?.split(' ') ?? [];
}

/** The first of these elements, sorted from top to bottom, for which `fits` is true from there on. */
function firstThat(elements: ArrayLike<Element>, fits: (element: Element) => boolean): number {
  let low = 0;
  let high = elements.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (fits(elements[middle])) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** Where messages are missing: what the mark of a gap says about the pages to read. */
export function gapMark(gap: { fromAbove?: PageWish; fromBelow?: PageWish }) {
  return { 'data-gap': JSON.stringify(gap) };
}

/** A card that waits for an answer of the person. */
const ASKS = '[data-asks]';

/** The field somebody writes in to answer a question, with its label. */
function fieldInUse(content: Element): Element | undefined {
  const { activeElement } = document;
  if (!activeElement?.matches('input, textarea, [role="combobox"]') || !activeElement.closest(ASKS)) return undefined;
  return content.contains(activeElement) ? activeElement.closest('.MuiFormControl-root, label') ?? activeElement : undefined;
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
 *
 * A question that is longer than the view stands with its beginning in view instead of its end, and the field somebody
 * answers in is always seen whole, also when the keyboard takes half of the window.
 */
export function createTalkScroll(scroller: HTMLElement, content: HTMLElement, options: TalkScrollOptions) {
  const end = () => Math.max(0, scroller.scrollHeight - scroller.clientHeight);

  let following = true;
  let position = scroller.scrollTop;
  /** The end of the talk, and the ends it had before that can still be the one on the screen. */
  let ends = [end()];
  let held: Held[] = [];
  let below: Held | undefined;
  let asking: Held | undefined;
  let width = scroller.clientWidth;
  /** Where the person wants to go: to a place, or without one to the beginning. */
  let wish: { place?: ReadingPlace; isShown?: boolean } | undefined;
  let hasShownEnd = false;
  let leftBehind: unknown[] | undefined;

  const where = () => Math.min(Math.max(scroller.scrollTop, 0), end());
  const topOf = (element: Element) => element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  const selected = () => {
    const selection = document.getSelection();
    return selection && !selection.isCollapsed && content.contains(selection.anchorNode)
      ? [selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset]
      : undefined;
  };
  /** Text the person had marked before they went to the end does not keep them where it is. */
  const isSelecting = () => selected()?.some((part, index) => part !== leftBehind?.[index]) ?? false;

  const heldAt = (element: Element): Held => ({ element, messageId: messagesOf(element)[0], top: topOf(element) });
  const canBeHeld = (element: Element) => !element.hasAttribute('data-gap') && !isInLine(element);

  /** The first visible block and the blocks around it for when it is gone. When the upper edge cuts it, the next one too. */
  const atUpperEdge = () => {
    const line = scroller.getBoundingClientRect().top;
    const blocks: Held[] = [];
    let below: Element | undefined;
    let candidates = [...content.querySelectorAll(':scope > [data-turn]')];
    for (;;) {
      const index = candidates.findIndex(element => element.getBoundingClientRect().bottom > line && canBeHeld(element));
      if (index < 0) return { blocks, below: below && topOf(below) < scroller.clientHeight ? heldAt(below) : undefined };
      const first = heldAt(candidates[index]);
      blocks.push(first);
      if (first.top >= 0) return { blocks, below: undefined };
      below = candidates.slice(index + 1).find(canBeHeld) ?? below;
      candidates = [...first.element.children];
    }
  };

  /** The innermost of these blocks that is still there. */
  const stillThere = (blocks: readonly Held[]): Held | undefined => {
    for (const block of blocks.toReversed()) {
      if (content.contains(block.element)) return block;
      const element = block.messageId !== undefined && messageElement(content, block.messageId);
      if (element) return { ...block, element };
    }
    return undefined;
  };

  /** The first open question, when it begins above the last view of the talk. */
  const longQuestion = () => {
    const question = content.querySelector(ASKS);
    return question && where() + topOf(question) - ROOM_ABOVE < end() - 1 ? question : undefined;
  };

  const showFieldInUse = () => {
    const field = fieldInUse(content);
    if (!field) return;
    const { height } = field.getBoundingClientRect();
    const tooLow = topOf(field) + height + ROOM_ABOVE - scroller.clientHeight;
    const shift = Math.min(topOf(field) - ROOM_ABOVE, Math.max(0, tooLow));
    if (Math.abs(shift) >= 0.5) scroller.scrollTop += shift;
  };

  const setFollowing = (next: boolean) => {
    if (next === following) return;
    following = next;
    options.onFollowing(next);
  };

  /** What is painted now is on the screen when the frame after the next one begins. */
  const rememberEnd = () => {
    if (end() === ends.at(-1)) return;
    ends = [...ends, end()];
    requestAnimationFrame(() => requestAnimationFrame(() => { ends = ends.slice(1); }));
  };

  let knownWidth: number | undefined;
  /** Tables and code may use what stands free beside the text. */
  const tellWidth = () => {
    if (scroller.clientWidth === knownWidth) return;
    knownWidth = scroller.clientWidth;
    content.style.setProperty('--view-width', `${knownWidth}px`);
  };

  const settle = () => {
    tellWidth();
    const isCut = position > end();
    const moved = isCut ? 0 : where() - position;
    if (moved !== 0) wish = undefined;
    const goesToBeginning = wish && !wish.place && options.hasBegin();
    const wished = wish?.place && messageElement(content, wish.place.messageId);
    const selecting = isSelecting();
    const hasEnd = options.hasEnd();
    // Text may have come since the person scrolled down to the end they saw.
    const reachedEnd = hasEnd && moved > 0 && where() >= Math.min(...ends) - 1;
    const question = hasEnd ? longQuestion() : undefined;
    const followedQuestion = selecting ? undefined : question;
    const isInQuestion = followedQuestion !== undefined && topOf(followedQuestion) < scroller.clientHeight / 2;
    let follow = reachedEnd || isInQuestion || (following && moved >= 0);
    const staysAtEnd = follow && hasEnd && !selecting && !followedQuestion;

    let shift = 0;
    // In another width the text that the upper edge cuts has more lines or fewer, so the block below it is kept.
    const kept = stillThere(below && scroller.clientWidth !== width ? [...held, below] : held);
    if (goesToBeginning) shift = -where();
    else if (wished) shift = topOf(wished) - wish!.place!.offset;
    else if (staysAtEnd) shift = end() - where();
    else if (followedQuestion && follow) shift = topOf(followedQuestion) - (asking?.element === followedQuestion ? asking.top - moved : ROOM_ABOVE);
    else if (kept) shift = topOf(kept.element) - (kept.top - moved);
    if (Math.abs(shift) >= 0.5) scroller.scrollTop += shift;
    if (moved === 0) showFieldInUse();
    asking = question ? { element: question, top: topOf(question) } : undefined;

    const isAtEnd = hasEnd && end() - where() <= 1;
    if (goesToBeginning) {
      wish = undefined;
      follow = isAtEnd;
    } else if (wished) {
      if (wish!.isShown) {
        wished.animate([{ backgroundColor: 'var(--selected)' }, { backgroundColor: 'transparent' }], SHOWN_FOR);
        if (document.activeElement === document.body) wished.focus({ preventScroll: true });
      }
      wish = undefined;
      follow = isAtEnd;
    } else if (isAtEnd) follow ||= moved >= 0;
    else if (selecting) follow = false;
    position = where();
    rememberEnd();
    width = scroller.clientWidth;
    const standsStill = moved === 0 && !wished && kept === held.at(-1) && kept !== undefined
      && Math.abs(topOf(kept.element) - kept.top) < 1;
    hasShownEnd ||= isAtEnd;
    const edge = staysAtEnd ? { blocks: [], below: undefined } : atUpperEdge();
    held = standsStill && !staysAtEnd
      ? held.map(one => one === kept ? one : { ...one, top: topOf(one.element) })
      : edge.blocks;
    below = edge.below;
    setFollowing(follow);
    options.onMoved();
  };

  const observer = new ResizeObserver(settle);
  observer.observe(scroller);
  observer.observe(content);
  scroller.addEventListener('scroll', settle, { passive: true });
  content.addEventListener('focusin', settle);
  document.addEventListener('selectionchange', settle);

  return {
    settle,
    isSelecting,
    isFollowing: () => following,
    /** Whether the person has seen the end of the talk since they came. */
    hasShownEnd: () => hasShownEnd,
    /** Goes to this message as soon as it is there, unless the person scrolls before. `isShown` colours it for a moment. */
    goTo(place: ReadingPlace, isShown = false) {
      wish = { place, isShown };
      settle();
    },
    goToBeginning() {
      wish = {};
      settle();
    },
    /** The message to go to that is not shown yet. */
    waitsFor: () => wish?.place?.messageId,
    goToEnd() {
      wish = undefined;
      held = [];
      asking = undefined;
      leftBehind = selected();
      setFollowing(true);
      settle();
    },
    /** The next change is one the person makes here, like opening a step: it must not move away from them. */
    hold() {
      ({ blocks: held, below } = atUpperEdge());
      setFollowing(false);
    },
    /** The message that is read now and where it stands, or nothing at the end. */
    place(): ReadingPlace | undefined {
      if (wish?.place) return wish.place;
      if (following) return undefined;
      const line = scroller.getBoundingClientRect().top;
      const message = [...content.querySelectorAll<HTMLElement>('[data-message]')]
        .find(element => element.getBoundingClientRect().bottom > line);
      return message && { messageId: messagesOf(message)[0], offset: topOf(message) };
    },
    /** The newest message that is visible, or was scrolled past. */
    lastSeen(): string | undefined {
      const { bottom } = scroller.getBoundingClientRect();
      const shown = content.querySelectorAll('[data-message]');
      const below = firstThat(shown, element => element.getBoundingClientRect().top >= bottom);
      return below > 0 ? messagesOf(shown[below - 1]).at(-1) : undefined;
    },
    /** The pages to read for the gaps that are visible or near. */
    wishes(): PageWish[] {
      const view = scroller.getBoundingClientRect();
      const away = READ_AHEAD * Math.max(view.height, 1);
      return [...content.querySelectorAll<HTMLElement>('[data-gap]')].flatMap(element => {
        const { top, bottom } = element.getBoundingClientRect();
        const { fromAbove, fromBelow } = JSON.parse(element.dataset.gap!) as { fromAbove?: PageWish; fromBelow?: PageWish };
        const isNear = bottom > view.top - away && top < view.bottom + away;
        return isNear ? [bottom >= view.top && fromAbove, top <= view.bottom && fromBelow].filter(wished => !!wished) : [];
      });
    },
    messagesInView(): MessagesInView {
      const view = scroller.getBoundingClientRect();
      const away = KEPT * Math.max(view.height, 1);
      const shown = [...content.querySelectorAll('[data-message]')];
      const from = firstThat(shown, element => element.getBoundingClientRect().top >= view.top - away) - 1;
      const to = firstThat(shown, element => element.getBoundingClientRect().top >= view.bottom + away);
      const focused = shown.filter(element => element.contains(document.activeElement));
      return {
        drawn: new Set(shown.flatMap(messagesOf)),
        near: new Set([...shown.slice(Math.max(from, 0), to), ...focused].flatMap(messagesOf)),
      };
    },
    stop() {
      observer.disconnect();
      scroller.removeEventListener('scroll', settle);
      content.removeEventListener('focusin', settle);
      document.removeEventListener('selectionchange', settle);
    },
  };
}

export type TalkScroll = ReturnType<typeof createTalkScroll>;
