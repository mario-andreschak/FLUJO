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
      stream: true, max_tokens: 32000, temperature: 0.2, top_p: 0.9, user: 'user_abc',
    });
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
