import OpenAI from 'openai';
import { toAnthropicMessages, toAnthropicTools } from '@/backend/services/model/adapters/anthropicAdapter';
import { toGeminiContents } from '@/backend/services/model/adapters/geminiAdapter';
import type { FlujoFunctionToolCall } from '@/shared/types/openai';
import {
  buildUserMessage,
  isMalformedClaudeToolCallProse,
} from '@/backend/services/model/adapters/claudeSubscriptionAdapter';

// A single shared logger mock so tests can assert `log.warn` was emitted when a
// remote image fetch fails. The factory builds the object internally (no outer
// reference) to avoid a TDZ crash from jest.mock hoisting; createLogger always
// returns the same singleton, which we then grab for our assertions.
jest.mock('@/utils/logger', () => {
  const log = { verbose: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { createLogger: () => log };
});
const mockLog = (jest.requireMock('@/utils/logger') as { createLogger: () => Record<string, jest.Mock> }).createLogger();

// A 1x1 PNG as a base64 data URL — the shape a pasted screenshot arrives in.
const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

// A user turn carrying both text and an image, in OpenAI multipart form.
const MULTIMODAL_CONVERSATION: OpenAI.ChatCompletionMessageParam[] = [
  { role: 'system', content: 'You are helpful.' },
  {
    role: 'user',
    content: [
      { type: 'text', text: 'What is in this image?' },
      { type: 'image_url', image_url: { url: PNG_DATA_URL } },
    ],
  },
];

const OTHER_MEDIA_CONVERSATION = [{
  role: 'user',
  content: [
    { type: 'text', text: 'Inspect these attachments.' },
    { type: 'input_audio', input_audio: { data: 'AUDIO', format: 'wav' } },
    {
      type: 'video_url',
      video_url: { url: 'data:video/mp4;base64,VIDEO', mime_type: 'video/mp4' },
    },
    {
      type: 'file',
      file: {
        file_data: 'data:application/pdf;base64,PDF',
        filename: 'brief.pdf',
        mime_type: 'application/pdf',
      },
    },
  ],
}] as unknown as OpenAI.ChatCompletionMessageParam[];

// A representative tool-using conversation in OpenAI wire format:
// system + user, an assistant turn with a tool_call, then the tool result.
const CONVERSATION: OpenAI.ChatCompletionMessageParam[] = [
  { role: 'system', content: 'You are helpful.' },
  { role: 'user', content: 'Weather in Berlin?' },
  {
    role: 'assistant',
    content: 'Let me check.',
    tool_calls: [
      {
        id: 'call_1',
        type: 'function',
        function: { name: 'mcp_get_weather_abc', arguments: '{"city":"Berlin"}' },
        providerMetadata: { gemini: { thoughtSignature: 'opaque-signature' } },
      } as FlujoFunctionToolCall,
    ],
  },
  { role: 'tool', tool_call_id: 'call_1', content: '{"tempC":18}' },
];

const TOOLS: OpenAI.ChatCompletionFunctionTool[] = [
  {
    type: 'function',
    function: {
      name: 'mcp_get_weather_abc',
      description: 'Get weather',
      parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
    },
  },
];

describe('anthropic translation', () => {
  it('hoists system, maps tool_calls to tool_use, and tool results to tool_result', () => {
    const { system, messages } = toAnthropicMessages(CONVERSATION);
    expect(system).toBe('You are helpful.');

    // user, assistant(text+tool_use), user(tool_result)
    expect(messages.map(m => m.role)).toEqual(['user', 'assistant', 'user']);

    const assistant = messages[1];
    const blocks = assistant.content as Array<{ type: string; id?: string; name?: string }>;
    expect(blocks.some(b => b.type === 'text')).toBe(true);
    const toolUse = blocks.find(b => b.type === 'tool_use');
    expect(toolUse).toMatchObject({ id: 'call_1', name: 'mcp_get_weather_abc' });

    const toolResult = messages[2].content as Array<{ type: string; tool_use_id?: string }>;
    expect(toolResult[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'call_1' });
  });

  it('keeps every tool_result right after its tool_use when image turns sit between the tool results', () => {
    const ids = ['toolu_a', 'toolu_b', 'toolu_c'];
    const image = (id: string): OpenAI.ChatCompletionMessageParam => ({
      role: 'user',
      content: [{ type: 'text', text: `Image returned by tool call ${id}:` }, { type: 'image_url', image_url: { url: PNG_DATA_URL } }],
    });
    const { messages } = toAnthropicMessages([
      { role: 'user', content: 'Look at these' },
      {
        role: 'assistant',
        content: null,
        tool_calls: ids.map(id => ({ id, type: 'function' as const, function: { name: 'view_image', arguments: '{}' } })),
      },
      ...ids.flatMap(id => [{ role: 'tool' as const, tool_call_id: id, content: '(image)' }, image(id)]),
    ]);

    expect(messages.map(m => m.role)).toEqual(['user', 'assistant', 'user', 'user', 'user', 'user']);
    expect(messages[2].content).toEqual(ids.map(id => ({ type: 'tool_result', tool_use_id: id, content: '(image)' })));
    for (const [index, id] of ids.entries()) {
      expect((messages[3 + index].content as Array<{ type: string; text?: string }>)[0]).toEqual({ type: 'text', text: `Image returned by tool call ${id}:` });
    }
  });

  it('leaves a tool result for an unknown call in its own turn', () => {
    const { messages } = toAnthropicMessages([
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'toolu_a', type: 'function', function: { name: 'run', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'toolu_a', content: 'ok' },
      { role: 'user', content: 'Next' },
      { role: 'tool', tool_call_id: 'toolu_other', content: 'late' },
    ]);

    expect(messages.map(m => m.role)).toEqual(['user', 'assistant', 'user', 'user', 'user']);
    expect(messages[2].content).toEqual([{ type: 'tool_result', tool_use_id: 'toolu_a', content: 'ok' }]);
    expect(messages[4].content).toEqual([{ type: 'tool_result', tool_use_id: 'toolu_other', content: 'late' }]);
  });

  it('maps a multipart user turn to text + base64 image blocks', () => {
    const { messages } = toAnthropicMessages(MULTIMODAL_CONVERSATION);
    expect(messages).toHaveLength(1);
    const blocks = messages[0].content as Array<{ type: string; text?: string; source?: any }>;
    expect(blocks[0]).toMatchObject({ type: 'text', text: 'What is in this image?' });
    expect(blocks[1]).toMatchObject({
      type: 'image',
      source: { type: 'base64', media_type: 'image/png' },
    });
    // The base64 payload is forwarded without the data-URL prefix.
    expect((blocks[1].source as any).data).toBe(PNG_DATA_URL.split(',')[1]);
  });

  it('converts tools to Anthropic input_schema shape', () => {
    const tools = toAnthropicTools(TOOLS)!;
    expect(tools).toHaveLength(1);
    expect(tools[0]).toMatchObject({ name: 'mcp_get_weather_abc', description: 'Get weather' });
    expect(tools[0].input_schema).toMatchObject({ type: 'object' });
  });

  it('maps PDF attachments to document blocks and labels unsupported audio/video', () => {
    const { messages } = toAnthropicMessages(OTHER_MEDIA_CONVERSATION);
    const blocks = messages[0].content as any[];
    expect(blocks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'document',
        source: expect.objectContaining({
          type: 'base64',
          media_type: 'application/pdf',
          data: 'PDF',
        }),
      }),
      expect.objectContaining({ type: 'text', text: '[Unsupported audio attachment]' }),
      expect.objectContaining({ type: 'text', text: '[Unsupported video attachment]' }),
    ]));
  });

  it('skips empty stopped turns and leading assistant turns so Anthropic never receives empty content', () => {
    const { messages } = toAnthropicMessages([
      { role: 'assistant', content: '' },
      { role: 'user', content: 'First real question' },
      { role: 'assistant', content: '' },
      { role: 'user', content: '' },
      { role: 'user', content: 'Follow-up after stop' },
    ]);
    expect(messages).toEqual([
      { role: 'user', content: 'First real question' },
      { role: 'user', content: 'Follow-up after stop' },
    ]);
  });
});

describe('gemini translation', () => {
  it('hoists system, uses model role, and maps tool_calls/results to function parts', async () => {
    const { systemInstruction, contents } = await toGeminiContents(CONVERSATION);
    expect(systemInstruction).toBe('You are helpful.');
    expect(contents.map(c => c.role)).toEqual(['user', 'model', 'user']);

    const modelParts = contents[1].parts!;
    const fnCall = modelParts.find(p => 'functionCall' in p) as {
      functionCall?: { name?: string; args?: unknown };
      thoughtSignature?: string;
    };
    expect(fnCall.functionCall?.name).toBe('mcp_get_weather_abc');
    expect(fnCall.functionCall?.args).toEqual({ city: 'Berlin' });
    expect(fnCall.thoughtSignature).toBe('opaque-signature');

    // Gemini keys the response by function NAME (resolved from the prior call id).
    const fnResponseParts = contents[2].parts!;
    const fnResp = fnResponseParts.find(p => 'functionResponse' in p) as {
      functionResponse?: { name?: string; response?: unknown };
    };
    expect(fnResp.functionResponse?.name).toBe('mcp_get_weather_abc');
    expect(fnResp.functionResponse?.response).toEqual({ tempC: 18 });
  });

  it('keeps distinct signatures attached across multiple tool-use turns', async () => {
    const signedConversation: OpenAI.ChatCompletionMessageParam[] = [
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_a',
            type: 'function',
            function: { name: 'first_tool', arguments: '{"value":1}' },
            providerMetadata: { gemini: { thoughtSignature: 'sig-a' } },
          } as FlujoFunctionToolCall,
          {
            id: 'call_b',
            type: 'function',
            function: { name: 'second_tool', arguments: '{"value":2}' },
            providerMetadata: { gemini: { thoughtSignature: 'sig-b' } },
          } as FlujoFunctionToolCall,
        ],
      },
      { role: 'tool', tool_call_id: 'call_a', content: '{"ok":true}' },
      { role: 'tool', tool_call_id: 'call_b', content: '{"ok":true}' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{
          id: 'call_c',
          type: 'function',
          function: { name: 'third_tool', arguments: '{}' },
          providerMetadata: { gemini: { thoughtSignature: 'sig-c' } },
        } as FlujoFunctionToolCall],
      },
    ];

    const { contents } = await toGeminiContents(signedConversation);
    expect(contents.map(content => content.role)).toEqual(['model', 'user', 'model']);
    expect(contents[0].parts).toEqual([
      {
        functionCall: { name: 'first_tool', args: { value: 1 } },
        thoughtSignature: 'sig-a',
      },
      {
        functionCall: { name: 'second_tool', args: { value: 2 } },
        thoughtSignature: 'sig-b',
      },
    ]);
    expect(contents[2].parts).toEqual([{
      functionCall: { name: 'third_tool', args: {} },
      thoughtSignature: 'sig-c',
    }]);
  });

  it('keeps legacy unsigned tool calls unsigned', async () => {
    const { contents } = await toGeminiContents([{
      role: 'assistant',
      content: null,
      tool_calls: [{
        id: 'legacy_call',
        type: 'function',
        function: { name: 'legacy_tool', arguments: '{}' },
      }],
    }]);

    expect(contents[0].parts).toEqual([{
      functionCall: { name: 'legacy_tool', args: {} },
    }]);
  });

  it('maps a multipart user turn to a text part + inlineData image part', async () => {
    const { contents } = await toGeminiContents(MULTIMODAL_CONVERSATION);
    expect(contents).toHaveLength(1);
    const parts = contents[0].parts!;
    expect(parts[0]).toMatchObject({ text: 'What is in this image?' });
    expect((parts[1] as any).inlineData).toMatchObject({
      mimeType: 'image/png',
      data: PNG_DATA_URL.split(',')[1],
    });
  });

  it('maps audio, video, and file attachments to Gemini inlineData parts', async () => {
    const { contents } = await toGeminiContents(OTHER_MEDIA_CONVERSATION);
    expect(contents[0].parts).toEqual(expect.arrayContaining([
      { inlineData: { mimeType: 'audio/wav', data: 'AUDIO' } },
      { inlineData: { mimeType: 'video/mp4', data: 'VIDEO' } },
      { inlineData: { mimeType: 'application/pdf', data: 'PDF' } },
    ]));
  });

  describe('remote (http/https) image URLs (issue #172)', () => {
    // A user turn carrying text plus a REMOTE image URL (not a data: URL).
    const REMOTE_IMAGE_CONVERSATION: OpenAI.ChatCompletionMessageParam[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Describe this' },
          { type: 'image_url', image_url: { url: 'https://example.com/cat.png' } },
        ],
      },
    ];

    // Build a minimal Response-like object for the mocked global fetch.
    function fakeResponse(opts: {
      ok?: boolean;
      status?: number;
      contentType?: string;
      body?: Buffer;
    }): Response {
      const { ok = true, status = 200, contentType = 'image/png', body = Buffer.from([1, 2, 3]) } = opts;
      return {
        ok,
        status,
        headers: {
          get: (k: string) => {
            const key = k.toLowerCase();
            if (key === 'content-type') return contentType;
            if (key === 'content-length') return String(body.length);
            return null;
          },
        },
        arrayBuffer: async () =>
          body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
      } as unknown as Response;
    }

    beforeEach(() => {
      mockLog.warn.mockClear();
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('fetches a remote image URL and inlines it as base64', async () => {
      const body = Buffer.from('hello-image-bytes');
      const spy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(fakeResponse({ contentType: 'image/png', body }));

      const { contents } = await toGeminiContents(REMOTE_IMAGE_CONVERSATION);

      expect(spy).toHaveBeenCalledWith(
        'https://example.com/cat.png',
        expect.objectContaining({ cache: 'no-store' })
      );
      const parts = contents[0].parts!;
      expect(parts[0]).toMatchObject({ text: 'Describe this' });
      expect((parts[1] as any).inlineData).toMatchObject({
        mimeType: 'image/png',
        data: body.toString('base64'),
      });
    });

    it('normalizes image/jpg content-type to image/jpeg', async () => {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(fakeResponse({ contentType: 'image/jpg', body: Buffer.from('jpg') }));
      const { contents } = await toGeminiContents(REMOTE_IMAGE_CONVERSATION);
      expect((contents[0].parts![1] as any).inlineData.mimeType).toBe('image/jpeg');
    });

    it('skips a remote image on fetch failure but keeps the text and warns', async () => {
      jest.spyOn(global, 'fetch').mockRejectedValue(new Error('network down'));

      const { contents } = await toGeminiContents(REMOTE_IMAGE_CONVERSATION);

      const parts = contents[0].parts!;
      expect(parts).toHaveLength(1);
      expect(parts[0]).toMatchObject({ text: 'Describe this' });
      expect(parts.some(p => 'inlineData' in p)).toBe(false);
      expect(mockLog.warn).toHaveBeenCalledTimes(1);
    });

    it('skips a non-image content-type response and warns', async () => {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(fakeResponse({ contentType: 'text/html', body: Buffer.from('<html>') }));

      const { contents } = await toGeminiContents(REMOTE_IMAGE_CONVERSATION);

      const parts = contents[0].parts!;
      expect(parts).toHaveLength(1);
      expect(parts.some(p => 'inlineData' in p)).toBe(false);
      expect(mockLog.warn).toHaveBeenCalledTimes(1);
    });

    it('skips an oversized image (Content-Length over the cap) and warns', async () => {
      const spy = jest.spyOn(global, 'fetch').mockResolvedValue({
        ok: true,
        status: 200,
        headers: {
          get: (k: string) => {
            const key = k.toLowerCase();
            if (key === 'content-type') return 'image/png';
            if (key === 'content-length') return String(11 * 1024 * 1024); // 11 MB > 10 MB cap
            return null;
          },
        },
        arrayBuffer: async () => new ArrayBuffer(0),
      } as unknown as Response);

      const { contents } = await toGeminiContents(REMOTE_IMAGE_CONVERSATION);

      expect(spy).toHaveBeenCalled();
      const parts = contents[0].parts!;
      expect(parts.some(p => 'inlineData' in p)).toBe(false);
      expect(mockLog.warn).toHaveBeenCalledTimes(1);
    });

    it('blocks a private/loopback host without fetching and warns', async () => {
      const spy = jest.spyOn(global, 'fetch');
      const convo: OpenAI.ChatCompletionMessageParam[] = [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'ssrf?' },
            { type: 'image_url', image_url: { url: 'http://169.254.169.254/latest/meta-data' } },
          ],
        },
      ];

      const { contents } = await toGeminiContents(convo);

      expect(spy).not.toHaveBeenCalled();
      expect(contents[0].parts!.some(p => 'inlineData' in p)).toBe(false);
      expect(mockLog.warn).toHaveBeenCalledTimes(1);
    });
  });
});

describe('claude subscription malformed tool-call prose quarantine (#298)', () => {
  const malformed =
    'Assistant [tool call] mcp__flujo__filesystem__read_file {"path":"secret"}\n' +
    "The model's tool call could not be parsed (retry also failed)";

  it('requires parse-failure wording plus invocation-like syntax', () => {
    expect(isMalformedClaudeToolCallProse(malformed)).toBe(true);
    expect(isMalformedClaudeToolCallProse(
      "The model's tool call could not be parsed (retry also failed): <invoke name=filesystem.read>",
    )).toBe(true);
    expect(isMalformedClaudeToolCallProse('We should discuss how [tool call] notation works.')).toBe(false);
    expect(isMalformedClaudeToolCallProse("The model's tool call could not be parsed after a network error.")).toBe(false);
  });

  it('omits malformed legacy assistant history without leaking invocation details', () => {
    const { content } = buildUserMessage([
      { role: 'user', content: 'first' },
      { role: 'assistant', content: malformed },
      { role: 'user', content: 'continue' },
    ]);

    expect(content).toBe('Human: first\n\nHuman: continue');
    expect(content).not.toContain('mcp__flujo__');
    expect(content).not.toContain('retry also failed');
  });

  it('preserves benign assistant discussion of tools byte-for-byte', () => {
    const benign = 'The [tool call] label is documentation, not an invocation.';
    const { content } = buildUserMessage([
      { role: 'user', content: 'Explain it' },
      { role: 'assistant', content: benign },
    ]);
    expect(content).toBe(`Human: Explain it\n\nAssistant: ${benign}`);
  });
});

describe('claude subscription buildUserMessage', () => {
  it('renders prior tool calls AND results as text (issue #160)', () => {
    const { systemPrompt, content } = buildUserMessage(CONVERSATION);
    expect(systemPrompt).toBe('You are helpful.');
    expect(typeof content).toBe('string');
    const text = content as string;
    // Plain turns still render as before.
    expect(text).toContain('Human: Weather in Berlin?');
    expect(text).toContain('Assistant: Let me check.');
    // The tool CALL and its RESULT are now rendered (previously dropped), in the
    // non-invocable `[prior action]` form (#296).
    expect(text).toContain('[prior action] mcp_get_weather_abc (call_id: call_1)\narguments: {"city":"Berlin"}');
    expect(text).toContain('[prior action result] mcp_get_weather_abc (call_id: call_1)\n{"tempC":18}');
    // The old call-expression form is gone — it was what models imitated.
    expect(text).not.toContain('[tool call]');
  });

  it('wraps a tool-bearing history in the inert-record envelope with === separators (#296)', () => {
    const { content } = buildUserMessage(CONVERSATION);
    const text = content as string;
    expect(text.startsWith('<conversation_history>\n')).toBe(true);
    expect(text.endsWith('\n</conversation_history>')).toBe(true);
    // The preamble tells the model this is a record, not a script to continue.
    expect(text).toContain('This is a RECORD of the conversation so far');
    expect(text).toContain('call the tool through your normal tool interface');
    // Entries are separated by an explicit rule.
    expect(text).toContain('\n===\n');
  });

  it('renders an assistant tool-call turn that carries no text (content: \'\')', () => {
    const convo: OpenAI.ChatCompletionMessageParam[] = [
      { role: 'user', content: 'do it' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          { id: 'c1', type: 'function', function: { name: 'list_files', arguments: '{}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'c1', content: 'a.txt\nb.txt' },
    ];
    const { content } = buildUserMessage(convo);
    const text = content as string;
    expect(text).toContain('[prior action] list_files (call_id: c1)\narguments: {}');
    expect(text).toContain('[prior action result] list_files (call_id: c1)\na.txt\nb.txt');
  });

  it('keeps unarchived oversized tool results and arguments exact', () => {
    const bigArgs = JSON.stringify({ content: 'A'.repeat(5000) });
    const bigResult = 'R'.repeat(9000);
    const convo: OpenAI.ChatCompletionMessageParam[] = [
      { role: 'user', content: 'go' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          { id: 'c1', type: 'function', function: { name: 'write_file', arguments: bigArgs } },
        ],
      },
      { role: 'tool', tool_call_id: 'c1', content: bigResult },
    ];
    const { content } = buildUserMessage(convo);
    const text = content as string;
    expect(text).toContain(bigArgs);
    expect(text).toContain(bigResult);
    expect(text).toContain('(call_id: c1)');
    expect(text).not.toContain('[truncated');

  });

  it('is byte-identical to a raw single user message for a tool-free single turn', () => {
    const convo: OpenAI.ChatCompletionMessageParam[] = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'just a question' },
    ];
    const { systemPrompt, content } = buildUserMessage(convo);
    expect(systemPrompt).toBe('sys');
    // No `Human:` prefix for the single-turn tool-free case (prefix-cache stability).
    expect(content).toBe('just a question');
  });

  it('leaves a tool-free MULTI-turn history unwrapped and blank-line joined (#296)', () => {
    const convo: OpenAI.ChatCompletionMessageParam[] = [
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'second' },
      { role: 'user', content: 'third' },
    ];
    const { content } = buildUserMessage(convo);
    // Byte-identical to the pre-#296 rendering: no envelope, no `===`.
    expect(content).toBe('Human: first\n\nAssistant: second\n\nHuman: third');
  });

  it('emits text + image content blocks for a multimodal turn', () => {
    const { systemPrompt, content } = buildUserMessage(MULTIMODAL_CONVERSATION);
    expect(systemPrompt).toBe('You are helpful.');
    expect(Array.isArray(content)).toBe(true);
    const blocks = content as Array<{ type: string; text?: string; source?: any }>;
    expect(blocks[0]).toMatchObject({ type: 'text', text: 'What is in this image?' });
    expect(blocks[1]).toMatchObject({
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: PNG_DATA_URL.split(',')[1] },
    });
  });
});
