/**
 * What every adapter really gives to the archive is archived as the former way did, byte for byte.
 * The requests are made by the adapters themselves; each is stopped before it leaves. A new adapter
 * fails here until it has a row.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type OpenAI from 'openai';
import type { OpenAntigravitySessionOptions } from '@/backend/services/model/adapters/antigravityAcpPool';
import type { CompletionInput, SdkRequestSnapshot } from '@/backend/services/model/adapters/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { Model } from '@/shared/types/model';
import { MODEL_ADAPTERS } from '@/shared/types/model/provider';

let mockRoot = '';
const FLEET_MACHINE = 'm_abcdefghijklmnopqrstuvwxyz';
const mockUnreachable = () => { throw new Error('This request must not leave.'); };
jest.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: () => mockUnreachable(),
  createSdkMcpServer: ({ name, tools }: { name: string; tools: unknown[] }) => ({ type: 'sdk', name, instance: { tools } }),
  tool: (name: string, description: string, inputSchema: unknown, handler: unknown) => ({ name, description, inputSchema, handler }),
}));
jest.mock('@openai/codex-sdk', () => ({ Codex: class {
  startThread() { return { runStreamed: () => mockUnreachable() }; }
} }), { virtual: true });
jest.mock('@openrouter/agent', () => ({
  OpenRouter: class {
    constructor(private readonly options: { hooks: { beforeRequest: (context: object, request: Request) => Promise<Request> } }) {}
    callModel({ model, input, reasoning, maxOutputTokens, tools }: Record<string, unknown>) {
      return { getResponse: async () => {
        await this.options.hooks.beforeRequest({}, new Request('https://openrouter.ai/api/v1/responses', {
          method: 'POST', body: JSON.stringify({ model, input, reasoning, max_output_tokens: maxOutputTokens, tools }),
        }));
        return mockUnreachable();
      } };
    }
  },
  tool: (config: unknown) => ({ type: 'function', function: config }),
  stepCountIs: (count: number) => ({ count }),
}));
jest.mock('@/backend/services/a2a/peers', () => ({
  ...jest.requireActual('@/backend/services/a2a/peers'),
  withA2APeer: async (_id: string, work: (peer: unknown, options: unknown) => unknown) => work(
    { id: 'peer', name: 'Reviewer', endpointUrl: 'http://127.0.0.1:9/a2a', card: { capabilities: { streaming: true }, defaultInputModes: ['text'], skills: [] } },
    { streaming: true, version: '1.0', authToken: 'a-secret-that-is-not-archived' },
  ),
}));
const mockRuntime = async () => ({ home: mockRoot, workingDirectory: mockRoot, env: {} });
jest.mock('@/backend/services/model/adapters/claudeRuntimeHome', () => ({
  ...jest.requireActual('@/backend/services/model/adapters/claudeRuntimeHome'), prepareClaudeRuntimeEnvironment: () => mockRuntime(),
}));
jest.mock('@/backend/services/model/adapters/codexRuntimeHome', () => ({ prepareCodexRuntimeEnvironment: () => mockRuntime() }));
jest.mock('@/backend/services/model/adapters/codexRuntimeUpdate', () => ({
  acquireOrdinaryCodexExecutable: async () => ({ executable: undefined, release: async () => undefined }),
  readOrdinaryCodexVersion: async () => '0.162.1',
  readCodexRuntimeCompatibility: async () => ({ cliVersion: '0.162.1', sdkVersion: '0.162.1', protocolContract: 'flujo-codex-app-server-v1' }),
}));
jest.mock('@/backend/services/model/adapters/codexModelCatalog', () => ({
  prepareCodexModelCatalogSnapshot: async () => ({ path: 'models_cache.json', cleanup: async () => undefined }),
}));
jest.mock('@/backend/services/model/adapters/codexToolBridge', () => ({
  startCodexToolBridge: async () => ({ url: 'http://127.0.0.1:1234/mcp/token', close: async () => undefined }),
}));
jest.mock('@/backend/services/model/adapters/antigravityAcpPool', () => ({
  ...jest.requireActual('@/backend/services/model/adapters/antigravityAcpPool'),
  leaseAntigravitySession: async (options: OpenAntigravitySessionOptions) =>
    jest.requireActual('../model/fixtures/antigravityFakeLease').fakeAntigravityLease(options, mockUnreachable).lease,
}));
jest.mock('@/backend/services/fleet/localOrigin', () => ({
  ...jest.requireActual('@/backend/services/fleet/localOrigin'), localOrigin: () => 'http://127.0.0.1:9',
}));
jest.mock('@/backend/services/fleet/links', () => ({
  ...jest.requireActual('@/backend/services/fleet/links'),
  getLink: async (machineId: string) => ({ machineId, localName: 'Stand-in machine', scopesGranted: [], scopesHeld: ['models'], pairedAt: '',
    card: { protocol: 1, machineId, publicKey: 'k', name: 'stand-in', kind: 'fly', flujoVersion: '3.52.0', platform: 'linux', addresses: [], issuedAt: '' } }),
}));

import { ConversationSequenceSafetyError } from '@/backend/execution/flow/conversationLogSequence';
import { _setModelTurnArchiveDirForTests, archiveModelDispatch, readModelTurnSnapshotResponse } from '@/backend/execution/flow/modelTurnArchive';
import { getCompletionAdapter } from '@/backend/services/model/adapters';
import { flushStatisticsEvents } from '@/backend/services/statistics';
import { formerRequest, withPlainMedia } from './fixtures/formerModelTurnArchive';

const picture = `data:image/png;base64,${Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64').toString('base64')}`;
const conversation: OpenAI.ChatCompletionMessageParam[] = [
  { role: 'system', content: 'You help with "quotes", \\ and \u2028.' },
  { role: 'user', content: 'Look at the \ud83d\ude80 please.' },
  { role: 'assistant', content: 'I look.', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'look', arguments: '{"at":"the rocket"}' } }] },
  { role: 'tool', tool_call_id: 'call_1', content: 'It flies. '.repeat(900) },
  { role: 'user', content: [{ type: 'text', text: 'And this?' }, { type: 'image_url', image_url: { url: picture } }] },
];
const withoutPicture: OpenAI.ChatCompletionMessageParam[] = [...conversation.slice(0, -1), { role: 'user', content: 'And this?' }];
const tools: OpenAI.ChatCompletionFunctionTool[] = ['look', 'listen'].map(name => ({ type: 'function', function: {
  name, description: `Use this to ${name}. `.repeat(80), parameters: { type: 'object', required: ['at'], additionalProperties: false,
    properties: { at: { type: 'string', enum: ['the rocket', 'the sea'] }, more: { type: 'array', items: { anyOf: [{ type: 'integer' }, { type: 'null' }] } } } },
} }));

const model = (adapter: Model['adapter'], extra: Partial<Model> = {}): Model => ({
  id: `model-${adapter}`, name: 'a-model', provider: 'openai', adapter, ApiKey: 'saved', baseUrl: 'http://127.0.0.1:9', inputModalities: ['text', 'image'], ...extra,
});
const rows: Record<typeof MODEL_ADAPTERS[number] | 'openrouter-media', Model> = {
  openai: model('openai'),
  azure: model('azure', { provider: 'azure' }),
  'openai-responses': model('openai-responses'),
  anthropic: model('anthropic', { provider: 'anthropic' }),
  gemini: model('gemini', { provider: 'gemini', baseUrl: undefined }),
  'openrouter-agent': model('openrouter-agent', { provider: 'openrouter' }),
  'claude-cli': model('claude-cli', { provider: 'claude-subscription', baseUrl: undefined }),
  'codex-cli': model('codex-cli', { provider: 'codex', baseUrl: undefined }),
  'antigravity-cli': model('antigravity-cli', { provider: 'antigravity-cli', baseUrl: undefined }),
  fleet: model('fleet', { id: `fleet:${FLEET_MACHINE}:0123456789ab`, provider: 'fleet', baseUrl: undefined,
    fleet: { machineId: FLEET_MACHINE, offered: 'Remote', callAs: 'model-Remote', kind: 'model' } }),
  a2a: model('a2a', { provider: 'a2a', baseUrl: undefined, a2a: { peerId: 'peer' } }),
  'openrouter-media': model('openai', { provider: 'openrouter', outputModalities: ['image'] }),
};

describe('requests of every adapter', () => {
  const before = { data: process.env.FLUJO_DATA_DIR, appServer: process.env.FLUJO_CODEX_APP_SERVER };
  let previousDir: string | undefined;

  beforeEach(async () => {
    mockRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-archive-adapters-'));
    process.env.FLUJO_DATA_DIR = mockRoot;
    process.env.FLUJO_CODEX_APP_SERVER = '0';
    previousDir = _setModelTurnArchiveDirForTests(path.join(mockRoot, 'archives'));
  });
  afterEach(async () => {
    _setModelTurnArchiveDirForTests(previousDir);
    for (const [name, value] of [['FLUJO_DATA_DIR', before.data], ['FLUJO_CODEX_APP_SERVER', before.appServer]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await flushStatisticsEvents();
    await fs.rm(mockRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('has a row for every adapter', () => {
    expect(Object.keys(rows).sort()).toEqual([...MODEL_ADAPTERS, 'openrouter-media'].sort());
  });

  it.each(Object.keys(rows) as Array<keyof typeof rows>)('archives what %s sends as the former way did', async row => {
    const isMedia = row === 'openrouter-media', messages = row === 'antigravity-cli' ? withoutPicture : conversation;
    const canonicalMessages = messages.map((message, index) => ({ ...message, id: `message-${index}`, timestamp: index }) as FlujoChatMessage);
    const stop = new ConversationSequenceSafetyError('CONVERSATION_SEQUENCE_EXHAUSTED', 'The request is archived.');
    let sent: SdkRequestSnapshot | undefined, former = '', now = '';
    const onSdkRequest: CompletionInput['onSdkRequest'] = async snapshot => {
      sent = snapshot;
      const input = {
        conversationId: 'chat', nodeId: 'node', modelId: rows[row].id, modelName: 'A model', adapter: snapshot.adapter, operation: snapshot.operation, attempt: 1,
        canonicalMessages, genericWire: snapshot.wireMessages ?? messages, sdkRequest: snapshot.request,
      };
      const { request } = await formerRequest(input);
      const entry = await archiveModelDispatch(input);
      former = JSON.stringify({ version: 3, entry, ...request });
      now = await new Response(await readModelTurnSnapshotResponse('chat', entry.id)).text();
      throw stop;
    };
    await expect(getCompletionAdapter(rows[row]).createCompletion({
      model: rows[row], apiKey: 'a-secret-that-is-not-archived', messages, conversationId: 'chat', nodeId: 'node', maxTokens: 500,
      ...(isMedia ? {} : { tools, toolNameMap: { look: { server: 'eyes', tool: 'look' }, listen: { server: 'ears', tool: 'listen' } } }), onSdkRequest,
    } as CompletionInput)).rejects.toBe(stop);

    expect(sent!.adapter).toBe(row);
    expect(JSON.stringify([sent!.request, sent!.wireMessages])).toContain('And this?');
    expect(withPlainMedia(now)).toBe(withPlainMedia(former));
    expect(now).not.toContain('a-secret-that-is-not-archived');
    expect(now).not.toContain(picture.slice(-60));
  });
});
