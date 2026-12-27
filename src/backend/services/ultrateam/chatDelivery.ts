import type { FlujoChatMessage } from '@/shared/types/chat';
import { createLogger } from '@/utils/logger';
import { chatAdmissionWaitMs } from '@/utils/http/chatIngress';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { everyLineSaved } from '@/backend/execution/flow/conversationLog';
import { deletedConversations } from '@/backend/execution/flow/conversationTrash';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { acquireFlowRunAdmissionWhenAvailable, isFlowRunPressureError, withFlowRunAdmission } from '@/backend/execution/flow/runAdmission';
import { enqueueSteeringMessage } from '@/backend/execution/flow/steeringInbox';
import { approvalLevelOf } from '@/backend/execution/flow/approvalSetting';
import type { SharedState } from '@/backend/execution/flow/types';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { continueWorkOf } from '@/backend/services/accounts/context';
import { isForSomebodyElse, whoseSavedWork } from '@/backend/services/accounts/whoseWork';
import { runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { workspaceCacheKey } from '@/utils/workspace';
import { deliverToMeeting } from './meetingSink';
import { loadUltrateam, mutateUltrateam, type TeamChatMessage, type UltrateamRecord } from './teamStore';

export type { TeamChatMessage } from './teamStore';

/**
 * Brings a team's words into its chat (#1706 step 5): the lead's accepted
 * answer, and members' messages to root. A running chat gets them at its next
 * safe point, like a background child's message; an idle chat gets a turn of
 * its own, so its agent can answer. Whatever cannot be delivered now (FLUJO is
 * busy, about to restart, or the chat works for somebody else) stays in the team's outbox and the next sweep
 * delivers it, so nothing is lost and nothing blocks the team. The chat's turn
 * is the work of whoever started the team (#1894), whichever caller brought the
 * message along.
 */

const log = createLogger('backend/services/ultrateam/chatDelivery');

function isLive(state: Readonly<SharedState>): boolean {
  return state.status === 'running' || state.status === 'awaiting_tool_approval' || state.status === 'paused_debug';
}

export function teamChatMessage(record: Pick<UltrateamRecord, 'conversationId'>, message: TeamChatMessage): FlujoChatMessage {
  return {
    id: message.id,
    role: 'user',
    timestamp: Date.now(),
    injected: true,
    content: `[Agent ${message.kind === 'completion' ? 'result' : 'message'} from ${message.senderName} (${message.senderConversationId})]\n${message.content}`,
    agentMessage: { senderConversationId: message.senderConversationId, senderName: message.senderName, recipientConversationId: record.conversationId, kind: message.kind, shown: message.shown },
  };
}

/** `stored` resolves once the chat has the message on disk; its turn may then take hours without the team waiting for it. */
function watchForMessage(conversationId: string, messageId: string): { stored: Promise<void>; stopWatching: () => void } {
  const { promise: stored, resolve, reject } = Promise.withResolvers<void>();
  const stopWatching = executionEventBus.subscribe(conversationId, () => {
    if (!FlowExecutor.conversationStates.get(conversationId)?.messages.some(({ id }) => id === messageId)) return;
    stopWatching();
    everyLineSaved(conversationId).then(resolve, reject);
  });
  stored.catch((error) => log.warn('A chat could not store a team message yet', { conversationId, error }));
  return { stored, stopWatching };
}

async function deliverNow(record: UltrateamRecord, message: TeamChatMessage): Promise<'delivered' | 'later' | 'gone'> {
  if (record.sink?.kind === 'meeting') {
    return deliverToMeeting(record, record.sink, message);
  }
  const chat = teamChatMessage(record, message);
  const live = FlowExecutor.conversationStates.get(record.conversationId);
  if (live && isLive(live) && !live.isCancelled) {
    if (!live.messages.some((existing) => existing.id === chat.id)) {
      if (!isForSomebodyElse(whoseSavedWork(record), live)) enqueueSteeringMessage(record.conversationId, chat);
      return 'later';
    }
    await everyLineSaved(record.conversationId);
    return 'delivered';
  }
  const state = await loadConversationState(record.conversationId, { throwOnReadError: true });
  if (!state) return (await deletedConversations()).has(record.conversationId) ? 'later' : 'gone';
  if (state.messages.some((existing) => existing.id === chat.id)) return 'delivered';
  let permit;
  try {
    permit = await acquireFlowRunAdmissionWhenAvailable({ conversationId: record.conversationId, messages: state.messages }, { deadline: Date.now() + chatAdmissionWaitMs() });
  } catch (error) {
    if (isFlowRunPressureError(error)) return 'later';
    throw error;
  }
  const { runFlow } = await import('@/backend/execution/flow/runFlow');
  const { stored, stopWatching } = watchForMessage(record.conversationId, chat.id);
  const turn = withFlowRunAdmission(permit, () => runFlow({
    conversationId: record.conversationId,
    mode: 'conversation',
    flujo: true,
    messages: [chat],
    resumeAsNewTurn: true,
    requireApproval: approvalLevelOf(state),
    userTurn: false,
    source: isWorkerMode() ? 'internal' : 'chat',
  }));
  turn.catch((error) => log.warn('The chat turn for a team message ended with an error', { teamId: record.teamId, error }));
  await Promise.race([stored, turn]).finally(stopWatching);
  return 'delivered';
}

async function deliverOrKeep(record: UltrateamRecord, message: TeamChatMessage): Promise<void> {
  let outcome: 'delivered' | 'later' | 'gone';
  try { outcome = await continueWorkOf(record, () => runForLinkedMachine(record.startedByMachine, () => deliverNow(record, message))); }
  catch (error) { log.warn('Could not deliver a team message to its chat yet', { teamId: record.teamId, error }); outcome = 'later'; }
  await mutateUltrateam(record.teamId, (current) => {
    const waiting = current.outbox?.some((item) => item.id === message.id) ?? false;
    if (outcome === 'later') return waiting ? undefined : { ...current, outbox: [...(current.outbox ?? []), message] };
    return waiting ? { ...current, outbox: current.outbox!.filter((item) => item.id !== message.id) } : undefined;
  });
}

const host = globalThis as typeof globalThis & { __flujoTeamDeliveries?: Map<string, Promise<void>> };

/** Delivers now, or keeps the message in the team's outbox for the next sweep. One message has one delivery at a time. */
export function deliverTeamMessageToChat(record: UltrateamRecord, message: TeamChatMessage): Promise<void> {
  const deliveries = (host.__flujoTeamDeliveries ??= new Map());
  const key = workspaceCacheKey('ultrateam-delivery', `${record.teamId}:${message.id}`);
  const running = deliveries.get(key);
  if (running) return running;
  const delivery = deliverOrKeep(record, message).finally(() => deliveries.delete(key));
  deliveries.set(key, delivery);
  return delivery;
}

/** Tries every message a team could not deliver before. */
export async function flushTeamOutbox(record: UltrateamRecord): Promise<void> {
  for (const { id } of record.outbox ?? []) {
    const waiting = (await loadUltrateam(record.teamId))?.outbox?.find((message) => message.id === id);
    if (waiting) await deliverTeamMessageToChat(record, waiting);
  }
}
