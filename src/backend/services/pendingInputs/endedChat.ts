// A chat whose work ended before it was done: after an error, after Stop, or because FLUJO was closed. The person says
// how it goes on.
import { randomUUID } from 'node:crypto';
import pick from 'lodash/pick';
import { approvalLevelOf } from '@/backend/execution/flow/approvalSetting';
import { beginAgain, freePlace, goesOnByItself } from '@/backend/execution/flow/chatDelivery';
import { letMessagesGo } from '@/backend/execution/flow/chatOutbox';
import { memoryAgentOf } from '@/backend/execution/flow/chatSetup/setupOfChat';
import { chatRunOf } from '@/backend/execution/flow/chatWork';
import { outsideConversationExecutionLock, withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { saveBetweenRuns } from '@/backend/execution/flow/conversationChange';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { giveToPersona, untilPersonaTookIt } from '@/backend/execution/flow/personaChatDelivery';
import { isAnsweredByPersona } from '@/backend/execution/flow/personaConversationOwnership';
import { recordFailedRun } from '@/backend/execution/flow/recordFailedRun';
import { withFlowRunAdmission } from '@/backend/execution/flow/runAdmission';
import { runFlow } from '@/backend/execution/flow/runFlow';
import { stopChat } from '@/backend/execution/flow/stopChat';
import { closeEndedPersonaRun, stopConversationRun } from '@/backend/execution/flow/stopConversationRun';
import type { SharedState } from '@/backend/execution/flow/types';
import { continueLinkedWork } from '@/backend/services/fleet/fleetCaller';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { isBeginningAgain } from '@/shared/chatRun';
import type { MatterAnswer } from '@/shared/types/chatPage';
import { createLogger } from '@/utils/logger';
import { bindToCurrentWorkspace } from '@/utils/workspace';
import type { AnswerOutcome } from './answerPendingInput';

const isDone = ({ status }: SharedState): boolean => status === 'completed' || status === 'capped';

const log = createLogger('backend/services/pendingInputs/endedChat');

/** The turn that ended begins again with everything the chat has, without a new message. */
const sameTurn = (state: SharedState) => ({
  mode: 'conversation' as const,
  flujo: state.modelCaller !== 'outside-app',
  userTurn: true,
  requireApproval: approvalLevelOf(state),
  source: isWorkerMode() ? 'internal' as const : 'chat' as const,
});

async function workAgain(chat: string, stop: AbortSignal): Promise<void> {
  const permit = await freePlace(chat, [], stop);
  await withFlowRunAdmission(permit, () => withConversationExecutionLock(chat, async () => {
    const state = await loadConversationState(chat, { throwOnReadError: true });
    if (state?.status !== 'error' || stop.aborted) return;
    await letMessagesGo(chat);
    await continueLinkedWork(state, () => runFlow({ conversationId: chat, abortSignal: stop, ...sameTurn(state) }))
      .catch((error) => recordFailedRun(chat, error));
  }));
}

/** Says at once that the chat goes on, also when the work itself has to wait before it begins. */
async function goOnAgain(chat: string, state: SharedState, answerId: string): Promise<AnswerOutcome> {
  const personaId = isAnsweredByPersona(state) ? memoryAgentOf(state) : undefined;
  if (isAnsweredByPersona(state) && (!personaId || state.personaArchived)) {
    return { outcome: 'refused', status: 409, error: 'This agent with memory was deleted. Choose who answers from here on.' };
  }
  if (goesOnByItself(chat)) return { outcome: 'answered', conversationId: chat };
  state.answerToEnd = answerId;
  state.endBefore = structuredClone(pick(state, 'lastError', 'lastResponse', 'recovery'));
  const tell = executionEventBus.emitterFor(chat);
  const overIfNothingBegan = () => {
    if (isBeginningAgain(chatRunOf(chat))) tell({ type: 'run:done', status: 'error' });
  };
  tell({ type: 'run:begins', id: answerId });
  try {
    const messageId = `again-${answerId}`;
    if (personaId) {
      await giveToPersona(personaId, chat, messageId, state.personaBehaviorSlotKey, sameTurn(state));
      await letMessagesGo(chat);
    }
    void outsideConversationExecutionLock(bindToCurrentWorkspace(() => beginAgain(chat, stop => personaId
      ? untilPersonaTookIt(personaId, chat, messageId, stop)
      : workAgain(chat, stop))))
      .catch((error) => log.warn('A chat could not go on after its end', { conversationId: chat, error }))
      .finally(overIfNothingBegan);
  } catch (error) {
    state.answerToEnd = undefined;
    overIfNothingBegan();
    throw error;
  }
  return { outcome: 'answered', conversationId: chat };
}

/** The person has seen why the chat ended and leaves it at that, as with Stop. */
async function putAway(chat: string, state: SharedState, answerId: string): Promise<AnswerOutcome> {
  state.answerToEnd = answerId;
  let isAway = false;
  try {
    isAway = isAnsweredByPersona(state)
      ? await closeEndedPersonaRun(chat, state).then(() => true)
      : await stopConversationRun(chat, state, `put-away-${chat}`) === 'stopped';
  } finally {
    if (!isAway) state.answerToEnd = undefined;
  }
  return isAway
    ? { outcome: 'answered', conversationId: chat }
    : { outcome: 'refused', status: 409, error: 'FLUJO could not save this right now. Try again in a moment.' };
}

/** The person did not mean "Try again": what began ends, and the chat says again why it had ended. */
async function takeBack(chat: string, state: SharedState, answerId: string): Promise<AnswerOutcome> {
  if (state.answerToEnd !== answerId) return { outcome: 'not_waiting' };
  if (state.endBefore && !isDone(state)) {
    const { body: { error } } = await stopChat(chat, `take-back-${chat}`);
    if (error) return { outcome: 'refused', status: 409, error };
    await saveBetweenRuns(chat, (now) => {
      if (!now.endBefore || isDone(now)) return false;
      Object.assign(now, now.endBefore, { status: 'error', isCancelled: false, endBefore: undefined });
      return true;
    });
  }
  return { outcome: 'answered', conversationId: chat };
}

/** `undefined`: there is no such action. A meeting goes on in its own way. The same answer sent again, after a broken connection, changes nothing. */
export async function answerEndedChat(chat: string, { action, id = randomUUID() }: MatterAnswer): Promise<AnswerOutcome | undefined> {
  if (action !== 'retry' && action !== 'put-away' && action !== 'take-back') return undefined;
  const state = await loadConversationState(chat, { throwOnReadError: true });
  if (state?.meetingRoom) return undefined;
  if (state && action === 'take-back') return takeBack(chat, state, id);
  if (state?.status === 'running' || state?.answerToEnd === id) return { outcome: 'answered', conversationId: chat };
  if (state?.status !== 'error') return { outcome: 'not_waiting' };
  return action === 'retry' ? goOnAgain(chat, state, id) : withConversationExecutionLock(chat, () => putAway(chat, state, id));
}
