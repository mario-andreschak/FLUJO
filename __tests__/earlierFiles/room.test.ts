/**
 * How much of the disk earlier states of files take, what goes first, and that no trouble with the disk or the store
 * ever stops the work: a deletion nobody could take back then asks first.
 */
jest.mock('@/backend/services/mcp/isolation', () => ({
  ...jest.requireActual('@/backend/services/mcp/isolation'),
  assertMcpIsolationDispatch: jest.fn(async () => undefined),
}));
const mockDisk = { total: 0, keepFree: 0 };
jest.mock('@/backend/services/storageCare/diskSpace', () => ({
  diskSpace: async () => ({ free: 0, total: mockDisk.total, short: false }),
  diskSpaceToKeepFree: async () => mockDisk.keepFree,
}));

import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { chatPlaceOf } from '@/backend/services/approvals/chatPlace';
import { needsApproval } from '@/backend/services/approvals/needsApproval';
import { bringBackFiles, changedFiles } from '@/backend/services/earlierFiles/changedFiles';
import { askEarlierFiles, cleanEarlierFiles, earlierFilesFolder } from '@/backend/services/earlierFiles/earlierFilesWorker';
import { roomForEarlierFiles } from '@/backend/services/earlierFiles/room';
import { deleteChatRecords } from '@/backend/services/storageCare/chatRecords';
import { StorageKey } from '@/shared/types/storage';
import { clearItem, saveItem } from '@/utils/storage/backend';
import { chatInFolder, restartKeepingFiles, startApps, type ChatInFolder } from '../helpers/chatInFolder';
import { keepLogsNextToChats } from '../helpers/chatOnDisk';

startApps();
beforeAll(keepLogsNextToChats);

const MB = 1024 ** 2, GB = 1024 ** 3, DAY_MS = 24 * 60 * 60 * 1000;
const keepAtMost = (maxBytes: number, facts: object = {}) =>
  saveItem(StorageKey.SNAPSHOT_RETENTION_POLICY, { enabled: true, automaticCleanup: true, maxBytes, maxAgeMs: Number.MAX_SAFE_INTEGER, ...facts });

let count = 0;
let chat: ChatInFolder;
beforeEach(async () => {
  Object.assign(mockDisk, { total: 100 * GB, keepFree: 0 });
  await clearItem(StorageKey.SNAPSHOT_RETENTION_POLICY);
  await restartKeepingFiles();
  chat = await chatInFolder(`room-${count += 1}`);
});
afterEach(async () => {
  await askEarlierFiles('forgetAll', {});
  await fs.rm(path.dirname(chat.folder), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const canComeBack = async () => Object.fromEntries((await changedFiles({ chat: chat.id })).files.map(file => [file.shown, file.canComeBack]));
const removal = async (name: string) => needsApproval(
  'matters', { tool: 'delete', app: 'filesystem', kind: 'files', readOnly: false, destructive: true, args: { path: chat.at(name) } }, await chatPlaceOf(chat.id),
);

it('takes a twentieth of the disk, at least 5 GB, and what somebody set before counts until it is given back', async () => {
  mockDisk.total = 2_000 * GB;
  expect(await roomForEarlierFiles()).toEqual({ most: 100 * GB, inCase: 50 * GB, keepFree: 0 });
  mockDisk.total = 40 * GB;
  expect((await roomForEarlierFiles()).most).toBe(5 * GB);
  await keepAtMost(2 * GB, { maxAgeMs: 7 * DAY_MS });
  const set = await roomForEarlierFiles();
  expect(set.most).toBe(2 * GB);
  expect(Date.now() - set.oldest!).toBeGreaterThanOrEqual(7 * DAY_MS);
  await keepAtMost(2 * GB, { automaticCleanup: false });
  expect(await roomForEarlierFiles()).toMatchObject({ most: 40 * GB, inCase: 2.5 * GB, keepFree: 0 });
});

it('clears away the oldest when the room is used up, and says of which file it knows nothing any more', async () => {
  await keepAtMost(3 * MB);
  await restartKeepingFiles();
  for (const name of ['1.bin', '2.bin', '3.bin', '4.bin']) await chat.write(name, randomBytes(MB));
  for (const name of ['1.bin', '2.bin', '3.bin', '4.bin']) await chat.calls('filesystem', 'delete', { path: name });

  expect(await canComeBack()).toEqual({ '1.bin': false, '2.bin': true, '3.bin': true, '4.bin': true });
  const { files } = await bringBackFiles({ chat: chat.id }, { chat: chat.id });
  expect(files.find(({ shown }) => shown === '1.bin')?.outcome).toBe('notKept');
  expect((await fs.readdir(chat.folder)).toSorted()).toEqual(['2.bin', '3.bin', '4.bin']);
});

it('works on without room, and then asks before a file is gone for good', async () => {
  await chat.write('Brief.txt', 'Sehr geehrte Frau Meyer');
  expect(await removal('Brief.txt')).toEqual({ ask: false });

  await keepAtMost(0);
  await cleanEarlierFiles();
  expect(await askEarlierFiles('status', {})).toMatchObject({ isFull: true });
  expect(await removal('Brief.txt')).toMatchObject({ ask: true, question: { reason: 'deleteForGood', about: 'Brief.txt' } });
  expect(await removal('nicht da.txt')).toEqual({ ask: false });
  await chat.calls('filesystem', 'write_file', { path: 'Brief.txt', content: 'neu', overwrite: true });
  expect(await chat.read('Brief.txt')).toBe('neu');
  expect(await canComeBack()).toEqual({ 'Brief.txt': false });
});

it('asks before it deletes a file larger than all the room there is, and not before parts a program makes again', async () => {
  await keepAtMost(2 * MB);
  await restartKeepingFiles();
  await chat.write('Film.mp4', randomBytes(3 * MB));
  await chat.write('Notiz.txt', 'klein');
  await chat.write('node_modules/groß.bin', randomBytes(3 * MB));
  expect(await removal('Film.mp4')).toMatchObject({ ask: true, question: { about: 'Film.mp4' } });
  expect(await removal('Notiz.txt')).toEqual({ ask: false });
  expect(await removal('node_modules')).toEqual({ ask: false });
});

it('goes on after its store was damaged, and keeps what is left of it', async () => {
  await chat.write('Alt.txt', 'früher');
  await chat.calls('filesystem', 'delete', { path: 'Alt.txt' });
  await restartKeepingFiles();
  const store = path.join(earlierFilesFolder(), 'files.sqlite');
  await Promise.all(['-wal', '-shm'].map(end => fs.rm(store + end, { force: true })));
  await fs.writeFile(store, 'this is no database '.repeat(500));

  await chat.write('Neu.txt', 'jetzt');
  await chat.calls('filesystem', 'delete', { path: 'Neu.txt' });
  await bringBackFiles({ chat: chat.id }, { chat: chat.id });
  expect(await chat.read('Neu.txt')).toBe('jetzt');
  expect((await fs.readdir(earlierFilesFolder())).filter(name => name.startsWith('damaged-'))).toHaveLength(1);
});

it('lets go of the files of a chat that is deleted, and of nothing another chat needs', async () => {
  await chat.write('Seins.txt', 'nur hier');
  await chat.write('Beider.txt', 'in beiden Chats');
  await chat.calls('filesystem', 'delete', { path: 'Seins.txt' });
  await chat.calls('filesystem', 'delete', { path: 'Beider.txt' });
  const other = await chatInFolder(`room-${count += 1}`);
  await other.write('Beider.txt', 'in beiden Chats');
  await other.calls('filesystem', 'delete', { path: 'Beider.txt' });

  expect(await deleteChatRecords(new Set([chat.id]))).toEqual(new Set());
  await cleanEarlierFiles();
  expect((await changedFiles({ chat: chat.id })).files).toEqual([]);
  expect(await askEarlierFiles('status', {})).toMatchObject({ count: 1 });
  await bringBackFiles({ chat: other.id }, { chat: other.id });
  expect(await other.read('Beider.txt')).toBe('in beiden Chats');
  await fs.rm(path.dirname(other.folder), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
