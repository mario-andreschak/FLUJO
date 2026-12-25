/** @jest-environment ./jest.environment.jsdom.cjs */

import { waitFor } from '@testing-library/dom';
import { ModelsStore } from '@/frontend/components/models/page/modelsStore';
import type { Model } from '@/shared/types/model';
import { changedModel, type ModelChanges } from '@/shared/types/model/changes';

const model = (id: string): Model => ({ id, name: id, displayName: id, ApiKey: '' });

async function start(answer?: (id: string, changes: ModelChanges) => Promise<{ success: boolean; error?: string; refused?: boolean; isGone?: boolean }>) {
  let saved = [model('a'), model('b'), model('c')];
  const changeModel = jest.fn(async (id: string, changes: ModelChanges) => {
    const said = await answer?.(id, changes);
    if (said && !said.success) return said;
    saved = saved.map(item => item.id === id ? changedModel(item, changes) : item);
    return { success: true, model: saved.find(item => item.id === id) };
  });
  const store = new ModelsStore({ tryLoadModels: async () => saved, changeModel });
  await store.load();
  return { store, changeModel, others: { delete: (gone: string) => { saved = saved.filter(({ id }) => id !== gone); } } };
}
const names = (store: ModelsStore) => store.getView().items.map(({ displayName }) => displayName);

it('shows a change at once and saves everything of one pause together', async () => {
  const { store, changeModel } = await start();
  store.change('b', { displayName: 'New' });
  store.change('b', { description: 'words' });
  expect(names(store)).toEqual(['a', 'New', 'c']);
  expect(changeModel).not.toHaveBeenCalled();
  await store.flush();
  expect(changeModel.mock.calls).toEqual([['b', { displayName: 'New', description: 'words' }]]);
});

it('shows the new order at once and keeps it when the save is done', async () => {
  const { store } = await start();
  store.change('c', { before: 'a' });
  expect(names(store)).toEqual(['c', 'a', 'b']);
  await store.flush();
  expect(names(store)).toEqual(['c', 'a', 'b']);
});

it('keeps what is typed while a save is under way, and saves it next', async () => {
  let finish = () => {};
  const { store, changeModel } = await start(() => new Promise(resolve => { finish = () => resolve({ success: true }); }));
  store.change('b', { displayName: 'N' });
  const saving = store.flush();
  store.change('b', { displayName: 'New' });
  finish();
  await new Promise(process.nextTick);
  expect(names(store)[1]).toBe('New');
  expect(changeModel.mock.calls.map(([, changes]) => changes)).toEqual([{ displayName: 'N' }, { displayName: 'New' }]);
  finish();
  await saving;
  expect(names(store)[1]).toBe('New');
});

it('keeps a change while FLUJO is away and saves it by itself when FLUJO answers again', async () => {
  let isAway = true;
  const { store } = await start(async () => isAway ? { success: false, error: 'away' } : { success: true });
  store.change('b', { displayName: 'New' });
  await store.flush();
  expect(store.getView().problems.b).toEqual({ message: 'away', refused: false });
  expect(names(store)[1]).toBe('New');
  isAway = false;
  await waitFor(() => { if (store.getView().problems.b) throw new Error('not saved yet'); });
  await store.load();
  expect(names(store)).toEqual(['a', 'New', 'c']);
});

it('loses no typed name when the connection saved beside it is refused', async () => {
  const { store, changeModel } = await start(async (_id, { baseUrl }) => baseUrl ? { success: false, refused: true, error: 'No.' } : { success: true });
  store.change('b', { displayName: 'New' });
  expect((await store.saveTogether('b', { baseUrl: 'x' })).problem?.message).toBe('No.');
  expect(names(store)[1]).toBe('New');
  await store.flush();
  expect(changeModel).toHaveBeenLastCalledWith('b', { displayName: 'New' });
  await store.load();
  expect(names(store)[1]).toBe('New');
});

it('saves the other fields while one was refused', async () => {
  const { store } = await start(async (_id, { standInId }) => standInId ? { success: false, refused: true } : { success: true });
  store.change('b', { standInId: 'b' });
  await store.flush();
  store.change('b', { displayName: 'New' });
  await store.flush();
  await store.load();
  expect(names(store)).toEqual(['a', 'New', 'c']);
});

it('goes on saying why a change was refused after one that had to wait is saved', async () => {
  let isAway = true;
  const { store } = await start(async (_id, { standInId }) => {
    if (standInId) return { success: false, refused: true, error: 'No.' };
    return isAway ? { success: false, error: 'away' } : { success: true };
  });
  store.change('b', { standInId: 'b' });
  await store.flush();
  store.change('b', { displayName: 'New' });
  await store.flush();
  expect(store.getView().problems.b).toEqual({ message: 'away', refused: false });
  isAway = false;
  await store.flush();
  expect(store.getView().problems.b).toEqual({ message: 'No.', refused: true });
});

it('says which one was deleted elsewhere and lets its changes go', async () => {
  const { store, changeModel, others } = await start(async () => ({ success: false, isGone: true }));
  others.delete('b');
  store.change('b', { displayName: 'New' });
  await store.flush();
  await store.flush();
  expect(changeModel).toHaveBeenCalledTimes(1);
  expect(store.getView().gone?.id).toBe('b');
  expect(names(store)).toEqual(['a', 'c']);
});

it('says what was refused and does not send it again until the person changes it', async () => {
  const { store, changeModel } = await start(async (_id, { displayName }) => displayName === 'a'
    ? { success: false, refused: true, error: 'Not possible.' } : { success: true });
  store.change('b', { displayName: 'a' });
  await store.flush();
  await store.flush();
  expect(changeModel).toHaveBeenCalledTimes(1);
  expect(store.getView().problems.b).toMatchObject({ message: 'Not possible.', refused: true });
  store.change('b', { displayName: 'other' });
  await store.flush();
  expect(store.getView().problems).toEqual({});
  expect(names(store)).toEqual(['a', 'other', 'c']);
});
