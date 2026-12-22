import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { withConversationExecutionLock, isConversationExecutionLocked } from '@/backend/execution/flow/conversationExecutionLock';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { appendRawForState } from '@/backend/execution/flow/conversationLog';
import { applyApprovalDecision } from '@/backend/execution/flow/resumeAfterApproval';
import { resolvePendingApproval } from '@/backend/execution/flow/toolApprovalRegistry';
import { requireApprovalOf } from '@/backend/execution/flow/toolApprovalGate';
import { stopConversationRun } from '@/backend/execution/flow/stopConversationRun';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import type { SharedState } from '@/backend/execution/flow/types';
import { flowService } from '@/backend/services/flow/index';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { StorageKey } from '@/shared/types/storage';
import type { Flow } from '@/shared/types/flow';
import { claimChatIngress, type ChatIngressPermit } from '@/utils/http/chatIngress';
import { createLogger } from '@/utils/logger';
import { createStreamingResponse, processChatCompletion } from '../chat/completions/chatCompletionService';
import type { FleetAgentRun } from './fleetRun';
import { stopHeldRuns } from './runStops';

const log = createLogger('app/v1/agentRuns/waitingRuns');

/**
 * Runs that an outside request started and that wait between requests: for a
 * person's tool approval, or for the results of their caller's tools. A later
 * request decides, listens on or stops them here (#1975, #1954).
 */

export interface RunApprovalDecision {
  toolCallId: string;
  approve: boolean;
  reason?: string;
}

/** Where the events of a run resumed by a decision start, until someone attaches to it. */
const resumedFrom = new Map<string, number>();

type PausedDecision = { state: SharedState; flow?: Flow };

async function decidePaused(conversationId: string, decisions: readonly RunApprovalDecision[]): Promise<PausedDecision | undefined> {
  return withConversationExecutionLock(conversationId, async () => {
    const state = await loadConversationState(conversationId);
    if (!state || state.personaAttribution || state.status !== 'awaiting_tool_approval' || !state.pendingToolCalls) return undefined;
    const appended: FlujoChatMessage[] = [];
    let applied = false;
    for (const decision of decisions) {
      const outcome = await applyApprovalDecision(state, decision.toolCallId, decision.approve ? 'approve' : 'reject', { channel: 'chat' });
      if (outcome.outcome !== 'awaiting' && outcome.outcome !== 'ready') continue;
      applied = true;
      appended.push(...outcome.appendedMessages);
    }
    if (!applied) return undefined;
    state.lastResponse = undefined;
    state.lastError = undefined;
    state.errorEventEmitted = false;
    FlowExecutor.conversationStates.set(conversationId, state);
    await persistConversationState(`conversations/${conversationId}` as StorageKey, state);
    await appendRawForState(state, appended.map(message => ({ type: 'message', message })));
    if (state.status === 'awaiting_tool_approval') return { state };
    return { state, flow: state.flowSnapshot ?? await flowService.getFlow(state.flowId) ?? undefined };
  });
}

/**
 * Answer the approvals a run waits for. A run that waits live (an agent SDK
 * holding its tool loop) goes on at once; a run that paused for them goes on
 * as soon as every call of its batch is decided. False when nothing waited.
 */
export async function decideRunApprovals(
  conversationId: string,
  decisions: Array<{ toolCallId: string; approve: boolean; reason?: string }>,
): Promise<boolean> {
  let decided = false;
  const paused: RunApprovalDecision[] = [];
  for (const decision of decisions) {
    if (resolvePendingApproval(conversationId, decision.toolCallId, decision.approve)) decided = true;
    else paused.push(decision);
  }
  if (paused.length === 0) return decided;
  const fromSeq = executionEventBus.currentSeq(conversationId);
  const resume = await decidePaused(conversationId, paused);
  if (!resume) return decided;
  if (resume.flow) {
    resumedFrom.set(conversationId, fromSeq);
    void processChatCompletion(
      { model: `flow-${resume.flow.name}`, messages: resume.state.messages },
      true,
      requireApprovalOf(resume.state.requireApproval),
      false,
      conversationId,
    ).catch(error => log.error('A run could not go on after its approvals', { conversationId, error }));
  }
  return true;
}

/**
 * The chat stream of a run that is still going, from now on, in the same chunk
 * format as the request that started it. Null when the run has ended.
 */
export async function attachToRunStream(input: {
  conversationId: string;
  model: string;
  fleet?: FleetAgentRun;
  ingress: ChatIngressPermit;
}): Promise<Response | null> {
  const { conversationId } = input;
  const resumedAt = resumedFrom.get(conversationId);
  const state = FlowExecutor.conversationStates.get(conversationId) ?? await loadConversationState(conversationId);
  const live = resumedAt !== undefined || isConversationExecutionLocked(conversationId) || state?.status === 'running';
  if (!state || !live) return null;
  resumedFrom.delete(conversationId);
  const owner = claimChatIngress(input.ingress);
  try {
    return createStreamingResponse(input.model, conversationId, undefined, resumedAt ?? executionEventBus.currentSeq(conversationId),
      undefined, undefined, undefined, input.fleet, () => { void stopWaitingRun(conversationId); });
  } finally {
    owner.release();
  }
}

/** Stop a run that waits for its caller or for an approval. False when no such run is here. */
export async function stopWaitingRun(conversationId: string): Promise<boolean> {
  const stoppedLive = stopHeldRuns(conversationId, new Error('The app that started this run stopped it.'));
  resumedFrom.delete(conversationId);
  const state = FlowExecutor.conversationStates.get(conversationId) ?? await loadConversationState(conversationId);
  if (!state || state.personaAttribution) return stoppedLive;
  const waiting = stoppedLive || state.status === 'running' || state.status === 'awaiting_tool_approval';
  if (!waiting) return false;
  FlowExecutor.conversationStates.set(conversationId, state);
  return await stopConversationRun(conversationId, state, `agent-run-stop-${Date.now()}`) === 'stopped' || stoppedLive;
}
