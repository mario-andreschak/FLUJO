/** The small in-memory list of a collection: read once, then followed with each save and delete. */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StorageKey } from '@/shared/types/storage';
import {
  clearItem, deleteCollectionItem, saveCollectionItem, saveItem,
} from '@/utils/storage/backend';
import { collectionIndex, openCollectionIndexes, rememberedItem } from '@/utils/storage/collectionIndex';
import { saveIndexesNow } from '@/utils/storage/folderIndex';
import { onStoredChange } from '@/utils/storage/storedChanges';
import { getWorkspaceDbDir, runWithWorkspace } from '@/utils/workspace';
import { forgetCachedWorkspace } from '@/utils/workspaceCaches';

interface Job { state: 'open' | 'done'; text?: string }
const openJobs = collectionIndex<Job, string>('test-jobs', (job, id) => job?.state === 'open' ? id.toUpperCase() : undefined);

const lastingJobs = collectionIndex<Job, { state: string }>('lasting-jobs', (job) => job ? { state: job.state } : undefined, { outlivesUpdate: true });

let root: string;
const previousRoot = process.env.FLUJO_DATA_DIR;
let workspaces = 0;
let workspace: string;
const inWorkspace = <T>(task: () => Promise<T>) => () => runWithWorkspace(workspace, task);
const names = async () => [...(await openJobs.checked()).values()].sort();

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-collection-index-'));
  process.env.FLUJO_DATA_DIR = root;
});
beforeEach(() => { workspace = `jobs-${++workspaces}`; });
afterEach(() => { jest.restoreAllMocks(); });
afterAll(async () => {
  if (previousRoot === undefined) delete process.env.FLUJO_DATA_DIR; else process.env.FLUJO_DATA_DIR = previousRoot;
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const readsOf = (spy: jest.SpyInstance) => spy.mock.calls.filter(([file]) => String(file).includes('test-jobs')).length;

it('reads the files once and then follows saves and deletes', inWorkspace(async () => {
  await saveCollectionItem('test-jobs', 'a', { state: 'open' });
  await saveCollectionItem('test-jobs', 'b', { state: 'done' });
  expect(await names()).toEqual(['A']);
  const reads = jest.spyOn(fs, 'readFile');
  const lists = jest.spyOn(fs, 'readdir');
  await saveCollectionItem('test-jobs', 'a', { state: 'done' });
  await saveCollectionItem('test-jobs', 'c', { state: 'open' });
  await saveCollectionItem('test-jobs', 'd', { state: 'open' });
  await deleteCollectionItem('test-jobs', 'd');
  expect(await names()).toEqual(['C']);
  expect(readsOf(reads) + readsOf(lists)).toBe(0);
}));

it('keeps the newer state when something is saved while the files are read for the first time', inWorkspace(async () => {
  for (const id of ['a', 'b', 'c']) await saveCollectionItem('test-jobs', id, { state: 'open' });
  const read = fs.readFile.bind(fs);
  let changed = false;
  jest.spyOn(fs, 'readFile').mockImplementation(async (...args: Parameters<typeof fs.readFile>) => {
    const old = await read(...args);
    if (!changed && String(args[0]).endsWith('b.json')) {
      changed = true;
      await saveCollectionItem('test-jobs', 'b', { state: 'done' });
      await deleteCollectionItem('test-jobs', 'c');
      await saveCollectionItem('test-jobs', 'x', { state: 'open' });
    }
    return old;
  });
  expect(await names()).toEqual(['A', 'X']);
}));

it('tries an item again that could not be read, and leaves a broken one out', inWorkspace(async () => {
  await saveCollectionItem('test-jobs', 'a', { state: 'open' });
  await saveCollectionItem('test-jobs', 'b', { state: 'open' });
  await saveCollectionItem('test-jobs', 'broken', { state: 'open' });
  await fs.writeFile(path.join(getWorkspaceDbDir(workspace), 'test-jobs', 'broken.json'), '{"state":');
  const read = fs.readFile.bind(fs);
  let busy = true;
  const spy = jest.spyOn(fs, 'readFile').mockImplementation(async (...args: Parameters<typeof fs.readFile>) => {
    if (busy && String(args[0]).endsWith('b.json')) throw Object.assign(new Error('in use'), { code: 'EIO' });
    return read(...args);
  });
  expect(await names()).toEqual(['A']);
  busy = false;
  expect(await names()).toEqual(['A', 'B']);
  spy.mockClear();
  expect(await names()).toEqual(['A', 'B']);
  expect(readsOf(spy)).toBe(0);
}));

it('starts again after the folder itself could not be listed', inWorkspace(async () => {
  await saveCollectionItem('test-jobs', 'a', { state: 'open' });
  const spy = jest.spyOn(fs, 'readdir').mockRejectedValueOnce(Object.assign(new Error('in use'), { code: 'EIO' }));
  await expect(names()).rejects.toThrow('in use');
  spy.mockRestore();
  expect(await names()).toEqual(['A']);
}));

describe('after a start', () => {
  const restart = async () => {
    await saveIndexesNow();
    forgetCachedWorkspace(workspace);
  };
  const known = async () => [...(await openJobs.known()).values()].sort();

  it('answers from what was saved, opens only what changed meanwhile, and tells it', inWorkspace(async () => {
    for (const id of ['a', 'b', 'c']) await saveCollectionItem('test-jobs', id, { state: 'open' });
    await names();
    await restart();
    const inJobs = (id: string) => path.join(getWorkspaceDbDir(workspace), 'test-jobs', `${id}.json`);
    await fs.writeFile(inJobs('b'), '{"state":"done"}');
    await fs.writeFile(inJobs('new'), '{"state":"open"}');
    await fs.unlink(inJobs('c'));
    const told: Array<string | undefined> = [];
    const stop = onStoredChange(({ collection, id }) => { if (collection === 'test-jobs') told.push(id); });
    const reads = jest.spyOn(fs, 'readFile');
    expect(await known()).toEqual(['A', 'B', 'C']);
    expect(await names()).toEqual(['A', 'NEW']);
    stop();
    expect(told.sort()).toEqual(['b', 'c', 'new']);
    expect(reads.mock.calls.filter(([file]) => /test-jobs.+\.json$/.test(String(file))).map(([file]) => path.basename(String(file))).sort())
      .toEqual(['b.json', 'new.json']);
    expect(await known()).toEqual(['A', 'NEW']);
  }));

  it('answers after an update from what the earlier FLUJO noted, and tells only what is different now', inWorkspace(async () => {
    for (const collection of ['test-jobs', 'lasting-jobs']) {
      for (const id of ['a', 'b', 'c']) await saveCollectionItem(collection, id, { state: 'open' });
    }
    await names();
    await lastingJobs.checked();
    await restart();
    for (const collection of ['test-jobs', 'lasting-jobs']) {
      const index = path.join(getWorkspaceDbDir(workspace), 'indexes', `${collection}.json`);
      await fs.writeFile(index, (await fs.readFile(index, 'utf8')).replace(/"version":"[^ ]+ /, '"version":"1.0.0 '));
    }
    await fs.writeFile(path.join(getWorkspaceDbDir(workspace), 'lasting-jobs', 'b.json'), '{"state":"done"}');
    const told: Array<string | undefined> = [];
    const stop = onStoredChange(({ collection, id }) => { if (collection === 'lasting-jobs') told.push(id); });
    const reads = jest.spyOn(fs, 'readFile');
    const openedIn = (collection: string) => reads.mock.calls.filter(([file]) => new RegExp(`${collection}[\\\\/]`).test(String(file))).length;
    expect([...(await lastingJobs.known()).values()].map(({ state }) => state)).toEqual(['open', 'open', 'open']);
    expect(openedIn('lasting-jobs')).toBe(0);
    expect(await known()).toEqual(['A', 'B', 'C']);
    expect(openedIn('test-jobs')).toBe(3);
    expect([...(await lastingJobs.checked())].sort()).toEqual([['a', { state: 'open' }], ['b', { state: 'done' }], ['c', { state: 'open' }]]);
    stop();
    expect(told).toEqual(['b']);
  }));

  it('opens nothing at all when nothing changed, also not what it leaves out', inWorkspace(async () => {
    await saveCollectionItem('test-jobs', 'a', { state: 'open' });
    await saveCollectionItem('test-jobs', 'b', { state: 'done' });
    await names();
    await saveCollectionItem('test-jobs', 'c', { state: 'open' });
    await restart();
    const reads = jest.spyOn(fs, 'readFile');
    await openCollectionIndexes();
    expect(await names()).toEqual(['A', 'C']);
    expect(reads.mock.calls.filter(([file]) => /test-jobs.+\.json$/.test(String(file)))).toEqual([]);
  }));
});

it('keeps workspaces apart and forgets a deleted one', async () => {
  await runWithWorkspace('jobs-one', () => saveCollectionItem('test-jobs', 'a', { state: 'open' }));
  await runWithWorkspace('jobs-two', () => saveCollectionItem('test-jobs', 'b', { state: 'open' }));
  expect(await runWithWorkspace('jobs-one', names)).toEqual(['A']);
  expect(await runWithWorkspace('jobs-two', names)).toEqual(['B']);
  await fs.rm(path.join(getWorkspaceDbDir('jobs-one'), 'test-jobs'), { recursive: true, maxRetries: 10, retryDelay: 100 });
  forgetCachedWorkspace('jobs-one');
  expect(await runWithWorkspace('jobs-one', names)).toEqual([]);
  expect(await runWithWorkspace('jobs-two', names)).toEqual(['B']);
});

it('remembers a single file and follows its saves', inWorkspace(async () => {
  const key = StorageKey.HUMAN_TASKS;
  expect(await rememberedItem(key, {})).toEqual({});
  await saveItem(key, { one: 1 });
  const reads = jest.spyOn(fs, 'readFile');
  expect(await rememberedItem(key, {})).toEqual({ one: 1 });
  expect(reads).not.toHaveBeenCalled();
  await clearItem(key);
  expect(await rememberedItem(key, { none: true })).toEqual({ none: true });
}));
