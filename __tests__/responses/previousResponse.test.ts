/**
 * `previous_response_id` (#1954): FLUJO keeps a response only while it waits for its caller's tool results, so the
 * caller can continue it with just those results. Anything else is told plainly to send the whole conversation.
 * `POST /v1/responses/{id}/cancel` gives up on such a response.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { installPrivateProfileFixture } from '../utils/privateProfileFixture';

jest.mock('@/backend/execution/flow/FlowExecutor', () => ({ FlowExecutor: { conversationStates: new Map() } }));
jest.mock('@/backend/execution/flow/runFlow', () => ({ runFlow: jest.fn() }));
jest.mock('@/backend/services/model', () => ({ modelService: { generateChatCompletion: jest.fn() } }));
jest.mock('@/backend/services/fleet/internalAuth', () => ({ readFleetPrincipal: jest.fn(async () => null) }));
jest.mock('@/backend/services/model/clientTools/clientToolTurns', () => ({ cancelClientToolTurn: jest.fn(async () => true) }));

import { NextRequest } from 'next/server';
import { handleResponsesRequest, PREVIOUS_RESPONSE_GONE } from '@/app/v1/responses/responsesService';
import { cancelWaitingResponse } from '@/app/v1/responses/cancelResponse';
import { modelService } from '@/backend/services/model';
import { cancelClientToolTurn } from '@/backend/services/model/clientTools/clientToolTurns';
import { acquireChatIngress } from '@/utils/http/chatIngress';
import { _resetWaitingResponsesForTests } from '@/app/v1/responses/waitingResponses';

const generateChatCompletion = modelService.generateChatCompletion as jest.Mock;

const completion = (message: Record<string, unknown>, finishReason = 'stop') => ({
  success: true,
  completion: {
    id: 'chatcmpl-1', object: 'chat.completion', created: 1_700_000_000, model: 'upstream-model',
    choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: finishReason }],
  },
});
const callsWeather = () => completion({
  content: 'Let me check.', tool_calls: [{ id: 'call_flujo_9', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Oslo"}' } }],
}, 'tool_calls');

async function post(body: unknown) {
  const request = new NextRequest('http://localhost/v1/responses', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const ingress = acquireChatIngress(request);
  try { return await handleResponsesRequest(request, ingress); }
  finally { ingress.release(); }
}

const weatherTool = { type: 'function', name: 'get_weather', parameters: { type: 'object', properties: { city: { type: 'string' } } } };
const cancel = (id: string) => cancelWaitingResponse(new Request(`http://localhost/v1/responses/${id}/cancel`, { method: 'POST' }), id);

let privateFixture: Awaited<ReturnType<typeof installPrivateProfileFixture>>;

beforeEach(async () => {
  privateFixture = await installPrivateProfileFixture();
  _resetWaitingResponsesForTests();
  jest.clearAllMocks();
});

afterEach(async () => {
  _resetWaitingResponsesForTests();
  await privateFixture.restore();
});

describe('previous_response_id', () => {
  it('continues a response that waits for the caller\'s tool results with just those results', async () => {
    generateChatCompletion.mockResolvedValueOnce(callsWeather());
    const first = await (await post({ model: 'model-Test', input: 'Weather in Oslo?', tools: [weatherTool] })).json();
    expect(first.output.at(-1)).toMatchObject({ type: 'function_call', call_id: 'call_flujo_9' });

    generateChatCompletion.mockResolvedValueOnce(completion({ content: 'It is sunny.' }));
    const second = await (await post({
      model: 'model-Test', tools: [weatherTool], previous_response_id: first.id,
      input: [{ type: 'function_call_output', call_id: 'call_flujo_9', output: 'sunny' }],
    })).json();
    expect(generateChatCompletion.mock.calls[1][0].messages).toEqual([
      { role: 'user', content: 'Weather in Oslo?' },
      { role: 'assistant', content: 'Let me check.', tool_calls: [{ id: 'call_flujo_9', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Oslo"}' } }] },
      { role: 'tool', tool_call_id: 'call_flujo_9', content: 'sunny' },
    ]);
    expect(second).toMatchObject({ status: 'completed', output_text: 'It is sunny.', previous_response_id: first.id });
  });

  it('loads a packed waiting response from disk after its process memory is gone', async () => {
    generateChatCompletion.mockResolvedValueOnce(callsWeather());
    const first = await (await post({ model: 'model-Test', input: 'Weather in Oslo?', tools: [weatherTool] })).json();

    const waitingDirectory = path.join(privateFixture.root, 'workspaces', 'default-workspace', 'waiting-responses');
    const files = await fs.readdir(waitingDirectory);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/\.json\.gz$/);
    expect([...await fs.readFile(path.join(waitingDirectory, files[0]))].slice(0, 2)).toEqual([0x1f, 0x8b]);

    _resetWaitingResponsesForTests();
    generateChatCompletion.mockResolvedValueOnce(completion({ content: 'It is sunny.' }));
    const continued = await post({
      model: 'model-Test', tools: [weatherTool], previous_response_id: first.id,
      input: [{ type: 'function_call_output', call_id: 'call_flujo_9', output: 'sunny' }],
    });
    expect(continued.status).toBe(200);
    expect(await fs.readdir(waitingDirectory)).toEqual([]);
  });

  it('keeps a streamed response that waits too, and each kept response serves one continuation', async () => {
    generateChatCompletion.mockResolvedValueOnce(callsWeather());
    const streamed = await (await post({ model: 'model-Test', input: 'Weather?', tools: [weatherTool], stream: true })).text();
    const id = /"id":"(resp_[^"]+)"/.exec(streamed)![1];
    generateChatCompletion.mockResolvedValue(completion({ content: 'Sunny.' }));
    const next = { model: 'model-Test', previous_response_id: id, input: [{ type: 'function_call_output', call_id: 'call_flujo_9', output: 'sunny' }] };
    expect((await post(next)).status).toBe(200);
    const again = await post(next);
    expect(again.status).toBe(400);
    expect((await again.json()).error).toEqual({ code: 'previous_response_not_found', message: PREVIOUS_RESPONSE_GONE, param: 'previous_response_id', type: 'invalid_request_error' });
  });

  it('keeps no finished response, and says so plainly', async () => {
    generateChatCompletion.mockResolvedValueOnce(completion({ content: 'Hello' }));
    const done = await (await post({ model: 'model-Test', input: 'Hi' })).json();
    for (const id of [done.id, 'resp_unknown']) {
      const response = await post({ model: 'model-Test', input: 'And?', previous_response_id: id });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toMatchObject({ code: 'previous_response_not_found', message: PREVIOUS_RESPONSE_GONE });
    }
    expect(generateChatCompletion).toHaveBeenCalledTimes(1);
  });
});

describe('POST /v1/responses/{id}/cancel', () => {
  it('gives up on a waiting response: the run waiting for those calls is released and the response is gone', async () => {
    generateChatCompletion.mockResolvedValueOnce(callsWeather());
    const first = await (await post({ model: 'model-Test', input: 'Weather?', tools: [weatherTool] })).json();
    const cancelled = await cancel(first.id);
    expect(await cancelled.json()).toMatchObject({ id: first.id, object: 'response', status: 'cancelled', model: 'model-Test' });
    expect(cancelClientToolTurn).toHaveBeenCalledWith(['call_flujo_9']);
    const after = await post({ model: 'model-Test', previous_response_id: first.id, input: [{ type: 'function_call_output', call_id: 'call_flujo_9', output: 'x' }] });
    expect((await after.json()).error.code).toBe('previous_response_not_found');
  });

  it('says a response it does not keep does not exist', async () => {
    const response = await cancel('resp_nothing');
    expect(response.status).toBe(404);
    expect((await response.json()).error.code).toBe('response_not_found');
  });
});
