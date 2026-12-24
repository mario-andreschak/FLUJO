/**
 * An empty required brief is refused at run time (#1701), so hand-off texts can state
 * facts instead of shouting MUST: the model gets a plain tool error and tries again,
 * and the run never routes through the empty call.
 */
import { promises as fs } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Flow, FlowNode } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { StorageKey } from '@/shared/types/storage';

let mockModels: Model[] = [];
// Naming the chat asks the model once more, in the background (chatNames.test.ts); here only the turns count.
jest.mock('@/backend/execution/flow/chatName', () => ({
  ...jest.requireActual('@/backend/execution/flow/chatName'), nameChatByItsAi: () => undefined,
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

import { runFlow } from '@/backend/execution/flow/runFlow';
import { emptyBriefError, emptyRequiredBrief, refusedHandoffCalls } from '@/backend/execution/flow/handoffArgumentCheck';
import { saveItem } from '@/utils/storage/backend';

jest.setTimeout(60_000);

const BRIEF = 'Write a short apology to Mira about order C-3301.';

describe('which calls are refused', () => {
  const schema = { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'] };

  it('finds a required brief left empty or blank, and nothing else', () => {
    expect(emptyRequiredBrief(schema, {})).toBe('prompt');
    expect(emptyRequiredBrief(schema, { prompt: '   ' })).toBe('prompt');
    expect(emptyRequiredBrief(schema, { prompt: BRIEF })).toBeUndefined();
    expect(emptyRequiredBrief({ type: 'object', properties: { prompt: { type: 'string' } } }, {})).toBeUndefined();
    expect(emptyRequiredBrief({ required: ['body'] }, { body: '' })).toBe('body');
  });

  it('refuses only hand-off calls, with an error that names the argument and the target', () => {
    const tools = [{ name: 'handoff_to_writer', inputSchema: schema }, { name: 'lookup', inputSchema: { required: ['prompt'] } }];
    expect(refusedHandoffCalls([
      { id: 'a', name: 'handoff_to_writer', args: { prompt: '' } },
      { id: 'b', name: 'lookup', args: {} },
      { id: 'c', name: 'handoff_to_writer', args: { prompt: BRIEF } },
    ], tools)).toEqual({ a: 'The "prompt" argument is empty; writer has no instruction of its own. Call again with the brief.' });
    expect(refusedHandoffCalls([{ id: 'c', name: 'handoff_to_writer', args: { prompt: BRIEF } }], tools)).toBeUndefined();
    expect(emptyBriefError('task', 'start_subflow_researcher')).toBe('The "task" argument is empty; researcher has no instruction of its own. Call again with the brief.');
  });
});

describe('a hand-off with an empty brief in a real run', () => {
  let server: Server;
  let dataDir: string;
  let previousDataDir: string | undefined;
  const requests: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];

  const text = (content: unknown) => (typeof content === 'string' ? content : JSON.stringify(content));

  beforeAll(async () => {
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      request.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        requests.push(body);
        const users = body.messages.filter((message: { role: string }) => message.role === 'user').map((message: { content: unknown }) => text(message.content));
        const refused = body.messages.some((message: { role: string; content: unknown }) => message.role === 'tool' && text(message.content).includes('argument is empty'));
        const writer = users.some((said: string) => said.includes(BRIEF));
        const delta = writer
          ? { role: 'assistant', content: `Dear Mira, we are sorry about order C-3301.` }
          : { role: 'assistant', tool_calls: [{ index: 0, id: `call_${requests.length}`, type: 'function',
            function: { name: 'handoff_to_writer', arguments: JSON.stringify({ prompt: refused ? BRIEF : '' }) } }] };
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const chunk = (choices: unknown[], extra = {}) => `data: ${JSON.stringify({ id: `c${requests.length}`, object: 'chat.completion.chunk', created: 1, model: 'router', choices, ...extra })}\n\n`;
        response.write(chunk([{ index: 0, delta, finish_reason: null }]));
        response.write(chunk([{ index: 0, delta: {}, finish_reason: writer ? 'stop' : 'tool_calls' }]));
        response.write(chunk([], { usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }));
        response.end('data: [DONE]\n\n');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    mockModels = [{ id: 'router', name: 'router', provider: 'openai', adapter: 'openai', ApiKey: 'loopback-fixture-key',
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` } as Model];
    previousDataDir = process.env.FLUJO_DATA_DIR;
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-empty-brief-'));
    process.env.FLUJO_DATA_DIR = dataDir;
    await fs.mkdir(path.join(dataDir, 'workspaces', 'default-workspace', 'db'), { recursive: true });
    await saveItem(StorageKey.MODELS, mockModels);
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (previousDataDir === undefined) delete process.env.FLUJO_DATA_DIR;
    else process.env.FLUJO_DATA_DIR = previousDataDir;
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
  });

  it('answers the empty call with a tool error, asks again, then hands off with the brief', async () => {
    const node = (id: string, type: string, properties: Record<string, unknown> = {}) =>
      ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } }) as FlowNode;
    const flow = {
      id: 'brief', name: 'brief',
      nodes: [
        node('start', 'start'),
        node('triage', 'process', { boundModel: 'router', promptTemplate: 'Route the request.' }),
        node('writer', 'process', { boundModel: 'router', promptTemplate: 'Write what the brief asks.', inputMode: 'isolated' }),
      ],
      edges: [
        { id: 'to-triage', source: 'start', target: 'triage', data: { edgeType: 'standard' } },
        { id: 'to-writer', source: 'triage', target: 'writer', data: { edgeType: 'standard' } },
      ],
    } as unknown as Flow;

    const result = await runFlow({ flowDefinition: flow, mode: 'ephemeral', source: 'chat', prompt: 'Mira got a broken lamp, order C-3301.' });

    expect(result.status).toBe('completed');
    expect(result.outputText).toContain('Dear Mira');
    expect(requests).toHaveLength(3);
    const answer = requests[1].messages.find((message) => message.role === 'tool');
    expect(answer?.content).toBe('The "prompt" argument is empty; writer has no instruction of its own. Call again with the brief.');
    expect(text(requests[2].messages.find((message) => message.role === 'user')?.content)).toContain(BRIEF);
  });
});
