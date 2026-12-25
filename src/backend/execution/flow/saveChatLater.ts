import type { StorageKey } from '@/shared/types/storage';
import { isStorageError, saveUntilStored, waitingSaves } from '@/utils/durableSave';
import { createLogger } from '@/utils/logger';
import { isConversationExecutionLocked, outsideConversationExecutionLock } from './conversationExecutionLock';
import { markTerminal } from './conversationStateCache';
import { getConversationStates } from './conversationStateRegistry';
import { persistConversationAtRest, persistConversationState } from './persistConversationState';
import type { SharedState } from './types';

const log = createLogger('backend/execution/flow/saveChatLater');

async function saveAsItIsNow(conversationId: string, unsaved: SharedState): Promise<void> {
  const chat = getConversationStates().get(conversationId) ?? unsaved;
  if (isConversationExecutionLocked(conversationId)) return persistConversationState(`conversations/${conversationId}` as StorageKey, chat);
  await persistConversationAtRest(conversationId, chat);
  await markTerminal(conversationId, chat, async () => undefined);
}

/** The disk did not take a chat: tries again until it does, so that nothing said in it depends on FLUJO running on. */
export function saveChatLater(chat: SharedState, failure: unknown): void {
  const { conversationId } = chat;
  if (!conversationId || !isStorageError(failure)) return;
  if (waitingSaves().some(({ kind, id }) => kind === 'chat' && id === conversationId)) return;
  void outsideConversationExecutionLock(() => saveUntilStored(() => saveAsItIsNow(conversationId, chat), { kind: 'chat', id: conversationId, afterFailure: failure }))
    .catch(error => log.error(`Chat ${conversationId} could not be saved`, error));
}
