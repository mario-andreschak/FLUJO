/**
 * The Fleet adapter (#1954): a Fleet model runs on its machine as that machine's agent, over the Responses API.
 * The chat here sends the chat as that machine keeps it and the tools this chat offers, streams the answer, shows
 * that machine's tool steps, runs the calls of its own tools and sends their results back, answers the approvals
 * that machine waits for, cancels a response there on Stop, and says plainly when that machine is too old. When the
 * line breaks it asks what became of its question, so nothing is done twice and half an answer is never a whole one.
 *
 * The other machine's answers are made by the same code that makes them there (the Responses stream builder fed
 * with the run's chat chunks), so these tests check both ends of the wire.
 */
jest.mock('@/backend/services/fleet/patientFetch', () => ({ patientFetch: jest.fn() }));
jest.mock('@/backend/services/fleet/localOrigin', () => ({ localOrigin: () => 'http://127.0.0.1:4321' }));
jest.mock('@/backend/services/fleet/links', () => ({
  getLink: jest.fn(),
  listLinks: jest.fn(async () => []),
  linkName: (link: { localName?: string; card: { name: string }; machineId: string }) => link.localName || link.card.name || link.machineId,
}));
jest.mock('@/backend/services/fleet/client', () => ({ fleetFetch: jest.fn(), fleetReachability: jest.fn() }));
jest.mock('@/backend/services/a2a/client', () => ({ tryAgainMs: () => 1 }));
jest.mock('@/backend/services/fleet/use', () => ({ renewKeyOfModel: jest.fn(async () => 'a-new-key') }));
jest.mock('@/backend/services/fleet/identity', () => ({ nameOfThisMachine: async () => 'Laptop' }));
jest.mock('@/backend/services/mcp', () => ({ mcpService: { callTool: jest.fn(), loadServerConfigs: jest.fn(async () => []) } }));

import { promises as fs } from 'node:fs';
import path from 'node:path';
import type OpenAI from 'openai';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { Model } from '@/shared/types/model';
import type { FleetAgentMark } from '@/shared/fleetModels';
import { FLEET_ASK_METADATA, FLEET_ASK_NOT_KNOWN, FLEET_CALLER_TOOLS_SINCE, FLEET_STEP_RESULT_CHARS } from '@/shared/fleetModels';
import { fleetAgentStep } from '@/app/v1/agentRuns/fleetRun';
import { withLinesApart } from '@/backend/execution/flow/messageClock';
import { prepareProviderWire } from '@/backend/execution/flow/handlers/providerWire';
import { shapeCompletionError } from '@/backend/execution/flow/handlers/providerErrorShape';
import { normalizeChatError } from '@/backend/execution/flow/normalizeError';
import { classifyRecoveryFailure } from '@/backend/execution/flow/recoveryCheckpoint';
import { tellWorkingFolder } from '@/backend/execution/flow/workingFolder';
import { addProject, bindChatProject } from '@/backend/services/projects/projectStore';
import { fleetFetch, fleetReachability } from '@/backend/services/fleet/client';
import { patientFetch } from '@/backend/services/fleet/patientFetch';
import { getLink, listLinks } from '@/backend/services/fleet/links';
import { renewKeyOfModel } from '@/backend/services/fleet/use';
import { mcpService } from '@/backend/services/mcp';
import { FleetAdapter, fleetHistory } from '@/backend/services/model/adapters/fleetAdapter';
import { encodeToolName } from '@/shared/utils/toolNameForAi';
import { FleetModelError } from '@/backend/services/model/adapters/fleetModelError';
import { getCompletionAdapter } from '@/backend/services/model/adapters';
import type { CompletionInput } from '@/backend/services/model/adapters/types';
import { refusalText } from '@/backend/services/approvals/refusalText';
import { runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { createLiveToolApproval } from '@/backend/execution/flow/toolApprovalGate';
import { listPendingToolCalls, resolvePendingApproval } from '@/backend/execution/flow/toolApprovalRegistry';
import { answerOfMachine, brokenAnswer, delta, ended, refusal, type RunChunk } from '../fixtures/fleet/answerOfMachine';
import { waitUntil } from '../helpers/waitFor';
import type { OpenFleetStep } from '@/shared/openaiResponses/fleetSteps';
import type { ChatStreamChunk } from '@/shared/openaiResponses/streamBuilder';

const ONE = 'm_abcdefghijklmnopqrstuvwxyz';
const TWO = 'm_zyxwvutsrqponmlkjihgfedcba';

function fleetModel(overrides: Partial<Model> = {}): Model {
  return {
    id: `fleet:${ONE}:0123456789ab`,
    name: 'model-Claude Haiku',
    displayName: 'Claude Haiku · Fly.io 1',
    provider: 'fleet',
    adapter: 'fleet',
    baseUrl: `http://127.0.0.1:4321/api/fleet/machines/${ONE}/v1`,
    fleet: { machineId: ONE, offered: 'Claude Haiku', callAs: 'model-Claude Haiku', kind: 'model' },
    ...overrides,
  } as Model;
}

/** The other machine's answer to one request: its run's chat chunks, as it sends them on /v1/responses. */
interface There { chunks: RunChunk[]; mark?: FleetAgentMark | 'older'; continues?: boolean }

const FLY = {
  machineId: ONE, localName: 'Fly.io 1', scopesGranted: [], scopesHeld: ['models'], pairedAt: '',
  card: { protocol: 1, machineId: ONE, publicKey: 'k', name: 'flujo-fly-1', kind: 'fly', flujoVersion: '3.51.1', platform: 'linux', addresses: [], issuedAt: '' },
};

let answered: string[] = [];
let stillOpen: OpenFleetStep[] = [];

function answerOf({ chunks, mark = {}, continues }: There, request?: RequestInit): Response {
  const asked = request ? (JSON.parse(String(request.body)) as { metadata: Record<string, string> }).metadata[FLEET_ASK_METADATA] : undefined;
  const { id, response } = answerOfMachine(chunks, {
    asked, ...(mark === 'older' ? {} : { mark }), ...(continues ? { openSteps: stillOpen } : {}), onOpenSteps: open => { stillOpen = open; },
  });
  answered.push(id);
  return response;
}

/** The relay here: that machine surely never got the question. */
const notThere = (): Response => new Response(
  JSON.stringify({ problem: { code: 'PEER_UNREACHABLE', message: 'Fly.io 1 is not reachable.', undelivered: true } }), { status: 502 });
/** The relay here: the question was on its way when the line broke. */
const brokeOnTheWay = (): Response => refusal(502, 'PEER_TIMEOUT', 'Fly.io 1 did not answer in time.', 'fleet_error');

const callsBack = (...calls: Array<{ id: string; name: string; arguments: string }>): ChatStreamChunk[] => [
  { choices: [{ delta: { tool_calls: calls.map((call, index) => ({ index, id: call.id, function: { name: call.name, arguments: call.arguments } })) }, finish_reason: null }] },
  { choices: [{ delta: {}, finish_reason: 'tool_calls' }], flujo_status: 'awaiting_caller_tools' },
];

const messages: OpenAI.ChatCompletionMessageParam[] = [
  { role: 'system', content: 'You are FLUJO here.' },
  { role: 'user', content: 'What is in marker.txt?' },
  { role: 'assistant', content: 'Let me look.', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'call_mcp_tool', arguments: '{}' } }] },
  { role: 'tool', tool_call_id: 'c1', content: 'MARKER-1' },
  { role: 'assistant', content: ' It says MARKER-1.' },
  { role: 'user', content: 'Thanks. And now?' },
];

const localTool: OpenAI.ChatCompletionFunctionTool = { type: 'function', function: { name: 'local_tool', description: 'Reads the marker here.', parameters: { type: 'object', properties: {} } } };

beforeEach(() => {
  jest.clearAllMocks();
  answered = [];
  stillOpen = [];
  jest.mocked(patientFetch).mockReset();
  jest.mocked(fleetFetch).mockReset().mockImplementation(async () => new Response('{}'));
  jest.mocked(fleetReachability).mockReturnValue({} as never);
  jest.mocked(getLink).mockResolvedValue(FLY as never);
});

function machineAnswers(...answers: Array<There | Response>): void {
  for (const answer of answers) jest.mocked(patientFetch).mockImplementationOnce(async (_url, request) => (answer instanceof Response ? answer : answerOf(answer, request)));
}

const sent = (call: number) => JSON.parse(String(jest.mocked(patientFetch).mock.calls[call][1]!.body)) as Record<string, unknown>;
const urlOf = (call: number) => String(jest.mocked(patientFetch).mock.calls[call][0]);
const numberOf = (call: number) => (sent(call).metadata as Record<string, string>)[FLEET_ASK_METADATA];
const stoppedThere = () => jest.mocked(fleetFetch).mock.calls.map(([machineId, address, request]) => [machineId, address, request?.method]);
const failureOf = (running: Promise<unknown>) => running.then(() => undefined, (error: unknown) => error as FleetModelError);

async function run(model: Model, extra: Partial<CompletionInput> = {}) {
  const deltas: Array<{ messageId: string; contentDelta?: string }> = [];
  const live: FlujoChatMessage[] = [];
  const result = await new FleetAdapter().createCompletion({
    model,
    apiKey: 'flujo-fleet-relay-key',
    messages,
    onModelDelta: change => deltas.push(change),
    onTranscriptMessage: message => live.push(message),
    ...extra,
  });
  return { result, deltas, live };
}

describe('what is sent', () => {
  it('posts the chat as the other machine keeps it to the Responses relay, with the tools this chat offers', async () => {
    machineAnswers({ chunks: [delta('Hi'), ended('completed'), '[DONE]'], mark: { conversationId: 'b-1' } });
    await run(fleetModel({ baseUrl: `http://127.0.0.1:4321/api/fleet/machines/${TWO}/v1` }), {
      tools: [localTool], localToolExecutors: { local_tool: async () => ({ content: [] }) },
    });
    expect(urlOf(0)).toBe(`http://127.0.0.1:4321/api/fleet/machines/${ONE}/v1/responses`);
    expect((jest.mocked(patientFetch).mock.calls[0][1]!.headers as Record<string, string>).authorization).toBe('Bearer flujo-fleet-relay-key');
    expect(sent(0)).toEqual({
      model: 'model-Claude Haiku',
      stream: true,
      metadata: { fleetAgent: 'true', requireApproval: 'false', fleetAskId: expect.stringMatching(/^resp_[0-9a-f]{32}$/) },
      tools: [{ type: 'function', name: 'local_tool', description: 'Reads the marker here.', parameters: { type: 'object', properties: {} } }],
      parallel_tool_calls: true,
      input: [
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'What is in marker.txt?' }] },
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Let me look. It says MARKER-1.' }] },
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Thanks. And now?' }] },
      ],
    });
  });

  it('says which app of which machine each tool is, also when three machines have the same app', async () => {
    const THREE = 'm_threeethreeethreeethreeeth';
    const app = (name: string, url: string) => ({ name, transport: 'streamable', serverUrl: url });
    const relay = (machine: string) => `http://127.0.0.1:4321/api/fleet/machines/${machine}/mcp/notes`;
    jest.mocked(mcpService.loadServerConfigs).mockResolvedValue([
      app('notes', 'http://127.0.0.1:9000/mcp'), app('notes-studio', relay(TWO)), app('notes-old', relay(THREE)),
    ] as never);
    jest.mocked(listLinks).mockResolvedValue([{ machineId: TWO, card: { name: 'Studio PC' } }, { machineId: THREE, card: { name: 'Old PC' } }] as never);
    jest.mocked(mcpService.callTool).mockResolvedValue({ success: true, data: { content: [{ type: 'text', text: 'written' }] } } as never);
    const servers = ['notes', 'notes-studio', 'notes-old'];
    const toolNameMap = Object.fromEntries(servers.map(server => [encodeToolName(server, 'note'), { server, tool: 'note' }]));
    const offered = Object.keys(toolNameMap).map((name): OpenAI.ChatCompletionFunctionTool => (
      { type: 'function', function: { name, description: 'Writes a line.', parameters: { type: 'object', properties: {} } } }));

    const wire = await prepareProviderWire('fleet', fleetModel(), [{ id: 'u1', timestamp: 1, role: 'user', content: 'Write it on Old PC.' }], offered, { toolNameMap } as never);
    if (!('apiMessages' in wire)) throw new Error('No wire');
    machineAnswers(
      { chunks: callsBack({ id: 'call_flujo_9', name: 'notes-old_note', arguments: '{"text":"eggs"}' }), mark: { conversationId: 'b-1' } },
      { chunks: [delta('ok'), ended('completed'), '[DONE]'], mark: { conversationId: 'b-1' } },
    );
    const asked: string[] = [];
    const { result } = await run(fleetModel(), { messages: wire.apiMessages, tools: wire.sanitizedTools, toolNameMap,
      requestToolApproval: async call => { asked.push(call.name); return { approved: true }; } });

    expect((sent(0).tools as Array<{ name: string; description: string }>).map(({ name, description }) => [name, description])).toEqual([
      ['notes_note', 'Writes a line. Runs on Laptop, the machine the person chats from.'],
      ['notes-studio_note', 'Writes a line. Runs on Studio PC, in its app "notes".'],
      ['notes-old_note', 'Writes a line. Runs on Old PC, in its app "notes".'],
    ]);
    expect(asked).toEqual([encodeToolName('notes-old', 'note')]);
    expect(jest.mocked(mcpService.callTool).mock.calls[0].slice(0, 2)).toEqual(['notes-old', 'note']);
    expect(result.transcript![0].mcpToolCalls).toEqual({ call_flujo_9: { serverName: 'notes-old', toolName: 'note' } });

    const forOwnAi = await prepareProviderWire('own', { id: 'own', name: 'own', provider: 'openai', adapter: 'openai' } as Model,
      [{ id: 'u1', timestamp: 1, role: 'user', content: 'Hi' }], offered, { toolNameMap } as never);
    if (!('apiMessages' in forOwnAi)) throw new Error('No wire');
    expect(forOwnAi.sanitizedTools?.map(tool => tool.function.description)).toEqual([
      'Writes a line.', 'Writes a line. Runs on Studio PC, in its app "notes".', 'Writes a line. Runs on Old PC, in its app "notes".',
    ]);
  });

  it('says in which folder of this machine the chat works, and the other machine keeps that apart from what the person wrote', async () => {
    const folder = await addProject(await fs.mkdtemp(path.join(process.env.FLUJO_DATA_DIR!, 'folder-')));
    await bindChatProject('fleet-in-folder', folder);
    const [question] = await tellWorkingFolder([{ id: 'u1', timestamp: 1, role: 'user', content: 'Tidy up.' }], 'fleet-in-folder');
    expect(question.workingFolder).toBe(folder);
    const wire = await prepareProviderWire('fleet', fleetModel(), [question], undefined, undefined);
    if (!('apiMessages' in wire)) throw new Error('No wire');

    machineAnswers({ chunks: [delta('Done.'), ended('completed'), '[DONE]'], mark: {} });
    await run(fleetModel(), { messages: wire.apiMessages, conversationId: 'fleet-in-folder' });
    const folderThere = `[FLUJO] The person chats from Laptop. This chat works there in the folder ${folder}. Only tools that run on Laptop reach it.`;
    const text = `Tidy up.\n\n${folderThere}`;
    expect(sent(0).input).toEqual([{ type: 'message', role: 'user', content: [{ type: 'input_text', text }] }]);
    expect(withLinesApart({ role: 'user', content: text })).toEqual({ role: 'user', content: 'Tidy up.', folderThere });
  });

  it('never speaks Chat Completions', async () => {
    machineAnswers({ chunks: [delta('Hi'), ended('completed'), '[DONE]'] });
    await run(fleetModel());
    for (const [url] of jest.mocked(patientFetch).mock.calls) expect(String(url)).not.toContain('chat/completions');
  });

  it('leaves out the turn-only notes at the end of the request', () => {
    const withNote: OpenAI.ChatCompletionMessageParam[] = [...messages, { role: 'user', content: 'Current task list: none' }];
    expect(fleetHistory(withNote, 1)).toEqual(fleetHistory(messages));
  });

  it('is the adapter for Fleet models, including ones saved before #1954', () => {
    expect(getCompletionAdapter(fleetModel())).toBeInstanceOf(FleetAdapter);
    expect(getCompletionAdapter(fleetModel({ provider: 'openai', adapter: 'openai', fleet: undefined }))).toBeInstanceOf(FleetAdapter);
  });
});

describe('the tools this chat offers', () => {
  it('runs a call of its own tool here and sends the result back to the response that waits for it', async () => {
    machineAnswers(
      { chunks: [delta('Checking here.'), ...callsBack({ id: 'call_flujo_1', name: 'local_tool', arguments: '{"path":"marker.txt"}' })], mark: { conversationId: 'b-1' } },
      { chunks: [delta('It says LOCAL-7.'), ended('completed'), '[DONE]'], mark: { conversationId: 'b-1' } },
    );
    const executed: unknown[] = [];
    const contexts: unknown[] = [];
    const { result } = await run(fleetModel(), {
      tools: [localTool],
      localToolExecutors: { local_tool: async (args, context) => {
        executed.push(args);
        contexts.push(context);
        return { content: [{ type: 'text', text: 'LOCAL-7' }] };
      } },
    });
    expect(executed).toEqual([{ path: 'marker.txt' }]);
    expect(contexts).toEqual([expect.objectContaining({ toolCallId: 'call_flujo_1' })]);
    expect(sent(1)).toMatchObject({
      previous_response_id: answered[0],
      input: [{ type: 'function_call_output', call_id: 'call_flujo_1', output: 'LOCAL-7' }],
      tools: [expect.objectContaining({ name: 'local_tool' })],
    });
    expect(result.completion.choices[0].message.content).toBe('It says LOCAL-7.');
    expect(result.transcript!.map(message => message.role)).toEqual(['assistant', 'tool', 'assistant']);
    expect(result.transcript![0]).toMatchObject({ content: 'Checking here.', tool_calls: [{ id: 'call_flujo_1', function: { name: 'local_tool' } }] });
    expect(result.transcript![0].mcpToolCalls).toBeUndefined();
    expect(result.transcript![1]).toMatchObject({ tool_call_id: 'call_flujo_1' });
    expect(result.transcript![2]).toMatchObject({ content: 'It says LOCAL-7.', fleetRun: { conversationId: 'b-1' } });
  });

  it('sends the words of its own tool as they are', async () => {
    const words = 'first line\nsaid "yes"';
    machineAnswers(
      { chunks: callsBack({ id: 'call_flujo_words', name: 'local_tool', arguments: '{}' }), mark: { conversationId: 'b-1' } },
      { chunks: [delta('Done.'), ended('completed'), '[DONE]'], mark: { conversationId: 'b-1' } },
    );
    const { result } = await run(fleetModel(), { tools: [localTool], localToolExecutors: { local_tool: async () => words } });
    expect(sent(1).input).toEqual([{ type: 'function_call_output', call_id: 'call_flujo_words', output: words }]);
    expect(result.transcript!.find(message => message.role === 'tool')).toMatchObject({ content: words });
  });

  it('sends the whole turn again when the other machine no longer keeps the response', async () => {
    machineAnswers(
      { chunks: callsBack({ id: 'call_flujo_2', name: 'local_tool', arguments: '{}' }), mark: { conversationId: 'b-1' } },
      refusal(400, 'previous_response_not_found'),
      { chunks: [delta('Done.'), ended('completed'), '[DONE]'], mark: { conversationId: 'b-1' } },
    );
    const { result } = await run(fleetModel(), { tools: [localTool], localToolExecutors: { local_tool: async () => ({ content: [{ type: 'text', text: 'R' }] }) } });
    expect(sent(2).previous_response_id).toBeUndefined();
    expect((sent(2).input as unknown[]).slice(-2)).toEqual([
      { type: 'function_call', call_id: 'call_flujo_2', name: 'local_tool', arguments: '{}' },
      { type: 'function_call_output', call_id: 'call_flujo_2', output: 'R' },
    ]);
    expect(result.completion.choices[0].message.content).toBe('Done.');
  });

  it('runs a tool server of this machine with this chat\'s approval and the step\'s preset arguments', async () => {
    jest.mocked(mcpService.callTool).mockResolvedValue({ success: true, data: { content: [{ type: 'text', text: 'FROM-L' }] } } as never);
    machineAnswers(
      { chunks: callsBack({ id: 'call_flujo_3', name: 'files__read', arguments: '{"path":"a"}' }), mark: { conversationId: 'b-1' } },
      { chunks: [delta('ok'), ended('completed'), '[DONE]'], mark: { conversationId: 'b-1' } },
    );
    const asked: string[] = [];
    const { result } = await run(fleetModel(), {
      tools: [{ type: 'function', function: { name: 'files__read', parameters: {} } }],
      toolNameMap: { files__read: { server: 'files', tool: 'read', presetArgs: { root: '/data' } } },
      requestToolApproval: async call => { asked.push(call.name); return { approved: true }; },
    });
    expect(asked).toEqual(['files__read']);
    expect(jest.mocked(mcpService.callTool).mock.calls[0].slice(0, 3)).toEqual(['files', 'read', { path: 'a', root: '/data' }]);
    expect(result.transcript![0].mcpToolCalls).toEqual({ call_flujo_3: { serverName: 'files', toolName: 'read' } });
    expect(sent(1).input).toEqual([{ type: 'function_call_output', call_id: 'call_flujo_3', output: 'FROM-L' }]);
  });

  it('tells the model a tool was denied when the person says no, and runs nothing', async () => {
    machineAnswers(
      { chunks: callsBack({ id: 'call_flujo_4', name: 'files__read', arguments: '{}' }), mark: { conversationId: 'b-1' } },
      { chunks: [delta('ok'), ended('completed'), '[DONE]'], mark: { conversationId: 'b-1' } },
    );
    const { result } = await run(fleetModel(), {
      tools: [{ type: 'function', function: { name: 'files__read', parameters: {} } }],
      toolNameMap: { files__read: { server: 'files', tool: 'read' } },
      requestToolApproval: async () => ({ approved: false }),
    });
    expect(result.transcript![1]).toMatchObject({ role: 'tool', toolFailed: true });
    expect(mcpService.callTool).not.toHaveBeenCalled();
    expect(sent(1).input).toEqual([{ type: 'function_call_output', call_id: 'call_flujo_4', output: 'tool denied' }]);
  });

  it('hands a tool it cannot run itself to whoever offered it', async () => {
    machineAnswers(
      { chunks: callsBack({ id: 'call_flujo_5', name: 'app_tool', arguments: '{"q":1}' }), mark: { conversationId: 'b-1' } },
      { chunks: [delta('ok'), ended('completed'), '[DONE]'], mark: { conversationId: 'b-1' } },
    );
    const relayed: unknown[] = [];
    await run(fleetModel(), {
      tools: [{ type: 'function', function: { name: 'app_tool', parameters: {} } }],
      clientToolRelay: { call: async call => { relayed.push(call); return { content: [{ type: 'text', text: 'APP' }] }; } },
    });
    expect(relayed).toEqual([{ name: 'app_tool', arguments: '{"q":1}', providerCallId: 'call_flujo_5' }]);
    expect(sent(1).input).toEqual([{ type: 'function_call_output', call_id: 'call_flujo_5', output: 'APP' }]);
  });

  it('follows the flow\'s handoff once the turn there ends', async () => {
    machineAnswers(
      { chunks: [delta('All done.'), ...callsBack({ id: 'call_flujo_6', name: 'handoff_to_finish', arguments: '{}' })], mark: { conversationId: 'b-1' } },
      { chunks: [ended('completed'), '[DONE]'], mark: { conversationId: 'b-1' } },
    );
    const { result } = await run(fleetModel(), { tools: [{ type: 'function', function: { name: 'handoff_to_finish', parameters: {} } }] });
    expect(sent(1).input).toEqual([{ type: 'function_call_output', call_id: 'call_flujo_6', output: 'Handing off.' }]);
    expect(result.completion.choices[0]).toMatchObject({ finish_reason: 'tool_calls', message: { tool_calls: [{ id: 'call_flujo_6', function: { name: 'handoff_to_finish' } }] } });
    expect(result.transcript!.at(-1)).toMatchObject({ role: 'assistant', content: null, tool_calls: [{ id: 'call_flujo_6' }] });
  });

  it('refuses to start when an offered tool has no way to run, instead of leaving it out', async () => {
    await expect(run(fleetModel(), { tools: [{ type: 'function', function: { name: 'orphan', parameters: {} } }] }))
      .rejects.toThrow('The tool "orphan" was offered without a way to run it.');
    expect(patientFetch).not.toHaveBeenCalled();
  });
});

describe('approvals and Stop', () => {
  it('tells the other machine the level of this chat, and an older one to ask before everything instead of too little', async () => {
    const finished: There = { chunks: [delta('Done'), ended('completed'), '[DONE]'], mark: { conversationId: 'b-1' } };
    const asks = { conversationId: 'chat-here', requestToolApproval: async () => ({ approved: true }) };
    try {
      machineAnswers(finished, finished, finished, finished);
      getConversationStates().set('chat-here', { requireApproval: true } as never);
      await run(fleetModel(), asks);
      getConversationStates().set('chat-here', { requireApproval: true, chosen: { level: 'matters' } } as never);
      await run(fleetModel(), asks);
      getConversationStates().set('chat-here', { requireApproval: false } as never);
      await run(fleetModel(), asks);
      await run(fleetModel());
    } finally { getConversationStates().delete('chat-here'); }
    expect([0, 1, 2, 3].map(call => {
      const { requireApproval, approvalLevel } = sent(call).metadata as Record<string, string>;
      return [requireApproval, approvalLevel];
    })).toEqual([['true', undefined], ['true', 'matters'], ['false', undefined], ['false', undefined]]);
  });

  it('asks the person here for an approval the other machine waits for, and sends the answer back', async () => {
    machineAnswers(
      { chunks: [
        { flujo_step: { type: 'tool_call', calls: [{ id: 'r1', name: 'files__write', arguments: '{"x":1}', server: 'files', tool: 'write' }] } },
        { flujo_approval: { calls: [{ id: 'r1', name: 'files__write', arguments: '{"x":1}', server: 'files', tool: 'write' }] } },
        ended('awaiting_tool_approval'), '[DONE]',
      ], mark: { conversationId: 'b-2' } },
      { chunks: [{ flujo_step: { type: 'tool_result', toolCallId: 'r1', content: 'written' } }, delta('Wrote it.'), ended('completed'), '[DONE]'], mark: { conversationId: 'b-2' }, continues: true },
    );
    const asked: Array<{ id: string; name: string; args: unknown }> = [];
    const { result } = await run(fleetModel(), { requestToolApproval: async call => { asked.push(call); return { approved: true }; } });
    const step = result.transcript![0];
    expect(asked).toEqual([{
      id: step.tool_calls![0].id, name: 'write · Fly.io 1', offeredAs: 'write · Fly.io 1', args: { x: 1 }, asks: { tool: 'write', reason: 'machine', about: 'Fly.io 1' },
      standsFor: { machineId: ONE, toolCallId: 'r1' },
    }]);
    expect(sent(1)).toMatchObject({ previous_response_id: answered[0], input: [{ type: 'mcp_approval_response', approval_request_id: 'mcpr_r1', approve: true }] });
    expect(result.transcript!.map(message => message.role)).toEqual(['assistant', 'tool', 'assistant']);
    expect(result.transcript![1]).toMatchObject({ tool_call_id: step.tool_calls![0].id, content: 'written' });
    expect(result.transcript![2]).toMatchObject({ content: 'Wrote it.' });
    expect(result.transcript![2].fleetRun?.notice).toBeUndefined();
  });

  const waitsForApproval = (id: string): There => ({ chunks: [
    { flujo_step: { type: 'tool_call', calls: [{ id, name: 'files__write', arguments: '{}', server: 'files', tool: 'write' }] } },
    { flujo_approval: { calls: [{ id, name: 'files__write', arguments: '{}', server: 'files', tool: 'write' }] } },
    ended('awaiting_tool_approval'), '[DONE]',
  ], mark: { conversationId: 'b-2' } });

  it('puts an approval the other machine waits for in front of a person here even while this chat does not require approvals', async () => {
    machineAnswers(waitsForApproval('r2'), { chunks: [delta('Wrote it.'), ended('completed'), '[DONE]'], mark: { conversationId: 'b-2' }, continues: true });
    getConversationStates().set('chat-off', { requireApproval: false } as never);
    try {
      const gate = createLiveToolApproval({ conversationId: 'chat-off', level: 'never', followSetting: true });
      const running = run(fleetModel(), { conversationId: 'chat-off', requestToolApproval: gate });
      await waitUntil(() => listPendingToolCalls('chat-off').length > 0, { waitingFor: 'the approval card here' });
      expect(listPendingToolCalls('chat-off')).toEqual([expect.objectContaining({ function: expect.objectContaining({ name: 'write · Fly.io 1' }) })]);
      expect(jest.mocked(patientFetch)).toHaveBeenCalledTimes(1);
      expect(resolvePendingApproval('chat-off', listPendingToolCalls('chat-off')[0].id, { approved: false })).toBe(true);
      await running;
    } finally { getConversationStates().delete('chat-off'); }
    expect(sent(1).input).toEqual([{ type: 'mcp_approval_response', approval_request_id: 'mcpr_r2', approve: false }]);
  });

  it('leaves the other machine waiting for its own chat when nobody here can be asked, and never passes that off as an answer', async () => {
    machineAnswers(waitsForApproval('r3'));
    const gate = createLiveToolApproval({ conversationId: 'headless', level: 'ask', onApprovalRequired: 'fail' });
    const live: FlujoChatMessage[] = [];
    const failure = await failureOf(run(fleetModel(), { requestToolApproval: gate, onTranscriptMessage: message => live.push(message) }));
    expect(failure!.text).toEqual({ code: 'waits-there', machineId: ONE, machineName: 'Fly.io 1' });
    expect(patientFetch).toHaveBeenCalledTimes(1);
    expect(fleetFetch).not.toHaveBeenCalled();
    expect(live.at(-1)!.fleetRun).toMatchObject({ notice: 'awaiting-approval', conversationId: 'b-2' });
  });

  it('cancels the response the other machine keeps when the turn fails here while it waits for this one', async () => {
    machineAnswers({ chunks: callsBack({ id: 'call_flujo_8', name: 'app_tool', arguments: '{}' }), mark: { conversationId: 'b-1' } });
    await expect(run(fleetModel(), {
      tools: [{ type: 'function', function: { name: 'app_tool', parameters: {} } }],
      clientToolRelay: { call: async () => { throw new Error('The app that offered the tool went away.'); } },
    })).rejects.toThrow('went away');
    expect(stoppedThere()).toEqual([[ONE, `/v1/responses/${answered[0]}/cancel`, 'POST']]);
  });

  it('cancels the response the other machine keeps when Stop comes while it waits for this one', async () => {
    machineAnswers({ chunks: callsBack({ id: 'call_flujo_7', name: 'local_tool', arguments: '{}' }), mark: { conversationId: 'b-1' } });
    const stop = new AbortController();
    const slow = async (_args: unknown, context?: { signal?: AbortSignal; toolCallId?: string }) => new Promise((_resolve, reject) => {
      context!.signal!.addEventListener('abort', () => reject(context!.signal!.reason), { once: true });
      stop.abort(new Error('Stopped'));
    });
    await expect(run(fleetModel(), { tools: [localTool], localToolExecutors: { local_tool: slow }, signal: stop.signal })).rejects.toThrow('Stopped');
    expect(stoppedThere()).toEqual([[ONE, `/v1/responses/${answered[0]}/cancel`, 'POST']]);
  });
});

describe('who may use it', () => {
  it('refuses work a linked machine started, so that machine never reaches this one\'s other machines', async () => {
    const adapter = new FleetAdapter();
    await expect(runForLinkedMachine(TWO, () => adapter.createCompletion({ model: fleetModel(), apiKey: 'k', messages })))
      .rejects.toMatchObject({ status: 403, code: 'fleet_model_not_for_linked_work', message: expect.stringContaining(TWO) });
    expect(patientFetch).not.toHaveBeenCalled();
  });

  it('refuses an outside app\'s direct model call, and lets this FLUJO\'s own chats and flows use it', async () => {
    await expect(new FleetAdapter().createCompletion({ model: fleetModel(), apiKey: 'k', messages, caller: 'outside-app', directCompletion: true }))
      .rejects.toMatchObject({ status: 403, code: 'fleet_model_not_for_outside_apps' });
    expect(patientFetch).not.toHaveBeenCalled();
    machineAnswers({ chunks: [delta('Hi'), ended('completed'), '[DONE]'], mark: { conversationId: 'b-1' } });
    const { result } = await run(fleetModel(), { caller: 'flujo', directCompletion: true });
    expect(result.completion.choices[0].message.content).toBe('Hi');
  });
});

describe('what comes back', () => {
  it('marks a step that failed there, and a tool of this machine that failed here', async () => {
    jest.mocked(mcpService.callTool).mockResolvedValue({ success: true, data: { isError: true, content: [{ type: 'text', text: 'No such file.' }] } } as never);
    machineAnswers(
      { chunks: [
        { flujo_step: { type: 'tool_call', calls: [{ id: 'c1', name: 'look', arguments: '{}', server: 'flujo', tool: 'look' }] } },
        { flujo_step: { type: 'tool_result', toolCallId: 'c1', content: 'Nothing there.', failed: true } },
        ...callsBack({ id: 'call_flujo_6', name: 'files__read', arguments: '{}' }),
      ], mark: { conversationId: 'b-1' } },
      { chunks: [delta('ok'), ended('completed'), '[DONE]'], mark: { conversationId: 'b-1' } },
    );
    const { result } = await run(fleetModel(), {
      tools: [{ type: 'function', function: { name: 'files__read', parameters: {} } }],
      toolNameMap: { files__read: { server: 'files', tool: 'read' } },
    });
    expect(result.transcript!.flatMap(message => message.role === 'tool' ? [[message.content, message.toolFailed]] : [])).toEqual([
      ['Nothing there.', true],
      [expect.stringContaining('No such file.'), true],
    ]);
  });

  it('streams the answer and shows each tool step of the other machine, then the answer with where it ran', async () => {
    machineAnswers({ chunks: [
      delta('Let me look.'),
      { flujo_step: { type: 'tool_call', calls: [{ id: 'c9', name: 'call_mcp_tool', arguments: '{"server":"files"}', server: 'flujo', tool: 'call_mcp_tool' }] } },
      { flujo_step: { type: 'tool_result', toolCallId: 'c9', content: 'MARKER-2' } },
      delta('It says MARKER-2.'),
      { ...ended('completed') },
      '[DONE]',
    ], mark: { conversationId: 'b-1' } });
    const { result, deltas, live } = await run(fleetModel());
    expect(result.completion.choices[0].message).toMatchObject({ content: 'It says MARKER-2.' });
    expect(result.completion.choices[0].message.tool_calls).toBeUndefined();
    expect(result.transcript!.map(message => message.role)).toEqual(['assistant', 'tool', 'assistant']);
    const [call, toolResult, answer] = result.transcript!;
    expect(call).toMatchObject({ content: 'Let me look.', tool_calls: [{ function: { name: 'call_mcp_tool', arguments: '{"server":"files"}' } }] });
    expect(call.mcpToolCalls).toEqual({ [call.tool_calls![0].id]: { serverName: 'flujo · Fly.io 1', toolName: 'call_mcp_tool', machine: 'Fly.io 1' } });
    expect(toolResult).toMatchObject({ tool_call_id: call.tool_calls![0].id, content: 'MARKER-2' });
    expect(answer).toMatchObject({ content: 'It says MARKER-2.', fleetRun: { machineId: ONE, machineName: 'Fly.io 1', conversationId: 'b-1' } });
    expect(answer.fleetRun?.notice).toBeUndefined();
    expect(result.liveMessageId).toBe(answer.id);
    expect(deltas.map(change => change.messageId)).toEqual([call.id, answer.id]);
    expect(live.map(message => message.id)).toEqual(result.transcript!.map(message => message.id));
  });

  it('answers with the text written together with the last step when nothing follows it, as the other machine does', async () => {
    machineAnswers({ chunks: [
      { flujo_step: { type: 'tool_call', calls: [{ id: 'c1', name: 'call_mcp_tool', arguments: '{}', server: 'flujo', tool: 'call_mcp_tool' }] } },
      { flujo_step: { type: 'tool_result', toolCallId: 'c1', content: 'MARKER-3' } },
      delta('MARKER-3'),
      { flujo_step: { type: 'tool_call', calls: [{ id: 'c2', name: 'handoff_to_finish_node', arguments: '{}' }] } },
      { flujo_step: { type: 'tool_result', toolCallId: 'c2', content: '{"status":"Handoff processed"}' } },
      ended('completed'),
      '[DONE]',
    ], mark: { conversationId: 'b-3' } });
    const { result, live } = await run(fleetModel());
    expect(result.completion.choices[0].message.content).toBe('MARKER-3');
    const handoff = result.transcript!.find(message => message.role === 'assistant' && message.tool_calls?.[0]?.function.name === 'handoff_to_finish_node');
    expect(handoff?.content).toBe('');
    expect(handoff?.mcpToolCalls).toEqual({ [handoff!.tool_calls![0].id]: { serverName: 'Fly.io 1', toolName: 'handoff_to_finish_node', machine: 'Fly.io 1' } });
    expect(live.filter(message => message.id === handoff?.id).map(message => message.content)).toEqual(['MARKER-3', '']);
    expect(result.transcript!.at(-1)).toMatchObject({ content: 'MARKER-3', fleetRun: { conversationId: 'b-3' } });
  });

  it('keeps with a shortened result what the chat needs to say so in the person\'s language', async () => {
    const long = fleetAgentStep({ id: 't', role: 'tool', tool_call_id: 'c1', content: 'x'.repeat(FLEET_STEP_RESULT_CHARS + 5), timestamp: 1 })!;
    machineAnswers({ chunks: [
      { flujo_step: { type: 'tool_call', calls: [{ id: 'c1', name: 'read', arguments: '{}' }, { id: 'c2', name: 'read', arguments: '{}' }] } },
      { flujo_step: long },
      { flujo_step: { type: 'tool_result', toolCallId: 'c2', content: 'short' } },
      delta('Read.'),
      ended('completed'),
      '[DONE]',
    ], mark: { conversationId: 'b-1' } });
    const { result } = await run(fleetModel());
    const [shortened, whole] = result.transcript!.filter(message => message.role === 'tool');
    expect(shortened).toMatchObject({ content: (long as { content: string }).content, fleetText: { code: 'result-shortened', machineName: 'Fly.io 1', dropped: 5 } });
    expect(whole).not.toHaveProperty('fleetText');
  });

  it('passes on why the other machine answered without its tools', async () => {
    machineAnswers({ chunks: [delta('Plain'), { choices: [{ delta: {}, finish_reason: 'stop' }] }, '[DONE]'], mark: { toolsOff: 'quick-chat-off' } });
    const { result } = await run(fleetModel());
    expect(result.transcript!.at(-1)!.fleetRun).toMatchObject({ notice: 'quick-chat-off' });
  });

  it('keeps the steps of a run that waits for a tool approval it cannot ask here, each with a result', async () => {
    machineAnswers({ chunks: [
      { flujo_step: { type: 'tool_call', calls: [{ id: 'c1', name: 'write_file', arguments: '{}' }] } },
      { flujo_approval: { calls: [{ id: 'c1', name: 'write_file', arguments: '{}' }] } },
      ended('awaiting_tool_approval'),
      '[DONE]',
    ], mark: { conversationId: 'b-2' } });
    const live: FlujoChatMessage[] = [];
    await failureOf(run(fleetModel(), { onTranscriptMessage: message => live.push(message) }));
    expect(live.map(message => message.role)).toEqual(['assistant', 'tool', 'assistant']);
    const stepId = live[0].tool_calls![0].id;
    expect(live[0].mcpToolCalls).toEqual({ [stepId]: { serverName: 'Fly.io 1', toolName: 'write_file', machine: 'Fly.io 1' } });
    expect(live[1]).toMatchObject({ tool_call_id: stepId, content: 'The result of this tool stayed on Fly.io 1.', fleetText: { code: 'result-stayed', machineName: 'Fly.io 1' } });
    expect(live[2].fleetRun).toMatchObject({ notice: 'awaiting-approval', conversationId: 'b-2' });
  });

  it('reports the tokens and context the other machine used, like any other answer', async () => {
    machineAnswers(answerOfMachine([delta('Hi'), ended('completed')], { mark: { conversationId: 'b-1' }, measure: () => ({
      usage: { prompt_tokens: 1200, completion_tokens: 30, total_tokens: 1230, prompt_tokens_details: { cached_tokens: 1000 } },
      contextUsage: { promptTokens: 1200, contextWindow: 200_000, contextWindowSource: 'runtime' },
    }) }).response);
    const { result } = await run(fleetModel());
    expect(result.completion.usage).toEqual({ prompt_tokens: 1200, completion_tokens: 30, total_tokens: 1230, prompt_tokens_details: { cached_tokens: 1000 } });
    expect(result.contextUsage).toEqual({ promptTokens: 1200, contextWindow: 200_000, contextWindowSource: 'runtime' });
  });
});

describe('a run that did not simply finish there', () => {
  const breaksAfter = (text: string, mark: FleetAgentMark = { conversationId: 'b-7', kept: true }) => jest.mocked(patientFetch).mockImplementationOnce(async (_url, request) => {
    const { metadata } = JSON.parse(String(request!.body)) as { metadata: Record<string, string> };
    return brokenAnswer(text, { asked: metadata[FLEET_ASK_METADATA], mark });
  });
  const kept = { conversationId: 'b-7', kept: true } as const;
  const looked = (id: string, content: string): ChatStreamChunk[] => [
    { flujo_step: { type: 'tool_call', calls: [{ id, stepId: `mcp_${id}`, name: 'look', arguments: '{}', server: 'files', tool: 'look' }] } },
    { flujo_step: { type: 'tool_result', toolCallId: id, content } },
  ];

  it('asks at once what became of its question when the line breaks, and takes over the whole answer', async () => {
    breaksAfter('First we');
    machineAnswers({ chunks: [delta('First we look.'), ended('completed'), '[DONE]'], mark: kept });
    const { result, deltas } = await run(fleetModel());
    expect(numberOf(1)).toBe(numberOf(0));
    expect(sent(1)).not.toHaveProperty('input');
    expect(result.transcript).toEqual([expect.objectContaining({ content: 'First we look.', fleetRun: { machineId: ONE, machineName: 'Fly.io 1', conversationId: 'b-7' } })]);
    expect(deltas.map(({ contentDelta }) => contentDelta)).toEqual(['First we', ' look.']);
  });

  it('shows each step once that the machine tells again after the line broke', async () => {
    jest.mocked(patientFetch).mockImplementationOnce(async (_url, request) => {
      const whole = await answerOf({ chunks: [...looked('c1', 'ONE'), ...looked('c2', 'TWO'), ended('completed'), '[DONE]'], mark: kept }, request).text();
      return new Response(whole.slice(0, whole.indexOf('event: response.completed')), { headers: { 'content-type': 'text/event-stream' } });
    });
    machineAnswers({ chunks: [...looked('c1', 'ONE'), ...looked('c2', 'TWO'), delta('Both.'), ended('completed'), '[DONE]'], mark: kept });
    const { result, live } = await run(fleetModel());
    expect(result.transcript!.map(({ content }) => content)).toEqual(['', 'ONE', '', 'TWO', 'Both.']);
    expect(new Set(live.map(({ id }) => id)).size).toBe(live.length);
  });

  it('waits for a machine that is away, says so, and sends a question that never got there once', async () => {
    machineAnswers(notThere(), notThere(), notThere(), { chunks: [delta('Here.'), ended('completed'), '[DONE]'], mark: kept });
    const said: unknown[] = [];
    const { result } = await run(fleetModel(), { onSessionEvent: event => said.push(event) });
    expect([0, 1, 2, 3].map(call => 'input' in sent(call))).toEqual([true, true, true, true]);
    expect(new Set([0, 1, 2, 3].map(numberOf)).size).toBe(1);
    expect(said).toEqual([
      { kind: 'fleet_unreachable', state: 'waiting', app: 'Fly.io 1', there: expect.objectContaining({ problem: 'PEER_UNREACHABLE' }) },
      { kind: 'fleet_unreachable', state: 'back', app: 'Fly.io 1' },
    ]);
    expect(result.completion.choices[0].message.content).toBe('Here.');
  });

  it('says once more why it waits when the machine is on again, but locked', async () => {
    const locked = () => refusal(423, 'encryption_locked', 'Encryption is locked.');
    machineAnswers(brokeOnTheWay(), notThere(), locked(), locked(), { chunks: [delta('Here.'), ended('completed'), '[DONE]'], mark: kept });
    const said: unknown[] = [];
    await run(fleetModel(), { onSessionEvent: ({ state, there }) => said.push([state, there?.code]) });
    expect(said).toEqual([['waiting', 'fleet-problem'], ['waiting', 'locked'], ['back', undefined]]);
  });

  it('asks only for what became of a question that may have got there, and sends it again when that machine never got it', async () => {
    machineAnswers(brokeOnTheWay(), brokeOnTheWay(), refusal(404, FLEET_ASK_NOT_KNOWN), { chunks: [delta('Here.'), ended('completed'), '[DONE]'], mark: kept });
    await run(fleetModel());
    expect([0, 1, 2, 3].map(call => 'input' in sent(call))).toEqual([true, false, false, true]);
  });

  it('goes on while another AI could answer once the machine may be at work on it', async () => {
    machineAnswers(brokeOnTheWay(), { chunks: [delta('Here.'), ended('completed'), '[DONE]'], mark: kept });
    expect((await run(fleetModel(), { keepTrying: false })).result.completion.choices[0].message.content).toBe('Here.');
  });

  it('keeps what came and says so when that machine no longer knows a run it kept, and asks nothing again', async () => {
    breaksAfter('First we');
    machineAnswers(refusal(404, FLEET_ASK_NOT_KNOWN));
    const live: FlujoChatMessage[] = [];
    const failure = await failureOf(run(fleetModel(), { onTranscriptMessage: message => live.push(message) }));
    expect(failure!.text).toEqual({ code: 'run-gone', machineId: ONE, machineName: 'Fly.io 1' });
    expect(live).toEqual([expect.objectContaining({ content: 'First we', fleetRun: expect.objectContaining({ notice: 'cut-off', conversationId: 'b-7' }) })]);
    expect(patientFetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['cannot tell what became of it', () => refusal(400, 'invalid_value', 'input is required')],
    ['was updated meanwhile and does not know it any more', () => refusal(404, FLEET_ASK_NOT_KNOWN)],
  ])('never takes half an answer of an older machine for a whole one, nor asks it again when it may have used tools and %s', async (_title, answer) => {
    breaksAfter('First we', { conversationId: 'b-7' });
    machineAnswers(answer());
    expect((await failureOf(run(fleetModel())))!.text).toEqual({ code: 'cut-off', machineId: ONE, machineName: 'Fly.io 1' });
    expect(patientFetch).toHaveBeenCalledTimes(2);
  });

  it('asks an older machine anew when the AI there had no tools', async () => {
    breaksAfter('First we', {});
    machineAnswers(refusal(400, 'invalid_value', 'input is required'), { chunks: [delta('Whole.'), ended('completed'), '[DONE]'], mark: {} });
    const { result } = await run(fleetModel());
    expect(result.transcript).toEqual([expect.objectContaining({ content: 'Whole.' })]);
    expect(numberOf(2)).not.toBe(numberOf(0));
  });

  it('runs a tool of this chat once, also when the line breaks after its result was sent', async () => {
    let runs = 0;
    machineAnswers({ chunks: callsBack({ id: 'call_1', name: 'local_tool', arguments: '{}' }), mark: kept }, brokeOnTheWay(),
      { chunks: [delta('Done.'), ended('completed'), '[DONE]'], mark: kept });
    const { result } = await run(fleetModel(), { tools: [localTool], localToolExecutors: { local_tool: async () => { runs += 1; return { content: [] }; } } });
    expect(runs).toBe(1);
    expect(sent(2)).not.toHaveProperty('previous_response_id');
    expect(numberOf(2)).toBe(numberOf(1));
    expect(result.completion.choices[0].message.content).toBe('Done.');
  });

  it('ends as stopped, not as a broken line, when the person stops it, and stops the run there', async () => {
    const stop = new AbortController();
    machineAnswers(new Response(new ReadableStream<Uint8Array>({
      start(controller) { stop.signal.addEventListener('abort', () => controller.error(stop.signal.reason)); },
    }), { headers: { 'content-type': 'text/event-stream' } }));
    const running = run(fleetModel(), { signal: stop.signal });
    stop.abort(new DOMException('stopped', 'AbortError'));
    await expect(running).rejects.toThrow('stopped');
  });

  it('stops the run there when the person stops while the machine is away', async () => {
    const stop = new AbortController();
    breaksAfter('First we');
    jest.mocked(patientFetch).mockImplementation(async () => brokeOnTheWay());
    const running = run(fleetModel(), { signal: stop.signal, onSessionEvent: ({ state }) => { if (state === 'waiting') stop.abort(new DOMException('stopped', 'AbortError')); } });
    await expect(running).rejects.toThrow('stopped');
    expect(stoppedThere()).toEqual([[ONE, `/v1/responses/${numberOf(0)}/cancel`, 'POST']]);
  });

  it.each([
    ['was stopped there', [delta('Half an answer'), { choices: [{ delta: { content: '' }, finish_reason: 'error' }], flujo_status: 'stopped' }, '[DONE]'], 'stopped-there', 'stopped', 'Half an answer'],
    ['is paused there', [ended('paused'), '[DONE]'], 'waits-there', 'paused', ''],
  ] as const)('does not end as answered when the run %s', async (_what, chunks, code, notice, content) => {
    machineAnswers({ chunks: [...looked('c1', 'ONE'), ...chunks] as ChatStreamChunk[], mark: { conversationId: 'b-4' } });
    const live: FlujoChatMessage[] = [];
    expect((await failureOf(run(fleetModel(), { onTranscriptMessage: message => live.push(message) })))!.text).toEqual({ code, machineId: ONE, machineName: 'Fly.io 1' });
    expect(live.at(-1)).toMatchObject({ content, fleetRun: { notice, conversationId: 'b-4' } });
  });
});

describe('after a restart of this FLUJO', () => {
  const ASK = { machineId: ONE, modelId: fleetModel().id, nodeId: 'work', after: 'question' } as const;
  const done = (text: string): There => ({ chunks: [delta(text), ended('completed'), '[DONE]'], mark: { conversationId: 'b-1', kept: true } });
  const called = (id: string) => ({
    id: `stream_fleet_resp_first_0`, role: 'assistant', content: 'I check.', timestamp: 2,
    tool_calls: [{ id, type: 'function', function: { name: 'local_tool', arguments: '{}' } }],
  }) as FlujoChatMessage;
  const chat = (linkedAsk: object, ...more: FlujoChatMessage[]) => {
    const state = { conversationId: 'chat-here', linkedAsk: { ...ASK, ...linkedAsk }, messages: [{ id: 'question', role: 'user', content: 'Thanks. And now?', timestamp: 1 }, ...more] };
    getConversationStates().set('chat-here', state as never);
    return state as { linkedAsk?: object };
  };
  const goOn = (extra: Partial<CompletionInput> = {}) => run(fleetModel(), { conversationId: 'chat-here', nodeId: 'work', tools: [localTool], ...extra });
  afterEach(() => { getConversationStates().delete('chat-here'); });

  it('gives the result it has from before for a call that is handed out again, and runs nothing twice', async () => {
    const state = chat({ id: 'resp_second', previous: 'resp_first' }, called('call_flujo_1'),
      { id: 'result-1', role: 'tool', tool_call_id: 'call_flujo_1', content: 'LOCAL-7', timestamp: 3 });
    machineAnswers(refusal(404, FLEET_ASK_NOT_KNOWN),
      { chunks: [delta('I check.'), ...callsBack({ id: 'call_flujo_1', name: 'local_tool', arguments: '{}' })], mark: { conversationId: 'b-1', kept: true } }, done('It says LOCAL-7.'));
    const execute = jest.fn();
    const { result } = await goOn({ localToolExecutors: { local_tool: execute } });
    expect(execute).not.toHaveBeenCalled();
    expect([numberOf(0), numberOf(1)]).toEqual(['resp_second', 'resp_first']);
    expect(sent(2)).toMatchObject({ previous_response_id: 'resp_first', input: [{ type: 'function_call_output', call_id: 'call_flujo_1', output: 'LOCAL-7' }] });
    expect(result.transcript!.map(({ id, content }) => [id, content])).toEqual([
      ['stream_fleet_resp_first_0', 'I check.'], ['result-1', 'LOCAL-7'], [expect.stringMatching(/^stream_fleet_resp_/), 'It says LOCAL-7.'],
    ]);
    expect(state.linkedAsk).toBeUndefined();
  });

  it('follows a hand-off it had answered before', async () => {
    chat({ id: 'resp_second', previous: 'resp_first', handoffs: [{ id: 'call_flujo_9', name: 'handoff_to_finish', args: {} }] });
    machineAnswers(done('All done.'));
    const { result } = await goOn({ localToolExecutors: { local_tool: async () => ({ content: [] }) } });
    expect(result.completion.choices[0]).toMatchObject({ finish_reason: 'tool_calls', message: { content: 'All done.', tool_calls: [{ id: 'call_flujo_9' }] } });
  });

  it('gives a no of the person to the approval that machine asks for again, with the words that came with it', async () => {
    chat({ id: 'resp_first' }, { ...called('mcp_1'), mcpToolCalls: { mcp_1: { serverName: 'files · Fly.io 1', toolName: 'write', machine: 'Fly.io 1' } } } as FlujoChatMessage,
      { id: 'result-1', role: 'tool', tool_call_id: 'mcp_1', content: refusalText('Not that file.'), timestamp: 3 });
    machineAnswers({ chunks: [
      { flujo_step: { type: 'tool_call', calls: [{ id: 'r1', stepId: 'mcp_1', name: 'files__write', arguments: '{}', server: 'files', tool: 'write' }] } },
      { flujo_approval: { calls: [{ id: 'r1', name: 'files__write', arguments: '{}', server: 'files', tool: 'write' }] } },
      ended('awaiting_tool_approval'), '[DONE]',
    ], mark: { conversationId: 'b-1', kept: true } }, done('Fine.'));
    const requestToolApproval = jest.fn();
    await goOn({ requestToolApproval, localToolExecutors: { local_tool: async () => ({ content: [] }) } });
    expect(requestToolApproval).not.toHaveBeenCalled();
    expect(sent(1).input).toEqual([expect.objectContaining({ type: 'mcp_approval_response', approve: false, reason: 'Not that file.' })]);
  });

  it('stops the run there and asks anew when another AI has this step now', async () => {
    chat({ id: 'resp_first', modelId: 'another' });
    machineAnswers(done('Here.'));
    await goOn({ localToolExecutors: { local_tool: async () => ({ content: [] }) } });
    expect(stoppedThere()).toEqual([[ONE, '/v1/responses/resp_first/cancel', 'POST']]);
    expect(sent(0)).toHaveProperty('input');
  });

  it('keeps its question for when the person has answered on the other machine', async () => {
    const state = chat({ id: 'resp_first' });
    machineAnswers({ chunks: [ended('paused'), '[DONE]'], mark: { conversationId: 'b-1', kept: true } });
    await failureOf(goOn({ localToolExecutors: { local_tool: async () => ({ content: [] }) } }));
    expect(state.linkedAsk).toMatchObject({ id: 'resp_first' });
  });
});

describe('older machines', () => {
  it('says once that an older machine answered without its tools', async () => {
    machineAnswers({ chunks: [delta('Plain answer'), { choices: [{ delta: {}, finish_reason: 'stop' }] }, '[DONE]'], mark: 'older' });
    const { result } = await run(fleetModel());
    expect(result.transcript!.at(-1)).toMatchObject({ content: 'Plain answer', fleetRun: { notice: 'older-machine', machineName: 'Fly.io 1' } });
    expect(result.transcript!.at(-1)!.fleetRun?.conversationId).toBeUndefined();
  });

  it('does not say of an AI there that had the tools of this chat that it answered without tools', async () => {
    machineAnswers({ chunks: [delta('Plain answer'), { choices: [{ delta: {}, finish_reason: 'stop' }] }, '[DONE]'], mark: 'older' });
    const { result } = await run(fleetModel(), { tools: [localTool], localToolExecutors: { local_tool: async () => ({ content: [] }) } });
    expect(result.transcript!.at(-1)).toMatchObject({ content: 'Plain answer', fleetRun: { machineName: 'Fly.io 1' } });
    expect(result.transcript!.at(-1)!.fleetRun?.notice).toBeUndefined();
  });

  it(`says a machine refusing this chat's tools needs FLUJO ${FLEET_CALLER_TOOLS_SINCE} or newer, never answering without them`, async () => {
    machineAnswers(refusal(400, 'tools_not_supported_for_this_model', 'Tool definitions are not supported for this model via the direct completion endpoint.'));
    await expect(run(fleetModel(), { tools: [localTool], localToolExecutors: { local_tool: async () => ({ content: [] }) } })).rejects.toMatchObject({
      code: 'fleet_machine_needs_update_for_tools',
      message: `Fly.io 1 needs FLUJO ${FLEET_CALLER_TOOLS_SINCE} or newer for tools; update it on the page Machines.`,
      text: { code: 'needs-update', machineName: 'Fly.io 1', version: FLEET_CALLER_TOOLS_SINCE },
    });
  });

  it('says an older machine\'s agent needs an update when tools were offered, as soon as its answer begins, since it would leave them out', async () => {
    machineAnswers({ chunks: [delta('Done'), { choices: [{ delta: {}, finish_reason: 'stop' }] }, '[DONE]'], mark: 'older' });
    const agent = fleetModel({ name: 'flow-Writer', fleet: { machineId: ONE, offered: 'Writer', callAs: 'flow-Writer', kind: 'agent' } });
    const streamed: unknown[] = [];
    await expect(run(agent, { tools: [localTool], localToolExecutors: { local_tool: async () => ({ content: [] }) }, onModelDelta: change => streamed.push(change) }))
      .rejects.toMatchObject({ code: 'fleet_machine_needs_update_for_tools' });
    expect(streamed).toEqual([]);
    machineAnswers({ chunks: [delta('Done'), { choices: [{ delta: {}, finish_reason: 'stop' }] }, '[DONE]'], mark: 'older' });
    const { result } = await run(agent);
    expect(result.transcript!.at(-1)!.fleetRun?.notice).toBeUndefined();
  });

  it('says a machine without the Responses endpoint is too old to run models for other machines', async () => {
    machineAnswers(new Response('Not Found', { status: 404 }));
    await expect(run(fleetModel())).rejects.toMatchObject({ code: 'fleet_machine_too_old', message: expect.stringContaining('Fly.io 1 runs FLUJO 3.51.1') });
  });
});

describe('failures', () => {
  it('fails with the other machine\'s own words', async () => {
    machineAnswers({ chunks: [{ error: { message: 'Claude is out of credits.', code: 'quota' } }], mark: {} });
    await expect(run(fleetModel())).rejects.toMatchObject({ message: 'Claude is out of credits.', code: 'quota' });
    machineAnswers(notThere());
    await expect(run(fleetModel(), { keepTrying: false })).rejects.toMatchObject({ message: 'Fly.io 1 is not reachable.', status: 502 });
  });

  it.each<[string, () => There | Response, unknown]>([
    ['the run there stopped with its own words', () => ({ chunks: [{ error: { message: 'Claude is out of credits.', code: 'quota' } }], mark: {} }),
      { code: 'run-failed', machineName: 'Fly.io 1', said: 'Claude is out of credits.' }],
    ['the run there stopped without a word', () => ({ chunks: [ended('error'), '[DONE]'], mark: { conversationId: 'b-1' } }),
      { code: 'run-failed', machineName: 'Fly.io 1' }],
    ['an older machine\'s run stopped without a word', () => ({ chunks: [{ error: { message: 'The run on this machine stopped with an error before it answered.', code: 'server_error' } }], mark: {} }),
      { code: 'run-failed', machineName: 'Fly.io 1' }],
    ['the AI model of the run there failed', () => ({ chunks: [{ error: { message: 'Model execution failed: Claude is out of credits.' } }], mark: {} }),
      { code: 'run-failed', machineName: 'Fly.io 1', said: 'Claude is out of credits.' }],
    ['this FLUJO cannot reach the machine, and another AI can answer', () => notThere(),
      { code: 'fleet-problem', problem: 'PEER_UNREACHABLE', machineName: 'Fly.io 1', said: 'Fly.io 1 is not reachable.' }],
    ['the clock of one of the two is wrong', () => new Response(JSON.stringify({ error: { message: 'x', type: 'fleet_error', code: 'CLOCK_SKEW' }, problem: { code: 'CLOCK_SKEW', message: 'The clocks differ.', detail: 'Both times.', action: 'Set them.', clockAheadMs: 3_600_000 } }), { status: 401 }),
      { code: 'fleet-problem', problem: 'CLOCK_SKEW', machineName: 'Fly.io 1', clockAheadMs: 3_600_000, said: 'The clocks differ. Both times. Set them.' }],
    ['the model is no longer offered', () => refusal(404, 'model_not_found', 'This machine no longer offers this model.'),
      { code: 'not-offered', machineName: 'Fly.io 1' }],
    ['the tools there cannot be read', () => refusal(503, 'fleet_agent_unavailable'), { code: 'tools-not-ready', machineName: 'Fly.io 1' }],
    ['the run there no longer waits', () => refusal(409, 'fleet_run_ended'), { code: 'approval-gone', machineName: 'Fly.io 1' }],
    ['the FLUJO there is locked', () => refusal(423, 'encryption_locked', 'Encryption is locked. Unlock FLUJO to continue.'), { code: 'locked', machineName: 'Fly.io 1' }],
    ['the machine refuses for another reason', () => refusal(400, 'brand_new_code', 'No thanks.'), { code: 'refused', machineName: 'Fly.io 1', said: 'No thanks.' }],
    ['the machine answers with nothing', () => new Response('', { status: 500 }), { code: 'refused', machineName: 'Fly.io 1' }],
    ['the machine is too old', () => new Response('Not Found', { status: 404 }), { code: 'too-old', machineName: 'Fly.io 1' }],
  ])('keeps what the chat needs to say in the person\'s language: %s', async (_what, answer, text) => {
    machineAnswers(answer());
    const failure = await failureOf(run(fleetModel(), { keepTrying: false }));
    expect(failure).toBeInstanceOf(FleetModelError);
    expect(failure!.text).toEqual(Object.assign({ machineId: ONE }, text));
    expect(failure!.message).toMatch(/\w/);
  });

  it('keeps its code, status and words when the chat shows the failure, and hides keys in the other machine\'s words', async () => {
    machineAnswers({ chunks: [{ error: { message: 'Refused key sk-abcdefghijklmnop.', code: 'quota' } }], mark: {} });
    const failure = await run(fleetModel()).then(() => undefined, (error: unknown) => error);
    const shaped = shapeCompletionError(failure, 'fleet-model', false);
    if (shaped.success) throw new Error('expected a failure');
    const shown = normalizeChatError(Object.assign(new Error(`Model execution failed: ${shaped.error.message}`), { details: { code: shaped.error.code, ...shaped.error.details } }));
    expect(shown).toMatchObject({ code: 'quota', fleet: { code: 'run-failed', machineName: 'Fly.io 1', said: 'Refused key [REDACTED].' } });

    machineAnswers(notThere());
    const refused = shapeCompletionError(await failureOf(run(fleetModel(), { keepTrying: false })), 'fleet-model', false);
    expect(refused).toMatchObject({ success: false, error: { code: 'PEER_UNREACHABLE', message: 'Fly.io 1 is not reachable.', details: { status: 502 } } });
  });

  it.each<[string, Response, 'retryable_failure' | 'permanent_failure']>([
    ['cannot be reached', notThere(), 'retryable_failure'],
    ['is locked until somebody unlocks it', refusal(423, 'encryption_locked', 'Encryption is locked.'), 'retryable_failure'],
    ['no longer allows it', refusal(403, 'SCOPE_DENIED', 'Not allowed.', 'fleet_error'), 'permanent_failure'],
    ['no longer offers the model', refusal(404, 'model_not_found'), 'permanent_failure'],
  ])('lets work that goes on by itself try again only when that can help: the machine %s', async (_what, answer, classification) => {
    machineAnswers(answer);
    const shaped = shapeCompletionError(await failureOf(run(fleetModel(), { keepTrying: false })), 'fleet-model', false);
    if (shaped.success) throw new Error('expected a failure');
    expect(classifyRecoveryFailure({ success: false, error: `Model execution failed: ${shaped.error.message}`,
      errorDetails: { code: shaped.error.code, ...shaped.error.details } }).classification).toBe(classification);
  });

  it('says plainly when the machine was unlinked since the question', async () => {
    machineAnswers(refusal(403, 'SCOPE_DENIED', 'This relay only answers AI models and apps that were set up on the page Machines.', 'fleet_error'));
    const link = await getLink('any');
    jest.mocked(getLink).mockResolvedValueOnce(link).mockResolvedValue(null);
    await expect(run(fleetModel())).rejects.toMatchObject({ code: 'NOT_LINKED', text: { code: 'fleet-problem', problem: 'NOT_LINKED', machineId: ONE } });
  });

  it('says plainly when the machine is no longer linked, without calling it', async () => {
    jest.mocked(getLink).mockResolvedValue(null);
    await expect(run(fleetModel())).rejects.toMatchObject({ code: 'NOT_LINKED', message: expect.stringContaining('no longer linked'), text: { code: 'fleet-problem', problem: 'NOT_LINKED', machineId: ONE } });
    jest.mocked(getLink).mockResolvedValue({ ...FLY, revokedAt: '2026-12-26T08:00:00.000Z' } as never);
    await expect(run(fleetModel())).rejects.toMatchObject({ code: 'NOT_LINKED', text: { problem: 'NOT_LINKED', machineName: 'Fly.io 1' } });
    expect(patientFetch).not.toHaveBeenCalled();
  });

  it('gets a new key when the old one was retired, and goes on with it', async () => {
    machineAnswers(refusal(403, 'NOT_USED_HERE', 'Use it again.', 'fleet_error'), { chunks: [delta('Hello.'), ended('completed')], mark: {} });
    await run(fleetModel());
    expect(renewKeyOfModel).toHaveBeenCalledWith(ONE, fleetModel().id);
    expect(jest.mocked(patientFetch).mock.calls.at(-1)![1]!.headers).toMatchObject({ authorization: 'Bearer a-new-key' });
  });
});
