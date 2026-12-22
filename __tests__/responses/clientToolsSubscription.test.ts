/**
 * #1975: POST /v1/responses supports tools for models that run their own tool
 * loop (the Claude subscription, Codex, Antigravity). The caller's tool reaches
 * the model, the model's call comes back as a function_call item, streamed and
 * not, and the caller's function_call_output continues the same run. A result
 * that arrives after the run was released is answered by replaying the history.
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
import { handleResponsesRequest } from '@/app/v1/responses/responsesService';
import { acquireChatIngress } from '@/utils/http/chatIngress';
import { StorageKey } from '@/shared/types/storage';
import { parkedClientToolTurnCount } from '@/backend/services/model/clientTools/clientToolTurns';
import { SENT_WITH_RESULTS } from '@/backend/services/model/clientTools/directTurn';
import { waitUntil } from '../helpers/waitFor';
import { createMarkerModel, markerModel, MARKER_TOOL_NAME, parseSse } from '../helpers/callerToolModel';

const markerTool = { type: 'function', name: MARKER_TOOL_NAME, description: 'Read the marker file',
  parameters: { type: 'object', properties: { path: { type: 'string' } } } };
const question = { role: 'user', content: 'What does the marker say?' };

async function post(body: Record<string, unknown>) {
  const request = new NextRequest('http://localhost/v1/responses', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'model-Haiku', tools: [markerTool], ...body }),
  });
  const ingress = acquireChatIngress(request);
  try { return await handleResponsesRequest(request, ingress); } finally { ingress.release(); }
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

it('returns the model\'s call as a function_call item and continues the same run with its output', async () => {
  const first = await post({ input: [question] });
  expect(first.status).toBe(200);
  const response = await first.json();
  expect(response).toMatchObject({ status: 'completed', output: [
    { type: 'message', content: [{ type: 'output_text', text: 'Reading the marker. ' }] },
    { type: 'function_call', name: MARKER_TOOL_NAME, arguments: '{"path":"marker.txt"}' },
  ] });
  const call = response.output[1];
  expect(call.call_id).toMatch(/^call_flujo_[0-9a-f]{32}$/);

  const second = await post({ input: [question,
    { type: 'function_call', call_id: call.call_id, name: call.name, arguments: call.arguments },
    { type: 'function_call_output', call_id: call.call_id, output: 'RECEIPT-4410' },
  ] });
  expect(await second.json()).toMatchObject({ status: 'completed', output_text: 'The marker says RECEIPT-4410.' });
  expect(model.runs).toHaveLength(1);
});

it('streams the call as a function_call item and streams the rest of the same run after its output', async () => {
  const first = parseSse(await (await post({ input: [question], stream: true })).text());
  const added = first.find(event => event.event === 'response.output_item.added' && event.data.item.type === 'function_call');
  expect(added?.data.item).toMatchObject({ name: MARKER_TOOL_NAME, call_id: expect.stringMatching(/^call_flujo_/) });
  expect(first.at(-1)?.data.response.output.at(-1)).toMatchObject({ type: 'function_call', arguments: '{"path":"marker.txt"}' });

  const callId = added!.data.item.call_id;
  const second = parseSse(await (await post({ stream: true, input: [question,
    { type: 'function_call', call_id: callId, name: MARKER_TOOL_NAME, arguments: '{"path":"marker.txt"}' },
    { type: 'function_call_output', call_id: callId, output: 'RECEIPT-5' },
  ] })).text());
  const text = second.filter(event => event.event === 'response.output_text.delta').map(event => event.data.delta).join('');
  expect(text).toContain('The marker says RECEIPT-5.');
  expect(second.at(-1)?.data.response.status).toBe('completed');
  expect(model.runs).toHaveLength(1);
});

it('answers an output that comes after the run was released from the history it was sent', async () => {
  process.env.FLUJO_TEST_CALLER_TOOL_WAIT_MS = '30';
  const response = await (await post({ input: [question] })).json();
  await waitUntil(() => parkedClientToolTurnCount() === 0, { waitingFor: 'the run to be released' });
  const call = response.output.find((item: { type: string }) => item.type === 'function_call');
  const late = await post({ input: [question,
    { type: 'function_call', call_id: call.call_id, name: call.name, arguments: call.arguments },
    { type: 'function_call_output', call_id: call.call_id, output: 'RECEIPT-LATE' },
  ] });
  expect(await late.json()).toMatchObject({ output_text: 'The marker says RECEIPT-LATE.' });
  expect(model.runs).toHaveLength(2);
  expect(model.runs[1].messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: call.call_id, content: 'RECEIPT-LATE' });
});

describe('a function_call_output that comes with more', () => {
  const PNG = 'iVBORw0KGgo=';
  async function firstCall() {
    const response = await (await post({ input: [question] })).json();
    const call = response.output.find((item: { type: string }) => item.type === 'function_call');
    return { type: 'function_call', call_id: call.call_id, name: call.name, arguments: call.arguments };
  }

  it('continues the same run and gives the waiting model the text sent after the output', async () => {
    const call = await firstCall();
    const second = await post({ input: [question, call,
      { type: 'function_call_output', call_id: call.call_id, output: 'RECEIPT-23' },
      { role: 'user', content: 'Keep it short.' },
    ] });
    expect(await second.json()).toMatchObject({ output_text: 'The marker says RECEIPT-23.' });
    expect(model.runs).toHaveLength(1);
    expect(model.results[0].content).toEqual([
      { type: 'text', text: 'RECEIPT-23' },
      { type: 'text', text: SENT_WITH_RESULTS },
      { type: 'text', text: 'Keep it short.' },
    ]);
    expect(parkedClientToolTurnCount()).toBe(0);
  });

  it('continues the same run and gives the waiting model the picture the output holds', async () => {
    const call = await firstCall();
    const second = await post({ input: [question, call, { type: 'function_call_output', call_id: call.call_id, output: [
      { type: 'input_text', text: 'RECEIPT-24' },
      { type: 'input_image', image_url: `data:image/png;base64,${PNG}` },
    ] }] });
    expect(await second.json()).toMatchObject({ output_text: 'The marker says RECEIPT-24.' });
    expect(model.runs).toHaveLength(1);
    expect(model.results[0].content).toEqual([{ type: 'text', text: 'RECEIPT-24' }, { type: 'image', mimeType: 'image/png', data: PNG }]);
    expect(parkedClientToolTurnCount()).toBe(0);
  });
});
