import type { Section } from '@/frontend/components/shared/list/lens';
import { movedIn, moveTo, placeIn, putBackIn } from '@/frontend/components/shared/list/moves';

const look = { idOf: (id: string) => id, isStarred: (id: string) => id.endsWith('*') };
const section: Section<string> = { key: '', folder: 'Work', items: ['a*', 'b*', 'c', 'd'] };

it('keeps starred ones before the others wherever something is dropped', () => {
  expect(placeIn(section, 0, ['d'], look)).toBe(2);
  expect(placeIn(section, 4, ['a*'], look)).toBe(2);
  expect(moveTo(section, 1, ['x'], look)).toEqual({ ids: ['x'], folder: 'Work', near: { id: 'c', side: 'above' } });
  expect(moveTo(section, 4, ['c'], look)).toEqual({ ids: ['c'], folder: 'Work', near: { id: 'd', side: 'below' } });
});

it('lets anything become the first one, which keeps its folder', () => {
  const withFirst = { ...section, folder: '', items: ['first', 'a*', 'c'] };
  expect(moveTo(withFirst, 0, ['c'], look, 'first')).toEqual({ ids: ['c'], near: { id: 'first', side: 'above' } });
  expect(moveTo(withFirst, 1, ['x'], look, 'first')).toEqual({ ids: ['x'], folder: '', near: { id: 'c', side: 'above' } });
});

it('moves several together in the order they had', () => {
  expect(movedIn(['a', 'b', 'c', 'd'], { ids: ['a', 'c'], near: { id: 'd', side: 'below' } })).toEqual(['b', 'd', 'a', 'c']);
  expect(movedIn(['a', 'b'], { ids: ['a'], folder: 'Work' })).toEqual(['a', 'b']);
});

it.each<[string, string[], string[], string[]]>([
  ['alone, when nothing else was moved', ['b', 'c', 'd', 'a'], ['a'], ['a', 'b', 'c', 'd']],
  ['while another one stays where it went', ['c', 'd', 'a', 'b'], ['a'], ['a', 'c', 'd', 'b']],
  ['at the end, when it came from there', ['d', 'b', 'a', 'c'], ['d'], ['b', 'a', 'c', 'd']],
  ['together with another one of the same move', ['c', 'd', 'a', 'b'], ['a', 'b'], ['a', 'b', 'c', 'd']],
  ['beside its neighbour, with new ones around', ['new', 'b', 'c', 'd', 'a'], ['a'], ['new', 'a', 'b', 'c', 'd']],
])('puts a thing back %s', (_how, now, ids, expected) => {
  expect(putBackIn(now, ['a', 'b', 'c', 'd'], ids)).toEqual(expected);
});

it('puts one of very many things back', () => {
  const before = Array.from({ length: 20_000 }, (_, at) => `row ${at}`);
  const [first, ...others] = before;
  expect(putBackIn([...others, first], before, [first])).toEqual(before);
});
