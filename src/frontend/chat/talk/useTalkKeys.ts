import { useRef, type FocusEvent, type KeyboardEvent, type RefObject } from 'react';

const CARD = '[data-card]';
const PLACE = `[data-message][tabindex], ${CARD}`;
const CONTROL = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, iframe, audio, video, [contenteditable="true"], [tabindex="0"]:not([data-message])';
/** These need the arrow keys themselves. */
const HAS_OWN_KEYS = 'input, select, textarea, audio, video, [contenteditable="true"], [role="slider"], [role="tab"], [role="tree"] *, [role="listbox"] *, [role="menu"] *';

const canBeSeen = (element: Element) => !element.closest('[hidden], [inert]') && (element.checkVisibility?.() ?? true);

/** One choice of several is one stop, as the browser has it. */
const isStop = (element: Element, _index: number, all: Element[]) => {
  if (!(element instanceof HTMLInputElement) || element.type !== 'radio') return true;
  const group = all.filter((other): other is HTMLInputElement => other instanceof HTMLInputElement && other.type === 'radio' && other.name === element.name);
  return element === (group.find(({ checked }) => checked) ?? group[0]);
};

const controlsIn = (place: Element) => [...place.querySelectorAll<HTMLElement>(CONTROL)].filter(canBeSeen).filter(isStop);

/** Messages, cards, and what one can press between them, from the first to the last. */
const placesIn = (talk: Element) => [...talk.querySelectorAll<HTMLElement>(`${PLACE}, ${CONTROL}`)]
  .filter(element => !element.parentElement?.closest(PLACE) && canBeSeen(element));

/**
 * The keys of the talk. It is one stop on the way through the page, however long it is: up and down go from message to
 * message, left and right through what one can press in a message, and Tab leaves it by way of the buttons of the
 * message. A card that asks is a stop of its own with everything in it.
 */
export function useTalkKeys(talk: RefObject<HTMLElement | null>, edges: { Home: () => void; End: () => void }) {
  const before = useRef<HTMLSpanElement>(null);
  const after = useRef<HTMLSpanElement>(null);
  const last = useRef<HTMLElement>(undefined);
  const isLeaving = useRef(false);

  const goTo = (element: HTMLElement) => {
    element.focus({ preventScroll: true });
    element.scrollIntoView?.({ block: 'nearest' });
  };

  /** The browser goes on from the edge of the talk by itself. */
  const leave = (isBack: boolean) => {
    isLeaving.current = true;
    (isBack ? before : after).current?.focus({ preventScroll: true });
    isLeaving.current = false;
  };

  /** Whether there is more of it to read, above or below what is seen. The browser scrolls there by itself. */
  const goesOn = (place: Element, isUp: boolean) => {
    const view = talk.current!.parentElement!.getBoundingClientRect();
    const { top, bottom } = place.getBoundingClientRect();
    return isUp ? top < view.top - 1 : bottom > view.bottom + 1;
  };

  const messageToEnter = () => {
    const view = talk.current!.parentElement!.getBoundingClientRect();
    const isInView = (element: Element) => {
      const { top, bottom } = element.getBoundingClientRect();
      return bottom > view.top && top < view.bottom;
    };
    const messages = [...talk.current!.querySelectorAll<HTMLElement>('[data-message][tabindex]')];
    if (last.current?.isConnected && isInView(last.current)) return last.current;
    return messages.findLast(isInView) ?? messages.at(-1);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const { key, target, currentTarget } = event;
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!(target instanceof HTMLElement) || !currentTarget.contains(target)) return;
    const place = target.closest<HTMLElement>(PLACE) ?? target;
    const isCard = place.matches(CARD);
    const go = (next: HTMLElement | null | undefined) => {
      if (!next) return;
      event.preventDefault();
      goTo(next);
    };

    if (key === 'Tab') {
      const isBack = event.shiftKey;
      if (isCard) {
        const controls = controlsIn(place);
        const at = controls.indexOf(target);
        if (isBack ? at > 0 : at < controls.length - 1) return;
      } else if (isBack && place !== target) {
        go(place);
        return;
      } else if (!isBack && !target.closest('[role="toolbar"]')) {
        const button = place.querySelector<HTMLElement>('[role="toolbar"] button');
        if (button) { go(button); return; }
      }
      const isPast = (other: Element) => Boolean(place.compareDocumentPosition(other)
        & (isBack ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING));
      const cards = [...currentTarget.querySelectorAll<HTMLElement>(CARD)].filter(isPast);
      if (!isBack && cards.length) go(cards[0]);
      else if (isBack && isCard) go(cards.at(-1) ?? [...currentTarget.querySelectorAll<HTMLElement>('[data-message][tabindex]')].findLast(isPast));
      if (!event.defaultPrevented) leave(isBack);
      return;
    }

    if (event.shiftKey || target.closest(HAS_OWN_KEYS) || (isCard && target !== place)) return;
    if (key === 'ArrowUp' || key === 'ArrowDown') {
      if (goesOn(place, key === 'ArrowUp')) return;
      const places = placesIn(currentTarget);
      go(places[places.indexOf(place) + (key === 'ArrowUp' ? -1 : 1)]);
    } else if ((key === 'ArrowLeft' || key === 'ArrowRight') && place.matches('[data-message]') && (target === place || target.scrollWidth <= target.clientWidth)) {
      const controls = [place, ...controlsIn(place)];
      go(controls[controls.indexOf(target) + (key === 'ArrowLeft' ? -1 : 1)]);
    }
  };

  /** To the beginning or the end, from the message in use or from a text somebody clicked. */
  const onEdgeKey = (event: KeyboardEvent<HTMLElement>) => {
    const { key, target, currentTarget } = event;
    if (event.defaultPrevented || event.altKey || event.metaKey || event.shiftKey || (key !== 'Home' && key !== 'End')) return;
    if (!(target instanceof HTMLElement) || !currentTarget.contains(target) || target.closest(HAS_OWN_KEYS)) return;
    event.preventDefault();
    edges[key]();
    currentTarget.focus({ preventScroll: true });
  };

  const enter = ({ relatedTarget }: FocusEvent<HTMLElement>, isAfter: boolean) => {
    if (isLeaving.current || talk.current?.contains(relatedTarget)) return;
    const card = isAfter ? [...talk.current!.querySelectorAll<HTMLElement>(CARD)].at(-1) : undefined;
    const place = card ? controlsIn(card).at(-1) ?? card : messageToEnter();
    if (place) goTo(place);
  };

  return {
    onEdgeKey,
    keys: {
      onKeyDown,
      onFocus({ target }: FocusEvent<HTMLElement>) { last.current = target.closest<HTMLElement>('[data-message][tabindex]') ?? last.current; },
    },
    before: { ref: before, tabIndex: 0, onFocus: (event: FocusEvent<HTMLElement>) => enter(event, false) },
    after: { ref: after, tabIndex: 0, onFocus: (event: FocusEvent<HTMLElement>) => enter(event, true) },
  };
}
