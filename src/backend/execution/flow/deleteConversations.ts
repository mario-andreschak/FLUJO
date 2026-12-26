import { forgetWaitingResponsesOf } from '@/app/v1/responses/waitingResponses';
import { forgetPermissionsOf } from '@/backend/services/approvals/permissions';
import type { ConversationSummary } from '@/shared/types/conversationSummary';
import { createLogger } from '@/utils/logger';
import { workspaceCacheKey } from '@/utils/workspace';
import { quickChatFlowId } from '@/utils/shared/quickChat';
import { markConversationDeleted } from './cancellation';
import { stopStart } from './chatDelivery';
import { withConversationExecutionLock } from './conversationExecutionLock';
import { loadConversationFileMetadata, type ConversationMetadata } from './conversationFiles';
import { openConversationIndex } from './conversationIndex';
import { helpersBelow } from './conversationList';
import { CONVERSATION_LOG_READ_CONCURRENCY } from './conversationLogReadAdmission';
import { getConversationStates } from './conversationStateRegistry';
import { moveConversationToTrash, undoFailedDeletion } from './conversationTrash';
import { clearFlowCache } from './flowEngineRegistry';
import { keepForUndo } from './interruptedRun';
import { openPersonaWork, type OpenPersonaWork } from './openPersonaWork';
import { isPersonaOwnedConversationState } from './personaConversationOwnership';
import { isUnderWay, stopConversationRun } from './stopConversationRun';
import type { SharedState } from './types';

const log = createLogger('backend/execution/flow/deleteConversations');

const host = globalThis as typeof globalThis & { __flujoChatDeletions?: Map<string, Promise<unknown>> };
const deletions = host.__flujoChatDeletions ??= new Map();

export interface ConversationDeletion {
  /** The chats that are gone. */
  deleted: Set<string>;
  /** Why a chat that was asked for is still there. */
  kept: Map<string, { reason: string; error?: unknown }>;
}

/**
 * Puts aside what agents with memory do or still have to do in a chat, so nothing writes the chat again. That can also be
 * a chat where somebody else answers by now.
 */
async function personaWorkEnder(): Promise<(id: string) => Promise<void>> {
  const { putPersonaFlowDispatchAside } = await import('@/backend/services/enduringAgents');
  const work = await openPersonaWork().catch((error): OpenPersonaWork[] => {
    log.warn('Could not read what agents with memory still have to do in chats that are deleted.', error);
    return [];
  });
  return async (id) => {
    await Promise.all(work.filter(({ conversationId }) => conversationId === id).map((dispatch) => (
      putPersonaFlowDispatchAside(dispatch)
        .catch(error => log.warn(`Could not end the work of an agent with memory in chat ${id} before it is deleted.`, error))
    )));
  };
}

/**
 * Stops the work in these chats. Each is saved as it stands before, and never again after that, so that "Undo" finds
 * what it had written and asked.
 */
async function stopForDeletion(ids: readonly string[]): Promise<void> {
  const atWork = new Map<string, SharedState>();
  for (const id of ids) {
    const live = getConversationStates().get(id);
    if (live && isUnderWay(live) && !live.isCancelled && !live.executionAuthority?.signal?.aborted) atWork.set(id, live);
  }
  await Promise.all([...atWork].map(([id, live]) => keepForUndo(id, live)
    .catch(error => log.warn(`Chat ${id} could not be saved as it stood when it was deleted.`, error))));
  ids.forEach(markConversationDeleted);
  await Promise.all(ids.map(async (id) => {
    void stopStart(id);
    const live = atWork.get(id);
    if (live && !live.personaAttribution) {
      await stopConversationRun(id, live, `delete-${id}`, 'deletion')
        .catch(error => log.warn(`Could not stop the work in chat ${id} cleanly before it is deleted.`, error));
    }
    const state = live ?? getConversationStates().get(id);
    if (state) state.isCancelled = true;
  }));
}

/** Waits until the deletions of these chats that have begun are over, so that "Undo" finds the chats in the trash. */
export async function deletionsOver(ids: readonly string[]): Promise<void> {
  await Promise.allSettled(ids.map(id => deletions.get(workspaceCacheKey(id))));
}

/**
 * Deletes chats, and with 'helpers-too' also their helpers: all of them are stopped first, then each moves to the trash
 * as soon as its run has let go of it. A helper that stays stands on its own afterwards, as one of a Persona always does.
 */
export async function deleteConversations(...order: Parameters<typeof deleteNow>): Promise<ConversationDeletion> {
  const keys = order[0].map(id => workspaceCacheKey(id));
  const deletion = deleteNow(...order);
  for (const key of keys) deletions.set(key, deletion);
  try {
    return await deletion;
  } finally {
    for (const key of keys) if (deletions.get(key) === deletion) deletions.delete(key);
  }
}

async function deleteNow(
  ids: string[],
  personaChats: 'with-owner-rules' | 'never',
  reach: 'only-these' | 'helpers-too',
): Promise<ConversationDeletion> {
  const result: ConversationDeletion = { deleted: new Set(), kept: new Map() };
  const asked = new Set(ids);
  const chats = await openConversationIndex();
  const ofPersona = (id: string, summary: ConversationSummary | undefined) => Boolean(summary?.personaOwned)
    || isPersonaOwnedConversationState(getConversationStates().get(id));
  const helpers = reach === 'helpers-too' ? helpersBelow(chats, asked).filter(id => !ofPersona(id, chats.get(id))) : [];
  const family = [...asked, ...helpers];
  const personaFamily = new Set(family.filter(id => ofPersona(id, chats.get(id))));
  await stopForDeletion(family.filter(id => !personaFamily.has(id)));
  const endPersonaWork = await personaWorkEnder();

  const deletedAt = Date.now();
  const remove = async (id: string) => {
    try {
      if (personaChats === 'with-owner-rules' || !personaFamily.has(id)) {
        if (personaFamily.has(id)) await stopForDeletion([id]);
        await endPersonaWork(id);
      }
      await withConversationExecutionLock(id, async () => {
        const live = getConversationStates().get(id);
        const summary = chats.get(id);
        if (ofPersona(id, summary) || !summary) {
          const state = live ?? await loadConversationFileMetadata<SharedState>(id);
          if (state && isPersonaOwnedConversationState(state)) {
            if (personaChats === 'never') {
              result.kept.set(id, { reason: 'This chat belongs to an agent with memory. Delete it on the computer FLUJO runs on.' });
              return;
            }
            await stopForDeletion([id]);
          }
        }
        getConversationStates().delete(id);
        await moveConversationToTrash(id, deletedAt);
        await forgetWaitingResponsesOf(id);
        await forgetPermissionsOf(id);
        clearFlowCache(quickChatFlowId(id));
        result.deleted.add(id);
      });
    } catch (error) {
      log.error(`Could not delete chat ${id}.`, error);
      result.kept.set(id, { reason: 'The chat could not be deleted.', error });
    }
    if (!result.deleted.has(id)) {
      await undoFailedDeletion(id).catch(error => log.warn(`Chat ${id} could not go on after it was not deleted.`, error));
    }
  };
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(family.length, CONVERSATION_LOG_READ_CONCURRENCY) }, async () => {
    while (next < family.length) await remove(family[next++]);
  }));
  return result;
}
