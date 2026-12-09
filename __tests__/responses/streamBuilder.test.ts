import { completionToResponse } from '@/shared/openaiResponses/completionToResponse';
import { toResponsesSse } from '@/shared/openaiResponses/sseStream';
import { ResponsesStreamBuilder, type ChatStreamChunk, type ResponsesEvent } from '@/shared/openaiResponses/streamBuilder';
import { ToolBindings } from '@/shared/openaiResponses/toolBindings';
import { createResponseContext } from '@/shared/openaiResponses/wire';

const echo = {
  instructions: null, parallelToolCalls: true, toolChoice: 'auto', temperature: null, topP: null, maxOutputTokens: null,
  metadata: {}, reasoning: { effort: null, summary: null }, text: { format: { type: 'text' } }, user: null,
};

function setup(expose = true) {
  const bindings = new ToolBindings();
  bindings.register({ kind: 'function', name: 'get_weather' });
  bindings.register({ kind: 'custom', name: 'apply_patch' });
  const context = createResponseContext('model-Test', echo);
  return { bindings, context, builder: new ResponsesStreamBuilder(context, bindings, expose) };
}

function run(chunks: ChatStreamChunk[], expose = true): ResponsesEvent[] {
  const { builder } = setup(expose);
  const events = builder.begin();
  for (const chunk of chunks) events.push(...builder.accept(chunk));
  events.push(...builder.finish());
  return events;
}

const text = (content: string): ChatStreamChunk => ({ choices: [{ delta: { content } }] });
const finish = (reason: string, usage?: ChatStreamChunk['usage']): ChatStreamChunk => ({ choices: [{ delta: {}, finish_reason: reason }], ...(usage ? { usage } : {}) });
const types = (events: ResponsesEvent[]) => events.map(event => event.event);

describe('ResponsesStreamBuilder', () => {
  it('streams text with the full Responses event sequence and usage', () => {
    const events = run([text(''), text('Hel'), text('lo'), finish('stop', { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 })]);
    expect(types(events)).toEqual([
      'response.created', 'response.in_progress',
      'response.output_item.added', 'response.content_part.added',
      'response.output_text.delta', 'response.output_text.delta',
      'response.output_text.done', 'response.content_part.done', 'response.output_item.done',
      'response.completed',
    ]);
    expect(events.map(event => event.data.sequence_number)).toEqual(events.map((_, index) => index));
    const done = events.find(event => event.event === 'response.output_text.done');
    expect(done?.data.text).toBe('Hello');
    const completed = events.at(-1)?.data.response as { status: string; output_text: string; usage: unknown; output: Array<{ status: string }> };
    expect(completed).toMatchObject({
      status: 'completed', output_text: 'Hello',
      usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
    });
    expect(completed.output[0].status).toBe('completed');
  });

  it('streams a function call whose name and arguments arrive in pieces', () => {
    const events = run([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_a', function: { name: 'get_', arguments: '' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'weather', arguments: '{"city"' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ':"Paris"}' } }] } }] },
      finish('tool_calls'),
    ]);
    expect(types(events).slice(2)).toEqual([
      'response.output_item.added',
      'response.function_call_arguments.delta', 'response.function_call_arguments.delta',
      'response.function_call_arguments.done', 'response.output_item.done', 'response.completed',
    ]);
    const added = events.find(event => event.event === 'response.output_item.added');
    expect(added?.data.item).toMatchObject({ type: 'function_call', call_id: 'call_a', name: 'get_weather', arguments: '' });
    const done = events.find(event => event.event === 'response.function_call_arguments.done');
    expect(done?.data).toMatchObject({ name: 'get_weather', arguments: '{"city":"Paris"}' });
    const deltas = events.filter(event => event.event === 'response.function_call_arguments.delta').map(event => event.data.delta);
    expect(deltas.join('')).toBe('{"city":"Paris"}');
    expect((events.at(-1)?.data.response as { output: unknown[] }).output).toEqual([
      expect.objectContaining({ type: 'function_call', status: 'completed', arguments: '{"city":"Paris"}' }),
    ]);
  });

  it('emits a call without arguments with empty JSON arguments', () => {
    const events = run([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c0', function: { name: 'get_weather', arguments: '' } }] } }] },
      finish('tool_calls'),
    ]);
    expect(types(events).slice(2)).toEqual([
      'response.output_item.added', 'response.function_call_arguments.done', 'response.output_item.done', 'response.completed',
    ]);
    expect(events.find(event => event.event === 'response.function_call_arguments.done')?.data.arguments).toBe('{}');
  });

  it('closes text before a tool call and keeps several calls in order', () => {
    const events = run([
      text('Let me check'),
      { choices: [{ delta: { tool_calls: [
        { index: 0, id: 'c1', function: { name: 'get_weather', arguments: '{}' } },
        { index: 1, id: 'c2', function: { name: 'get_weather', arguments: '{"city":"Rome"}' } },
      ] } }] },
      finish('tool_calls'),
    ]);
    const output = (events.at(-1)?.data.response as { output: Array<{ type: string; call_id?: string }> }).output;
    expect(output.map(item => item.type)).toEqual(['message', 'function_call', 'function_call']);
    expect(output.slice(1).map(item => item.call_id)).toEqual(['c1', 'c2']);
    const kinds = types(events);
    expect(kinds.indexOf('response.output_item.done')).toBeLessThan(kinds.indexOf('response.function_call_arguments.delta'));
  });

  it('starts a second message when text follows tool calls', () => {
    const events = run([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'get_weather', arguments: '{}' } }] } }] },
      text('after'),
      finish('stop'),
    ]);
    const output = (events.at(-1)?.data.response as { output: Array<{ type: string }> }).output;
    expect(output.map(item => item.type)).toEqual(['function_call', 'message']);
  });

  it('turns a custom tool into a custom_tool_call with its input', () => {
    const events = run([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'apply_patch', arguments: '{"input":"*** Begin' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ' Patch"}' } }] } }] },
      finish('tool_calls'),
    ]);
    const done = events.find(event => event.event === 'response.custom_tool_call_input.done');
    expect(done?.data.input).toBe('*** Begin Patch');
    expect(events.find(event => event.event === 'response.output_item.added')?.data.item).toMatchObject({ type: 'custom_tool_call', input: '' });
    expect((events.at(-1)?.data.response as { output: unknown[] }).output).toEqual([
      expect.objectContaining({ type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch', status: 'completed' }),
    ]);
  });

  it('hides tool calls when the client tools are not exposed', () => {
    const events = run([
      text('answer'),
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'internal', function: { name: 'mcp_search', arguments: '{}' } }] } }] },
      finish('stop'),
    ], false);
    expect((events.at(-1)?.data.response as { output: Array<{ type: string }> }).output.map(item => item.type)).toEqual(['message']);
    expect(types(events)).not.toContain('response.function_call_arguments.done');
  });

  it('reports max tokens as incomplete', () => {
    const last = run([text('cut'), finish('length')]).at(-1);
    expect(last?.event).toBe('response.incomplete');
    expect(last?.data.response).toMatchObject({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } });
  });

  it('reports a model error, an error chunk and an unfinished stream as failed', () => {
    expect(run([text('x'), finish('error')]).at(-1)?.event).toBe('response.failed');
    const errored = run([text('x'), { error: { message: 'boom', code: 'upstream' } }, text('ignored')]);
    expect(errored.at(-1)?.data.response).toMatchObject({ status: 'failed', error: { code: 'upstream', message: 'boom' } });
    expect(types(errored).filter(type => type === 'response.failed')).toHaveLength(1);
    expect(run([text('x')]).at(-1)?.data.response).toMatchObject({ status: 'failed', error: { code: 'server_error' } });
  });

  it('completes an empty answer with an empty output', () => {
    expect(run([finish('stop')]).at(-1)?.data.response).toMatchObject({ status: 'completed', output: [], output_text: '' });
  });
});

describe('completionToResponse', () => {
  it('converts text, tool calls and usage', () => {
    const { bindings, context } = setup();
    const response = completionToResponse({
      choices: [{ message: { content: 'hi', tool_calls: [
        { id: 'c1', function: { name: 'get_weather', arguments: '' } },
        { id: 'c2', function: { name: 'apply_patch', arguments: '{"input":"p"}' } },
      ] }, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: 1, completion_tokens: 2 },
    }, context, bindings, true);
    expect(response).toMatchObject({ object: 'response', status: 'completed', output_text: 'hi', usage: { total_tokens: 3 } });
    expect(response.output).toEqual([
      expect.objectContaining({ type: 'message' }),
      expect.objectContaining({ type: 'function_call', call_id: 'c1', arguments: '{}' }),
      expect.objectContaining({ type: 'custom_tool_call', call_id: 'c2', input: 'p' }),
    ]);
  });

  it('drops tool calls it must not expose and marks truncation incomplete', () => {
    const { bindings, context } = setup();
    const response = completionToResponse({
      choices: [{ message: { content: 'part', tool_calls: [{ id: 'x', function: { name: 'get_weather', arguments: '{}' } }] }, finish_reason: 'length' }],
    }, context, bindings, false);
    expect(response).toMatchObject({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } });
    expect(response.output).toHaveLength(1);
  });
});

describe('toResponsesSse', () => {
  const encoder = new TextEncoder();

  function source(parts: string[], hold?: Promise<void>): ReadableStream<Uint8Array> {
    let index = 0;
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (index === 1 && hold) await hold;
        if (index < parts.length) controller.enqueue(encoder.encode(parts[index++]));
        else controller.close();
      },
    });
  }

  async function readAll(stream: ReadableStream<Uint8Array>): Promise<string> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let out = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return out;
      out += decoder.decode(value, { stream: true });
    }
  }

  const frame = (chunk: unknown) => `data: ${JSON.stringify(chunk)}\n\n`;

  it('frames events with event and data lines, handles split chunks and ignores [DONE]', async () => {
    const whole = frame(text('Hi')) + frame(finish('stop')) + 'data: [DONE]\n\n';
    const { builder } = setup();
    const out = await readAll(toResponsesSse(source([whole.slice(0, 20), whole.slice(20)]), builder));
    const blocks = out.trim().split('\n\n');
    expect(blocks[0].startsWith('event: response.created\ndata: {')).toBe(true);
    expect(blocks.at(-1)?.startsWith('event: response.completed\n')).toBe(true);
    expect(out).not.toContain('[DONE]');
    expect(out).toContain('"delta":"Hi"');
  });

  it('sends response.created before the first model chunk arrives', async () => {
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const { builder } = setup();
    const reader = toResponsesSse(source([frame(text('late')), frame(finish('stop'))], hold), builder).getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('response.created');
    release();
    await reader.cancel();
  });

  it('keeps the connection alive while the model is silent', async () => {
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const { builder } = setup();
    const reader = toResponsesSse(source([frame(text('a')), frame(finish('stop'))], hold), builder, 10).getReader();
    const decoder = new TextDecoder();
    let body = '';
    // The model stays silent until a keepalive has gone out; a stream without them never gets here.
    while (!body.includes(': keepalive')) {
      const { value, done } = await reader.read();
      if (done) break;
      body += decoder.decode(value);
    }
    release();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      body += decoder.decode(value);
    }
    expect(body).toContain(': keepalive');
    expect(body).toContain('response.completed');
  });

  it('turns a broken upstream stream into response.failed and cancels upstream when the client leaves', async () => {
    const broken = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(encoder.encode(frame(text('x')))); },
      pull() { throw new Error('socket closed'); },
    });
    const { builder } = setup();
    const out = await readAll(toResponsesSse(broken, builder));
    expect(out).toContain('event: response.failed');
    expect(out).toContain('socket closed');

    const cancelled = jest.fn();
    const open = new ReadableStream<Uint8Array>({ pull() { return new Promise(() => undefined); }, cancel: cancelled });
    const reader = toResponsesSse(open, setup().builder).getReader();
    await reader.read();
    await reader.cancel();
    expect(cancelled).toHaveBeenCalled();
  });
});
