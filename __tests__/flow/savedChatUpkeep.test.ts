/**
 * @jest-environment node
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deletedChatsMoved, deletedConversations } from '@/backend/execution/flow/conversationTrash';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { conversationStateFile, portableConversation, readSavedConversation } from '@/backend/execution/flow/conversationFiles';
import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { wholeConversation } from '@/backend/execution/flow/conversationLog';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { deleteConversations } from '@/backend/execution/flow/deleteConversations';
import { clockLine } from '@/utils/shared/ownLines';
import { tidySavedChats } from '@/backend/execution/flow/savedChatUpkeep';
import type { SharedState } from '@/backend/execution/flow/types';
import { StorageKey } from '@/shared/types/storage';
import { loadItem } from '@/utils/storage/backend';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { addAndSave, keepLogsNextToChats, newChat, restartFlujo, savedFile, says } from '../helpers/chatOnDisk';

jest.mock('@/backend/execution/flow/chatDelivery', () => ({ stopStart: async () => undefined }));

const before = process.env.FLUJO_DATA_DIR;
const clock = clockLine(new Date('2026-12-25T18:55:00Z'));
const old = { start: { version: 1, owner: 'old' } };
const now = { start: { version: 2, owner: 'now' } };
let folder: string;

beforeEach(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-upkeep-'));
  process.env.FLUJO_DATA_DIR = folder;
  keepLogsNextToChats();
});
afterEach(async () => {
  await restartFlujo();
  if (before === undefined) delete process.env.FLUJO_DATA_DIR; else process.env.FLUJO_DATA_DIR = before;
  await fs.rm(folder, { recursive: true, force: true, maxRetries: 5 });
});

async function rewrite(id: string, change: (saved: Record<string, unknown>) => object): Promise<void> {
  const file = conversationStateFile(id);
  await fs.writeFile(file, JSON.stringify(change(await savedFile(id)), null, 2));
}
/** A chat as it lies on the disk since long ago. */
async function oldChat(id: string, more: Partial<SharedState>, text = 'hello'): Promise<void> {
  await addAndSave(Object.assign(newChat(id), { updatedAt: 5_000, lastUserMessageAt: 4_000, ...more }), [says(`${id}-1`, text), says(`${id}-2`, 'Hi!', 'assistant')]);
  await rewrite(id, saved => ({ ...saved, responsesSessions: old }));
}
/** `then` happens right after the file was read, before anything is done with it. */
function whenRead(file: string, then: () => Promise<unknown>): void {
  const readFile = fs.readFile.bind(fs);
  const read = jest.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
    const bytes = await readFile(...args);
    if (args[0] === file) {
      read.mockRestore();
      await then();
    }
    return bytes;
  }) as typeof fs.readFile);
}
const listed = async (id: string) => (await openConversationIndex()).get(id);
const stamps = async (id: string) => (await fs.stat(conversationStateFile(id))).mtimeMs;

it('tidies saved chats nobody opens, once, and leaves their date and place', async () => {
  await oldChat('first', { title: 'Garden' });
  await oldChat('second', { title: 'Kitchen', updatedAt: 9_000, lastUserMessageAt: 8_000 });
  await rewrite('second', saved => ({ ...saved, responsesSessions: { ...old, other: now.start } }));
  await restartFlujo();
  const [first, second] = [await listed('first'), await listed('second')];
  const { responsesSessions: _old, ...rest } = await savedFile('first');

  await tidySavedChats();

  expect(await savedFile('first')).toEqual(rest);
  expect((await savedFile('second')).responsesSessions).toEqual({ other: now.start });
  expect([await listed('first'), await listed('second')]).toEqual([first, second]);
  expect(getConversationStates().size).toBe(0);

  await rewrite('first', saved => ({ ...saved, responsesSessions: old }));
  const stamp = await stamps('first');
  await tidySavedChats();
  expect(await stamps('first')).toBe(stamp);
});

it('comes back only for a chat that was busy, and gets by without one that is damaged', async () => {
  await oldChat('busy', {});
  await oldChat('done', {});
  await oldChat('damaged', {});
  await fs.writeFile(conversationStateFile('damaged'), '{"responsesSessions": {');
  await restartFlujo();
  await withConversationExecutionLock('busy', () => tidySavedChats());
  expect((await savedFile('busy')).responsesSessions).toEqual(old);
  const read = jest.spyOn(fs, 'readFile');
  await withConversationExecutionLock('busy', () => tidySavedChats());
  await tidySavedChats();
  const files = read.mock.calls.map(([file]) => String(file));
  read.mockRestore();
  expect(files).toContain(conversationStateFile('busy'));
  expect(files).not.toContain(conversationStateFile('done'));
  expect((await savedFile('busy')).responsesSessions).toBeUndefined();
});

it('goes on where it stopped when FLUJO is closed in the middle', async () => {
  const ids = Array.from({ length: 101 }, (_one, index) => `chat-${String(index).padStart(3, '0')}`);
  for (const id of ids) await oldChat(id, {});
  await restartFlujo();
  let goOn: (() => void) | undefined;
  const isAtLast = new Promise<void>(reached => {
    whenRead(conversationStateFile('chat-100'), async () => { reached(); await new Promise<void>(resolve => { goOn = resolve; }); });
  });
  const tidying = tidySavedChats();
  await isAtLast;
  expect(await loadItem(StorageKey.SAVED_CHATS_TIDIED, null)).toMatchObject({ left: ['chat-100'] });
  goOn!();
  await tidying;
  expect(await loadItem(StorageKey.SAVED_CHATS_TIDIED, null)).toMatchObject({ left: [] });
});

it('leaves alone what is saved while it works on a chat', async () => {
  await oldChat('answered', {});
  await restartFlujo();
  whenRead(conversationStateFile('answered'), async () => { await rewrite('answered', saved => ({ ...saved, status: 'awaiting_tool_approval', updatedAt: 6_000 })); });

  await tidySavedChats();
  expect(await savedFile('answered')).toMatchObject({ status: 'awaiting_tool_approval', updatedAt: 6_000, responsesSessions: old });
  await tidySavedChats();
  const tidied = await savedFile('answered');
  expect(tidied).toMatchObject({ status: 'awaiting_tool_approval', updatedAt: 6_000 });
  expect(tidied.responsesSessions).toBeUndefined();
});

it('never brings a deleted chat back that is erased for good right then', async () => {
  await oldChat('erased', {});
  await deleteConversations(['erased'], 'with-owner-rules', 'helpers-too');
  await deletedChatsMoved();
  const { deletedAt } = (await deletedConversations()).get('erased')!;
  const record = path.join(getWorkspaceDataDir(), 'db', 'conversation-trash', `${deletedAt}-erased`);
  const file = path.join(record, 'conversations', 'erased.json');
  await fs.writeFile(file, JSON.stringify({ ...JSON.parse(await fs.readFile(file, 'utf8')), responsesSessions: old }));
  whenRead(file, async () => { await fs.rm(record, { recursive: true, maxRetries: 10, retryDelay: 100 }); });
  await tidySavedChats();
  await expect(fs.stat(record)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('tidies deleted chats too, and a backup never needs to wait for it', async () => {
  await oldChat('deleted', {});
  await oldChat('kept', {});
  const saved = (await readSavedConversation<SharedState>('kept'))!;
  expect((await wholeConversation('kept', saved)).item).not.toHaveProperty('responsesSessions');
  expect(await portableConversation('kept', { ...saved }, async () => undefined)).not.toHaveProperty('responsesSessions');

  await deleteConversations(['deleted'], 'with-owner-rules', 'helpers-too');
  await deletedChatsMoved();
  const { deletedAt } = (await deletedConversations()).get('deleted')!;
  const file = path.join(getWorkspaceDataDir(), 'db', 'conversation-trash', `${deletedAt}-deleted`, 'conversations', 'deleted.json');
  await fs.writeFile(file, JSON.stringify({ ...JSON.parse(await fs.readFile(file, 'utf8')), responsesSessions: old }));
  await tidySavedChats();
  expect(JSON.parse(await fs.readFile(file, 'utf8'))).toMatchObject({ title: 'deleted' });
  expect(await fs.readFile(file, 'utf8')).not.toContain('responsesSessions');
});

it('corrects names that were made with the lines another FLUJO wrote behind the first message', async () => {
  const named = (id: string, title: string, text: string, more: Partial<SharedState> = {}) => oldChat(id, { title, firstWordsTitle: title, ...more }, text);
  await named('sent', `hello #1 ${clock}`, `hello #1\n\n${clock}`);
  await named('cut', 'Tell me what is new in the garden today [FLUJO]…', `Tell me what is new in the garden today\n\n${clock}`);
  await named('about', 'Why does [FLUJO] stand there?', `Why does [FLUJO] stand there?\n\n${clock}`);
  await named('renamed', 'My [FLUJO] notes', `hello\n\n${clock}`, { firstWordsTitle: undefined });
  await restartFlujo();
  const place = await listed('sent');

  await tidySavedChats();

  expect(await savedFile('sent')).toMatchObject({ title: 'hello #1', firstWordsTitle: 'hello #1' });
  expect(await listed('sent')).toEqual({ ...place, title: 'hello #1' });
  expect((await savedFile('cut')).title).toBe('Tell me what is new in the garden today');
  expect((await savedFile('about')).title).toBe('Why does [FLUJO] stand there?');
  expect((await savedFile('renamed')).title).toBe('My [FLUJO] notes');
});
