/** What FLUJO 3.51 and older kept of the files of a chat, in a git repository per folder, can still come back. */
jest.mock('@/backend/services/mcp/isolation', () => ({
  ...jest.requireActual('@/backend/services/mcp/isolation'),
  assertMcpIsolationDispatch: jest.fn(async () => undefined),
}));

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { flushConversationLog } from '@/backend/execution/flow/conversationLog';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { bringBackFiles, changedFiles } from '@/backend/services/earlierFiles/changedFiles';
import { earlierFilesFolder } from '@/backend/services/earlierFiles/earlierFilesWorker';
import { chatInFolder, startApps, type ChatInFolder } from '../helpers/chatInFolder';
import { keepLogsNextToChats } from '../helpers/chatOnDisk';

startApps();
beforeAll(keepLogsNextToChats);

let chat: ChatInFolder;
afterEach(() => fs.rm(path.dirname(chat.folder), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

/** The folder as an older FLUJO kept it. */
async function keptByOlder(): Promise<string> {
  const repository = path.join(earlierFilesFolder(), createHash('sha1').update(chat.folder).digest('hex').slice(0, 16), 'git');
  await fs.mkdir(repository, { recursive: true });
  const git = simpleGit(chat.folder, { unsafe: { allowUnsafeConfigPaths: true } });
  const run = (...args: string[]) => git.raw([`--git-dir=${repository}`, `--work-tree=${chat.folder}`, ...args]);
  await run('init');
  await run('add', '-A', '.');
  return (await run('write-tree')).trim();
}
async function changedByOlder(startSnapshot: string, endSnapshot: string, changed: Record<string, string>) {
  executionEventBus.emit(chat.id, {
    type: 'node:changed-files', node: { nodeId: 'work', nodeType: 'process', nodeName: 'Work' }, root: chat.folder, startSnapshot, endSnapshot,
    changedFiles: Object.entries(changed).map(([name, status]) => ({ path: name, status })),
  });
  await flushConversationLog(chat.id);
}

it('lists and brings back what a chat changed before the update, together with what it changes now', async () => {
  chat = await chatInFolder('older');
  await chat.write('Preise.txt', 'Kaffee 4,20\n');
  await chat.write('Alt.txt', 'weg damit\n');
  const start = await keptByOlder();
  await chat.write('Preise.txt', 'Kaffee 4,90\n');
  await chat.write('Neu.txt', 'neu\n');
  await fs.rm(chat.at('Alt.txt'));
  await changedByOlder(start, await keptByOlder(), { 'Preise.txt': 'M', 'Neu.txt': 'A', 'Alt.txt': 'D' });
  await chat.calls('filesystem', 'write_file', { path: 'Preise.txt', content: 'Kaffee 5,10\n', overwrite: true });

  const { files } = await changedFiles({ chat: chat.id });
  expect(Object.fromEntries(files.map(({ shown, kind, canComeBack }) => [shown, [kind, canComeBack]]))).toEqual({
    'Preise.txt': ['changed', true], 'Neu.txt': ['new', true], 'Alt.txt': ['deleted', true],
  });
  await bringBackFiles({ chat: chat.id }, { chat: chat.id });
  expect(await Promise.all(['Preise.txt', 'Neu.txt', 'Alt.txt'].map(chat.read))).toEqual(['Kaffee 4,20\n', undefined, 'weg damit\n']);
});

it('says that a file cannot come back when the older store has lost it', async () => {
  chat = await chatInFolder('older-lost');
  await fs.mkdir(path.join(earlierFilesFolder(), '0123456789abcdef'), { recursive: true });
  await chat.write('Preise.txt', 'Kaffee 4,90\n');
  await changedByOlder('a'.repeat(40), 'b'.repeat(40), { 'Preise.txt': 'M' });
  expect((await changedFiles({ chat: chat.id })).files).toEqual([expect.objectContaining({ shown: 'Preise.txt', canComeBack: false })]);
});
