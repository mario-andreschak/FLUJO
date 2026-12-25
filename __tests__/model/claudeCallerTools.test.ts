/**
 * #1975: a tool the caller offers reaches Claude, and Claude's calls of it go
 * to the caller through the relay, in the same live turn. No offered tool is
 * ever left out; without a relay the adapter refuses before Claude Code starts.
 */
import type OpenAI from 'openai';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ClientToolCall, CompletionInput } from '@/backend/services/model/adapters/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { nextTurn } from '../helpers/waitFor';

const queryMock = jest.fn();
let sdkTools: Array<{ name: string; handler: (args: Record<string, unknown>) => Promise<CallToolResult> }> = [];
jest.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: (...a: unknown[]) => queryMock(...(a as [])),
  createSdkMcpServer: (cfg: { tools?: typeof sdkTools }) => { sdkTools = cfg.tools ?? []; return { __server: cfg }; },
  tool: (name: string, description: string, shape: unknown, handler: unknown) => ({ name, description, shape, handler }),
}));
jest.mock('@/backend/services/mcp', () => ({ mcpService: { callTool: jest.fn() } }));
jest.mock('@/backend/services/runResources', () => ({ getRunResourceSettings: jest.fn(async () => ({})) }));
jest.mock('@/backend/services/model/adapters/claudeRuntimeHome', () => ({
  prepareClaudeRuntimeEnvironment: jest.fn(async () => ({
    home: 'runtime', workingDirectory: 'runtime',
    env: { PATH: 'C:\\Windows', CLAUDE_CONFIG_DIR: 'runtime', CLAUDE_SECURESTORAGE_CONFIG_DIR: 'runtime' },
  })),
}));

import { ClaudeSubscriptionAdapter, buildUserMessage } from '@/backend/services/model/adapters/claudeSubscriptionAdapter';

const lookup: OpenAI.ChatCompletionFunctionTool = {
  type: 'function',
  function: { name: 'lookup', description: 'Look a city up', parameters: { type: 'object', properties: { city: { type: 'string' } } } },
};

const input = (overrides: Partial<CompletionInput> = {}): CompletionInput => ({
  model: { id: 'm1', name: 'haiku', provider: 'claude-subscription' },
  apiKey: 'oauth-token',
  messages: [{ role: 'user', content: 'Weather in Graz and Wien?' }] as OpenAI.ChatCompletionMessageParam[],
  tools: [lookup],
  ...overrides,
} as unknown as CompletionInput);

type PreToolUse = (
  hook: { hook_event_name: 'PreToolUse'; tool_name: string; tool_input: Record<string, unknown>; tool_use_id: string },
  id: string, options: { signal: AbortSignal },
) => Promise<{ hookSpecificOutput?: { permissionDecision?: string } }>;

const event = (value: Record<string, unknown>) => ({ type: 'stream_event', uuid: `u-${Math.random()}`, event: value });

beforeEach(() => { queryMock.mockReset(); sdkTools = []; });

it('refuses before Claude Code starts when a tool has no way to run', async () => {
  await expect(new ClaudeSubscriptionAdapter().createCompletion(input()))
    .rejects.toThrow('The tool "lookup" was offered without a way to run it.');
  expect(queryMock).not.toHaveBeenCalled();
});

it('offers the caller\'s tool, sends a whole step of calls to the caller together, and continues with the results', async () => {
  const order: string[] = [];
  const relay = {
    announce: jest.fn((calls: readonly ClientToolCall[]) => { order.push(`announce ${calls.map(call => call.providerCallId).join(',')}`); }),
    call: jest.fn(async (call: ClientToolCall): Promise<CallToolResult> => {
      order.push(`call ${call.providerCallId}`);
      return { content: [{ type: 'text', text: call.providerCallId === 'toolu_A' ? 'sunny' : 'rainy' }] };
    }),
  };
  const requestToolApproval = jest.fn(async () => ({ approved: true }));
  const transcript: FlujoChatMessage[] = [];
  queryMock.mockImplementation(({ options }: { options: Record<string, unknown> }) => (async function* () {
    const preToolUse = (options.hooks as { PreToolUse: Array<{ hooks: PreToolUse[] }> }).PreToolUse[0].hooks[0];
    const canUseTool = options.canUseTool as (name: string, args: Record<string, unknown>, opts: { toolUseID: string; signal: AbortSignal }) => Promise<{ behavior: string }>;
    const signal = (options.abortController as AbortController).signal;
    const run = async (id: string, args: Record<string, unknown>) => {
      const decision = await preToolUse({ hook_event_name: 'PreToolUse', tool_name: 'mcp__flujo__lookup', tool_input: args, tool_use_id: id }, id, { signal });
      expect(decision.hookSpecificOutput?.permissionDecision).toBeUndefined();
      expect((await canUseTool('mcp__flujo__lookup', args, { toolUseID: id, signal })).behavior).toBe('allow');
      return sdkTools[0].handler(args);
    };
    yield event({ type: 'message_start', message: { id: 'msg_1' } });
    yield event({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_A', name: 'mcp__flujo__lookup', input: {} } });
    yield event({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"city":"Graz"}' } });
    // Claude Code may start the first call while the model still writes the second.
    const first = run('toolu_A', { city: 'Graz' });
    yield event({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_B', name: 'mcp__flujo__lookup', input: {} } });
    yield event({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"city":"Wien"}' } });
    for (let turn = 0; turn < 10; turn++) await nextTurn();
    expect(relay.call).not.toHaveBeenCalled();
    yield event({ type: 'message_stop' });
    const second = run('toolu_B', { city: 'Wien' });
    expect(await first).toEqual({ content: [{ type: 'text', text: 'sunny' }] });
    expect(await second).toEqual({ content: [{ type: 'text', text: 'rainy' }] });
    yield { type: 'result', subtype: 'success', result: 'Graz is sunny, Wien is rainy.', session_id: 's', usage: { input_tokens: 1, output_tokens: 1 } };
  })());

  const result = await new ClaudeSubscriptionAdapter().createCompletion(input({
    clientToolRelay: relay, requestToolApproval, onTranscriptMessage: message => transcript.push(message),
  }));

  expect(sdkTools.map(tool => tool.name)).toEqual(['lookup']);
  expect(order[0]).toBe('announce toolu_A,toolu_B');
  expect(relay.announce).toHaveBeenCalledWith([
    { name: 'lookup', arguments: '{"city":"Graz"}', providerCallId: 'toolu_A' },
    { name: 'lookup', arguments: '{"city":"Wien"}', providerCallId: 'toolu_B' },
  ]);
  expect(relay.call).toHaveBeenCalledWith({ name: 'lookup', arguments: '{"city":"Graz"}', providerCallId: 'toolu_A' }, expect.any(AbortSignal));
  expect(requestToolApproval).not.toHaveBeenCalled();
  expect(transcript.filter(message => message.role === 'tool').map(message => message.content)).toEqual(['sunny', 'rainy']);
  expect(result.completion.choices[0].message.content).toBe('Graz is sunny, Wien is rainy.');
});

it('takes back an announced call whose arguments Claude Code refused, so only the retry reaches the caller', async () => {
  const relay = {
    announce: jest.fn(), withdraw: jest.fn(),
    call: jest.fn(async (): Promise<CallToolResult> => ({ content: [{ type: 'text', text: 'sunny' }] })),
  };
  queryMock.mockImplementation(({ options }: { options: Record<string, unknown> }) => (async function* () {
    const preToolUse = (options.hooks as { PreToolUse: Array<{ hooks: PreToolUse[] }> }).PreToolUse[0].hooks[0];
    const signal = (options.abortController as AbortController).signal;
    const step = async function* (id: string, args: Record<string, unknown>) {
      yield event({ type: 'message_start', message: { id: `msg_${id}` } });
      yield event({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id, name: 'mcp__flujo__lookup', input: {} } });
      yield event({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(args) } });
      yield event({ type: 'message_stop' });
      await preToolUse({ hook_event_name: 'PreToolUse', tool_name: 'mcp__flujo__lookup', tool_input: args, tool_use_id: id }, id, { signal });
    };
    yield* step('toolu_refused', { city: 1 });
    yield { type: 'user', parent_tool_use_id: null, session_id: 's', message: { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'toolu_refused', is_error: true, content: 'Input validation error' }] } };
    yield* step('toolu_retried', { city: 'Graz' });
    await sdkTools[0].handler({ city: 'Graz' });
    yield { type: 'result', subtype: 'success', result: 'Graz is sunny.', session_id: 's', usage: { input_tokens: 1, output_tokens: 1 } };
  })());

  const result = await new ClaudeSubscriptionAdapter().createCompletion(input({ clientToolRelay: relay }));

  expect(relay.withdraw.mock.calls).toEqual([['toolu_refused']]);
  expect(relay.call).toHaveBeenCalledTimes(1);
  expect(result.transcript?.flatMap(message => message.role === 'tool' ? [[message.tool_call_id, message.content, message.toolFailed]] : []))
    .toEqual([['toolu_refused', 'Input validation error', true], ['toolu_retried', 'sunny', undefined]]);
});

it('replays earlier caller calls and their results when a run starts from the history', () => {
  const { content } = buildUserMessage([
    { role: 'user', content: 'Weather in Graz?' },
    { role: 'assistant', content: null, tool_calls: [{ id: `call_flujo_${'a'.repeat(32)}`, type: 'function', function: { name: 'lookup', arguments: '{"city":"Graz"}' } }] },
    { role: 'tool', tool_call_id: `call_flujo_${'a'.repeat(32)}`, content: 'sunny and 21 degrees' },
  ]);
  const text = typeof content === 'string' ? content : JSON.stringify(content);
  expect(text).toContain('lookup');
  expect(text).toContain('Graz');
  expect(text).toContain('sunny and 21 degrees');
});
