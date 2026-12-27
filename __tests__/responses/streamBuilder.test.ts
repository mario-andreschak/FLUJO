import { completionToResponse } from '@/shared/openaiResponses/completionToResponse';
import { toResponsesSse } from '@/shared/openaiResponses/sseStream';
import { ResponsesStreamBuilder, type ChatStreamChunk, type ResponsesEvent } from '@/shared/openaiResponses/streamBuilder';
import { ToolBindings, type BoundToolKind } from '@/shared/openaiResponses/toolBindings';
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

describe('a Fleet run for a linked machine (#1954)', () => {
  function fleetRun(chunks: ChatStreamChunk[], fleet: { mark?: { conversationId?: string; toolsOff?: 'quick-chat-off' } } = { mark: { conversationId: 'b-1' } }) {
    const bindings = new ToolBindings();
    const context = createResponseContext('model-Test', echo);
    let terminal: { response: Record<string, any>; open: unknown[] } | undefined;
    const builder = new ResponsesStreamBuilder(context, bindings, true, {
      fleet, onTerminal: (response, open) => { terminal = { response: response as never, open }; },
    });
    const events = builder.begin();
    for (const chunk of chunks) events.push(...builder.accept(chunk));
    events.push(...builder.finish());
    return { events, terminal: terminal! };
  }
  const step = (calls: Array<{ id: string; name: string; server?: string; tool?: string }>): ChatStreamChunk => ({ flujo_step: { type: 'tool_call', calls: calls.map(call => ({ arguments: '{}', ...call })) } });
  const result = (toolCallId: string, content: string): ChatStreamChunk => ({ flujo_step: { type: 'tool_result', toolCallId, content } });
  const status = (value: string): ChatStreamChunk => ({ choices: [{ delta: { content: '' }, finish_reason: 'stop' }], flujo_status: value as never });

  it('carries the run\'s mark and its conversation on every Response, from the first event on', () => {
    const { events } = fleetRun([text('Hi'), status('completed')]);
    for (const event of events.filter(event => event.data.response)) {
      expect(event.data.response).toMatchObject({ conversation: { id: 'b-1' }, flujo_fleet_agent: { conversationId: 'b-1' } });
    }
    expect(events.at(-1)!.data.response).toMatchObject({ status: 'completed', flujo_fleet_agent: { status: 'completed' } });
  });

  it('shows each tool step of the run as an mcp_call item with its tool server, and its result', () => {
    const { events, terminal } = fleetRun([text('Looking.'), step([{ id: 'r1', name: 'files__read', server: 'files', tool: 'read' }]), result('r1', 'MARKER'), text('It says MARKER.'), status('completed')]);
    expect(types(events)).toEqual(expect.arrayContaining(['response.mcp_call_arguments.done', 'response.mcp_call.in_progress', 'response.mcp_call.completed']));
    expect(terminal.response.output.map((item: { type: string }) => item.type)).toEqual(['message', 'mcp_call', 'message']);
    expect(terminal.response.output[1]).toMatchObject({ type: 'mcp_call', server_label: 'files', name: 'read', arguments: '{}', output: 'MARKER', status: 'completed' });
    expect(terminal.open).toEqual([]);
  });

  it('says with a shortened result how many characters stayed here, so the machine that asked can say it in its person\'s language', () => {
    const { terminal } = fleetRun([
      step([{ id: 'r1', name: 'files__read', server: 'files', tool: 'read' }]),
      { flujo_step: { type: 'tool_result', toolCallId: 'r1', content: 'MARKER', dropped: 5 } },
      step([{ id: 'r2', name: 'files__read', server: 'files', tool: 'read' }]), result('r2', 'MARKER'),
      status('completed'),
    ]);
    expect(terminal.response.output[0]).toMatchObject({ output: 'MARKER', flujo_dropped: 5 });
    expect(terminal.response.output[1]).not.toHaveProperty('flujo_dropped');
  });

  it('gives a run that stopped with an error and no words of its own a code the machine that asked knows', () => {
    const { terminal } = fleetRun([status('error')]);
    expect(terminal.response).toMatchObject({ status: 'failed', error: { code: 'fleet_run_failed' } });
  });

  it('keeps an output-token limit when a Fleet run also reports completed', () => {
    const { terminal } = fleetRun([{
      choices: [{ delta: { content: 'partial' }, finish_reason: 'length' }],
      flujo_status: 'completed',
    }]);
    expect(terminal.response).toMatchObject({
      status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' },
      flujo_fleet_agent: { status: 'completed' },
    });
  });

  it('gives FLUJO\'s own steps no tool server', () => {
    const { terminal } = fleetRun([step([{ id: 'r2', name: 'handoff_to_finish' }]), result('r2', 'ok'), status('completed')]);
    expect(terminal.response.output[0]).toMatchObject({ server_label: '', name: 'handoff_to_finish' });
  });

  it('hands the caller\'s tool calls out as function_call items and ends completed while the run waits for them', () => {
    const { terminal } = fleetRun([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_flujo_1', function: { name: 'caller_tool', arguments: '{"a":1}' } }] } }] },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }], flujo_status: 'awaiting_caller_tools' },
    ]);
    expect(terminal.response).toMatchObject({
      status: 'completed', flujo_fleet_agent: { status: 'awaiting_caller_tools' },
      output: [{ type: 'function_call', call_id: 'call_flujo_1', name: 'caller_tool', arguments: '{"a":1}' }],
    });
  });

  it('asks for an approval with an mcp_approval_request item, and keeps the waiting step open for the next response', () => {
    const { terminal } = fleetRun([
      step([{ id: 'r3', name: 'files__write', server: 'files', tool: 'write' }]),
      { flujo_approval: { calls: [{ id: 'r3', name: 'files__write', arguments: '{}', server: 'files', tool: 'write' }] } },
      status('awaiting_tool_approval'),
    ]);
    expect(terminal.response).toMatchObject({
      status: 'completed', flujo_fleet_agent: { status: 'awaiting_tool_approval' },
      output: [
        { type: 'mcp_call', approval_request_id: 'mcpr_r3', status: 'incomplete' },
        { type: 'mcp_approval_request', id: 'mcpr_r3', server_label: 'files', name: 'write', arguments: '{}' },
      ],
    });
    expect(terminal.open).toEqual([{ toolCallId: 'r3', item: expect.objectContaining({ type: 'mcp_call', name: 'write' }) }]);
  });

  it.each([
    ['stopped', 'incomplete', { reason: 'stopped' }],
    ['paused', 'incomplete', { reason: 'paused' }],
  ])('ends a run that is %s as %s', (runStatus, responseStatus, details) => {
    const { terminal } = fleetRun([status(runStatus)]);
    expect(terminal.response).toMatchObject({ status: responseStatus, incomplete_details: details, flujo_fleet_agent: { status: runStatus } });
  });

  it('ends a run that failed there as failed, in the run\'s own words', () => {
    const { terminal } = fleetRun([{ choices: [{ delta: { content: '' }, finish_reason: 'error' }], flujo_status: 'error', error: { message: 'Claude is out of credits.', code: 'quota' } }]);
    expect(terminal.response).toMatchObject({ status: 'failed', error: { code: 'quota', message: 'Claude is out of credits.' }, flujo_fleet_agent: { status: 'error' } });
  });

  it('says why the model answered without this machine\'s tools', () => {
    const { terminal } = fleetRun([text('Plain'), finish('stop')], { mark: { toolsOff: 'quick-chat-off' } });
    expect(terminal.response).toMatchObject({ status: 'completed', flujo_fleet_agent: { toolsOff: 'quick-chat-off' } });
    expect(terminal.response.conversation).toBeUndefined();
  });

  it('adds nothing of FLUJO\'s own to an ordinary answer', () => {
    const { builder } = setup();
    const events = [...builder.begin(), ...builder.accept(text('Hi')), ...builder.finish()];
    const response = events.at(-1)!.data.response as Record<string, unknown>;
    expect(response.flujo_fleet_agent).toBeUndefined();
    expect(response.conversation).toBeUndefined();
    expect(response.previous_response_id).toBeNull();
  });
});

describe('calls of tools OpenAI defines (#1980)', () => {
  const call = (kind: BoundToolKind, args: string) => {
    const { bindings, context } = setup();
    const name = bindings.register({ kind, name: 'provided' });
    const builder = new ResponsesStreamBuilder(context, bindings, true);
    const cut = Math.floor(args.length / 2);
    const events = [
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name, arguments: args.slice(0, cut) } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(cut) } }] } }] },
      finish('tool_calls'),
    ].flatMap(chunk => builder.accept(chunk)).concat(builder.finish());
    const whole = completionToResponse({ choices: [{ message: { tool_calls: [{ id: 'c1', function: { name, arguments: args } }] }, finish_reason: 'tool_calls' }] }, context, bindings, true);
    return { events, streamed: (events.at(-1)?.data.response as { output: unknown[] }).output, whole: whole.output };
  };

  it.each<[BoundToolKind, unknown, Record<string, unknown>]>([
    ['shell', { commands: ['ls'], timeout_ms: 5000 },
      { type: 'shell_call', action: { commands: ['ls'], timeout_ms: 5000, max_output_length: null }, environment: { type: 'local' } }],
    ['local_shell', { command: ['ls', '-l'], working_directory: '/tmp' },
      { type: 'local_shell_call', action: { type: 'exec', command: ['ls', '-l'], env: {}, timeout_ms: null, working_directory: '/tmp', user: null } }],
    ['apply_patch', { type: 'create_file', path: 'a.txt', diff: '+a' }, { type: 'apply_patch_call', operation: { type: 'create_file', path: 'a.txt', diff: '+a' } }],
    ['apply_patch', { type: 'delete_file', path: 'a.txt' }, { type: 'apply_patch_call', operation: { type: 'delete_file', path: 'a.txt' } }],
    ['computer', { actions: [{ type: 'click', x: 1, y: 2 }, { type: 'scroll', x: 1, y: 2, scroll_y: 50 }] },
      { type: 'computer_call', pending_safety_checks: [], actions: [{ type: 'click', button: 'left', x: 1, y: 2 }, { type: 'scroll', x: 1, y: 2, scroll_x: 0, scroll_y: 50 }] }],
    ['computer_use_preview', { type: 'type', text: 'hi' }, { type: 'computer_call', pending_safety_checks: [], action: { type: 'type', text: 'hi' } }],
  ])('gives a %s call back in the item OpenAI documents, streamed and not', (kind, args, item) => {
    const { events, streamed, whole } = call(kind, JSON.stringify(args));
    const expected = { id: 'c1', call_id: 'c1', status: 'completed', ...item };
    expect(streamed).toEqual([expected]);
    expect(whole).toEqual([expected]);
    expect(types(events)).toEqual(['response.output_item.added', 'response.output_item.done', 'response.completed']);
    expect(events[0].data.item).toMatchObject({ type: item.type, call_id: 'c1', status: 'in_progress' });
  });

  it('never makes a command out of arguments that were cut off', () => {
    expect(call('shell', '{"commands":["rm -rf /tmp/fo').streamed).toMatchObject([{ action: { commands: [] } }]);
    expect(call('local_shell', '{"command":["rm"').streamed).toMatchObject([{ action: { command: [] } }]);
    expect(call('computer', '{"actions":[{"type":"cl').streamed).toMatchObject([{ actions: [] }]);
  });

  it('understands a model that gives a list as text or a single entry', () => {
    expect(call('shell', '{"commands":"ls -l"}').streamed).toMatchObject([{ action: { commands: ['ls -l'] } }]);
    expect(call('shell', '{"commands":"[\\"ls\\",\\"pwd\\"]"}').streamed).toMatchObject([{ action: { commands: ['ls', 'pwd'] } }]);
    expect(call('local_shell', '{"command":"ls | wc -l"}').streamed).toMatchObject([{ action: { command: ['bash', '-lc', 'ls | wc -l'] } }]);
    expect(call('computer', '{"actions":{"type":"wait"}}').streamed).toMatchObject([{ actions: [{ type: 'wait' }] }]);
    expect(call('shell', '{"command":"ls"}').streamed).toMatchObject([{ action: { commands: ['ls'] } }]);
    expect(call('shell', '{"command":["bash","-lc","ls"]}').streamed).toMatchObject([{ action: { commands: [] } }]);
    expect(call('computer', '{"type":"move","x":1,"y":2}').streamed).toMatchObject([{ actions: [{ type: 'move', x: 1, y: 2 }] }]);
  });

  it('gives the app numbers and lists of keys when a model wrote them as text', () => {
    const actions = [
      { type: 'keypress', keys: 'ctrl+c' }, { type: 'keypress', keys: ['ctrl++'] }, { type: 'keypress', keys: ['+'] },
      { type: 'click', x: '5', y: ' 6 ' }, { type: 'drag', path: [{ x: '1', y: 2 }] }, { type: 'type', text: '5' }, { type: 'click', x: '', y: 'top' },
    ];
    expect(call('computer', JSON.stringify({ actions })).streamed).toMatchObject([{ actions: [
      { keys: ['ctrl', 'c'] }, { keys: ['ctrl', '+'] }, { keys: ['+'] },
      { x: 5, y: 6 }, { path: [{ x: 1, y: 2 }] }, { text: '5' }, { x: '', y: 'top' },
    ] }]);
    expect(call('shell', '{"commands":["ls"],"timeout_ms":"5000"}').streamed).toMatchObject([{ action: { timeout_ms: 5000 } }]);
  });
});
