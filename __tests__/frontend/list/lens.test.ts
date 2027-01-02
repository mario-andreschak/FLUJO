import { filtered, optionsOf, searched, type Facet } from '@/frontend/components/shared/list/lens';

interface Dish { name: string; kind: string; marks: string[] }
const dishes: Dish[] = [
  { name: 'Crème brûlée', kind: 'sweet', marks: ['hot'] },
  { name: 'Ice cream', kind: 'sweet', marks: [] },
  { name: 'Curry', kind: 'salty', marks: ['hot', 'new'] },
];
const facets: Facet<Dish>[] = [
  { key: 'kind', label: 'Kind', valuesOf: ({ kind }) => [{ key: kind, label: kind }], order: ['salty', 'sweet'] },
  { key: 'mark', label: 'Mark', valuesOf: ({ marks }) => marks.map(mark => ({ key: mark, label: mark })) },
  { key: 'all', label: 'The same for all', valuesOf: () => [{ key: 'food', label: 'food' }] },
];
const namesOf = (found: readonly Dish[]) => found.map(({ name }) => name);

it('finds every word in any order, whatever its accents and capitals', () => {
  const find = (search: string) => namesOf(searched(dishes, search, ({ name, kind }) => [name, kind]));
  expect(find('BRULEE creme')).toEqual(['Crème brûlée']);
  expect(find('sweet cream')).toEqual(['Ice cream']);
  expect(find(' ')).toHaveLength(3);
});

it('shows what has one of the chosen values of each facet', () => {
  expect(namesOf(filtered(dishes, facets, { kind: ['sweet', 'salty'], mark: ['hot'] }))).toEqual(['Crème brûlée', 'Curry']);
  expect(namesOf(filtered(dishes, facets, { kind: ['sweet'], mark: ['hot'] }))).toEqual(['Crème brûlée']);
});

it('says for each value how many it would show, and leaves out what is the same for all', () => {
  const counts = (picked: Record<string, string[]>) => optionsOf(dishes, dishes, facets, picked).map(({ key, options }) => [key, ...options.map(option => `${option.key} ${option.count}`)]);
  expect(counts({})).toEqual([['kind', 'salty 1', 'sweet 2'], ['mark', 'hot 2', 'new 1']]);
  expect(counts({ kind: ['sweet'] })).toEqual([['kind', 'salty 1', 'sweet 2'], ['mark', 'hot 1', 'new 0']]);
});
