/**
 * The Claude subscription adapter at the Agent SDK boundary, driven with
 * recorded SDK frames and control callbacks instead of a Claude process.
 *
 *  - FLUJO's approval is the only gate: a tool handler that starts without a
 *    FLUJO decision (the SDK skipped canUseTool because of a permission mode,
 *    rule or saved consent) asks FLUJO itself before anything runs.
 *  - Frames Claude Code writes itself ("Prompt is too long", "Invalid API
 *    key", the output-token notice) are diagnostics, never the answer.
 *  - Every tool call keeps its own answer: Claude Code drops unknown arguments
 *    before a handler runs and answers calls it refuses itself.
 */
import type OpenAI from 'openai';
import type { CompletionInput } from '@/backend/services/model/adapters/types';

const queryMock = jest.fn();

jest.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: (...a: unknown[]) => queryMock(...(a as [])),
  createSdkMcpServer: (cfg: unknown) => ({ __server: cfg }),
  tool: (name: string, description: string, shape: unknown, handler: unknown) => ({ name, description, shape, handler }),
}));
jest.mock('@/backend/services/mcp', () => ({ mcpService: { callTool: jest.fn() } }));
jest.mock('@/backend/services/model/adapters/claudeRuntimeHome', () => ({
  prepareClaudeRuntimeEnvironment: jest.fn(async () => ({
    home: 'C:\\flujo\\db\\claude-runtime',
    workingDirectory: 'C:\\flujo\\db\\claude-runtime\\workspace',
    env: { PATH: 'C:\\Windows' },
  })),
}));

import { FlowExecutionAuthorityError } from '@/backend/execution/flow/executionAuthority';
import { ClaudeSubscriptionAdapter } from '@/backend/services/model/adapters/claudeSubscriptionAdapter';

type SdkTool = { name: string; handler: (args: Record<string, unknown>, extra?: unknown) => Promise<{ isError?: boolean; content: Array<{ text?: string }> }> };
type SdkOptions = {
  hooks: { PreToolUse: Array<{ hooks: Array<(input: unknown, id: string, options: { signal: AbortSignal }) => Promise<unknown>> }> };
  canUseTool: (name: string, input: Record<string, unknown>, options: { toolUseID: string; signal: AbortSignal }) => Promise<{ behavior: string }>;
  mcpServers: { flujo: { __server: { tools: SdkTool[] } } };
  abortController: AbortController;
};

const baseInput = (overrides: Partial<CompletionInput> = {}): CompletionInput => ({
  model: { id: 'm1', name: 'sonnet', provider: 'claude-subscription' },
  apiKey: 'oauth-token',
  messages: [{ role: 'user', content: 'hello' }] as OpenAI.ChatCompletionMessageParam[],
  ...overrides,
} as CompletionInput);

const localTool = (name = 'local', properties: Record<string, unknown> = {}): OpenAI.ChatCompletionFunctionTool[] => [{
  type: 'function', function: { name, parameters: { type: 'object', properties } },
}];

const preToolUse = (options: SdkOptions, toolName: string, toolUseId: string, input: Record<string, unknown> = {}) =>
  options.hooks.PreToolUse[0].hooks[0]({
    hook_event_name: 'PreToolUse', tool_name: `mcp__flujo__${toolName}`, tool_input: input, tool_use_id: toolUseId,
  }, toolUseId, { signal: options.abortController.signal });

const handlerOf = (options: SdkOptions, name: string) =>
  options.mcpServers.flujo.__server.tools.find(tool => tool.name === name)!.handler;

const success = (result = 'done') => ({ type: 'result', subtype: 'success', session_id: 'boundary-session', result });

beforeEach(() => queryMock.mockReset());

describe('ClaudeSubscriptionAdapter — FLUJO approval is the only gate', () => {
  it.each([false, true])('asks FLUJO inside the handler when the SDK skips canUseTool (approved: %s)', async approved => {
    const execute = jest.fn(async (_args: Record<string, unknown>, _context?: { toolCallId?: string }) => 'ran');
    const approvals: string[] = [];
    let toolResult: Awaited<ReturnType<SdkTool['handler']>> | undefined;
    queryMock.mockImplementationOnce(({ options }: { options: SdkOptions }) => (async function* () {
      await preToolUse(options, 'local', 'skipped-call');
      // An SDK allow rule, auto mode or saved consent resolves the call
      // without asking canUseTool and starts the handler at once.
      toolResult = await handlerOf(options, 'local')({});
      yield success();
    })());
    const result = await new ClaudeSubscriptionAdapter().createCompletion(baseInput({
      tools: localTool(), localToolExecutors: { local: execute },
      requestToolApproval: async call => { approvals.push(call.id); return { approved }; },
    }));
    expect(approvals).toEqual(['skipped-call']);
    expect(execute).toHaveBeenCalledTimes(approved ? 1 : 0);
    if (approved) expect(execute.mock.calls[0][1]).toMatchObject({ toolCallId: 'skipped-call' });
    expect(toolResult?.isError ?? false).toBe(!approved);
    const toolMessages = result.transcript?.filter(message => message.role === 'tool') ?? [];
    expect(toolMessages).toHaveLength(1);
    if (!approved) expect(toolMessages[0]).toMatchObject({ tool_call_id: 'skipped-call', content: 'tool denied' });
  });

  it('asks only once when canUseTool already decided', async () => {
    const execute = jest.fn(async () => 'ran');
    const approval = jest.fn(async () => ({ approved: true }));
    queryMock.mockImplementationOnce(({ options }: { options: SdkOptions }) => (async function* () {
      await preToolUse(options, 'local', 'asked-call');
      const decision = await options.canUseTool('mcp__flujo__local', {}, { toolUseID: 'asked-call', signal: options.abortController.signal });
      expect(decision.behavior).toBe('allow');
      await handlerOf(options, 'local')({});
      yield success();
    })());
    await new ClaudeSubscriptionAdapter().createCompletion(baseInput({
      tools: localTool(), localToolExecutors: { local: execute }, requestToolApproval: approval,
    }));
    expect(approval).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('does not route a handoff the person rejected inside the handler', async () => {
    queryMock.mockImplementationOnce(({ options }: { options: SdkOptions }) => (async function* () {
      await preToolUse(options, 'handoff_to_next', 'handoff-call');
      const result = await handlerOf(options, 'handoff_to_next')({});
      expect(result.isError).toBe(true);
      yield success('stayed here');
    })());
    const result = await new ClaudeSubscriptionAdapter().createCompletion(baseInput({
      tools: localTool('handoff_to_next'), requestToolApproval: async () => ({ approved: false }),
    }));
    expect(result.completion.choices[0].finish_reason).toBe('stop');
    expect(result.completion.choices[0].message.tool_calls).toBeUndefined();
  });

  it('fails the run when the approval service fails inside the handler', async () => {
    const execute = jest.fn(async () => 'ran');
    queryMock.mockImplementationOnce(({ options }: { options: SdkOptions }) => (async function* () {
      await preToolUse(options, 'local', 'broken-approval');
      // The SDK turns a handler error into an ordinary tool error and goes on.
      await handlerOf(options, 'local')({}).catch(() => undefined);
      yield success('SDK continued');
    })());
    await expect(new ClaudeSubscriptionAdapter().createCompletion(baseInput({
      tools: localTool(), localToolExecutors: { local: execute },
      requestToolApproval: async () => { throw new Error('Approval service failed'); },
    }))).rejects.toThrow('Approval service failed');
    expect(execute).not.toHaveBeenCalled();
  });
});

describe('ClaudeSubscriptionAdapter — frames Claude Code writes itself', () => {
  const synthetic = (uuid: string, text: string, error?: string) => ({
    type: 'assistant', uuid, parent_tool_use_id: null, session_id: 'boundary-session', ...(error ? { error } : {}),
    message: { id: `synthetic-${uuid}`, model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }],
      usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
  });
  const genuine = (uuid: string, text: string) => ({
    type: 'assistant', uuid, parent_tool_use_id: null, session_id: 'boundary-session',
    message: { id: `msg_${uuid}`, model: 'claude-sonnet', role: 'assistant', content: [{ type: 'text', text }],
      usage: { input_tokens: 120, output_tokens: 1 } },
  });

  it('never records an API error as the answer', async () => {
    const live: unknown[] = [];
    const events: Array<{ kind: string; state?: string }> = [];
    queryMock.mockImplementationOnce(() => (async function* () {
      yield synthetic('too-long', 'Prompt is too long', 'invalid_request');
      yield { type: 'result', subtype: 'success', is_error: true, session_id: 'boundary-session', result: 'Prompt is too long' };
    })());
    await expect(new ClaudeSubscriptionAdapter().createCompletion(baseInput({
      onTranscriptMessage: message => { live.push(message); },
      onSessionEvent: event => { events.push(event); },
    }))).rejects.toThrow('Prompt is too long');
    expect(live).toEqual([]);
    expect(events).toContainEqual(expect.objectContaining({ kind: 'api_error', state: 'invalid_request' }));
  });

  it('keeps a notice out of the answer and the context meter', async () => {
    queryMock.mockImplementationOnce(() => (async function* () {
      yield genuine('first', 'Part one. ');
      yield genuine('second', 'Part two.');
      yield synthetic('notice', "Claude's response exceeded the output token maximum.", 'max_output_tokens');
      yield { ...success('Part two.'), modelUsage: { sonnet: { inputTokens: 240, outputTokens: 2 } } };
    })());
    const result = await new ClaudeSubscriptionAdapter().createCompletion(baseInput());
    const prose = (result.transcript ?? []).map(message => message.content).join('');
    expect(prose).toBe('Part one. Part two.');
    expect(result.contextUsage).toMatchObject({ promptTokens: 120 });
  });

  it('names the API error when the stream ends without a result', async () => {
    queryMock.mockImplementationOnce(() => (async function* () {
      yield synthetic('login', 'Invalid API key · Please run /login', 'authentication_failed');
    })());
    await expect(new ClaudeSubscriptionAdapter().createCompletion(baseInput()))
      .rejects.toThrow('Invalid API key · Please run /login');
  });
});

describe('ClaudeSubscriptionAdapter — every tool call keeps its own answer', () => {
  const orderTool = { tools: localTool('lookup', { order_id: { type: 'string' } }) };
  const sentWith = (toolUseId: string) => ({ _meta: { 'claudecode/toolUseId': toolUseId } });
  const answerFrame = (toolUseId: string, content: unknown, isError = true) => ({
    type: 'user', parent_tool_use_id: null, session_id: 'boundary-session',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, is_error: isError, content }] },
  });
  const toolAnswers = (transcript: Array<{ role: string; tool_call_id?: string; content?: unknown }> | undefined) =>
    (transcript ?? []).filter(message => message.role === 'tool').map(message => [message.tool_call_id, message.content]);

  it('joins each answer to its call when Claude Code drops the argument that told the calls apart', async () => {
    let second = false;
    queryMock.mockImplementationOnce(({ options }: { options: SdkOptions }) => (async function* () {
      await preToolUse(options, 'lookup', 'call-a', { order_id: 'A-1', note: 'first' });
      await preToolUse(options, 'lookup', 'call-b', { order_id: 'A-1', note: 'second' });
      const answers = [
        await handlerOf(options, 'lookup')({ order_id: 'A-1' }, sentWith('call-b')),
        await handlerOf(options, 'lookup')({ order_id: 'A-1' }, sentWith('call-a')),
      ];
      expect(answers.map(answer => answer.isError ?? false)).toEqual([false, false]);
      expect(answers.map(answer => answer.content)).toEqual([[{ type: 'text', text: 'answer b\nsaid "yes"' }], [{ type: 'text', text: 'answer a' }]]);
      yield success('all good');
    })());
    const result = await new ClaudeSubscriptionAdapter().createCompletion(baseInput({
      ...orderTool,
      localToolExecutors: { lookup: async () => { const own = second ? 'answer a' : 'answer b\nsaid "yes"'; second = true; return own; } },
    }));
    expect(toolAnswers(result.transcript)).toEqual([['call-b', 'answer b\nsaid "yes"'], ['call-a', 'answer a']]);
    expect(result.completion.choices[0].message.content).toBe('all good');
  });

  it('records the answer Claude Code gives itself when the arguments do not fit, and the retry after it', async () => {
    const execute = jest.fn(async () => 'found');
    queryMock.mockImplementationOnce(({ options }: { options: SdkOptions }) => (async function* () {
      await preToolUse(options, 'lookup', 'refused', { order_id: 123 });
      yield answerFrame('refused', 'MCP error -32602: Input validation error (token: oauth-token)');
      await preToolUse(options, 'lookup', 'retried', { order_id: 'A-1' });
      await handlerOf(options, 'lookup')({ order_id: 'A-1' }, sentWith('retried'));
      yield answerFrame('retried', [{ type: 'text', text: 'found' }], false);
      yield success('recovered');
    })());
    const result = await new ClaudeSubscriptionAdapter().createCompletion(baseInput({
      ...orderTool, localToolExecutors: { lookup: execute },
    }));
    expect(execute).toHaveBeenCalledTimes(1);
    expect(toolAnswers(result.transcript)).toEqual([
      ['refused', 'MCP error -32602: Input validation error (token: [credential redacted])'],
      ['retried', 'found'],
    ]);
    expect(result.completion.choices[0].message.content).toBe('recovered');
  });

  it('records an answer that arrives while a plain hand-off of the same turn is ending', async () => {
    queryMock.mockImplementationOnce(({ options }: { options: SdkOptions }) => (async function* () {
      await preToolUse(options, 'lookup', 'refused', { order_id: 123 });
      await preToolUse(options, 'handoff_to_next', 'handoff');
      await handlerOf(options, 'handoff_to_next')({}, sentWith('handoff'));
      yield answerFrame('refused', 'Input validation error');
      yield success('handed over');
    })());
    const result = await new ClaudeSubscriptionAdapter().createCompletion(baseInput({
      tools: [...orderTool.tools, ...localTool('handoff_to_next')], localToolExecutors: { lookup: async () => 'found' },
    }));
    expect(toolAnswers(result.transcript)).toEqual([['refused', 'Input validation error']]);
    expect(result.completion.choices[0].message.tool_calls?.map(call => call.id)).toEqual(['handoff']);
  });

  it('ends the run when a tool call finds its authority lost, although Claude Code goes on with the error', async () => {
    const lost = new FlowExecutionAuthorityError('Run lease expired');
    queryMock.mockImplementationOnce(({ options }: { options: SdkOptions }) => (async function* () {
      await preToolUse(options, 'lookup', 'late', { order_id: 'A-1' });
      const error = await handlerOf(options, 'lookup')({ order_id: 'A-1' }, sentWith('late')).catch((reason: Error) => reason.message);
      yield answerFrame('late', error);
      yield success('SDK continued');
    })());
    await expect(new ClaudeSubscriptionAdapter().createCompletion(baseInput({
      ...orderTool, localToolExecutors: { lookup: async () => 'found' }, afterToolDispatch: async () => { throw lost; },
    }))).rejects.toBe(lost);
  });

  it('counts the finished answer although a call got no answer from anyone, and the next turn is told so', async () => {
    let finishLate!: (value: string) => void;
    let late: Promise<unknown> | undefined;
    queryMock.mockImplementationOnce(({ options }: { options: SdkOptions }) => (async function* () {
      await preToolUse(options, 'local', 'orphaned');
      await preToolUse(options, 'local', 'still-running', { slow: true });
      late = handlerOf(options, 'local')({ slow: true }, sentWith('still-running')).catch(() => undefined);
      yield { type: 'assistant', uuid: 'frame-1', message: { id: 'msg-1', content: [{ type: 'text', text: 'All done.' }] } };
      yield success('All done.');
    })());
    const result = await new ClaudeSubscriptionAdapter().createCompletion(baseInput({
      tools: localTool(), localToolExecutors: { local: () => new Promise<string>(resolve => { finishLate = resolve; }) },
    }));
    expect(result.completion.choices[0].message.content).toBe('All done.');
    expect(toolAnswers(result.transcript)).toEqual([
      ['orphaned', expect.stringMatching(/not known.*may already have taken effect/)],
      ['still-running', expect.stringMatching(/not known.*may already have taken effect/)],
    ]);
    expect(result.transcript!.at(-1)).toMatchObject({ role: 'assistant', content: 'All done.' });
    const recorded = result.transcript!.length;
    finishLate('late');
    await late;
    expect(result.transcript).toHaveLength(recorded);
  });

  const streamed = (event: Record<string, unknown>) => ({ type: 'stream_event', uuid: 'part', session_id: 'boundary-session', parent_tool_use_id: null, event });
  const answerFrames = (stopReason: string) => [
    streamed({ type: 'message_start', message: { id: 'msg-1' } }),
    { type: 'assistant', uuid: 'frame-1', message: { id: 'msg-1', content: [{ type: 'text', text: 'All done.' }] } },
    streamed({ type: 'message_delta', delta: { stop_reason: stopReason }, usage: { output_tokens: 3 } }),
    streamed({ type: 'message_stop' }),
  ];

  it.each(['ends', 'fails'])('counts the finished answer when the connection %s right after it', async how => {
    queryMock.mockImplementationOnce(() => (async function* () {
      yield* answerFrames('end_turn');
      if (how === 'fails') throw new Error('Claude Code process exited with code 1');
    })());
    const result = await new ClaudeSubscriptionAdapter().createCompletion(baseInput());
    expect(result.completion.choices[0].message.content).toBe('All done.');
    expect(result.transcript).toHaveLength(1);
  });

  it.each([['tool_use', []], ['end_turn', [streamed({ type: 'message_start', message: { id: 'msg-2' } })]]])(
    'still fails when Claude Code goes away in the middle of its work (%s)', async (stopReason, more) => {
      queryMock.mockImplementationOnce(() => (async function* () {
        yield* answerFrames(stopReason);
        yield* more;
        throw new Error('Claude Code process exited with code 1');
      })());
      await expect(new ClaudeSubscriptionAdapter().createCompletion(baseInput())).rejects.toThrow('exited with code 1');
    });

  it('ends once Claude Code is idle, although a call of its background work got no answer', async () => {
    queryMock.mockImplementationOnce(({ options }: { options: SdkOptions }) => (async function* () {
      await preToolUse(options, 'local', 'orphaned');
      yield { type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'work', task_type: 'local_agent' }] };
      yield success('All done.');
      yield { type: 'system', subtype: 'background_tasks_changed', tasks: [] };
      yield { type: 'system', subtype: 'session_state_changed', state: 'idle' };
      throw new Error('FLUJO still waits for Claude Code');
    })());
    const result = await new ClaudeSubscriptionAdapter().createCompletion(baseInput({
      tools: localTool(), localToolExecutors: { local: async () => 'ran' },
    }));
    expect(result.completion.choices[0].message.content).toBe('All done.');
    expect(toolAnswers(result.transcript)).toEqual([['orphaned', expect.stringContaining('not known')]]);
  });
});
