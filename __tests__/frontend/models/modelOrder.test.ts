import { stepOf, type Move } from '@/frontend/components/shared/list/moves';
import { byOwnOrder, sectionsOf, waysToLook } from '@/frontend/components/shared/list/lens';
import { modelLens } from '@/frontend/components/models/page/modelLens';
import { changesBack, changesOfMove } from '@/frontend/components/models/page/modelOrder';
import type { Model } from '@/shared/types/model';
import { changedModel, movedBefore } from '@/shared/types/model/changes';
import { shownIn, t } from '../list/shownIn';

const model = (id: string, more: Partial<Model> = {}): Model => ({ id, name: id, displayName: id, ApiKey: '', ...more });
const lens = modelLens(t, { nameOf: ({ id }) => id, lineOf: ({ provider }) => provider ?? 'none', sizeOf: ({ contextWindow }) => String(contextWindow ?? '?'), stateOf: () => undefined });
const shown = (models: Model[], look: { sort?: string; group?: string } = {}) =>
  shownIn(lens, models, { order: models.map(({ id }) => id), firstId: models[0]?.id, ...look }).map(([title, ...ids]) => [title, ids.join('')]);

const mixed = [model('a'), model('b'), model('c', { folder: 'Work' }), model('d', { favorite: true }), model('e', { folder: 'Work', favorite: true }), model('f', { folder: 'Home' })];

it('puts the first one on top, then the starred ones, then the folders', () => {
  expect(shown(mixed)).toEqual([[undefined, 'adb'], ['Home', 'f'], ['Work', 'ec']]);
  expect(shown([])).toEqual([]);
});

it('keeps the first one on top of its folder', () => {
  expect(shown([model('a', { folder: 'Work' }), model('b')])).toEqual([[undefined, 'ab']]);
});

it('groups by connection, and sorts by size and by name', () => {
  const models = [model('b', { provider: 'openai', contextWindow: 1 }), model('a', { provider: 'openai', contextWindow: 2 }), model('c', { provider: 'gemini' })];
  expect(shown(models, { group: 'connection', sort: 'name' })).toEqual([['gemini', 'c'], ['openai', 'ab']]);
  expect(shown(models, { group: 'none', sort: 'size' })).toEqual([[undefined, 'abc']]);
  expect(shown(models, { group: 'none', sort: 'name' })).toEqual([[undefined, 'abc']]);
});

const withAll = (models: Model[], made: ReturnType<typeof changesOfMove>) => made.reduce((now, { id, changes }) => {
  const changed = now.map(item => item.id === id ? changedModel(item, changes) : item);
  return changes.before === undefined ? changed : movedBefore(changed, id, changes.before);
}, models);
const after = (models: Model[], move: Move) => withAll(models, changesOfMove(models, move));

it('takes back one move and leaves a later one', () => {
  const first: Move = { ids: ['a'], folder: 'Home', near: { id: 'f', side: 'below' } };
  const both = after(after(mixed, first), { ids: ['b'], folder: 'Work', near: { id: 'f', side: 'below' } });
  const back = withAll(both, changesBack(both, mixed, first));
  expect(back.map(({ id, folder }) => `${id}${folder ?? ''}`)).toEqual(['a', 'cWork', 'd', 'eWork', 'fHome', 'bWork']);
});

it.each<[string, Move, unknown]>([
  ['on top of all, where its folder stays as it is', { ids: ['f'], near: { id: 'a', side: 'above' } }, [[undefined, 'fdab'], ['Work', 'ec']]],
  ['in a folder, where it keeps having no star', { ids: ['b'], folder: 'Work', near: { id: 'c', side: 'below' } }, [[undefined, 'ad'], ['Home', 'f'], ['Work', 'ecb']]],
  ['together with another one, in their order', { ids: ['b', 'f'], folder: 'Work', near: { id: 'c', side: 'above' } }, [[undefined, 'ad'], ['Work', 'ebfc']]],
  ['out of its folder', { ids: ['c'], folder: '' }, [[undefined, 'adbc'], ['Home', 'f'], ['Work', 'e']]],
])('puts what was dropped %s', (_where, move, expected) => {
  expect(shown(after(mixed, move))).toEqual(expected);
});

it('steps up and down only among the ones that stand together', () => {
  const { sorts, groups } = waysToLook(lens, t);
  const rankOf = (id: string) => mixed.findIndex(one => one.id === id);
  const sections = sectionsOf(mixed, { lens, sort: sorts[0], group: groups[0], rankOf, firstId: 'a' });
  const next = (id: string, direction: -1 | 1) => stepOf(sections, id, direction, lens, 'a')?.near?.id;
  expect([next('a', 1), next('d', 1), next('b', 1), next('f', -1), next('e', 1), next('b', -1)]).toEqual(['d', undefined, undefined, undefined, undefined, undefined]);
  expect(mixed.toSorted(byOwnOrder(lens, rankOf)).map(({ id }) => id).join('')).toBe('deabcf');
});
