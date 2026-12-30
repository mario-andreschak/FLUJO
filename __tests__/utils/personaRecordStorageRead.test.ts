import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  getLegacyCollectionItemPath, getShardedCollectionItemPath, loadItem, loadItemForBackup, loadShardedCollectionItem,
  PersonaShardCollisionError, saveShardedCollectionItem, getShardedCollectionItemStats, withConversationSnapshot,
} from '@/utils/storage/backend';
import type { StorageKey } from '@/shared/types/storage';

let mockStorageRoot: string;
jest.mock('@/utils/workspace', () => ({
  ...jest.requireActual('@/utils/workspace'),
  getWorkspaceDataDir: () => mockStorageRoot,
  workspaceCacheKey: (...parts: string[]) => [mockStorageRoot, ...parts].join('/'),
}));
jest.mock('@/utils/logger', () => ({ createLogger: () => ({ verbose() {}, debug() {}, warn() {}, error() {} }) }));
const collection = 'persona-work-items';
const personaId = 'persona';
const recordId = 'record';
const original = { id: recordId, personaId, goal: { pendingDispatchId: 'dispatch' } };
const cancelled = { id: recordId, personaId, goal: { cancellationRequestedAt: 1234 } };
let file: string;
beforeEach(async () => {
  mockStorageRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-persona-storage-read-'));
  await saveShardedCollectionItem(collection, personaId, recordId, original);
  file = getShardedCollectionItemPath(collection, personaId, recordId);
});
afterEach(async () => {
  jest.restoreAllMocks();
  if (path.dirname(path.resolve(mockStorageRoot)) !== path.resolve(os.tmpdir()) || !path.basename(mockStorageRoot).startsWith('flujo-persona-storage-read-')) {
    throw new Error('Unsafe Persona storage fixture cleanup');
  }
  await fs.rm(mockStorageRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
describe.each([
  ['a saved item', () => loadItem('models' as StorageKey, 'nothing yet')],
  ['a saved item for a backup', () => loadItemForBackup('models' as StorageKey, 'nothing yet')],
  ['a chat', () => withConversationSnapshot('chat', async state => state ?? 'nothing yet')],
])('reading %s while the data folder is missing', (_what, read) => {
  beforeEach(() => fs.rm(mockStorageRoot, { recursive: true, maxRetries: 10, retryDelay: 100 }));

  it('brings the folder back', async () => {
    expect(await read()).toBe('nothing yet');
    expect(await fs.readdir(mockStorageRoot)).toEqual(['db']);
  });

  it('fails when the folder cannot be brought back, instead of saying nothing was saved', async () => {
    jest.spyOn(fs, 'mkdir').mockRejectedValue(Object.assign(new Error('permission denied'), { code: 'EACCES' }));
    await expect(read()).rejects.toMatchObject({ code: 'EACCES' });
  });
});
function replaceBeforeOpen(value: unknown) {
  const open = fs.open.bind(fs);
  let changed = false;
  jest.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
    if (args[0] === file && !changed) {
      changed = true;
      const temp = path.join(mockStorageRoot, 'fresh-record.json');
      await fs.writeFile(temp, JSON.stringify(value), { mode: 0o600 });
      await fs.rename(temp, file);
    }
    return open(...args);
  });
}
it('returns the newly persisted cancellation record through the real shard loader', async () => {
  replaceBeforeOpen(cancelled);
  expect(await loadShardedCollectionItem(collection, personaId, recordId, null)).toEqual(cancelled);
  expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual(cancelled);
});
it('waits for the new record while the old one, which has no name left, still shows in its place', async () => {
  const lstat = fs.lstat.bind(fs);
  let looks = 0;
  jest.spyOn(fs, 'lstat').mockImplementation(async (...args) => {
    const stats = await lstat(...args);
    if (args[0] !== file || looks >= 2) return stats;
    looks += 1;
    if (looks === 2) await fs.writeFile(file, JSON.stringify(cancelled));
    return Object.assign(stats, { nlink: BigInt(0) });
  });
  expect(await loadShardedCollectionItem(collection, personaId, recordId, null)).toEqual(cancelled);
});

it('looks at the folders once for all records that are read at the same time', async () => {
  const ids = Array.from({ length: 24 }, (_, index) => `record-${index}`);
  for (const id of ids) await saveShardedCollectionItem(collection, personaId, id, { ...original, id });
  const looks = jest.spyOn(fs, 'lstat');
  const looksAtFolder = async (read: () => Promise<unknown>) => {
    looks.mockClear();
    await read();
    return looks.mock.calls.filter(([looked]) => looked === path.dirname(file)).length;
  };
  const load = (id: string) => loadShardedCollectionItem<{ id: string } | null>(collection, personaId, id, null);
  const forOne = await looksAtFolder(() => load(recordId));
  const forAll = await looksAtFolder(async () => expect((await Promise.all(ids.map(load))).map((record) => record?.id)).toEqual(ids));
  expect(forAll).toBeLessThan(forOne * 4);
});
it('reports metadata from the fresh accepted record rather than the obsolete snapshot', async () => {
  replaceBeforeOpen(cancelled);
  expect(await getShardedCollectionItemStats(collection, personaId, recordId)).toEqual(expect.objectContaining({
    sizeBytes: Buffer.byteLength(JSON.stringify(cancelled)),
  }));
});
it.each([{ ...cancelled, personaId: 'other-persona' }, { ...cancelled, id: 'other-record' }])(
  'retains the Persona and record identity guard after a qualified filesystem replacement (%j)', async value => {
    replaceBeforeOpen(value);
    await expect(loadShardedCollectionItem(collection, personaId, recordId, null)).rejects.toThrow('does not match requested Persona');
  },
);
it('retains the flat/sharded collision guard after accepting a fresh replacement', async () => {
  await fs.writeFile(getLegacyCollectionItemPath(collection, recordId), JSON.stringify(original), { mode: 0o600 });
  replaceBeforeOpen(cancelled);
  await expect(loadShardedCollectionItem(collection, personaId, recordId, null)).rejects.toBeInstanceOf(PersonaShardCollisionError);
});
