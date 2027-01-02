import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  TRASH_RETENTION_MS,
  clearExpiredTrash,
  deleteTrashItemForGood,
  listTrash,
  moveToTrash,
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
  putInTrash({ kind: 'package', itemId, label: itemId, payload: { secret: itemId }, parentId }, { now });

beforeEach(() => {
  store.clear();
  mockDispose.mockClear();
});

it('keeps one file per item and lists the newest first without its content', async () => {
  await put('first', Date.now() - 1000);
  const second = await put('second');
  expect(store.size).toBe(2);
  const listed = await listTrash({ kind: 'package' });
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
  expect(restore.mock.calls.map(([payload]: unknown[]) => payload)).toEqual([{ secret: 'child' }, { secret: 'parent' }]);
  expect((await listTrash()).map(entry => entry.itemId)).toEqual(['other']);
  expect(await restoreTrashItem(parent.id, restore)).toBeNull();
});

it('brings a thing back only once it is out of its place', async () => {
  const seen: string[] = [];
  let bringingBack: Promise<unknown> | undefined;
  const entry = await moveToTrash({ kind: 'flow', itemId: 'digest', label: 'Digest', payload: {} }, async (trashed) => {
    bringingBack = restoreTrashItem(trashed.id, async () => { seen.push('back'); });
    await listTrash();
    seen.push('out of its place');
    return trashed;
  });
  await bringingBack;
  expect(entry).toMatchObject({ kind: 'flow', itemId: 'digest', label: 'Digest' });
  expect(seen).toEqual(['out of its place', 'back']);
  expect(await listTrash()).toEqual([]);
});

it('lets go of a thing that could not be taken away', async () => {
  let id = '';
  await expect(moveToTrash({ kind: 'flow', itemId: 'digest', label: 'Digest', payload: {} }, async (trashed) => {
    id = trashed.id;
    throw new Error('disk');
  })).rejects.toThrow('disk');
  const restore = jest.fn(async () => undefined);
  await restoreTrashItem(id, restore);
  expect(restore).toHaveBeenCalledTimes(1);
});

/** Each of these does both steps under a lock of its own, and brings the thing back under the same lock. */
const WITH_A_LOCK_OF_THEIR_OWN = [
  'a2a/peers.ts', 'enduringAgents/personaDrafts.ts', 'enduringAgents/roleAdmin.ts', 'enduringAgents/workItems.ts', 'mcp/serverDeletion.ts',
  'model/index.ts', 'packages/installPackage.ts', 'scheduler/index.ts', 'ticket/index.ts', 'trash/index.ts',
];

it('deletes with moveToTrash wherever no lock of its own holds off whoever brings the thing back', () => {
  const services = path.resolve(__dirname, '../../src/backend/services');
  const files = readdirSync(services, { recursive: true, encoding: 'utf8' })
    .filter(file => file.endsWith('.ts') && /\bputInTrash\b/.test(readFileSync(path.join(services, file), 'utf8')));
  expect(files.map(file => file.replaceAll(path.sep, '/')).toSorted()).toEqual(WITH_A_LOCK_OF_THEIR_OWN);
});

it('does not clear an expired item while it is being brought back', async () => {
  const { id } = await put('old');
  let restoreStarted!: () => void;
  let finishRestore!: () => void;
  const started = new Promise<void>(resolve => { restoreStarted = resolve; });
  const held = new Promise<void>(resolve => { finishRestore = resolve; });
  const restoring = restoreTrashItem(id, async () => {
    restoreStarted();
    await held;
  });
  await started;

  const expiring = clearExpiredTrash({ now: Date.now() + TRASH_RETENTION_MS + 1 });
  await new Promise(resolve => setImmediate(resolve));
  const disposedWhileRestoring = mockDispose.mock.calls.length;
  finishRestore();
  await Promise.all([restoring, expiring]);
  expect(disposedWhileRestoring).toBe(0);
});

it('brings a package back whole in the moment in which its time ends', async () => {
  const now = Date.now();
  const parent = await put('parent', now - TRASH_RETENTION_MS + 60_000);
  await put('child', now - TRASH_RETENTION_MS - 1, parent.id);
  await clearExpiredTrash();
  expect(mockDispose).not.toHaveBeenCalled();
  const restored: string[] = [];
  const begun = Promise.withResolvers<void>();
  const goOn = Promise.withResolvers<void>();
  const restoring = restoreTrashItem(parent.id, async ({ secret }: { secret: string }) => {
    restored.push(secret);
    begun.resolve();
    await goOn.promise;
  });
  await begun.promise;
  const clearing = clearExpiredTrash({ now: now + 120_000 });
  await new Promise(resolve => setImmediate(resolve));
  goOn.resolve();
  await Promise.all([restoring, clearing]);
  expect(restored).toEqual(['child', 'parent']);
  expect(mockDispose).not.toHaveBeenCalled();
});

it('never waits for itself when something looks into the trash while a thing goes for good or comes back', async () => {
  const later = Date.now() + TRASH_RETENTION_MS + 1;
  const look = async () => { await listTrash({ now: later }); };
  await put('goes');
  mockDispose.mockImplementationOnce(async () => { await look(); });
  await clearExpiredTrash({ now: later });
  expect(store.size).toBe(0);
  const { id } = await put('comes back');
  await restoreTrashItem(id, look);
  expect(store.size).toBe(0);
});

it('clears a package with everything in it', async () => {
  const parent = await put('parent');
  await put('child', Date.now(), parent.id);
  await clearExpiredTrash({ now: Date.now() + TRASH_RETENTION_MS + 1 });
  expect(mockDispose).toHaveBeenCalledTimes(2);
  expect(store.size).toBe(0);
});

it('keeps an item whose restore failed', async () => {
  const { id } = await put('one');
  await expect(restoreTrashItem(id, async () => { throw new Error('disk'); })).rejects.toThrow('disk');
  expect(await listTrash()).toHaveLength(1);
});

it('keeps the entry and what could not come back, and brings back the rest the next time', async () => {
  const parent = await put('parent');
  await put('broken', Date.now(), parent.id);
  await put('fine', Date.now(), parent.id);
  const restored: string[] = [];
  let disk = false;
  const restore = async ({ secret }: { secret: string }) => {
    if (secret === 'broken' && !disk) throw new Error('disk');
    restored.push(secret);
  };
  await expect(restoreTrashItem(parent.id, restore)).rejects.toThrow('disk');
  expect(restored).toEqual(['fine']);
  expect((await listTrash()).map(entry => entry.itemId)).toEqual(['parent']);
  disk = true;
  await restoreTrashItem(parent.id, restore);
  expect(restored).toEqual(['fine', 'broken', 'parent']);
  expect(await listTrash()).toEqual([]);
});

it('lists a member on its own once its entry is gone', async () => {
  await put('child', Date.now(), 'never-finished');
  expect((await listTrash()).map(entry => entry.itemId)).toEqual(['child']);
});

it('clears expired items with what belongs to them, and tries again when that failed', async () => {
  await put('old');
  const later = Date.now() + TRASH_RETENTION_MS + 1;
  mockDispose.mockRejectedValueOnce(new Error('busy'));
  expect(await readTrashItems({ now: later })).toEqual([]);
  expect(mockDispose).not.toHaveBeenCalled();
  await clearExpiredTrash({ now: later });
  expect(store.size).toBe(1);
  expect(await listTrash({ now: later })).toEqual([]);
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

it('brings a thing back where the first try wanted it, and only once', async () => {
  const { id } = await putInTrash({ kind: 'flow', itemId: 'digest', label: 'Digest', payload: { id: 'digest' } });
  const agents = new Set(['digest']);
  const places: Array<{ id: string; isThere: boolean }> = [];
  const tryToRestore = (endsInBetween: boolean) => restoreTrashItem(id, async (_payload, _entry, placeFor) => {
    const place = await placeFor(`digest-${places.length + 2}`, wanted => agents.has(wanted));
    places.push(place);
    agents.add(place.id);
    if (endsInBetween) throw new Error('FLUJO ended');
  });

  await expect(tryToRestore(true)).rejects.toThrow('FLUJO ended');
  await tryToRestore(false);

  expect(places).toEqual([{ id: 'digest-2', isThere: false }, { id: 'digest-2', isThere: true }]);
  expect([...agents]).toEqual(['digest', 'digest-2']);
});

it('gives parts new ids when theirs are in use again, and they go on meaning each other, also on a second try', async () => {
  const parent = await putInTrash({ kind: 'package', itemId: 'team', label: 'Team', payload: { flows: ['lead', 'helper'] } });
  const part = (itemId: string, payload: object) => putInTrash({ kind: 'flow', itemId, label: itemId, payload: { id: itemId, ...payload }, parentId: parent.id });
  const [lead, helper] = [await part('lead', { calls: 'helper', says: 'Ask the helper.' }), await part('helper', { calls: 'lead' })];
  const here = new Set(['lead', 'helper']);
  const back: unknown[] = [];
  const restoreAll = (goesWrongAt?: string) => restoreTrashItem<{ id?: string }>(parent.id, async (payload, { itemId }) => {
    if (itemId === goesWrongAt) throw new Error('disk');
    if (payload.id) here.add(payload.id);
    back.push(payload);
  }, { flow: async id => here.has(id) });

  await expect(restoreAll('lead')).rejects.toThrow('disk');
  here.clear();
  await restoreAll();

  expect(back).toEqual([
    { id: helper.id, calls: lead.id },
    { id: lead.id, calls: helper.id, says: 'Ask the helper.' },
    { flows: [lead.id, helper.id] },
  ]);
});
