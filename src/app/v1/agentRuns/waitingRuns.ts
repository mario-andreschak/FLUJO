import { setTimeout as delay } from 'node:timers/promises';
import { flowApiName } from '@/shared/types/flow/apiName';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { withConversationExecutionLock, isConversationExecutionLocked } from '@/backend/execution/flow/conversationExecutionLock';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { appendRawForState } from '@/backend/execution/flow/conversationLog';
import { applyApprovalDecision } from '@/backend/execution/flow/resumeAfterApproval';
import { approvalLevelOf } from '@/backend/execution/flow/approvalSetting';
import { answerPendingInput } from '@/backend/services/pendingInputs/answerPendingInput';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import type { SharedState } from '@/backend/execution/flow/types';
import { agentOfChat } from '@/backend/execution/flow/chatSetup/agentOfChat';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { StorageKey } from '@/shared/types/storage';
import type { Flow } from '@/shared/types/flow';
import { chatAdmissionWaitMs, claimChatIngress, type ChatIngressPermit } from '@/utils/http/chatIngress';
import { createLogger } from '@/utils/logger';
import {
  completionStreamCapacityResponse,
  createStreamingResponse,
  processChatCompletion,
  reserveCompletionStreamWhenAvailable,
  type ChatRunOptions,
} from '../chat/completions/chatCompletionService';
import type { FleetAgentRun } from './fleetRun';
import { continueLinkedWork } from '@/backend/services/fleet/fleetCaller';
import { withAskersTools } from '@/backend/execution/flow/askersTools';
import { continueAnsweredChat, loadWaitingParents, rootOf } from '@/backend/services/pendingInputs/continueChat';
import type { KeptAsk } from '../responses/waitingResponses';
import { hasEnded, isUnderWay, turnOf } from './askedRuns';
import { resumedFrom, stopWaitingRun } from './runStops';

export { stopWaitingRun };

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


type PausedDecision = { state: SharedState; flow?: Flow };

async function decidePaused(conversationId: string, decisions: readonly RunApprovalDecision[]): Promise<PausedDecision | undefined> {
  return withConversationExecutionLock(conversationId, async () => {
    const state = await loadConversationState(conversationId);
    if (!state || state.personaAttribution || state.status !== 'awaiting_tool_approval' || !state.pendingToolCalls) return undefined;
    const appended: FlujoChatMessage[] = [];
    let applied = false;
    for (const decision of decisions) {
      const outcome = await applyApprovalDecision(state, decision.toolCallId, decision.approve ? 'approve' : 'reject', { channel: 'chat' }, undefined, decision.reason);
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
    return { state, flow: await agentOfChat(state) ?? undefined };
  });
}

/**
 * Answer the approvals a run waits for. A run that waits live (an agent SDK
 * holding its tool loop) goes on at once; a run that paused for them goes on
 * as soon as every call of its batch is decided, for whoever started it: a
 * run an outside app or a linked machine started goes on as theirs, never with
 * FLUJO's own rights (`fleet` keeps a linked machine's Stop on it). False when
 * nothing waited.
 */
export async function decideRunApprovals(
  conversationId: string,
  decisions: Array<{ toolCallId: string; approve: boolean; reason?: string }>,
  resume: { fleet?: FleetAgentRun } = {},
): Promise<boolean> {
  let decided = false;
  const paused: RunApprovalDecision[] = [];
  for (const decision of decisions) {
    const answered = await answerPendingInput(conversationId, decision.toolCallId, { kind: 'approval', approved: decision.approve, ...(decision.reason ? { said: decision.reason } : {}) });
    if (answered.outcome === 'answered') decided = true;
    else paused.push(decision);
  }
  if (paused.length === 0) return decided;
  const fromSeq = executionEventBus.currentSeq(conversationId);
  const resumed = await decidePaused(conversationId, paused);
  if (!resumed) return decided;
  if (resumed.flow) {
    resumedFrom.set(conversationId, fromSeq);
    const forFlujo = resumed.state.modelCaller !== 'outside-app';
    const model = `flow-${flowApiName(resumed.flow)}`;
    void continueLinkedWork(resumed.state, () => withAskersTools(resumed.state, () => processChatCompletion(
      { model, messages: resumed.state.messages },
      forFlujo,
      approvalLevelOf(resumed.state),
      false,
      conversationId,
      false, false, undefined, undefined, undefined,
      forFlujo ? undefined : resume.fleet,
    ))).catch(error => log.error('A run could not go on after its approvals', { conversationId, error }));
  }
  return true;
}

/**
 * The chat stream of a run, in the same chunk format as the request that
 * started it: from `fromSeq`, where the answer before it stopped, so what the
 * run did in between (also its end) is not lost; otherwise from now. `decide`
 * runs once the stream has its place (the place is waited for, bounded) and
 * before the stream starts: a refused place decides nothing. Null when there
 * is nothing to follow: the run is not going on and nothing happened since
 * `fromSeq`.
 */
export async function attachToRunStream(input: {
  conversationId: string;
  model: string;
  fleet?: FleetAgentRun;
  ingress: ChatIngressPermit;
  fromSeq?: number;
  decide?: () => Promise<unknown>;
  options?: ChatRunOptions;
}): Promise<Response | null> {
  const { conversationId } = input;
  const owner = claimChatIngress(input.ingress);
  try {
    const admission = await reserveCompletionStreamWhenAvailable(conversationId,
      { deadline: Date.now() + chatAdmissionWaitMs(), signal: input.ingress.signal });
    if (!admission) return completionStreamCapacityResponse();
    let following = false;
    try {
      await input.decide?.();
      const resumedAt = resumedFrom.get(conversationId);
      const state = FlowExecutor.conversationStates.get(conversationId) ?? await loadConversationState(conversationId);
      const now = executionEventBus.currentSeq(conversationId);
      const fromSeq = input.fromSeq !== undefined && input.fromSeq <= now ? input.fromSeq : undefined;
      const live = resumedAt !== undefined || isConversationExecutionLocked(conversationId) || state?.status === 'running';
      if (!state || (!live && (fromSeq === undefined || fromSeq === now))) return null;
      resumedFrom.delete(conversationId);
      following = true;
      return createStreamingResponse(input.model, conversationId, undefined, resumedAt ?? fromSeq ?? now,
        admission, undefined, undefined, input.fleet, () => { void stopWaitingRun(conversationId); }, input.options);
    } finally {
      if (!following) admission.release();
    }
  } finally {
    owner.release();
  }
}

const LOOK_AGAIN_MS = 100;

/**
 * The conversation once a run has taken the request up and is at work, waits or has come to its end. Undefined when no
 * run takes it up.
 */
export async function whenTakenUp(conversationId: string, ask: KeptAsk, signal?: AbortSignal): Promise<SharedState | undefined> {
  for (;;) {
    const state = await loadConversationState(conversationId, { throwOnReadError: true });
    const isWorking = isUnderWay(conversationId);
    if (state && turnOf(state.messages, ask) && !(isWorking && hasEnded(state))) return state;
    if (!isWorking) return undefined;
    await delay(LOOK_AGAIN_MS, undefined, { signal });
  }
}

/**
 * What became of the run a linked machine asked for: everything it did for this request, and from there on what it does.
 * A run that a restart had cut off goes on. Null when its conversation was deleted meanwhile.
 */
export async function followAskedRun(input: {
  conversationId: string;
  model: string;
  fleet: FleetAgentRun;
  ingress: ChatIngressPermit;
  ask: KeptAsk;
  options: ChatRunOptions;
}): Promise<Response | null> {
  const { conversationId } = input;
  const owner = claimChatIngress(input.ingress);
  try {
    const admission = await reserveCompletionStreamWhenAvailable(conversationId,
      { deadline: Date.now() + chatAdmissionWaitMs(), signal: input.ingress.signal });
    if (!admission) return completionStreamCapacityResponse();
    let following = false;
    try {
      const left = await whenTakenUp(conversationId, input.ask, input.ingress.signal);
      if (!left) return null;
      continueAnsweredChat(rootOf(left, await loadWaitingParents(left)));
      const state = await whenTakenUp(conversationId, input.ask, input.ingress.signal);
      if (!state) return null;
      if (!FlowExecutor.conversationStates.has(conversationId)) FlowExecutor.conversationStates.set(conversationId, state);
      following = true;
      return createStreamingResponse(input.model, conversationId, undefined, executionEventBus.currentSeq(conversationId),
        admission, undefined, undefined, input.fleet, undefined, { ...input.options, callerTools: true, isKept: true, since: input.ask });
    } finally {
      if (!following) admission.release();
    }
  } finally {
    owner.release();
  }
}
