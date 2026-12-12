/**
 * The #1701 eval case set runs through real comparisons (#1701 plan PR 5).
 *
 * The runner's dry run needs a throwaway FLUJO; this runs the same check in-process: the
 * real comparison service, engine and MCP service against the case set's stand-in tool
 * server, with a stand-in model that plays every case perfectly. Every case must pass, so
 * a case, a flow or the stand-ins that cannot pass are caught here, not in a paid round.
 */
import { promises as fs } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Model } from '@/shared/types/model';
import type { Flow } from '@/shared/types/flow';
import { StorageKey } from '@/shared/types/storage';

let mockModels: Model[] = [];
const mockFlows = new Map<string, Flow>();
jest.mock('@/backend/services/model', () => ({
  modelService: {
    getModel: async (id: string) => mockModels.find((model) => model.id === id) ?? null,
    loadModels: async () => mockModels,
    resolveAndDecryptApiKey: async () => 'loopback-fixture-key',
  },
}));
jest.mock('@/backend/services/flow', () => ({
  flowService: { getFlow: async (id: string) => mockFlows.get(id) ?? null, loadFlows: async () => [...mockFlows.values()] },
}));
jest.mock('@/utils/encryption/secure', () => ({ ...jest.requireActual('@/utils/encryption/secure'), isEncryptionLocked: jest.fn(async () => false) }));

import { mcpService } from '@/backend/services/mcp';
import { createHarnessComparison, getHarnessComparison, harnessComparisonFinished } from '@/backend/services/harness/comparison';
import { saveItem } from '@/utils/storage/backend';

jest.setTimeout(300_000);

type ScriptModule = Record<string, (...args: never[]) => unknown>;
const script = async (name: string): Promise<ScriptModule> => import(path.join(process.cwd(), 'scripts', 'harness-eval', name));

describe('the unhobble-core case set', () => {
  let dataDir: string;
  let previousDataDir: string | undefined;
  let model: Server;
  let stub: { url: string; calls: () => number; close: () => Promise<void> };

  afterAll(async () => {
    await mcpService.disconnectServer('eval').catch(() => undefined);
    await stub?.close();
    model?.closeAllConnections();
    await new Promise<void>((resolve) => (model ? model.close(() => resolve()) : resolve()));
    if (previousDataDir === undefined) delete process.env.FLUJO_DATA_DIR;
    else process.env.FLUJO_DATA_DIR = previousDataDir;
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
  });

  it('passes every case with a model that plays it perfectly, and no tool call reaches the server', async () => {
    previousDataDir = process.env.FLUJO_DATA_DIR;
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-eval-case-set-'));
    process.env.FLUJO_DATA_DIR = dataDir;
    await fs.mkdir(path.join(dataDir, 'workspaces', 'default-workspace', 'db'), { recursive: true });
    const { loadCaseSet, comparisonCases, flowsOf } = await script('cases.mjs');
    const { evalFlows, serverTools, flowIdFor, subagentFlows, SERVER_NAME } = await script('flows.mjs') as ScriptModule & { SERVER_NAME: string };
    const { startStubMcp, oracleTurn } = await script('stubs.mjs');
    const caseSet = loadCaseSet() as { cases: Array<{ id: string; flow: string }> };
    const cases = caseSet.cases.map((item) => (comparisonCases(caseSet as never, item.flow as never) as Array<{ id: string }>)
      .find((filled) => filled.id === item.id));
    stub = await (startStubMcp(serverTools(caseSet as never) as never) as Promise<typeof stub>);

    let requests = 0;
    model = createServer((request, response) => {
      const parts: Buffer[] = [];
      request.on('data', (part) => parts.push(part));
      request.on('end', () => {
        const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
        requests++;
        const turn = oracleTurn(cases as never, body as never) as { call?: { name: string; args: unknown }; say?: string };
        const calls = turn.call ? [{ id: `call_${requests}`, type: 'function', function: { name: turn.call.name, arguments: JSON.stringify(turn.call.args) } }] : undefined;
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ id: `r${requests}`, object: 'chat.completion', created: 1, model: 'oracle',
          choices: [{ index: 0, finish_reason: calls ? 'tool_calls' : 'stop', message: { role: 'assistant', content: calls ? null : turn.say, ...(calls ? { tool_calls: calls } : {}) } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
      });
    });
    await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve));
    // Nothing answers the placeholder: a step a comparison leaves on it fails the case.
    mockModels = [{ id: 'oracle', name: 'oracle', provider: 'openai', adapter: 'openai', ApiKey: 'loopback-fixture-key',
      baseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1` } as Model,
    { id: 'placeholder', name: 'placeholder', provider: 'openai', adapter: 'openai', ApiKey: 'loopback-fixture-key', baseUrl: 'http://127.0.0.1:9/v1' } as Model];
    await saveItem(StorageKey.MODELS, mockModels);
    for (const flow of [...(evalFlows(caseSet as never, 'placeholder' as never) as Flow[]), ...(subagentFlows('oracle' as never) as Flow[])]) mockFlows.set(flow.id, flow);
    await mcpService.updateServerConfig(SERVER_NAME, { name: SERVER_NAME, transport: 'streamable', serverUrl: stub.url, disabled: false } as never, { createOnly: true });

    const failing: string[] = [];
    let index = 0;
    for (const flow of flowsOf(caseSet as never) as string[]) {
      const id = `00000000-0000-4000-8000-00000000000${index++}`;
      await createHarnessComparison({ id, input: { name: flow, maxModelCallsPerCase: 30, variants: [{ flowId: flowIdFor(flow as never, 'oracle' as never) as string, modelId: 'oracle' }],
        cases: comparisonCases(caseSet as never, flow as never) } });
      await harnessComparisonFinished(id);
      const done = await getHarnessComparison(id);
      expect(done.status).toBe('completed');
      for (const result of done.results) {
        if (result.status !== 'passed') failing.push(`${result.caseId}: ${JSON.stringify({ missingTools: result.missingTools, missing: result.missing, error: result.error?.message })}`);
      }
    }
    expect(failing).toEqual([]);
    expect(stub.calls()).toBe(0);
  });
});
