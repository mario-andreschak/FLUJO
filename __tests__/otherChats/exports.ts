const message = (id: string, role: string, parts: unknown[], more: object = {}) => ({
  id, author: { role }, create_time: 1_700_000_000, content: { content_type: 'text', parts }, metadata: {}, recipient: 'all', ...more,
});

/** One chat of an export of ChatGPT, written by hand from what is published about the format. */
export const ofChatGpt = () => ({
  conversation_id: 'gpt-1', title: 'A page for the shop', create_time: 1_700_000_000, update_time: 1_700_000_100, current_node: 'g',
  mapping: {
    root: { id: 'root', message: null, parent: null, children: ['s'] },
    s: { id: 's', parent: 'root', message: message('s', 'system', [''], { metadata: { is_visually_hidden_from_conversation: true } }) },
    a: { id: 'a', parent: 's', message: message('a', 'user', [{ content_type: 'image_asset_pointer', asset_pointer: 'file-service://file-abc123' }, 'Look at this'],
      { metadata: { attachments: [{ id: 'file-abc123', name: 'photo.png', mime_type: 'image/png' }] } }) },
    wrong: { id: 'wrong', parent: 'a', message: message('wrong', 'assistant', ['An answer the person asked for again']) },
    b: { id: 'b', parent: 'a', message: message('b', 'assistant', [], { recipient: 'python', content: { content_type: 'code', text: '6 * 7' } }) },
    c: { id: 'c', parent: 'b', message: message('c', 'tool', [], { content: { content_type: 'execution_output', text: '42' } }) },
    d: { id: 'd', parent: 'c', message: message('d', 'assistant', [], { content: { content_type: 'thoughts', thoughts: [] } }) },
    e: { id: 'e', parent: 'd', message: message('e', 'assistant', ['It is a shop.'], { metadata: { model_slug: 'gpt-5' } }) },
    g: { id: 'g', parent: 'e', message: message('g', 'user', ['Thanks'], { metadata: { attachments: [{ id: 'file-gone', name: 'plan.pdf' }] } }) },
  },
});

/** One chat of an export of Claude, written by hand from what is published about the format. */
export const ofClaude = () => ({
  uuid: 'claude-1', name: 'Tea', created_at: '2025-06-01T10:00:00.000Z', updated_at: '2025-06-01T10:05:00.000Z',
  chat_messages: [
    {
      uuid: 'm1', sender: 'human', text: 'What is in it?', created_at: '2025-06-01T10:00:00.000Z', content: [{ type: 'text', text: 'What is in it?' }],
      attachments: [{ file_name: 'list.txt', extracted_content: 'green tea' }], files: [{ file_name: 'cup.png' }, { file_name: 'list.txt' }],
    },
    {
      uuid: 'm2', sender: 'assistant', text: '', created_at: '2025-06-01T10:05:00.000Z', attachments: [], files: [],
      content: [
        { type: 'thinking', thinking: 'Hm' }, { type: 'text', text: 'I look.' }, { type: 'tool_use', name: 'search', input: { query: 'tea' } },
        { type: 'tool_result', name: 'search', content: [{ type: 'text', text: 'green tea' }] }, { type: 'text', text: 'Green tea.' },
      ],
    },
  ],
});
