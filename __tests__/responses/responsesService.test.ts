jest.mock('@/backend/execution/flow/FlowExecutor', () => ({
  FlowExecutor: { conversationStates: new Map() },
}));

jest.mock('@/backend/execution/flow/runFlow', () => ({
  runFlow: jest.fn(),
}));

jest.mock('@/backend/services/model', () => ({
  modelService: { generateChatCompletion: jest.fn() },
}));

import OpenAI from 'openai';
import { toResponseInputItems } from 'openai/lib/responses/ResponseInputItems';
import { NextRequest } from 'next/server';
import { handleResponsesRequest } from '@/app/v1/responses/responsesService';
import { modelService } from '@/backend/services/model';
import { acquireChatIngress, getChatIngressDiagnostics } from '@/utils/http/chatIngress';

const generateChatCompletion = modelService.generateChatCompletion as jest.Mock;

const completion = (message: Record<string, unknown>, finishReason = 'stop') => ({
  success: true,
  completion: {
    id: 'chatcmpl-1', object: 'chat.completion', created: 1_700_000_000, model: 'upstream-model',
    choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: finishReason }],
    usage: { prompt_tokens: 4, completion_tokens: 6, total_tokens: 10 },
  },
});

async function post(body: unknown) {
  const request = new NextRequest('http://localhost/v1/responses', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const ingress = acquireChatIngress(request);
  try { return await handleResponsesRequest(request, ingress); }
  finally { ingress.release(); }
}

function parseSse(text: string): Array<{ event: string; data: any }> {
  return text.trim().split('\n\n').filter(block => block.startsWith('event:')).map(block => {
    const [event, data] = block.split('\n');
    return { event: event.slice(7), data: JSON.parse(data.slice(6)) };
  });
}

const weatherTool = { type: 'function', name: 'get_weather', parameters: { type: 'object', properties: { city: { type: 'string' } } } };

beforeEach(() => generateChatCompletion.mockReset());

describe('POST /v1/responses', () => {
  it('answers a direct model request with a Response object', async () => {
    generateChatCompletion.mockResolvedValue(completion({ content: 'Hello' }));
    const response = await post({ model: 'model-Test', instructions: 'Be kind', input: 'Hi' });
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(await response.json()).toMatchObject({
      object: 'response', status: 'completed', model: 'model-Test', output_text: 'Hello',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hello' }] }],
      usage: { input_tokens: 4, output_tokens: 6, total_tokens: 10 },
    });
    expect(generateChatCompletion).toHaveBeenCalledWith(expect.objectContaining({
      modelIdentifier: 'Test',
      messages: [{ role: 'system', content: 'Be kind' }, { role: 'user', content: 'Hi' }],
    }));
    expect(getChatIngressDiagnostics().active).toBe(0);
  });

  it('forwards client tools and returns the model call as a function_call item', async () => {
    generateChatCompletion.mockResolvedValue(completion({
      content: null, tool_calls: [{ id: 'call_9', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Oslo"}' } }],
    }, 'tool_calls'));
    const response = await post({ model: 'model-Test', input: 'Weather in Oslo?', tools: [weatherTool, { type: 'web_search' }] });
    expect(generateChatCompletion).toHaveBeenCalledWith(expect.objectContaining({
      tools: [{ type: 'function', function: { name: 'get_weather', parameters: weatherTool.parameters } }],
    }));
    expect(await response.json()).toMatchObject({
      status: 'completed', output: [{ type: 'function_call', call_id: 'call_9', name: 'get_weather', arguments: '{"city":"Oslo"}' }],
    });
  });

  it('sends the tool result of a follow-up turn back to the model', async () => {
    generateChatCompletion.mockResolvedValue(completion({ content: 'It is sunny.' }));
    await post({
      model: 'model-Test', tools: [weatherTool],
      input: [
        { type: 'message', role: 'user', content: 'Weather?' },
        { type: 'function_call', call_id: 'call_9', name: 'get_weather', arguments: '{"city":"Oslo"}' },
        { type: 'function_call_output', call_id: 'call_9', output: 'sunny' },
      ],
    });
    expect(generateChatCompletion.mock.calls[0][0].messages).toEqual([
      { role: 'user', content: 'Weather?' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'call_9', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Oslo"}' } }] },
      { role: 'tool', tool_call_id: 'call_9', content: 'sunny' },
    ]);
  });

  it('streams Responses events for a direct model', async () => {
    generateChatCompletion.mockResolvedValue(completion({
      content: 'Checking.', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Oslo"}' } }],
    }, 'tool_calls'));
    const response = await post({ model: 'model-Test', input: 'Weather?', stream: true, tools: [weatherTool] });
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    const events = parseSse(await response.text());
    expect(events.map(event => event.event)).toEqual([
      'response.created', 'response.in_progress',
      'response.output_item.added', 'response.content_part.added', 'response.output_text.delta',
      'response.output_text.done', 'response.content_part.done', 'response.output_item.done',
      'response.output_item.added', 'response.function_call_arguments.delta',
      'response.function_call_arguments.done', 'response.output_item.done',
      'response.completed',
    ]);
    expect(events.at(-1)?.data.response).toMatchObject({
      status: 'completed', usage: { total_tokens: 10 },
      output: [{ type: 'message' }, { type: 'function_call', call_id: 'call_1', arguments: '{"city":"Oslo"}' }],
    });
    expect(getChatIngressDiagnostics().active).toBe(0);
  });

  it('passes provider errors through in the OpenAI error shape', async () => {
    generateChatCompletion.mockResolvedValue({
      success: false, statusCode: 404, error: { message: 'Model not found', type: 'invalid_request_error', code: 'model_not_found' },
    });
    const response = await post({ model: 'model-Missing', input: 'Hi' });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: 'model_not_found' } });
  });

  it('rejects requests it cannot represent with a 400 that names the problem', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ model: 'model-Test', input: 'x', previous_response_id: 'resp_1' }, 'previous_response_not_found'],
      [{ model: 'model-Test', input: [{ type: 'mystery' }] }, 'unsupported_input_item'],
      [{ input: 'x' }, 'invalid_request'],
    ];
    for (const [body, code] of cases) {
      const response = await post(body);
      expect(response.status).toBe(400);
      expect((await response.json()).error.code).toBe(code);
    }
    expect(generateChatCompletion).not.toHaveBeenCalled();
    expect(getChatIngressDiagnostics().active).toBe(0);
  });

  it('rejects a body that is not a JSON object', async () => {
    const response = await post([1, 2]);
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe('CHAT_INPUT_INVALID');
  });
});

describe('the OpenAI SDK with tools OpenAI defines (#1980)', () => {
  const client = new OpenAI({
    apiKey: 'placeholder', baseURL: 'http://localhost/v1', maxRetries: 0,
    fetch: async (_url, init) => post(JSON.parse(String(init?.body))),
  });
  const tools: OpenAI.Responses.Tool[] = [{ type: 'shell', environment: { type: 'local' } }, { type: 'apply_patch' }, { type: 'web_search' }];
  const toolCalls = [
    { id: 'call_1', type: 'function', function: { name: 'shell', arguments: '{"commands":["ls"]}' } },
    { id: 'call_2', type: 'function', function: { name: 'apply_patch', arguments: '{"type":"delete_file","path":"a.txt"}' } },
  ];
  const calls = completion({ content: null, tool_calls: toolCalls }, 'tool_calls');
  const results: OpenAI.Responses.ResponseInputItem[] = [
    { type: 'shell_call_output', call_id: 'call_1', output: [{ stdout: 'a.txt', stderr: '', outcome: { type: 'exit', exit_code: 0 } }] },
    { type: 'apply_patch_call_output', call_id: 'call_2', status: 'completed' },
  ];

  it.each([
    ['the whole conversation', false, false], ['the whole conversation', true, false], ['previous_response_id', false, true], ['previous_response_id', true, true],
  ])('runs them in the app and goes on with %s (stream: %s)', async (_way, stream, previous) => {
    const ask = async (params: OpenAI.Responses.ResponseCreateParamsNonStreaming) =>
      stream ? client.responses.stream({ ...params, stream: true }).finalResponse() : client.responses.create(params);
    generateChatCompletion.mockResolvedValueOnce(calls).mockResolvedValueOnce(completion({ content: 'Done.' }));
    const first = await ask({ model: 'model-Test', input: 'Go', tools });
    expect(first.output).toMatchObject([
      { type: 'shell_call', call_id: 'call_1', action: { commands: ['ls'] } },
      { type: 'apply_patch_call', call_id: 'call_2', operation: { type: 'delete_file', path: 'a.txt' } },
    ]);

    const second = await ask(previous
      ? { model: 'model-Test', tools, previous_response_id: first.id, input: results }
      : { model: 'model-Test', tools, input: [{ role: 'user', content: 'Go' }, ...toResponseInputItems(first.output), ...results] });
    expect(second.output_text).toBe('Done.');
    const sent = generateChatCompletion.mock.calls[1][0].messages;
    expect(sent.slice(1)).toEqual([
      { role: 'user', content: 'Go' },
      { role: 'assistant', content: null, tool_calls: toolCalls },
      { role: 'tool', tool_call_id: 'call_1', content: 'a.txt\nExit code: 0' },
      { role: 'tool', tool_call_id: 'call_2', content: 'completed' },
    ]);
  });

  it('names the tools it left out in a header a page can read, streamed and not', async () => {
    generateChatCompletion.mockResolvedValue(completion({ content: 'Hello' }));
    for (const stream of [false, true]) {
      const response = await post({ model: 'model-Test', input: 'Hi', stream, tools });
      expect(response.headers.get('x-flujo-ignored-tools')).toBe('web_search');
      expect(response.headers.get('access-control-expose-headers')).toBe('x-flujo-ignored-tools');
      await response.text();
    }
    expect((await post({ model: 'model-Test', input: 'Hi', tools: [weatherTool] })).headers.has('x-flujo-ignored-tools')).toBe(false);
  });
});
