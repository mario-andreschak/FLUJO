import { fitSides, type Wish } from '@/frontend/appViews/fit';
import type { Side } from '@/frontend/appViews/views';

const wish = (side: Side, usedAt: number, more: Partial<Wish> = {}): Wish => ({ side, usedAt, size: 500, isFolded: false, ...more });
const openIn = (fitted: ReturnType<typeof fitSides>) => Object.entries(fitted).filter(([, { isOpen }]) => isOpen).map(([side]) => side);

describe('the sides of a chat', () => {
  it('are as large as the person made them where there is room', () => {
    expect(fitSides([wish('left', 1), wish('right', 2)], { width: 1600, height: 900 })).toEqual({
      left: { isOpen: true, size: 500, most: 680 }, right: { isOpen: true, size: 500, most: 680 },
    });
  });

  it('leave the talk its room: the one used last gets its size first', () => {
    const fitted = fitSides([wish('left', 1), wish('right', 2)], { width: 1200, height: 900 });
    expect([fitted.left!.size, fitted.right!.size]).toEqual([280, 500]);
  });

  it('fold the one used longest ago when there is no room for both, and it comes back with the room', () => {
    const wishes = [wish('left', 1), wish('right', 2)];
    const narrow = fitSides(wishes, { width: 930, height: 900 });
    expect(openIn(narrow)).toEqual(['right']);
    expect(narrow.left!.size).toBe(44);
    expect(openIn(fitSides(wishes, { width: 1000, height: 900 }))).toEqual(['left', 'right']);
  });

  it('are open one at a time in a small window, also above and below', () => {
    expect(openIn(fitSides([wish('top', 3), wish('right', 2), wish('bottom', 1)], { width: 800, height: 900 }))).toEqual(['top']);
  });

  it('stay folded when the person folded them', () => {
    expect(openIn(fitSides([wish('left', 9, { isFolded: true }), wish('right', 2)], { width: 1600, height: 900 }))).toEqual(['right']);
  });

  it('always show the one used last, also where the talk has to make room for it', () => {
    const fitted = fitSides([wish('right', 2)], { width: 600, height: 400 });
    expect(fitted.right).toEqual({ isOpen: true, size: 260, most: 260 });
  });

  it('above and below share the height the same way', () => {
    const wishes = [wish('top', 1, { size: 300 }), wish('bottom', 2, { size: 300 })];
    expect(openIn(fitSides(wishes, { width: 1400, height: 560 }))).toEqual(['bottom']);
    const both = fitSides(wishes, { width: 1400, height: 800 });
    expect([both.top!.size, both.bottom!.size]).toEqual([220, 300]);
  });
});
