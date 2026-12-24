import { forgetWaitingResponsesOf } from '@/app/v1/responses/waitingResponses';
import { createLogger } from '@/utils/logger';
import { quickChatFlowId } from '@/utils/shared/quickChat';
import { markConversationDeleted, unmarkConversationDeleted } from './cancellation';
import { stopStart } from './chatDelivery';
import { holdMessages } from './chatOutbox';
import { withConversationExecutionLock } from './conversationExecutionLock';
import { loadConversationFileMetadata, type ConversationMetadata } from './conversationFiles';
import { openConversationIndex } from './conversationIndex';
import { helpersBelow } from './conversationList';
import { CONVERSATION_LOG_READ_CONCURRENCY } from './conversationLogReadAdmission';
import { getConversationStates } from './conversationStateRegistry';
import { moveConversationToTrash } from './conversationTrash';
import { clearFlowCache } from './flowEngineRegistry';
import { isAnsweredByPersona, isPersonaOwnedConversationState } from './personaConversationOwnership';
import { stopConversationRun } from './stopConversationRun';
import type { SharedState } from './types';

const log = createLogger('backend/execution/flow/deleteConversations');
const UNDER_WAY = new Set<SharedState['status']>(['running', 'awaiting_tool_approval', 'paused_debug']);
const FINISHED = new Set(['completed', 'cancelled', 'error']);

export interface ConversationDeletion {
  /** The chats that are gone. */
  deleted: Set<string>;
  /** Why a chat that was asked for is still there. */
  kept: Map<string, { reason: string; error?: unknown }>;
}

/** Ends what agents with memory do or still have to do in a chat, so nothing writes the chat again. */
async function personaWorkEnder(): Promise<(id: string) => Promise<void>> {
  const { cancelPersonaFlowDispatchById, listPersonaFlowDispatches } = await import('@/backend/services/enduringAgents');
  const work = new Map<string | undefined, Array<{ personaId: string; dispatchId: string }>>();
  for (const { id, personaId, state, outcome, flowInput } of await listPersonaFlowDispatches()) {
    if (FINISHED.has(state)) continue;
    const chat = outcome?.conversationId ?? flowInput?.conversationId;
    work.set(chat, [...work.get(chat) ?? [], { personaId, dispatchId: id }]);
  }
  return async (id) => {
    await Promise.all((work.get(id) ?? []).map((dispatch) => (
      cancelPersonaFlowDispatchById({ ...dispatch, reason: 'The chat was deleted.' }, { waitForCompletion: true })
        .catch(error => log.warn(`Could not end the work of an agent with memory in chat ${id} before it is deleted.`, error))
    )));
  };
}

/** Stops the work in a chat and keeps it from saving the chat again. */
async function stopForDeletion(id: string): Promise<void> {
  const live = getConversationStates().get(id);
  if (live && UNDER_WAY.has(live.status) && !live.executionAuthority?.signal?.aborted) {
    await stopConversationRun(id, live, `delete-${id}`)
      .catch(error => log.warn(`Could not note that chat ${id} was stopped before it is deleted.`, error));
  }
  await holdMessages(id).catch(error => log.warn(`The waiting messages of chat ${id} go to the trash as they are.`, error));
  markConversationDeleted(id);
  stopStart(id);
  if (live) live.isCancelled = true;
}

/**
 * Deletes chats, and with 'helpers-too' also their helpers: all of them are stopped first, then each moves to the trash
 * as soon as its run has let go of it. A helper that stays stands on its own afterwards, as one of a Persona always does.
 */
export async function deleteConversations(
  ids: string[],
  personaChats: 'with-owner-rules' | 'never',
  reach: 'only-these' | 'helpers-too',
): Promise<ConversationDeletion> {
  const result: ConversationDeletion = { deleted: new Set(), kept: new Map() };
  const asked = new Set(ids);
  const chats = await openConversationIndex();
  const ofPersona = (id: string) => Boolean(chats.get(id)?.personaOwned)
    || isPersonaOwnedConversationState(getConversationStates().get(id));
  const stateOf = async (id: string) => getConversationStates().get(id)
    ?? (chats.has(id) && !ofPersona(id) ? undefined : await loadConversationFileMetadata<SharedState>(id));
  const isHeldByPersona = async (id: string) => {
    const state = await stateOf(id);
    return isAnsweredByPersona(state) || (personaChats === 'never' && isPersonaOwnedConversationState(state));
  };
  const freeOf = async (candidates: string[]) => {
    const areHeld = await Promise.all(candidates.map(id => isHeldByPersona(id).catch(() => true)));
    return candidates.filter((_, index) => !areHeld[index]);
  };
  const helpers = reach === 'helpers-too' ? await freeOf(helpersBelow(chats, asked)) : [];
  const family = [...asked, ...helpers];
  await Promise.all((await freeOf(family)).map(stopForDeletion));
  const endPersonaWork = personaChats === 'with-owner-rules' && family.some(ofPersona) ? await personaWorkEnder() : undefined;

  const deletedAt = Date.now();
  const remove = async (id: string) => {
    try {
      await endPersonaWork?.(id);
      await withConversationExecutionLock(id, async () => {
        const state = await stateOf(id);
        if (personaChats === 'never' && isPersonaOwnedConversationState(state)) {
          result.kept.set(id, { reason: 'This chat belongs to an agent with memory. Delete it on the computer FLUJO runs on.' });
          return;
        }
        if (isAnsweredByPersona(state)) await stopForDeletion(id);
        getConversationStates().delete(id);
        await moveConversationToTrash(id, deletedAt);
        await forgetWaitingResponsesOf(id);
        clearFlowCache(quickChatFlowId(id));
        result.deleted.add(id);
      });
    } catch (error) {
      log.error(`Could not delete chat ${id}.`, error);
      result.kept.set(id, { reason: 'The chat could not be deleted.', error });
    } finally {
      if (!result.deleted.has(id)) unmarkConversationDeleted(id);
    }
  };
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(family.length, CONVERSATION_LOG_READ_CONCURRENCY) }, async () => {
    while (next < family.length) await remove(family[next++]);
  }));
  return result;
}
