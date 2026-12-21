/**
 * Comparisons measure score and cost (#1701): split tokens, money only from labelled
 * sources, repeats, a case's run source, replies in order, and FLUJO's own tools running
 * for real while MCP tools answer from the case.
 *
 * Everything real runs here except the MCP layer, against a loopback provider that
 * plays a script per model, turn by turn.
 */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Flow, FlowNode } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import type { HarnessComparison } from '@/shared/types/harnessComparison';
import { StorageKey } from '@/shared/types/storage';

const mockRealToolCall = jest.fn();
const mockFlows = new Map<string, Flow>();
let mockModels: Model[] = [];
jest.mock('@/backend/services/mcp', () => {
  const known: Record<string, unknown> = {
    // The real callTool answers from the evaluation scope when one is active. Reaching
    // the line after that check would be a real tool call.
    callTool: async (server: string, tool: string, args: Record<string, unknown>) => {
      const scope = jest.requireActual('@/backend/services/harness/executionScope');
      if (scope.getHarnessExecution()) {
        return { success: true, data: { content: [{ type: 'text', text: scope.replayHarnessTool(`${server}::${tool}`, args) }] } };
      }
      mockRealToolCall(server, tool);
      return { success: true, data: {} };
    },
    loadServerConfigs: async () => [{ name: 'srv' }],
    setNodeRoots: () => undefined,
    getClient: () => ({}),
    getClientGeneration: () => 0,
    getToolSchemaHash: () => undefined,
  };
  return { mcpService: new Proxy(known, { get: (target, name: string) => target[name] ?? (async () => ({})) }) };
});
jest.mock('@/backend/services/flow', () => ({
  flowService: {
    getFlow: async (id: string) => mockFlows.get(id) ?? null,
    loadFlows: async () => [...mockFlows.values()],
  },
}));
jest.mock('@/backend/services/model', () => ({
  modelService: {
    getModel: async (id: string) => mockModels.find((model) => model.id === id) ?? null,
    loadModels: async () => mockModels,
    resolveAndDecryptApiKey: async () => 'loopback-fixture-key',
  },
}));
jest.mock('@/backend/execution/flow/validateFlowForRun', () => ({
  validateFlowForRun: async () => ({ isRunnable: true, issues: [] }),
  validateFlowObjectForRun: async () => ({ isRunnable: true, issues: [] }),
}));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => undefined) }));
jest.mock('@/utils/encryption/secure', () => ({
  ...jest.requireActual('@/utils/encryption/secure'),
  isEncryptionLocked: jest.fn(async () => false),
}));

import { GET as itemGet } from '@/app/api/harness/comparisons/[id]/route';
import { POST as listPost } from '@/app/api/harness/comparisons/route';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { ToolHandler } from '@/backend/execution/flow/handlers/ToolHandler';
import { encodeToolName } from '@/backend/execution/flow/handlers/toolNamespace';
import { harnessComparisonFinished } from '@/backend/services/harness/comparison';
import { callCost, costPerPassed, FIRST_QUIET_ALLOWANCE_MS, watchQuiet } from '@/backend/services/harness/comparisonTools';
import { saveItem } from '@/utils/storage/backend';

jest.setTimeout(60_000);

const FETCH_TOOL = encodeToolName('srv', 'fetch_hours');

type Turn = { call?: { name: string; args?: Record<string, unknown> }; say?: string };

function node(id: string, type: string, properties: Record<string, unknown> = {}): FlowNode {
  return { id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } } as FlowNode;
}

function stepFlow(id: string, boundModel: string, properties: Record<string, unknown> = {}): Flow {
  const flow = {
    id,
    name: id,
    nodes: [
      node('start', 'start'),
      node('process', 'process', { boundModel, promptTemplate: 'Answer.', ...properties }),
      node('tools', 'mcp', { boundServer: 'srv', enabledTools: ['fetch_hours', 'send_it'] }),
    ],
    edges: [
      { id: 'to-process', source: 'start', target: 'process', data: { edgeType: 'standard' } },
      { id: 'to-tools', source: 'process', target: 'tools', data: { edgeType: 'mcp' } },
    ],
  } as unknown as Flow;
  mockFlows.set(id, flow);
  return flow;
}

describe('comparisons measure score and cost', () => {
  let server: Server;
  let dataDir: string;
  let previousDataDir: string | undefined;
  let requests: Array<{ model: string; messages: Array<{ role: string; content: unknown; tool_calls?: unknown[] }> }> = [];
  /** What each model does on each turn; the last turn repeats. */
  let script: Record<string, Turn[]> = {};

  beforeAll(async () => {
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      request.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        requests.push(body);
        const turns = script[body.model] ?? [{ say: 'no script' }];
        const turnIndex = body.messages.filter((message: { role: string }) => message.role === 'assistant').length;
        const turn = turns[Math.min(turnIndex, turns.length - 1)];
        const calls = turn.call
          ? [{ id: `call_${turnIndex}`, index: 0, type: 'function', function: { name: turn.call.name, arguments: JSON.stringify(turn.call.args ?? {}) } }]
          : undefined;
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({
          id: 'c',
          object: 'chat.completion',
          created: 1,
          model: body.model,
          choices: [{
            index: 0,
            finish_reason: calls ? 'tool_calls' : 'stop',
            logprobs: null,
            message: { role: 'assistant', content: calls ? null : turn.say, refusal: null, ...(calls ? { tool_calls: calls } : {}) },
          }],
          usage: body.model === 'billed'
            ? { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_tokens_details: { cached_tokens: 40, cache_write_tokens: 10 }, cost: 0.0012 }
            : { prompt_tokens: 50, completion_tokens: 5, total_tokens: 55 },
        }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    mockModels = ['billed', 'unbilled'].map((id) => ({
      id, name: id, provider: 'openai', adapter: 'openai', ApiKey: 'loopback-fixture-key', baseUrl,
    } as Model));
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(async () => {
    previousDataDir = process.env.FLUJO_DATA_DIR;
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-comparison-usage-'));
    process.env.FLUJO_DATA_DIR = dataDir;
    await fs.mkdir(path.join(dataDir, 'workspaces', 'default-workspace', 'db'), { recursive: true });
    await saveItem(StorageKey.MODELS, mockModels);
    requests = [];
    script = {};
    mockRealToolCall.mockReset();
    mockFlows.clear();
    FlowExecutor.clearFlowCache();
    jest.spyOn(ToolHandler, 'processMCPNodes').mockImplementation(async () => ({
      success: true,
      value: { availableTools: [
        { name: 'fetch_hours', description: 'Opening hours of the shop for a given day.' },
        { name: 'send_it', description: 'Send a parcel.' },
      ].map(({ name, description }) => ({
        name: encodeToolName('srv', name), originalName: name, server: 'srv', description,
        inputSchema: { type: 'object', properties: {} },
      })) },
    }));
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    if (previousDataDir === undefined) delete process.env.FLUJO_DATA_DIR;
    else process.env.FLUJO_DATA_DIR = previousDataDir;
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
  });

  const post = (body: unknown) => listPost(new Request('http://localhost/api/harness/comparisons?workspace=default-workspace', {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
  }) as never);
  const read = async (id: string) => (await itemGet(
    new Request(`http://localhost/api/harness/comparisons/${id}?workspace=default-workspace`) as never,
    { params: Promise.resolve({ id }) },
  )).json() as Promise<HarnessComparison>;
  const compare = async (input: Record<string, unknown>) => {
    const id = randomUUID();
    const response = await post({ id, input: { name: 'Test', ...input } });
    expect(response.status).toBe(201);
    await harnessComparisonFinished(id);
    return read(id);
  };

  it('runs a scheduled case three times with split tokens and the cost the provider reported', async () => {
    stepFlow('assistant', 'billed');
    script.billed = [{ say: 'All done.' }];

    const done = await compare({
      variants: [{ flowId: 'assistant' }],
      repeats: 3,
      cases: [{ id: 'nightly', group: 'F0', source: 'schedule', input: 'Run the nightly report.', required: ['done'] }],
    });

    expect(done.status).toBe('completed');
    expect(done.results.map((result) => [result.repeat, result.source, result.status])).toEqual([
      [1, 'schedule', 'passed'], [2, 'schedule', 'passed'], [3, 'schedule', 'passed'],
    ]);
    expect(done.results[0].usage).toEqual({ input: 100, output: 20, cacheRead: 40, cacheWrite: 10, callsWithoutUsage: 0 });
    expect(done.results[0].cost).toEqual({ usd: 0.0012, calls: { 'provider-reported': 1 } });
    expect(done.results[0].sentChars!.system).toBeGreaterThan(0);
    const [summary] = done.summary;
    expect(summary).toMatchObject({ passed: 3, groups: { F0: { passed: 3, failed: 0, errors: 0 } } });
    expect(summary.usage).toEqual({ input: 300, output: 60, cacheRead: 120, cacheWrite: 30, callsWithoutUsage: 0 });
    expect(summary.cost!.usd).toBeCloseTo(0.0036, 10);
    expect(summary.costPerPassed).toBeCloseTo(0.0012, 10);
  });

  it('runs a variant at Light or Full guidance without saving it, side by side on the same cases (#1701)', async () => {
    stepFlow('assistant', 'billed');
    script.billed = [{ say: 'All done.' }];

    const done = await compare({
      variants: [{ flowId: 'assistant', guidance: 'full', label: 'Full' }, { flowId: 'assistant', guidance: 'light', label: 'Light' }],
      cases: [{ id: 'report', input: 'Run the report.', required: ['done'] }],
    });

    expect(done.status).toBe('completed');
    const system = (index: number) => JSON.stringify(requests[index].messages.filter((message) => message.role === 'system'));
    expect(system(0)).toContain('Answer the current user request, then stop.');
    expect(system(1)).toContain('Do not invent user messages, tool results or review rounds.');
    expect(system(1)).not.toContain('then stop');
    expect(done.summary.map((variant) => variant.guidance)).toEqual(['full', 'light']);
    expect(done.results[1].sentChars!.system).toBeLessThan(done.results[0].sentChars!.system);
    expect(mockModels.every((model) => model.guidance === undefined)).toBe(true);
  });

  it('finds a deferred tool for real, calls it, and gets the case replies in order', async () => {
    stepFlow('assistant', 'unbilled', { toolLoading: 'on-demand' });
    script.unbilled = [
      { call: { name: 'search_tools', args: { query: 'opening hours' } } },
      { call: { name: FETCH_TOOL } },
      { call: { name: FETCH_TOOL } },
      { call: { name: FETCH_TOOL } },
      { say: 'The shop is open.' },
    ];

    const done = await compare({
      variants: [{ flowId: 'assistant' }],
      maxModelCallsPerCase: 10,
      cases: [{
        id: 'poll', source: 'schedule', input: 'Wait until the hours are known.',
        expectedTools: ['search_tools', 'fetch_hours'],
        toolResults: { fetch_hours: ['still loading', 'still loading', 'open 8 to 18'] },
      }],
    });

    const [result] = done.results;
    expect(result).toMatchObject({ status: 'passed', toolCalls: { search_tools: 1, fetch_hours: 3 }, modelCalls: 5 });
    expect(mockRealToolCall).not.toHaveBeenCalled();
    const toolMessages = requests.at(-1)!.messages.filter((message) => message.role === 'tool').map((message) => String(message.content));
    // The search ran for real: it found the tool's description in the step's catalog.
    expect(toolMessages[0]).toContain('Opening hours of the shop');
    expect(toolMessages.slice(1).map((content) => content.match(/still loading|open 8 to 18/)?.[0])).toEqual([
      'still loading', 'still loading', 'open 8 to 18',
    ]);
    // A provider that reports no cost reads as unknown, never as 0.
    expect(result.cost).toEqual({ usd: null, calls: { unknown: 5 } });
    expect(done.summary[0].costPerPassed).toBeNull();
  });

  it('allows any positive call budget, as a step has no round limit of its own', async () => {
    stepFlow('assistant', 'unbilled');
    script.unbilled = [{ say: 'Fine.' }];
    const id = randomUUID();
    const none = await post({ id, input: { name: 'Test', variants: [{ flowId: 'assistant' }], cases: [{ input: 'Hi' }], maxModelCallsPerCase: 0 } });
    expect(none.status).toBe(400);
    const done = await compare({ variants: [{ flowId: 'assistant' }], cases: [{ input: 'Hi' }], maxModelCallsPerCase: 5_000 });
    expect(done.results[0].status).toBe('passed');
  });
});

describe('where a cost figure comes from', () => {
  const model = (provider: Model['provider']) => ({ id: provider, name: provider, provider } as Model);

  it('labels every source and never turns a missing figure into 0', () => {
    expect(callCost({ model: model('openrouter'), usage: { cost: 0.5 } })).toEqual({ source: 'provider-reported', usd: 0.5 });
    expect(callCost({ model: model('claude-subscription'), usage: {}, sdkEstimateUsd: 0.25 })).toEqual({ source: 'sdk-estimate', usd: 0.25 });
    expect(callCost({ model: model('codex'), usage: {} })).toEqual({ source: 'subscription' });
    expect(callCost({ model: model('ollama'), usage: {} })).toEqual({ source: 'local', usd: 0 });
    expect(callCost({ model: model('anthropic'), usage: { prompt_tokens: 3 } })).toEqual({ source: 'unknown' });
    expect(callCost({ model: model('litellm'), usage: {} })).toEqual({ source: 'unknown' });
  });

  it('gives a cost per passed run only when every call had a dollar figure', () => {
    expect(costPerPassed({ usd: 1, calls: { 'provider-reported': 4 } }, 2)).toBe(0.5);
    expect(costPerPassed({ usd: 0, calls: { local: 4 } }, 2)).toBe(0);
    expect(costPerPassed({ usd: 1, calls: { 'provider-reported': 3, unknown: 1 } }, 2)).toBeNull();
    expect(costPerPassed({ usd: null, calls: { subscription: 4 } }, 2)).toBeNull();
    expect(costPerPassed({ usd: 1, calls: { 'provider-reported': 4 } }, 0)).toBeNull();
  });
});

describe('a case that has gone quiet', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('stops only after nothing happened for the allowance, which grows with the slowest reply seen', () => {
    const record = { longestMs: 0 };
    const quiet = jest.fn();
    const first = watchQuiet(record, quiet);
    // A slow model that keeps answering is never cut off, however long the case runs.
    for (let i = 0; i < 5; i++) {
      jest.advanceTimersByTime(FIRST_QUIET_ALLOWANCE_MS - 1_000);
      first.activity();
    }
    expect(quiet).not.toHaveBeenCalled();
    first.stop();

    // The next case may stay quiet three times as long as the longest stretch seen.
    record.longestMs = 100_000;
    const second = watchQuiet(record, quiet);
    jest.advanceTimersByTime(299_000);
    expect(quiet).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1_000);
    expect(quiet).toHaveBeenCalledWith(300_000);
    second.stop();
  });
});
