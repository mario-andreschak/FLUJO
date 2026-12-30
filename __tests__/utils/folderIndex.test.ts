/** The saved list of what the files of a folder hold. */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FolderIndex, markOf } from '@/utils/storage/folderIndex';
import { waitUntil } from '../helpers/waitFor';

let root: string;
let folder: string;
let indexFile: string;
const fileOf = (id: string) => path.join(folder, `${id}.json`);
const write = (id: string, word: string) => fs.writeFile(fileOf(id), JSON.stringify({ word }));

let read: string[];
let gone: string[];

function open(options: { version?: number; keepsOlder?: boolean } = {}): FolderIndex<string> {
  read = [];
  gone = [];
  const index: FolderIndex<string> = new FolderIndex<string>({
    indexFile, folder, version: options.version ?? 1,
    async read(files) {
      for (const { id, file } of files) {
        read.push(id);
        index.set(id, (JSON.parse(await fs.readFile(fileOf(id), 'utf8')) as { word?: string }).word, file);
      }
    },
    remove(id) { gone.push(id); index.set(id, undefined, undefined); },
    ...(options.keepsOlder && { take: (id, word, file) => index.put(id, word, file) }),
  });
  return index;
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-folder-index-'));
  folder = path.join(root, 'things');
  indexFile = path.join(root, 'indexes', 'things.json');
  await fs.mkdir(folder);
});
afterEach(async () => {
  jest.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function saved(words: Record<string, string>): Promise<void> {
  for (const [id, word] of Object.entries(words)) await write(id, word);
  const index = open();
  expect(await index.load()).toBe(false);
  await index.compare();
  await index.save();
}

it('answers from its file after a start and reads only what is different', async () => {
  await saved({ same: 'one', changed: 'two', deleted: 'three' });
  await write('changed', 'another');
  await write('new', 'four');
  await fs.unlink(fileOf('deleted'));

  const index = open();
  expect(await index.load()).toBe(true);
  expect(Object.fromEntries(index.entries)).toEqual({ same: 'one', changed: 'two', deleted: 'three' });
  await index.compare();
  expect(Object.fromEntries(index.entries)).toEqual({ same: 'one', changed: 'another', new: 'four' });
  expect(read.sort()).toEqual(['changed', 'new']);
  expect(gone).toEqual(['deleted']);
});

it('remembers what it leaves out, so it is not read again to find that out', async () => {
  await fs.writeFile(fileOf('nothing'), '{}');
  await saved({ one: 'one' });
  const index = open();
  await index.compare();
  expect(read).toEqual([]);
  expect([...index.entries.keys()]).toEqual(['one']);
});

it('keeps what was set before its file was read', async () => {
  await saved({ one: 'old', two: 'two' });
  const index = open();
  index.set('one', 'new', undefined);
  await index.load();
  expect(Object.fromEntries(index.entries)).toEqual({ one: 'new', two: 'two' });
});

it('starts empty with entries of another version, or shows them until the files are read again', async () => {
  await saved({ one: 'one' });
  const strict = open({ version: 2 });
  expect(await strict.load()).toBe(false);
  expect(strict.entries.size).toBe(0);

  const keeping = open({ version: 2, keepsOlder: true });
  expect(await keeping.load()).toBe(true);
  expect(keeping.entries.get('one')).toBe('one');
  await keeping.compare();
  expect(read).toEqual(['one']);
});

it.each(['', '{broken', '[{"version":1}\n,["one"', '{"summaryVersion":11,"chats":{}}'])('is made again when its file is damaged: %s', async (text) => {
  await saved({ one: 'one' });
  await fs.writeFile(indexFile, text);
  const index = open();
  await index.compare();
  expect(index.entries.get('one')).toBe('one');
});

it('is plain JSON with a line for each item', async () => {
  await saved({ one: 'one', two: 'two' });
  const text = await fs.readFile(indexFile, 'utf8');
  expect(text.split('\n')).toHaveLength(4);
  const [head, ...items] = JSON.parse(text);
  expect(head).toEqual({ version: 1 });
  expect(new Map(items.map(([id, ...rest]: unknown[]) => [id, rest]))).toEqual(new Map([
    ['one', ['one', await markOf(fileOf('one'))]], ['two', ['two', await markOf(fileOf('two'))]],
  ]));
});

it('lets others work while it reads and writes a long list', async () => {
  const index = open();
  for (let at = 0; at < 60_000; at += 1) index.put(`item-${at}`, `word ${at}`.repeat(10), { mtimeMs: at, size: at });
  const turnsDuring = async (work: () => Promise<unknown>) => {
    let turns = 0;
    const count = () => { turns += 1; next = setImmediate(count); };
    let next = setImmediate(count);
    await work();
    clearImmediate(next);
    return turns;
  };
  index.saveSoon();
  expect(await turnsDuring(() => index.save())).toBeGreaterThan(3);
  expect(await turnsDuring(() => open().load())).toBeGreaterThan(3);
});

it('tries again after the storage refused it', async () => {
  await write('one', 'one');
  const index = open();
  await index.compare();
  const rename = jest.spyOn(fs, 'rename').mockRejectedValue(Object.assign(new Error('full'), { code: 'ENOSPC' }));
  await index.save();
  expect(await markOf(indexFile)).toBeUndefined();
  rename.mockRestore();
  await index.save();
  expect(await open().load()).toBe(true);
});

it('is written less often the longer it is', () => {
  const index = open();
  for (let at = 0; at < 10_000; at += 1) index.put(`item-${at}`, 'word', { mtimeMs: at, size: at });
  const timers = jest.spyOn(globalThis, 'setTimeout').mockReturnValue({} as NodeJS.Timeout);
  index.saveSoon();
  expect(timers.mock.calls.map(([, pause]) => pause)).toEqual([10_000]);
});

it('waits longer each time the storage refuses it', async () => {
  await write('one', 'one');
  const index = open();
  const rename = jest.spyOn(fs, 'rename').mockRejectedValue(Object.assign(new Error('full'), { code: 'ENOSPC' }));
  const pauses: number[] = [];
  const start = setTimeout;
  jest.spyOn(globalThis, 'setTimeout').mockImplementation(((task: () => void, ms = 0) => {
    if (ms < 2_000) return start(task, ms);
    pauses.push(ms);
    if (pauses.length === 6) rename.mockRestore();
    return start(task, 0);
  }) as typeof setTimeout);
  await index.compare();
  await waitUntil(async () => await markOf(indexFile) !== undefined);
  await index.save();
  index.saveSoon();
  await index.save();
  expect(pauses).toEqual([2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 2_000]);
});

it('writes nothing for a folder that is gone', async () => {
  await saved({ one: 'one' });
  await fs.rm(root, { recursive: true, maxRetries: 10, retryDelay: 100 });
  const index = open();
  index.set('one', 'one', undefined);
  await index.save();
  expect(await markOf(root)).toBeUndefined();
});
