// Which tool calls a step requires a person for, and the live decision a sub-flow asks for instead of pausing.
import type OpenAI from 'openai';
import { refusalText } from '@/backend/services/approvals/refusalText';
import type { SharedState } from '@/backend/execution/flow/types';
import type { HeldToolCall, ToolDecision } from '@/shared/types/approval';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { createLogger } from '@/utils/logger';
import { HUMAN_STEP_TOOL_NAME } from '@/utils/shared/humanStep';
import { stillToAsk, waitForLiveToolDecision } from './toolApprovalGate';
import { isToolOfferedInStep } from '@/backend/execution/flow/handlers/toolNamespace';
import { levelForBatch } from './approvalSetting';
import { isParkAbortSignal } from './cancellation';
import { isQuestionToolName } from './handlers/runQuestionTool';
import { parkedToolCallIds } from './toolCallIds';

const log = createLogger('backend/execution/flow/runToolApproval');

/** The arguments as the tool gets them: what is no object counts as an empty one. `undefined`: nobody can read them. */
function argumentsOf(call: OpenAI.ChatCompletionMessageFunctionToolCall): Record<string, unknown> | undefined {
  try {
    const args: unknown = JSON.parse(call.function.arguments || '{}');
    return args && typeof args === 'object' ? args as Record<string, unknown> : {};
  } catch {
    return undefined;
  }
}

/**
 * The calls of a batch a person must decide first, each with what it asks. Left out: a call that dispatch refuses
 * anyway, because the step does not offer it or nobody can read its arguments, and what `stillToAsk` leaves out.
 */
export async function heldForApproval(sharedState: SharedState, calls: OpenAI.ChatCompletionMessageFunctionToolCall[]): Promise<HeldToolCall[]> {
  const level = levelForBatch(sharedState);
  const held = await Promise.all(calls.map(async (call): Promise<HeldToolCall[]> => {
    const { name } = call.function;
    const args = argumentsOf(call);
    if (!args || !isToolOfferedInStep(name, sharedState.offeredToolNames, sharedState.toolNameMap)) return [];
    const asks = await stillToAsk({ name, args }, () => level, sharedState, { asking: sharedState, callerChat: sharedState.conversationId });
    return asks ? [{ ...call, asks }] : [];
  }));
  return held.flat();
}

/** Whether a batch runs as it is. When something in it still asks, a yes that was given before stays for the real turn. */
export async function runsWithoutAsking(sharedState: SharedState, calls: OpenAI.ChatCompletionMessageFunctionToolCall[] | undefined): Promise<boolean> {
  if (!calls?.length) return false;
  const { allowedCalls } = sharedState;
  if ((await heldForApproval(sharedState, calls)).length === 0) return true;
  sharedState.allowedCalls = allowedCalls;
  return false;
}

/**
 * A saved run can wait for a person. One that is not saved has nothing to come
 * back to and no chat that shows the question, so it ends there (#115).
 */
export function whyNobodyCanAllow(sharedState: SharedState, heldCalls: HeldToolCall[]): SharedState['lastResponse'] {
  const refuses = sharedState.onApprovalRequired === 'fail';
  if (!refuses && !sharedState.ephemeral) return undefined;
  const name = heldCalls[0]?.function.name ?? 'unknown';
  const reason = refuses ? 'approvalPolicy: fail' : 'this run is not saved';
  const error = name === HUMAN_STEP_TOOL_NAME
    ? `This flow has a Human step, but nobody can answer it in this run (${reason}). Start the flow from the chat, an automation or a saved API run.`
    : `Headless run requires approval for tool "${name}" but no approver is available (${reason}).`;
  log.info(`[approval] Nobody can allow "${name}" (conv ${sharedState.conversationId}): ${reason}`);
  return { success: false, error, errorDetails: { message: error, type: 'approval_required', name } };
}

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
 * other call. Returns the ids of rejected calls, which have the person's no
 * as their result; the other calls may run. Undefined when this run
 * pauses or fails instead (it is not a sub-flow, or policy `fail`).
 */
export const decideHeldCallsLive = async (sharedState: SharedState, runtimeAbortSignal: AbortSignal | undefined, emitNewMessages: () => void,
  heldCalls: HeldToolCall[],
): Promise<Set<string> | undefined> => {
  const approvalConversationId = sharedState.approvalConversationId;
  if (!approvalConversationId || sharedState.onApprovalRequired === 'fail') return undefined;
  const decisions = await Promise.allSettled(heldCalls.map((call) =>
    waitForLiveToolDecision(approvalConversationId, call, {
      signal: runtimeAbortSignal, askedBy: { conversationId: sharedState.conversationId },
    })));
  const failed = decisions.find((decision): decision is PromiseRejectedResult => decision.status === 'rejected');
  if (failed) throw failed.reason;
  const rejected = new Set<string>();
  heldCalls.forEach((call, index) => {
    const { approved, said } = (decisions[index] as PromiseFulfilledResult<ToolDecision>).value;
    if (approved) return;
    rejected.add(call.id);
    sharedState.messages.push({
      id: crypto.randomUUID(),
      role: 'tool',
      tool_call_id: call.id,
      content: refusalText(said),
      toolFailed: true,
      timestamp: Date.now(),
      processNodeId: sharedState.currentNodeId,
    });
  });
  emitNewMessages();
  return rejected;
};
