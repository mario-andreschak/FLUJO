import { act, renderHook } from '@testing-library/react';
import { placeCard, SPOTLIGHT_PADDING, useCardPlacement, visibleTargets } from '@/frontend/components/Tour/cardPlacement';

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

describe('in a low window', () => {
  const low = { width: 640, height: 400 };
  const button = (top: number) => ({ top, left: 64, width: 512, height: 36 });

  it('says when the card fits on no side, and fits once the button stands at the edge', () => {
    expect(placeCard(button(182), { width: 360, height: 200 }, low, 'top').cramped).toBe(true);
    expect(placeCard(button(364), { width: 360, height: 200 }, low, 'top').cramped).toBe(false);
  });

  it('leaves a target alone that is as high as the window', () => {
    expect(placeCard({ top: 0, left: 0, width: 640, height: 500 }, { width: 360, height: 200 }, low, 'top').cramped).toBe(false);
  });

  it('scrolls the button to the edge to make room', () => {
    const element = document.createElement('button');
    element.id = 'low';
    element.getBoundingClientRect = () => new DOMRect(64, 300, 512, 36);
    element.scrollIntoView = jest.fn();
    document.body.append(element);
    const middle = { top: window.innerHeight / 2, left: 0, width: window.innerWidth, height: 36 };
    const card = document.createElement('div');
    Object.defineProperty(card, 'offsetHeight', { value: window.innerHeight / 2 - 10 });
    const { result } = renderHook(() => useCardPlacement('#low', middle, 'top'));
    expect(element.scrollIntoView).not.toHaveBeenCalled();
    act(() => result.current.cardRef(card));
    expect(element.scrollIntoView).toHaveBeenCalledWith({ block: 'end' });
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

  it('points at the menu button while the column is behind it', () => {
    show('menu', 100);
    document.getElementById('menu')!.dataset.menuButton = 'true';
    const inColumn = () => visibleTargets('[data-tour="nav-models"]').map((element) => element.id);
    expect(inColumn()).toEqual(['menu']);
    expect(visibleTargets('[data-tour="add-model"]')).toEqual([]);
    show('models', 200);
    document.getElementById('models')!.dataset.tour = 'nav-models';
    expect(inColumn()).toEqual(['models']);
  });

  it('leaves out a menu that is pushed to the side', () => {
    show('closed-menu', 100, -300);
    expect(found()).toEqual([]);
  });
});
