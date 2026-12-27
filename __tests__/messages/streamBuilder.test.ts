import { completionToMessage } from '@/shared/anthropicMessages/completionToMessage';
import { MESSAGES_PING_FRAME, MessagesStreamBuilder } from '@/shared/anthropicMessages/streamBuilder';
import { usageFromChat } from '@/shared/anthropicMessages/wire';
import { toSse } from '@/shared/openaiResponses/sseStream';
import type { ChatStreamChunk, ResponsesEvent } from '@/shared/openaiResponses/streamBuilder';
import { ToolBindings } from '@/shared/openaiResponses/toolBindings';

function bindings() {
  const bound = new ToolBindings();
  bound.register({ kind: 'function', name: 'Read' });
  return bound;
}

function run(chunks: ChatStreamChunk[]): ResponsesEvent[] {
  const builder = new MessagesStreamBuilder('model-Test', bindings());
  const events = builder.begin();
  for (const chunk of chunks) events.push(...builder.accept(chunk));
  events.push(...builder.finish());
  return events;
}

const text = (content: string): ChatStreamChunk => ({ choices: [{ delta: { content } }] });
const tool = (index: number, id: string | undefined, name: string | undefined, args: string): ChatStreamChunk =>
  ({ choices: [{ delta: { tool_calls: [{ index, ...(id ? { id } : {}), function: { ...(name ? { name } : {}), arguments: args } }] } }] });
const finish = (reason: string, usage?: ChatStreamChunk['usage']): ChatStreamChunk =>
  ({ choices: [{ delta: {}, finish_reason: reason }], ...(usage ? { usage } : {}) });
const types = (events: ResponsesEvent[]) => events.map(event => event.event);

describe('usageFromChat', () => {
  it('splits cached input out of the prompt count without counting it twice', () => {
    expect(usageFromChat({ prompt_tokens: 100, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 60, cache_write_tokens: 30 } }))
      .toEqual({ input_tokens: 10, output_tokens: 7, cache_read_input_tokens: 60, cache_creation_input_tokens: 30 });
    expect(usageFromChat(undefined)).toEqual({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
  });
});

describe('stop sequences', () => {
  const until = (chunks: ChatStreamChunk[], stops: string[]) => {
    const builder = new MessagesStreamBuilder('model-Test', bindings(), stops);
    const events = [...builder.begin(), ...chunks.flatMap(chunk => builder.accept(chunk)), ...builder.finish()];
    const written = events.flatMap(({ data }) => (data.delta as { text?: string } | undefined)?.text ?? []).join('');
    return { events, written, end: events.at(-2)?.data };
  };

  it('ends a streamed answer where the first one begins, also when it arrives in pieces', () => {
    const { written, end, events } = until([text('One, two E'), text('N'), text('D three'), tool(0, 'toolu_1', 'Read', '{}'), finish('tool_calls', { completion_tokens: 9 })], ['STOP', 'END']);
    expect(written).toBe('One, two ');
    expect(end).toMatchObject({ delta: { stop_reason: 'stop_sequence', stop_sequence: 'END' }, usage: { output_tokens: 9 } });
    expect(events.filter(({ event }) => event === 'content_block_start')).toHaveLength(1);
  });

  it('keeps every word of an answer that only nearly has one', () => {
    const { written, end } = until([text('The E'), text('N'), tool(0, 'toolu_1', 'Read', '{}'), finish('tool_calls')], ['END']);
    expect(written).toBe('The EN');
    expect(end).toMatchObject({ delta: { stop_reason: 'tool_use', stop_sequence: null } });
  });

  it('ends an answer in one piece the same way', () => {
    expect(completionToMessage({ choices: [{ message: { content: 'Yes</block> and more', tool_calls: [{ function: { name: 'Read' } }] }, finish_reason: 'stop' }] },
      'model-Test', bindings(), ['</block>'])).toMatchObject({ content: [{ type: 'text', text: 'Yes' }], stop_reason: 'stop_sequence', stop_sequence: '</block>' });
  });
});

describe('completionToMessage', () => {
  it('builds a Message with text and tool_use blocks', () => {
    const message = completionToMessage({
      choices: [{ message: { content: 'Reading.', tool_calls: [{ id: 'toolu_1', function: { name: 'Read', arguments: '{"path":"a.txt"}' } }] }, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: 4, completion_tokens: 6 },
    }, 'model-Test', bindings());
    expect(message).toMatchObject({
      type: 'message', role: 'assistant', model: 'model-Test', stop_reason: 'tool_use', stop_sequence: null,
      content: [{ type: 'text', text: 'Reading.' }, { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { path: 'a.txt' } }],
      usage: { input_tokens: 4, output_tokens: 6 },
    });
    expect(message.id).toMatch(/^msg_/);
  });

  it('reports max_tokens', () => {
    const message = completionToMessage({ choices: [{ message: { content: 'Cut' }, finish_reason: 'length' }] }, 'flow-Helper', bindings());
    expect(message.content).toEqual([{ type: 'text', text: 'Cut' }]);
    expect(message.stop_reason).toBe('max_tokens');
  });
});

describe('MessagesStreamBuilder', () => {
  it('streams text then a tool call in the Anthropic event order', () => {
    const events = run([
      text('Rea'), text('ding.'),
      tool(0, 'toolu_1', 'Read', '{"pa'), tool(0, undefined, undefined, 'th":"a.txt"}'),
      finish('tool_calls', { prompt_tokens: 9, completion_tokens: 3 }),
    ]);
    expect(types(events)).toEqual([
      'message_start',
      'content_block_start', 'content_block_delta', 'content_block_delta', 'content_block_stop',
      'content_block_start', 'content_block_delta', 'content_block_stop',
      'message_delta', 'message_stop',
    ]);
    expect(events[0].data).toMatchObject({ type: 'message_start', message: { role: 'assistant', model: 'model-Test', content: [], stop_reason: null } });
    expect(events[1].data).toEqual({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    expect(events[2].data).toEqual({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Rea' } });
    expect(events[5].data).toEqual({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'Read', input: {} } });
    expect(events[6].data).toEqual({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":"a.txt"}' } });
    expect(events[8].data).toEqual({
      type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null },
      usage: { input_tokens: 9, output_tokens: 3, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    });
  });

  it('sends an error event when the model fails or the stream stops early', () => {
    expect(types(run([text('x'), { error: { message: 'boom', code: 'model_stream_failed' } }]))).toEqual([
      'message_start', 'content_block_start', 'content_block_delta', 'error',
    ]);
    const early = run([text('x')]);
    expect(early.at(-1)?.data).toEqual({ type: 'error', error: { type: 'api_error', message: 'The model stream ended before it finished.' } });
  });
});

describe('toSse with the Messages builder', () => {
  async function readAll(stream: ReadableStream<Uint8Array>): Promise<string> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let out = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return out;
      out += decoder.decode(value);
    }
  }

  it('sends Anthropic ping frames while the model is quiet', async () => {
    const encoder = new TextEncoder();
    let release: () => void = () => undefined;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const parts = [`data: ${JSON.stringify(text('a'))}\n\n`, `data: ${JSON.stringify(finish('stop'))}\n\ndata: [DONE]\n\n`];
    const source = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const next = parts.shift();
        if (next === undefined) { controller.close(); return; }
        if (parts.length === 0) await hold;
        controller.enqueue(encoder.encode(next));
      },
    });
    const builder = new MessagesStreamBuilder('model-Test', bindings());
    const reader = toSse(source, builder, { keepaliveMs: 10, keepaliveFrame: MESSAGES_PING_FRAME }).getReader();
    const decoder = new TextDecoder();
    let body = '';
    // The model stays quiet until a ping has gone out; a stream without pings never gets here.
    while (!body.includes(MESSAGES_PING_FRAME)) {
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
    expect(body).toContain(MESSAGES_PING_FRAME);
    expect(body).not.toContain(': keepalive');
    expect(body.trim().endsWith('data: {"type":"message_stop"}')).toBe(true);
  });
});

it('names the toolset of a member the model called, streamed and not (#1980)', () => {
  const bound = bindings();
  const name = bound.register({ kind: 'function', name: 'left_click', namespace: 'computer' });
  const builder = new MessagesStreamBuilder('model-Test', bound);
  const events = [tool(0, 'toolu_1', name, '{"coordinate":[5,6]}'), finish('tool_calls')].flatMap(chunk => builder.accept(chunk)).concat(builder.finish());
  const block = { type: 'tool_use', id: 'toolu_1', name: 'left_click', toolset_name: 'computer' };
  expect(events[0].data.content_block).toEqual({ ...block, input: {} });
  const message = completionToMessage({
    choices: [{ message: { tool_calls: [{ id: 'toolu_1', function: { name, arguments: '{"coordinate":[5,6]}' } }] }, finish_reason: 'tool_calls' }],
  }, 'model-Test', bound);
  expect(message.content).toEqual([{ ...block, input: { coordinate: [5, 6] } }]);
});
