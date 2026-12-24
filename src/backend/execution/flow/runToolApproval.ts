// Which tool calls a step requires a person for, and the live decision a sub-flow asks for instead of pausing.
import { getHarnessExecution } from '@/backend/services/harness/executionScope';
import OpenAI from 'openai';
import { SharedState } from '@/backend/execution/flow/types';
import { FlujoChatMessage } from '@/shared/types/chat';
import { waitForLiveToolDecision } from './toolApprovalGate';
import { decodeToolName, isToolOfferedInStep } from '@/backend/execution/flow/handlers/toolNamespace';
import { approvalForBatch } from './approvalSetting';
import { isCallerToolOffered } from './callerToolOffers';
import { isParkAbortSignal } from './cancellation';
import { isQuestionToolName } from './handlers/runQuestionTool';
import { parkedToolCallIds } from './toolCallIds';

/** The current step requires a person for this call, whatever the run's setting.
 *  A call the step did not offer is left out: dispatch refuses it, so asking a
 *  person first would only offer a choice with no effect. */
export const stepRequiresApproval = (sharedState: SharedState, call: OpenAI.ChatCompletionMessageFunctionToolCall): boolean =>
  !getHarnessExecution()
  && isToolOfferedInStep(call.function.name, sharedState.offeredToolNames, sharedState.toolNameMap)
  && decodeToolName(call.function.name, sharedState.toolNameMap)?.requiresApproval === true;

/** The calls of a batch a person must decide first. A tool of the app that started the run is that app's to approve (#1975). */
export const heldForApproval = (sharedState: SharedState, calls: OpenAI.ChatCompletionMessageFunctionToolCall[]): OpenAI.ChatCompletionMessageFunctionToolCall[] =>
  (approvalForBatch(sharedState) ? calls : calls.filter((call) => stepRequiresApproval(sharedState, call)))
    .filter((call) => !isCallerToolOffered(call.function.name, sharedState.conversationId));

/** Runs a batch so that the other calls have their results before one of its questions waits for a person. */
export async function questionsLast<Outcome extends { success: boolean }>(
  calls: OpenAI.ChatCompletionMessageFunctionToolCall[],
  run: (batch: OpenAI.ChatCompletionMessageFunctionToolCall[]) => Promise<Outcome>,
): Promise<Outcome> {
  const questions = calls.filter((call) => isQuestionToolName(call.function.name));
  if (questions.length === 0 || questions.length === calls.length) return run(calls);
  const others = await run(calls.filter((call) => !questions.includes(call)));
  return others.success ? run(questions) : others;
}

/** The results a batch leaves: in a parked chat the calls that wait for a person stay open. */
export function withoutWaitingCalls(
  results: FlujoChatMessage[], sharedState: SharedState, signal: AbortSignal | undefined,
): FlujoChatMessage[] {
  if (!isParkAbortSignal(signal)) return results;
  const waiting = parkedToolCallIds(sharedState);
  return results.filter((message) => message.role !== 'tool' || !waiting.has(message.tool_call_id));
}

/**
 * A sub-flow cannot pause on its own, so it asks the person live, in the
 * conversation they are viewing (#1284), on the same approval card as any
 * other call. Returns the ids of rejected calls, which get the fixed
 * `tool denied` result; the other calls may run. Undefined when this run
 * pauses or fails instead (it is not a sub-flow, or policy `fail`).
 */
export const decideHeldCallsLive = async (sharedState: SharedState, runtimeAbortSignal: AbortSignal | undefined, emitNewMessages: () => void,
  heldCalls: OpenAI.ChatCompletionMessageFunctionToolCall[],
): Promise<Set<string> | undefined> => {
  const approvalConversationId = sharedState.approvalConversationId;
  if (!approvalConversationId || sharedState.onApprovalRequired === 'fail') return undefined;
  const decisions = await Promise.allSettled(heldCalls.map((call) =>
    waitForLiveToolDecision(approvalConversationId, call, {
      signal: runtimeAbortSignal, askedBy: { conversationId: sharedState.conversationId },
    })));
  const failed = decisions.find((decision): decision is PromiseRejectedResult => decision.status === 'rejected');
  if (failed) throw failed.reason;
  const rejected = new Set(heldCalls
    .filter((_call, index) => (decisions[index] as PromiseFulfilledResult<boolean>).value !== true)
    .map((call) => call.id));
  for (const call of heldCalls) {
    if (!rejected.has(call.id)) continue;
    sharedState.messages.push({
      id: crypto.randomUUID(),
      role: 'tool',
      tool_call_id: call.id,
      content: 'tool denied',
      toolFailed: true,
      timestamp: Date.now(),
      processNodeId: sharedState.currentNodeId,
    } as FlujoChatMessage);
  }
  emitNewMessages();
  return rejected;
};
