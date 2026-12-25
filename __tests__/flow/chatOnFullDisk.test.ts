import { promises as fs } from 'node:fs';
import { registerCancellableRun } from '@/backend/execution/flow/cancellationCoordinator';
import { saveBetweenRuns } from '@/backend/execution/flow/conversationChange';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { restoreConversationFile } from '@/backend/execution/flow/conversationFiles';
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
    const run = await registerCancellableRun({ conversationId: 'full-disk-at-work' });
    makeRoom();
    await tryWaitingSavesNow();
    expect(allWaitingSaves()).toEqual([]);
    run.release();
  });
  expect(await words('full-disk-at-work')).toEqual(['saved', 'not saved']);
});

it('a chat restored from a backup is not replaced by what waited for the disk', async () => {
  const chat = await chatOnFullDisk('full-disk-restored');
  makeRoom();
  await restoreConversationFile('full-disk-restored', newChat('full-disk-restored', [says('from the backup')]) as unknown as Record<string, unknown>);
  await tryWaitingSavesNow();
  expect(allWaitingSaves()).toEqual([]);
  expect(chat.messages).toHaveLength(2);
  expect(await words('full-disk-restored')).toEqual(['from the backup']);
});

it('a chat that waits for the disk while a backup of it is restored does not come back after it', async () => {
  await chatOnFullDisk('full-disk-while-restored');
  let tried = Promise.resolve();
  await withConversationExecutionLock('full-disk-while-restored', async () => {
    makeRoom();
    tried = tryWaitingSavesNow();
    await restoreConversationFile('full-disk-while-restored', newChat('full-disk-while-restored', [says('from the backup')]) as unknown as Record<string, unknown>);
  });
  await tried;
  expect(await words('full-disk-while-restored')).toEqual(['from the backup']);
});

it('a chat that was saved and changed meanwhile keeps its changes', async () => {
  const chat = await chatOnFullDisk('full-disk-changed');
  makeRoom();
  await endRun(chat);
  getConversationStates().delete('full-disk-changed');
  await saveBetweenRuns('full-disk-changed', saved => { saved.title = 'new name'; return true; });
  getConversationStates().delete('full-disk-changed');
  await tryWaitingSavesNow();
  await restartFlujo();
  expect((await loadConversationState('full-disk-changed'))?.title).toBe('new name');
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
