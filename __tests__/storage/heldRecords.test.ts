/** Records the storage refuses are held, read from memory, shown as not saved yet and stored later. */
const files = new Map<string, unknown>();
let refusal: Error | undefined;
const save = jest.fn(async (collection: string, id: string, value: unknown) => {
  if (refusal) throw refusal;
  files.set(`${collection}/${id}`, structuredClone(value));
});
jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('@/utils/storage/backend'),
  saveCollectionItem: (...args: unknown[]) => save(...args as [string, string, unknown]),
  loadCollectionItem: async (collection: string, id: string, fallback: unknown) => files.get(`${collection}/${id}`) ?? fallback,
  listCollectionItems: async (collection: string) => [...files].filter(([key]) => key.startsWith(`${collection}/`)).map(([, value]) => value),
  deleteCollectionItem: async (collection: string, id: string) => { files.delete(`${collection}/${id}`); },
  async* readCollectionItems(collection: string) {
    for (const [key, item] of files) if (key.startsWith(`${collection}/`)) yield { id: key.slice(collection.length + 1), item };
  },
}));

import { GET } from '@/app/api/storage-status/route';
import { saveUntilStored, waitingSaves } from '@/utils/durableSave';
import { HeldCollection } from '@/utils/storage/heldRecords';
import { waitUntil } from '../helpers/waitFor';
import { makeLocalRequest } from '../utils/localRequest';

const diskFull = () => Object.assign(new Error('disk full'), { code: 'ENOSPC' });
const goals = new HeldCollection<{ id: string; status: string }>('goals', 'goal', record => record.id);

beforeEach(() => { files.clear(); refusal = undefined; save.mockClear(); });

describe('records the storage refuses', () => {
  it('returns at once, gives the newest state, says why and stores that state when there is space again', async () => {
    await goals.save('a', { id: 'a', status: 'running' });
    refusal = diskFull();
    expect(await goals.save('a', { id: 'a', status: 'pausing' })).toBe(false);
    expect(await goals.save('a', { id: 'a', status: 'paused' })).toBe(false);
    expect(await goals.load('a')).toEqual({ id: 'a', status: 'paused' });
    expect(await goals.list()).toEqual([{ id: 'a', status: 'paused' }]);
    expect(files.get('goals/a')).toEqual({ id: 'a', status: 'running' });

    await waitUntil(() => waitingSaves().length === 1);
    const response = await GET(makeLocalRequest());
    expect(await response.json()).toEqual({ waiting: [{ kind: 'goal', id: 'a', problem: 'full' }], traceNotWritten: false, workWaitsForMemory: false, isComputerUnknown: false, didPeopleSignInBefore: false });

    refusal = undefined;
    await goals.stored('a');
    expect(files.get('goals/a')).toEqual({ id: 'a', status: 'paused' });
    expect(waitingSaves()).toEqual([]);
    expect(await goals.save('a', { id: 'a', status: 'running' })).toBe(true);
  });

  it('counts them in the index of the collection, also when they waited before it was built', async () => {
    const teams = new HeldCollection<{ id: string; status: string }>('teams', 'team', record => record.id);
    await teams.save('old', { id: 'old', status: 'running' });
    refusal = diskFull();
    await teams.save('old', { id: 'old', status: 'done' });
    await teams.save('new', { id: 'new', status: 'running' });
    const running = teams.index(record => record.status === 'running' ? true : undefined);
    expect([...(await running.checked()).keys()]).toEqual(['new']);
    await teams.delete('new');
    await teams.delete('old');
  });

  it('deletes a record that waits for the storage, and it does not come back', async () => {
    refusal = diskFull();
    await goals.save('b', { id: 'b', status: 'running' });
    await goals.delete('b');
    refusal = undefined;
    await waitUntil(() => waitingSaves().length === 0);
    expect(await goals.load('b')).toBeNull();
    expect(files.size).toBe(0);
  });

  it('does not bring a record back when an older save fails after it was deleted', async () => {
    let failOlder!: () => void;
    save.mockImplementationOnce(async () => new Promise<void>((_resolve, reject) => {
      failOlder = () => reject(diskFull());
    }));
    const older = goals.save('deleted', { id: 'deleted', status: 'running' });
    await waitUntil(() => failOlder !== undefined);
    await goals.delete('deleted');
    failOlder();
    await older;
    expect(await goals.load('deleted')).toBeNull();
    expect(waitingSaves()).toEqual([]);
  });

  it('does not replace a newer state when an older save fails later', async () => {
    let failOlder!: () => void;
    save.mockImplementationOnce(async () => new Promise<void>((_resolve, reject) => {
      failOlder = () => reject(diskFull());
    }));
    const older = goals.save('newer', { id: 'newer', status: 'running' });
    await waitUntil(() => failOlder !== undefined);
    expect(await goals.save('newer', { id: 'newer', status: 'paused' })).toBe(true);
    failOlder();
    await older;
    expect(await goals.load('newer')).toEqual({ id: 'newer', status: 'paused' });
    expect(waitingSaves()).toEqual([]);
  });

  it('does not write an older state over a newer one when the older save is tried again', async () => {
    save.mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }));
    const older = goals.save('again', { id: 'again', status: 'running' });
    expect(await goals.save('again', { id: 'again', status: 'paused' })).toBe(true);
    await older;
    expect(await goals.load('again')).toEqual({ id: 'again', status: 'paused' });
  });

  it('passes on what trying again cannot fix', async () => {
    refusal = new TypeError('Converting circular structure to JSON');
    await expect(goals.save('c', { id: 'c', status: 'running' })).rejects.toBe(refusal);
    const operation = jest.fn(async () => { throw refusal; });
    await expect(saveUntilStored(operation, { kind: 'workflow', id: 'w' })).rejects.toBe(refusal);
    expect(operation).toHaveBeenCalledTimes(1);
    expect(waitingSaves()).toEqual([]);
  });
});
