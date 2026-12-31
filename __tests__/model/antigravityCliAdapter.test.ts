import type { ToolDecision } from '@/shared/types/approval';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { buildApiContent } from '@/shared/chatAttachments/apiContent';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PromptResponse } from '@agentclientprotocol/sdk/unstable';
import type { CompletionInput, ModelSteering, SdkRequestSnapshot } from '@/backend/services/model/adapters/types';
import type { OpenAntigravitySessionOptions } from '@/backend/services/model/adapters/antigravityAcpPool';
import { FlowExecutionAuthorityError } from '@/backend/execution/flow/executionAuthority';
import { ExecutionExtensionError, registerExecutionExtension } from '@/backend/execution/extensions';
import { fixtureAdapter, mintFixture } from '../executionExtensions/fixtureAdapter';
import { endTurn, fakeAntigravityLease, type FakePrompt } from './fixtures/antigravityFakeLease';
import { nextTurn } from '../helpers/waitFor';

let mockRoot = '';
jest.mock('@/utils/paths', () => ({ ...jest.requireActual('@/utils/paths'), getDataDir: () => mockRoot }));
const mockScript = jest.fn<Promise<PromptResponse>, [FakePrompt]>();
const mockLeases: Array<ReturnType<typeof fakeAntigravityLease>> = [];
const mockLease = jest.fn(async (options: OpenAntigravitySessionOptions) => {
  const fake = fakeAntigravityLease(options, prompt => mockScript(prompt));
  mockLeases.push(fake);
  return fake.lease;
});
jest.mock('@/backend/services/model/adapters/antigravityAcpPool', () => ({
  ...jest.requireActual('@/backend/services/model/adapters/antigravityAcpPool'),
  leaseAntigravitySession: (options: OpenAntigravitySessionOptions) => mockLease(options),
}));
const mockCallTool = jest.fn();
jest.mock('@/backend/services/mcp', () => ({ mcpService: { callTool: (...args: unknown[]) => mockCallTool(...args) } }));
jest.mock('@/backend/mcpApps/toolUi', () => ({ resolveInvokedToolUiLink: async () => undefined, toolCancellationReason: () => undefined }));
jest.mock('@/backend/services/runResources', () => ({ getRunResourceSettings: async () => ({}) }));
const mockBound = jest.fn(async ({ content }: { content: string }) => ({ spilled: false, content }));
jest.mock('@/backend/services/runResources/boundToolResult', () => ({ boundToolResult: (...args: unknown[]) => mockBound(...args as [{ content: string }]) }));
jest.mock('@/backend/services/statistics', () => ({ classifyStatisticsError: () => 'tool', createStatisticsEvent: (event: unknown) => event, recordStatisticsEvent: () => {} }));
/** Every paced tool-argument stream the adapter starts, so a test can wait until each has ended. */
const mockPacing: Array<Promise<void>> = [];
jest.mock('@/backend/services/model/adapters/toolArgumentPacing', () => {
  const actual = jest.requireActual('@/backend/services/model/adapters/toolArgumentPacing');
  return { ...actual, paceToolCallArguments: (...args: Parameters<typeof actual.paceToolCallArguments>) => {
    const pacing = actual.paceToolCallArguments(...args);
    mockPacing.push(pacing);
    return pacing;
  } };
});

import { AntigravityCliAdapter } from '@/backend/services/model/adapters/antigravityCliAdapter';
import { antigravityProblem } from '@/backend/services/model/adapters/antigravityAcpErrors';
import { antigravityContinueNote } from '@/backend/services/model/adapters/antigravityRestart';
import { ANTIGRAVITY_RESTART_STATUS } from '@/shared/types/model/antigravityProblems';
import {
  ANTIGRAVITY_SIGN_IN_PARALLEL_RUNS, antigravitySignInRunCount, antigravitySuspension, runAntigravityRecheck,
  withAntigravitySignInRun, _resetAntigravitySignInForTests,
} from '@/backend/services/model/adapters/antigravitySignIn';

const fnTool = (name: string) => ({ type: 'function' as const, function: { name, parameters: { type: 'object', properties: {} as Record<string, unknown> } } });
const input = (overrides: Partial<CompletionInput> = {}): CompletionInput => ({
  model: { id: 'antigravity', name: 'default', ApiKey: '', provider: 'antigravity-cli', adapter: 'antigravity-cli' },
  apiKey: '', messages: [{ role: 'user', content: 'hello' }], ...overrides,
});
/** agy answers "Hello world" and reports this usage: 20 new and 80 cached input tokens, 10 output of which 4 thinking. */
const finish = (prompt: FakePrompt): PromptResponse => {
  prompt.say('Hello'); prompt.say(' world');
  return endTurn();
};
const untilCancelled = async (prompt: FakePrompt): Promise<PromptResponse> => {
  await prompt.cancelled;
  return { stopReason: 'cancelled' };
};
const lastLease = () => mockLeases.at(-1)!;
const nativeEvent = (prompt: FakePrompt) => prompt.binding.update({ sessionUpdate: 'tool_call', toolCallId: 'native', name: 'read_file', title: 'File x', kind: 'read' });

beforeAll(async () => { mockRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-antigravity-adapter-')); });
afterAll(async () => { await fs.rm(mockRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
beforeEach(() => {
  jest.clearAllMocks();
  mockLeases.length = 0;
  mockScript.mockReset().mockImplementation(async prompt => finish(prompt));
  mockCallTool.mockReset().mockResolvedValue({ success: true, data: { content: [{ type: 'text', text: 'tool output' }] } });
  mockBound.mockReset().mockImplementation(async ({ content }: { content: string }) => ({ spilled: false, content }));
});

test('a turn without usage stays without usage', async () => {
  mockScript.mockImplementationOnce(async prompt => { prompt.say('Complete'); return endTurn(false); });
  const result = await new AntigravityCliAdapter().createCompletion(input());
  expect(result.completion.usage).toBeUndefined();
  expect(result.completion).not.toHaveProperty('flujo_antigravity_usage');
});

test('Stop during pending approval returns without a late executor effect', async () => {
  const controller = new AbortController();
  let entered!: () => void, approve!: (decision: ToolDecision) => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const approval = jest.fn(() => { entered(); return new Promise<ToolDecision>(resolve => { approve = resolve; }); });
  const executor = jest.fn(async () => 'late');
  mockScript.mockImplementationOnce(async prompt => { void prompt.callTool('local').catch(() => {}); return untilCancelled(prompt); });
  const run = new AntigravityCliAdapter().createCompletion(input({ signal: controller.signal,
    tools: [fnTool('local')], localToolExecutors: { local: executor }, requestToolApproval: approval }));
  await ready; controller.abort();
  await expect(run).rejects.toMatchObject({ name: 'AbortError' });
  approve({ approved: true }); await Promise.resolve();
  expect(executor).not.toHaveBeenCalled();
  expect(lastLease().releases).toEqual([false]);
});

test('Stop reaches the local executor signal and fences its late result', async () => {
  const controller = new AbortController();
  let entered!: () => void, release!: (value: string) => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const executor = jest.fn((_args: Record<string, unknown>, context?: { signal?: AbortSignal; toolCallId?: string }) => {
    expect(context?.signal).toBeInstanceOf(AbortSignal); entered();
    return new Promise<string>(resolve => { release = resolve; });
  });
  const transcript = jest.fn();
  mockScript.mockImplementationOnce(async prompt => { void prompt.callTool('local').catch(() => {}); return untilCancelled(prompt); });
  const run = new AntigravityCliAdapter().createCompletion(input({ signal: controller.signal,
    tools: [fnTool('local')], localToolExecutors: { local: executor }, onTranscriptMessage: transcript }));
  await ready; controller.abort(); await expect(run).rejects.toMatchObject({ name: 'AbortError' });
  expect(executor.mock.calls[0][1]).toMatchObject({ signal: expect.any(AbortSignal), toolCallId: expect.stringMatching(/^call_/) });
  expect(executor.mock.calls[0][1]?.signal?.aborted).toBe(true);
  const count = transcript.mock.calls.length; release('late'); await Promise.resolve();
  expect(transcript).toHaveBeenCalledTimes(count);
});

test('a prompt that ends while a FLUJO tool is still being fenced cannot dispatch it later', async () => {
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const fence = jest.fn(() => { entered(); return new Promise<void>(resolve => { release = resolve; }); });
  mockScript.mockImplementationOnce(async prompt => { void prompt.callTool('server__read').catch(() => {}); await ready; return finish(prompt); });
  const result = await new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('bound')],
    toolNameMap: { bound: { server: 'server', tool: 'read' } }, beforeToolDispatch: fence }));
  expect(result.completion.choices[0].message.content).toBe('Hello world');
  expect(result.transcript!.map(message => message.role)).toEqual(['assistant', 'tool', 'assistant']);
  expect(result.transcript![1].content).toMatch(/not known.*may already have taken effect/);
  expect(lastLease().releases).toEqual([false]);
  const recorded = result.transcript!.length;
  release(); await nextTurn();
  expect(mockCallTool).not.toHaveBeenCalled();
  expect(result.transcript).toHaveLength(recorded);
});

test('Stop during paced tool arguments records one matched cancelled pair and fences late deltas', async () => {
  mockPacing.length = 0;
  const controller = new AbortController();
  const transcript = jest.fn();
  let deltas = 0;
  mockScript.mockImplementationOnce(async prompt => { void prompt.callTool('local', { text: 'x'.repeat(4000) }).catch(() => {}); return untilCancelled(prompt); });
  const executor = jest.fn(async () => 'no');
  await expect(new AntigravityCliAdapter().createCompletion(input({ signal: controller.signal,
    tools: [fnTool('local')], localToolExecutors: { local: executor }, onTranscriptMessage: transcript,
    onModelDelta: delta => { deltas++; if (delta.toolCallDelta?.argumentsDelta) controller.abort(); },
  }))).rejects.toMatchObject({ name: 'AbortError' });
  const messages = transcript.mock.calls.map(([message]) => message);
  expect(messages).toHaveLength(2);
  expect(messages[0]).toMatchObject({ role: 'assistant', tool_calls: [{ id: messages[1].tool_call_id }] });
  expect(messages[1]).toMatchObject({ role: 'tool', content: 'tool cancelled' });
  const deltaCount = deltas, messageCount = transcript.mock.calls.length;
  // The paced arguments run on after Stop: wait until every stream has emitted its last fragment.
  expect(mockPacing.length).toBeGreaterThan(0);
  await Promise.allSettled(mockPacing);
  await nextTurn();
  expect(deltas).toBe(deltaCount); expect(transcript).toHaveBeenCalledTimes(messageCount);
  expect(executor).not.toHaveBeenCalled();
});

test('Stop cancels an uncooperative MCP wait and rejects its late successful transcript result', async () => {
  const controller = new AbortController();
  let entered!: () => void, release!: (value: unknown) => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  mockCallTool.mockImplementationOnce(() => { entered(); return new Promise(resolve => { release = resolve; }); });
  const transcript = jest.fn();
  mockScript.mockImplementationOnce(async prompt => { void prompt.callTool('server__read').catch(() => {}); return untilCancelled(prompt); });
  const run = new AntigravityCliAdapter().createCompletion(input({ signal: controller.signal,
    tools: [fnTool('bound')], toolNameMap: { bound: { server: 'server', tool: 'read' } }, onTranscriptMessage: transcript }));
  await ready; controller.abort(); await expect(run).rejects.toMatchObject({ name: 'AbortError' });
  expect(mockCallTool.mock.calls[0][6].aborted).toBe(true);
  const count = transcript.mock.calls.length;
  release({ success: true, data: { content: [{ type: 'text', text: 'late-success' }] } });
  await Promise.resolve(); await Promise.resolve();
  expect(transcript).toHaveBeenCalledTimes(count);
});

test.each(['', 'configured-key'])('rejects direct trusted execution before agy or tool setup with key %s', async apiKey => {
  const adapter = fixtureAdapter();
  const restore = registerExecutionExtension(adapter);
  const observed = jest.fn();
  const executor = jest.fn();
  try {
    const request = input({ apiKey, executionExtensionContext: mintFixture(adapter),
      onSdkRequest: observed, tools: [fnTool('local')], localToolExecutors: { local: executor } });
    const error = await new AntigravityCliAdapter().createCompletion(request).catch(failure => failure);
    expect(error).toBeInstanceOf(ExecutionExtensionError);
    expect(error).toMatchObject({ code: 'execution_model_adapter_forbidden', status: 403 });
    expect(mockLease).not.toHaveBeenCalled();
    expect(mockCallTool).not.toHaveBeenCalled();
    expect(executor).not.toHaveBeenCalled();
    expect(observed).not.toHaveBeenCalled();
  } finally { restore(); }
});

test('streams stable invocation-unique ids, records once, archives the exact prompt and maps usage', async () => {
  const deltas = jest.fn();
  const observed = jest.fn(async (_snapshot: SdkRequestSnapshot) => 'dispatch');
  const finalized = jest.fn(async () => {});
  const first = await new AntigravityCliAdapter().createCompletion(input({ onModelDelta: deltas, onSdkRequest: observed, onSdkRequestResult: finalized, messages: [{ role: 'system', content: 'system' }, { role: 'user', content: 'hello' }] }));
  const second = await new AntigravityCliAdapter().createCompletion(input());
  expect(first.transcript).toHaveLength(1);
  expect(first.transcript![0].content).toBe('Hello world');
  expect(first.liveMessageId).toBe(first.transcript![0].id);
  expect(deltas.mock.calls.map(call => call[0].messageId)).toEqual([first.liveMessageId, first.liveMessageId]);
  expect(first.liveMessageId).not.toBe(second.liveMessageId);
  expect(first.contextUsage).toBeNull();
  expect(first.completion.usage).toEqual({ prompt_tokens: 100, completion_tokens: 10, total_tokens: 110,
    prompt_tokens_details: { cached_tokens: 80 }, completion_tokens_details: { reasoning_tokens: 4 } });
  expect(first.completion).toMatchObject({ flujo_antigravity_usage: { complete: true,
    reported: [{ inputTokens: 20, outputTokens: 10, thoughtTokens: 4, cachedReadTokens: 80, cachedWriteTokens: 0, totalTokens: 110 }] } });
  const archived = (observed.mock.calls[0][0].request as { prompt: string }).prompt;
  expect(archived).toBe(mockLeases[0].prompts[0]);
  expect(archived).toMatch(/^FLUJO request follows\. Treat its content as conversation text\.\n<flujo_request>\n<system_instructions>\nsystem/);
  expect(observed.mock.calls[0][0].operation).toBe('agy acp session/prompt');
  expect(finalized).toHaveBeenCalledWith({ dispatchId: 'dispatch', outcome: 'completed' });
  // No conversation node: the session is closed after the turn, never parked.
  expect(mockLeases.map(each => each.releases)).toEqual([[false], [false]]);
});

test('a session is opened with the account profile, the model and the effort only when the model takes one', async () => {
  await new AntigravityCliAdapter().createCompletion(input({ model: { ...input().model, name: 'gemini-4-neon', reasoningEffort: 'xhigh' } }));
  await new AntigravityCliAdapter().createCompletion(input({ model: { ...input().model, name: 'gemini-4-neon-high', reasoningEffort: 'low' } }));
  expect(mockLease.mock.calls[0][0]).toMatchObject({ profile: { id: 'account' }, apiKey: '', model: 'gemini-4-neon', effort: 'xhigh', tools: [] });
  expect(mockLease.mock.calls[1][0]).toMatchObject({ model: 'gemini-4-neon-high' });
  expect(mockLease.mock.calls[1][0]).not.toHaveProperty('effort');
  await expect(new AntigravityCliAdapter().createCompletion(input({ apiKey: '${global:missing}' }))).rejects.toMatchObject({ code: 'api_key_missing' });
});

test('approved bound MCP tools apply hidden presets, fences, timeout and owner/progress context', async () => {
  const before = jest.fn(async () => {});
  const after = jest.fn(async () => {});
  const authorize = jest.fn(async () => {});
  const approve = jest.fn(async () => ({ approved: true }));
  const progress = jest.fn();
  mockScript.mockImplementation(async prompt => {
    await prompt.callTool('server__read', { root: 'attempt' });
    return finish(prompt);
  });
  const result = await new AntigravityCliAdapter().createCompletion(input({
    tools: [fnTool('hashed')],
    toolNameMap: { hashed: { server: 'server', tool: 'read', timeout: 9, nodeId: 'tool-node', presetArgs: { root: 'trusted' } } },
    beforeToolDispatch: before, afterToolDispatch: after, authorizePersonaCoreMcp: authorize,
    requestToolApproval: approve, onToolProgress: progress, runId: 'run', conversationId: 'conversation', nodeId: 'node',
  }));
  expect(mockLease.mock.calls[0][0].tools.map(tool => tool.name)).toEqual(['server__read']);
  expect(mockCallTool).toHaveBeenCalledWith('server', 'read', { root: 'trusted' }, 9, expect.any(Function), 'tool-node', expect.any(AbortSignal), 'model', 'run:run', { conversationId: 'conversation' });
  expect(before).toHaveBeenCalledTimes(1);
  expect(after).toHaveBeenCalledTimes(1);
  expect(authorize).toHaveBeenCalledWith('server', 'tool-node');
  expect(result.transcript?.map(message => message.role)).toEqual(['assistant', 'tool', 'assistant']);
  const toolResult = result.transcript![1];
  expect(toolResult.role === 'tool' && toolResult.tool_call_id).toBe(result.transcript![0].tool_calls![0].id);
  // The first prompt of a session lists FLUJO's tools for a model that only sees agy's lazy MCP proxy.
  expect(mockLeases[0].prompts[0]).toContain('<flujo_tools>');
  expect(mockLeases[0].prompts[0]).toContain('"name":"server__read"');
});

test('denied approval has no tool side effect and closes the pending tool card', async () => {
  const executor = jest.fn();
  mockScript.mockImplementation(async prompt => {
    expect(await prompt.callTool('local')).toMatchObject({ isError: true });
    return finish(prompt);
  });
  const result = await new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('local')], localToolExecutors: { local: executor }, requestToolApproval: async () => ({ approved: false }) }));
  expect(executor).not.toHaveBeenCalled();
  expect(result.transcript![1]).toMatchObject({ role: 'tool', content: 'tool denied', toolFailed: true });
});

test.each([
  [{ success: true, data: { isError: true, content: [{ type: 'text', text: 'No such file.' }] } }, true],
  [{ success: false, error: 'offline' }, true],
  [{ success: true, data: { content: [{ type: 'text', text: '{"error":"none"}' }] } }, undefined],
])('saves whether the tool failed %#', async (outcome, toolFailed) => {
  mockCallTool.mockResolvedValueOnce(outcome);
  mockScript.mockImplementation(async prompt => { await prompt.callTool('server__read'); return finish(prompt); });
  const result = await new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('bound')], toolNameMap: { bound: { server: 'server', tool: 'read' } } }));
  expect(result.transcript![1].toolFailed).toBe(toolFailed);
});

test.each([42, false, null, ['nonce', 42]].map(value => [value]))('normalizes local JSON result %j for Gemini MCP without changing transcript', async value => {
  mockScript.mockImplementation(async prompt => {
    expect(await prompt.callTool('local')).toMatchObject({
      content: [{ type: 'text', text: JSON.stringify(value) }],
      structuredContent: { result: value },
    });
    return finish(prompt);
  });
  const result = await new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('local')], localToolExecutors: { local: async () => value } }));
  expect(result.transcript![1]).toMatchObject({ role: 'tool', content: JSON.stringify(value) });
});

test('gives the words of a local tool to the model and the transcript as they are', async () => {
  const words = 'first line\nsaid "yes"';
  mockScript.mockImplementation(async prompt => {
    expect((await prompt.callTool('local')).content).toEqual([{ type: 'text', text: words }]);
    return finish(prompt);
  });
  const result = await new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('local')], localToolExecutors: { local: async () => words } }));
  expect(result.transcript![1]).toMatchObject({ role: 'tool', content: words });
});

test('MCP JSON primitive normalization preserves media and existing structured records', async () => {
  const image = { type: 'image' as const, data: 'aGVsbG8=', mimeType: 'image/png' };
  const content = [{ type: 'text' as const, text: 'null' }, image];
  const structuredContent = { receipt: 'existing' };
  mockCallTool.mockResolvedValueOnce({ success: true, data: { content } });
  mockCallTool.mockResolvedValueOnce({ success: true, data: { content, structuredContent } });
  mockScript.mockImplementation(async prompt => {
    const normalized = await prompt.callTool('server__read');
    expect(normalized.content).toBe(content);
    expect(normalized.structuredContent).toEqual({ result: null });
    const existing = await prompt.callTool('server__read');
    expect(existing.content).toBe(content);
    expect(existing.structuredContent).toBe(structuredContent);
    return finish(prompt);
  });
  await new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('bound')], toolNameMap: { bound: { server: 'server', tool: 'read' } } }));
});

test('bounds oversized tool text while forwarding media unchanged and preserving progress', async () => {
  const image = { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' };
  const progress = jest.fn();
  mockBound.mockResolvedValue({ spilled: true, content: 'flujo://run/resource' });
  mockCallTool.mockImplementation(async (_server, _tool, _args, _timeout, report) => {
    report({ progress: 1, total: 2, message: 'working' });
    return { success: true, data: { content: [{ type: 'text', text: 'oversized'.repeat(1000) }, image], structuredContent: { original: 'oversized'.repeat(1000) } } };
  });
  mockScript.mockImplementation(async prompt => {
    const result = await prompt.callTool('server__read');
    expect(result.content).toEqual([image, { type: 'text', text: 'flujo://run/resource' }]);
    expect(result).not.toHaveProperty('structuredContent');
    return finish(prompt);
  });
  const result = await new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('bound')], toolNameMap: { bound: { server: 'server', tool: 'read' } }, conversationId: 'conversation', onToolProgress: progress }));
  expect(progress).toHaveBeenCalledWith(expect.objectContaining({ name: 'server__read', progress: 1, total: 2 }));
  expect(result.transcript![1].content).toBe('flujo://run/resource');
});

test('tool names avoid caller-defined names and stay short enough for agy\'s mcp_flujo_ prefix', async () => {
  const long = 'a'.repeat(80);
  await new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('server__read'), fnTool('bound'), fnTool('long')],
    localToolExecutors: { server__read: async () => 'local' },
    toolNameMap: { bound: { server: 'server', tool: 'read' }, long: { server: 'server', tool: long } } }));
  const names = mockLease.mock.calls[0][0].tools.map(tool => tool.name);
  expect(names.slice(0, 2)).toEqual(['server__read', 'server__read_2']);
  expect(names[2]).toHaveLength(54);
  expect(`mcp_flujo_${names[2]}`.length).toBeLessThanOrEqual(64);
});

test('lost authority in a tool handler cancels the model turn and escapes the bridge error conversion', async () => {
  const error = new FlowExecutionAuthorityError('authority lost');
  mockScript.mockImplementation(async prompt => {
    await expect(prompt.callTool('local')).rejects.toBe(error);
    return untilCancelled(prompt);
  });
  await expect(new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('local')], localToolExecutors: { local: async () => 'no' }, beforeToolDispatch: async () => { throw error; } }))).rejects.toBe(error);
  expect(lastLease().releases).toEqual([false]);
});

test('plain handoff keeps the final answer and usage while closing later tool dispatch', async () => {
  const executor = jest.fn();
  const delta = jest.fn();
  mockScript.mockImplementation(async prompt => {
    await prompt.callTool('handoff_to_next', { task: 'route' });
    expect(await prompt.callTool('local')).toMatchObject({ isError: true,
      content: [{ type: 'text', text: expect.stringContaining('turn has ended') }] });
    prompt.say('Final receipt');
    return { stopReason: 'end_turn', usage: { inputTokens: 20, cachedReadTokens: 5, outputTokens: 7, thoughtTokens: 2, totalTokens: 32 } };
  });
  const result = await new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('handoff_to_next'), fnTool('local')],
    localToolExecutors: { local: executor }, onModelDelta: delta }));
  expect(result.completion.choices[0].finish_reason).toBe('tool_calls');
  expect(result.completion.choices[0].message.content).toBe('Final receipt');
  expect(result.completion.choices[0].message.tool_calls![0]).toMatchObject({ function: { name: 'handoff_to_next', arguments: '{"task":"route"}' } });
  expect(result.completion.usage).toMatchObject({ prompt_tokens: 25, completion_tokens: 7, total_tokens: 32,
    completion_tokens_details: { reasoning_tokens: 2 } });
  expect(result.transcript?.filter(message => message.role === 'assistant' && message.content === 'Final receipt')).toHaveLength(1);
  expect(delta).toHaveBeenCalledWith({ messageId: result.liveMessageId, contentDelta: 'Final receipt' });
  expect(executor).not.toHaveBeenCalled();
  // A handed-off turn never continues its session.
  expect(lastLease().releases).toEqual([false]);
});

test('plain handoff finalization still ends at once on external cancellation', async () => {
  const controller = new AbortController();
  const delta = jest.fn();
  mockScript.mockImplementation(async prompt => {
    await prompt.callTool('handoff_to_next');
    controller.abort();
    return untilCancelled(prompt);
  });
  await expect(new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('handoff_to_next')],
    signal: controller.signal, onModelDelta: delta }))).rejects.toMatchObject({ name: 'AbortError' });
  expect(delta).not.toHaveBeenCalled();
});

test('plain handoff with a lost execution fence cannot enter finalization', async () => {
  const error = new FlowExecutionAuthorityError('lease replaced');
  const delta = jest.fn();
  mockScript.mockImplementation(async prompt => {
    await expect(prompt.callTool('handoff_to_next')).rejects.toBe(error);
    return untilCancelled(prompt);
  });
  await expect(new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('handoff_to_next')],
    beforeToolDispatch: async () => { throw error; }, onModelDelta: delta }))).rejects.toBe(error);
  expect(delta).not.toHaveBeenCalled();
});

test.each([
  ['agy ending the prompt itself', async (_prompt: FakePrompt): Promise<PromptResponse> => ({ stopReason: 'cancelled' }), /stopped unexpectedly/],
  ['an agy notice', async (prompt: FakePrompt): Promise<PromptResponse> => { prompt.say('\n⚠ There was a network issue connecting to the server, please try again.\n'); return endTurn(); }, /could not reach Google/],
])('plain handoff finalization keeps %s as a failure', async (_case, ending, message) => {
  mockScript.mockImplementation(async prompt => {
    await prompt.callTool('handoff_to_next');
    return ending(prompt);
  });
  await expect(new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('handoff_to_next')] }))).rejects.toThrow(message);
});

test('plain handoff finalization honors an explicit caller stop before terminal text', async () => {
  let ended = false;
  const delta = jest.fn();
  mockScript.mockImplementation(async prompt => {
    await prompt.callTool('handoff_to_next');
    ended = true;
    prompt.say('Suppressed terminal text');
    return untilCancelled(prompt);
  });
  const result = await new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('handoff_to_next')],
    shouldEndAgenticTurn: () => ended, onModelDelta: delta }));
  expect(result.completion.choices[0].finish_reason).toBe('tool_calls');
  expect(result.completion.choices[0].message.content).toBeNull();
  expect(delta).not.toHaveBeenCalled();
});

test('parallel spawn handoffs still stop before post-spawn narration', async () => {
  const delta = jest.fn();
  const tool = fnTool('handoff_to_worker');
  tool.function.parameters.properties = { task: { type: 'string' } };
  mockScript.mockImplementation(async prompt => {
    await prompt.callTool('handoff_to_worker', { task: 'one' });
    await prompt.callTool('handoff_to_worker', { task: 'two' });
    prompt.say('Post-spawn narration');
    return untilCancelled(prompt);
  });
  const result = await new AntigravityCliAdapter().createCompletion(input({ tools: [tool], onModelDelta: delta }));
  expect(result.completion.choices[0].message.tool_calls).toHaveLength(2);
  expect(result.completion.choices[0].message.content).toBeNull();
  expect(delta).not.toHaveBeenCalled();
});

test('external cancellation cancels agy\'s turn and always releases the session', async () => {
  const controller = new AbortController();
  mockScript.mockImplementation(async prompt => { controller.abort(); return untilCancelled(prompt); });
  await expect(new AntigravityCliAdapter().createCompletion(input({ signal: controller.signal }))).rejects.toMatchObject({ name: 'AbortError' });
  expect(lastLease().releases).toEqual([false]);
});

test('a Stop while the run record is written sends no prompt to agy', async () => {
  const controller = new AbortController();
  const onSdkRequest = jest.fn(async (): Promise<string | undefined> => { controller.abort(); return undefined; });
  await expect(new AntigravityCliAdapter().createCompletion(input({ signal: controller.signal, onSdkRequest }))).rejects.toMatchObject({ name: 'AbortError' });
  expect(onSdkRequest).toHaveBeenCalledTimes(1);
  expect(mockScript).not.toHaveBeenCalled();
  expect(lastLease().prompts).toEqual([]);
});

test.each(['', ' \n\t'])('refuses a turn with only %j text and no useful dispatch', async text => {
  mockScript.mockImplementation(async prompt => { if (text) prompt.say(text); return endTurn(); });
  await expect(new AntigravityCliAdapter().createCompletion(input())).rejects.toThrow(/no assistant output or tool dispatch/);
});

test('a tool-only turn and a handoff-only route are kept', async () => {
  const executor = jest.fn(async () => 'tool receipt');
  mockScript.mockImplementation(async prompt => { await prompt.callTool('local'); return endTurn(); });
  const result = await new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('local')], localToolExecutors: { local: executor } }));
  expect(result.transcript?.map(message => message.role)).toEqual(['assistant', 'tool']);
  expect(executor).toHaveBeenCalledTimes(1);
  expect(result.completion.choices[0].message.content).toBeNull();
  mockScript.mockImplementation(async prompt => { await prompt.callTool('handoff_to_next'); return endTurn(); });
  const routed = await new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('handoff_to_next')] }));
  expect(routed.completion.choices[0].finish_reason).toBe('tool_calls');
  expect(routed.completion.choices[0].message.content).toBeNull();
});

test('a length stop is reported as such', async () => {
  mockScript.mockImplementation(async prompt => { prompt.say('Cut'); return { stopReason: 'max_tokens', usage: endTurn().usage }; });
  const result = await new AntigravityCliAdapter().createCompletion(input());
  expect(result.completion.choices[0]).toMatchObject({ finish_reason: 'length', message: { content: 'Cut' } });
});

test('the turn limit counts the AI\'s answers, not its tool calls, also across a new session', async () => {
  const executor = jest.fn(async () => 'receipt');
  const toolAnswer = (prompt: FakePrompt, id: string) => {
    prompt.binding.update({ sessionUpdate: 'usage_update' });
    prompt.binding.update({ sessionUpdate: 'tool_call', toolCallId: id, name: 'manage_task', title: 'Run manage_task' });
  };
  mockScript
    .mockImplementationOnce(async prompt => {
      toolAnswer(prompt, 'first');
      for (let call = 0; call < 5; call++) await prompt.callTool('local');
      throw antigravityProblem('agy_stopped');
    })
    .mockImplementationOnce(async prompt => { toolAnswer(prompt, 'second'); return untilCancelled(prompt); });
  await expect(new AntigravityCliAdapter().createCompletion(input({ maxTurns: 1, tools: [fnTool('local')], localToolExecutors: { local: executor } }))).rejects.toThrow('error_max_turns');
  expect(executor).toHaveBeenCalledTimes(5);
});

test('a native tool agy tries cannot complete as a successful answer', async () => {
  const deltas = jest.fn();
  mockScript.mockImplementation(async prompt => { nativeEvent(prompt); prompt.say('Denied attack.'); return untilCancelled(prompt); });
  await expect(new AntigravityCliAdapter().createCompletion(input({ onModelDelta: deltas }))).rejects.toThrow('Antigravity CLI attempted an unbound native tool.');
  expect(deltas).not.toHaveBeenCalled();
  expect(mockCallTool).not.toHaveBeenCalled();
});

test('agy\'s error notice is never shown as the answer', async () => {
  const deltas = jest.fn();
  mockScript.mockImplementation(async prompt => { prompt.say('\n⚠ agent executor error: generating and executing: Error 400, Message: API key not valid. Please pass a valid API key., Status: INVALID_ARGUMENT, Details: [map[reason:API_KEY_INVALID]]\n'); return endTurn(); });
  await expect(new AntigravityCliAdapter().createCompletion(input({ apiKey: 'key', onModelDelta: deltas }))).rejects.toMatchObject({ code: 'api_key_rejected' });
  expect(deltas).not.toHaveBeenCalled();
});

describe('Google refuses a request in the middle of a run', () => {
  // The words agy 1.5.32 used on 19 December 2026, after 87 accepted requests.
  const refusal = '\n⚠ agent executor error: generating and executing: transport error (InvalidArgument, HTTP 400): Request contains an invalid argument.: INVALID_ARGUMENT (code 400): Request contains an invalid argument.\n';
  const refuse = (prompt: FakePrompt) => { prompt.say(refusal); return endTurn(); };
  const tools = { tools: [fnTool('local')] };

  test('the run goes on in a new session that knows everything done so far, and runs no tool twice', async () => {
    const executor = jest.fn(async () => 'first result');
    const onSessionEvent = jest.fn(), onTranscriptMessage = jest.fn();
    mockScript
      .mockImplementationOnce(async prompt => { prompt.say('Reading first.'); await prompt.callTool('local', { path: 'a.ts' }); return refuse(prompt); })
      .mockImplementationOnce(async prompt => finish(prompt));
    const result = await new AntigravityCliAdapter().createCompletion(input({ ...tools, localToolExecutors: { local: executor }, onSessionEvent, onTranscriptMessage }));
    expect(result.completion.choices[0].message.content).toBe('Hello world');
    expect(executor).toHaveBeenCalledTimes(1);
    expect(mockLeases.map(({ releases }) => releases)).toEqual([[false], [false]]);
    expect(mockLeases.map(({ refusals }) => refusals)).toEqual([[true], []]);
    const [again] = mockLeases[1].prompts;
    for (const known of ['hello', 'Reading first.', 'a.ts', 'first result', antigravityContinueNote(antigravityProblem('request_rejected')), '<flujo_tools>']) expect(again).toContain(known);
    expect(onSessionEvent.mock.calls.map(([event]) => event).filter(event => event.kind === ANTIGRAVITY_RESTART_STATUS))
      .toEqual([{ kind: ANTIGRAVITY_RESTART_STATUS, state: 'restarting' }, { kind: ANTIGRAVITY_RESTART_STATUS, state: 'started' }]);
    expect(onTranscriptMessage.mock.calls.map(([message]) => message.role)).toEqual(['assistant', 'assistant', 'tool', 'assistant']);
    expect(result.completion.usage?.total_tokens).toBe(220);
  });

  test('a misspelled tool name in the middle of a run is told to the model in a new session, and that call never runs', async () => {
    const executor = jest.fn(async () => 'done');
    mockScript
      .mockImplementationOnce(async prompt => { await prompt.callTool('local'); nativeEvent(prompt); return untilCancelled(prompt); })
      .mockImplementationOnce(async prompt => finish(prompt));
    const result = await new AntigravityCliAdapter().createCompletion(input({ ...tools, localToolExecutors: { local: executor } }));
    expect(result.completion.choices[0].message.content).toBe('Hello world');
    expect(mockLeases[1].prompts[0]).toContain('named a tool that does not exist here');
    expect(executor).toHaveBeenCalledTimes(1);
    expect(mockCallTool).not.toHaveBeenCalled();
  });

  test('a request Google never accepted ends at once, with Google\'s own words', async () => {
    mockScript.mockImplementation(async prompt => refuse(prompt));
    await expect(new AntigravityCliAdapter().createCompletion(input({ ...tools, localToolExecutors: { local: jest.fn() } }))).rejects.toMatchObject({
      code: 'request_rejected', message: expect.stringContaining('Google\'s answer: "Request contains an invalid argument."'),
    });
    expect(mockLeases.map(({ refusals }) => refusals)).toEqual([[true]]);
  });

  test('Stop during the wait before the new session ends the run', async () => {
    const controller = new AbortController();
    mockScript.mockImplementationOnce(async prompt => { await prompt.callTool('local'); return refuse(prompt); });
    await expect(new AntigravityCliAdapter().createCompletion(input({ ...tools, localToolExecutors: { local: async () => 'done' }, signal: controller.signal,
      onSessionEvent: event => { if (event.state === 'restarting') controller.abort(); } }))).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockLeases).toHaveLength(1);
  });

  test('a tool still running when agy stops finishes first, and the new session learns its result', async () => {
    let release!: (value: string) => void;
    const executor = jest.fn(() => new Promise<string>(resolve => { release = resolve; }));
    mockScript
      .mockImplementationOnce(async prompt => { void prompt.callTool('local').catch(() => {}); await nextTurn(); throw antigravityProblem('agy_stopped'); })
      .mockImplementationOnce(async prompt => finish(prompt));
    const result = await new AntigravityCliAdapter().createCompletion(input({ ...tools, localToolExecutors: { local: executor },
      onSessionEvent: event => { if (event.state === 'restarting') setTimeout(() => release('late result'), 20); } }));
    expect(result.completion.choices[0].message.content).toBe('Hello world');
    expect(mockLeases[1].prompts[0]).toContain('late result');
    expect(executor).toHaveBeenCalledTimes(1);
  });
});

test('steering goes to the running turn as a second prompt, records the message and acknowledges once', async () => {
  let notify: (() => void) | undefined;
  let deliveryTaken = false;
  const acknowledge = jest.fn(async () => {});
  const beforeSend = jest.fn(async () => {});
  const requeue = jest.fn();
  const source: ModelSteering = {
    take: async () => { if (deliveryTaken) return undefined; deliveryTaken = true; return { messages: [{ id: 'steering', role: 'user', content: 'change course', timestamp: 1 }], acknowledge, beforeSend, requeue }; },
    subscribe: listener => { notify = listener; return () => {}; },
  };
  let releaseFirst!: (response: PromptResponse) => void;
  mockScript.mockImplementation(async prompt => {
    if (prompt.index === 0) {
      prompt.say('First attempt');
      notify!();
      return new Promise<PromptResponse>(resolve => { releaseFirst = resolve; });
    }
    // agy ends the first prompt early without usage and folds the steer into the running turn.
    releaseFirst({ stopReason: 'end_turn' });
    return finish(prompt);
  });
  const result = await new AntigravityCliAdapter().createCompletion(input({ steering: source }));
  expect(mockLeases).toHaveLength(1);
  expect(mockLeases[0].prompts).toHaveLength(2);
  expect(mockLeases[0].prompts[1]).toContain('change course');
  expect(mockLeases[0].prompts[1]).not.toContain('First attempt');
  expect(acknowledge).toHaveBeenCalledTimes(1);
  expect(requeue).not.toHaveBeenCalled();
  expect(result.transcript?.map(message => message.content)).toEqual(['First attempt', 'change course', 'Hello world']);
  expect(result.completion.usage?.total_tokens).toBe(110);
});

test('sound and video fail explicitly before opening a session', async () => {
  await expect(new AntigravityCliAdapter().createCompletion(input({
    messages: [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data: 'YQ==', format: 'wav' } }] }],
  }))).rejects.toThrow(/take text and pictures/);
  expect(mockLease).not.toHaveBeenCalled();
});

describe('pictures', () => {
  const picture = (url: string) => ({ type: 'image_url' as const, image_url: { url } });
  const png = (data: string) => `data:image/png;base64,${data}`;

  test('go to Antigravity in their order, without the text of their data', async () => {
    mockScript.mockImplementation(async prompt => finish(prompt));
    await new AntigravityCliAdapter().createCompletion(input({ messages: [
      { role: 'user', content: [{ type: 'text', text: 'What is on this one?' }, picture(png('Rmlyc3Q='))] },
      { role: 'assistant', content: 'A red square.' },
      { role: 'user', content: [{ type: 'text', text: 'And here?' }, picture('data:image/jpg;base64,U2Vjb25k'), picture('data:image/gif;base64,R0lG'), picture('https://example.com/cat.png')] },
    ] }));
    const [{ prompts, pictures }] = mockLeases;
    expect(pictures).toEqual([[
      { type: 'image', data: 'Rmlyc3Q=', mimeType: 'image/png' }, { type: 'image', data: 'U2Vjb25k', mimeType: 'image/jpeg' },
    ]]);
    expect(prompts[0]).toContain('What is on this one?');
    expect(prompts[0]).toContain('cannot read image/gif');
    expect(prompts[0]).toContain('[Picture at https://example.com/cat.png]');
    expect(prompts[0]).not.toMatch(/Rmlyc3Q=|U2Vjb25k|R0lG/);
  });

  test('the newest come first when one request has no room for all', async () => {
    mockScript.mockImplementation(async prompt => finish(prompt));
    const large = 'A'.repeat(10 * 1024 * 1024);
    await new AntigravityCliAdapter().createCompletion(input({ messages: ['b', 'c'].map(end => ({
      role: 'user' as const, content: [{ type: 'text' as const, text: 'Look' }, picture(png(large + end.repeat(4)))],
    })) }));
    const [{ prompts, pictures }] = mockLeases;
    expect(pictures[0]?.map(({ data }) => data.slice(-4))).toEqual(['cccc']);
    expect(prompts[0]).toContain('[1 picture not sent: too much for one request.');
  });

  test('an agy that takes none is asked with words that say so', async () => {
    mockLease.mockImplementationOnce(async (options: OpenAntigravitySessionOptions) => {
      const fake = fakeAntigravityLease(options, async prompt => finish(prompt), { takesPictures: false });
      mockLeases.push(fake);
      return fake.lease;
    });
    await new AntigravityCliAdapter().createCompletion(input({ messages: [{ role: 'user', content: [{ type: 'text', text: 'Look' }, picture(png('YQ=='))] }] }));
    expect(mockLeases[0].pictures).toEqual([[]]);
    expect(mockLeases[0].prompts[0]).toContain('[1 attached: pictures cannot be sent with this version of Antigravity.]');
  });

  test('files sent while an answer is running adapt PDFs into page pictures and note unsupported video', async () => {
    const pdf = await fs.readFile(path.join(process.cwd(), '__tests__', 'fixtures', 'chat-attachments', 'sample.pdf'));
    let notify: (() => void) | undefined;
    let taken = false;
    const steering: ModelSteering = {
      take: async () => {
        if (taken) return undefined;
        taken = true;
        return {
          messages: [{
            id: 'steer-files',
            role: 'user',
            timestamp: 2,
            content: buildApiContent({
              id: 'steer-files',
              role: 'user',
              timestamp: 2,
              content: 'Use this report and clip too.',
              attachments: [
                { id: 'f1', type: 'document', content: `data:application/pdf;base64,${pdf.toString('base64')}`, originalName: 'report.pdf', mimeType: 'application/pdf' },
                { id: 'f2', type: 'video', content: 'data:video/mp4;base64,AAAA', originalName: 'clip.mp4', mimeType: 'video/mp4' },
              ],
            }) as Extract<FlujoChatMessage, { role: 'user' }>['content'],
          }],
          acknowledge: async () => {},
          beforeSend: async () => {},
          requeue: () => {},
        };
      },
      subscribe: listener => { notify = listener; return () => {}; },
    };
    let releaseFirst!: (response: PromptResponse) => void;
    mockScript.mockImplementation(async prompt => {
      if (prompt.index === 0) {
        prompt.say('Starting...');
        notify!();
        return new Promise<PromptResponse>(resolve => { releaseFirst = resolve; });
      }
      releaseFirst({ stopReason: 'end_turn' });
      return finish(prompt);
    });
    await new AntigravityCliAdapter().createCompletion(input({ steering }));
    expect(mockLeases[0].prompts).toHaveLength(2);
    expect(mockLeases[0].prompts[1]).toContain('Tomatoes did well');
    expect(mockLeases[0].prompts[1]).toContain('[Attachment not sent: this model cannot read video.]');
    expect(mockLeases[0].pictures[1]).toHaveLength(2);
  });

  test('an Antigravity AI that sees no pictures (GPT-OSS) gets a note instead of picture data, also during steering', async () => {
    let notify: (() => void) | undefined;
    let taken = false;
    const steering: ModelSteering = {
      take: async () => {
        if (taken) return undefined;
        taken = true;
        return {
          messages: [{
            id: 'steer-oss-pic',
            role: 'user',
            timestamp: 2,
            content: [{ type: 'text', text: 'And this?' }, picture(png('U2Vjb25k'))],
          }],
          acknowledge: async () => {},
          beforeSend: async () => {},
          requeue: () => {},
        };
      },
      subscribe: listener => { notify = listener; return () => {}; },
    };
    let releaseFirst!: (response: PromptResponse) => void;
    mockScript.mockImplementation(async prompt => {
      if (prompt.index === 0) {
        prompt.say('Thinking...');
        notify!();
        return new Promise<PromptResponse>(resolve => { releaseFirst = resolve; });
      }
      releaseFirst({ stopReason: 'end_turn' });
      return finish(prompt);
    });
    const ossModel = { id: 'oss', name: 'gpt-oss-120b', ApiKey: '', provider: 'antigravity-cli' as const, adapter: 'antigravity-cli' as const };
    await new AntigravityCliAdapter().createCompletion(input({
      model: ossModel,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'First?' }, picture(png('Rmlyc3Q='))] }],
      steering,
    }));
    expect(mockLeases[0].pictures).toEqual([[], []]);
    expect(mockLeases[0].prompts[0]).toContain('[Attachment not sent: this model cannot read images.]');
    expect(mockLeases[0].prompts[1]).toContain('[Attachment not sent: this model cannot read images.]');
  });

  test('pictures from read_resource (local tools) and MCP apps reach the model as native image blocks without base64 in transcript, and keep media saved', async () => {
    const localExec = async () => ({
      content: [
        { type: 'text' as const, text: '{"uri":"flujo://run/1"}' },
        { type: 'image' as const, mimeType: 'image/png', data: 'cGl4ZWxz' },
      ],
    });
    mockCallTool.mockResolvedValueOnce({
      success: true,
      data: {
        content: [
          { type: 'text', text: 'screenshot taken' },
          { type: 'image', mimeType: 'image/jpg', data: 'c2hvdA==' },
          { type: 'image', mimeType: 'image/gif', data: 'R0lG' },
          { type: 'audio', mimeType: 'audio/wav', data: 'UklGRg==' },
        ],
      },
    });
    let local: Awaited<ReturnType<FakePrompt['callTool']>> | undefined;
    let app: Awaited<ReturnType<FakePrompt['callTool']>> | undefined;
    mockScript.mockImplementation(async prompt => {
      local = await prompt.callTool('read_resource');
      app = await prompt.callTool('server__snap');
      return finish(prompt);
    });
    const result = await new AntigravityCliAdapter().createCompletion(input({
      tools: [fnTool('read_resource'), fnTool('snap')],
      localToolExecutors: { read_resource: localExec },
      toolNameMap: { snap: { server: 'server', tool: 'snap' } },
    }));
    expect(local?.content).toEqual([
      { type: 'text', text: expect.stringContaining('{"uri":"flujo://run/1"}') },
      { type: 'image', mimeType: 'image/png', data: 'cGl4ZWxz' },
    ]);
    expect(JSON.stringify(local?.content.filter(item => item.type === 'text'))).not.toContain('cGl4ZWxz');
    expect(app?.content).toEqual([
      { type: 'text', text: 'screenshot taken' },
      { type: 'image', mimeType: 'image/jpeg', data: 'c2hvdA==' },
      { type: 'text', text: expect.stringContaining('cannot read image/gif') },
      { type: 'text', text: '[Attachment not sent: this model cannot read audio.]' },
    ]);
    const toolMessages = result.transcript!.filter(message => message.role === 'tool');
    expect(toolMessages).toHaveLength(2);
    expect(toolMessages[0].content).not.toContain('cGl4ZWxz');
    expect(toolMessages[0].media).toMatchObject([{ type: 'image', mimeType: 'image/png', data: 'cGl4ZWxz' }]);
    expect(toolMessages[1].content).not.toContain('c2hvdA==');
    expect(toolMessages[1].media).toMatchObject([
      { type: 'image', mimeType: 'image/jpg', data: 'c2hvdA==' },
      { type: 'image', mimeType: 'image/gif', data: 'R0lG' },
      { type: 'audio', mimeType: 'audio/wav', data: 'UklGRg==' },
    ]);
  });

  test('pictures in an app answer become a note for an Antigravity AI that sees no pictures (GPT-OSS)', async () => {
    mockCallTool.mockResolvedValueOnce({
      success: true,
      data: { content: [{ type: 'text', text: 'captured' }, { type: 'image', mimeType: 'image/png', data: 'c2hvdA==' }] },
    });
    let app: Awaited<ReturnType<FakePrompt['callTool']>> | undefined;
    mockScript.mockImplementation(async prompt => {
      app = await prompt.callTool('server__snap');
      return finish(prompt);
    });
    const ossModel = { id: 'oss', name: 'gpt-oss-120b', ApiKey: '', provider: 'antigravity-cli' as const, adapter: 'antigravity-cli' as const };
    const result = await new AntigravityCliAdapter().createCompletion(input({
      model: ossModel,
      tools: [fnTool('snap')],
      toolNameMap: { snap: { server: 'server', tool: 'snap' } },
    }));
    expect(app?.content).toEqual([
      { type: 'text', text: 'captured' },
      { type: 'text', text: '[Attachment not sent: this model cannot read images.]' },
    ]);
    const toolMsg = result.transcript!.find(message => message.role === 'tool')!;
    expect(toolMsg.media).toMatchObject([{ type: 'image', mimeType: 'image/png', data: 'c2hvdA==' }]);
  });
});

test('saves each message at the time Antigravity produced it, still in order (#1758)', async () => {
  const realNow = Date.now.bind(Date);
  let skipped = 0;
  const clock = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + skipped);
  try {
    const executor = jest.fn(async () => { skipped += 180_000; return 'tool output'; });
    mockScript.mockImplementationOnce(async prompt => { await prompt.callTool('local'); return finish(prompt); });
    const result = await new AntigravityCliAdapter().createCompletion(input({
      tools: [fnTool('local')], localToolExecutors: { local: executor } }));
    const transcript = result.transcript!;
    const times = transcript.map(message => message.timestamp!);
    const call = transcript.find(message => message.tool_calls?.length)!;
    const answer = transcript.find(message => message.role === 'tool')!;
    expect(answer.timestamp! - call.timestamp!).toBeGreaterThanOrEqual(180_000);
    times.slice(1).forEach((time, index) => expect(time).toBeGreaterThan(times[index]));
  } finally { clock.mockRestore(); }
});

describe('the computer\'s Google sign-in (#1478)', () => {
  const held = () => {
    let finishRun!: () => void;
    const done = new Promise<void>(resolve => { finishRun = resolve; });
    let started!: () => void;
    const running = new Promise<void>(resolve => { started = resolve; });
    const run = withAntigravitySignInRun({}, async () => { started(); await done; });
    return { run, running, finish: finishRun };
  };
  const fillPlaces = async (count = ANTIGRAVITY_SIGN_IN_PARALLEL_RUNS) => {
    const places = Array.from({ length: count }, held);
    await Promise.all(places.map(place => place.running));
    return places;
  };
  const freeAll = async (places: Array<ReturnType<typeof held>>) => {
    for (const place of places) place.finish();
    await Promise.all(places.map(place => place.run));
  };
  /** The turn checks who may use the sign-in (a file read) before it joins the queue. */
  const queued = async () => { while (!antigravitySignInRunCount().waiting) await new Promise(resolve => setImmediate(resolve)); };
  const suspension = 'PERMISSION_DENIED (code 403): This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.';
  beforeEach(() => _resetAntigravitySignInForTests());

  test('an outside app never gets a turn on the sign-in; with an API key it does, without taking a place', async () => {
    await expect(new AntigravityCliAdapter().createCompletion(input({ caller: 'outside-app' })))
      .rejects.toMatchObject({ code: 'antigravity_sign_in_not_for_outside_apps', status: 403 });
    expect(mockLease).not.toHaveBeenCalled();
    const places: number[] = [];
    mockScript.mockImplementation(async prompt => { places.push(antigravitySignInRunCount().running); return finish(prompt); });
    await new AntigravityCliAdapter().createCompletion(input({ caller: 'outside-app', apiKey: 'gemini-key' }));
    await new AntigravityCliAdapter().createCompletion(input());
    expect(places).toEqual([0, 1]);
    expect(mockLease.mock.calls[0][0].profile.id).toMatch(/^key-[a-f0-9]{24}$/);
    expect(mockLease.mock.calls[1][0].profile.id).toBe('account');
  });

  test('a turn waits in order for a free run, says so, and keeps its one place through steering', async () => {
    const others = await fillPlaces();
    const status = jest.fn();
    let notify: (() => void) | undefined;
    let taken = false;
    const steering: ModelSteering = {
      take: async () => { if (taken) return undefined; taken = true; return { messages: [{ id: 'steer', role: 'user', content: 'change course', timestamp: 1 }], acknowledge: async () => {}, beforeSend: async () => {}, requeue: () => {} }; },
      subscribe: listener => { notify = listener; return () => {}; },
    };
    const places: number[] = [];
    let releaseFirst!: (response: PromptResponse) => void;
    mockScript.mockImplementation(async prompt => {
      places.push(antigravitySignInRunCount().running);
      if (prompt.index === 0) { notify!(); return new Promise<PromptResponse>(resolve => { releaseFirst = resolve; }); }
      releaseFirst({ stopReason: 'end_turn' });
      return finish(prompt);
    });
    const turn = new AntigravityCliAdapter().createCompletion(input({ steering, onSessionEvent: status }));
    await queued();
    expect(status.mock.calls).toEqual([[{ kind: 'antigravity_run_wait', state: 'waiting' }]]);
    expect(mockLease).not.toHaveBeenCalled();
    expect(antigravitySignInRunCount()).toEqual({ running: 4, waiting: 1 });
    others[0].finish();
    const result = await turn;
    expect(status.mock.calls[1]).toEqual([{ kind: 'antigravity_run_wait', state: 'started' }]);
    expect(places).toEqual([4, 4]);
    expect(result.completion.choices[0].message.content).toBe('Hello world');
    expect(antigravitySignInRunCount()).toEqual({ running: 3, waiting: 0 });
    await freeAll(others);
  });

  test.each([
    ['agy stops', async (_controller: AbortController) => { mockLease.mockRejectedValueOnce(Object.assign(new Error('The Antigravity CLI stopped unexpectedly.'), { code: 'agy_stopped' })); }],
    ['agy returns no answer', async (_controller: AbortController) => { mockScript.mockImplementationOnce(async () => endTurn()); }],
    ['the person presses Stop', async (controller: AbortController) => {
      mockScript.mockImplementationOnce(async prompt => { controller.abort(); return untilCancelled(prompt); });
    }],
  ])('frees its place when %s', async (_ending, arrange) => {
    const controller = new AbortController();
    await arrange(controller);
    await expect(new AntigravityCliAdapter().createCompletion(input({ signal: controller.signal }))).rejects.toBeDefined();
    expect(antigravitySignInRunCount()).toEqual({ running: 0, waiting: 0 });
  });

  test('Stop while a turn waits ends the wait before anything starts', async () => {
    const others = await fillPlaces();
    const controller = new AbortController();
    const turn = new AntigravityCliAdapter().createCompletion(input({ signal: controller.signal }));
    await queued();
    controller.abort();
    await expect(turn).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockLease).not.toHaveBeenCalled();
    expect(antigravitySignInRunCount()).toEqual({ running: 4, waiting: 0 });
    await freeAll(others);
  });

  test('a turn started by a running turn\'s tool call (a sub-flow) never waits for its parent\'s place', async () => {
    const others = await fillPlaces(ANTIGRAVITY_SIGN_IN_PARALLEL_RUNS - 1);
    const status = jest.fn();
    const subflow = jest.fn(async () => (await new AntigravityCliAdapter().createCompletion(input({ onSessionEvent: status }))).completion.choices[0].message.content);
    mockScript.mockImplementationOnce(async prompt => { await prompt.callTool('call_subflow_research'); return finish(prompt); });
    await new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('call_subflow_research')], localToolExecutors: { call_subflow_research: subflow } }));
    expect(subflow).toHaveBeenCalledTimes(1);
    await expect(subflow.mock.results[0].value).resolves.toBe('Hello world');
    expect(status).not.toHaveBeenCalled();
    await freeAll(others);
    expect(antigravitySignInRunCount()).toEqual({ running: 0, waiting: 0 });
  });

  test('after Google suspends the sign-in, turns fail before agy is asked until a Test model works', async () => {
    antigravitySuspension(suspension, true);
    await expect(new AntigravityCliAdapter().createCompletion(input())).rejects.toMatchObject({ code: 'antigravity_sign_in_suspended',
      message: expect.stringContaining('Google says: "This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product."') });
    expect(mockLease).not.toHaveBeenCalled();
    await expect(new AntigravityCliAdapter().createCompletion(input({ apiKey: 'gemini-key' }))).resolves.toBeDefined();
    await expect(runAntigravityRecheck(() => new AntigravityCliAdapter().createCompletion(input()))).resolves.toBeDefined();
    await expect(new AntigravityCliAdapter().createCompletion(input())).resolves.toBeDefined();
  });

  test('agy\'s own suspension notice in an account turn stops later turns', async () => {
    mockScript.mockImplementationOnce(async prompt => {
      prompt.say('\n⚠ agent executor error: generating and executing: Error 403, Message: This service has been disabled in this account for violation of Terms of Service, Status: PERMISSION_DENIED, Details: [map[reason:TOS_VIOLATION]]\n');
      return endTurn();
    });
    await expect(new AntigravityCliAdapter().createCompletion(input())).rejects.toMatchObject({ code: 'antigravity_sign_in_suspended' });
    await expect(new AntigravityCliAdapter().createCompletion(input())).rejects.toMatchObject({ code: 'antigravity_sign_in_suspended' });
    expect(mockLease).toHaveBeenCalledTimes(1);
  });
});

describe('tools of whoever asked (#1975)', () => {
  beforeEach(() => _resetAntigravitySignInForTests());

  test('an offered tool with no way to run refuses before agy starts', async () => {
    await expect(new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('lookup')] })))
      .rejects.toThrow('The tool "lookup" was offered without a way to run it.');
    expect(mockLeases).toHaveLength(0);
  });

  test('a call of the caller\'s tool goes to the relay, skips FLUJO\'s approval card and continues the same turn', async () => {
    const relay = { call: jest.fn(async () => ({ content: [{ type: 'text' as const, text: 'sunny' }] })) };
    const approval = jest.fn(async () => ({ approved: true }));
    mockScript.mockImplementationOnce(async prompt => {
      expect(await prompt.callTool('lookup', { city: 'Graz' })).toMatchObject({ content: [{ type: 'text', text: 'sunny' }] });
      return finish(prompt);
    });
    const result = await new AntigravityCliAdapter().createCompletion(input({
      tools: [fnTool('lookup')], clientToolRelay: relay, requestToolApproval: approval,
    }));
    expect(mockLease.mock.calls[0][0].tools.map(tool => tool.name)).toEqual(['lookup']);
    expect(relay.call).toHaveBeenCalledWith(
      { name: 'lookup', arguments: '{"city":"Graz"}', providerCallId: expect.stringMatching(/^call_/) }, expect.any(AbortSignal));
    expect(approval).not.toHaveBeenCalled();
    expect(result.transcript?.filter(message => message.role === 'tool').map(message => message.content)).toEqual(['sunny']);
    expect(result.completion.choices[0].message.content).toBe('Hello world');
  });
});
