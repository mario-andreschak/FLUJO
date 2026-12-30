/**
 * What must never happen to files of a person: going back, clearing up, a full disk or another chat makes them lose
 * something they still had. Through the real way of a call, as in earlierFiles.test.ts.
 */
jest.mock('@/backend/services/mcp/isolation', () => ({
  ...jest.requireActual('@/backend/services/mcp/isolation'),
  assertMcpIsolationDispatch: jest.fn(async () => undefined),
}));

import { execFile, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promises as fs, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { chatPlaceOf } from '@/backend/services/approvals/chatPlace';
import { needsApproval } from '@/backend/services/approvals/needsApproval';
import { copyConversation } from '@/backend/execution/flow/copyConversation';
import { flushConversationLog } from '@/backend/execution/flow/conversationLog';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { shownMessages } from '@/backend/execution/flow/shownMessages';
import { bringBackFiles, changedFiles } from '@/backend/services/earlierFiles/changedFiles';
import { askEarlierFiles, askEarlierFilesBeforeCall } from '@/backend/services/earlierFiles/earlierFilesWorker';
import { EARLIER_FILES_WORKER_SOURCE } from '@/backend/services/earlierFiles/earlierFilesWorkerSource';
import { StorageKey } from '@/shared/types/storage';
import { countOfFiles, withFiles } from '@/shared/utils/talkTurns';
import { clearItem, saveItem } from '@/utils/storage/backend';
import { chatInFolder, restartKeepingFiles, startApps, type ChatInFolder } from '../helpers/chatInFolder';
import { keepLogsNextToChats } from '../helpers/chatOnDisk';
import { itWithRealShell } from '../helpers/childProcessCapability';
import { nextTurn } from '../helpers/waitFor';

startApps();
beforeAll(keepLogsNextToChats);

const MB = 1024 ** 2;
const keepAtMost = async (maxBytes: number) => {
  await saveItem(StorageKey.SNAPSHOT_RETENTION_POLICY, { enabled: true, automaticCleanup: true, maxBytes, maxAgeMs: Number.MAX_SAFE_INTEGER });
  await restartKeepingFiles();
};

let count = 0;
let chat: ChatInFolder;
beforeEach(async () => {
  await clearItem(StorageKey.SNAPSHOT_RETENTION_POLICY);
  await restartKeepingFiles();
  chat = await chatInFolder(`safe-${count += 1}`);
});
afterEach(async () => {
  await askEarlierFiles('forgetAll', {});
  await fs.rm(path.dirname(chat.folder), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const goBack = async (id = chat.id) =>
  Object.fromEntries((await bringBackFiles({ chat: id }, { chat: id })).files.map(({ shown, outcome }) => [shown, outcome]));
const talkOf = async (id: string) => {
  await flushConversationLog(id);
  return withFiles([], shownMessages((await loadConversationState(id))!).flatMap(({ changedFiles: files }) => files ?? []));
};
const removal = async (name: string) => (await needsApproval(
  'matters', { tool: 'delete', app: 'filesystem', kind: 'files', readOnly: false, destructive: true, args: { path: chat.at(name) } }, await chatPlaceOf(chat.id),
)).question;

describe('a file that was moved', () => {
  const film = randomBytes(400 * 1024);

  it('comes back as it was after it was overwritten under its new name', async () => {
    await chat.write('Film.mp4', film);
    await chat.calls('filesystem', 'move', { source: 'Film.mp4', destination: 'Alt/Film.mp4' });
    await chat.calls('filesystem', 'write_file', { path: 'Alt/Film.mp4', content: 'nur Text', overwrite: true });
    await goBack();
    expect((await fs.readFile(chat.at('Film.mp4'))).equals(film)).toBe(true);
    expect(await chat.read('Alt/Film.mp4')).toBeUndefined();
  });

  itWithRealShell('comes back as it was after a command wrote into it at its new place', async () => {
    await chat.write('Film.mp4', film);
    await chat.runs('mkdir Alt && mv Film.mp4 Alt && echo mehr >> Alt/Film.mp4');
    await chat.runs('echo mehr >> Alt/Film.mp4');
    await goBack();
    expect((await fs.readFile(chat.at('Film.mp4'))).equals(film)).toBe(true);
  });

  it('is still there when there is no room to keep anything', async () => {
    await keepAtMost(0);
    await chat.write('Film.mp4', film);
    await chat.calls('filesystem', 'move', { source: 'Film.mp4', destination: 'Alt/Film.mp4' });
    expect(await goBack()).toMatchObject({ 'Film.mp4': 'back' });
    expect((await fs.readFile(chat.at('Film.mp4'))).equals(film)).toBe(true);
  });

  it('does not push out what others need when a whole folder gets another name', async () => {
    await keepAtMost(4 * MB);
    for (const name of ['1.bin', '2.bin', '3.bin']) {
      await chat.write(name, randomBytes(MB));
      await chat.calls('filesystem', 'delete', { path: name });
    }
    for (let index = 0; index < 8; index += 1) await chat.write(`Fotos/${index}.bin`, randomBytes(MB));
    await chat.calls('filesystem', 'move', { source: 'Fotos', destination: 'Fotos 2026' });
    const { files } = await changedFiles({ chat: chat.id });
    expect(files.filter(({ canComeBack }) => !canComeBack)).toEqual([]);
    expect(new Set(Object.values(await goBack()))).toEqual(new Set(['back']));
    expect((await fs.readdir(chat.at('Fotos'))).length).toBe(8);
  });
});

describe('what a person writes', () => {
  it('stays when a call was cut off before FLUJO saw what it changed', async () => {
    await askEarlierFiles('begin', { call: { chat: chat.id, conversation: chat.id }, named: [], folders: [chat.folder], wait: 60_000 });
    await chat.write('Von mir.txt', 'mein Brief');
    await restartKeepingFiles();
    expect((await changedFiles({ chat: chat.id })).files).toMatchObject([{ shown: 'Von mir.txt', isUnsure: true }]);
    await goBack();
    expect(await chat.read('Von mir.txt')).toBe('mein Brief');
  });

  it('is not laid at the door of an AI whose call began later', async () => {
    const first = await askEarlierFiles('begin', { call: { chat: chat.id, conversation: chat.id }, named: [], folders: [chat.folder], wait: 60_000 });
    await chat.write('Von dem ersten.txt', 'a');
    const other = await askEarlierFiles('begin', { call: { chat: 'other', conversation: 'other' }, named: [], folders: [chat.folder], wait: 60_000 });
    await askEarlierFiles('end', { call: other.id });
    await askEarlierFiles('end', { call: first.id });
    expect((await changedFiles({ calls: [other.id] })).files).toEqual([]);
    expect((await changedFiles({ calls: [first.id] })).files).toMatchObject([{ kind: 'new' }]);
  });
});

describe('a question before files are gone for good', () => {
  it('names the folder when all in it would be lost, and else how many', async () => {
    await keepAtMost(2 * MB);
    for (const name of ['a.bin', 'b.bin', 'c.bin']) await chat.write(`Alt/${name}`, randomBytes(3 * MB));
    expect(await removal('Alt')).toEqual({ reason: 'deleteForGood', about: 'Alt', lost: { count: 3, isWhole: true } });
    await chat.write('Alt/notiz.txt', 'klein');
    expect(await removal('Alt')).toEqual({ reason: 'deleteForGood', about: expect.stringMatching(/^Alt[\\/][abc]\.bin$/), lost: { count: 3, isWhole: false } });
    expect(await removal('Alt/notiz.txt')).toBeUndefined();
  });
});

describe('keeping a large file', () => {
  it('holds up nobody else', async () => {
    /** On another disk than the store, so that no file system can share its content instead of copying it. */
    const disk = await fs.mkdtemp(path.join(process.platform === 'linux' ? '/dev/shm' : os.tmpdir(), 'flujo-film-'));
    const film = path.join(disk, 'Film.mp4');
    await fs.writeFile(film, '');
    await fs.truncate(film, 256 * MB);
    await chat.write('Notiz.txt', 'klein');
    const begin = (file: string) => askEarlierFiles('begin', { call: { chat: file }, named: [{ file, how: 'changed' }], folders: [], wait: 0 }).then(({ notKept }) => { expect(notKept).toEqual([]); return file; });
    const filmIsKept = begin(film);
    expect(await Promise.race([filmIsKept, begin(chat.at('Notiz.txt'))])).toBe(chat.at('Notiz.txt'));
    await filmIsKept;
    await fs.rm(disk, { recursive: true, maxRetries: 10, retryDelay: 100 });
  });

  it('ends with the call when somebody stops it, and what was begun is ended', async () => {
    const late = new Promise<{ id: number }>(resolve => {
      void askEarlierFilesBeforeCall('begin', { call: { chat: chat.id }, named: [], folders: [chat.folder], wait: 0 }, { signal: AbortSignal.abort(), onLate: resolve }).catch(() => undefined);
    });
    expect((await late).id).toBeGreaterThan(0);
    await expect(askEarlierFilesBeforeCall('begin', { call: { chat: chat.id }, named: [], folders: [], wait: 0 }, { signal: AbortSignal.abort() })).rejects.toThrow();
  });
});

describe('what the talk and the details say', () => {
  it('is every new file, also one that comes while FLUJO still looks at another one beside it', async () => {
    const film = randomBytes(MB / 2);
    for (let round = 0; round < 30; round += 1) {
      const files = [chat.at(`Film ${round}.mp4`), chat.at(`Notiz ${round}.txt`)];
      const [filming, noting] = await Promise.all(files.map(file => askEarlierFiles('begin', {
        call: { chat: chat.id, conversation: chat.id }, named: [{ file, how: 'changed' }], folders: [], wait: 0,
      })));
      await fs.writeFile(files[0], film);
      const filmed = askEarlierFiles('end', { call: filming.id });
      for (const began = performance.now(); performance.now() - began < round / 5;) await nextTurn();
      writeFileSync(files[1], 'neu');
      await Promise.all([filmed, askEarlierFiles('end', { call: noting.id })]);
    }
    const { files } = await changedFiles({ chat: chat.id });
    expect(files.filter(({ path: file }) => file.endsWith('.txt'))).toHaveLength(30);
  });

  itWithRealShell('is the real number, also of more files than the talk names', async () => {
    await chat.write('viele.mjs', "import fs from 'node:fs'; for (let index = 0; index < 250; index++) fs.writeFileSync(index + '.txt', 'x');");
    await chat.runs('node viele.mjs');
    const files = await talkOf(chat.id);
    expect([files.length, countOfFiles(files)]).toEqual([200, 250]);
    await bringBackFiles({ chat: chat.id, calls: files[0].calls! }, { chat: chat.id });
    expect(countOfFiles(await talkOf(chat.id))).toBe(0);
    expect(await fs.readdir(chat.folder)).toEqual(['viele.mjs']);
  });

  it('still names what was changed after everything that was kept is deleted', async () => {
    await chat.write('Brief.txt', 'früher');
    await chat.calls('filesystem', 'delete', { path: 'Brief.txt' });
    await askEarlierFiles('forgetAll', {});
    expect((await changedFiles({ chat: chat.id })).files).toMatchObject([{ shown: 'Brief.txt', kind: 'deleted', canComeBack: false }]);
    expect(await goBack()).toEqual({ 'Brief.txt': 'notKept' });
  });

  it('is in a copy of the chat only what was done, and that its files are kept with the other one', async () => {
    await chat.write('Brief.txt', 'früher');
    await chat.calls('filesystem', 'delete', { path: 'Brief.txt' });
    await flushConversationLog(chat.id);
    const state = getConversationStates().get(chat.id)!;
    const copy = await copyConversation(state, shownMessages(state));
    expect(await talkOf(copy)).toEqual([{ path: 'Brief.txt', status: 'D' }]);
    expect(await changedFiles({ chat: copy })).toMatchObject({ files: [], asBefore: [], isForgotten: true });
    expect((await bringBackFiles({ chat: copy }, { chat: copy, paths: [chat.at('Brief.txt')] })).files).toMatchObject([{ outcome: 'notKept' }]);
    expect((await changedFiles({ chat: chat.id })).isForgotten).toBe(false);
    expect(await goBack()).toEqual({ 'Brief.txt': 'back' });
  });

  it('is that files are as before once they were taken back', async () => {
    await chat.write('Brief.txt', 'früher');
    await chat.calls('filesystem', 'delete', { path: 'Brief.txt' });
    await goBack();
    expect(await changedFiles({ chat: chat.id })).toMatchObject({ files: [], asBefore: [{ shown: 'Brief.txt' }], isForgotten: false });
  });
});

/** How a program gets a disk of its own that can really be filled. Only Linux has a way, and some systems let only an administrator take it. */
const ownDisk = [['unshare', '-Urm'], ['sudo', '-n', 'unshare', '-m']].find(([program, ...args]) => {
  try {
    execFileSync(program, [...args, 'mount', '-t', 'tmpfs', 'none', '/mnt'], { stdio: 'ignore' });
    return true;
  } catch { return false; }
});

(ownDisk ? it : it.skip)('makes room on a disk that is really full, and keeps a file before it is deleted', async () => {
  const script = path.join(path.dirname(chat.folder), 'full.cjs');
  await fs.writeFile(script, `
    const { Worker } = require('node:worker_threads'), fs = require('node:fs');
    const start = () => {
      const worker = new Worker(${JSON.stringify(EARLIER_FILES_WORKER_SOURCE)}, { eval: true, workerData: { folder: '/mnt/store' } });
      worker.postMessage({ type: 'room', most: 40 * 1024 ** 2, inCase: 20 * 1024 ** 2, keepFree: 1024 ** 2, own: [] });
      let number = 0;
      return { worker, ask: (type, question) => new Promise((resolve, reject) => {
        const mine = number += 1;
        worker.on('message', answer => { if (answer.type === 'answer' && answer.number === mine) (answer.error === undefined ? resolve(answer.answer) : reject(new Error(answer.error))); });
        worker.postMessage({ ...question, type, number: mine });
      }) };
    };
    const removes = async (keeper, file) => {
      const { id, notKept } = await keeper.ask('begin', { call: { chat: file }, named: [{ file, how: 'deleted' }], folders: [], wait: 0 });
      fs.rmSync(file);
      await keeper.ask('end', { call: id });
      return notKept;
    };
    (async () => {
      let keeper = start();
      for (let index = 0; index < 20; index += 1) {
        fs.writeFileSync('/mnt/old' + index, Buffer.alloc(1024 ** 2, index));
        await removes(keeper, '/mnt/old' + index);
      }
      fs.writeFileSync('/mnt/Brief.txt', 'nur hier');
      await keeper.worker.terminate();
      keeper = start();
      const filler = fs.openSync('/mnt/filler', 'w');
      try { for (;;) fs.writeSync(filler, Buffer.alloc(4096, 1)); } catch {}
      const lost = await keeper.ask('wouldBeGone', { files: ['/mnt/Brief.txt'] });
      const notKept = await removes(keeper, '/mnt/Brief.txt');
      const { results } = await keeper.ask('bringBack', { selection: { chat: '/mnt/Brief.txt' }, call: {} });
      console.log(JSON.stringify({ lost, notKept, outcomes: results.map(({ outcome }) => outcome), text: fs.readFileSync('/mnt/Brief.txt', 'utf8') }));
      await keeper.worker.terminate();
    })();`);
  const [program, ...args] = ownDisk!;
  const { stdout } = await promisify(execFile)(program, [...args, 'sh', '-c', 'mount -t tmpfs -o size=64m none /mnt && mkdir /mnt/store && exec "$0" "$1"', process.execPath, script]);
  expect(JSON.parse(stdout)).toEqual({ notKept: [], outcomes: ['back'], text: 'nur hier' });
}, 60_000);
