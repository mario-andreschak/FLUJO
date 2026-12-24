import { forgetWaitingResponsesOf } from '@/app/v1/responses/waitingResponses';
import { listPersonaActivities, listPersonas } from '@/backend/services/enduringAgents/store';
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
const TERMINAL_PERSONA_ACTIVITY_STATUSES = new Set(['completed', 'cancelled', 'error']);
const OPEN_DISPATCHES = new Set(['queued', 'running', 'waiting']);

export interface ConversationDeletion {
  /** The chats that are gone. */
  deleted: Set<string>;
  /** Why a chat that was asked for is still there. */
  kept: Map<string, { reason: string; error?: unknown }>;
}

/**
 * Persona conversations remain lifecycle-owned while work can still mutate
 * them. A strict-loopback user may remove a never-started draft or a
 * conversation whose every matching Activity is terminal; active work and
 * anonymized retention archives remain protected.
 */
async function personaConversationDeleteConflict(state: ConversationMetadata<SharedState>, conversationId: string): Promise<string | null> {
  if (state.personaArchived) {
    return 'An anonymized Persona archive is retained by lifecycle policy and cannot be deleted from Chat.';
  }

  const personaId = state.personaAttribution?.personaId
    ?? state.personaInstructionContext?.personaId
    ?? state.personaTargetId;
  if (typeof personaId !== 'string' || !personaId) {
    return 'Persona conversation ownership is incomplete, so deletion could not be authorized.';
  }

  const activityId = state.personaAttribution?.activityId
    ?? state.personaInstructionContext?.activityId;
  const activities = (await listPersonaActivities(personaId))
    .filter((activity) => activity.conversationId === conversationId);
  if (
    typeof activityId === 'string'
    && !activities.some((activity) => activity.id === activityId)
  ) {
    return 'The owning Persona Activity could not be verified, so nothing was deleted.';
  }
  if (activities.some((activity) => !TERMINAL_PERSONA_ACTIVITY_STATUSES.has(activity.status))) {
    return 'This Persona conversation is still queued, running, or waiting. Stop it before deleting it.';
  }
  return null;
}

/**
 * Takes back the messages of these chats that an agent with memory was still to answer. It drops them when it comes to
 * them, which can be long after the chats are gone.
 */
async function withdrawFromPersonas(chats: ReadonlySet<string>): Promise<void> {
  try {
    if ((await listPersonas()).length === 0) return;
    const { cancelPersonaFlowDispatchById, listPersonaFlowDispatches, PersonaFlowDispatchTimeoutError } =
      await import('@/backend/services/enduringAgents/personaDispatcher');
    const open = (await listPersonaFlowDispatches())
      .filter(({ flowInput, state }) => flowInput?.conversationId && chats.has(flowInput.conversationId) && OPEN_DISPATCHES.has(state));
    await Promise.all(open.map(({ id, personaId }) =>
      cancelPersonaFlowDispatchById({ personaId, dispatchId: id, reason: 'The chat was deleted.' }, { waitForCompletion: true, timeoutMs: 0 })
        .catch(error => { if (!(error instanceof PersonaFlowDispatchTimeoutError)) throw error; })));
  } catch (error) {
    log.warn('Could not take back every message to an agent with memory in chats that are deleted.', error);
  }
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
 * What may go of the chats a Persona has to do with. `never`: none it ever answered. `once-left`: those where somebody
 * else answers now. `with-owner-rules`: also those it answers, as soon as it does nothing there any more.
 */
export type PersonaChatDeletion = 'with-owner-rules' | 'once-left' | 'never';

/**
 * Deletes chats, and with 'helpers-too' also their helpers: all of them are stopped first, then each moves to the trash
 * as soon as its run has let go of it. A helper that stays stands on its own afterwards, as one of a Persona always does.
 */
export async function deleteConversations(
  ids: string[],
  personaChats: PersonaChatDeletion,
  reach: 'only-these' | 'helpers-too',
): Promise<ConversationDeletion> {
  const result: ConversationDeletion = { deleted: new Set(), kept: new Map() };
  const asked = new Set(ids);
  const chats = await openConversationIndex();
  const stateOf = async (id: string) => {
    const summary = chats.get(id);
    return getConversationStates().get(id)
      ?? (summary && !summary.personaOwned ? undefined : await loadConversationFileMetadata<SharedState>(id));
  };
  const isOfPersona = async (id: string) => {
    const state = await stateOf(id);
    return isAnsweredByPersona(state) || (personaChats === 'never' && isPersonaOwnedConversationState(state));
  };
  const freeOf = async (candidates: string[]) => {
    const areFree = await Promise.all(candidates.map(id => isOfPersona(id).then(isOwned => !isOwned, () => false)));
    return candidates.filter((_, index) => areFree[index]);
  };
  const free = await freeOf([...asked]);
  const helpers = reach === 'helpers-too' ? await freeOf(helpersBelow(chats, asked)) : [];
  const family = [...asked, ...helpers];
  if (free.length > 0) await withdrawFromPersonas(new Set([...free, ...helpers]));
  await Promise.all([...free, ...helpers].map(stopForDeletion));

  const deletedAt = Date.now();
  const remove = async (id: string) => {
    try {
      await withConversationExecutionLock(id, async () => {
        if (await isOfPersona(id)) {
          const conflict = personaChats === 'with-owner-rules'
            ? await personaConversationDeleteConflict((await stateOf(id))!, id)
            : 'The chat belongs to a Persona.';
          if (conflict) {
            result.kept.set(id, { reason: conflict });
            return;
          }
          await stopForDeletion(id);
        }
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
