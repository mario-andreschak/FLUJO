/**
 * #1975: every model FLUJO serves supports the tools of whoever asked. For each
 * way FLUJO can reach a model, an app's tool reaches the model, the model's
 * call comes back to the app, and the app's result continues the turn. A new
 * adapter fails this test until it has a row here.
 *
 * Request/response providers run their real SDK against a local stand-in that
 * speaks that provider's wire format. Models that run their own tool loop
 * (Claude, Codex, Antigravity) get the relay here; their own tests drive the
 * relay through each runtime. A Fleet model runs the real FleetAdapter against
 * a stand-in for the machine that answers it.
 *
 * KNOWN_FAILING rows show what does not work yet: each fails today and is
 * owned by the issue named next to it. When its fix lands the row passes, the
 * test reports that, and the row leaves KNOWN_FAILING.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { GoogleGenAIOptions } from '@google/genai';
import { Agent } from 'undici';

jest.mock('@google/genai', () => {
  const actual = jest.requireActual<typeof import('@google/genai')>('@google/genai');
  let origin = '';
  return {
    ...actual,
    GoogleGenAI: class extends actual.GoogleGenAI {
      constructor(options: GoogleGenAIOptions) {
        super({ ...options, httpOptions: { ...options.httpOptions, baseUrl: origin, apiVersion: 'v1beta',
          fetch: async (url, init) => {
            const response = await fetch(url, init);
            Object.defineProperty(response, 'json', { value: async () => JSON.parse(await response.text()) });
            return response;
          } } });
      }
    },
    __setOrigin(value: string) { origin = value; },
  };
});
jest.mock('@openrouter/agent', () => ({
  OpenRouter: jest.fn(),
  tool: jest.fn(config => ({ type: 'function', function: config })),
  stepCountIs: jest.fn(count => ({ count })),
}));

const mockStore: Record<string, unknown> = {};
jest.mock('@/utils/storage/backend', () => ({
  saveItem: jest.fn(async (key: string, value: unknown) => { mockStore[key] = value; }),
  loadItem: jest.fn(async (key: string, fallback: unknown) => (key in mockStore ? mockStore[key] : fallback)),
}));
jest.mock('@/backend/services/flow', () => ({ flowService: { loadFlows: jest.fn(async () => []) } }));
const mockFleet = { origin: '' };
jest.mock('@/backend/services/fleet/localOrigin', () => ({
  ...jest.requireActual('@/backend/services/fleet/localOrigin'),
  localOrigin: () => mockFleet.origin,
}));
jest.mock('@/backend/services/fleet/links', () => ({
  ...jest.requireActual('@/backend/services/fleet/links'),
  getLink: jest.fn(async (machineId: string) => ({
    machineId, localName: 'Stand-in machine', scopesGranted: [], scopesHeld: ['models'], pairedAt: '',
    card: { protocol: 1, machineId, publicKey: 'k', name: 'stand-in', kind: 'fly', flujoVersion: '3.52.0', platform: 'linux', addresses: [], issuedAt: '' },
  })),
}));
jest.mock('@/backend/services/model/encryption', () => ({
  encryptApiKey: jest.fn(async (key: string) => `encrypted:${key}`),
  decryptApiKey: jest.fn(async (key: string) => key),
  resolveAndDecryptApiKey: jest.fn(async (key: string) => (key ? key.replace(/^encrypted:/, '') : null)),
  isEncryptionConfigured: jest.fn(async () => true),
  isUserEncryptionEnabled: jest.fn(async () => false),
  setEncryptionKey: jest.fn(async () => ({ success: true })),
  initializeDefaultEncryption: jest.fn(async () => true),
}));

import type OpenAI from 'openai';
import { modelService } from '@/backend/services/model';
import * as adapters from '@/backend/services/model/adapters';
import type { CompletionInput } from '@/backend/services/model/adapters/types';
import { MODEL_ADAPTERS } from '@/shared/types/model/provider';
import type { Model } from '@/shared/types/model';
import { StorageKey } from '@/shared/types/storage';

const TOOL = 'read_marker';
const RECEIPT = 'RECEIPT-61';
const offered: OpenAI.ChatCompletionFunctionTool[] = [{ type: 'function', function: {
  name: TOOL, description: 'Read the marker file', parameters: { type: 'object', properties: { path: { type: 'string' } } },
} }];
const question: OpenAI.ChatCompletionMessageParam = { role: 'user', content: 'What does the marker says?' };

type Wire = { path: string; body: any };
let server: Server;
let origin: string;
let seen: Wire[];
const dispatcherSymbol = Symbol.for('undici.globalDispatcher.1');
let fixtureDispatcher: Agent | undefined;

const send = (response: ServerResponse, value: unknown) => {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify(value));
};
const usage = { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 };
const sendChunks = (response: ServerResponse, choices: Array<Record<string, unknown>>) => {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const choice of choices) {
    response.write(`data: ${JSON.stringify({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: 'stand-in',
      choices: [{ index: 0, finish_reason: null, logprobs: null, ...choice }] })}\n\n`);
  }
  response.end('data: [DONE]\n\n');
};

const FLEET_MACHINE = 'm_abcdefghijklmnopqrstuvwxyz';

/**
 * The machine a Fleet model runs on, as FLUJO answers there on /v1/responses: it calls a tool its caller
 * offered, then answers with the result. On /v1/chat/completions it answers as it ran with its own tools only.
 */
function answerAsFleetMachine(path: string, body: any, response: ServerResponse) {
  const mark = { conversationId: 'conversation-on-the-other-machine' };
  if (path.endsWith('/v1/chat/completions')) {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write(`data: ${JSON.stringify({ flujo_fleet_agent: mark, choices: [{ index: 0, delta: { content: 'I used this machine\'s tools.' }, finish_reason: null }] })}\n\n`);
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], flujo_status: 'completed' })}\n\n`);
    return response.end('data: [DONE]\n\n');
  }
  const input = Array.isArray(body.input) ? body.input : [];
  const result = input.find((item: any) => item.type === 'function_call_output');
  const tool = (body.tools ?? []).find((entry: any) => entry.type === 'function');
  const output = result
    ? [{ type: 'message', id: 'msg_r', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: `The marker says ${result.output}.`, annotations: [] }] }]
    : tool
      ? [{ type: 'function_call', id: 'fc_r', call_id: 'call_on_machine_1', name: tool.name, arguments: '{"path":"marker.txt"}', status: 'completed' }]
      : [{ type: 'message', id: 'msg_r', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'No tool was offered.', annotations: [] }] }];
  const done = { id: `resp_r_${seen.length}`, object: 'response', created_at: 1, status: 'completed', model: body.model, output,
    usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 }, conversation: { id: mark.conversationId }, flujo_fleet_agent: mark };
  if (!body.stream) return send(response, done);
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const event = (type: string, data: Record<string, unknown>) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  event('response.created', { response: { ...done, status: 'in_progress', output: [] } });
  output.forEach((item, index) => event('response.output_item.done', { output_index: index, item }));
  event('response.completed', { response: done });
  response.end();
}

/** One stand-in for each wire format: a call while no result came back, then an answer quoting the result. */
function answer(path: string, body: any, response: ServerResponse) {
  if (path.startsWith(`/api/fleet/machines/${FLEET_MACHINE}/`)) return answerAsFleetMachine(path, body, response);
  const text = (result: string) => `The marker says ${result}.`;
  if (path.includes('/chat/completions')) {
    const result = body.messages.find((message: any) => message.role === 'tool');
    if (body.stream) return sendChunks(response, result
      ? [{ delta: { role: 'assistant', content: text(result.content) } }, { delta: {}, finish_reason: 'stop' }]
      : [{ delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'call_wire_1', type: 'function',
        function: { name: body.tools[0].function.name, arguments: '{"path":"marker.txt"}' } }] } }, { delta: {}, finish_reason: 'tool_calls' }]);
    return send(response, { id: 'chatcmpl-1', object: 'chat.completion', created: 1, model: body.model ?? 'stand-in', usage,
      choices: [{ index: 0, logprobs: null, ...(result
        ? { finish_reason: 'stop', message: { role: 'assistant', content: text(result.content) } }
        : { finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [
          { id: 'call_wire_1', type: 'function', function: { name: body.tools[0].function.name, arguments: '{"path":"marker.txt"}' } },
        ] } }) }] });
  }
  if (path.endsWith('/responses')) {
    const result = body.input.find((item: any) => item.type === 'function_call_output');
    return send(response, { id: 'resp_1', object: 'response', created_at: 1, status: 'completed', model: body.model,
      usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
      output: result
        ? [{ type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: text(result.output), annotations: [] }] }]
        : [{ type: 'function_call', id: 'fc_1', call_id: 'call_wire_1', name: body.tools[0].name, arguments: '{"path":"marker.txt"}', status: 'completed' }] });
  }
  if (path.endsWith('/messages')) {
    const result = body.messages.flatMap((message: any) => (Array.isArray(message.content) ? message.content : []))
      .find((block: any) => block.type === 'tool_result');
    const resultText = (content: any) => (typeof content === 'string' ? content : content.map((part: any) => part.text).join(''));
    return send(response, { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, stop_sequence: null,
      usage: { input_tokens: 3, output_tokens: 2 },
      ...(result
        ? { stop_reason: 'end_turn', content: [{ type: 'text', text: text(resultText(result.content)) }] }
        : { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_wire_1', name: body.tools[0].name, input: { path: 'marker.txt' } }] }) });
  }
  if (path.endsWith('/interactions')) {
    const result = (Array.isArray(body.input) ? body.input : []).flatMap((turn: any) => turn.content ?? [turn])
      .find((step: any) => step?.type === 'function_result');
    const resultText = (value: any): string => (typeof value === 'string' ? value
      : Array.isArray(value) ? value.map(part => part.text ?? '').join('') : JSON.stringify(value));
    return send(response, { id: 'interaction-1', status: result ? 'completed' : 'requires_action',
      usage: { total_input_tokens: 3, total_output_tokens: 2, total_tokens: 5 },
      steps: result
        ? [{ type: 'model_output', content: [{ type: 'text', text: text(resultText(result.result)) }] }]
        : [{ type: 'function_call', id: 'call_wire_1', name: body.tools[0].name, arguments: { path: 'marker.txt' } }] });
  }
  response.writeHead(404).end();
}

beforeAll(async () => {
  if (!Reflect.get(globalThis, dispatcherSymbol)) {
    fixtureDispatcher = new Agent();
    Object.defineProperty(globalThis, dispatcherSymbol, { value: fixtureDispatcher, configurable: true });
  }
  server = createServer(async (request: IncomingMessage, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    seen.push({ path: request.url!, body });
    answer(request.url!, body, response);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  mockFleet.origin = origin;
  jest.requireMock('@google/genai').__setOrigin(origin);
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  if (fixtureDispatcher) {
    Reflect.deleteProperty(globalThis, dispatcherSymbol);
    await fixtureDispatcher.close();
  }
});
beforeEach(() => { seen = []; });
afterEach(() => jest.restoreAllMocks());

type Caller = 'outside-app' | 'flujo';

async function ask(model: Model, messages: OpenAI.ChatCompletionMessageParam[], caller: Caller = 'outside-app') {
  mockStore[StorageKey.MODELS] = [model];
  const result = await modelService.generateChatCompletion({ caller, modelIdentifier: model.displayName!, messages, tools: offered });
  if (!result.success) throw new Error(`${result.error?.message}`);
  return result.completion!.choices[0];
}

/** The app's round trip: the call comes back, the app runs it and sends the result, the model uses it. */
async function roundTrip(model: Model, caller: Caller = 'outside-app') {
  const first = await ask(model, [question], caller);
  expect(first.finish_reason).toBe('tool_calls');
  const call = first.message.tool_calls?.[0];
  expect(call).toMatchObject({ type: 'function', function: { name: TOOL } });
  expect(JSON.parse((call as OpenAI.ChatCompletionMessageFunctionToolCall).function.arguments)).toEqual({ path: 'marker.txt' });
  const second = await ask(model, [question, first.message, { role: 'tool', tool_call_id: call!.id, content: RECEIPT }], caller);
  expect(second.message.content).toContain(`The marker says ${RECEIPT}`);
  return call!;
}

const saved = (adapter: Model['adapter'], extra: Partial<Model> = {}): Model => ({
  id: `model-${adapter}`, name: 'stand-in-model', displayName: `Stand-in ${adapter}`, provider: 'openai', adapter, ApiKey: 'encrypted:key', baseUrl: origin, ...extra,
});

/** A model that runs its own loop: the app's tool reaches it with a relay, its call comes back, the result continues it. */
async function relayRoundTrip(model: Model, Adapter: { prototype: { createCompletion: (input: CompletionInput) => unknown } }) {
  const runs: CompletionInput[] = [];
  jest.spyOn(Adapter.prototype, 'createCompletion').mockImplementation(async (input: CompletionInput) => {
    runs.push(input);
    expect(input.tools?.map(tool => tool.type === 'function' && tool.function.name)).toEqual([TOOL]);
    const result = await input.clientToolRelay!.call({ name: TOOL, arguments: '{"path":"marker.txt"}' }, input.signal!);
    const receipt = result.content.map(part => (part.type === 'text' ? part.text : '')).join('');
    return { completion: { id: 'c', object: 'chat.completion', created: 1, model: model.name, usage,
      choices: [{ index: 0, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content: `The marker says ${receipt}.`, refusal: null } }] } };
  });
  const call = await roundTrip(model);
  expect(call.id).toMatch(/^call_flujo_/);
  expect(runs).toHaveLength(1);
}

const rows: Record<typeof MODEL_ADAPTERS[number] | 'fallback-policy' | 'openrouter-media', () => Promise<void>> = {
  openai: async () => {
    await roundTrip(saved('openai'));
    expect(seen[0].body.tools[0].function.name).toBe(TOOL);
    expect(seen[1].body.messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'call_wire_1', content: RECEIPT });
  },
  azure: async () => {
    await roundTrip(saved('azure', { provider: 'azure' }));
    expect(seen[0].path).toContain('/chat/completions');
    expect(seen[1].body.messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'call_wire_1' });
  },
  'openai-responses': async () => {
    await roundTrip(saved('openai-responses'));
    expect(seen[0].body.tools[0]).toMatchObject({ type: 'function', name: TOOL });
    expect(seen[1].body.input.at(-1)).toMatchObject({ type: 'function_call_output', call_id: 'call_wire_1', output: RECEIPT });
  },
  anthropic: async () => {
    await roundTrip(saved('anthropic', { provider: 'anthropic' }));
    expect(seen[0].body.tools[0].name).toBe(TOOL);
    expect(seen[1].body.messages.at(-1).content.at(-1)).toMatchObject({ type: 'tool_result', tool_use_id: 'toolu_wire_1' });
  },
  gemini: async () => {
    await roundTrip(saved('gemini', { provider: 'gemini', baseUrl: undefined }));
    expect(seen[0].body.tools[0]).toMatchObject({ type: 'function', name: TOOL });
    expect(JSON.stringify(seen[1].body.input)).toContain(RECEIPT);
  },
  'openrouter-agent': async () => {
    const requests: any[] = [];
    jest.requireMock('@openrouter/agent').OpenRouter.mockImplementation(() => ({ callModel: (request: any) => {
      requests.push(request);
      const result = request.input.find((item: any) => item.type === 'function_call_output');
      const response = { id: 'resp-1', model: 'stand-in-model', createdAt: 1, status: 'completed',
        usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
        output: result
          ? [{ type: 'message', id: 'msg-1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: `The marker says ${result.output}.`, annotations: [] }] }]
          : [{ type: 'function_call', id: 'item-1', callId: 'call_wire_1', name: request.tools[0].function.name, arguments: '{"path":"marker.txt"}' }] };
      return { getResponse: async () => response, getFullResponsesStream: async function* () { yield* []; } };
    } }));
    await roundTrip(saved('openrouter-agent', { provider: 'openrouter' }));
    expect(requests[0].tools[0].function.name).toBe(TOOL);
    expect(requests[1].input.at(-1)).toMatchObject({ type: 'function_call_output', callId: 'call_wire_1', output: RECEIPT });
  },
  'claude-cli': () => relayRoundTrip(saved('claude-cli', { provider: 'claude-subscription', baseUrl: undefined }), adapters.ClaudeSubscriptionAdapter),
  'codex-cli': () => relayRoundTrip(saved('codex-cli', { provider: 'codex', baseUrl: undefined }), adapters.CodexAdapter),
  'antigravity-cli': () => relayRoundTrip(saved('antigravity-cli', { provider: 'antigravity-cli', baseUrl: undefined }), adapters.AntigravityCliAdapter),
  // Only this FLUJO's own chats and agents may use a Fleet model (#1954): the tool travels to the other machine,
  // its call comes back through the relay, and the result goes back the same way.
  fleet: async () => {
    const model = saved('fleet', { id: `fleet:${FLEET_MACHINE}:0123456789ab`, name: 'model-Remote', provider: 'fleet', baseUrl: undefined,
      fleet: { machineId: FLEET_MACHINE, offered: 'Remote', callAs: 'model-Remote', kind: 'model' } });
    const call = await roundTrip(model, 'flujo');
    expect(call.id).toMatch(/^call_flujo_/);
    const toMachine = seen.filter(wire => wire.path.startsWith(`/api/fleet/machines/${FLEET_MACHINE}/`));
    expect(toMachine.map(wire => wire.path)).toEqual([`/api/fleet/machines/${FLEET_MACHINE}/v1/responses`, `/api/fleet/machines/${FLEET_MACHINE}/v1/responses`]);
    expect(toMachine[0].body.tools).toEqual([expect.objectContaining({ type: 'function', name: TOOL })]);
    expect(JSON.stringify(toMachine[1].body.input)).toContain(RECEIPT);
  },
  // An outside agent works with its own tools for the person at this FLUJO; other apps connect to it themselves.
  a2a: async () => {
    mockStore[StorageKey.MODELS] = [saved('a2a', { provider: 'a2a', baseUrl: undefined, a2a: { peerId: 'peer_1' } })];
    const result = await modelService.generateChatCompletion({ caller: 'outside-app', modelIdentifier: 'Stand-in a2a', messages: [question], tools: offered });
    expect(result.success).toBe(false);
    expect(seen).toHaveLength(0);
  },
  'fallback-policy': async () => {
    const member = saved('openai', { id: 'member-1', displayName: 'Member' });
    const second = saved('openai', { id: 'member-2', displayName: 'Second' });
    const policy: Model = { id: 'policy-1', name: 'policy/team', ApiKey: '', fallbackPolicy: { modelIds: [member.id, second.id] } };
    mockStore[StorageKey.MODELS] = [member, second, policy];
    const call = async (messages: OpenAI.ChatCompletionMessageParam[]) => {
      const result = await modelService.generateChatCompletion({ caller: 'outside-app', modelIdentifier: policy.name, messages, tools: offered });
      if (!result.success) throw new Error(`${result.error?.message}`);
      return result.completion!.choices[0];
    };
    const first = await call([question]);
    expect(first.message.tool_calls?.[0]).toMatchObject({ function: { name: TOOL } });
    const answered = await call([question, first.message, { role: 'tool', tool_call_id: first.message.tool_calls![0].id, content: RECEIPT }]);
    expect(answered.message.content).toContain(RECEIPT);
  },
  'openrouter-media': async () => {
    mockStore[StorageKey.MODELS] = [saved('openai', { provider: 'openrouter', outputModalities: ['image'], inputModalities: ['text'] })];
    const result = await modelService.generateChatCompletion({ caller: 'outside-app', modelIdentifier: 'Stand-in openai', messages: [question], tools: offered });
    expect(result).toMatchObject({ success: false, statusCode: 400, error: { code: 'tools_need_a_chat_model', param: 'tools' } });
    expect(seen).toHaveLength(0);
  },
};

/** Rows that fail today, and the issue whose fix makes each pass. */
const KNOWN_FAILING: Partial<Record<keyof typeof rows, string>> = {};

it('has a row for every way FLUJO reaches a model', () => {
  expect(Object.keys(rows).sort()).toEqual([...MODEL_ADAPTERS, 'fallback-policy', 'openrouter-media'].sort());
});

const working = Object.keys(rows).filter(row => !(row in KNOWN_FAILING));
it.each(working)('%s: the app\'s tool reaches the model, the call comes back and the result continues the turn', async row => {
  await rows[row as keyof typeof rows]();
});

// Passes while the row still fails. Once the named fix lands this reports a failure: remove the row from KNOWN_FAILING.
const knownFailing = Object.entries(KNOWN_FAILING);
if (knownFailing.length) {
  it.failing.each(knownFailing)('%s does not run the app\'s tool yet (%s)', async row => {
    await rows[row as keyof typeof rows]();
  });
}
