import { randomUUID } from 'node:crypto';
import type OpenAI from 'openai';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { CompletionAdapter, CompletionInput, CompletionResult } from '../adapters/types';
import { isCallerToolId } from './callerToolIds';
import {
  continueClientToolTurn,
  startClientToolTurn,
  type CallerToolResult,
  type TurnHooks,
  type TurnStop,
} from './clientToolTurns';

type ChatMessage = OpenAI.ChatCompletionMessageParam;

/** The text and pictures of a tool message, as the tool result the waiting model receives. */
export function callToolResultOf(content: OpenAI.ChatCompletionToolMessageParam['content']): CallToolResult {
  if (typeof content === 'string') return { content: [{ type: 'text', text: content }] };
  const parts: CallToolResult['content'] = [];
  for (const part of content ?? []) {
    if (part.type === 'text') parts.push({ type: 'text', text: part.text });
  }
  return { content: parts.length > 0 ? parts : [{ type: 'text', text: '' }] };
}

/**
 * The results the request ends with: every `role: "tool"` message after the
 * last assistant message, for calls FLUJO handed out.
 */
export function trailingCallerToolResults(messages: readonly ChatMessage[]): CallerToolResult[] {
  const results: CallerToolResult[] = [];
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role !== 'tool') break;
    if (isCallerToolId(message.tool_call_id)) {
      results.unshift({ callId: message.tool_call_id, result: callToolResultOf(message.content) });
    }
  }
  return results;
}

/** Whether earlier caller tool calls or results are in the history (a run that must replay them). */
export function historyHasCallerTools(messages: readonly ChatMessage[]): boolean {
  return messages.some(message => message.role === 'tool' && isCallerToolId(message.tool_call_id));
}

/** The completion a stop point with caller calls answers: the segment's text and the calls, `finish_reason: tool_calls`. */
export function callsCompletion(stop: Extract<TurnStop, { kind: 'calls' }>, modelName: string): OpenAI.Chat.Completions.ChatCompletion {
  return {
    id: `chatcmpl-${randomUUID()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: modelName,
    choices: [{
      index: 0,
      finish_reason: 'tool_calls',
      logprobs: null,
      message: {
        role: 'assistant',
        content: stop.text,
        refusal: null,
        tool_calls: stop.calls.map(call => ({
          id: call.id,
          type: 'function' as const,
          function: { name: call.name, arguments: call.arguments },
        })),
      },
    }],
  };
}

export interface CallerToolDirectInput {
  workspace: string;
  /** The saved model (or policy) the turn belongs to. A result only continues a turn of the same model. */
  modelKey: string;
  adapter: CompletionAdapter;
  input: CompletionInput;
  hooks: TurnHooks;
}

/**
 * A direct completion of a model that runs its own tool loop (Claude, Codex,
 * Antigravity, Fleet, or a policy): the caller's tools reach it through the
 * relay, its calls come back as `tool_calls`, and the next request's results
 * continue the same run. When that run is gone, the history replays.
 */
export async function runCallerToolCompletion(params: CallerToolDirectInput): Promise<CompletionResult> {
  const { workspace, modelKey, adapter, input, hooks } = params;
  const results = trailingCallerToolResults(input.messages);
  const continued = continueClientToolTurn({ workspace, modelKey, results, hooks });
  const stop = await (continued ?? startClientToolTurn({
    workspace,
    modelKey,
    hooks,
    run: (relay, runHooks) => {
      const runInput: CompletionInput = {
        ...input,
        clientToolRelay: relay,
        onModelDelta: runHooks.onModelDelta,
        onTranscriptMessage: runHooks.onTranscriptMessage,
        signal: runHooks.signal,
      };
      return adapter.createStreamCompletion ? adapter.createStreamCompletion(runInput) : adapter.createCompletion(runInput);
    },
  }));
  if (stop.kind === 'failed') throw stop.error;
  if (stop.kind === 'done') return stop.result;
  return { completion: callsCompletion(stop, input.model.name) };
}
