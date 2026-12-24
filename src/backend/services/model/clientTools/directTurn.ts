import { randomUUID } from 'node:crypto';
import type OpenAI from 'openai';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { TOOL_ERROR_MARK, callIdOfToolResultLabel } from '@/shared/toolResultLabels';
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
type ResultPart = CallToolResult['content'][number];
type ChatPart = OpenAI.ChatCompletionContentPart | OpenAI.ChatCompletionContentPartRefusal;

/** What the waiting model reads before the text and pictures an app sent next to its tool results. */
export const SENT_WITH_RESULTS = 'The app sent this with its tool results:';

const DATA_URL = /^data:([^;,]+);base64,([^]*)$/;

/** One part of what an app sent, as tool result content: pictures and files keep their bytes, a picture link stays a link. */
function resultPartOf(part: ChatPart): ResultPart | undefined {
  if (part.type === 'text') return part.text ? { type: 'text', text: part.text } : undefined;
  if (part.type === 'refusal') return part.refusal ? { type: 'text', text: part.refusal } : undefined;
  if (part.type === 'image_url') {
    const data = DATA_URL.exec(part.image_url.url);
    return data ? { type: 'image', mimeType: data[1], data: data[2] } : { type: 'text', text: `Picture: ${part.image_url.url}` };
  }
  if (part.type === 'file') {
    const name = part.file.filename ?? 'file';
    const data = part.file.file_data ? DATA_URL.exec(part.file.file_data) : null;
    if (data) return { type: 'resource', resource: { uri: `file:///${encodeURIComponent(name)}`, mimeType: data[1], blob: data[2] } };
    return { type: 'text', text: part.file.file_data ? `File ${name}: ${part.file.file_data}` : `File ${name}` };
  }
  if (part.type === 'input_audio') {
    return { type: 'audio', mimeType: `audio/${part.input_audio.format}`, data: part.input_audio.data };
  }
  return undefined;
}

/** The text and pictures of a tool message, as the tool result the waiting model receives. */
export function callToolResultOf(content: OpenAI.ChatCompletionToolMessageParam['content']): CallToolResult {
  if (typeof content === 'string') {
    return content.startsWith(TOOL_ERROR_MARK)
      ? { content: [{ type: 'text', text: content.slice(TOOL_ERROR_MARK.length) }], isError: true }
      : { content: [{ type: 'text', text: content }] };
  }
  const parts = (content as readonly ChatPart[] | undefined ?? []).flatMap(part => resultPartOf(part) ?? []);
  return { content: parts.length > 0 ? parts : [{ type: 'text', text: '' }] };
}

function addContent(result: CallerToolResult, parts: readonly ResultPart[]): void {
  result.result = { ...result.result, content: [...result.result.content, ...parts] };
}

/**
 * A user message after the results: a request translation's pictures of a
 * result go to that result; anything else the app sent goes to `sentAlong`.
 */
function sortUserContent(content: OpenAI.ChatCompletionUserMessageParam['content'], results: readonly CallerToolResult[], sentAlong: ResultPart[]): void {
  if (typeof content === 'string') {
    if (content) sentAlong.push({ type: 'text', text: content });
    return;
  }
  let target: CallerToolResult | undefined;
  for (const part of content) {
    const labelled = part.type === 'text' ? callIdOfToolResultLabel(part.text) : undefined;
    if (labelled !== undefined) {
      target = results.find(result => result.callId === labelled);
      if (target) continue;
    }
    if (part.type === 'text') target = undefined;
    const converted = resultPartOf(part);
    if (!converted) continue;
    if (target) addContent(target, [converted]);
    else sentAlong.push(converted);
  }
}

/**
 * The results the request ends with: every `role: "tool"` message after the
 * last assistant message, for calls FLUJO handed out. What the app sent with
 * them in user messages after them (text next to a tool_result, pictures a
 * result held) goes along, so the waiting model gets all of it and the same
 * run goes on.
 */
export function trailingCallerToolResults(messages: readonly ChatMessage[]): CallerToolResult[] {
  let start = messages.length;
  while (start > 0 && messages[start - 1].role !== 'assistant') start--;
  const results: CallerToolResult[] = [];
  const sentAlong: ResultPart[] = [];
  for (const message of messages.slice(start)) {
    if (message.role === 'tool' && isCallerToolId(message.tool_call_id)) {
      results.push({ callId: message.tool_call_id, result: callToolResultOf(message.content) });
    } else if (message.role === 'user') {
      sortUserContent(message.content, results, sentAlong);
    }
  }
  const last = results.at(-1);
  if (last && sentAlong.length > 0) addContent(last, [{ type: 'text', text: SENT_WITH_RESULTS }, ...sentAlong]);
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
