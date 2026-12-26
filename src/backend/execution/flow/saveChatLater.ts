import type { StorageKey } from '@/shared/types/storage';
import { isStorageError, saveUntilStored } from '@/utils/durableSave';
import { createLogger } from '@/utils/logger';
import { workspaceCacheKey } from '@/utils/workspace';
import { hasRegisteredRun } from './cancellationCoordinator';
import { changeAtRest } from './conversationChange';
import { isConversationExecutionLocked, outsideConversationExecutionLock, withConversationExecutionLock } from './conversationExecutionLock';
import { getConversationStates } from './conversationStateRegistry';
import { isFlowExecutionAuthorityError } from './executionAuthority';
import { persistConversationState } from './persistConversationState';
import { answerInProgress } from './runsHere';
import type { SharedState } from './types';

const log = createLogger('backend/execution/flow/saveChatLater');
const LOOK_AGAIN_MS = 100;

const host = globalThis as typeof globalThis & { __flujoChatsSavedLater?: Map<string, Promise<void>> };
const savedLater = host.__flujoChatsSavedLater ??= new Map();
const keyOf = (conversationId: string) => workspaceCacheKey('chat-saved-later', conversationId);

/** Saves the chat with the state of whoever works on it, and says whether that was possible. */
async function saveAtWork(conversationId: string): Promise<boolean> {
  const chat = getConversationStates().get(conversationId);
  if (!chat || !(chat.executionAuthority || answerInProgress(conversationId))) return false;
  const { saveLinesNotSaved } = await import('./conversationLog');
  try {
    await saveLinesNotSaved(conversationId, chat);
    await persistConversationState(`conversations/${conversationId}` as StorageKey, chat);
    return true;
  } catch (error) {
    if (!isFlowExecutionAuthorityError(error)) throw error;
    return false;
  }
}

/**
 * An answer that goes on is saved with its own state, and so is one whose agent with memory still holds the right to
 * work: it puts its work away only then. Otherwise the chat is saved once nobody works on it. A chat that is not saved
 * stays in memory, so one that has left it was saved, replaced by a backup or deleted meanwhile.
 */
async function saveAsItIsNow(conversationId: string): Promise<void> {
  while (isConversationExecutionLocked(conversationId)) {
    if (await saveAtWork(conversationId)) return;
    await new Promise(resolve => setTimeout(resolve, LOOK_AGAIN_MS));
  }
  const { forgetLinesNotSaved, saveLinesNotSaved } = await import('./conversationLog');
  await withConversationExecutionLock(conversationId, async () => {
    const chat = getConversationStates().get(conversationId);
    if (!chat) return forgetLinesNotSaved(conversationId);
    await saveLinesNotSaved(conversationId);
    await changeAtRest(conversationId, chat, () => undefined);
  });
}

/** Resolves once nothing of the chat waits for the disk any more. */
export const chatSaved = (conversationId: string): Promise<void> => savedLater.get(keyOf(conversationId)) ?? Promise.resolve();

/** The disk did not take a chat: tries again until it does, so that nothing said in it depends on FLUJO running on. */
export function saveChatLater(conversationId: string | undefined, failure: unknown): void {
  if (!conversationId || !isStorageError(failure)) return;
  const key = keyOf(conversationId);
  if (savedLater.has(key)) return;
  savedLater.set(key, outsideConversationExecutionLock(() => saveUntilStored(() => saveAsItIsNow(conversationId), { kind: 'chat', id: conversationId, afterFailure: failure }))
    .catch(error => log.error(`Chat ${conversationId} could not be saved`, error))
    .finally(() => savedLater.delete(key)));
}

/** This answer is written now, or its run ends. */
export const isAnswering = ({ conversationId }: SharedState): boolean =>
  conversationId !== undefined && hasRegisteredRun(conversationId);

/** Saves a chat while its answer is written. A disk that does not take it ends no answer: the chat is saved later, as it is then. */
export async function saveWhileAnswering(key: StorageKey, state: SharedState): Promise<void> {
  if (state.conversationId && savedLater.has(keyOf(state.conversationId))) return;
  try {
    await persistConversationState(key, state);
  } catch (error) {
    if (!isStorageError(error) || !isAnswering(state)) throw error;
    saveChatLater(state.conversationId, error);
  }
}
