/**
 * `previous_response_id` (#1954): FLUJO keeps a response only while it waits for its caller's tool results, so the
 * caller can continue it with just those results. Anything else is told plainly to send the whole conversation.
 * `POST /v1/responses/{id}/cancel` gives up on such a response.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { waitUntil } from '../helpers/waitFor';
import { installPrivateProfileFixture } from '../utils/privateProfileFixture';

jest.mock('@/backend/execution/flow/FlowExecutor', () => ({ FlowExecutor: { conversationStates: new Map() } }));
jest.mock('@/backend/execution/flow/runFlow', () => ({ runFlow: jest.fn() }));
jest.mock('@/backend/services/model', () => ({ modelService: { generateChatCompletion: jest.fn() } }));
jest.mock('@/backend/services/fleet/internalAuth', () => ({ readFleetPrincipal: jest.fn(async () => null) }));
jest.mock('@/backend/services/model/clientTools/clientToolTurns', () => ({
  ...jest.requireActual<object>('@/backend/services/model/clientTools/clientToolTurns'), cancelClientToolTurn: jest.fn(async () => true),
}));

import { NextRequest } from 'next/server';
import { handleResponsesRequest, PREVIOUS_RESPONSE_GONE } from '@/app/v1/responses/responsesService';
import { cancelWaitingResponse } from '@/app/v1/responses/cancelResponse';
import { modelService } from '@/backend/services/model';
import { cancelClientToolTurn } from '@/backend/services/model/clientTools/clientToolTurns';
import { acquireChatIngress } from '@/utils/http/chatIngress';
import { forgetWaitingResponsesOf } from '@/app/v1/responses/waitingResponses';
import { waitingSaves } from '@/utils/durableSave';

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

const answerTo = (id: string) => ({
  model: 'model-Test', tools: [weatherTool], previous_response_id: id,
  input: [{ type: 'function_call_output', call_id: 'call_flujo_9', output: 'sunny' }],
});
const folder = () => path.join(privateFixture.root, 'workspaces', 'default-workspace', 'waiting-responses');

async function waiting(): Promise<{ id: string }> {
  generateChatCompletion.mockResolvedValueOnce(callsWeather());
  return (await post({ model: 'model-Test', input: 'Weather in Oslo?', tools: [weatherTool] })).json();
}

async function keptFiles(count: number): Promise<string[]> {
  let files: string[] = [];
  await waitUntil(async () => {
    files = await fs.readdir(folder()).catch(() => []);
    return files.length === count && files.every(name => name.endsWith('.gz'));
  });
  return files;
}

let privateFixture: Awaited<ReturnType<typeof installPrivateProfileFixture>>;

beforeEach(async () => {
  privateFixture = await installPrivateProfileFixture();
  jest.clearAllMocks();
});

afterEach(async () => {
  jest.restoreAllMocks();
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

  it('keeps it packed on disk, not in memory, until its caller comes back', async () => {
    const first = await waiting();
    const [file] = await keptFiles(1);
    expect(file).toMatch(/\.jsonl\.gz$/);
    expect([...await fs.readFile(path.join(folder(), file))].slice(0, 2)).toEqual([0x1f, 0x8b]);

    generateChatCompletion.mockResolvedValueOnce(completion({ content: 'It is sunny.' }));
    expect((await post(answerTo(first.id))).status).toBe(200);
    await keptFiles(0);
  });

  it('answers at once while the disk is full, says so, and stores the response as soon as there is space', async () => {
    const mkdir = jest.spyOn(fs, 'mkdir');
    const makeFolder = mkdir.getMockImplementation() ?? jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises').mkdir;
    let full = true;
    mkdir.mockImplementation((async (...args: Parameters<typeof fs.mkdir>) => {
      if (full && String(args[0]) === folder()) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      return makeFolder(...args);
    }) as typeof fs.mkdir);
    const first = await waiting();
    const second = await waiting();
    await waitUntil(() => waitingSaves().length === 2);
    expect(waitingSaves()).toContainEqual({ kind: 'answer', id: first.id, problem: 'full' });

    generateChatCompletion.mockResolvedValueOnce(completion({ content: 'It is sunny.' }));
    expect((await post(answerTo(first.id))).status).toBe(200);
    full = false;
    expect((await keptFiles(1))[0]).toBeDefined();
    await waitUntil(() => waitingSaves().length === 0);
    generateChatCompletion.mockResolvedValueOnce(completion({ content: 'It is sunny.' }));
    expect((await post(answerTo(second.id))).status).toBe(200);
  });

  it('keeps the response until the continuation started to answer, so a failed one can be sent again', async () => {
    const first = await waiting();
    await keptFiles(1);
    const refused = await post({ ...answerTo(first.id), tools: [{ type: 'no_such_tool' }], tool_choice: 'required' });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    await keptFiles(1);
    generateChatCompletion.mockResolvedValueOnce(completion({ content: 'It is sunny.' }));
    expect((await post(answerTo(first.id))).status).toBe(200);
  });

  it('removes responses whose time is over with the next one, without opening them', async () => {
    await fs.mkdir(folder(), { recursive: true });
    await fs.writeFile(path.join(folder(), `${Date.now() - 1}-${'a'.repeat(32)}-${'b'.repeat(32)}.jsonl.gz`), 'not packed');
    await waiting();
    await waitUntil(async () => (await fs.readdir(folder())).every(name => !name.includes('a'.repeat(32))));
    await keptFiles(1);
  });

  it('treats a damaged file as gone and never stops the deletion of a chat', async () => {
    const first = await waiting();
    const [file] = await keptFiles(1);
    await fs.writeFile(path.join(folder(), file), 'damaged');
    const response = await post(answerTo(first.id));
    expect((await response.json()).error.code).toBe('previous_response_not_found');
    await expect(forgetWaitingResponsesOf(['some-chat'])).resolves.toBeUndefined();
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
