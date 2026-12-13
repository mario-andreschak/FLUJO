/**
 * #1783: a run started by another app (`flujo: false`, e.g. /v1/chat/completions
 * without `metadata.flujo`) must never hang on a tool call.
 *
 * - FLUJO's own tool sets (#1706: Ultracode's run_workflow and workflow_control,
 *   an Ultrateam's team tools) run inside FLUJO for this caller too; the caller
 *   has no way to run them.
 * - A call FLUJO does not know is handed to the caller as text, and the turn
 *   ends: status `completed` and a `run:done` event, so the answer closes.
 *
 * Real nodes, runFlow and the OpenAI adapter against a loopback provider that
 * asks for the tools; only the MCP layer is replaced.
 */
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Flow, FlowNode } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { StorageKey } from '@/shared/types/storage';

jest.mock('@/backend/services/mcp', () => {
  const known: Record<string, unknown> = {
    callTool: async () => ({ success: true, data: { content: [{ type: 'text', text: 'done' }] } }),
    loadServerConfigs: async () => [],
    getClient: () => ({}),
    getClientGeneration: () => 0,
    getToolSchemaHash: () => undefined,
  };
  return { mcpService: new Proxy(known, { get: (target, name: string) => target[name] ?? (async () => ({})) }) };
});
let mockBaseUrl = '';
jest.mock('@/backend/services/flow', () => ({
  flowService: { getFlow: async () => null, loadFlows: async () => [] },
}));
jest.mock('@/backend/services/model', () => ({
  modelService: {
    getModel: async (id: string): Promise<Model> => ({
      id, name: 'outside-fixture', provider: 'openai', adapter: 'openai', ApiKey: '', baseUrl: mockBaseUrl,
    }),
    loadModels: async () => [{ id: 'outside-model', name: 'outside-fixture' }],
    resolveAndDecryptApiKey: async () => 'loopback-fixture-key',
  },
}));
jest.mock('@/backend/execution/flow/validateFlowForRun', () => ({
  validateFlowForRun: async () => ({ isRunnable: true, issues: [] }),
  validateFlowObjectForRun: async () => ({ isRunnable: true, issues: [] }),
}));

import { runFlow } from '@/backend/execution/flow/runFlow';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { registerToolSet } from '@/backend/execution/flow/toolSets';
import { saveItem } from '@/utils/storage/backend';

jest.setTimeout(30_000);

const SET = 'outside-caller-fixture';
const SET_TOOL = 'fixture_run_workflow';
const executeSetTool = jest.fn();

function node(id: string, type: string, properties: Record<string, unknown> = {}): FlowNode {
  return { id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } } as FlowNode;
}

function flowWith(id: string): Flow {
  return {
    id,
    name: id,
    nodes: [
      node('start', 'start'),
      node('process', 'process', { boundModel: 'outside-model', promptTemplate: 'Work.', toolSets: [SET] }),
    ],
    edges: [{ id: 'to-process', source: 'start', target: 'process', data: { edgeType: 'standard' } }],
  } as unknown as Flow;
}

let server: Server;
let requests: Array<{ tools?: Array<{ function?: { name?: string } }> }> = [];
let plannedCalls: string[] = [];
let releaseSet: () => void;

function answer(response: ServerResponse, body: Record<string, unknown>) {
  const firstTurn = requests.length === 1;
  const toolCalls = firstTurn
    ? plannedCalls.map((name, index) => ({ id: `call_${index}`, index, type: 'function', function: { name, arguments: '{"task":"build it"}' } }))
    : undefined;
  const message = { role: 'assistant', content: firstTurn ? null : 'all done', refusal: null, ...(toolCalls ? { tool_calls: toolCalls } : {}) };
  const finishReason = firstTurn ? 'tool_calls' : 'stop';
  const completion = { id: 'c', object: 'chat.completion', created: 1, model: 'outside-fixture' };
  if (body.stream) {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.write(`data: ${JSON.stringify({ ...completion, object: 'chat.completion.chunk',
      choices: [{ index: 0, finish_reason: null, delta: { role: 'assistant', content: message.content, ...(toolCalls ? { tool_calls: toolCalls } : {}) } }] })}\n\n`);
    response.end(`data: ${JSON.stringify({ ...completion, object: 'chat.completion.chunk',
      choices: [{ index: 0, finish_reason: finishReason, delta: {} }] })}\n\ndata: [DONE]\n\n`);
  } else {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ ...completion, choices: [{ index: 0, finish_reason: finishReason, logprobs: null, message }] }));
  }
}

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      requests.push(body);
      answer(response, body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  mockBaseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  await saveItem(StorageKey.MODELS, [{ id: 'outside-model', name: 'outside-fixture', provider: 'openai', adapter: 'openai', ApiKey: '', baseUrl: mockBaseUrl }]);
  releaseSet = registerToolSet(SET, {
    tools: () => [{ name: SET_TOOL, description: 'Runs a workflow inside FLUJO.', inputSchema: { type: 'object', properties: { task: { type: 'string' } } } }],
    execute: (...args) => executeSetTool(...args),
  });
});

afterAll(async () => {
  releaseSet();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  requests = [];
  executeSetTool.mockReset().mockResolvedValue({ success: true, data: { started: 'workflow-1' } });
  FlowExecutor.clearFlowCache();
});

afterEach(() => {
  FlowExecutor.conversationStates.clear();
});

async function startOutside(conversationId: string) {
  const emit = jest.fn();
  const result = await runFlow({
    conversationId,
    flowDefinition: flowWith(conversationId),
    prompt: 'Please work.',
    source: 'api',
    mode: 'conversation',
    flujo: false,
    userTurn: true,
    emit,
  });
  const done = emit.mock.calls.map(([event]) => event).filter((event) => event?.type === 'run:done');
  return { result, done };
}

it('runs FLUJO\'s own tool-set tool inside FLUJO for an outside caller, then finishes the turn', async () => {
  plannedCalls = [SET_TOOL];
  const { result, done } = await startOutside('outside-set-tool');

  expect(requests[0].tools?.map((tool) => tool.function?.name)).toContain(SET_TOOL);
  expect(executeSetTool).toHaveBeenCalledTimes(1);
  expect(executeSetTool.mock.calls[0].slice(0, 2)).toEqual([SET_TOOL, { task: 'build it' }]);
  expect(requests).toHaveLength(2);
  expect(result.status).toBe('completed');
  expect(result.outputText).toBe('all done');
  expect(done).toEqual([expect.objectContaining({ status: 'completed' })]);
});

it('hands a call it does not know to the caller and ends the turn instead of hanging', async () => {
  plannedCalls = ['caller_lookup'];
  const { result, done } = await startOutside('outside-caller-tool');

  expect(executeSetTool).not.toHaveBeenCalled();
  expect(requests).toHaveLength(1);
  expect(result.status).toBe('completed');
  expect(result.outputText).toContain('<caller_lookup>');
  expect(done).toEqual([expect.objectContaining({ status: 'completed' })]);
  expect(FlowExecutor.conversationStates.get('outside-caller-tool')?.status).toBe('completed');
});
