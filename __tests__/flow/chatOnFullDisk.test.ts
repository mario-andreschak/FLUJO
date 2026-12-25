import { promises as fs } from 'node:fs';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { persistRunSnapshot } from '@/backend/execution/flow/recoveryCheckpoint';
import type { SharedState } from '@/backend/execution/flow/types';
import type { StorageKey } from '@/shared/types/storage';
import { allWaitingSaves, everythingSaved, tryWaitingSavesNow, waitingSaves } from '@/utils/durableSave';
import { runWithWorkspace } from '@/utils/workspace';
import { addAndSave, keepLogsNextToChats, newChat, restartFlujo, says } from '../helpers/chatOnDisk';

/** As on a full disk, files of this chat can be made but nothing fits into them, until the returned function is called. */
function fillDisk(conversationId: string): () => void {
  const open = fs.open.bind(fs);
  const refuse = async () => { throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }); };
  const spy = jest.spyOn(fs, 'open').mockImplementation(async (file, flags, mode) => {
    const handle = await open(file, flags, mode);
    if (String(file).includes(conversationId)) Object.assign(handle, { write: refuse, writev: refuse, writeFile: refuse, appendFile: refuse });
    return handle;
  });
  return () => spy.mockRestore();
}

const endRun = (chat: SharedState) => persistRunSnapshot(`conversations/${chat.conversationId}` as StorageKey, chat);
const words = async (conversationId: string) => {
  await restartFlujo();
  return (await loadConversationState(conversationId))?.messages.map(({ id }) => id);
};
let makeRoom = () => {};

async function chatOnFullDisk(conversationId: string): Promise<SharedState> {
  const chat = newChat(conversationId);
  getConversationStates().set(conversationId, chat);
  await addAndSave(chat, [says('saved')]);
  makeRoom = fillDisk(conversationId);
  chat.messages.push(says('not saved'));
  await expect(endRun(chat)).rejects.toThrow();
  return chat;
}

beforeAll(keepLogsNextToChats);
afterEach(async () => {
  makeRoom();
  await tryWaitingSavesNow();
});

it('a chat the disk did not take says so and is saved once there is room, with what was said since', async () => {
  const chat = await chatOnFullDisk('full-disk');
  expect(waitingSaves()).toEqual([{ kind: 'chat', id: 'full-disk', problem: 'full' }]);
  chat.messages.push(says('later'));
  await expect(endRun(chat)).rejects.toThrow();
  expect(waitingSaves()).toHaveLength(1);
  makeRoom();
  await everythingSaved();
  expect(await words('full-disk')).toEqual(['saved', 'not saved', 'later']);
});

it('a chat that works again when there is room is saved without waiting for its answer', async () => {
  const chat = await chatOnFullDisk('full-disk-at-work');
  await withConversationExecutionLock('full-disk-at-work', async () => {
    chat.status = 'running';
    makeRoom();
    await tryWaitingSavesNow();
    expect(allWaitingSaves()).toEqual([]);
  });
  expect(await words('full-disk-at-work')).toEqual(['saved', 'not saved']);
});

it('closing FLUJO asks about the chats of every workspace', async () => {
  const unsaved = await runWithWorkspace('another-one', () => chatOnFullDisk('full-disk-elsewhere').then(() => allWaitingSaves()));
  expect(waitingSaves()).toEqual([]);
  expect(allWaitingSaves()).toEqual(unsaved);
  const stop = new AbortController();
  const heard = jest.fn();
  const waiting = everythingSaved({ stillWaiting: heard, signal: stop.signal });
  await tryWaitingSavesNow();
  expect(heard).toHaveBeenLastCalledWith(unsaved);
  stop.abort(new Error('the person closes it all the same'));
  await expect(waiting).rejects.toThrow('the person closes it all the same');
});

it('a mistake in a chat is not taken for a full disk', async () => {
  const chat = newChat('broken');
  Object.assign(chat, { title: BigInt(1) });
  await expect(endRun(chat)).rejects.toThrow();
  expect(waitingSaves()).toEqual([]);
});
