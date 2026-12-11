import { createLogger } from '@/utils/logger';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { bindToCurrentWorkspace } from '@/utils/workspace';
import { chatAdmissionWaitMs } from '@/utils/http/chatIngress';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { getConversationStates } from '../conversationStateRegistry';
import { withConversationExecutionLock } from '../conversationExecutionLock';
import { loadConversationState } from '../loadConversationState';
import { enqueueSteeringMessage, peekSteeringMessages, withdrawSteeringMessage } from '../steeringInbox';
import { acquireFlowRunAdmissionWhenAvailable, withFlowRunAdmission } from '../runAdmission';
import { requireApprovalOf } from '../toolApprovalGate';
import type { SharedState } from '../types';
import { summarizeWorkflowResult, type WorkflowRunRecord } from './workflowRunLog';

/**
 * Hands a finished workflow's result to its chat (#1706), the way a
 * background child's result arrives: a "Result from Workflow: …" message.
 * When the chat is in the middle of a turn, the message is folded in at its
 * next safe point; when the chat's turn already ended, FLUJO starts a new turn
 * with it (like a chat goal's next turn), so the AI reads the result and
 * answers without the person having to ask.
 */

const log = createLogger('backend/execution/flow/ultracode/workflowDelivery');
const LIVE = new Set(['running', 'awaiting_tool_approval', 'paused_debug']);
const FOLD_CHECK_MS = 3_000;
/** About an hour of a turn that keeps running; then the result starts its own turn after it. */
const MAX_FOLD_CHECKS = 1_200;

function isLive(state: SharedState | undefined): boolean {
  return Boolean(state && LIVE.has(state.status ?? '') && !state.isCancelled);
}

export function workflowResultMessage(record: WorkflowRunRecord, text: string): FlujoChatMessage {
  const senderConversationId = `workflow-${record.runId}`;
  const senderName = `Workflow: ${record.meta.name}`;
  const status = record.status === 'completed' ? 'finished' : 'failed';
  return {
    id: `workflow-result-${record.runId}-${record.executions}`,
    role: 'user',
    timestamp: Date.now(),
    injected: true,
    content: `[Agent result from ${senderName} (${senderConversationId})]\nWorkflow run ${record.runId} ${status}. `
      + `${record.helpersStarted} helper${record.helpersStarted === 1 ? '' : 's'} ran.\n${text}`.slice(0, 12_000),
    agentMessage: { senderConversationId, senderName, recipientConversationId: record.conversationId, kind: 'completion' },
  };
}

async function wake(conversationId: string, message: FlujoChatMessage): Promise<void> {
  await withConversationExecutionLock(conversationId, async () => {
    const state = await loadConversationState(conversationId);
    if (!state || state.messages.some((existing) => existing.id === message.id)) return;
    if (isLive(state)) {
      if (!peekSteeringMessages(conversationId).some((queued) => queued.id === message.id)) enqueueSteeringMessage(conversationId, message);
      return;
    }
    // A queued copy would arrive a second time with the next turn.
    withdrawSteeringMessage(conversationId, message.id);
    const permit = await acquireFlowRunAdmissionWhenAvailable(
      { conversationId, messages: state.messages },
      { deadline: Date.now() + chatAdmissionWaitMs() },
    );
    const { runFlow } = await import('../runFlow');
    await withFlowRunAdmission(permit, () => runFlow({
      conversationId,
      mode: 'conversation',
      flujo: true,
      messages: [message],
      resumeAsNewTurn: true,
      requireApproval: requireApprovalOf(state.requireApproval),
      userTurn: false,
      source: isWorkerMode() ? 'internal' : 'chat',
    }));
  });
}

/** True once the chat has the result or it is queued for its running turn. */
export async function deliverWorkflowResult(record: WorkflowRunRecord): Promise<boolean> {
  if (record.deliveredExecution === record.executions) return true;
  const message = workflowResultMessage(record, summarizeWorkflowResult(record));
  const conversationId = record.conversationId;
  const live = getConversationStates().get(conversationId);
  if (isLive(live)) {
    enqueueSteeringMessage(conversationId, message);
    // A turn that ends without folding the message in leaves it queued: look
    // again until it is in the chat, and start a turn for it once the chat is idle.
    let checks = 0;
    const check = bindToCurrentWorkspace(() => {
      const state = getConversationStates().get(conversationId);
      if (state?.messages.some((existing) => existing.id === message.id)) return;
      if (isLive(state) && ++checks < MAX_FOLD_CHECKS) { setTimeout(check, FOLD_CHECK_MS).unref?.(); return; }
      void wake(conversationId, message).catch((error) => log.warn('Could not start a turn for a workflow result', { conversationId, error }));
    });
    setTimeout(check, FOLD_CHECK_MS).unref?.();
    return true;
  }
  // The turn ended: start a new one with the result, in the background.
  void bindToCurrentWorkspace(() => wake(conversationId, message))()
    .catch((error) => log.warn('Could not start a turn for a workflow result', { conversationId, error }));
  return true;
}
