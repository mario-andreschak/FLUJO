/** @jest-environment jsdom */

import { placeCard, SPOTLIGHT_PADDING, visibleTargets } from '@/frontend/components/Tour/cardPlacement';

const PHONE = { width: 390, height: 844 };
const CARD = { width: 360, height: 300 };

const box = (position: { top: number; left: number }) => ({
  ...position,
  bottom: position.top + CARD.height,
  right: position.left + CARD.width,
});

describe('tour card placement', () => {
  it.each([
    ['at the top', 60, 'top'],
    ['in the middle', 400, 'top'],
    ['in the middle', 400, 'bottom'],
    ['near the bottom', 760, 'bottom'],
  ] as const)('never covers the framed button %s of a phone (%s px, %s)', (_where, top, placement) => {
    const button = { top, left: 20, width: 350, height: 44 };
    const card = box(placeCard(button, CARD, PHONE, placement));
    expect(card.top).toBeGreaterThanOrEqual(8);
    expect(card.bottom).toBeLessThanOrEqual(PHONE.height - 8);
    expect(card.left).toBeGreaterThanOrEqual(8);
    expect(card.right).toBeLessThanOrEqual(PHONE.width - 8);
    const above = card.bottom < button.top - SPOTLIGHT_PADDING;
    const below = card.top > button.top + button.height + SPOTLIGHT_PADDING;
    expect(above || below).toBe(true);
  });

  it('keeps the wanted side when there is room and moves away from a side without room', () => {
    const target = { top: 300, left: 1100, width: 100, height: 40 };
    const screen = { width: 1280, height: 800 };
    expect(placeCard(target, CARD, screen, 'left').left + CARD.width).toBeLessThan(target.left);
    expect(placeCard(target, CARD, screen, 'right').left + CARD.width).toBeLessThan(target.left);
  });

  it('stays on the screen when the target fills it', () => {
    const position = placeCard({ top: 0, left: 0, width: 390, height: 844 }, CARD, PHONE, 'bottom');
    expect(position.top).toBeGreaterThanOrEqual(8);
    expect(position.top + CARD.height).toBeLessThanOrEqual(PHONE.height - 8);
  });
});

describe('what the tour points at', () => {
  const show = (id: string, top: number, left = 20) => {
    const button = document.createElement('button');
    button.id = id;
    button.className = 'target';
    button.getBoundingClientRect = () => new DOMRect(left, top, 200, 44);
    document.body.append(button);
  };
  const found = () => visibleTargets('.target').map((element) => element.id);

  beforeEach(() => { document.body.replaceChildren(); });

  it('finds a button further down the page, so the tour can scroll to it', () => {
    show('further-down', window.innerHeight + 400);
    expect(found()).toEqual(['further-down']);
  });

  it('prefers what is on the screen', () => {
    show('further-down', window.innerHeight + 400);
    show('here', 100);
    expect(found()).toEqual(['here']);
  });

  it('leaves out a menu that is pushed to the side', () => {
    show('closed-menu', 100, -300);
    expect(found()).toEqual([]);
  });
});
