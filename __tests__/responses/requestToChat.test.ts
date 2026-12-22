import { translateResponsesRequest } from '@/shared/openaiResponses/requestToChat';
import { ResponsesRequestError } from '@/shared/openaiResponses/wire';

const weather = { type: 'function', name: 'get_weather', description: 'Weather', parameters: { type: 'object', properties: { city: { type: 'string' } } } };

function failure(body: Record<string, unknown>): ResponsesRequestError {
  try {
    translateResponsesRequest(body);
  } catch (error) {
    if (error instanceof ResponsesRequestError) return error;
    throw error;
  }
  throw new Error('expected the request to be rejected');
}

describe('translateResponsesRequest', () => {
  it('turns a plain string input and instructions into chat messages', () => {
    const { chat, exposesClientTools, echo } = translateResponsesRequest({
      model: 'model-Test', instructions: 'Be brief.', input: 'Hi', temperature: 0.2, max_output_tokens: 50, stream: true, user: 'u1',
    });
    expect(chat).toEqual({
      model: 'model-Test',
      messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Hi' }],
      stream: true,
      temperature: 0.2,
      max_tokens: 50,
      user: 'u1',
    });
    expect(exposesClientTools).toBe(true);
    expect(echo).toMatchObject({ instructions: 'Be brief.', temperature: 0.2, maxOutputTokens: 50, user: 'u1' });
  });

  it('exposes client tools for direct model and policy ids, and for a flow only when the caller offers tools', () => {
    expect(translateResponsesRequest({ model: 'policy/prod', input: 'x' }).exposesClientTools).toBe(true);
    expect(translateResponsesRequest({ model: 'flow-Research', input: 'x' }).exposesClientTools).toBe(false);
    const offered = { type: 'function', name: 'get_weather', parameters: { type: 'object', properties: {} } };
    expect(translateResponsesRequest({ model: 'flow-Research', input: 'x', tools: [offered] }).exposesClientTools).toBe(true);
    expect(translateResponsesRequest({ model: 'flow-Research', input: 'x', tools: [{ type: 'web_search' }] }).exposesClientTools).toBe(false);
  });

  it('reads the person\'s answers to the approvals a Fleet run asked for, and skips tool steps of the other machine', () => {
    const { chat, approvalResponses } = translateResponsesRequest({
      model: 'model-Test',
      input: [
        { type: 'message', role: 'user', content: 'Write it.' },
        { type: 'mcp_call', id: 'mcp_1', server_label: 'files', name: 'write', arguments: '{}', output: 'ok' },
        { type: 'mcp_approval_request', id: 'mcpr_r9', server_label: 'files', name: 'write', arguments: '{}' },
        { type: 'mcp_approval_response', approval_request_id: 'mcpr_r9', approve: false, reason: 'Not now.' },
      ],
    });
    expect(approvalResponses).toEqual([{ approvalRequestId: 'mcpr_r9', approve: false, reason: 'Not now.' }]);
    expect(chat.messages).toEqual([{ role: 'user', content: 'Write it.' }]);
  });

  it('maps message roles, developer to system and text parts to joined text', () => {
    const { chat } = translateResponsesRequest({
      model: 'model-Test',
      input: [
        { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'rules' }] },
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'a' }, { type: 'input_text', text: 'b' }] },
        { role: 'assistant', content: [{ type: 'output_text', text: 'answer' }] },
      ],
    });
    expect(chat.messages).toEqual([
      { role: 'system', content: 'rules' },
      { role: 'user', content: 'a\nb' },
      { role: 'assistant', content: 'answer' },
    ]);
  });

  it('keeps images as content parts', () => {
    const { chat } = translateResponsesRequest({
      model: 'model-Test',
      input: [{ type: 'message', role: 'user', content: [
        { type: 'input_text', text: 'look' },
        { type: 'input_image', image_url: 'data:image/png;base64,AAAA', detail: 'low' },
      ] }],
    });
    expect(chat.messages[0]).toEqual({ role: 'user', content: [
      { type: 'text', text: 'look' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA', detail: 'low' } },
    ] });
  });

  it('merges function calls into the preceding assistant message and maps their outputs', () => {
    const { chat } = translateResponsesRequest({
      model: 'model-Test',
      tools: [weather],
      input: [
        { type: 'message', role: 'user', content: 'Weather?' },
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Checking' }] },
        { type: 'function_call', call_id: 'call_1', name: 'get_weather', arguments: '{"city":"Paris"}' },
        { type: 'function_call', call_id: 'call_2', name: 'get_weather', arguments: '{"city":"Rome"}' },
        { type: 'function_call_output', call_id: 'call_1', output: 'sunny' },
        { type: 'function_call_output', call_id: 'call_2', output: [{ type: 'input_text', text: 'rainy' }] },
        { type: 'reasoning', id: 'rs_1', summary: [] },
      ],
    });
    expect(chat.messages).toEqual([
      { role: 'user', content: 'Weather?' },
      { role: 'assistant', content: 'Checking', tool_calls: [
        { id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Paris"}' } },
        { id: 'call_2', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Rome"}' } },
      ] },
      { role: 'tool', tool_call_id: 'call_1', content: 'sunny' },
      { role: 'tool', tool_call_id: 'call_2', content: 'rainy' },
    ]);
    expect(chat.tools).toEqual([{ type: 'function', function: { name: 'get_weather', description: 'Weather', parameters: weather.parameters } }]);
  });

  it('starts an assistant message for a function call with no text before it', () => {
    const { chat } = translateResponsesRequest({
      model: 'model-Test',
      input: [{ type: 'function_call', call_id: 'c', name: 'run', arguments: '{}' }, { type: 'function_call_output', call_id: 'c', output: 'ok' }],
    });
    expect(chat.messages[0]).toMatchObject({ role: 'assistant', content: null, tool_calls: [{ id: 'c' }] });
  });

  it('puts an image returned by a tool into a following user message', () => {
    const { chat } = translateResponsesRequest({
      model: 'model-Test',
      input: [
        { type: 'function_call', call_id: 'c', name: 'shot', arguments: '{}' },
        { type: 'function_call_output', call_id: 'c', output: [{ type: 'input_image', image_url: 'https://example.com/a.png' }] },
      ],
    });
    expect(chat.messages[1]).toEqual({ role: 'tool', tool_call_id: 'c', content: '(image)' });
    expect(chat.messages[2]).toMatchObject({ role: 'user', content: [{ type: 'text' }, { type: 'image_url', image_url: { url: 'https://example.com/a.png' } }] });
  });

  it('keeps the outputs of parallel calls together and sends their images after the last one', () => {
    const ids = ['a', 'b', 'c', 'd'];
    const { chat } = translateResponsesRequest({
      model: 'model-Test',
      input: [
        { type: 'message', role: 'user', content: 'Look at these' },
        ...ids.map(id => ({ type: 'function_call', call_id: id, name: 'view_image', arguments: '{}' })),
        ...ids.map(id => ({ type: 'function_call_output', call_id: id, output: [{ type: 'input_image', image_url: `https://example.com/${id}.png`, detail: 'high' }] })),
        { type: 'reasoning', summary: [] },
        { type: 'message', role: 'user', content: 'What is wrong?' },
      ],
    });
    expect(chat.messages.map(message => message.role)).toEqual(['user', 'assistant', 'tool', 'tool', 'tool', 'tool', 'user', 'user']);
    expect(chat.messages.slice(2, 6)).toEqual(ids.map(id => ({ role: 'tool', tool_call_id: id, content: '(image)' })));
    expect(chat.messages[6]).toEqual({
      role: 'user',
      content: ids.flatMap(id => [
        { type: 'text', text: `Image returned by tool call ${id}:` },
        { type: 'image_url', image_url: { url: `https://example.com/${id}.png`, detail: 'high' } },
      ]),
    });
    expect(chat.messages[7]).toEqual({ role: 'user', content: 'What is wrong?' });
  });

  it('sends images owed by tool outputs before the next tool call', () => {
    const { chat } = translateResponsesRequest({
      model: 'model-Test',
      input: [
        { type: 'function_call', call_id: 'a', name: 'shot', arguments: '{}' },
        { type: 'function_call_output', call_id: 'a', output: [{ type: 'input_text', text: 'saved' }, { type: 'input_image', image_url: 'https://example.com/a.png' }] },
        { type: 'function_call', call_id: 'b', name: 'run', arguments: '{}' },
        { type: 'function_call_output', call_id: 'b', output: 'ok' },
      ],
    });
    expect(chat.messages.map(message => message.role)).toEqual(['assistant', 'tool', 'user', 'assistant', 'tool']);
    expect(chat.messages[1]).toEqual({ role: 'tool', tool_call_id: 'a', content: 'saved' });
  });

  it('maps a custom tool to a function with a single input string and back in history', () => {
    const { chat, bindings } = translateResponsesRequest({
      model: 'model-Test',
      tools: [{ type: 'custom', name: 'apply_patch', description: 'Patch files', format: { type: 'grammar', syntax: 'lark', definition: 'start: "x"' } }],
      input: [
        { type: 'custom_tool_call', call_id: 'c', name: 'apply_patch', input: '*** Begin Patch' },
        { type: 'custom_tool_call_output', call_id: 'c', output: 'done' },
      ],
    });
    expect(chat.tools?.[0].function.parameters).toMatchObject({ required: ['input'] });
    expect(chat.tools?.[0].function.description).toContain('start: "x"');
    expect(bindings.resolve('apply_patch')).toEqual({ kind: 'custom', name: 'apply_patch', namespace: undefined });
    expect(chat.messages[0]).toMatchObject({ tool_calls: [{ function: { name: 'apply_patch', arguments: '{"input":"*** Begin Patch"}' } }] });
  });

  it('flattens namespace tools into chat-safe names that resolve back', () => {
    const { chat, bindings } = translateResponsesRequest({
      model: 'model-Test',
      tools: [{ type: 'namespace', name: 'mcp__github__', description: 'GitHub', tools: [{ type: 'function', name: 'list issues!', parameters: {} }] }],
      input: 'x',
    });
    const name = chat.tools?.[0].function.name ?? '';
    expect(name).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(bindings.resolve(name)).toEqual({ kind: 'function', name: 'list issues!', namespace: 'mcp__github__' });
  });

  it('drops hosted tools, honours tool_choice none and rejects unknown tools', () => {
    const hosted = translateResponsesRequest({ model: 'model-Test', input: 'x', tools: [weather, { type: 'web_search' }] });
    expect(hosted.ignoredTools).toEqual(['web_search']);
    expect(hosted.chat.tools).toHaveLength(1);
    expect(translateResponsesRequest({ model: 'model-Test', input: 'x', tools: [weather], tool_choice: 'none' }).chat.tools).toBeUndefined();
    expect(failure({ model: 'model-Test', input: 'x', tools: [{ type: 'teleport' }] }).code).toBe('unsupported_tool_type');
  });

  it('offers tools that arrive as additional_tools or tool_search_output input items', () => {
    const { chat, bindings } = translateResponsesRequest({
      model: 'model-Test',
      tools: [weather],
      input: [
        { type: 'message', role: 'user', content: 'hi' },
        { type: 'additional_tools', role: 'developer', tools: [
          { type: 'function', name: 'late_tool', parameters: { type: 'object', properties: {} } },
          { type: 'web_search' },
        ] },
        { type: 'tool_search_call', call_id: 'ts_1', arguments: {} },
        { type: 'tool_search_output', call_id: 'ts_1', tools: [
          { type: 'namespace', name: 'mcp__srv__', tools: [{ type: 'function', name: 'inner' }] },
        ] },
      ],
    });
    expect(chat.tools?.map(tool => tool.function.name)).toEqual(['get_weather', 'late_tool', 'mcp__srv__inner']);
    expect(bindings.chatNameFor({ name: 'inner', namespace: 'mcp__srv__' })).toBe('mcp__srv__inner');
    expect(chat.messages).toEqual([{ role: 'user', content: 'hi' }]);
  });

  it('drops additional_tools when tool_choice is none', () => {
    const { chat } = translateResponsesRequest({
      model: 'model-Test', tool_choice: 'none',
      input: [{ type: 'additional_tools', role: 'developer', tools: [weather] }, { type: 'message', role: 'user', content: 'hi' }],
    });
    expect(chat.tools).toBeUndefined();
  });

  it('names the failing additional_tools entry', () => {
    expect(failure({ model: 'm', input: [{ type: 'additional_tools', role: 'developer', tools: [{ type: 'teleport' }] }] }))
      .toMatchObject({ code: 'unsupported_tool_type', param: 'input[0].tools[0]' });
  });

  it('explains what it cannot accept', () => {
    expect(failure({ input: 'x' })).toMatchObject({ code: 'invalid_request', param: 'model' });
    expect(failure({ model: 'm' })).toMatchObject({ code: 'invalid_request', param: 'input' });
    expect(failure({ model: 'm', input: [{ type: 'mystery' }] })).toMatchObject({ code: 'unsupported_input_item', param: 'input[0]' });
    expect(failure({ model: 'm', input: [{ type: 'message', role: 'user', content: [{ type: 'input_file', file_id: 'f' }] }] }).code)
      .toBe('unsupported_input_content');
    expect(failure({ model: 'm', input: [{ type: 'function_call', name: 'x' }] })).toMatchObject({ param: 'input[0].call_id' });
  });
});
