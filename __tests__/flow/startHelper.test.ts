/**
 * startHelper (#1706) end to end with stand-in services: a real child
 * conversation of the parent, the parent's AI and apps, a checklist, schema
 * answers asked again in the same conversation, and waiting for a place.
 */
const tasks = new Map<string, Record<string, unknown>>();
jest.mock('@/backend/services/subflowTasks', () => ({
  createTask: jest.fn(async (input: Record<string, unknown>) => {
    const taskId = `task-${tasks.size + 1}`;
    const record = { ...input, version: 1, taskId, uri: `flujo://task/${taskId}`, status: 'working', pollInterval: 2000, createdAt: 1, updatedAt: 1 };
    tasks.set(taskId, record);
    return record;
  }),
  getTask: jest.fn(async (id: string) => tasks.get(id) ?? null),
  patchTask: jest.fn(async (id: string, patch: Record<string, unknown>, options: { ifStatus?: string } = {}) => {
    const current = tasks.get(id);
    if (!current) return null;
    if (options.ifStatus && current.status !== options.ifStatus) return current;
    const next = { ...current, ...patch };
    tasks.set(id, next);
    return next;
  }),
  requestCancel: jest.fn(),
  toTaskHandle: jest.fn(),
  listTasks: jest.fn(async () => []),
}));
jest.mock('@/backend/services/model', () => ({
  modelService: { loadModels: jest.fn(async () => [
    { id: 'm1', name: 'gpt', displayName: 'GPT', ApiKey: '', provider: 'openai' },
    { id: 'm2', name: 'local', displayName: 'Local', ApiKey: '', provider: 'ollama', baseUrl: 'http://localhost:11434/v1' },
    { id: 'm3', name: 'json', displayName: 'Json', ApiKey: '', provider: 'openai', supportedParameters: ['structured_outputs'] },
  ]) },
}));
jest.mock('@/backend/services/model/catalogAdmission', () => ({
  ...jest.requireActual('@/backend/services/model/catalogAdmission'), admitCatalogModel: async (id: string) => ({ model: { id } }),
}));
const askOnce = jest.fn();
jest.mock('@/backend/execution/flow/handlers/ModelHandler', () => ({ ModelHandler: { askOnce: (...args: unknown[]) => askOnce(...args) } }));
jest.mock('@/backend/services/mcp', () => ({
  mcpService: {
    loadServerConfigs: jest.fn(async () => [{ name: 'files' }, { name: 'github' }]),
    listServerTools: jest.fn(async (name: string) => ({ tools: name === 'github' ? [{ name: 'search' }] : [{ name: 'read' }, { name: 'write' }] })),
  },
}));
jest.mock('@/backend/services/flow', () => ({
  flowService: { getFlow: jest.fn(async () => null), loadFlows: jest.fn(async () => []) },
}));
const runFlow = jest.fn();
jest.mock('@/backend/execution/flow/runFlow', () => ({ runFlow: (...args: unknown[]) => runFlow(...args) }));
const publish = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('@/backend/execution/flow/subflowCommunication', () => ({ publishSubflowCompletion: (...args: unknown[]) => publish(...args) }));
jest.mock('@/backend/execution/flow/loadConversationState', () => ({ loadConversationState: jest.fn(async () => undefined) }));
jest.mock('@/backend/execution/flow/engine/ExecutionEventBus', () => ({ executionEventBus: { emitterFor: () => () => undefined } }));

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compileFlowSpec } from '@/utils/shared/flowSpecCompiler';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { setAgentCapacitySettings } from '@/backend/execution/flow/agentCapacityNow';
import { acquireBackgroundPlace } from '@/backend/execution/flow/backgroundPlaces';
import { startHelper } from '@/backend/execution/flow/helperAgents/startHelper';
import {
  _setStatisticsDirForTests,
  flushStatisticsEvents,
  readStatisticsEvents,
} from '@/backend/services/statistics';
import type { SharedState } from '@/backend/execution/flow/types';
import { waitUntil } from '../helpers/waitFor';

const parentFlow = compileFlowSpec({
  name: 'Parent',
  nodes: [
    { key: 'start', type: 'start' },
    { key: 'chat', type: 'process', model: 'm1', servers: [{ name: 'files', tools: ['read', 'write'] }, { name: 'github' }] },
    { key: 'finish', type: 'finish' },
  ],
  edges: [{ from: 'start', to: 'chat' }, { from: 'chat', to: 'finish' }],
}, { models: [{ id: 'm1' }, { id: 'm2' }], servers: [{ name: 'files' }, { name: 'github' }], serverTools: { files: ['read', 'write'], github: ['search'] } }).flow!;

function seedParent(overrides: Partial<SharedState> = {}): SharedState {
  const state = {
    conversationId: 'parent', flowId: parentFlow.id, flowSnapshot: parentFlow, currentNodeId: 'chat', status: 'running',
    logicalRunId: 'run-1', runDepth: 0, messages: [], requireApproval: true, ...overrides,
  } as unknown as SharedState;
  getConversationStates().set('parent', state);
  return state;
}

const answer = (outputText: string, tokens = 10) => ({ status: 'completed', outputText, usage: { promptTokens: tokens, completionTokens: tokens / 2, totalTokens: tokens * 1.5, costUsd: 0 } });

beforeEach(() => {
  tasks.clear();
  runFlow.mockReset();
  publish.mockClear();
  getConversationStates().clear();
  setAgentCapacitySettings({ maxHelpers: 4 });
});
afterAll(() => setAgentCapacitySettings({}));

it('runs a real child of the parent with the parent step\'s AI and apps, and a checklist', async () => {
  const parent = seedParent();
  runFlow.mockResolvedValue(answer('found three files'));
  const states: string[] = [];
  const result = await startHelper({ parentConversationId: 'parent', prompt: 'look around', label: 'Scout', checklist: ['list files', 'report'] },
    { onProgress: (event) => states.push(event.state) });

  expect(result).toMatchObject({ status: 'completed', text: 'found three files', usage: { inputTokens: 10, outputTokens: 5 } });
  const input = runFlow.mock.calls[0][0];
  expect(input).toMatchObject({
    prompt: 'look around', todos: ['list files', 'report'], source: 'subflow', mode: 'conversation', parentRunId: 'parent',
    conversationId: result.childConversationId, approvalConversationId: 'parent', requireApproval: 'ask', depth: 1, title: 'Scout',
  });
  const step = input.flowDefinition.nodes.find((node: { type: string }) => node.type === 'process');
  expect(step.data.properties).toMatchObject({ boundModel: 'm1', enableTodoTool: true });
  expect(input.flowDefinition.nodes.filter((node: { type: string }) => node.type === 'mcp')).toHaveLength(2);
  expect(states).toEqual(expect.arrayContaining(['running', 'completed']));
  expect(tasks.get(result.taskId!)).toMatchObject({ status: 'completed', originConversationId: 'parent', originLogicalRunId: 'run-1', helper: { label: 'Scout', deliverToParent: true } });
  expect(parent.launchedTaskIds).toEqual([result.taskId]);
  expect(publish).toHaveBeenCalledTimes(1);
});

it('uses another AI and fewer apps when asked, and keeps the result for the caller', async () => {
  seedParent();
  runFlow.mockResolvedValue(answer('ok'));
  const result = await startHelper({ parentConversationId: 'parent', prompt: 'p', model: 'Local', apps: [{ server: 'files', tools: ['read'] }], deliverToParent: false });
  expect(result.status).toBe('completed');
  const definition = runFlow.mock.calls[0][0].flowDefinition;
  expect(definition.nodes.find((node: { type: string }) => node.type === 'process').data.properties.boundModel).toBe('m2');
  expect(definition.nodes.filter((node: { type: string }) => node.type === 'mcp').map((node: { data: { properties: { enabledTools: string[] } } }) => node.data.properties.enabledTools)).toEqual([['read']]);
  expect(publish).not.toHaveBeenCalled();
});

it('starts after the parent step\'s AI and one of its apps were deleted, with what is left', async () => {
  seedParent({ flowSnapshot: compileFlowSpec({
    name: 'Parent',
    nodes: [
      { key: 'start', type: 'start' },
      { key: 'chat', type: 'process', model: 'gone', servers: [{ name: 'files', tools: ['read'] }, { name: 'deleted-app' }] },
      { key: 'finish', type: 'finish' },
    ],
    edges: [{ from: 'start', to: 'chat' }, { from: 'chat', to: 'finish' }],
  }, { models: [{ id: 'gone' }], servers: [{ name: 'files' }, { name: 'deleted-app' }], serverTools: { files: ['read'], 'deleted-app': ['x'] } }).flow! });
  runFlow.mockResolvedValue(answer('ok'));
  const parentFlowNow = getConversationStates().get('parent')!.flowSnapshot!;
  getConversationStates().get('parent')!.currentNodeId = parentFlowNow.nodes.find((node) => node.type === 'process')!.id;
  expect(await startHelper({ parentConversationId: 'parent', prompt: 'p' })).toMatchObject({ status: 'completed' });
  const { nodes } = runFlow.mock.calls[0][0].flowDefinition;
  expect(nodes.find((node: { type: string }) => node.type === 'process').data.properties.boundModel).toBe('m1');
  expect(nodes.filter((node: { type: string }) => node.type === 'mcp').map((node: { data: { properties: { boundServer: string } } }) => node.data.properties.boundServer)).toEqual(['files']);
  expect(await startHelper({ parentConversationId: 'parent', prompt: 'p', model: 'gone' })).toMatchObject({ status: 'failed' });
});

it('refuses apps the parent step does not have, before any child starts', async () => {
  seedParent();
  const result = await startHelper({ parentConversationId: 'parent', prompt: 'p', apps: [{ server: 'mail' }] });
  expect(result).toMatchObject({ status: 'failed', error: expect.stringContaining('"mail"') });
  expect(runFlow).not.toHaveBeenCalled();
});

it('asks again in the same conversation until the answer matches the schema', async () => {
  seedParent();
  runFlow
    .mockResolvedValueOnce(answer('I think yes'))
    .mockResolvedValueOnce(answer('{"verdict":"maybe"}'))
    .mockResolvedValueOnce(answer('{"verdict":"yes"}'));
  const schema = { type: 'object', properties: { verdict: { type: 'string', enum: ['yes', 'no'] } }, required: ['verdict'] };
  const result = await startHelper({ parentConversationId: 'parent', prompt: 'judge', outputSchema: schema });
  expect(result).toMatchObject({ status: 'completed', json: { verdict: 'yes' }, usage: { inputTokens: 30 } });
  expect(runFlow).toHaveBeenCalledTimes(3);
  const retry = runFlow.mock.calls[1][0];
  expect(retry).toMatchObject({ resumeAsNewTurn: true, conversationId: result.childConversationId });
  expect(retry.messages[0].content).toContain('did not match the required JSON Schema');
  expect(retry.prompt).toBeUndefined();
});

it('counts the question for a fixed form of answer for the helper\'s run', async () => {
  seedParent();
  runFlow.mockResolvedValue({ ...answer('Yes.'), runId: 'helper-run' });
  askOnce.mockResolvedValue({ success: true, value: { content: '{"a":1}' } });
  const outputSchema = { type: 'object', properties: { a: { type: 'number' } }, required: ['a'] };
  expect(await startHelper({ parentConversationId: 'parent', prompt: 'p', model: 'Json', outputSchema })).toMatchObject({ status: 'completed', json: { a: 1 } });
  expect(askOnce).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ outputSchema, runId: 'helper-run' }));
});

it('continues past five different invalid answers until one matches', async () => {
  seedParent();
  for (let attempt = 0; attempt < 6; attempt++) runFlow.mockResolvedValueOnce(answer(`not json ${attempt}`));
  runFlow.mockResolvedValueOnce(answer('{"a":7}'));
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
  try {
    const pending = startHelper({ parentConversationId: 'parent', prompt: 'judge', outputSchema: { type: 'object', properties: { a: { type: 'number' } }, required: ['a'] } });
    await jest.advanceTimersByTimeAsync(2_900);
    expect(runFlow).toHaveBeenCalledTimes(3);
    await jest.advanceTimersByTimeAsync(31_000);
    expect(await pending).toMatchObject({ status: 'completed', json: { a: 7 } });
  } finally {
    jest.useRealTimers();
  }
  expect(runFlow).toHaveBeenCalledTimes(7);
});

it('ends a schema correction circle when the same invalid answer returns again', async () => {
  seedParent();
  runFlow.mockResolvedValue(answer('still prose'));
  const result = await startHelper({ parentConversationId: 'parent', prompt: 'judge', outputSchema: { type: 'object', properties: { a: { type: 'number' } }, required: ['a'] } });
  expect(result).toMatchObject({ status: 'failed', error: expect.stringContaining('same invalid answer') });
  expect(runFlow).toHaveBeenCalledTimes(2);
});

it('waits for a free place and says so, then runs', async () => {
  seedParent();
  setAgentCapacitySettings({ maxHelpers: 1 });
  const holder = await acquireBackgroundPlace({ owner: 'someone-else' });
  runFlow.mockResolvedValue(answer('done after waiting'));
  const states: string[] = [];
  const pending = startHelper({ parentConversationId: 'parent', prompt: 'p' }, { onProgress: (event) => states.push(event.state) });
  await waitUntil(() => states.includes('waiting'));
  expect(runFlow).not.toHaveBeenCalled();
  holder.release();
  expect(await pending).toMatchObject({ status: 'completed', text: 'done after waiting' });
});

it('stops with its caller', async () => {
  seedParent();
  runFlow.mockImplementation((input: { abortSignal: AbortSignal }) => new Promise((resolve) => {
    input.abortSignal.addEventListener('abort', () => resolve({ status: 'error', outputText: '', error: { message: 'cancelled' } }));
  }));
  const controller = new AbortController();
  const pending = startHelper({ parentConversationId: 'parent', prompt: 'p', signal: controller.signal });
  await waitUntil(() => runFlow.mock.calls.length > 0);
  controller.abort();
  expect(await pending).toMatchObject({ status: 'cancelled' });
});

it('does not run when its caller stopped while it was being prepared or held back', async () => {
  seedParent();
  const controller = new AbortController();
  const pending = startHelper({ parentConversationId: 'parent', prompt: 'p', signal: controller.signal });
  controller.abort();
  expect(await pending).toMatchObject({ status: 'cancelled' });

  const later = new AbortController();
  expect(await startHelper({
    parentConversationId: 'parent', prompt: 'p', signal: later.signal,
    heldBack: async () => later.abort(),
  })).toMatchObject({ status: 'cancelled' });
  expect(runFlow).not.toHaveBeenCalled();
});

it('refuses a Persona parent and an unknown parent', async () => {
  seedParent({ personaAttribution: { personaId: 'p', activityId: 'a' } } as Partial<SharedState>);
  expect(await startHelper({ parentConversationId: 'parent', prompt: 'p' })).toMatchObject({ status: 'failed' });
  expect(await startHelper({ parentConversationId: 'nobody', prompt: 'p' })).toMatchObject({ status: 'failed' });
});

it('hands the child conversation its own model settings, on its first and on its next turns (#1889)', async () => {
  seedParent();
  runFlow.mockResolvedValue(answer('ok'));
  await startHelper({ parentConversationId: 'parent', prompt: 'p', childConversationId: 'member-1', modelOverrides: { reasoningEffort: 'high' }, deliverToParent: false });
  await startHelper({ parentConversationId: 'parent', prompt: 'again', childConversationId: 'member-1', continueConversation: true, modelOverrides: null, deliverToParent: false });
  await startHelper({ parentConversationId: 'parent', prompt: 'plain', deliverToParent: false });
  expect(runFlow.mock.calls[0][0]).toMatchObject({ conversationId: 'member-1', prompt: 'p', modelOverrides: { reasoningEffort: 'high' } });
  expect(runFlow.mock.calls[1][0]).toMatchObject({ conversationId: 'member-1', resumeAsNewTurn: true, modelOverrides: null });
  expect(runFlow.mock.calls[2][0]).not.toHaveProperty('modelOverrides');
});

it('records subflow.invocation with the underlying provider or schema error class when a helper fails', async () => {
  const statsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-starthelper-stats-'));
  const previousDir = _setStatisticsDirForTests(statsDir);
  try {
    seedParent();
    runFlow.mockResolvedValueOnce({
      status: 'error',
      runId: 'helper-429-run',
      outputText: '',
      error: { message: '429 Too Many Requests', details: { message: '429 Too Many Requests', status: 429 }, statusCode: 429 },
      sharedState: {},
    });
    const rateLimited = await startHelper({ parentConversationId: 'parent', prompt: 'p', label: 'Scout 429' });
    expect(rateLimited.status).toBe('failed');

    runFlow.mockResolvedValue(answer('still prose'));
    const badSchema = await startHelper({
      parentConversationId: 'parent',
      prompt: 'judge',
      label: 'Scout Schema',
      outputSchema: { type: 'object', properties: { a: { type: 'number' } }, required: ['a'] },
    });
    expect(badSchema.status).toBe('failed');
    await flushStatisticsEvents();

    const today = new Date().toISOString().slice(0, 10);
    const invocations = (await readStatisticsEvents(today)).filter(e => e.type === 'subflow.invocation');
    expect(invocations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        subflow: expect.objectContaining({ name: 'Scout 429' }),
        outcome: 'error',
        errorClass: 'rate_limit',
      }),
      expect.objectContaining({
        subflow: expect.objectContaining({ name: 'Scout Schema' }),
        outcome: 'error',
        errorClass: 'validation',
      }),
    ]));
  } finally {
    await flushStatisticsEvents();
    _setStatisticsDirForTests(previousDir);
    await fs.rm(statsDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
