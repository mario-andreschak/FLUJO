import { createHash } from 'node:crypto';

/** Serve a stored model turn the way the chunked model-turn route does. */
export function modelTurnArchiveResponse(value: unknown): Response {
  const bytes = Buffer.from(JSON.stringify(value));
  let wire = '';
  for (let offset = 0; offset < bytes.length; offset += 65536) {
    wire += JSON.stringify({ kind: 'chunk', data: bytes.subarray(offset, offset + 65536).toString('base64') }) + '\n';
  }
  wire += JSON.stringify({ kind: 'end', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }) + '\n';
  return new Response(wire, { headers: { 'X-Flujo-Model-Turn-Format': 'json-chunks-v1' } });
}

export const claudeUserText = 'Please read "C:\\Users\\me\\notes.txt"\nand reply with {"ok": true}';
export const claudeToolArguments = JSON.stringify({ path: 'C:\\Users\\me\\notes.txt' });
export const claudeToolText = JSON.stringify({ path: 'C:\\Users\\me\\notes.txt', text: 'line "one"\nline two' }, null, 2);
export const claudeToolContent = JSON.stringify({ content: [{ type: 'text', text: claudeToolText }] });
export const claudeReplyText = 'Read "notes.txt" from C:\\Users\\me';
export const claudeSystemText = 'You are "careful" with C:\\paths';

/** The provider-neutral wire FLUJO archives for a Claude (Anthropic API) turn. */
export const claudeModelTurn = {
  version: 2,
  entry: {
    id: 'dispatch-claude',
    conversationId: 'conversation-claude',
    node: { nodeId: 'process', nodeName: 'Claude' },
    modelId: 'claude',
    modelName: 'Claude',
    adapter: 'anthropic',
    operation: 'messages.create(stream)',
    timestamp: 1,
    outcome: 'completed',
    attempt: 1,
    canonicalMessageCount: 0,
    wireMessageCount: 5,
    mediaCount: 1,
    archiveVersion: 2,
  },
  canonicalMessages: [],
  genericWire: [
    { role: 'system', content: claudeSystemText },
    { role: 'user', content: claudeUserText },
    {
      role: 'assistant',
      content: '',
      tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: claudeToolArguments } }],
    },
    { role: 'tool', tool_call_id: 'call_1', content: claudeToolContent },
    {
      role: 'assistant',
      content: [
        { type: 'text', text: claudeReplyText },
        {
          type: 'image_url',
          image_url: {
            url: { __flujoArchivedMedia: { id: 'media-1', mimeType: 'image/png', byteLength: 3, sha256: 'x', encoding: 'data-url' } },
          },
        },
      ],
    },
  ],
  sdkRequest: { model: 'claude', messages: [] },
  media: [],
};
