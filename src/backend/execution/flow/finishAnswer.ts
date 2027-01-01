import type OpenAI from 'openai';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { EmitFn } from '@/shared/types/execution/events';
import type { SharedState } from './types';
import { latestAnswer } from './conversationMessages';
import { isHandoffToolCall } from './stagedHandoff';

/**
 * A model can hand off to Finish without writing any answer: its last turn
 * holds only reasoning and the hand-off call (#1419). The run would then
 * return an empty reply although the reasoning tokens were counted, which
 * looks exactly like a lost answer. The run loop takes, in this order:
 *
 *  1. text the model put into the hand-off call's arguments,
 *  2. one more model request on the same step, without its tools and with
 *     `FINISH_ANSWER_INSTRUCTION` as the last message the model sees (only
 *     `read_resource` stays when the conversation points at a saved result,
 *     so the answer can still use it; the turn limit bounds those rounds),
 *  3. `NO_ANSWER_TEXT` as the reply, with the step's empty message marked
 *     `noAnswer` so the chat shows a note instead of nothing.
 *
 * It applies to every provider, as it sits in the shared hand-off path.
 */
export const FINISH_ANSWER_INSTRUCTION =
  'FLUJO NOTICE: you handed off to Finish without writing an answer, and the person only sees text you write. '
  + 'Write your final answer to them now, as plain text. Do not call any tool.';

/** The reply when the model still wrote nothing after that one extra request. */
export const NO_ANSWER_TEXT = 'The model finished without writing an answer. Please ask again.';

/** Argument names a model uses when it puts its answer into a hand-off call. */
const ANSWER_ARGUMENTS = ['answer', 'final_answer', 'response', 'reply', 'message', 'text', 'content', 'output', 'result', 'summary', 'prompt'];

function hasText(content: FlujoChatMessage['content'] | undefined): boolean {
  if (typeof content === 'string') return content.trim().length > 0;
  return Array.isArray(content) && content.some(part =>
    part && typeof part === 'object' && 'text' in part && typeof part.text === 'string' && part.text.trim().length > 0);
}

/** The answer text the model passed as an argument of its hand-off call, if it did. */
export function answerFromHandoffArguments(
  calls: readonly OpenAI.ChatCompletionMessageFunctionToolCall[],
): string | undefined {
  for (const call of calls) {
    let args: unknown;
    try { args = JSON.parse(call.function.arguments || '{}'); } catch { continue; }
    if (!args || typeof args !== 'object' || Array.isArray(args)) continue;
    for (const name of ANSWER_ARGUMENTS) {
      const value = (args as Record<string, unknown>)[name];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
  }
  return undefined;
}

/**
 * True when nothing the run would return answers the person: the reply text
 * is empty, the hand-off turn has no text, and no model message since the
 * person's latest message carries media.
 */
export function lacksFinishAnswer(
  reply: unknown,
  handoffTurn: FlujoChatMessage | undefined,
  messages: readonly FlujoChatMessage[],
): boolean {
  if (typeof reply === 'string' ? reply.trim() : reply != null) return false;
  if (hasText(handoffTurn?.content)) return false;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.depth) continue;
    if (message.role === 'user') break;
    if (message.role === 'assistant' && message.media?.length) return false;
  }
  return true;
}

/** Where a hand-off call led, from the result the run loop gave it; undefined when it was refused or not taken. */
function handoffTarget(callId: string, messages: readonly FlujoChatMessage[]): string | undefined {
  const result = messages.find(message => message.role === 'tool' && message.tool_call_id === callId);
  if (typeof result?.content !== 'string') return undefined;
  try {
    const { status, targetNodeId } = JSON.parse(result.content) as { status?: unknown; targetNodeId?: unknown };
    return status === 'Handoff processed' && typeof targetNodeId === 'string' ? targetNodeId : undefined;
  } catch { return undefined; }
}

/**
 * The message that answers the person, from all messages of one finished turn; undefined when there is none. A message
 * with text or media answers when it calls no tool, or when it is the last thing any step wrote and its hand-off was
 * taken, whatever else it called: models often write the answer and call the hand-off to Finish in one message, as the
 * run loop knows (`lacksFinishAnswer`). Text beside other tool calls, or beside a hand-off to a step that wrote after
 * it, is no answer, and neither is a turn marked `noAnswer`.
 *
 * With `targetTypes`, an answer that is only in the arguments of the hand-off to Finish counts too. Only a meeting turn
 * needs that: for every other run the run loop has already written it down as a message.
 */
export function finalAnswerOfTurn(
  messages: readonly FlujoChatMessage[],
  targetTypes?: SharedState['handoffTargetTypes'],
): FlujoChatMessage | undefined {
  const written = messages.filter(message => message.role === 'assistant' && !message.depth);
  const last = written.at(-1);
  if (!last || written.some(message => message.noAnswer)) return undefined;
  // Only what came after it: some models use the same call ids again in every message.
  const results = messages.slice(messages.lastIndexOf(last) + 1);
  const taken = (last.tool_calls ?? []).flatMap(call => {
    const target = call.type === 'function' && isHandoffToolCall(call) ? handoffTarget(call.id, results) : undefined;
    return call.type === 'function' && target ? [{ call, target }] : [];
  });
  const answer = latestAnswer(written, message => (!message.tool_calls?.length || (message === last && taken.length > 0))
    && (hasText(message.content) || Boolean(message.media?.length)));
  if (answer) return answer;
  const content = answerFromHandoffArguments(taken.filter(({ target }) => targetTypes?.[target] === 'finish').map(({ call }) => call));
  return content ? { ...last, content, tool_calls: undefined } as FlujoChatMessage : undefined;
}

/** Marks the step's latest message when it is empty, and tells the open chat, which then explains why there is no answer. */
export function markNoAnswer(messages: FlujoChatMessage[], nodeId: string | undefined, tell: EmitFn): boolean {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.depth) continue;
    if (message.role === 'user') return false;
    if (message.role !== 'assistant' || message.processNodeId !== nodeId) continue;
    if (hasText(message.content) || message.tool_calls?.length || message.cutOff || message.media?.length) return false;
    messages[index] = { ...message, noAnswer: true };
    tell({ type: 'message', message: messages[index], messageOrigin: 'internal', node: nodeId ? { nodeId } : undefined });
    return true;
  }
  return false;
}

/** What a run replies at its end: that the AI wrote nothing, where that is so. */
export const replyAtEnd = (state: SharedState, tell: EmitFn): SharedState['lastResponse'] =>
  lacksFinishAnswer(state.lastResponse, undefined, state.messages) && markNoAnswer(state.messages, state.currentNodeId, tell)
    ? NO_ANSWER_TEXT : state.lastResponse;

/** True when the person's latest turn ended without an answer (see `markNoAnswer`). */
export function latestTurnHasNoAnswer(messages: readonly FlujoChatMessage[]): boolean {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.depth) continue;
    if (message.role === 'user') return false;
    if (message.role === 'assistant' && message.noAnswer) return true;
  }
  return false;
}
