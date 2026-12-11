// FLUJO's own steering messages: built in one place so every step sees them, and counted.
import type OpenAI from 'openai';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { FlujoNoticeKind } from '@/shared/types/flujoNotice';
import type { StatisticsSnapshot } from '@/shared/types/statistics';
import { createStatisticsEvent, recordStatisticsEvent } from '@/backend/services/statistics';
import type { SharedState } from './types';
import { GRACEFUL_CAP_SUMMARY_INSTRUCTION, GRACEFUL_CAP_TOOL_RESULT } from './handlers/gracefulCap';

/**
 * A message FLUJO adds to steer the running step. It is `injected`, so a step
 * with isolated or latest-message input still receives it after its own tool
 * round (buildNodeContext.scopeMessagesForInput), and it names the step that
 * caused it. `flujoNotice` keeps it apart from the person's corrections.
 */
export function flujoControlMessage(
  kind: FlujoNoticeKind,
  content: string,
  nodeId: string | undefined,
  timestamp = Date.now(),
): FlujoChatMessage {
  return {
    id: crypto.randomUUID(),
    role: 'user',
    content,
    timestamp,
    ...(nodeId ? { processNodeId: nodeId } : {}),
    injected: true,
    flujoNotice: kind,
  };
}

/** Records one `model.steering` statistic. Never affects the run. */
export function recordFlujoNotice(input: {
  runId: string | undefined;
  kind: FlujoNoticeKind;
  nodeId?: string;
  model?: StatisticsSnapshot;
}): void {
  if (!input.runId) return;
  try {
    recordStatisticsEvent(createStatisticsEvent({
      type: 'model.steering',
      runId: input.runId,
      kind: input.kind,
      ...(input.nodeId ? { node: { id: input.nodeId } } : {}),
      ...(input.model ? { model: input.model } : {}),
    }));
  } catch {
    // Instrumentation never changes how a run behaves.
  }
}

/** The model a step is bound to in the run's pinned flow, when known. */
function stepModel(state: SharedState, nodeId: string | undefined): StatisticsSnapshot | undefined {
  if (!nodeId) return undefined;
  const node = state.flowSnapshot?.nodes?.find((candidate) => candidate.id === nodeId);
  const boundModel = (node?.data?.properties as { boundModel?: unknown } | undefined)?.boundModel;
  return typeof boundModel === 'string' && boundModel.length > 0 ? { id: boundModel } : undefined;
}

/** Counts a nudge the run loop gave the current (or named) step. */
export function countStepNotice(state: SharedState, kind: FlujoNoticeKind, nodeId = state.currentNodeId): void {
  recordFlujoNotice({ runId: state.logicalRunId, kind, nodeId, model: stepModel(state, nodeId) });
}

/** Adds a counted steering message for the current (or named) step to the conversation. */
export function pushStepNotice(
  state: SharedState,
  kind: FlujoNoticeKind,
  content: string,
  nodeId = state.currentNodeId,
): FlujoChatMessage {
  const message = flujoControlMessage(kind, content, nodeId);
  state.messages.push(message);
  countStepNotice(state, kind, nodeId);
  return message;
}

/**
 * The turn-limit landing (#253): every pending call gets a result saying it
 * did not run, then one notice asks for the closing summary. The notice comes
 * last and is injected, so the step keeps its tool round on the wire.
 */
export function turnLimitMessages(
  pendingCalls: readonly OpenAI.ChatCompletionMessageToolCall[],
  nodeId: string,
): FlujoChatMessage[] {
  const now = Date.now();
  return [
    ...pendingCalls.map((call): FlujoChatMessage => ({
      id: crypto.randomUUID(),
      role: 'tool',
      tool_call_id: call.id,
      content: GRACEFUL_CAP_TOOL_RESULT,
      timestamp: now,
      processNodeId: nodeId,
    })),
    flujoControlMessage('turn_limit', GRACEFUL_CAP_SUMMARY_INSTRUCTION, nodeId, now + 1),
  ];
}
