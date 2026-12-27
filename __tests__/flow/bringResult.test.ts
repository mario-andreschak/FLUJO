import { promises as fs } from 'node:fs';
import { bringResult } from '@/backend/execution/flow/bringResult';
import { conversationStateFile } from '@/backend/execution/flow/conversationFiles';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { initializeRecovery } from '@/backend/execution/flow/recoveryCheckpoint';
import type { SharedState } from '@/backend/execution/flow/types';
import { addAndSave, keepLogsNextToChats, newChat, restartFlujo, savedFile, saveChat, says } from '../helpers/chatOnDisk';

let mockArrives: () => Promise<void>;
jest.mock('@/backend/execution/flow/chatMessages', () => ({ writeToAgent: () => mockArrives() }));

beforeAll(keepLogsNextToChats);

async function chatThatOwesItsResult(id: string): Promise<void> {
  await addAndSave(newChat(`${id}-asks`), [says(`question-${id}`)]);
  const chat: SharedState = { ...newChat(id), resultFor: [{ conversationId: `${id}-asks`, messageId: `result-${id}` }] };
  await addAndSave(chat, [says(`task-${id}`), says(`answer-${id}`, 'Done.', 'assistant')]);
  await restartFlujo(id);
}

it('keeps what another FLUJO did in the chat while its result was on the way', async () => {
  await chatThatOwesItsResult('renamed');
  mockArrives = async () => {
    const theirs = { ...structuredClone((await loadConversationState('renamed'))!), title: 'A new name', recovery: undefined };
    initializeRecovery(theirs, 'their run').ownerId = 'another FLUJO';
    await saveChat(theirs);
  };
  await bringResult('renamed');
  const saved = await savedFile('renamed');
  expect(saved).toMatchObject({ title: 'A new name' });
  expect(saved).not.toHaveProperty('resultFor');
});

it('does not bring a chat back that was deleted while its result was on the way', async () => {
  await chatThatOwesItsResult('deleted');
  mockArrives = async () => {
    getConversationStates().delete('deleted');
    await fs.rm(conversationStateFile('deleted'));
  };
  await bringResult('deleted');
  await expect(fs.stat(conversationStateFile('deleted'))).rejects.toMatchObject({ code: 'ENOENT' });
});
