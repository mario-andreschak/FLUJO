import { forgetWaitingResponsesOf } from '@/app/v1/responses/waitingResponses';
import { listPersonaActivities } from '@/backend/services/enduringAgents';
import type { ConversationSummary } from '@/shared/types/conversationSummary';
import { createLogger } from '@/utils/logger';
import { quickChatFlowId } from '@/utils/shared/quickChat';
import { FlowExecutor } from './FlowExecutor';
import { markConversationDeleted, unmarkConversationDeleted } from './cancellation';
import { stopStart } from './chatDelivery';
import { holdMessages } from './chatOutbox';
import { withConversationExecutionLock } from './conversationExecutionLock';
import { loadConversationFileMetadata, type ConversationMetadata } from './conversationFiles';
import { openConversationIndex } from './conversationIndex';
import { helpersBelow } from './conversationList';
import { CONVERSATION_LOG_READ_CONCURRENCY, ConversationLogReadPressureError } from './conversationLogReadAdmission';
import { moveConversationToTrash } from './conversationTrash';
import { isPersonaOwnedConversationState } from './personaConversationOwnership';
import { stopConversationRun } from './stopConversationRun';
import type { SharedState } from './types';

const log = createLogger('backend/execution/flow/deleteConversations');
const UNDER_WAY = new Set<SharedState['status']>(['running', 'awaiting_tool_approval', 'paused_debug']);
const TERMINAL_PERSONA_ACTIVITY_STATUSES = new Set(['completed', 'cancelled', 'error']);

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

/** Stops the work in a chat and keeps it from saving the chat again. */
async function stopForDeletion(id: string): Promise<void> {
  const live = FlowExecutor.conversationStates.get(id);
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
  const ofPersona = (id: string, summary: ConversationSummary | undefined) => Boolean(summary?.personaOwned)
    || isPersonaOwnedConversationState(FlowExecutor.conversationStates.get(id));
  const helpers = reach === 'helpers-too' ? helpersBelow(chats, asked).filter(id => !ofPersona(id, chats.get(id))) : [];
  const family = [...asked, ...helpers];
  await Promise.all(family.filter(id => !ofPersona(id, chats.get(id))).map(stopForDeletion));

  const deletedAt = Date.now();
  const remove = async (id: string) => {
    try {
      await withConversationExecutionLock(id, async () => {
        const live = FlowExecutor.conversationStates.get(id);
        const summary = chats.get(id);
        if (ofPersona(id, summary) || !summary) {
          const state = live ?? await loadConversationFileMetadata<SharedState>(id);
          if (state && isPersonaOwnedConversationState(state)) {
            const conflict = personaChats === 'never'
              ? 'The chat belongs to a Persona.'
              : await personaConversationDeleteConflict(state, id);
            if (conflict) {
              result.kept.set(id, { reason: conflict });
              return;
            }
            await stopForDeletion(id);
          }
        }
        FlowExecutor.conversationStates.delete(id);
        await moveConversationToTrash(id, deletedAt);
        await forgetWaitingResponsesOf(id);
        FlowExecutor.clearFlowCache(quickChatFlowId(id));
        result.deleted.add(id);
      });
    } catch (error) {
      if (!(error instanceof ConversationLogReadPressureError)) log.error(`Could not delete chat ${id}.`, error);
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
