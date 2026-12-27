jest.mock('@/backend/execution/flow/FlowExecutor', () => ({
  FlowExecutor: { conversationStates: new Map() },
}));

jest.mock('@/backend/execution/flow/runFlow', () => ({
  runFlow: jest.fn(),
}));

jest.mock('@/backend/services/model', () => ({
  modelService: { generateChatCompletion: jest.fn() },
}));

import Anthropic from '@anthropic-ai/sdk';
import { NextRequest } from 'next/server';
import { handleCountTokensRequest, handleMessagesRequest } from '@/app/v1/messages/messagesService';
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

async function call(handler: typeof handleMessagesRequest, path: string, body: unknown) {
  const request = new NextRequest(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': 'placeholder' },
    body: JSON.stringify(body),
  });
  const ingress = acquireChatIngress(request);
  try { return await handler(request, ingress); }
  finally { ingress.release(); }
}

const post = (body: unknown) => call(handleMessagesRequest, '/v1/messages', body);

function parseSse(text: string): Array<{ event: string; data: any }> {
  return text.trim().split('\n\n').filter(block => block.startsWith('event:')).map(block => {
    const [event, data] = block.split('\n');
    return { event: event.slice(7), data: JSON.parse(data.slice(6)) };
  });
}

const readTool = { name: 'Read', description: 'Read a file', input_schema: { type: 'object', properties: { path: { type: 'string' } } } };

beforeEach(() => generateChatCompletion.mockReset());

describe('POST /v1/messages', () => {
  it('answers a direct model request with an Anthropic Message', async () => {
    generateChatCompletion.mockResolvedValue(completion({ content: 'Hello' }));
    const response = await post({ model: 'model-Test', system: 'Be kind', max_tokens: 1024, messages: [{ role: 'user', content: 'Hi' }] });
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(await response.json()).toMatchObject({
      type: 'message', role: 'assistant', model: 'model-Test', stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'Hello' }],
      usage: { input_tokens: 4, output_tokens: 6 },
    });
    expect(generateChatCompletion).toHaveBeenCalledWith(expect.objectContaining({
      modelIdentifier: 'Test', maxTokens: 1024,
      messages: [{ role: 'system', content: 'Be kind' }, { role: 'user', content: 'Hi' }],
    }));
    expect(getChatIngressDiagnostics().active).toBe(0);
  });

  it('forwards client tools and returns the model call as a tool_use block', async () => {
    generateChatCompletion.mockResolvedValue(completion({
      content: null, tool_calls: [{ id: 'toolu_9', type: 'function', function: { name: 'Read', arguments: '{"path":"a.txt"}' } }],
    }, 'tool_calls'));
    const response = await post({ model: 'model-Test', max_tokens: 100, messages: [{ role: 'user', content: 'Read a.txt' }], tools: [readTool] });
    expect(generateChatCompletion).toHaveBeenCalledWith(expect.objectContaining({
      tools: [{ type: 'function', function: { name: 'Read', description: 'Read a file', parameters: readTool.input_schema } }],
    }));
    expect(await response.json()).toMatchObject({
      stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_9', name: 'Read', input: { path: 'a.txt' } }],
    });
  });

  it('sends the tool result of a follow-up turn back to the model', async () => {
    generateChatCompletion.mockResolvedValue(completion({ content: 'It says hello.' }));
    await post({
      model: 'model-Test', max_tokens: 100, tools: [readTool],
      messages: [
        { role: 'user', content: 'Read a.txt' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_9', name: 'Read', input: { path: 'a.txt' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_9', content: 'hello' }] },
      ],
    });
    expect(generateChatCompletion.mock.calls[0][0].messages).toEqual([
      { role: 'user', content: 'Read a.txt' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'toolu_9', type: 'function', function: { name: 'Read', arguments: '{"path":"a.txt"}' } }] },
      { role: 'tool', tool_call_id: 'toolu_9', content: 'hello' },
    ]);
  });

  it('streams Anthropic events for a direct model', async () => {
    generateChatCompletion.mockResolvedValue(completion({
      content: 'Checking.', tool_calls: [{ id: 'toolu_1', type: 'function', function: { name: 'Read', arguments: '{"path":"a.txt"}' } }],
    }, 'tool_calls'));
    const response = await post({ model: 'model-Test', max_tokens: 100, stream: true, messages: [{ role: 'user', content: 'Read' }], tools: [readTool] });
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    const events = parseSse(await response.text());
    expect(events.map(event => event.event)).toEqual([
      'message_start',
      'content_block_start', 'content_block_delta', 'content_block_stop',
      'content_block_start', 'content_block_delta', 'content_block_stop',
      'message_delta', 'message_stop',
    ]);
    expect(events[4].data.content_block).toEqual({ type: 'tool_use', id: 'toolu_1', name: 'Read', input: {} });
    expect(events[7].data).toMatchObject({ delta: { stop_reason: 'tool_use' }, usage: { input_tokens: 4, output_tokens: 6 } });
    expect(getChatIngressDiagnostics().active).toBe(0);
  });

  it('turns provider errors into the Anthropic error shape', async () => {
    generateChatCompletion.mockResolvedValue({
      success: false, statusCode: 404, error: { message: 'Model not found', type: 'invalid_request_error', code: 'model_not_found' },
    });
    const response = await post({ model: 'model-Missing', max_tokens: 10, messages: [{ role: 'user', content: 'Hi' }] });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ type: 'error', error: { type: 'not_found_error', message: 'Model not found' } });
  });

  it('rejects bodies it cannot read with an invalid_request_error', async () => {
    for (const body of [[1, 2], { messages: [{ role: 'user', content: 'x' }] }]) {
      const response = await post(body);
      expect(response.status).toBe(400);
      expect((await response.json()).error.type).toBe('invalid_request_error');
    }
    expect(generateChatCompletion).not.toHaveBeenCalled();
    expect(getChatIngressDiagnostics().active).toBe(0);
  });
});

describe('POST /v1/messages/count_tokens', () => {
  it('estimates input tokens without calling the model', async () => {
    const response = await call(handleCountTokensRequest, '/v1/messages/count_tokens', {
      model: 'model-Test', system: 'Be kind', tools: [readTool], messages: [{ role: 'user', content: 'Hello there' }],
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(Object.keys(body)).toEqual(['input_tokens']);
    expect(body.input_tokens).toBeGreaterThan(0);
    expect(generateChatCompletion).not.toHaveBeenCalled();
    expect(getChatIngressDiagnostics().active).toBe(0);
  });
});

describe('the message threads of the Anthropic SDK', () => {
  const asked: Array<Record<string, unknown>> = [];
  const client = new Anthropic({
    apiKey: 'placeholder', baseURL: 'http://localhost', maxRetries: 0,
    fetch: async (_url, init) => { asked.push(JSON.parse(String(init?.body))); return post(asked.at(-1)); },
  });
  beforeEach(() => { asked.length = 0; });

  it('reach the model with the whole conversation in every turn', async () => {
    generateChatCompletion.mockResolvedValueOnce(completion({ content: 'Hello Ada.' })).mockResolvedValueOnce(completion({ content: 'Ada.' }));
    const thread = client.beta.messages.thread({ model: 'model-Test', max_tokens: 100, system: 'Be kind' });
    await thread.send({ role: 'user', content: 'I am Ada.' });
    const { content } = await thread.send({ role: 'user', content: 'Who am I?' });
    expect(content).toMatchObject([{ type: 'text', text: 'Ada.' }]);
    expect(asked.some(({ thread: sent }) => (sent as { type?: string } | undefined)?.type === 'continue')).toBe(true);
    expect(generateChatCompletion).toHaveBeenCalledTimes(2);
    expect(generateChatCompletion.mock.calls[1][0].messages).toEqual([
      { role: 'system', content: 'Be kind' }, { role: 'user', content: 'I am Ada.' },
      { role: 'assistant', content: 'Hello Ada.' }, { role: 'user', content: 'Who am I?' },
    ]);
  });

  it('answers a continued thread with the code by which an SDK knows what to do', async () => {
    const response = await post({ model: 'model-Test', max_tokens: 10, thread: { type: 'continue', previous_message_id: 'msg_1' }, messages: [{ role: 'user', content: 'Hi' }] });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ type: 'error', error: {
      type: 'not_found_error', message: expect.stringContaining('whole conversation'), details: { error_code: 'thread_not_found' },
    } });
    expect(generateChatCompletion).not.toHaveBeenCalled();
  });
});

describe('the Anthropic SDK with tools Anthropic defines (#1980)', () => {
  const client = new Anthropic({
    apiKey: 'placeholder', baseURL: 'http://localhost', maxRetries: 0,
    fetch: async (_url, init) => post(JSON.parse(String(init?.body))),
  });
  const tools: Anthropic.ToolUnion[] = [
    { type: 'bash_20250124', name: 'bash' }, { type: 'computer_toolset_20260801' }, { type: 'web_search_20250305', name: 'web_search' },
  ];
  const toolCalls = [
    { id: 'toolu_1', type: 'function', function: { name: 'bash', arguments: '{"command":"ls"}' } },
    { id: 'toolu_2', type: 'function', function: { name: 'computer__key', arguments: '{"text":"Return"}' } },
  ];
  const calls = completion({ content: null, tool_calls: toolCalls }, 'tool_calls');

  it.each([false, true])('runs them in the app and goes on with their results (stream: %s)', async stream => {
    const ask = async (messages: Anthropic.MessageParam[]) => {
      const params = { model: 'model-Test', max_tokens: 100, tools, messages };
      if (stream) return { message: await client.messages.stream(params).finalMessage(), ignored: undefined };
      const { data, response } = await client.messages.create(params).withResponse();
      return { message: data, ignored: response.headers.get('x-flujo-ignored-tools') };
    };
    generateChatCompletion.mockResolvedValueOnce(calls).mockResolvedValueOnce(completion({ content: 'Done.' }));
    const question: Anthropic.MessageParam = { role: 'user', content: 'Go' };
    const { message, ignored } = await ask([question]);
    if (!stream) expect(ignored).toBe('web_search_20250305');
    expect(message.stop_reason).toBe('tool_use');
    expect(message.content).toMatchObject([
      { type: 'tool_use', name: 'bash', input: { command: 'ls' } },
      { type: 'tool_use', name: 'key', toolset_name: 'computer', input: { text: 'Return' } },
    ]);

    const done = await ask([question, { role: 'assistant', content: message.content }, { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'toolu_1', content: 'a.txt' },
      { type: 'tool_result', tool_use_id: 'toolu_2', toolset_name: 'computer', content: 'Pressed.' },
    ] }]);
    expect(done.message.content).toMatchObject([{ type: 'text', text: 'Done.' }]);
    const sent = generateChatCompletion.mock.calls[1][0].messages;
    expect(sent[0]).toMatchObject({ role: 'system', content: expect.stringContaining('web_search') });
    expect(sent.slice(2)).toEqual([
      { role: 'assistant', content: null, tool_calls: toolCalls },
      { role: 'tool', tool_call_id: 'toolu_1', content: 'a.txt' },
      { role: 'tool', tool_call_id: 'toolu_2', content: 'Pressed.' },
    ]);
  });

  it('names the kinds of content blocks it leaves out, and the request works', async () => {
    generateChatCompletion.mockResolvedValueOnce(completion({ content: 'Done.' }));
    const response = await post({ model: 'model-Test', max_tokens: 100, tools, messages: [
      { role: 'user', content: [{ type: 'text', text: 'Go' }, { type: 'hologram' }] },
    ] });
    expect(response.status).toBe(200);
    expect(response.headers.get('x-flujo-ignored-blocks')).toBe('hologram');
    expect(response.headers.get('access-control-expose-headers')).toBe('x-flujo-ignored-tools, x-flujo-ignored-blocks');
  });

  it('answers a demand for a tool only Anthropic runs with an error that names it', async () => {
    await expect(client.messages.create({
      model: 'model-Test', max_tokens: 100, messages: [{ role: 'user', content: 'Go' }], tools, tool_choice: { type: 'tool', name: 'web_search' },
    })).rejects.toMatchObject({ status: 400, message: expect.stringContaining('web_search_20250305') });
    expect(generateChatCompletion).not.toHaveBeenCalled();
  });
});
