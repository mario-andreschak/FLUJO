import { READABLE, readableView, seesOf } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/utils/readableView';

const stepAt = (x: number, y: number) => ({ x, y, width: 210, height: 90 });

describe('How a map of steps opens', () => {
  it('shows everything when the names can be read, and never larger than life', () => {
    const all = { x: 0, y: 0, width: 210, height: 400 };
    const view = readableView(all, undefined, { width: 900, height: 700 });
    expect(view.zoom).toBe(1);
    expect(seesOf(view, { width: 900, height: 700 }, stepAt(0, 0))).toBe(true);
    expect(seesOf(view, { width: 900, height: 700 }, stepAt(0, 310))).toBe(true);
  });

  it('shows the beginning of a long agent in a readable size, on a phone too', () => {
    const all = { x: -500, y: 0, width: 1200, height: 3000 };
    const phone = { width: 356, height: 440 };
    const first = stepAt(0, 0);
    const view = readableView(all, first, phone);
    expect(view.zoom).toBe(READABLE);
    expect(seesOf(view, phone, first)).toBe(true);
    expect(first.y * view.zoom + view.y).toBeCloseTo(24);
  });

  it('goes to the step that is open', () => {
    const all = { x: 0, y: 0, width: 210, height: 3000 };
    const space = { width: 248, height: 600 };
    const open = stepAt(0, 2000);
    expect(seesOf(readableView(all, open, space), space, open)).toBe(true);
    expect(seesOf(readableView(all, undefined, space), space, open)).toBe(false);
  });
});
