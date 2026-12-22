/**
 * #1975: POST /v1/messages supports tools for models that run their own tool
 * loop (the Claude subscription, Codex, Antigravity). The caller's tool reaches
 * the model, the model's call comes back as a tool_use block, streamed and not,
 * and the caller's tool_result continues the same run. A result that arrives
 * after the run was released is answered by replaying the history.
 */
jest.mock('@/backend/execution/flow/FlowExecutor', () => ({ FlowExecutor: { conversationStates: new Map() } }));
jest.mock('@/backend/execution/flow/runFlow', () => ({ runFlow: jest.fn() }));

const mockStore: Record<string, unknown> = {};
jest.mock('@/utils/storage/backend', () => ({
  saveItem: jest.fn(async (key: string, value: unknown) => { mockStore[key] = value; }),
  loadItem: jest.fn(async (key: string, fallback: unknown) => (key in mockStore ? mockStore[key] : fallback)),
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
const mockModel = { current: undefined as unknown };
jest.mock('@/backend/services/model/adapters', () => ({ getCompletionAdapter: jest.fn(() => mockModel.current) }));

import { NextRequest } from 'next/server';
import { handleMessagesRequest } from '@/app/v1/messages/messagesService';
import { acquireChatIngress } from '@/utils/http/chatIngress';
import { StorageKey } from '@/shared/types/storage';
import { parkedClientToolTurnCount } from '@/backend/services/model/clientTools/clientToolTurns';
import { SENT_WITH_RESULTS } from '@/backend/services/model/clientTools/directTurn';
import { waitUntil } from '../helpers/waitFor';
import { createMarkerModel, markerModel, MARKER_TOOL_NAME, parseSse } from '../helpers/callerToolModel';

const markerTool = { name: MARKER_TOOL_NAME, description: 'Read the marker file', input_schema: { type: 'object', properties: { path: { type: 'string' } } } };
const question = { role: 'user', content: 'What does the marker say?' };

async function post(body: Record<string, unknown>) {
  const request = new NextRequest('http://localhost/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': 'placeholder' },
    body: JSON.stringify({ model: 'model-Haiku', max_tokens: 1024, tools: [markerTool], ...body }),
  });
  const ingress = acquireChatIngress(request);
  try { return await handleMessagesRequest(request, ingress); } finally { ingress.release(); }
}

let model: ReturnType<typeof createMarkerModel>;
const previousWait = process.env.FLUJO_TEST_CALLER_TOOL_WAIT_MS;
beforeEach(() => {
  mockStore[StorageKey.MODELS] = [markerModel];
  model = createMarkerModel();
  mockModel.current = model.adapter;
});
afterEach(() => {
  if (previousWait === undefined) delete process.env.FLUJO_TEST_CALLER_TOOL_WAIT_MS;
  else process.env.FLUJO_TEST_CALLER_TOOL_WAIT_MS = previousWait;
});

it('returns the model\'s call as a tool_use block and continues the same run with the tool_result', async () => {
  const first = await post({ messages: [question] });
  expect(first.status).toBe(200);
  const message = await first.json();
  expect(message).toMatchObject({ stop_reason: 'tool_use', content: [
    { type: 'text', text: 'Reading the marker. ' },
    { type: 'tool_use', name: MARKER_TOOL_NAME, input: { path: 'marker.txt' } },
  ] });
  const call = message.content[1];
  expect(call.id).toMatch(/^call_flujo_[0-9a-f]{32}$/);

  const second = await post({ messages: [question,
    { role: 'assistant', content: message.content },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: call.id, content: 'RECEIPT-7731' }] },
  ] });
  expect(await second.json()).toMatchObject({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'The marker says RECEIPT-7731.' }] });
  expect(model.runs).toHaveLength(1);
});

it('streams the call as a tool_use block and streams the rest of the same run after the result', async () => {
  const first = parseSse(await (await post({ messages: [question], stream: true })).text());
  const started = first.find(event => event.event === 'content_block_start' && event.data.content_block.type === 'tool_use');
  expect(started?.data.content_block).toMatchObject({ name: MARKER_TOOL_NAME, id: expect.stringMatching(/^call_flujo_/) });
  const input = first.filter(event => event.event === 'content_block_delta' && event.data.delta.type === 'input_json_delta')
    .map(event => event.data.delta.partial_json).join('');
  expect(JSON.parse(input)).toEqual({ path: 'marker.txt' });
  expect(first.find(event => event.event === 'message_delta')?.data.delta.stop_reason).toBe('tool_use');

  const id = started!.data.content_block.id;
  const second = parseSse(await (await post({ stream: true, messages: [question,
    { role: 'assistant', content: [{ type: 'tool_use', id, name: MARKER_TOOL_NAME, input: { path: 'marker.txt' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'RECEIPT-2' }] },
  ] })).text());
  const text = second.filter(event => event.event === 'content_block_delta' && event.data.delta.type === 'text_delta')
    .map(event => event.data.delta.text).join('');
  expect(text).toContain('The marker says RECEIPT-2.');
  expect(second.find(event => event.event === 'message_delta')?.data.delta.stop_reason).toBe('end_turn');
  expect(model.runs).toHaveLength(1);
});

it('answers a result that comes after the run was released from the history it was sent', async () => {
  process.env.FLUJO_TEST_CALLER_TOOL_WAIT_MS = '30';
  const message = await (await post({ messages: [question] })).json();
  await waitUntil(() => parkedClientToolTurnCount() === 0, { waitingFor: 'the run to be released' });
  const call = message.content.find((block: { type: string }) => block.type === 'tool_use');
  const late = await post({ messages: [question,
    { role: 'assistant', content: message.content },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: call.id, content: 'RECEIPT-LATE' }] },
  ] });
  expect(await late.json()).toMatchObject({ content: [{ type: 'text', text: 'The marker says RECEIPT-LATE.' }] });
  expect(model.runs).toHaveLength(2);
  expect(model.runs[1].messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: call.id, content: 'RECEIPT-LATE' });
});

describe('a tool_result that comes with more in the same message', () => {
  const PNG = 'iVBORw0KGgo=';
  async function firstCall() {
    const message = await (await post({ messages: [question] })).json();
    return { content: message.content, call: message.content.find((block: { type: string }) => block.type === 'tool_use') };
  }

  it('continues the same run and gives the waiting model the text sent next to the result', async () => {
    const { content, call } = await firstCall();
    const second = await post({ messages: [question, { role: 'assistant', content }, { role: 'user', content: [
      { type: 'tool_result', tool_use_id: call.id, content: 'RECEIPT-21' },
      { type: 'text', text: '<system-reminder>Keep it short.</system-reminder>' },
    ] }] });
    expect(await second.json()).toMatchObject({ content: [{ type: 'text', text: 'The marker says RECEIPT-21.' }] });
    expect(model.runs).toHaveLength(1);
    expect(model.results[0].content).toEqual([
      { type: 'text', text: 'RECEIPT-21' },
      { type: 'text', text: SENT_WITH_RESULTS },
      { type: 'text', text: '<system-reminder>Keep it short.</system-reminder>' },
    ]);
    expect(parkedClientToolTurnCount()).toBe(0);
  });

  it('continues the same run and gives the waiting model the picture the result holds', async () => {
    const { content, call } = await firstCall();
    const second = await post({ messages: [question, { role: 'assistant', content }, { role: 'user', content: [
      { type: 'tool_result', tool_use_id: call.id, content: [
        { type: 'text', text: 'RECEIPT-22' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } },
      ] },
    ] }] });
    expect(await second.json()).toMatchObject({ content: [{ type: 'text', text: 'The marker says RECEIPT-22.' }] });
    expect(model.runs).toHaveLength(1);
    expect(model.results[0].content).toEqual([{ type: 'text', text: 'RECEIPT-22' }, { type: 'image', mimeType: 'image/png', data: PNG }]);
    expect(parkedClientToolTurnCount()).toBe(0);
  });
});
