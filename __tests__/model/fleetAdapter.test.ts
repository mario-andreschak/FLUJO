/**
 * The Fleet adapter (#1954): a Fleet model runs on its machine as that machine's agent. The chat here sends the chat
 * as that machine keeps it, never offers this machine's tools, streams the answer and shows that machine's tool steps.
 */
jest.mock('@/backend/services/fleet/patientFetch', () => ({ patientFetch: jest.fn() }));
jest.mock('@/backend/services/fleet/localOrigin', () => ({ localOrigin: () => 'http://127.0.0.1:4321' }));
jest.mock('@/backend/services/fleet/links', () => ({
  getLink: jest.fn(),
  linkName: (link: { localName?: string; card: { name: string }; machineId: string }) => link.localName || link.card.name || link.machineId,
}));

import type OpenAI from 'openai';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { Model } from '@/shared/types/model';
import { patientFetch } from '@/backend/services/fleet/patientFetch';
import { getLink } from '@/backend/services/fleet/links';
import { FleetAdapter, fleetHistory } from '@/backend/services/model/adapters/fleetAdapter';
import { getCompletionAdapter } from '@/backend/services/model/adapters';
import { runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';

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

function sse(chunks: unknown[]): Response {
  const text = chunks.map(chunk => `data: ${typeof chunk === 'string' ? chunk : JSON.stringify(chunk)}\n\n`).join('');
  return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const delta = (content: string) => ({ choices: [{ index: 0, delta: { content }, finish_reason: null }] });

const messages: OpenAI.ChatCompletionMessageParam[] = [
  { role: 'system', content: 'You are FLUJO here.' },
  { role: 'user', content: 'What is in marker.txt?' },
  { role: 'assistant', content: 'Let me look.', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'call_mcp_tool', arguments: '{}' } }] },
  { role: 'tool', tool_call_id: 'c1', content: 'MARKER-1' },
  { role: 'assistant', content: ' It says MARKER-1.' },
  { role: 'user', content: 'Thanks. And now?' },
];

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getLink).mockResolvedValue({
    machineId: ONE, localName: 'Fly.io 1', scopesGranted: [], scopesHeld: ['models'], pairedAt: '',
    card: { protocol: 1, machineId: ONE, publicKey: 'k', name: 'flujo-fly-1', kind: 'fly', flujoVersion: '3.51.1', platform: 'linux', addresses: [], issuedAt: '' },
  } as never);
});

async function run(model: Model, chunks: unknown[], extra: Partial<Parameters<FleetAdapter['createCompletion']>[0]> = {}) {
  jest.mocked(patientFetch).mockResolvedValue(sse(chunks));
  const deltas: Array<{ messageId: string; contentDelta?: string }> = [];
  const live: FlujoChatMessage[] = [];
  const result = await new FleetAdapter().createCompletion({
    model,
    apiKey: 'flujo-fleet-relay-key',
    messages,
    tools: [{ type: 'function', function: { name: 'local_tool', parameters: {} } }],
    onModelDelta: change => deltas.push(change),
    onTranscriptMessage: message => live.push(message),
    ...extra,
  });
  return { result, deltas, live };
}

describe('what is sent', () => {
  it('sends the chat as the other machine keeps it, asks for its agent, and never sends this machine\'s tools', async () => {
    await run(fleetModel({ baseUrl: `http://127.0.0.1:4321/api/fleet/machines/${TWO}/v1` }), [{ flujo_fleet_agent: { conversationId: 'b-1' } }, delta('Hi'), '[DONE]']);
    const [url, init] = jest.mocked(patientFetch).mock.calls[0];
    expect(url).toBe(`http://127.0.0.1:4321/api/fleet/machines/${ONE}/v1/chat/completions`);
    expect((init!.headers as Record<string, string>).authorization).toBe('Bearer flujo-fleet-relay-key');
    const body = JSON.parse(String(init!.body));
    expect(body).toEqual({
      model: 'model-Claude Haiku',
      stream: true,
      metadata: { fleetAgent: 'true', requireApproval: 'false' },
      messages: [
        { role: 'user', content: 'What is in marker.txt?' },
        { role: 'assistant', content: 'Let me look. It says MARKER-1.' },
        { role: 'user', content: 'Thanks. And now?' },
      ],
    });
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

describe('tool approvals', () => {
  const sentApproval = (call: number) => JSON.parse(String(jest.mocked(patientFetch).mock.calls[call][1]!.body)).metadata.requireApproval;
  const finished = [{ flujo_fleet_agent: { conversationId: 'b-1' } }, delta('Done'), '[DONE]'];

  it('asks the other machine to wait for each tool approval while this chat requires approvals, and not otherwise', async () => {
    const asks = { conversationId: 'chat-here', requestToolApproval: async () => true };
    try {
      getConversationStates().set('chat-here', { requireApproval: true } as never);
      await run(fleetModel(), finished, asks);
      getConversationStates().set('chat-here', { requireApproval: false } as never);
      await run(fleetModel(), finished, asks);
      await run(fleetModel(), finished);
    } finally { getConversationStates().delete('chat-here'); }
    expect([sentApproval(0), sentApproval(1), sentApproval(2)]).toEqual(['true', 'false', 'false']);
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
    const { result } = await run(fleetModel(), [{ flujo_fleet_agent: { conversationId: 'b-1' } }, delta('Hi'), '[DONE]'], { caller: 'flujo', directCompletion: true });
    expect(result.completion.choices[0].message.content).toBe('Hi');
  });
});

describe('what comes back', () => {
  it('streams the answer and shows each tool step of the other machine, then the answer with where it ran', async () => {
    const { result, deltas, live } = await run(fleetModel(), [
      { flujo_fleet_agent: { conversationId: 'b-1' }, choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] },
      delta('Let me look.'),
      { choices: [{ index: 0, delta: {} }], flujo_step: { type: 'tool_call', calls: [{ id: 'c9', name: 'call_mcp_tool', arguments: '{"server":"files"}', server: 'flujo', tool: 'call_mcp_tool' }] } },
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'x', function: { name: 'should_be_ignored' } }] } }] },
      { choices: [{ index: 0, delta: {} }], flujo_step: { type: 'tool_result', toolCallId: 'c9', content: 'MARKER-2' } },
      delta('It says MARKER-2.'),
      { choices: [{ index: 0, delta: { content: '' }, finish_reason: 'stop' }], flujo_status: 'completed' },
      '[DONE]',
    ]);
    expect(result.completion.choices[0].message).toMatchObject({ content: 'It says MARKER-2.' });
    expect(result.completion.choices[0].message.tool_calls).toBeUndefined();
    expect(result.transcript!.map(message => message.role)).toEqual(['assistant', 'tool', 'assistant']);
    const [call, toolResult, answer] = result.transcript!;
    expect(call).toMatchObject({ content: 'Let me look.', tool_calls: [{ id: 'c9', function: { name: 'call_mcp_tool' } }],
      mcpToolCalls: { c9: { serverName: 'flujo · Fly.io 1', toolName: 'call_mcp_tool' } } });
    expect(toolResult).toMatchObject({ tool_call_id: 'c9', content: 'MARKER-2' });
    expect(answer).toMatchObject({ content: 'It says MARKER-2.', fleetRun: { machineId: ONE, machineName: 'Fly.io 1', conversationId: 'b-1' } });
    expect(answer.fleetRun?.notice).toBeUndefined();
    expect(result.liveMessageId).toBe(answer.id);
    expect(deltas.map(change => change.messageId)).toEqual([call.id, answer.id]);
    expect(live.map(message => message.id)).toEqual(result.transcript!.map(message => message.id));
  });

  it('answers with the text written together with the last step when nothing follows it, as the other machine does', async () => {
    const { result, live } = await run(fleetModel(), [
      { flujo_fleet_agent: { conversationId: 'b-3' } },
      { flujo_step: { type: 'tool_call', calls: [{ id: 'c1', name: 'call_mcp_tool', arguments: '{}', server: 'flujo', tool: 'call_mcp_tool' }] } },
      { flujo_step: { type: 'tool_result', toolCallId: 'c1', content: 'MARKER-3' } },
      delta('MARKER-3'),
      { flujo_step: { type: 'tool_call', calls: [{ id: 'c2', name: 'handoff_to_finish_node', arguments: '{}' }] } },
      { flujo_step: { type: 'tool_result', toolCallId: 'c2', content: '{"status":"Handoff processed"}' } },
      { choices: [{ index: 0, delta: { content: '' }, finish_reason: 'stop' }], flujo_status: 'completed' },
      '[DONE]',
    ]);
    expect(result.completion.choices[0].message.content).toBe('MARKER-3');
    const handoff = result.transcript!.find(message => message.role === 'assistant' && message.tool_calls?.[0]?.id === 'c2');
    expect(handoff?.content).toBe('');
    expect(live.filter(message => message.id === handoff?.id).map(message => message.content)).toEqual(['MARKER-3', '']);
    expect(result.transcript!.at(-1)).toMatchObject({ content: 'MARKER-3', fleetRun: { conversationId: 'b-3' } });
  });

  it('says once that an older machine answered without its tools', async () => {
    const { result } = await run(fleetModel(), [delta('Plain answer'), { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c', function: { name: 'x' } }] } }] }, '[DONE]']);
    const answer = result.transcript!.at(-1)!;
    expect(answer).toMatchObject({ content: 'Plain answer', fleetRun: { notice: 'older-machine', machineName: 'Fly.io 1' } });
    expect(answer.fleetRun?.conversationId).toBeUndefined();
    const agent = await run(fleetModel({ name: 'flow-Writer', fleet: { machineId: ONE, offered: 'Writer', callAs: 'flow-Writer', kind: 'agent' } }), [delta('Done'), '[DONE]']);
    expect(agent.result.transcript!.at(-1)!.fleetRun?.notice).toBeUndefined();
  });

  it('passes on why the other machine answered without its tools', async () => {
    const { result } = await run(fleetModel(), [{ flujo_fleet_agent: { toolsOff: 'quick-chat-off' } }, delta('Plain'), '[DONE]']);
    expect(result.transcript!.at(-1)!.fleetRun).toMatchObject({ notice: 'quick-chat-off' });
  });

  it('says the other machine waits for a tool approval, and gives a tool step without its result a result', async () => {
    const { result } = await run(fleetModel(), [
      { flujo_fleet_agent: { conversationId: 'b-2' } },
      { flujo_step: { type: 'tool_call', calls: [{ id: 'c1', name: 'write_file', arguments: '{}' }] } },
      { choices: [{ index: 0, delta: { content: '' }, finish_reason: 'stop' }], flujo_status: 'awaiting_tool_approval' },
      '[DONE]',
    ]);
    expect(result.transcript!.map(message => message.role)).toEqual(['assistant', 'tool', 'assistant']);
    expect(result.transcript![0].mcpToolCalls).toEqual({ c1: { serverName: 'Fly.io 1', toolName: 'write_file' } });
    expect(result.transcript![1]).toMatchObject({ tool_call_id: 'c1', content: 'The result of this tool stayed on Fly.io 1.' });
    expect(result.transcript![2].fleetRun).toMatchObject({ notice: 'awaiting-approval', conversationId: 'b-2' });
  });
});

describe('a run that did not simply finish there', () => {
  it('keeps what the other machine wrote and says it stopped the run there, even after an error finish reason', async () => {
    const { result } = await run(fleetModel(), [
      { flujo_fleet_agent: { conversationId: 'b-4' } },
      delta('Half an answer'),
      { choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }], flujo_status: 'stopped' },
      { choices: [{ index: 0, delta: {}, finish_reason: 'error' }] },
      '[DONE]',
    ]);
    expect(result.transcript!.at(-1)).toMatchObject({ content: 'Half an answer', fleetRun: { notice: 'stopped', conversationId: 'b-4' } });
  });

  it('says the run there is paused', async () => {
    const { result } = await run(fleetModel(), [
      { flujo_fleet_agent: { conversationId: 'b-5' } },
      { choices: [{ index: 0, delta: { content: '' }, finish_reason: 'stop' }], flujo_status: 'paused' },
      '[DONE]',
    ]);
    expect(result.transcript!.at(-1)!.fleetRun).toMatchObject({ notice: 'paused', conversationId: 'b-5' });
  });

  it('says the connection ended before the run there did, instead of passing half an answer off as finished', async () => {
    const { result } = await run(fleetModel(), [{ flujo_fleet_agent: { conversationId: 'b-6' } }, delta('Partial')]);
    expect(result.transcript!.at(-1)).toMatchObject({ content: 'Partial', fleetRun: { notice: 'cut-off', conversationId: 'b-6' } });
    const plain = await run(fleetModel(), [{ flujo_fleet_agent: {} }, delta('Plain'), { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }, '[DONE]']);
    expect(plain.result.transcript!.at(-1)!.fleetRun?.notice).toBeUndefined();
  });
});

describe('failures', () => {
  it('fails with the other machine\'s own words', async () => {
    jest.mocked(patientFetch).mockResolvedValue(sse([{ flujo_fleet_agent: {} }, { error: { message: 'Claude is out of credits.', code: 'quota' } }]));
    await expect(new FleetAdapter().createCompletion({ model: fleetModel(), apiKey: 'k', messages })).rejects.toMatchObject({ message: 'Claude is out of credits.', code: 'quota' });
    jest.mocked(patientFetch).mockResolvedValue(new Response(JSON.stringify({ error: { message: 'Fly.io 1 is not reachable.', type: 'fleet_error', code: 'PEER_UNREACHABLE' } }), { status: 502 }));
    await expect(new FleetAdapter().createCompletion({ model: fleetModel(), apiKey: 'k', messages })).rejects.toMatchObject({ message: 'Fly.io 1 is not reachable.', status: 502 });
  });

  it('says plainly when the machine is no longer linked, without calling it', async () => {
    jest.mocked(getLink).mockResolvedValue(null);
    await expect(new FleetAdapter().createCompletion({ model: fleetModel(), apiKey: 'k', messages })).rejects.toThrow('no longer linked');
    expect(patientFetch).not.toHaveBeenCalled();
  });
});
