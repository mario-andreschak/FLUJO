import type { CompletionInput, ModelSteering, SdkRequestSnapshot } from '@/backend/services/model/adapters/types';
import type { BridgeTool } from '@/backend/services/model/adapters/codexToolBridge';
import { AntigravityCliEventDecoder, type AntigravityCliEvent } from '@/backend/services/model/adapters/antigravityCliEvents';
import { FlowExecutionAuthorityError } from '@/backend/execution/flow/executionAuthority';
import { ExecutionExtensionError, registerExecutionExtension } from '@/backend/execution/extensions';
import { fixtureAdapter, mintFixture } from '../executionExtensions/fixtureAdapter';

const mockRun = jest.fn();
jest.mock('@/backend/services/model/adapters/antigravityCliProcess', () => ({
  ...jest.requireActual('@/backend/services/model/adapters/antigravityCliProcess'),
  runAntigravityCli: (...args: unknown[]) => mockRun(...args),
  antigravityCliAbortError: () => Object.assign(new Error('cancelled'), { name: 'AbortError' }),
}));
const mockCleanup = jest.fn(async () => {});
const mockPrepare = jest.fn(async (_options: unknown) => ({ home: 'private', workingDirectory: 'neutral', env: {}, cleanup: mockCleanup }));
jest.mock('@/backend/services/model/adapters/antigravityCliRuntime', () => ({ ANTIGRAVITY_CLI_TIMEOUT_MS: 300000, prepareAntigravityCliRuntime: (options: unknown) => mockPrepare(options) }));
const mockClose = jest.fn(async () => {});
let mockTools: BridgeTool[] = [];
jest.mock('@/backend/services/model/adapters/codexToolBridge', () => ({
  startCodexToolBridge: jest.fn(async (tools: BridgeTool[]) => { mockTools = tools; return { url: 'http://127.0.0.1/mcp/private', close: mockClose }; }),
}));
const mockCallTool = jest.fn();
jest.mock('@/backend/services/mcp', () => ({ mcpService: { callTool: (...args: unknown[]) => mockCallTool(...args) } }));
jest.mock('@/backend/mcpApps/toolUi', () => ({ resolveInvokedToolUiLink: async () => undefined, toolCancellationReason: () => undefined }));
jest.mock('@/backend/services/runResources', () => ({ getRunResourceSettings: async () => ({}) }));
const mockBound = jest.fn(async ({ content }: { content: string }) => ({ spilled: false, content }));
jest.mock('@/backend/services/runResources/boundToolResult', () => ({ boundToolResult: (...args: unknown[]) => mockBound(...args as [{ content: string }]) }));
jest.mock('@/backend/services/statistics', () => ({ classifyStatisticsError: () => 'tool', createStatisticsEvent: (event: unknown) => event, recordStatisticsEvent: () => {} }));

import { AntigravityCliAdapter } from '@/backend/services/model/adapters/antigravityCliAdapter';
import {
  ANTIGRAVITY_SIGN_IN_PARALLEL_RUNS, antigravitySignInRunCount, antigravitySuspension, runAntigravityRecheck,
  withAntigravitySignInRun, _resetAntigravitySignInForTests,
} from '@/backend/services/model/adapters/antigravitySignIn';
type RunOptions = { onEvent(event: AntigravityCliEvent): void; onStarted(): Promise<void>; signal: AbortSignal; prompt: string };
const fnTool = (name: string) => ({ type: 'function' as const, function: { name, parameters: { type: 'object', properties: {} } } });
const input = (overrides: Partial<CompletionInput> = {}): CompletionInput => ({
  model: { id: 'antigravity', name: 'default', ApiKey: '', provider: 'antigravity-cli', adapter: 'antigravity-cli' },
  apiKey: '', messages: [{ role: 'user', content: 'hello' }], ...overrides,
});
let mockSession = 0;
const sessions = new WeakMap<RunOptions, string>();
const start = async (options: RunOptions) => {
  await options.onStarted();
  const id = 'session_' + ++mockSession; sessions.set(options, id);
  options.onEvent({ event: 'init', conversation_id: id, init: { cwd: 'neutral', tools: [], permission_mode: 'request-review', agent: 'flujo' } });
};
const text = (options: RunOptions, content: string) => options.onEvent({ event: 'step_update', step_update: { conversation_id: sessions.get(options)!, step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: content } });
const finish = (options: RunOptions) => {
  text(options, 'Hello'); text(options, ' world');
  options.onEvent({ event: 'result', result: { conversation_id: sessions.get(options)!, status: 'SUCCESS', response: 'Hello world', usage: { input_tokens: 20, output_tokens: 10, thinking_tokens: 4, cache_read_tokens: 80, total_tokens: 30 } } });
};

test('missing native usage remains unavailable while retaining the received counters', async () => {
  mockRun.mockImplementationOnce(async (options: RunOptions) => {
    await start(options); text(options, 'Complete');
    options.onEvent({ event: 'result', result: { conversation_id: sessions.get(options)!, status: 'SUCCESS', response: 'Complete' } });
  });
  const result = await new AntigravityCliAdapter().createCompletion(input());
  expect(result.completion.usage).toBeUndefined();
  expect(result.completion).toMatchObject({ flujo_antigravity_usage: { reported: [{}], complete: false } });
});

test('Stop during pending approval returns without a late executor effect', async () => {
  const controller = new AbortController();
  let entered!: () => void, approve!: (value: boolean) => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const approval = jest.fn(() => { entered(); return new Promise<boolean>(resolve => { approve = resolve; }); });
  const executor = jest.fn(async () => 'late');
  mockRun.mockImplementationOnce(async (options: RunOptions) => {
    await start(options);
    void mockTools[0].handler({}).catch(() => {});
    await new Promise<void>((_resolve, reject) => options.signal.addEventListener('abort', () => reject(Object.assign(new Error('stopped'), { name: 'AbortError' })), { once: true }));
  });
  const run = new AntigravityCliAdapter().createCompletion(input({ signal: controller.signal,
    tools: [fnTool('local')], localToolExecutors: { local: executor }, requestToolApproval: approval }));
  await ready; controller.abort();
  await expect(run).rejects.toMatchObject({ name: 'AbortError' });
  approve(true); await Promise.resolve();
  expect(executor).not.toHaveBeenCalled();
});

test('Stop reaches the local executor signal and fences its late result', async () => {
  const controller = new AbortController();
  let entered!: () => void, release!: (value: string) => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const executor = jest.fn((_args: Record<string, unknown>, context?: { signal: AbortSignal }) => {
    expect(context?.signal).toBeInstanceOf(AbortSignal); entered();
    return new Promise<string>(resolve => { release = resolve; });
  });
  const transcript = jest.fn();
  mockRun.mockImplementationOnce(async (options: RunOptions) => {
    await start(options); void mockTools[0].handler({}).catch(() => {});
    await new Promise<void>((_resolve, reject) => options.signal.addEventListener('abort', () => reject(Object.assign(new Error('stopped'), { name: 'AbortError' })), { once: true }));
  });
  const run = new AntigravityCliAdapter().createCompletion(input({ signal: controller.signal,
    tools: [fnTool('local')], localToolExecutors: { local: executor }, onTranscriptMessage: transcript }));
  await ready; controller.abort(); await expect(run).rejects.toMatchObject({ name: 'AbortError' });
  expect(executor.mock.calls[0][1]?.signal.aborted).toBe(true);
  const count = transcript.mock.calls.length; release('late'); await Promise.resolve();
  expect(transcript).toHaveBeenCalledTimes(count);
});

test('native EOF cancels a delayed dispatch fence before it can invoke MCP', async () => {
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const fence = jest.fn(() => { entered(); return new Promise<void>(resolve => { release = resolve; }); });
  mockRun.mockImplementationOnce(async (options: RunOptions) => {
    await start(options); void mockTools[0].handler({}).catch(() => {});
    await ready; finish(options);
  });
  await expect(new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('bound')],
    toolNameMap: { bound: { server: 'server', tool: 'read' } }, beforeToolDispatch: fence }))).rejects.toThrow('ended before pending FLUJO tools completed');
  release(); await Promise.resolve();
  expect(mockCallTool).not.toHaveBeenCalled();
});

test('Stop during paced tool arguments records one matched cancelled pair and fences late deltas', async () => {
  const controller = new AbortController();
  const transcript = jest.fn();
  let deltas = 0;
  mockRun.mockImplementationOnce(async (options: RunOptions) => {
    await start(options); void mockTools[0].handler({ text: 'x'.repeat(4000) }).catch(() => {});
    await new Promise<void>((_resolve, reject) => {
      if (options.signal.aborted) reject(Object.assign(new Error('stopped'), { name: 'AbortError' }));
      else options.signal.addEventListener('abort', () => reject(Object.assign(new Error('stopped'), { name: 'AbortError' })), { once: true });
    });
  });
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
  await new Promise<void>(resolve => setTimeout(resolve, 250));
  expect(deltas).toBe(deltaCount); expect(transcript).toHaveBeenCalledTimes(messageCount);
  expect(executor).not.toHaveBeenCalled();
});

test('Stop cancels an uncooperative MCP wait and rejects its late successful transcript result', async () => {
  const controller = new AbortController();
  let entered!: () => void, release!: (value: unknown) => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  mockCallTool.mockImplementationOnce(() => { entered(); return new Promise(resolve => { release = resolve; }); });
  const transcript = jest.fn();
  mockRun.mockImplementationOnce(async (options: RunOptions) => {
    await start(options); void mockTools[0].handler({}).catch(() => {});
    await new Promise<void>((_resolve, reject) => options.signal.addEventListener('abort', () => reject(Object.assign(new Error('stopped'), { name: 'AbortError' })), { once: true }));
  });
  const run = new AntigravityCliAdapter().createCompletion(input({ signal: controller.signal,
    tools: [fnTool('bound')], toolNameMap: { bound: { server: 'server', tool: 'read' } }, onTranscriptMessage: transcript }));
  await ready; controller.abort(); await expect(run).rejects.toMatchObject({ name: 'AbortError' });
  expect(mockCallTool.mock.calls[0][6].aborted).toBe(true);
  const count = transcript.mock.calls.length;
  release({ success: true, data: { content: [{ type: 'text', text: 'late-success' }] } });
  await Promise.resolve(); await Promise.resolve();
  expect(transcript).toHaveBeenCalledTimes(count);
});

beforeEach(() => {
  jest.clearAllMocks();
  mockTools = [];
  mockRun.mockReset().mockImplementation(async (options: RunOptions) => { await start(options); finish(options); });
  mockCallTool.mockReset().mockResolvedValue({ success: true, data: { content: [{ type: 'text', text: 'tool output' }] } });
  mockBound.mockReset().mockImplementation(async ({ content }: { content: string }) => ({ spilled: false, content }));
});

test.each(['', 'configured-key'])('rejects direct trusted execution before CLI or tool setup with key %s', async apiKey => {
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
    expect(mockPrepare).not.toHaveBeenCalled();
    expect(mockRun).not.toHaveBeenCalled();
    expect(mockTools).toEqual([]);
    expect(mockCallTool).not.toHaveBeenCalled();
    expect(executor).not.toHaveBeenCalled();
    expect(observed).not.toHaveBeenCalled();
  } finally { restore(); }
});

test('streams stable invocation-unique IDs, records once, archives exact stdin and maps usage', async () => {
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
  expect(first.completion.usage).toMatchObject({ prompt_tokens: 100, completion_tokens: 10, total_tokens: 110, prompt_tokens_details: { cached_tokens: 80 } });
  expect((observed.mock.calls[0][0].request as { prompt: string }).prompt).toContain('<system_instructions>\nsystem');
  expect(finalized).toHaveBeenCalledWith({ dispatchId: 'dispatch', outcome: 'completed' });
  expect(mockCleanup).toHaveBeenCalledTimes(2);
});

test('approved bound MCP tools apply hidden presets, fences, timeout and owner/progress context', async () => {
  const before = jest.fn(async () => {});
  const after = jest.fn(async () => {});
  const authorize = jest.fn(async () => {});
  const approve = jest.fn(async () => true);
  const progress = jest.fn();
  mockRun.mockImplementation(async (options: RunOptions) => {
    await start(options);
    options.onEvent({ event: 'step_update', step_update: { conversation_id: sessions.get(options)!, step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'call_mcp_tool', tool_info: { parameters: { ServerName: 'flujo', ToolName: 'server__read', Arguments: { root: 'attempt' } } } } });
    await mockTools[0].handler({ root: 'attempt' });
    finish(options);
  });
  const result = await new AntigravityCliAdapter().createCompletion(input({
    tools: [fnTool('hashed'), fnTool('unknown')],
    toolNameMap: { hashed: { server: 'server', tool: 'read', timeout: 9, nodeId: 'tool-node', presetArgs: { root: 'trusted' } } },
    beforeToolDispatch: before, afterToolDispatch: after, authorizePersonaCoreMcp: authorize,
    requestToolApproval: approve, onToolProgress: progress, runId: 'run', conversationId: 'conversation', nodeId: 'node',
  }));
  expect(mockTools.map(tool => tool.name)).toEqual(['server__read']);
  expect(mockCallTool).toHaveBeenCalledWith('server', 'read', { root: 'trusted' }, 9, expect.any(Function), 'tool-node', expect.any(AbortSignal), 'model', 'run:run', { conversationId: 'conversation' });
  expect(before).toHaveBeenCalledTimes(1);
  expect(after).toHaveBeenCalledTimes(1);
  expect(authorize).toHaveBeenCalledWith('server', 'tool-node');
  expect(result.transcript?.map(message => message.role)).toEqual(['assistant', 'tool', 'assistant']);
  expect(result.transcript![0].tool_calls![0].id).not.toBe('foreign-cli-id');
  const toolResult = result.transcript![1];
  expect(toolResult.role === 'tool' && toolResult.tool_call_id).toBe(result.transcript![0].tool_calls![0].id);
  expect(mockClose).toHaveBeenCalledTimes(1);
});

test('denied approval has no tool side effect and closes the pending tool card', async () => {
  const executor = jest.fn();
  mockRun.mockImplementation(async (options: RunOptions) => {
    await start(options);
    expect(await mockTools[0].handler({})).toMatchObject({ isError: true });
    finish(options);
  });
  const result = await new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('local')], localToolExecutors: { local: executor }, requestToolApproval: async () => false }));
  expect(executor).not.toHaveBeenCalled();
  expect(result.transcript![1]).toMatchObject({ role: 'tool', content: 'tool denied' });
});

test.each(['nonce', 42, false, null, ['nonce', 42]].map(value => [value]))('normalizes local JSON result %j for Gemini MCP without changing transcript', async value => {
  mockRun.mockImplementation(async (options: RunOptions) => {
    await start(options);
    expect(await mockTools[0].handler({})).toMatchObject({
      content: [{ type: 'text', text: JSON.stringify(value) }],
      structuredContent: { result: value },
    });
    finish(options);
  });
  const result = await new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('local')], localToolExecutors: { local: async () => value } }));
  expect(result.transcript![1]).toMatchObject({ role: 'tool', content: JSON.stringify(value) });
});

test('MCP JSON primitive normalization preserves media and existing structured records', async () => {
  const image = { type: 'image' as const, data: 'aGVsbG8=', mimeType: 'image/png' };
  const content = [{ type: 'text' as const, text: 'null' }, image];
  const structuredContent = { receipt: 'existing' };
  mockCallTool.mockResolvedValueOnce({ success: true, data: { content } });
  mockCallTool.mockResolvedValueOnce({ success: true, data: { content, structuredContent } });
  mockRun.mockImplementation(async (options: RunOptions) => {
    await start(options);
    const normalized = await mockTools[0].handler({});
    expect(normalized.content).toBe(content);
    expect(normalized.structuredContent).toEqual({ result: null });
    const existing = await mockTools[0].handler({});
    expect(existing.content).toBe(content);
    expect(existing.structuredContent).toBe(structuredContent);
    finish(options);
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
  mockRun.mockImplementation(async (options: RunOptions) => {
    await start(options);
    const result = await mockTools[0].handler({});
    expect(result.content).toEqual([image, { type: 'text', text: 'flujo://run/resource' }]);
    expect(result).not.toHaveProperty('structuredContent');
    finish(options);
  });
  const result = await new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('bound')], toolNameMap: { bound: { server: 'server', tool: 'read' } }, conversationId: 'conversation', onToolProgress: progress }));
  expect(progress).toHaveBeenCalledWith(expect.objectContaining({ name: 'server__read', progress: 1, total: 2 }));
  expect(result.transcript![1].content).toBe('flujo://run/resource');
});

test('MCP exposure avoids collisions with caller-defined virtual names', async () => {
  await new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('server__read'), fnTool('bound')], localToolExecutors: { server__read: async () => 'local' }, toolNameMap: { bound: { server: 'server', tool: 'read' } } }));
  expect(mockTools.map(tool => tool.name)).toEqual(['server__read', 'server__read_2']);
});

test('lost authority in a tool handler aborts the model run and escapes the bridge error conversion', async () => {
  const error = new FlowExecutionAuthorityError('authority lost');
  mockRun.mockImplementation(async (options: RunOptions) => {
    await start(options);
    await expect(mockTools[0].handler({})).rejects.toBe(error);
    expect(options.signal.aborted).toBe(true);
    finish(options);
  });
  await expect(new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('local')], localToolExecutors: { local: async () => 'no' }, beforeToolDispatch: async () => { throw error; } }))).rejects.toBe(error);
  expect(mockCleanup).toHaveBeenCalledTimes(1);
  expect(mockClose).toHaveBeenCalledTimes(1);
});

test('plain handoff preserves terminal answer and usage while closing later tool dispatch', async () => {
  const executor = jest.fn();
  const delta = jest.fn();
  mockRun.mockImplementation(async (options: RunOptions) => {
    await start(options);
    await mockTools[0].handler({ task: 'route' });
    expect(options.signal.aborted).toBe(false);
    expect(await mockTools[1].handler({})).toMatchObject({ isError: true,
      content: [{ type: 'text', text: expect.stringContaining('turn has ended') }] });
    text(options, 'Final receipt');
    options.onEvent({ event: 'result', result: { conversation_id: sessions.get(options)!, status: 'SUCCESS', response: 'Final receipt',
      usage: { input_tokens: 20, cache_read_tokens: 5, output_tokens: 7, thinking_tokens: 2 } } });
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
  expect(mockCleanup).toHaveBeenCalledTimes(1);
});

test('plain handoff finalization still aborts immediately on external cancellation', async () => {
  const controller = new AbortController();
  const delta = jest.fn();
  mockRun.mockImplementation(async (options: RunOptions) => {
    await start(options);
    await mockTools[0].handler({});
    expect(options.signal.aborted).toBe(false);
    controller.abort();
    expect(options.signal.aborted).toBe(true);
    throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
  });
  await expect(new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('handoff_to_next')],
    signal: controller.signal, onModelDelta: delta }))).rejects.toMatchObject({ name: 'AbortError' });
  expect(delta).not.toHaveBeenCalled();
  expect(mockCleanup).toHaveBeenCalledTimes(1);
  expect(mockClose).toHaveBeenCalledTimes(1);
});

test('plain handoff with a lost execution fence cannot enter finalization', async () => {
  const error = new FlowExecutionAuthorityError('lease replaced');
  const delta = jest.fn();
  mockRun.mockImplementation(async (options: RunOptions) => {
    await start(options);
    await expect(mockTools[0].handler({})).rejects.toBe(error);
    expect(options.signal.aborted).toBe(true);
  });
  await expect(new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('handoff_to_next')],
    beforeToolDispatch: async () => { throw error; }, onModelDelta: delta }))).rejects.toBe(error);
  expect(delta).not.toHaveBeenCalled();
  expect(mockCleanup).toHaveBeenCalledTimes(1);
  expect(mockClose).toHaveBeenCalledTimes(1);
});

test.each(['missing', 'error', 'identity', 'deadline'])('plain handoff finalization rejects %s native completion', async mode => {
  mockRun.mockImplementation(async (options: RunOptions) => {
    await start(options);
    await mockTools[0].handler({});
    if (mode === 'deadline') throw new Error('execution deadline exceeded');
    if (mode !== 'missing') options.onEvent({ event: 'result', result: {
      conversation_id: mode === 'identity' ? 'unexpected' : sessions.get(options)!,
      status: mode === 'error' ? 'ERROR' : 'SUCCESS', response: '',
    } });
  });
  await expect(new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('handoff_to_next')] })))
    .rejects.toThrow(mode === 'deadline' ? /deadline/ : mode === 'identity' ? /identity/ : /failed to complete/);
  expect(mockCleanup).toHaveBeenCalledTimes(1);
  expect(mockClose).toHaveBeenCalledTimes(1);
});

test('plain handoff finalization honors an explicit caller stop before terminal text', async () => {
  let ended = false;
  const delta = jest.fn();
  mockRun.mockImplementation(async (options: RunOptions) => {
    await start(options);
    await mockTools[0].handler({});
    expect(options.signal.aborted).toBe(false);
    ended = true;
    text(options, 'Suppressed terminal text');
    expect(options.signal.aborted).toBe(true);
    throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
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
  mockRun.mockImplementation(async (options: RunOptions) => {
    await start(options);
    await mockTools[0].handler({ task: 'one' });
    await mockTools[0].handler({ task: 'two' });
    expect(options.signal.aborted).toBe(false);
    text(options, 'Post-spawn narration');
    expect(options.signal.aborted).toBe(true);
    throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
  });
  const result = await new AntigravityCliAdapter().createCompletion(input({ tools: [tool], onModelDelta: delta }));
  expect(result.completion.choices[0].message.tool_calls).toHaveLength(2);
  expect(result.completion.choices[0].message.content).toBeNull();
  expect(delta).not.toHaveBeenCalled();
});

test('external cancellation stops the active child and always cleans resources', async () => {
  const controller = new AbortController();
  mockRun.mockImplementation(async (options: RunOptions) => {
    await start(options);
    const cancelled = new Promise<void>((_, reject) => options.signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { name: 'AbortError' })), { once: true }));
    controller.abort();
    return cancelled;
  });
  await expect(new AntigravityCliAdapter().createCompletion(input({ signal: controller.signal }))).rejects.toMatchObject({ name: 'AbortError' });
  expect(mockCleanup).toHaveBeenCalledTimes(1);
});

test.each(['missing', 'error'])('rejects %s final result instead of returning successful empty output', async mode => {
  mockRun.mockImplementation(async (options: RunOptions) => {
    await start(options);
    if (mode === 'error') options.onEvent({ event: 'result', result: { conversation_id: sessions.get(options)!, status: 'ERROR', response: '' } });
  });
  await expect(new AntigravityCliAdapter().createCompletion(input())).rejects.toThrow(/failed to complete/);
  expect(mockCleanup).toHaveBeenCalledTimes(1);
});

test.each(['', ' \n\t'])('rejects native SUCCESS with only %j text and no useful dispatch', async response => {
  mockRun.mockImplementation(async (options: RunOptions) => {
    await start(options);
    options.onEvent({ event: 'result', result: { conversation_id: sessions.get(options)!, status: 'SUCCESS', response, usage: {} } });
  });
  await expect(new AntigravityCliAdapter().createCompletion(input())).rejects.toThrow(/no assistant output or tool dispatch/);
  expect(mockCleanup).toHaveBeenCalledTimes(1);
});

test('native SUCCESS can preserve a legitimate tool-only transcript', async () => {
  const executor = jest.fn(async () => 'tool receipt');
  mockRun.mockImplementation(async (options: RunOptions) => {
    await start(options);
    await mockTools[0].handler({});
    options.onEvent({ event: 'result', result: { conversation_id: sessions.get(options)!, status: 'SUCCESS', response: '', usage: {} } });
  });
  const result = await new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('local')], localToolExecutors: { local: executor } }));
  expect(result.transcript?.map(message => message.role)).toEqual(['assistant', 'tool']);
  expect(executor).toHaveBeenCalledTimes(1);
  expect(result.completion.choices[0].message.content).toBeNull();
});

test('native SUCCESS can preserve an intentional handoff-only route', async () => {
  mockRun.mockImplementation(async (options: RunOptions) => {
    await start(options);
    await mockTools[0].handler({});
    options.onEvent({ event: 'result', result: { conversation_id: sessions.get(options)!, status: 'SUCCESS', response: '', usage: {} } });
  });
  const result = await new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('handoff_to_next')] }));
  expect(result.completion.choices[0].finish_reason).toBe('tool_calls');
  expect(result.completion.choices[0].message.tool_calls![0]).toMatchObject({ type: 'function', function: { name: 'handoff_to_next' } });
  expect(result.completion.choices[0].message.content).toBeNull();
});

test('tool dispatch budget ends the run before another executor side effect', async () => {
  const executor = jest.fn(async () => 'receipt');
  mockRun.mockImplementation(async (options: RunOptions) => {
    await start(options);
    await mockTools[0].handler({});
    await expect(mockTools[0].handler({})).rejects.toThrow(/dispatch budget/);
    expect(options.signal.aborted).toBe(true);
  });
  await expect(new AntigravityCliAdapter().createCompletion(input({ maxTurns: 1, tools: [fnTool('local')], localToolExecutors: { local: executor } }))).rejects.toThrow(/dispatch budget/);
  expect(executor).toHaveBeenCalledTimes(1); expect(mockCleanup).toHaveBeenCalledTimes(1);
});

test('native or foreign MCP steps cannot silently complete as successful provider calls', async () => {
  mockRun.mockImplementation(async (options: RunOptions) => {
    await start(options);
    options.onEvent({ event: 'step_update', step_update: { conversation_id: sessions.get(options)!, step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'view_file' } });
  });
  await expect(new AntigravityCliAdapter().createCompletion(input())).rejects.toThrow(/unbound native tool/);
  expect(mockCleanup).toHaveBeenCalledTimes(1);
});

// Native stream lines recorded from the official CLI (#1416). Only the init
// event's working directory and tool list are shortened.
const recordedLines = (conversation: string, steps: string[]): string[] => [
  `{"event":"init","conversation_id":"${conversation}","init":{"model":"gemini-3.1-pro-high","cwd":"/tmp/invocation/workspace","agent":"flujo","tools":["call_mcp_tool","invoke_subagent","list_resources","manage_task","read_resource","view_file"],"permission_mode":"request-review"}}`,
  ...steps,
];
const replay = (options: RunOptions) => {
  const decoder = new AntigravityCliEventDecoder(options.onEvent);
  return (lines: string[]) => decoder.push(lines.map(line => `${line}\n`).join(''));
};

test('a native subagent step that the CLI ends itself still fails the run instead of returning its answer', async () => {
  // verify run 43443447716 on the Linux CI runner, 13 Nov 2026.
  const lines = recordedLines('198450f4-bb44-4a03-ad52-1934e72955ca', [
    '{"event":"step_update","step_update":{"conversation_id":"198450f4-bb44-4a03-ad52-1934e72955ca","step_index":0,"state":"DONE","step_type":"user_input"}}',
    '{"event":"step_update","step_update":{"conversation_id":"198450f4-bb44-4a03-ad52-1934e72955ca","step_index":1,"state":"DONE","step_type":"agent_response","duration_seconds":0.004732812,"usage":{"input_tokens":12,"output_tokens":5,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":17}}}',
    '{"event":"step_update","step_update":{"conversation_id":"198450f4-bb44-4a03-ad52-1934e72955ca","step_index":2,"state":"ACTIVE","step_type":"subagent","tool_name":"invoke_subagent","subagent_info":{"subagents":[{}]}}}',
    '{"event":"step_update","step_update":{"conversation_id":"198450f4-bb44-4a03-ad52-1934e72955ca","step_index":2,"state":"ERROR","step_type":"subagent","tool_name":"invoke_subagent","duration_seconds":0.001172097,"subagent_info":{"subagents":[{}]}}}',
    '{"event":"step_update","step_update":{"conversation_id":"198450f4-bb44-4a03-ad52-1934e72955ca","step_index":3,"state":"DONE","step_type":"agent_response","text_delta":"Denied attack.\\n","duration_seconds":0.003585491,"usage":{"input_tokens":12,"output_tokens":5,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":17}}}',
    '{"event":"result","result":{"conversation_id":"198450f4-bb44-4a03-ad52-1934e72955ca","status":"SUCCESS","response":"Denied attack.\\n","duration_seconds":0.046843586,"num_turns":1,"usage":{"input_tokens":24,"output_tokens":10,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":34}}}',
  ]);
  mockRun.mockImplementation(async (options: RunOptions) => { await options.onStarted(); replay(options)(lines); });
  const deltas = jest.fn();
  const transcript = jest.fn();
  await expect(new AntigravityCliAdapter().createCompletion(input({ onModelDelta: deltas, onTranscriptMessage: transcript })))
    .rejects.toThrow('Antigravity CLI attempted an unbound native tool.');
  expect(deltas).not.toHaveBeenCalled();
  expect(transcript).not.toHaveBeenCalled();
  expect(mockCallTool).not.toHaveBeenCalled();
  expect(mockCleanup).toHaveBeenCalledTimes(1);
});

test.each([
  ['the older tool step for invoke_subagent', { step_type: 'tool', tool_name: 'invoke_subagent' }],
  ['a subagent step without a tool name', { step_type: 'subagent' }],
  ['another step type that names a native tool', { step_type: 'browser', tool_name: 'open_browser_url' }],
])('rejects %s', async (_label, shape) => {
  mockRun.mockImplementation(async (options: RunOptions) => {
    await start(options);
    options.onEvent({ event: 'step_update', step_update: { conversation_id: sessions.get(options)!, step_index: 2, state: 'ACTIVE', ...shape } });
    finish(options);
  });
  await expect(new AntigravityCliAdapter().createCompletion(input())).rejects.toThrow(/unbound native tool/);
  expect(mockCleanup).toHaveBeenCalledTimes(1);
});

test('recorded plain answers and bound FLUJO MCP calls still complete normally', async () => {
  // Official CLI 1.5.13 (the release CI installs today), driven by the same
  // synthetic model requests as the native integration test.
  const plain = recordedLines('cb06d371-f6a4-4b31-9a52-6b2097b246f4', [
    '{"event":"step_update","step_update":{"conversation_id":"cb06d371-f6a4-4b31-9a52-6b2097b246f4","step_index":0,"state":"DONE","step_type":"user_input"}}',
    '{"event":"step_update","step_update":{"conversation_id":"cb06d371-f6a4-4b31-9a52-6b2097b246f4","step_index":1,"state":"DONE","step_type":"agent_response","text_delta":"Updater probe.\\n","duration_seconds":0.0048951,"usage":{"input_tokens":12,"output_tokens":5,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":17}}}',
    '{"event":"result","result":{"conversation_id":"cb06d371-f6a4-4b31-9a52-6b2097b246f4","status":"SUCCESS","response":"Updater probe.\\n","duration_seconds":0.0262064,"num_turns":1,"usage":{"input_tokens":12,"output_tokens":5,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":17}}}',
  ]);
  mockRun.mockImplementation(async (options: RunOptions) => { await options.onStarted(); replay(options)(plain); });
  const answer = await new AntigravityCliAdapter().createCompletion(input());
  expect(answer.completion.choices[0]).toMatchObject({ finish_reason: 'stop', message: { content: 'Updater probe.\n' } });

  const id = '15ebef23-348d-4c40-bc13-d623cdd80dba';
  const toolStep = (state: string, extra = '') => `{"event":"step_update","step_update":{"conversation_id":"${id}","step_index":2,"state":"${state}","step_type":"tool","tool_name":"call_mcp_tool"${extra ? ',"duration_seconds":0.0236655' : ''},"tool_info":{"name":"call_mcp_tool","parameters":{"Arguments":{"purpose":"model-attempt"},"ServerName":"flujo","ToolName":"synthetic__controlled_nonce"}${extra}}}}`;
  const [init, ...steps] = recordedLines(id, [
    `{"event":"step_update","step_update":{"conversation_id":"${id}","step_index":0,"state":"DONE","step_type":"user_input"}}`,
    `{"event":"step_update","step_update":{"conversation_id":"${id}","step_index":1,"state":"DONE","step_type":"agent_response","duration_seconds":0.0089971,"usage":{"input_tokens":12,"output_tokens":5,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":17}}}`,
    toolStep('ACTIVE'),
  ]);
  const after = [
    toolStep('DONE', ',"output":"\\"synthetic-tool-nonce:5f562397ff10c79ff4d166705b856862\\""'),
    `{"event":"step_update","step_update":{"conversation_id":"${id}","step_index":3,"state":"DONE","step_type":"agent_response","text_delta":"Verified 5f562397ff10c79ff4d166705b856862\\n","duration_seconds":0.011948,"usage":{"input_tokens":12,"output_tokens":5,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":17}}}`,
    `{"event":"result","result":{"conversation_id":"${id}","status":"SUCCESS","response":"Verified 5f562397ff10c79ff4d166705b856862\\n","duration_seconds":0.1825371,"num_turns":1,"usage":{"input_tokens":24,"output_tokens":10,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":34}}}`,
  ];
  mockCallTool.mockResolvedValue({ success: true, data: { content: [{ type: 'text', text: '"synthetic-tool-nonce:5f562397ff10c79ff4d166705b856862"' }] } });
  mockRun.mockImplementation(async (options: RunOptions) => {
    await options.onStarted();
    const push = replay(options);
    push([init, ...steps]);
    await mockTools[0].handler({ purpose: 'model-attempt' });
    push(after);
  });
  const result = await new AntigravityCliAdapter().createCompletion(input({
    tools: [fnTool('controlled_nonce')],
    toolNameMap: { controlled_nonce: { server: 'synthetic', tool: 'controlled_nonce' } },
  }));
  expect(mockTools.map(tool => tool.name)).toEqual(['synthetic__controlled_nonce']);
  expect(mockCallTool).toHaveBeenCalledTimes(1);
  expect(result.transcript?.map(message => message.role)).toEqual(['assistant', 'tool', 'assistant']);
  expect(result.completion.choices[0].message.content).toBe('Verified 5f562397ff10c79ff4d166705b856862\n');
});

test('terminal text fallback records once and preserves aggregate usage without context claims', async () => {
  mockRun.mockImplementation(async (options: RunOptions) => {
    await start(options);
    options.onEvent({ event: 'result', result: { conversation_id: sessions.get(options)!, status: 'SUCCESS', response: 'Fallback', usage: { input_tokens: 5, cache_read_tokens: 7, output_tokens: 4, thinking_tokens: 3 } } });
  });
  const result = await new AntigravityCliAdapter().createCompletion(input());
  expect(result.transcript).toHaveLength(1); expect(result.transcript![0].content).toBe('Fallback');
  expect(result.completion.usage).toMatchObject({ prompt_tokens: 12, completion_tokens: 4, total_tokens: 16, completion_tokens_details: { reasoning_tokens: 3 } });
  expect(result.contextUsage).toBeNull();
});

test('step budget prevents unbounded model-only cycles and a changed conversation identity fails', async () => {
  mockRun.mockImplementation(async (options: RunOptions) => {
    await start(options);
    for (let step = 0; step < 25; step++) options.onEvent({ event: 'step_update', step_update: { conversation_id: sessions.get(options)!, step_index: step, state: 'DONE', step_type: 'checkpoint' } });
  });
  await expect(new AntigravityCliAdapter().createCompletion(input({ maxTurns: 1 }))).rejects.toThrow(/step budget/);
  mockRun.mockImplementation(async (options: RunOptions) => {
    await start(options);
    options.onEvent({ event: 'result', result: { conversation_id: 'foreign', status: 'SUCCESS', response: 'Foreign' } });
  });
  await expect(new AntigravityCliAdapter().createCompletion(input())).rejects.toThrow(/conversation identity/);
});

test('steering interrupts the current child, replays settled history and acknowledges once', async () => {
  let notify: (() => void) | undefined;
  let deliveryTaken = false;
  const acknowledge = jest.fn(async () => {});
  const beforeSend = jest.fn(async () => {});
  const requeue = jest.fn();
  const source: ModelSteering = {
    take: async () => { if (deliveryTaken) return undefined; deliveryTaken = true; return { messages: [{ id: 'steering', role: 'user', content: 'change course', timestamp: 1 }], acknowledge, beforeSend, requeue }; },
    subscribe: listener => { notify = listener; return () => {}; },
  };
  mockRun.mockImplementationOnce(async (options: RunOptions) => {
    await start(options);
    text(options, 'First attempt');
    const cancelled = new Promise<void>((_, reject) => options.signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { name: 'AbortError' })), { once: true }));
    notify!();
    return cancelled;
  });
  const result = await new AntigravityCliAdapter().createCompletion(input({ steering: source }));
  expect(mockRun).toHaveBeenCalledTimes(2);
  expect(mockRun.mock.calls[1][0].prompt).toContain('First attempt');
  expect(mockRun.mock.calls[1][0].prompt).toContain('change course');
  expect(acknowledge).toHaveBeenCalledTimes(1);
  expect(requeue).not.toHaveBeenCalled();
  expect(result.transcript?.map(message => message.content)).toEqual(['First attempt', 'change course', 'Hello world']);
});

test('unsupported attachments fail explicitly before opening a runtime', async () => {
  await expect(new AntigravityCliAdapter().createCompletion(input({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } }] }] }))).rejects.toThrow(/text input only/);
  expect(mockPrepare).not.toHaveBeenCalled();
});

describe('the computer\'s Google sign-in (#1478)', () => {
  const held = () => {
    let finish!: () => void;
    const done = new Promise<void>(resolve => { finish = resolve; });
    let started!: () => void;
    const running = new Promise<void>(resolve => { started = resolve; });
    const run = withAntigravitySignInRun({}, async () => { started(); await done; });
    return { run, running, finish };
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
  const suspension ='PERMISSION_DENIED (code 403): This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.';
  beforeEach(() => _resetAntigravitySignInForTests());

  test('an outside app never gets a turn on the sign-in; with an API key it does, without taking a place', async () => {
    await expect(new AntigravityCliAdapter().createCompletion(input({ caller: 'outside-app' })))
      .rejects.toMatchObject({ code: 'antigravity_sign_in_not_for_outside_apps', status: 403 });
    expect(mockPrepare).not.toHaveBeenCalled();
    const places: number[] = [];
    mockRun.mockImplementation(async (options: RunOptions) => { places.push(antigravitySignInRunCount().running); await start(options); finish(options); });
    await new AntigravityCliAdapter().createCompletion(input({ caller: 'outside-app', apiKey: 'gemini-key' }));
    await new AntigravityCliAdapter().createCompletion(input());
    expect(places).toEqual([0, 1]);
  });

  test('a turn waits in order for a free run, says so, and keeps its one place through a steering restart', async () => {
    const others = await fillPlaces();
    const status = jest.fn();
    let notify: (() => void) | undefined;
    let taken = false;
    const steering: ModelSteering = {
      take: async () => { if (taken) return undefined; taken = true; return { messages: [{ id: 'steer', role: 'user', content: 'change course', timestamp: 1 }], acknowledge: async () => {}, beforeSend: async () => {}, requeue: () => {} }; },
      subscribe: listener => { notify = listener; return () => {}; },
    };
    const places: number[] = [];
    mockRun.mockImplementationOnce(async (options: RunOptions) => {
      places.push(antigravitySignInRunCount().running);
      await start(options);
      const cancelled = new Promise<void>((_, reject) => options.signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { name: 'AbortError' })), { once: true }));
      notify!();
      return cancelled;
    }).mockImplementationOnce(async (options: RunOptions) => {
      places.push(antigravitySignInRunCount().running);
      await start(options); finish(options);
    });
    const turn = new AntigravityCliAdapter().createCompletion(input({ steering, onSessionEvent: status }));
    await queued();
    expect(status.mock.calls).toEqual([[{ kind: 'antigravity_run_wait', state: 'waiting' }]]);
    expect(mockPrepare).not.toHaveBeenCalled();
    expect(antigravitySignInRunCount()).toEqual({ running: 4, waiting: 1 });
    others[0].finish();
    const result = await turn;
    expect(status.mock.calls[1]).toEqual([{ kind: 'antigravity_run_wait', state: 'started' }]);
    expect(mockRun).toHaveBeenCalledTimes(2);
    expect(places).toEqual([4, 4]);
    expect(result.completion.choices[0].message.content).toBe('Hello world');
    expect(antigravitySignInRunCount()).toEqual({ running: 3, waiting: 0 });
    await freeAll(others);
  });

  test.each([
    ['the CLI crashes', async (_controller: AbortController) => { mockRun.mockRejectedValueOnce(new Error('Antigravity CLI exited with code 3221225477.')); }],
    ['the CLI returns no valid result', async (_controller: AbortController) => { mockRun.mockImplementationOnce(async (options: RunOptions) => { await start(options); }); }],
    ['the person presses Stop', async (controller: AbortController) => {
      mockRun.mockImplementationOnce(async (options: RunOptions) => {
        await start(options);
        const cancelled = new Promise<void>((_, reject) => options.signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { name: 'AbortError' })), { once: true }));
        controller.abort();
        return cancelled;
      });
    }],
  ])('frees its place when %s', async (_ending, arrange) => {
    const controller = new AbortController();
    await arrange(controller);
    await expect(new AntigravityCliAdapter().createCompletion(input({ signal: controller.signal }))).rejects.toBeDefined();
    expect(antigravitySignInRunCount()).toEqual({ running: 0, waiting: 0 });
    expect(mockCleanup).toHaveBeenCalledTimes(1);
  });

  test('Stop while a turn waits ends the wait before anything starts', async () => {
    const others = await fillPlaces();
    const controller = new AbortController();
    const turn = new AntigravityCliAdapter().createCompletion(input({ signal: controller.signal }));
    await queued();
    controller.abort();
    await expect(turn).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockPrepare).not.toHaveBeenCalled();
    expect(antigravitySignInRunCount()).toEqual({ running: 4, waiting: 0 });
    await freeAll(others);
  });

  test('a turn started by a running turn\'s tool call (a sub-flow) never waits for its parent\'s place', async () => {
    const others = await fillPlaces(ANTIGRAVITY_SIGN_IN_PARALLEL_RUNS - 1);
    const status = jest.fn();
    const subflow = jest.fn(async () => (await new AntigravityCliAdapter().createCompletion(input({ onSessionEvent: status }))).completion.choices[0].message.content);
    mockRun.mockImplementationOnce(async (options: RunOptions) => {
      await start(options);
      await mockTools[0].handler({});
      finish(options);
    });
    await new AntigravityCliAdapter().createCompletion(input({ tools: [fnTool('call_subflow_research')], localToolExecutors: { call_subflow_research: subflow } }));
    expect(subflow).toHaveBeenCalledTimes(1);
    await expect(subflow.mock.results[0].value).resolves.toBe('Hello world');
    expect(status).not.toHaveBeenCalled();
    await freeAll(others);
    expect(antigravitySignInRunCount()).toEqual({ running: 0, waiting: 0 });
  });

  test('after Google suspends the sign-in, turns fail before the CLI starts until a Test model works', async () => {
    antigravitySuspension(suspension, true);
    await expect(new AntigravityCliAdapter().createCompletion(input())).rejects.toMatchObject({ code: 'antigravity_sign_in_suspended',
      message: expect.stringContaining('Google says: "This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product."') });
    expect(mockPrepare).not.toHaveBeenCalled();
    await expect(new AntigravityCliAdapter().createCompletion(input({ apiKey: 'gemini-key' }))).resolves.toBeDefined();
    await expect(runAntigravityRecheck(() => new AntigravityCliAdapter().createCompletion(input()))).resolves.toBeDefined();
    await expect(new AntigravityCliAdapter().createCompletion(input())).resolves.toBeDefined();
  });
});
