import type { StorageKey } from '@/shared/types/storage';
import { isStorageError, saveUntilStored, waitingSaves } from '@/utils/durableSave';
import { createLogger } from '@/utils/logger';
import { changeAtRest } from './conversationChange';
import { isConversationExecutionLocked, outsideConversationExecutionLock, withConversationExecutionLock } from './conversationExecutionLock';
import { flushConversationLog } from './conversationLog';
import { getConversationStates } from './conversationStateRegistry';
import { persistConversationState } from './persistConversationState';
import { answerInProgress } from './runsHere';

const log = createLogger('backend/execution/flow/saveChatLater');
const LOOK_AGAIN_MS = 100;

/**
 * An answer that goes on is saved with its own state; otherwise the chat is saved once nobody works on it. A chat that
 * is not saved stays in memory, so one that has left it was saved, replaced by a backup or deleted meanwhile.
 */
async function saveAsItIsNow(conversationId: string): Promise<void> {
  while (isConversationExecutionLocked(conversationId)) {
    const answering = answerInProgress(conversationId);
    if (answering) return persistConversationState(`conversations/${conversationId}` as StorageKey, answering);
    await new Promise(resolve => setTimeout(resolve, LOOK_AGAIN_MS));
  }
  await withConversationExecutionLock(conversationId, async () => {
    const chat = getConversationStates().get(conversationId);
    if (chat) await changeAtRest(conversationId, chat, () => undefined);
  });
}

/** The disk did not take a chat: tries again until it does, so that nothing said in it depends on FLUJO running on. */
export function saveChatLater(conversationId: string | undefined, failure: unknown): void {
  if (!conversationId || !isStorageError(failure)) return;
  if (waitingSaves().some(({ kind, id }) => kind === 'chat' && id === conversationId)) return;
  void outsideConversationExecutionLock(() => saveUntilStored(() => saveAsItIsNow(conversationId), { kind: 'chat', id: conversationId, afterFailure: failure }))
    .catch(error => log.error(`Chat ${conversationId} could not be saved`, error));
}

/** An answer goes on when the disk is full: what it could not save is saved once there is room. */
export async function savedNowOrLater(conversationId: string | undefined, saving: Promise<unknown>): Promise<void> {
  try {
    await saving;
  } catch (error) {
    if (!isStorageError(error)) throw error;
    saveChatLater(conversationId, error);
  }
}

export const loggedNowOrLater = (conversationId: string): Promise<void> => savedNowOrLater(conversationId, flushConversationLog(conversationId));
