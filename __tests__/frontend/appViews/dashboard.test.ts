import { differenceOf } from '@/frontend/appViews/dashboard';
import { columnsFor, dropAt, fitted, sizeAt } from '@/frontend/appViews/tiles';
import type { DashboardTile } from '@/shared/types/dashboard';

const tile = (id: string, more: Partial<DashboardTile> = {}): DashboardTile =>
  ({ id, serverName: 'Boards', uri: 'ui://boards/board', number: 1, width: 2, height: 4, ...more });
const [one, two, three] = ['one', 'two', 'three'].map(id => tile(id));

describe('what a window tells of its dashboard', () => {
  it('is nothing when it is the same, however it was written down', () => {
    const { id, ...rest } = one;
    expect(differenceOf([one, two], [{ ...rest, id, name: undefined, ask: undefined }, two])).toBeUndefined();
  });

  it('is only what is different', () => {
    expect(differenceOf([one, two], [one, { ...two, width: 3 }, three])).toEqual({ added: [three], changed: [{ ...two, width: 3 }] });
    expect(differenceOf([one, two, three], [one, three])).toEqual({ removed: ['two'] });
    expect(differenceOf([one, two], [two, one])).toEqual({ order: ['two', 'one'] });
    expect(differenceOf([one, two], [three, one])).toEqual({ added: [three], removed: ['two'], order: ['three', 'one'] });
  });
});

describe('the grid of the dashboard', () => {
  it('has columns in pairs, so that usual tiles fill it', () => {
    expect([340, 559, 560, 711, 960, 1600, 2400].map(columnsFor)).toEqual([1, 1, 2, 2, 4, 6, 10]);
  });

  it('shows a tile no wider than there is room, and keeps how wide it was made', () => {
    expect(fitted({ width: 6, height: 1 }, 4)).toEqual({ width: 4, height: 2 });
    expect(sizeAt({ x: 1_000, y: 620 }, { left: 20, top: 100 }, 4, 960)).toEqual({ width: 4, height: 5 });
    expect(sizeAt({ x: 10, y: 90 }, { left: 20, top: 100 }, 4, 960)).toEqual({ width: 1, height: 2 });
  });

  it('knows beside which tile one goes that is let go', () => {
    const rect = (left: number, top: number) => ({ left, top, right: left + 400, bottom: top + 400 });
    const places = [{ id: 'one', rect: rect(0, 0) }, { id: 'two', rect: rect(412, 0) }, { id: 'three', rect: rect(0, 412) }];
    expect(dropAt({ x: 500, y: 300 }, places, 'one', 4)).toEqual({ id: 'two', isBehind: false });
    expect(dropAt({ x: 900, y: 300 }, places, 'one', 4)).toEqual({ id: 'two', isBehind: true });
    expect(dropAt({ x: 390, y: 420 }, places, 'one', 1)).toEqual({ id: 'three', isBehind: false });
    expect(dropAt({ x: 200, y: 200 }, places, 'one', 4)).toBeUndefined();
  });
});
