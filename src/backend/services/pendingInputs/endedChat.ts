// A chat whose work ended before it was done: after an error, after Stop, or because FLUJO was closed. The person says
// how it goes on.
import { randomUUID } from 'node:crypto';
import { approvalLevelOf } from '@/backend/execution/flow/approvalSetting';
import { freePlace } from '@/backend/execution/flow/chatDelivery';
import { outboxOf } from '@/backend/execution/flow/chatOutbox';
import { memoryAgentOf } from '@/backend/execution/flow/chatSetup/setupOfChat';
import { outsideConversationExecutionLock, withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { giveToPersona } from '@/backend/execution/flow/personaChatDelivery';
import { isAnsweredByPersona } from '@/backend/execution/flow/personaConversationOwnership';
import { recordFailedRun } from '@/backend/execution/flow/recordFailedRun';
import { withFlowRunAdmission } from '@/backend/execution/flow/runAdmission';
import { runFlow } from '@/backend/execution/flow/runFlow';
import { stopConversationRun } from '@/backend/execution/flow/stopConversationRun';
import type { SharedState } from '@/backend/execution/flow/types';
import { continueLinkedWork } from '@/backend/services/fleet/fleetCaller';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import type { MatterAnswer } from '@/shared/types/chatPage';
import { createLogger } from '@/utils/logger';
import { bindToCurrentWorkspace, workspaceCacheKey } from '@/utils/workspace';
import type { AnswerOutcome } from './answerPendingInput';

const log = createLogger('backend/services/pendingInputs/endedChat');

const beginsAgain = new Set<string>();

/** The turn that ended begins again with everything the chat has, without a new message. */
const sameTurn = (state: SharedState) => ({
  mode: 'conversation' as const,
  flujo: state.modelCaller !== 'outside-app',
  userTurn: true,
  requireApproval: approvalLevelOf(state),
  source: isWorkerMode() ? 'internal' as const : 'chat' as const,
});

async function workAgain(chat: string): Promise<void> {
  const permit = await freePlace(chat, []);
  await withFlowRunAdmission(permit, () => withConversationExecutionLock(chat, async () => {
    const state = await loadConversationState(chat, { throwOnReadError: true });
    if (state?.status !== 'error') return;
    const outbox = outboxOf(chat);
    if (outbox) outbox.held = undefined;
    await continueLinkedWork(state, () => runFlow({ conversationId: chat, ...sameTurn(state) }))
      .catch((error) => recordFailedRun(chat, error));
  }));
}

async function goOnAgain(chat: string, state: SharedState): Promise<AnswerOutcome> {
  if (isAnsweredByPersona(state)) {
    const personaId = memoryAgentOf(state);
    if (!personaId || state.personaArchived) return { outcome: 'refused', status: 409, error: 'This agent with memory was deleted. Choose who answers from here on.' };
    await giveToPersona(personaId, chat, `again-${randomUUID()}`, state.personaBehaviorSlotKey, sameTurn(state));
    return { outcome: 'answered', conversationId: chat };
  }
  const key = workspaceCacheKey(chat);
  if (!beginsAgain.has(key)) {
    beginsAgain.add(key);
    void outsideConversationExecutionLock(bindToCurrentWorkspace(() => workAgain(chat)))
      .catch((error) => log.warn('A chat could not go on after its end', { conversationId: chat, error }))
      .finally(() => beginsAgain.delete(key));
  }
  return { outcome: 'answered', conversationId: chat };
}

/** The person has seen why the chat ended and leaves it at that, as with Stop. */
async function putAway(chat: string, state: SharedState): Promise<AnswerOutcome> {
  return await stopConversationRun(chat, state, `put-away-${chat}`) === 'stopped'
    ? { outcome: 'answered', conversationId: chat }
    : { outcome: 'refused', status: 409, error: 'FLUJO could not save this right now. Try again in a moment.' };
}

/** `undefined`: there is no such action. */
export async function answerEndedChat(chat: string, { action }: MatterAnswer): Promise<AnswerOutcome | undefined> {
  if (action !== 'retry' && action !== 'put-away') return undefined;
  const state = await loadConversationState(chat, { throwOnReadError: true });
  if (state?.status === 'running') return { outcome: 'answered', conversationId: chat };
  if (state?.status !== 'error') return { outcome: 'not_waiting' };
  return action === 'retry' ? goOnAgain(chat, state) : withConversationExecutionLock(chat, () => putAway(chat, state));
}
