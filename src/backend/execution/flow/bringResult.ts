// An agent that asked another chat for something hears what it came to when that chat has ended, however much later
// (docs/architecture/goes-on-by-itself.md).
import { continueWorkOf } from '@/backend/services/accounts/context';
import { runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { createLogger } from '@/utils/logger';
import { ChatRequestError } from './chatRequestError';
import { loadConversationState, loadConversationStateReadOnly } from './loadConversationState';
import { saveChats } from './pendingInputs';
import { describeRunError } from './runFlowResult';
import { isAtWorkElsewhere } from './runOwner';
import { resultForChat } from './stepToolResults';
import { completedOutputFromState } from './subflowRecovery';
import { hasEnded, owesResult } from './summarizeConversation';
import type { SharedState } from './types';

const log = createLogger('backend/execution/flow/bringResult');

export interface ResultReceiver {
  conversationId: string;
  /** The result arrives as this message, and only once. */
  messageId: string;
  startedBy?: string;
  linkedMachine?: string;
}

export function promiseResult(state: SharedState, receiver: ResultReceiver): void {
  state.resultFor = [...(state.resultFor ?? []).filter(({ messageId }) => messageId !== receiver.messageId), receiver];
}

export function takeBackResult(state: SharedState, messageId: string): void {
  const left = state.resultFor?.filter((receiver) => receiver.messageId !== messageId);
  state.resultFor = left?.length ? left : undefined;
}

/** A helper that has ended gave its own answer already. Then the chat it worked for goes on with this one. */
export async function chatThatListens(conversationId: string): Promise<{ id: string; state?: SharedState }> {
  let id = conversationId;
  let state = await loadConversationState(id);
  while (state?.parentRunId && hasEnded(state)) {
    const parent = await loadConversationState(state.parentRunId);
    if (!parent) break;
    id = state.parentRunId;
    state = parent;
  }
  return { id, state };
}

function cameTo(state: SharedState): string {
  if (state.status !== 'error') return completedOutputFromState(state).outputText;
  return `This agent could not finish. ${state.isCancelled ? 'It was stopped.' : describeRunError(state).errorMessage}`;
}

async function bring(state: SharedState, { conversationId, messageId, startedBy, linkedMachine }: ResultReceiver): Promise<void> {
  const { writeToAgent } = await import('./chatMessages');
  const senderConversationId = state.conversationId!;
  const { personaNameOfState } = await import('@/backend/services/flow/listedAgents');
  const senderName = (await personaNameOfState(state)) ?? state.title ?? senderConversationId;
  const receiver = await chatThatListens(conversationId);
  const result = await resultForChat(receiver.state, receiver.id, messageId, cameTo(state));
  await continueWorkOf({ startedBy }, () => runForLinkedMachine(linkedMachine, () => writeToAgent(receiver.id, {
    id: messageId,
    content: `[Agent result from ${senderName} (${senderConversationId})]\n${result}`,
    agentMessage: { senderConversationId, senderName, recipientConversationId: receiver.id, kind: 'completion' },
  })));
}

/** Brings what this chat came to, to every agent that waits for it. Does nothing before the chat has ended. */
export async function bringResult(conversationId: string): Promise<void> {
  try {
    const state = await loadConversationStateReadOnly(conversationId);
    if (!state || !owesResult(state) || await isAtWorkElsewhere(state.recovery)) return;
    const receivers = state.resultFor!;
    for (const receiver of receivers) {
      await bring(state, receiver).catch((error) => {
        if (!(error instanceof ChatRequestError)) throw error;
        log.info('Nobody waits for the result of a chat any more', { conversationId, error: error.message });
      });
    }
    const now = await loadConversationState(conversationId);
    if (!now) return;
    for (const { messageId } of receivers) takeBackResult(now, messageId);
    await saveChats([now]);
  } catch (error) {
    log.warn('The result of a chat could not be brought yet; the next look tries again', { conversationId, error });
  }
}
