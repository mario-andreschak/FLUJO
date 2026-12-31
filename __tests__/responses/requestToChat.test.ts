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
      model: 'model-Test', instructions: 'Be brief.', input: 'Hi', temperature: 0.2, max_output_tokens: 50, stream: true,
    });
    expect(chat).toEqual({
      model: 'model-Test',
      messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Hi' }],
      stream: true,
      temperature: 0.2,
      max_tokens: 50,
    });
    expect(exposesClientTools).toBe(true);
    expect(echo).toMatchObject({ instructions: 'Be brief.', temperature: 0.2, maxOutputTokens: 50 });
  });

  it('answers what Codex sends and names the settings that change nothing here', () => {
    const { chat, echo, ignoredSettings } = translateResponsesRequest({
      model: 'model-Test', instructions: 'Be brief.', input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hi' }] }],
      tools: [weather], tool_choice: 'auto', parallel_tool_calls: false, reasoning: { effort: 'high', summary: 'auto' }, store: false, stream: true,
      include: ['reasoning.encrypted_content'], service_tier: 'priority', prompt_cache_key: 'chat-1', text: { verbosity: 'low' }, top_p: null,
      client_metadata: { installation: 'x' },
    });
    expect(chat).toMatchObject({
      messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Hi' }],
      stream: true,
      tools: [{ type: 'function' }],
      requestedThinking: { kind: 'effort', effort: 'high', param: 'reasoning.effort' },
    });
    expect(ignoredSettings).toEqual(['parallel_tool_calls', 'store', 'include', 'service_tier', 'prompt_cache_key', 'client_metadata', 'reasoning.summary', 'text.verbosity']);
    expect(echo).toMatchObject({ parallelToolCalls: true, reasoning: { effort: 'high', summary: null }, text: { format: { type: 'text' } } });
  });

  it.each([
    ['max_output_tokens', 0], ['temperature', 'warm'], ['stream', 'yes'],
    ['metadata', 'tagged'], ['metadata', { valid: 'yes', invalid: 2 }],
  ])('refuses an invalid supported %s value by name', (param, value) => {
    const error = failure({ model: 'model-Test', input: 'Hi', [param]: value });
    expect(error).toMatchObject({ code: 'invalid_request', param });
  });

  it('ignores unreadable reasoning and text settings without stopping the request, and fills defaults for partial json_schema formats', () => {
    expect(translateResponsesRequest({ model: 'model-Test', input: 'Hi', reasoning: 'hard', text: 'json', thinking: 'yes' }).ignoredSettings)
      .toEqual(['thinking', 'reasoning', 'text']);
    expect(translateResponsesRequest({ model: 'model-Test', input: 'Hi', reasoning: { effort: '', summary: 'auto' }, text: { format: 'json', verbosity: 'low' } }).ignoredSettings)
      .toEqual(['reasoning.effort', 'reasoning.summary', 'text.format', 'text.verbosity']);
    expect(translateResponsesRequest({ model: 'model-Test', input: 'Hi', text: { format: { type: 'json_schema', schema: { type: 'object' } } } }).chat.requestedResponseFormat)
      .toEqual({ type: 'json_schema', json_schema: { name: 'response', schema: { type: 'object' } } });
    expect(translateResponsesRequest({ model: 'model-Test', input: 'Hi', text: { format: { type: 'json_schema', name: 'city' } } }).chat.requestedResponseFormat)
      .toEqual({ type: 'json_object' });
  });

  it('refuses conversation with a clear way to send its history', () => {
    const error = failure({ model: 'model-Test', input: 'Hi', conversation: 'conv_1' });
    expect(error).toMatchObject({ code: 'unsupported_parameter', param: 'conversation' });
    expect(error.message).toBe('FLUJO does not support the conversation parameter. Send the conversation items in input.');
  });

  it.each([['prompt', { id: 'pmpt_1' }], ['background', true]])('refuses %s, which would make it another request', (param, value) => {
    expect(failure({ model: 'model-Test', input: 'Hi', [param]: value })).toMatchObject({ code: 'unsupported_parameter', param });
    expect(translateResponsesRequest({ model: 'model-Test', input: 'Hi', [param]: null }).ignoredSettings).toEqual([]);
  });

  it('forwards JSON format and reasoning effort only to a direct model, and leaves an agent untouched', () => {
    const format = { type: 'json_schema', name: 'city', strict: true, schema: { type: 'object', properties: { city: { type: 'string' } } } };
    const direct = translateResponsesRequest({ model: 'model-Test', instructions: 'Be brief.', input: 'Hi', reasoning: { effort: 'xhigh' }, text: { format } });
    expect(direct.chat.messages).toEqual([{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Hi' }]);
    expect(direct.chat.requestedResponseFormat).toEqual({
      type: 'json_schema',
      json_schema: { name: 'city', strict: true, schema: { type: 'object', properties: { city: { type: 'string' } } } },
    });
    expect(direct.chat.requestedThinking).toEqual({ kind: 'effort', effort: 'xhigh', param: 'reasoning.effort' });
    expect(direct.echo.text).toEqual({ format });
    expect(direct.echo.reasoning).toEqual({ effort: 'xhigh', summary: null });
    expect(direct.ignoredSettings).toEqual([]);
    const agent = translateResponsesRequest({ model: 'flow-Test', input: 'Hi', reasoning: { effort: 'xhigh' }, text: { format } });
    expect(agent.chat.messages).toEqual([{ role: 'user', content: 'Hi' }]);
    expect(agent.chat.requestedResponseFormat).toBeUndefined();
    expect(agent.chat.requestedThinking).toBeUndefined();
    expect(agent.echo.text).toEqual({ format: { type: 'text' } });
    expect(agent.echo.reasoning).toEqual({ effort: null, summary: null });
    expect(agent.ignoredSettings).toEqual(['reasoning', 'text.format']);
  });

  it('tells a model which tool it must call, and offers only the allowed ones', () => {
    const news = { type: 'function', name: 'get_news', parameters: {} };
    const demand = (tool_choice: unknown, model = 'model-Test') => translateResponsesRequest({ model, input: 'Hi', tools: [weather, news], tool_choice });
    expect(demand('required').chat.messages[0]).toEqual({ role: 'system', content: expect.stringContaining('one of your tools') });
    expect(demand({ type: 'function', name: 'get_news' }).chat.messages[0]).toEqual({ role: 'system', content: expect.stringContaining('get_news') });
    const allowed = demand({ type: 'allowed_tools', mode: 'auto', tools: [{ type: 'function', name: 'get_news' }] }).chat;
    expect(allowed.tools?.map(tool => tool.function.name)).toEqual(['get_news']);
    expect(allowed.messages).toEqual([{ role: 'user', content: 'Hi' }]);
    expect(demand('required', 'flow-Test')).toMatchObject({ chat: { messages: [{ role: 'user', content: 'Hi' }] }, ignoredSettings: ['tool_choice'] });
    expect(failure({ model: 'model-Test', input: 'Hi', tools: [weather], tool_choice: { type: 'function', name: 'gone' } }))
      .toMatchObject({ code: 'invalid_request', param: 'tool_choice' });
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

  it('leaves out hosted and unknown tools by name and honours tool_choice none', () => {
    const hosted = translateResponsesRequest({ model: 'model-Test', input: 'x', tools: [weather, { type: 'web_search' }] });
    expect(hosted.ignoredTools).toEqual(['web_search']);
    expect(hosted.chat.tools).toHaveLength(1);
    expect(translateResponsesRequest({ model: 'model-Test', input: 'x', tools: [weather], tool_choice: 'none' }).chat.tools).toBeUndefined();
    expect(translateResponsesRequest({ model: 'model-Test', input: 'x', tools: [weather, { type: 'teleport' }] }).ignoredTools).toEqual(['teleport']);
    expect(failure({ model: 'model-Test', input: 'x', tools: [{ name: 'untyped' }] })).toMatchObject({ code: 'invalid_request', param: 'tools[0].type' });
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
    expect(chat.messages).toEqual([{ role: 'system', content: expect.stringContaining('web_search') }, { role: 'user', content: 'hi' }]);
  });

  it('drops additional_tools when tool_choice is none', () => {
    const { chat } = translateResponsesRequest({
      model: 'model-Test', tool_choice: 'none',
      input: [{ type: 'additional_tools', role: 'developer', tools: [weather] }, { type: 'message', role: 'user', content: 'hi' }],
    });
    expect(chat.tools).toBeUndefined();
  });

  it('names the failing additional_tools entry', () => {
    expect(failure({ model: 'm', input: [{ type: 'additional_tools', role: 'developer', tools: [{ type: 'function' }] }] }))
      .toMatchObject({ code: 'invalid_request', param: 'input[0].tools[0].name' });
  });

  it('passes PDF file data to the selected model', () => {
    const fileData = 'data:application/pdf;base64,JVBERi0xLjQK';
    const { chat } = translateResponsesRequest({
      model: 'model-Test',
      input: [{ type: 'message', role: 'user', content: [
        { type: 'input_text', text: 'Read this' },
        { type: 'input_file', file_data: fileData, filename: 'spec.pdf' },
      ] }],
    });
    expect(chat.messages).toEqual([{ role: 'user', content: [
      { type: 'text', text: 'Read this' },
      { type: 'file', file: { file_data: fileData, filename: 'spec.pdf' } },
    ] }]);
  });

  it('names unsupported input_file sources', () => {
    const request = (file: Record<string, unknown>) => ({
      model: 'm', input: [{ type: 'message', role: 'user', content: [{ type: 'input_file', ...file }] }],
    });
    expect(failure(request({ file_id: 'file-1' }))).toMatchObject({
      code: 'unsupported_input_content', param: 'input[0].content[0].file_id', message: expect.stringContaining('file_id'),
    });
    expect(failure(request({ file_url: 'https://example.com/spec.pdf' }))).toMatchObject({
      code: 'unsupported_input_content', param: 'input[0].content[0].file_url', message: expect.stringContaining('file_url'),
    });
  });

  it('explains what it cannot accept', () => {
    expect(failure({ input: 'x' })).toMatchObject({ code: 'invalid_request', param: 'model' });
    expect(failure({ model: 'm' })).toMatchObject({ code: 'invalid_request', param: 'input' });
    expect(failure({ model: 'm', input: [{ type: 'mystery' }] })).toMatchObject({ code: 'unsupported_input_item', param: 'input[0]' });
    expect(failure({ model: 'm', input: [{ type: 'function_call', name: 'x' }] })).toMatchObject({ param: 'input[0].call_id' });
  });
});

describe('tools OpenAI defines and the app runs (#1980)', () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgo=';
  const tools = [{ type: 'shell', environment: { type: 'local' } }, { type: 'local_shell' }, { type: 'apply_patch' }, { type: 'computer' }];

  it('offers each one with the shape OpenAI documents', () => {
    const { chat, ignoredTools } = translateResponsesRequest({ model: 'model-Test', input: 'x', tools });
    expect(chat.tools?.map(tool => [tool.function.name, tool.function.parameters?.required])).toEqual([
      ['shell', ['commands']], ['local_shell', ['command']], ['apply_patch', ['type', 'path']], ['computer', ['actions']],
    ]);
    expect(ignoredTools).toEqual([]);
    expect(chat.messages).toEqual([{ role: 'user', content: 'x' }]);
  });

  it('tells the model the screen of computer_use_preview and the skills of a local shell', () => {
    const { chat } = translateResponsesRequest({ model: 'model-Test', input: 'x', tools: [
      { type: 'computer_use_preview', environment: 'browser', display_width: 1024, display_height: 768 },
      { type: 'shell', environment: { type: 'local', skills: [{ name: 'pdf', description: 'Reads PDFs', path: '/skills/pdf' }] } },
    ] });
    expect(chat.tools?.[0].function).toMatchObject({ name: 'computer', description: expect.stringContaining('browser x 1024 x 768'), parameters: { required: ['type'] } });
    expect(chat.tools?.[1].function.description).toContain('- pdf: Reads PDFs (/skills/pdf)');
  });

  it('keeps a function of the app apart from an OpenAI tool with the same name', () => {
    const { chat, bindings } = translateResponsesRequest({
      model: 'model-Test',
      tools: [{ type: 'function', name: 'shell', parameters: {} }, { type: 'shell' }],
      input: [
        { type: 'function_call', call_id: 'a', name: 'shell', arguments: '{}' },
        { type: 'shell_call', call_id: 'b', action: { commands: ['ls'] } },
      ],
    });
    expect(chat.tools?.map(tool => tool.function.name)).toEqual(['shell', 'shell_2']);
    expect(bindings.resolve('shell_2').kind).toBe('shell');
    expect(chat.messages[0]).toMatchObject({ tool_calls: [{ id: 'a', function: { name: 'shell' } }, { id: 'b', function: { name: 'shell_2' } }] });
  });

  it('reads their calls and results in a conversation, results right after the calls and the screenshot after them', () => {
    const { chat } = translateResponsesRequest({
      model: 'model-Test',
      tools,
      input: [
        { type: 'shell_call', id: 'sh_1', call_id: 'c1', status: 'completed', action: { commands: ['ls', 'false'], timeout_ms: 1000, max_output_length: null } },
        { type: 'local_shell_call', id: 'c2', call_id: 'c2', status: 'completed', action: { type: 'exec', command: ['pwd'], env: {} } },
        { type: 'apply_patch_call', call_id: 'c3', status: 'completed', operation: { type: 'update_file', path: 'a.txt', diff: '@@\n-a\n+b' } },
        { type: 'computer_call', call_id: 'c4', status: 'completed', pending_safety_checks: [], actions: [{ type: 'screenshot' }] },
        { type: 'shell_call_output', call_id: 'c1', max_output_length: null, output: [
          { stdout: 'a.txt', stderr: '', outcome: { type: 'exit', exit_code: 0 } },
          { stdout: '', stderr: 'slow', outcome: { type: 'timeout' } },
        ] },
        { type: 'local_shell_call_output', id: 'c2', output: '/home' },
        { type: 'computer_call_output', call_id: 'c4', output: { type: 'computer_screenshot', image_url: PNG, detail: 'original' } },
        { type: 'apply_patch_call_output', call_id: 'c3', status: 'failed', output: 'File not found' },
        { role: 'user', content: 'Go on' },
      ],
    });
    expect(chat.messages).toEqual([
      { role: 'assistant', content: null, tool_calls: [
        { id: 'c1', type: 'function', function: { name: 'shell', arguments: '{"commands":["ls","false"],"timeout_ms":1000}' } },
        { id: 'c2', type: 'function', function: { name: 'local_shell', arguments: '{"command":["pwd"],"env":{}}' } },
        { id: 'c3', type: 'function', function: { name: 'apply_patch', arguments: '{"type":"update_file","path":"a.txt","diff":"@@\\n-a\\n+b"}' } },
        { id: 'c4', type: 'function', function: { name: 'computer', arguments: '{"actions":[{"type":"screenshot"}]}' } },
      ] },
      { role: 'tool', tool_call_id: 'c1', content: 'a.txt\nExit code: 0\n\nstderr:\nslow\nThe command ran out of time.' },
      { role: 'tool', tool_call_id: 'c2', content: '/home' },
      { role: 'tool', tool_call_id: 'c4', content: '(image)' },
      { role: 'tool', tool_call_id: 'c3', content: '[tool error] File not found' },
      { role: 'user', content: [{ type: 'text', text: 'Image returned by tool call c4:' }, { type: 'image_url', image_url: { url: PNG } }] },
      { role: 'user', content: 'Go on' },
    ]);
  });

  it('puts only what the app sent in front of the model when a result lacks fields', () => {
    const result = (item: Record<string, unknown>) =>
      translateResponsesRequest({ model: 'm', input: [{ call_id: 'c', ...item }] }).chat.messages[0].content;
    expect(result({ type: 'shell_call_output', output: [{ stdout: 'a.txt', stderr: '' }] })).toBe('a.txt');
    expect(result({ type: 'shell_call_output', output: [] })).toContain('runs nothing');
    expect(result({ type: 'apply_patch_call_output' })).toBe('');
    expect(result({ type: 'apply_patch_call_output', status: 'failed' })).toBe('[tool error] failed');
    expect(result({ type: 'computer_call_output', output: 'The screen is locked' })).toBe('The screen is locked');
    expect(result({ type: 'computer_call_output' })).toBe('');
  });

  it('names a screenshot it cannot read and a result without a call id', () => {
    expect(failure({ model: 'm', input: [{ type: 'computer_call_output', call_id: 'c', output: { type: 'computer_screenshot', file_id: 'file_1' } }] }).code)
      .toBe('unsupported_input_content');
    expect(failure({ model: 'm', input: [{ type: 'shell_call_output', output: [] }] })).toMatchObject({ param: 'input[0].call_id' });
  });
});

describe('tools only OpenAI can run (#1980)', () => {
  it('names them to the app and to the model, and keeps the instructions the app sent', () => {
    const { chat, ignoredTools, echo } = translateResponsesRequest({
      model: 'model-Test', instructions: 'Be kind', input: 'x',
      tools: [weather, { type: 'web_search' }, { type: 'web_search' }, { type: 'mcp', server_label: 'github' }, { type: 'shell', environment: { type: 'container_auto' } }],
    });
    expect(ignoredTools).toEqual(['web_search', 'mcp (github)', 'shell (container_auto)']);
    expect(chat.tools).toHaveLength(1);
    expect(chat.messages[0].content).toMatch(/^Be kind\n\n.*web_search, mcp \(github\), shell \(container_auto\)/);
    expect(echo.instructions).toBe('Be kind');
  });

  it('refuses a request that demands one, because an answer without it would only pretend', () => {
    const demand = (tool_choice: unknown, tools: unknown[] = [weather, { type: 'web_search' }]) => ({ model: 'model-Test', input: 'x', tools, tool_choice });
    for (const body of [
      demand({ type: 'web_search_preview' }),
      demand('required', [{ type: 'web_search' }]),
      demand({ type: 'allowed_tools', mode: 'required', tools: [{ type: 'web_search' }] }, [{ type: 'web_search' }]),
      demand({ type: 'allowed_tools', mode: 'required', tools: [{ type: 'web_search' }] }),
    ]) {
      const error = failure(body);
      expect(error).toMatchObject({ code: 'unsupported_tool_type', param: 'tool_choice' });
      expect(error.message).toContain('web_search');
    }
    const allowed = [{ type: 'web_search' }, { type: 'function', name: 'get_weather' }];
    for (const choice of ['auto', 'required', { type: 'function', name: 'get_weather' },
      { type: 'allowed_tools', mode: 'required', tools: allowed }, { type: 'allowed_tools', mode: 'auto', tools: [{ type: 'web_search' }] }]) {
      expect(translateResponsesRequest(demand(choice)).ignoredTools).toEqual(['web_search']);
    }
  });
});
