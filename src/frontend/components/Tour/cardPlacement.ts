"use client";

import { useLayoutEffect, useState, type CSSProperties, type RefCallback } from 'react';

/** Room between the target and the frame drawn around it. */
export const SPOTLIGHT_PADDING = 8;
const CARD_GAP = 8;
const SCREEN_MARGIN = 8;

export type CardPlacement = 'top' | 'bottom' | 'left' | 'right' | 'center';

export interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

interface Size {
  width: number;
  height: number;
}

type Side = Exclude<CardPlacement, 'center'>;

const SIDES: Record<Side, Side[]> = {
  top: ['top', 'bottom', 'right', 'left'],
  bottom: ['bottom', 'top', 'right', 'left'],
  left: ['left', 'right', 'bottom', 'top'],
  right: ['right', 'left', 'bottom', 'top'],
};

const within = (value: number, size: number, screen: number) =>
  Math.max(SCREEN_MARGIN, Math.min(value, screen - size - SCREEN_MARGIN));

/**
 * What a selector points at on the page. Something below or above the screen counts, so the tour can scroll to it; a
 * menu pushed out to the side does not. What stands in the left column is behind the menu button in a small window.
 */
export function visibleTargets(selector: string): HTMLElement[] {
  const targets = targetsOf(selector);
  return targets.length || !selector.includes('"nav-') ? targets : targetsOf('[data-menu-button]');
}

function targetsOf(selector: string): HTMLElement[] {
  const shown = Array.from(document.querySelectorAll<HTMLElement>(selector))
    .map((element) => ({ element, rect: element.getBoundingClientRect(), style: window.getComputedStyle(element) }))
    .filter(({ rect, style }) => rect.width > 0 && rect.height > 0
      && rect.right > 0 && rect.left < window.innerWidth
      && style.display !== 'none' && style.visibility !== 'hidden');
  const onScreen = shown.filter(({ rect }) => rect.bottom > 0 && rect.top < window.innerHeight);
  return (onScreen.length ? onScreen : shown.slice(0, 1)).map(({ element }) => element);
}

/** Puts the card beside the framed target: on the wanted side when it fits there, else on the first side with room. `cramped` says that no side has room yet, though target and card fit the screen together. */
export function placeCard(target: Rect, card: Size, screen: Size, placement: Side): { top: number; left: number; cramped: boolean } {
  const frame = {
    top: target.top - SPOTLIGHT_PADDING,
    left: target.left - SPOTLIGHT_PADDING,
    right: target.left + target.width + SPOTLIGHT_PADDING,
    bottom: target.top + target.height + SPOTLIGHT_PADDING,
  };
  const spare: Record<Side, number> = {
    top: frame.top - card.height,
    bottom: screen.height - frame.bottom - card.height,
    left: frame.left - card.width,
    right: screen.width - frame.right - card.width,
  };
  const roomy = SIDES[placement].find((candidate) => spare[candidate] >= CARD_GAP + SCREEN_MARGIN);
  const side = roomy ?? (spare.top > spare.bottom ? 'top' : 'bottom');

  const position = {
    top: { top: frame.top - CARD_GAP - card.height, left: target.left + (target.width - card.width) / 2 },
    bottom: { top: frame.bottom + CARD_GAP, left: target.left + (target.width - card.width) / 2 },
    left: { top: target.top + (target.height - card.height) / 2, left: frame.left - CARD_GAP - card.width },
    right: { top: target.top + (target.height - card.height) / 2, left: frame.right + CARD_GAP },
  }[side];
  return {
    top: within(position.top, card.height, screen.height),
    left: within(position.left, card.width, screen.width),
    cramped: !roomy && frame.bottom - frame.top + card.height + CARD_GAP + SCREEN_MARGIN <= screen.height,
  };
}

/** Where a tour card stands now. Follows the size of the card and the target the caller measures; in a low window `selector` is scrolled to the edge to make room. */
export function useCardPlacement(selector: string | null | undefined, target: Rect | null, placement: CardPlacement = 'bottom'): {
  cardRef: RefCallback<HTMLElement>;
  cardStyle: CSSProperties;
} {
  const [card, setCard] = useState<HTMLElement | null>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });

  useLayoutEffect(() => {
    if (!card) return undefined;
    const measure = () => setSize({ width: card.offsetWidth, height: card.offsetHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(card);
    return () => observer.disconnect();
  }, [card]);

  const place = target && placement !== 'center'
    ? placeCard(target, size, { width: window.innerWidth, height: window.innerHeight }, placement)
    : null;
  const cramped = Boolean(place?.cramped);
  useLayoutEffect(() => {
    if (cramped && selector) visibleTargets(selector)[0]?.scrollIntoView({ block: 'end' });
  }, [cramped, selector]);

  return {
    cardRef: setCard,
    cardStyle: place
      ? { top: place.top, left: place.left }
      : { top: '50%', left: '50%', transform: 'translate(-50%, -50%)' },
  };
}

/** Runs `measure` at once and whenever the page scrolls or changes size. */
export function followLayout(measure: () => void): () => void {
  measure();
  window.addEventListener('scroll', measure, { capture: true, passive: true });
  window.addEventListener('resize', measure);
  return () => {
    window.removeEventListener('scroll', measure, { capture: true });
    window.removeEventListener('resize', measure);
  };
}
