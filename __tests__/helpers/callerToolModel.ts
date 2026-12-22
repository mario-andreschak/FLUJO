/**
 * A stand-in for a model that runs its own tool loop (Claude, Codex,
 * Antigravity): it calls the caller's `read_marker` tool through the relay and
 * answers with what the tool returned. Started from a history that already
 * holds the result (the replay path), it answers from that result.
 */
import type OpenAI from 'openai';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { CompletionInput, CompletionResult } from '@/backend/services/model/adapters/types';

export const MARKER_TOOL_NAME = 'read_marker';

export const markerModel = {
  id: 'sub-1',
  name: 'claude-haiku',
  displayName: 'Haiku',
  provider: 'claude-subscription',
  adapter: 'claude-cli',
  ApiKey: 'encrypted:oauth-token',
};

const answer = (text: string): CompletionResult => ({
  completion: {
    id: 'chatcmpl-stand-in', object: 'chat.completion', created: 1_700_000_000, model: 'claude-haiku',
    choices: [{ index: 0, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content: text, refusal: null } }],
    usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 },
  },
});

function textOf(content: OpenAI.ChatCompletionToolMessageParam['content']): string {
  return typeof content === 'string' ? content : content.map(part => part.text).join('');
}

/** Runs one turn of the stand-in; `runs` counts how many model runs started, `results` holds what the relay returned. */
export function createMarkerModel() {
  const runs: CompletionInput[] = [];
  const results: CallToolResult[] = [];
  const run = async (input: CompletionInput): Promise<CompletionResult> => {
    runs.push(input);
    const last = input.messages.at(-1);
    if (last?.role === 'tool') return answer(`The marker says ${textOf(last.content)}.`);
    if (!input.tools?.some(tool => tool.type === 'function' && tool.function.name === MARKER_TOOL_NAME)) return answer('No tool was offered.');
    input.onModelDelta?.({ messageId: 'stand-in-1', contentDelta: 'Reading the marker. ' });
    const result = await input.clientToolRelay!.call(
      { name: MARKER_TOOL_NAME, arguments: '{"path":"marker.txt"}', providerCallId: 'toolu_stand_in' }, input.signal!);
    results.push(result);
    const receipt = result.content[0]?.type === 'text' ? result.content[0].text : '';
    const text = `The marker says ${receipt}.`;
    input.onModelDelta?.({ messageId: 'stand-in-2', contentDelta: text });
    return answer(`Reading the marker. ${text}`);
  };
  return { runs, results, adapter: { createCompletion: run, createStreamCompletion: run } };
}

export function parseSse(text: string): Array<{ event: string; data: any }> {
  return text.trim().split('\n\n').filter(block => block.startsWith('event:')).map(block => {
    const [event, data] = block.split('\n');
    return { event: event.slice(7), data: JSON.parse(data.slice(6)) };
  });
}
