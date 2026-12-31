import { translateMessagesRequest } from '@/shared/anthropicMessages/requestToChat';
import { MessagesRequestError } from '@/shared/anthropicMessages/wire';

const pdf = Buffer.from('%PDF-1.4').toString('base64');

describe('translateMessagesRequest', () => {
  it('maps the system prompt, plain messages and sampling settings', () => {
    const translated = translateMessagesRequest({
      model: 'model-Test',
      system: [{ type: 'text', text: 'Be kind', cache_control: { type: 'ephemeral' } }, { type: 'text', text: 'Be brief' }],
      messages: [
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm', signature: 'x' }, { type: 'text', text: 'Hello' }] },
        { role: 'user', content: [{ type: 'text', text: 'How are you?' }] },
      ],
      max_tokens: 32000, temperature: 0.2, top_p: 0.9, stream: true,
      metadata: { user_id: 'user_abc' }, thinking: { type: 'enabled', budget_tokens: 1000 }, stop_sequences: ['END'],
    });
    expect(translated.chat).toEqual({
      model: 'model-Test',
      messages: [
        { role: 'system', content: 'Be kind\n\nBe brief' },
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello' },
        { role: 'user', content: 'How are you?' },
      ],
      stream: true, max_tokens: 32000, temperature: 0.2,
      requestedThinking: {
        kind: 'anthropic',
        thinking: { type: 'enabled', budget_tokens: 1000 },
        thinkingParam: 'thinking',
      },
    });
    expect(translated.stopSequences).toEqual(['END']);
    expect(translated.ignoredSettings).toEqual(['top_p', 'metadata']);
  });

  it('answers what Claude Code sends and names the settings that change nothing here', () => {
    const { chat, ignoredSettings } = translateMessagesRequest({
      model: 'model-Test', max_tokens: 32000, stream: true, messages: [{ role: 'user', content: 'Hi' }], tools: [{ name: 'Read', input_schema: {} }],
      metadata: { user_id: 'user_1' }, thinking: { type: 'adaptive' }, context_management: { edits: [] }, output_config: { effort: 'high' }, temperature: null,
      tool_choice: { type: 'auto', disable_parallel_tool_use: true },
    });
    expect(chat).toMatchObject({
      messages: [{ role: 'user', content: 'Hi' }],
      max_tokens: 32000,
      stream: true,
      requestedThinking: {
        kind: 'anthropic',
        thinking: { type: 'adaptive' },
        effort: 'high',
        thinkingParam: 'thinking',
        effortParam: 'output_config.effort',
      },
    });
    expect(ignoredSettings).toEqual(['metadata', 'context_management', 'tool_choice.disable_parallel_tool_use']);
  });

  it.each([
    ['max_tokens', 0], ['temperature', 'warm'], ['stream', 'yes'], ['stop_sequences', ['']],
  ])('refuses an unreadable %s by name', (param, value) => {
    expect(() => translateMessagesRequest({ model: 'model-Test', max_tokens: 100, messages: [{ role: 'user', content: 'Hi' }], [param]: value }))
      .toThrow(expect.objectContaining({ param }));
  });

  it('ignores unreadable thinking and output_config settings without failing requests that worked before', () => {
    expect(translateMessagesRequest({
      model: 'model-Test', max_tokens: 100, messages: [{ role: 'user', content: 'Hi' }],
      thinking: 'yes', output_config: 'json',
    })).toMatchObject({
      ignoredSettings: ['thinking', 'output_config'],
      chat: { messages: [{ role: 'user', content: 'Hi' }] },
    });

    const withEffortAndBadThinking = translateMessagesRequest({
      model: 'model-Test', max_tokens: 100, messages: [{ role: 'user', content: 'Hi' }],
      thinking: { type: 'enabled', budget_tokens: 0 }, output_config: { effort: 'high' },
    });
    expect(withEffortAndBadThinking.ignoredSettings).toEqual(['thinking']);
    expect(withEffortAndBadThinking.chat.requestedThinking).toEqual({
      kind: 'effort', effort: 'high', param: 'output_config.effort',
    });

    expect(translateMessagesRequest({
      model: 'model-Test', max_tokens: 100, messages: [{ role: 'user', content: 'Hi' }],
      thinking: { type: 'unknown' }, output_config: { effort: '', format: 'bad' },
    }).ignoredSettings).toEqual(['thinking', 'output_config.effort', 'output_config.format']);

    expect(translateMessagesRequest({
      model: 'model-Test', max_tokens: 100, messages: [{ role: 'user', content: 'Hi' }],
      output_config: { format: { type: 'json_schema' } },
    }).chat.requestedResponseFormat).toEqual({ type: 'json_object' });

    const plainText = translateMessagesRequest({
      model: 'model-Test', max_tokens: 100, messages: [{ role: 'user', content: 'Hi' }],
      output_config: { format: { type: 'text' } },
    });
    expect(plainText.ignoredSettings).toEqual([]);
    expect(plainText.chat.requestedResponseFormat).toBeUndefined();
  });

  it('tells a model which tool it must call, forwards format and thinking only to direct models, and leaves an agent untouched', () => {
    const asked = (model: string) => translateMessagesRequest({
      model, max_tokens: 100, messages: [{ role: 'user', content: 'Hi' }], tools: [{ name: 'Read', input_schema: {} }],
      thinking: { type: 'adaptive' },
      tool_choice: { type: 'tool', name: 'Read' },
      output_config: { effort: 'high', format: { type: 'json_schema', schema: { type: 'object' } } },
    });
    expect(asked('model-Test')).toMatchObject({
      ignoredSettings: [],
      chat: {
        messages: [
          { role: 'system', content: expect.stringContaining('tool Read') },
          { role: 'user', content: 'Hi' },
        ],
        requestedResponseFormat: {
          type: 'json_schema',
          json_schema: { name: 'response', schema: { type: 'object' } },
        },
        requestedThinking: {
          kind: 'anthropic',
          thinking: { type: 'adaptive' },
          effort: 'high',
          thinkingParam: 'thinking',
          effortParam: 'output_config.effort',
        },
      },
    });
    const agent = asked('flow-Test');
    expect(agent).toMatchObject({
      ignoredSettings: ['thinking', 'output_config.effort', 'output_config.format', 'tool_choice'],
      chat: { messages: [{ role: 'user', content: 'Hi' }] },
    });
    expect(agent.chat.requestedResponseFormat).toBeUndefined();
    expect(agent.chat.requestedThinking).toBeUndefined();
  });

  it('keeps system messages sent inside the conversation in place', () => {
    const translated = translateMessagesRequest({
      model: 'model-Test',
      system: 'Base rules',
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'Read a.txt' }] },
        { role: 'system', content: [{ type: 'text', text: '# Environment' }, { type: 'text', text: 'cwd: /tmp' }] },
        { role: 'system', content: [] },
      ],
    });
    expect(translated.chat.messages).toEqual([
      { role: 'system', content: 'Base rules' },
      { role: 'user', content: 'Read a.txt' },
      { role: 'system', content: '# Environment\n\ncwd: /tmp' },
    ]);
  });

  it('refuses a message role it does not know', () => {
    expect(() => translateMessagesRequest({ model: 'model-Test', messages: [{ role: 'developer', content: 'x' }] }))
      .toThrow('messages[0].role: must be user, assistant or system.');
  });

  it('turns tool_use and tool_result blocks into chat tool calls and tool messages', () => {
    const translated = translateMessagesRequest({
      model: 'model-Test',
      tools: [
        { name: 'Read', description: 'Read a file', input_schema: { type: 'object', properties: { path: { type: 'string' } } } },
        { type: 'web_search_20250305', name: 'web_search' },
        { type: 'custom', name: 'mcp__server__tool', input_schema: { type: 'object' } },
      ],
      messages: [
        { role: 'user', content: 'Read a.txt' },
        { role: 'assistant', content: [
          { type: 'text', text: 'Reading.' },
          { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { path: 'a.txt' } },
        ] },
        { role: 'user', content: [
          { type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'file body' }] },
          { type: 'text', text: 'Now summarise it.' },
        ] },
      ],
    });
    expect(translated.chat.tools).toEqual([
      { type: 'function', function: { name: 'Read', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } } },
      { type: 'function', function: { name: 'mcp__server__tool', parameters: { type: 'object' } } },
    ]);
    expect(translated.ignoredTools).toEqual(['web_search_20250305']);
    expect(translated.chat.messages).toEqual([
      { role: 'system', content: expect.stringContaining('web_search_20250305') },
      { role: 'user', content: 'Read a.txt' },
      { role: 'assistant', content: 'Reading.', tool_calls: [{ id: 'toolu_1', type: 'function', function: { name: 'Read', arguments: '{"path":"a.txt"}' } }] },
      { role: 'tool', tool_call_id: 'toolu_1', content: 'file body' },
      { role: 'user', content: 'Now summarise it.' },
    ]);
  });

  it('marks failed tool results and moves tool images into a follow-up user message', () => {
    const translated = translateMessagesRequest({
      model: 'model-Test',
      messages: [
        { role: 'user', content: 'Go' },
        { role: 'assistant', content: [
          { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} },
          { type: 'tool_use', id: 'toolu_2', name: 'Screenshot', input: {} },
        ] },
        { role: 'user', content: [
          { type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, content: 'command not found' },
          { type: 'tool_result', tool_use_id: 'toolu_2', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }] },
        ] },
      ],
    });
    expect(translated.chat.messages.slice(2)).toEqual([
      { role: 'tool', tool_call_id: 'toolu_1', content: '[tool error] command not found' },
      { role: 'tool', tool_call_id: 'toolu_2', content: '(image)' },
      { role: 'user', content: [
        { type: 'text', text: 'Content returned by tool call toolu_2:' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
      ] },
    ]);
  });

  it('carries images and documents as chat content parts', () => {
    const translated = translateMessagesRequest({
      model: 'flow-Helper',
      messages: [{ role: 'user', content: [
        { type: 'text', text: 'Look' },
        { type: 'image', source: { type: 'url', url: 'https://example.com/a.png' } },
        { type: 'document', title: 'spec.pdf', source: { type: 'base64', media_type: 'application/pdf', data: pdf } },
        { type: 'document', source: { type: 'text', media_type: 'text/plain', data: 'plain notes' } },
      ] }],
    });
    expect(translated.chat.messages).toEqual([{ role: 'user', content: [
      { type: 'text', text: 'Look\n\nplain notes' },
      { type: 'image_url', image_url: { url: 'https://example.com/a.png' } },
      { type: 'file', file: { file_data: `data:application/pdf;base64,${pdf}`, filename: 'spec.pdf' } },
    ] }]);
  });

  it('drops every tool when tool_choice is none', () => {
    const translated = translateMessagesRequest({
      model: 'model-Test', tool_choice: { type: 'none' },
      tools: [{ name: 'Read', input_schema: { type: 'object' } }],
      messages: [{ role: 'user', content: 'Hi' }],
    });
    expect(translated.chat.tools).toBeUndefined();
  });

  it('refuses requests it cannot represent with a clear message', () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ messages: [{ role: 'user', content: 'x' }] }, 'model'],
      [{ model: 'model-Test' }, 'messages'],
      [{ model: 'model-Test', messages: [{ role: 'system', content: 'x' }] }, 'messages'],
      [{ model: 'model-Test', messages: [] }, 'messages'],
      [{ model: 'model-Test', messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'file', file_id: 'f' } }] }] }, 'messages[0].content[0]'],
      [{ model: 'model-Test', messages: [{ role: 'user', content: [{ type: 'document', source: { type: 'base64', media_type: 'text/plain', data: '%%%' } }] }] },
        'messages[0].content[0].source.data'],
    ];
    for (const [body, param] of cases) {
      let caught: unknown;
      try { translateMessagesRequest(body); } catch (error) { caught = error; }
      expect(caught).toBeInstanceOf(MessagesRequestError);
      expect((caught as MessagesRequestError).param).toBe(param);
    }
  });
});

describe('tools Anthropic defines and the app runs (#1980)', () => {
  const PNG = 'iVBORw0KGgo=';
  const translate = (tools: unknown[], messages: unknown[] = [{ role: 'user', content: 'Hi' }], extra = {}) =>
    translateMessagesRequest({ model: 'model-Test', messages, tools, ...extra });
  const offered = (...tools: unknown[]) => translate(tools).chat.tools?.map(tool => tool.function) ?? [];
  const properties = (parameters: Record<string, unknown> | undefined) => Object.keys(parameters?.properties as object);
  const commands = (parameters: Record<string, unknown> | undefined) => (parameters?.properties as { command: { enum: string[] } }).command.enum;

  it('offers bash, the text editor and memory with the shapes Anthropic documents, whatever their date', () => {
    const [bash, oldEditor, editor, memory] = offered(
      { type: 'bash_20990101', name: 'bash' },
      { type: 'text_editor_20250124', name: 'str_replace_editor' },
      { type: 'text_editor_20250728', name: 'str_replace_based_edit_tool', max_characters: 9000 },
      { type: 'memory_20250818', name: 'memory' },
    );
    expect([bash.name, properties(bash.parameters)]).toEqual(['bash', ['command', 'restart']]);
    expect([oldEditor.name, commands(oldEditor.parameters)]).toEqual(['str_replace_editor', ['view', 'create', 'str_replace', 'insert', 'undo_edit']]);
    expect([editor.name, commands(editor.parameters)]).toEqual(['str_replace_based_edit_tool', ['view', 'create', 'str_replace', 'insert']]);
    expect(properties(editor.parameters)).toEqual(['command', 'path', 'view_range', 'file_text', 'old_str', 'new_str', 'insert_line', 'insert_text']);
    expect(editor.description).toContain('9000');
    expect(commands(memory.parameters)).toEqual(['view', 'create', 'str_replace', 'insert', 'delete', 'rename']);
    expect(properties(memory.parameters)).toEqual(expect.arrayContaining(['path', 'old_path', 'new_path']));
    expect(memory.description).toContain('/memories');
    expect(translate([{ type: 'bash_20250124', name: 'bash' }]).chat.messages).toEqual([{ role: 'user', content: 'Hi' }]);
  });

  it('offers the older computer tool as one tool with the actions of its version', () => {
    const screen = { name: 'computer', display_width_px: 1024, display_height_px: 768 };
    const actions = (tool: Record<string, unknown>) => (offered({ ...screen, ...tool })[0].parameters?.properties as { action: { enum: string[] } }).action.enum;
    expect(actions({ type: 'computer_20241022' })).not.toContain('scroll');
    expect(actions({ type: 'computer_20250124' })).toEqual(expect.arrayContaining(['scroll', 'hold_key', 'wait', 'triple_click']));
    expect(actions({ type: 'computer_20251124' })).not.toContain('zoom');
    expect(actions({ type: 'computer_20251124', enable_zoom: true })).toContain('zoom');
    expect(offered({ ...screen, type: 'computer_20250124' })[0].description).toContain('1024 x 768');
  });

  it('offers every enabled tool of a toolset, next to a tool of the app with the same name', () => {
    const { chat, bindings } = translate([
      { name: 'screenshot', input_schema: { type: 'object' } },
      { type: 'computer_toolset_20260801', configs: { zoom: { enabled: false }, wait: {} } },
      { type: 'browser_toolset_20260801', configs: { javascript_exec: { enabled: true } } },
    ]);
    const names = chat.tools?.map(tool => tool.function.name) ?? [];
    expect(names.filter(name => name.startsWith('computer__'))).toHaveLength(16);
    expect(names.filter(name => name.startsWith('browser__'))).toHaveLength(28);
    expect(names).toEqual(expect.arrayContaining(['screenshot', 'computer__screenshot', 'computer__wait', 'browser__screenshot', 'browser__javascript_exec']));
    expect(names).not.toEqual(expect.arrayContaining(['computer__zoom']));
    expect(names).not.toEqual(expect.arrayContaining(['browser__file_upload']));
    expect(new Set(names).size).toBe(names.length);
    expect(bindings.resolve('browser__left_click')).toEqual({ kind: 'function', name: 'left_click', namespace: 'browser' });
  });

  it('offers the known tools of a newer toolset and names the ones it does not know, unless they are switched off', () => {
    const newer = (configs: unknown, extra = {}) => translate([{ type: 'browser_toolset_20270101', configs }], undefined, extra);
    const { chat, ignoredTools } = newer({ teleport: { enabled: true }, levitate: {}, vanish: { enabled: false }, sleep: null, zoom: { enabled: false } });
    expect(ignoredTools).toEqual(['browser_toolset_20270101 (teleport)', 'browser_toolset_20270101 (levitate)']);
    expect(chat.messages[0].content).toContain('browser_toolset_20270101 (teleport)');
    expect(chat.tools).toHaveLength(26);
    const withoutUnknown = newer({ teleport: { enabled: false }, sleep: null });
    expect(withoutUnknown.ignoredTools).toEqual([]);
    expect(withoutUnknown.chat.messages).toEqual([{ role: 'user', content: 'Hi' }]);
    expect(() => newer({ teleport: {} }, { tool_choice: { type: 'tool', name: 'teleport' } })).toThrow(/teleport/);
  });

  it('reads the calls and results of a toolset, with the tabs and downloads the app reports', () => {
    const { chat } = translate([{ type: 'browser_toolset_20260801' }], [
      { role: 'user', content: 'Open the prices' },
      { role: 'assistant', content: [
        { type: 'tool_use', id: 't1', name: 'left_click', toolset_name: 'browser', input: { target: { type: 'ref', ref: 'ref_5' } } },
        { type: 'tool_use', id: 't2', name: 'screenshot', toolset_name: 'browser', input: {} },
      ] },
      { role: 'user', content: [
        { type: 'tool_result', tool_use_id: 't1', toolset_name: 'browser', content: [
          { type: 'text', text: 'Clicked.' },
          { type: 'browser_state', tabs: [{ tab_id: 'tab-1', title: 'Docs "new"', url: 'https://example.com/docs' }, { tab_id: 'tab-2', title: 'Prices', url: 'https://example.com/p', active: true }],
            state_changes: [{ type: 'tab_opened', tab_id: 'tab-2' }, { type: 'download_completed', download_id: 'dl-1', url: 'https://example.com/p.csv', path: '/tmp/p.csv' }] },
        ] },
        { type: 'tool_result', tool_use_id: 't2', toolset_name: 'browser', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }] },
      ] },
    ]);
    expect(chat.messages[1]).toMatchObject({ tool_calls: [{ id: 't1', function: { name: 'browser__left_click' } }, { id: 't2', function: { name: 'browser__screenshot' } }] });
    const text = chat.messages[2].content as string;
    expect(text).toContain('Clicked.');
    expect(text).toContain('- tab_id "tab-1": "Docs \\"new\\"" "https://example.com/docs"\n');
    expect(text).toContain('- tab_id "tab-2": "Prices" "https://example.com/p" (active)');
    expect(text).toContain('New tab: {"tab_id":"tab-2"}');
    expect(text).toContain('Download completed: {"download_id":"dl-1","url":"https://example.com/p.csv","path":"/tmp/p.csv"}');
    expect(chat.messages.slice(3)).toEqual([
      { role: 'tool', tool_call_id: 't2', content: '(image)' },
      { role: 'user', content: [{ type: 'text', text: 'Content returned by tool call t2:' }, { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG}` } }] },
    ]);
  });

  it('tells the model which tool a client made usable, and names blocks it does not know to the app', () => {
    const { chat, ignoredBlocks } = translateMessagesRequest({
      model: 'model-Test',
      tools: [{ name: 'mcp__notes__read', input_schema: { type: 'object' } }],
      messages: [
        { role: 'user', content: [{ type: 'tool_reference', tool_name: 'mcp__notes__read' }, { type: 'hologram', data: 'x' }] },
        { role: 'assistant', content: [
          { type: 'thinking', thinking: 'hmm', signature: 'x' }, { type: 'server_tool_use', id: 's1', name: 'web_search', input: {} },
          { type: 'tool_use', id: 't1', name: 'ToolSearch', input: { query: 'write' } },
        ] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [
          { type: 'tool_reference', tool_name: 'mcp__notes__write' }, { type: 'text', text: 'One found.' }, { type: 'smell' }, { type: 'hologram' }, {},
        ] }] },
      ],
    });
    expect(chat.messages).toEqual([
      { role: 'user', content: 'You can use the tool "mcp__notes__read" now.' },
      { role: 'assistant', content: null, tool_calls: [{ id: 't1', type: 'function', function: { name: 'ToolSearch', arguments: '{"query":"write"}' } }] },
      { role: 'tool', tool_call_id: 't1', content: 'You can use the tool "mcp__notes__write" now.\n\nOne found.' },
    ]);
    expect(ignoredBlocks).toEqual(['hologram', 'server_tool_use', 'smell', 'unknown']);
    expect(translateMessagesRequest({ model: 'model-Test', messages: [{ role: 'user', content: 'Hi' }] }).ignoredBlocks).toEqual([]);
  });

  it('names the tools it leaves out to the app and to the model', () => {
    const { chat, ignoredTools } = translate([
      { type: 'bash_20250124', name: 'bash' }, { type: 'web_search_20250305', name: 'web_search' }, { type: 'mcp_toolset', mcp_server_name: 'git hub' },
      { type: 'wait_20261101', name: 'wait' }, { type: 'teleport_\u{1F680}\n', name: 'teleport' },
    ], undefined, { system: 'Be kind' });
    expect(ignoredTools).toEqual(['web_search_20250305', 'mcp_toolset (git_hub)', 'wait_20261101', 'teleport____']);
    expect(chat.tools).toHaveLength(1);
    expect(chat.messages[0].content).toMatch(/^Be kind\n\n.*web_search_20250305, mcp_toolset \(git_hub\)/);
  });

  it('refuses a request that demands a tool it leaves out, because an answer without it would only pretend', () => {
    const search = { type: 'web_search_20250305', name: 'web_search' };
    const bash = { type: 'bash_20250124', name: 'bash' };
    expect(() => translate([bash, search], undefined, { tool_choice: { type: 'tool', name: 'web_search' } })).toThrow(/^tool_choice: .*web_search_20250305/);
    expect(() => translate([search], undefined, { tool_choice: { type: 'any' } })).toThrow(MessagesRequestError);
    for (const tool_choice of [{ type: 'auto' }, { type: 'any' }, { type: 'tool', name: 'bash' }]) {
      expect(translate([bash, search], undefined, { tool_choice }).chat.tools).toHaveLength(1);
    }
  });
});
