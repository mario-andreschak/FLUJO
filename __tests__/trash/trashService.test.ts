import {
  TRASH_RETENTION_MS,
  deleteTrashItemForGood,
  listTrash,
  putInTrash,
  readTrashItems,
  restoreTrashItem,
} from '@/backend/services/trash';

const store = new Map<string, unknown>();
jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('../helpers/collectionStorage').collectionStorage(() => store),
}));
const mockDispose = jest.fn(async () => undefined);
jest.mock('@/backend/services/trash/expiration', () => ({
  discardExpiredTrashPayload: (...args: unknown[]) => mockDispose(...args as []),
}));

const put = (itemId: string, now = Date.now(), parentId?: string) =>
  putInTrash({ kind: 'ticket', itemId, label: itemId, payload: { secret: itemId }, parentId }, { now });

beforeEach(() => {
  store.clear();
  mockDispose.mockClear();
});

it('keeps one file per item and lists the newest first without its content', async () => {
  await put('first', Date.now() - 1000);
  const second = await put('second');
  expect(store.size).toBe(2);
  const listed = await listTrash({ kind: 'ticket' });
  expect(listed.map(entry => entry.itemId)).toEqual(['second', 'first']);
  expect(listed[0]).toEqual(second);
  expect(JSON.stringify(listed)).not.toContain('secret');
  expect(await listTrash({ kind: 'automation' })).toEqual([]);
});

it('hands an item and what was deleted with it back, once', async () => {
  const parent = await put('parent');
  await put('child', Date.now(), parent.id);
  await put('other');
  const restore = jest.fn(async () => undefined);
  await Promise.all([restoreTrashItem(parent.id, restore), restoreTrashItem('missing', restore)]);
  expect(restore.mock.calls.map(([payload]: unknown[]) => payload)).toEqual([{ secret: 'parent' }, { secret: 'child' }]);
  expect((await listTrash()).map(entry => entry.itemId)).toEqual(['other']);
  expect(await restoreTrashItem(parent.id, restore)).toBeNull();
});

it('keeps an item whose restore failed', async () => {
  const { id } = await put('one');
  await expect(restoreTrashItem(id, async () => { throw new Error('disk'); })).rejects.toThrow('disk');
  expect(await listTrash()).toHaveLength(1);
});

it('clears expired items with what belongs to them, and tries again when that failed', async () => {
  await put('old');
  const later = Date.now() + TRASH_RETENTION_MS + 1;
  mockDispose.mockRejectedValueOnce(new Error('busy'));
  expect(await readTrashItems({ now: later })).toEqual([]);
  expect(store.size).toBe(1);
  expect(await readTrashItems({ now: later })).toEqual([]);
  expect(store.size).toBe(0);
  expect(mockDispose).toHaveBeenCalledTimes(2);
});

it('deletes an item for good together with what was deleted with it', async () => {
  const parent = await put('parent');
  await put('child', Date.now(), parent.id);
  await put('other');
  await deleteTrashItemForGood(parent.id);
  expect((await listTrash()).map(entry => entry.itemId)).toEqual(['other']);
  expect(mockDispose).toHaveBeenCalledTimes(2);
});

it('deletes one item for good', async () => {
  const { id } = await put('one');
  expect(await deleteTrashItemForGood(id)).toBe(true);
  expect(mockDispose).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'one' }));
  expect(await listTrash()).toEqual([]);
  expect(await deleteTrashItemForGood(id)).toBe(false);
  expect(await deleteTrashItemForGood('../../models')).toBe(false);
});
