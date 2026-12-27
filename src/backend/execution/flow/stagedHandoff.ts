// Finds the assistant message that staged a handoff and the calls it left unanswered.
import { isHandoffToolName } from '@/shared/utils/handoffNaming';
import type OpenAI from 'openai';
import type { SharedState } from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { requireFunctionToolCalls } from '@/shared/types/openai';
import { resultsInChat } from './grownChat';

export const isHandoffToolCall = (call: OpenAI.ChatCompletionMessageFunctionToolCall): boolean =>
  isHandoffToolName(call.function.name);

/** Find the assistant batch which owns a staged handoff. Tool/approval results
 * may already follow it, so callers must not assume it is the last message. */
export function findStagedHandoffAssistant(state: SharedState): FlujoChatMessage | undefined {
  return state.messages.findLast((message) =>
    message.role === 'assistant'
    && requireFunctionToolCalls(message.tool_calls).some(isHandoffToolCall),
  );
}

export function unansweredOrdinaryCalls(
  state: SharedState,
  assistant: FlujoChatMessage,
): OpenAI.ChatCompletionMessageFunctionToolCall[] {
  const results = resultsInChat(state.messages);
  return requireFunctionToolCalls(assistant.tool_calls).filter(
    (call) => (!isHandoffToolCall(call) || Boolean(state.refusedHandoffs?.[call.id])) && !results.has(call.id),
  );
}
