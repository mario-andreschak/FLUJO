/**
 * Issue #1802: a flow on a self-hosted OpenAI-compatible model (Qwen behind
 * vLLM) asked for one `run_tool_script` call, and the run stayed `running`
 * for hours. Nothing after the model step was logged: no tool checkpoint, no
 * tool result, no error.
 *
 * Real runs: converter, nodes, runFlow, FLUJO's own tool loop and the
 * OpenAI-compatible adapter against a loopback server. Only the MCP service
 * and the server listing are replaced.
 */
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Flow, FlowNode } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { StorageKey } from '@/shared/types/storage';

const mockFlows = new Map<string, Flow>();
let mockBaseUrl = '';
// Naming the chat asks the model once more, in the background (chatNames.test.ts); here only the turns count.
jest.mock('@/backend/execution/flow/chatName', () => ({
  ...jest.requireActual('@/backend/execution/flow/chatName'), nameChatByItsAi: () => undefined,
}));
jest.mock('@/backend/services/flow', () => ({
  flowService: {
    getFlow: async (id: string) => mockFlows.get(id) ?? null,
    loadFlows: async () => [...mockFlows.values()],
  },
}));
jest.mock('@/backend/services/model', () => ({
  modelService: {
    getModel: async (id: string): Promise<Model> => ({
      id, name: 'qwen-fixture', provider: 'openai', adapter: 'openai', ApiKey: '', baseUrl: mockBaseUrl,
    }),
    loadModels: async () => [{ id: 'qwen-model', name: 'qwen-fixture' }],
    resolveAndDecryptApiKey: async () => 'loopback-fixture-key',
  },
}));
const callToolMock = jest.fn();
// The real module is part of an import cycle, so its exports are read only when used.
jest.mock('@/backend/services/mcp', () => {
  const actual = jest.requireActual('@/backend/services/mcp');
  const replaced: Record<string, unknown> = {
    callTool: (...args: unknown[]) => callToolMock(...args),
    loadServerConfigs: async () => [],
    getClient: () => ({}),
    getClientGeneration: () => 0,
    getToolSchemaHash: () => undefined,
  };
  return new Proxy(actual, {
    get: (target, key) => key === 'mcpService'
      ? new Proxy(target.mcpService, { get: (service, name) => (typeof name === 'string' && name in replaced ? replaced[name] : service[name]) })
      : target[key],
  });
});

import { runFlow } from '@/backend/execution/flow/runFlow';
import { INTERRUPTED_TOOL_RESULT_CONTENT, projectMessages, readConversationLog } from '@/backend/execution/flow/conversationLog';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { ToolHandler } from '@/backend/execution/flow/handlers/ToolHandler';
import { encodeToolName } from '@/backend/execution/flow/handlers/toolNamespace';
import type { SharedState, ToolDefinition } from '@/backend/execution/flow/types';
import { putInTrash } from '@/backend/services/trash';
import { saveItem } from '@/utils/storage/backend';

jest.setTimeout(60_000);

function node(id: string, type: string, properties: Record<string, unknown> = {}): FlowNode {
  return { id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } } as FlowNode;
}

/** Start -> Chat (with the bash tools) -> Finish, like the Velita lead flow. */
function leadFlow(id: string, chatProperties: Record<string, unknown> = {}): Flow {
  const definition = {
    id,
    name: id,
    nodes: [
      node('start', 'start', { promptTemplate: '' }),
      node('chat', 'process', { boundModel: 'qwen-model', promptTemplate: 'You are the lead.', ...chatProperties }),
      node('bash', 'mcp', { boundServer: 'bash', enabledTools: ['run', 'wait'] }),
      node('end', 'finish'),
    ],
    edges: [
      { id: 'start-chat', source: 'start', target: 'chat', sourceHandle: 'start-bottom', targetHandle: 'process-top', data: { edgeType: 'standard' } },
      { id: 'chat-end', source: 'chat', target: 'end', sourceHandle: 'process-bottom', targetHandle: 'finish-top', data: { edgeType: 'standard' } },
      { id: 'chat-bash', source: 'chat', target: 'bash', sourceHandle: 'process-right-mcp', targetHandle: 'mcp-left', data: { edgeType: 'mcp' } },
    ],
  } as unknown as Flow;
  mockFlows.set(id, definition);
  return definition;
}

type WireBody = {
  stream?: boolean;
  messages?: Array<{ role: string; content: unknown; tool_call_id?: string; tool_calls?: Array<{ id: string }> }>;
  tools?: Array<{ function: { name: string } }>;
};

/** The model asks for these calls once, then answers in text. */
let firstCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
/** Or: what the model asks for in each request, with the id its server gives the call; text where nothing is listed. */
let replies: Array<(typeof firstCalls)[number] & { id: string } | undefined> = [];

function answer(response: ServerResponse, body: WireBody, requestNumber: number) {
  const reply = replies[requestNumber - 1];
  const asked = reply ? [reply] : requestNumber === 1 ? firstCalls.map((call, index) => ({ ...call, id: `call_${index}` })) : [];
  const toolCalls = asked.length
    ? asked.map(({ id, name, args }) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }))
    : undefined;
  const message = toolCalls
    ? { role: 'assistant', content: '', refusal: null, tool_calls: toolCalls }
    : { role: 'assistant', content: `answer ${requestNumber}`, refusal: null };
  const finishReason = toolCalls ? 'tool_calls' : 'stop';
  if (body.stream) {
    const delta = toolCalls ? { ...message, tool_calls: toolCalls.map((call, index) => ({ index, ...call })) } : message;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.write(`data: ${JSON.stringify({ id: `c${requestNumber}`, object: 'chat.completion.chunk', created: 1,
      model: 'qwen-fixture', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`);
    response.end('data: [DONE]\n\n');
    return;
  }
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify({ id: `c${requestNumber}`, object: 'chat.completion', created: 1, model: 'qwen-fixture',
    choices: [{ index: 0, message, finish_reason: finishReason }] }));
}

let server: Server;
const requests: WireBody[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as WireBody;
      requests.push(body);
      answer(response, body, requests.length);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  mockBaseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  await saveItem(StorageKey.MODELS, [{ id: 'qwen-model', name: 'qwen-fixture', provider: 'openai', adapter: 'openai', ApiKey: '', baseUrl: mockBaseUrl }]);
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  requests.length = 0;
  firstCalls = [];
  replies = [];
  FlowExecutor.clearFlowCache();
  callToolMock.mockReset().mockImplementation(async (_server: string, tool: string, args: Record<string, unknown>) =>
    ({ success: true, data: { content: [{ type: 'text', text: `${tool}: ${String(args.command ?? '')} done` }] } }));
  jest.spyOn(ToolHandler, 'processMCPNodes').mockImplementation(async (input) => ({
    success: true,
    value: {
      availableTools: (input.mcpNodes ?? []).flatMap((mcp) => (mcp.properties.enabledTools ?? []).map((tool): ToolDefinition => ({
        name: encodeToolName(mcp.properties.boundServer ?? '', tool),
        originalName: tool,
        server: mcp.properties.boundServer ?? '',
        nodeId: mcp.id,
        description: `bash ${tool}`,
        inputSchema: { type: 'object', properties: { command: { type: 'string' } } },
      }))),
    },
  }));
});

afterEach(() => {
  jest.restoreAllMocks();
});

/** Fails instead of hanging the suite when the run never ends. */
async function settles<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`the run did not end within ${ms} ms`)), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

/** One turn as `/v1/chat/completions` starts it without `metadata.flujo`, like the harness heartbeat. */
async function outsideTurn(conversationId: string) {
  const emit = jest.fn();
  const result = await settles(runFlow({
    conversationId, flowId: conversationId, prompt: 'Heartbeat', source: 'api', mode: 'conversation',
    flujo: false, userTurn: true, emit,
  }), 20_000);
  const done = emit.mock.calls.map(([event]) => event).filter((event) => event?.type === 'run:done');
  return { result, done };
}

const bashCalls = () => callToolMock.mock.calls.filter(([server, tool]) => server === 'bash' && tool === 'run')
  .map(([, , args]) => args);

describe('a self-hosted model in a run started by another app (#1802)', () => {
  it('runs the tool program the step offered, then finishes the turn', async () => {
    const conversationId = 'outside-tool-script';
    leadFlow(conversationId, { codeMode: 'on', toolLoading: 'on-demand' });
    firstCalls = [{ name: 'run_tool_script', args: { code: 'return await tools.bash.run({ command: "echo flujo-probe-ok" });' } }];

    const { result, done } = await outsideTurn(conversationId);

    expect(requests[0].tools?.map((tool) => tool.function.name)).toContain('run_tool_script');
    expect(bashCalls()).toEqual([expect.objectContaining({ command: 'echo flujo-probe-ok' })]);
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[1].messages)).toContain('flujo-probe-ok done');
    expect(result.status).toBe('completed');
    expect(result.outputText).toBe('answer 2');
    expect(done).toEqual([expect.objectContaining({ status: 'completed' })]);
  });

  it('runs the tool search the step offered, then finishes the turn', async () => {
    const conversationId = 'outside-tool-search';
    leadFlow(conversationId, { toolLoading: 'on-demand' });
    firstCalls = [{ name: 'search_tools', args: { query: 'bash run' } }];

    const { result } = await outsideTurn(conversationId);

    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[1].messages)).toContain(encodeToolName('bash', 'run'));
    expect(result.status).toBe('completed');
    expect(result.outputText).toBe('answer 2');
  });

  it('runs a tool of the step called directly, then finishes the turn', async () => {
    const conversationId = 'outside-direct-tool';
    leadFlow(conversationId);
    firstCalls = [{ name: encodeToolName('bash', 'run'), args: { command: 'echo direct' } }];

    const { result } = await outsideTurn(conversationId);

    expect(bashCalls()).toEqual([expect.objectContaining({ command: 'echo direct' })]);
    expect(requests).toHaveLength(2);
    expect(result.status).toBe('completed');
  });
});

describe.each(['counts on', 'starts from zero in every reply'])('a model server whose tool call ids: %s', (numbering) => {
  const key = numbering.replaceAll(' ', '-');
  const sentId = (n: number) => numbering === 'counts on' ? `call_${n}` : 'call_0';
  const run = (n: number) => ({ id: sentId(n), name: encodeToolName('bash', 'run'), args: { command: `probe-${n}` } });
  const transfer = (n: number) => ({ id: sentId(n), name: 'handoff_to_writer', args: { prompt: 'Deliver the brief' } });
  const turn = (conversationId: string, input: Partial<Parameters<typeof runFlow>[0]>) => settles(runFlow({
    conversationId, flowId: conversationId, source: 'chat', mode: 'conversation', userTurn: true, ...input,
  } as Parameters<typeof runFlow>[0]), 20_000);
  const answersOf = (messages: ReadonlyArray<{ role: string; content?: unknown; tool_call_id?: string }>) =>
    messages.flatMap(message => message.role === 'tool' ? [[message.tool_call_id, message.content]] : []);

  function withWriter(id: string) {
    const flow = leadFlow(id);
    flow.nodes.push(node('writer', 'process', { boundModel: 'qwen-model', promptTemplate: 'Write.' }));
    const [, finish, tools] = flow.edges;
    flow.edges[1] = { ...finish, id: 'chat-writer', target: 'writer', targetHandle: 'process-top' };
    flow.edges.push({ ...finish, id: 'writer-end', source: 'writer' }, { ...tools, id: 'writer-bash', source: 'writer' });
  }

  it('runs the call of every turn and gives the model each answer', async () => {
    const id = `each-turn-${key}`;
    leadFlow(id);
    replies = [run(0), undefined, run(1)];
    const first = await turn(id, { prompt: 'first' });
    expect(first.status).toBe('completed');
    const liveIds = new Set<string | undefined>();
    const stopListening = executionEventBus.subscribe(id, (event) => {
      if (event.type === 'model:delta' && event.toolCallDelta) liveIds.add(event.toolCallDelta.id);
    });
    const result = await turn(id, { messages: [...first.messages, { role: 'user', content: 'second' }] });
    stopListening();
    expect(result.status).toBe('completed');
    expect(bashCalls().map(args => args.command)).toEqual(['probe-0', 'probe-1']);
    expect(requests).toHaveLength(4);
    expect(answersOf(requests[3].messages!)).toEqual([
      ['call_0', expect.stringContaining('probe-0 done')], ['call_1', expect.stringContaining('probe-1 done')],
    ]);
    expect(liveIds).toEqual(new Set(['call_1']));
  });

  it('answers a hand-off that follows a tool call', async () => {
    const id = `hand-off-after-${key}`;
    withWriter(id);
    replies = [run(0), transfer(1)];
    const result = await turn(id, { prompt: 'delegate' });
    expect(result.status).toBe('completed');
    expect(answersOf(result.messages).map(([callId]) => callId)).toEqual(['call_0', 'call_1']);
    expect(requests).toHaveLength(3);
    expect(JSON.stringify(requests[2].messages)).toContain('Write.');
  });

  it('runs a tool call that follows a hand-off', async () => {
    const id = `tool-after-${key}`;
    withWriter(id);
    replies = [transfer(0), run(1)];
    const result = await turn(id, { prompt: 'delegate' });
    expect(result.status).toBe('completed');
    expect(bashCalls().map(args => args.command)).toEqual(['probe-1']);
    expect(requests).toHaveLength(3);
    expect(JSON.stringify(requests[2].messages)).toContain('probe-1 done');
  });
});

it('runs a call whose id is still held by the answer of a disabled message', async () => {
  const conversationId = 'answer-without-its-call';
  leadFlow(conversationId);
  replies = [{ id: 'call_0', name: encodeToolName('bash', 'run'), args: { command: 'again' } }];
  const result = await settles(runFlow({
    conversationId, flowId: conversationId, source: 'chat', mode: 'conversation', userTurn: true,
    messages: [
      { id: 'u1', role: 'user', content: 'first', timestamp: 1 },
      { id: 't1', role: 'tool', tool_call_id: 'call_0', content: 'first done', timestamp: 1 },
      { id: 'u2', role: 'user', content: 'again', timestamp: 2 },
    ],
  } as Parameters<typeof runFlow>[0]), 20_000);

  expect(result.status).toBe('completed');
  expect(bashCalls().map(args => args.command)).toEqual(['again']);
  expect(requests).toHaveLength(2);
});

it('does not take a hand-off an earlier FLUJO saved twice for an interrupted tool', async () => {
  const conversationId = 'hand-off-saved-twice';
  leadFlow(conversationId);
  const transfer = (id: string, args: string) => ({ id, role: 'assistant', content: null, timestamp: 1,
    tool_calls: [{ id: 'toolu_1', type: 'function', function: { name: 'handoff_to_writer', arguments: args } }] });
  const result = await settles(runFlow({
    conversationId, flowId: conversationId, source: 'chat', mode: 'conversation', userTurn: true,
    messages: [
      { id: 'u1', role: 'user', content: 'delegate', timestamp: 1 }, transfer('a1', '{"prompt":"Go","task":"Brief"}'),
      { id: 't1', role: 'tool', tool_call_id: 'toolu_1', content: 'handed over', timestamp: 1 },
      transfer('copy', '{"task":"Brief","prompt":"Go"}'),
      { id: 'a2', role: 'assistant', content: 'Written.', timestamp: 1 }, { id: 'u2', role: 'user', content: 'thanks', timestamp: 2 },
    ],
  } as Parameters<typeof runFlow>[0]), 20_000);

  expect(result.status).toBe('completed');
  expect(result.messages.map(message => message.id).slice(0, 5)).toEqual(['u1', 'a1', 't1', 'a2', 'u2']);
  expect(result.messages.filter(message => message.role === 'tool')).toHaveLength(1);
  expect(FlowExecutor.conversationStates.get(conversationId)?.recovery?.manualActionRequired).toBeFalsy();
});

it('answers a call an earlier FLUJO left open because another call had the same id, and keeps the ids apart from then on', async () => {
  const conversationId = 'heals-repeated-ids';
  leadFlow(conversationId);
  const asked = (id: string, command: string) => ({ id, role: 'assistant', content: '', timestamp: 1,
    tool_calls: [{ id: 'call_0', type: 'function', function: { name: encodeToolName('bash', 'run'), arguments: JSON.stringify({ command }) } }] });
  const history = [
    { id: 'u1', role: 'user', content: 'first', timestamp: 1 }, asked('a1', 'one'),
    { id: 't1', role: 'tool', tool_call_id: 'call_0', content: 'one done', timestamp: 1 }, asked('a2', 'two'),
  ];
  const send = (text: string) => settles(runFlow({
    conversationId, flowId: conversationId, source: 'chat', mode: 'conversation', userTurn: true,
    messages: [...history, { id: text, role: 'user', content: text, timestamp: 2 }],
  } as Parameters<typeof runFlow>[0]), 20_000);

  expect((await send('go on')).status).toBe('completed');
  const wire = requests[0].messages!;
  expect(wire.flatMap(message => (message.tool_calls ?? []).map(call => call.id))).toEqual(['call_0', 'call_1']);
  expect(wire.flatMap(message => message.role === 'tool' ? [[message.tool_call_id, message.content]] : [])).toEqual([
    ['call_0', 'one done'], ['call_1', INTERRUPTED_TOOL_RESULT_CONTENT],
  ]);
  const logged = projectMessages((await readConversationLog(conversationId))!);
  expect(logged.flatMap(message => (message.tool_calls ?? []).map(call => call.id))).toEqual(['call_0', 'call_1']);
});

it.each([
  ['a helper whose agent can be restored', { flowId: 'research', parentConversationId: 'asker' }, 'The agent "Research" was deleted. Choose another agent, or restore it under "Recently deleted" on the Agents page.'],
  ['a helper whose agent is gone for good', { flowId: 'gone', parentConversationId: 'asker' }, 'The agent of a helper was deleted. Choose another agent for it on the Agents page.'],
  ['the agent of the chat itself', { flowId: 'research' }, 'The agent of this chat was deleted. Choose who answers, then send the message again.'],
])('names who is gone when a run goes on: %s', async (name, fields, says) => {
  await putInTrash({ kind: 'flow', itemId: 'research', label: 'Research', payload: {} });
  const conversationId = name.replaceAll(' ', '-');
  FlowExecutor.conversationStates.set(conversationId, {
    conversationId, title: name, status: 'error', createdAt: 1, updatedAt: 1, source: 'subflow', currentNodeId: 'chat',
    messages: [{ id: 'u1', role: 'user', content: 'Look it up', timestamp: 1 }],
    trackingInfo: { executionId: 'run', startTime: 1, nodeExecutionTracker: [] }, ...fields,
  } as unknown as SharedState);
  const result = await settles(runFlow({ conversationId, source: 'subflow', mode: 'conversation' }), 20_000);
  expect(result).toMatchObject({ status: 'error', error: { message: says } });
});
