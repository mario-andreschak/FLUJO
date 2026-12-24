jest.mock('@/backend/execution/flow/FlowExecutor', () => ({
  FlowExecutor: { conversationStates: new Map() },
}));

jest.mock('@/backend/execution/flow/runFlow', () => ({
  runFlow: jest.fn(),
}));

jest.mock('@/backend/services/model', () => ({
  modelService: { generateChatCompletion: jest.fn() },
}));

import { processChatCompletion } from '@/app/v1/chat/completions/chatCompletionService';
import { modelService } from '@/backend/services/model';
import { acquireChatIngress, finishChatInputParsing } from '@/utils/http/chatIngress';
import type { DirectModelStreamHooks } from '@/app/v1/chat/completions/directModelStream';

const generate = modelService.generateChatCompletion as jest.Mock;

const completion = (message: Record<string, unknown>, finishReason = 'stop') => ({
  success: true,
  completion: {
    id: 'chatcmpl-live', object: 'chat.completion', created: 1_700_000_000, model: 'upstream',
    choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: finishReason }],
    usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
  },
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const request = (stream = true) => ({ model: 'model-Live', messages: [{ role: 'user', content: 'Hi' }], stream }) as never;

function payloads(text: string): Array<Record<string, any>> {
  return text.split('\n\n').filter(block => block.startsWith('data: ') && !block.includes('[DONE]'))
    .map(block => JSON.parse(block.slice(6)));
}

beforeEach(() => generate.mockReset());

describe('direct model streaming', () => {
  it('answers while the provider is still writing and finishes with usage', async () => {
    const finish = deferred<unknown>();
    let hooks!: DirectModelStreamHooks;
    generate.mockImplementation((params: DirectModelStreamHooks) => { hooks = params; return finish.promise; });

    const pending = processChatCompletion(request(), false, false, false);
    while (!hooks) await new Promise(resolve => setImmediate(resolve));
    hooks.onModelDelta({ messageId: 'm', contentDelta: 'Hel' });
    const response = await pending;
    expect(response.headers.get('content-type')).toBe('text/event-stream');

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const first = decoder.decode((await reader.read()).value);
    expect(payloads(first)[0].choices[0].delta).toEqual({ role: 'assistant', content: '' });
    hooks.onModelDelta({ messageId: 'm', contentDelta: 'lo' });
    finish.resolve(completion({ content: 'Hello' }));
    let rest = '';
    for (let part = await reader.read(); !part.done; part = await reader.read()) rest += decoder.decode(part.value);
    const chunks = payloads(first + rest);
    expect(chunks.map(chunk => chunk.choices[0].delta.content).filter(Boolean)).toEqual(['Hel', 'lo']);
    expect(chunks.at(-1)).toMatchObject({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { total_tokens: 5 } });
    expect(rest.trimEnd().endsWith('data: [DONE]')).toBe(true);
  });

  it('sends the text the provider only reported at the end and its tool calls', async () => {
    generate.mockImplementation(async (hooks: DirectModelStreamHooks) => {
      hooks.onModelDelta({ messageId: 'm', contentDelta: 'Check' });
      return completion({
        content: 'Checking.',
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"q":1}' } }],
      }, 'tool_calls');
    });
    const response = await processChatCompletion(request(), false, false, false);
    const chunks = payloads(await response.text());
    expect(chunks.map(chunk => chunk.choices[0].delta.content).filter(Boolean)).toEqual(['Check', 'ing.']);
    expect(chunks.find(chunk => chunk.choices[0].delta.tool_calls)?.choices[0].delta.tool_calls)
      .toEqual([{ index: 0, id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"q":1}' } }]);
    expect(chunks.at(-1)?.choices[0].finish_reason).toBe('tool_calls');
  });

  it('keeps the HTTP status of a failure before any text', async () => {
    generate.mockResolvedValue({ success: false, statusCode: 429, error: { message: 'slow down', type: 'rate_limit_error', code: 'rate_limited' } });
    const response = await processChatCompletion(request(), false, false, false);
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: { code: 'rate_limited' } });
  });

  it('reports a failure after text as an error chunk and still ends the stream', async () => {
    generate.mockImplementation(async (hooks: DirectModelStreamHooks) => {
      hooks.onModelDelta({ messageId: 'm', contentDelta: 'partial' });
      throw new Error('upstream reset');
    });
    const response = await processChatCompletion(request(), false, false, false);
    const text = await response.text();
    expect(payloads(text).at(-1)).toMatchObject({ error: { message: 'upstream reset', code: 'model_stream_failed' } });
    expect(text.trimEnd().endsWith('data: [DONE]')).toBe(true);
  });

  it('aborts the provider call when the client goes away', async () => {
    let hooks!: DirectModelStreamHooks;
    generate.mockImplementation((params: DirectModelStreamHooks) => { hooks = params; return new Promise(() => undefined); });
    const pending = processChatCompletion(request(), false, false, false);
    while (!hooks) await new Promise(resolve => setImmediate(resolve));
    hooks.onModelDelta({ messageId: 'm', contentDelta: 'x' });
    const response = await pending;
    expect(hooks.signal.aborted).toBe(false);
    await response.body!.cancel();
    expect(hooks.signal.aborted).toBe(true);
  });

  it.each([[true], [false]])('aborts the provider call when the client goes away before the first text (stream: %s)', async (stream) => {
    const caller = new AbortController();
    const ingress = acquireChatIngress({
      method: 'POST', url: 'http://localhost/v1/chat/completions', headers: new Headers(), signal: caller.signal,
    });
    finishChatInputParsing(ingress, 128, 10);
    let signal: AbortSignal | undefined;
    generate.mockImplementation((params: DirectModelStreamHooks) => {
      signal = params.signal;
      return new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal?.reason)));
    });
    const pending = processChatCompletion(request(stream), false, false, false,
      undefined, false, false, undefined, ingress);
    pending.catch(() => undefined);
    while (!generate.mock.calls.length) await new Promise(resolve => setImmediate(resolve));
    expect(signal?.aborted).toBe(false);
    caller.abort();
    expect(signal?.aborted).toBe(true);
    await expect(pending).rejects.toBe(caller.signal.reason);
    ingress.release();
  });

  it('does not stream for non-streaming requests', async () => {
    generate.mockResolvedValue(completion({ content: 'plain' }));
    const response = await processChatCompletion(request(false), false, false, false);
    expect(generate.mock.calls[0][0].onModelDelta).toBeUndefined();
    expect(await response.json()).toMatchObject({ choices: [{ message: { content: 'plain' } }] });
  });
});
