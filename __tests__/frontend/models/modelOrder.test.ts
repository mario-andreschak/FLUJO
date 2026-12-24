import { neighbourOf, placedNextTo, sectionsOf } from '@/frontend/components/models/page/modelOrder';
import type { Model } from '@/shared/types/model';
import { changedModel, movedBefore } from '@/shared/types/model/changes';

const model = (id: string, more: Partial<Model> = {}): Model => ({ id, name: id, displayName: id, ApiKey: '', ...more });
const describe_ = { connectionOf: ({ provider }: Model) => provider ?? 'none', sizeOf: ({ contextWindow }: Model) => String(contextWindow ?? '?') };
const shown = (models: Model[], view: Parameters<typeof sectionsOf>[1] = 'order') =>
  sectionsOf(models, view, describe_).map(({ title, models: items }) => [title, items.map(({ id }) => id).join('')]);

const mixed = [model('a'), model('b'), model('c', { folder: 'Work' }), model('d', { favorite: true }), model('e', { folder: 'Work', favorite: true }), model('f', { folder: 'Home' })];

it('puts the first one on top, then the starred ones, then the folders', () => {
  expect(shown(mixed)).toEqual([[undefined, 'adb'], ['Home', 'f'], ['Work', 'ec']]);
  expect(shown([])).toEqual([]);
});

it('keeps the first one on top of its folder heading', () => {
  expect(shown([model('a', { folder: 'Work' }), model('b')])).toEqual([[undefined, 'ab']]);
});

it('groups by connection and by size', () => {
  const models = [model('b', { provider: 'openai', contextWindow: 1 }), model('a', { provider: 'openai', contextWindow: 2 }), model('c', { provider: 'gemini' })];
  expect(shown(models, 'connection')).toEqual([['gemini', 'c'], ['openai', 'ab']]);
  expect(shown(models, 'size')).toEqual([['2', 'a'], ['1', 'b'], ['?', 'c']]);
  expect(shown(models, 'name')).toEqual([[undefined, 'abc']]);
});

const after = (models: Model[], movedId: string, targetId: string, side: 'above' | 'below') => {
  const moved = models.find(({ id }) => id === movedId)!;
  const changes = placedNextTo(models, moved, models.find(({ id }) => id === targetId)!, side);
  return movedBefore(models.map(item => item === moved ? changedModel(item, changes) : item), movedId, changes.before!);
};

it.each([
  ['b', 'a', 'above', [[undefined, 'bda'], ['Home', 'f'], ['Work', 'ec']]],
  ['b', 'd', 'above', [[undefined, 'abd'], ['Home', 'f'], ['Work', 'ec']]],
  ['b', 'c', 'below', [[undefined, 'ad'], ['Home', 'f'], ['Work', 'ecb']]],
  ['f', 'a', 'below', [[undefined, 'afdb'], ['Work', 'ec']]],
  ['a', 'f', 'above', [[undefined, 'bd'], ['Home', 'af'], ['Work', 'ec']]],
] as const)('shows %s where it was dropped: next to %s, %s it', (moved, target, side, expected) => {
  expect(shown(after(mixed, moved, target, side))).toEqual(expected);
});

it('steps up and down only among the ones that stand together', () => {
  const sections = sectionsOf(mixed, 'order', describe_);
  const next = (id: string, direction: -1 | 1) => neighbourOf(sections, mixed.find(model => model.id === id)!, direction)?.id;
  expect([next('a', 1), next('d', 1), next('b', 1), next('f', -1), next('e', 1)]).toEqual(['d', 'b', undefined, undefined, 'c']);
});
