/**
 * Tests for the context-length overflow recovery in ModelHandler.
 *
 * compactForWire already shrinks OLD oversized tool results on the wire, but it
 * keeps the RECENT tail verbatim for prefix-cache stability. A single
 * unexpectedly-large NEW tool result (a big search dump, a large file read) can
 * therefore still overflow the model's context window on the very turn it is
 * produced — the provider rejects the whole request for length.
 *
 * ModelHandler.generateCompletion now catches that specific error and retries
 * ONCE, this time shrinking every oversized tool result on the wire (recent
 * included) to a head excerpt + a dereferenceable flujo://run/... URI that names
 * the full size, capturing any not-yet-captured result on the fly so the model
 * can read the whole thing back via read_resource.
 */
import type { FlowExecutionAuthority, SharedState } from '@/backend/execution/flow/types';
import type OpenAI from 'openai';
import { COMPACTION_SUMMARY_SECTIONS } from '@/backend/execution/flow/handlers/summarizingCompaction';

const loadItemMock = jest.fn();
jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('@/utils/storage/backend'),
  loadItem: (...args: unknown[]) => loadItemMock(...args),
}));
jest.mock('@/backend/execution/flow/persistConversationState', () => ({ persistConversationState: jest.fn(async () => undefined) }));

jest.mock('@/backend/execution/flow/FlowExecutor', () => ({
  FlowExecutor: { conversationStates: new Map() },
}));
// Live state is read through the dependency-free registry; share this suite's map.
jest.mock('@/backend/execution/flow/conversationStateRegistry', () => ({
  getConversationStates: () => jest.requireMock<{ FlowExecutor: { conversationStates: Map<string, unknown> } }>('@/backend/execution/flow/FlowExecutor').FlowExecutor.conversationStates,
}));

const getModelMock = jest.fn();
const resolveKeyMock = jest.fn();
jest.mock('@/backend/services/model', () => ({
  modelService: {
    getModel: (...a: unknown[]) => getModelMock(...(a as [])),
    resolveAndDecryptApiKey: (...a: unknown[]) => resolveKeyMock(...(a as [])),
  },
}));

const listRunResourcesMock = jest.fn();
const writeRunResourceMock = jest.fn();
const getRunResourceSettingsMock = jest.fn();
const readRunResourceBoundedMock = jest.fn();
jest.mock('@/backend/services/runResources', () => ({
  listRunResources: (...a: unknown[]) => listRunResourcesMock(...(a as [])),
  writeRunResource: (...a: unknown[]) => writeRunResourceMock(...(a as [])),
  getRunResourceSettings: (...a: unknown[]) => getRunResourceSettingsMock(...(a as [])),
  readRunResourceBounded: (...a: unknown[]) => readRunResourceBoundedMock(...a),
  parseRunResourceUri: (uri: string) => {
    const match = /^flujo:\/\/run\/([\w-]+)\/([\w-]+)$/.exec(uri);
    return match ? { conversationId: match[1], id: match[2] } : null;
  },
}));

const OVERFLOW_MESSAGE =
  "This endpoint's maximum context length is 262144 tokens. However, you requested about " +
  '351213 tokens (347939 of text input, 3274 of tool input). Please reduce the length of ' +
  'either one, or use the context-compression plugin to compress your prompt automatically.';

// The programmable adapter rejects only an oversized wire payload. This lets
// the tests distinguish the proactive first-call refit from the reactive retry.
let calls: OpenAI.ChatCompletionMessageParam[][] = [];
const createCompletionMock = jest.fn((input: { messages: OpenAI.ChatCompletionMessageParam[] }) => {
  calls.push(input.messages);
  if (toolContentOf(input.messages).length > 3000) {
    return Promise.resolve({ completion: { error: { message: OVERFLOW_MESSAGE } } });
  }
  return Promise.resolve({
    completion: {
      id: 'cmpl-2',
      object: 'chat.completion',
      created: 2,
      model: 'test-model',
      choices: [
        { index: 0, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content: 'ok', refusal: null } },
      ],
    },
  });
});
const defaultCreateCompletion = createCompletionMock.getMockImplementation()!;
jest.mock('@/backend/services/model/adapters', () => ({
  getCompletionAdapter: () => ({ createCompletion: createCompletionMock }),
}));

import { ModelHandler } from '@/backend/execution/flow/handlers/ModelHandler';
import { __resetLearnedContextLimits } from '@/backend/execution/flow/handlers/contextWindowFit';
import { getCompactionGlobalSettings } from '@/backend/execution/flow/handlers/modelHandlerSettings';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';

const conversationStates = FlowExecutor.conversationStates as Map<string, SharedState>;

const HUGE = 'x'.repeat(400_000);

const seedState = (conversationId: string): SharedState => {
  const state = {
    trackingInfo: { executionId: 'e1', startTime: 1, nodeExecutionTracker: [] },
    messages: [],
    flowId: 'flow-1',
    conversationId,
    status: 'running',
    title: 'T',
    createdAt: 1,
    updatedAt: 1,
  } as unknown as SharedState;
  conversationStates.set(conversationId, state);
  return state;
};

const callModel = (conversationId: string) =>
  ModelHandler.callModel({
    modelId: 'model-1',
    prompt: 'search',
    messages: [
      { role: 'user', content: 'search everything', id: 'u1', timestamp: 1 },
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'search', arguments: '{}' } }],
        id: 'a1',
        timestamp: 2,
      },
      { role: 'tool', tool_call_id: 'call-1', content: HUGE, id: 't1', timestamp: 3 },
    ],
    nodeName: 'Node',
    nodeId: 'node-1',
    conversationId,
  } as Parameters<typeof ModelHandler.callModel>[0]);

const toolContentOf = (msgs: OpenAI.ChatCompletionMessageParam[]): string => {
  const tool = msgs.find((m) => m.role === 'tool') as OpenAI.ChatCompletionToolMessageParam | undefined;
  return typeof tool?.content === 'string' ? tool.content : '';
};

beforeEach(() => {
  // Each case starts without a size an earlier case's refusal taught.
  __resetLearnedContextLimits();
  readRunResourceBoundedMock.mockReset();
  loadItemMock.mockReset().mockImplementation(async (_key: unknown, fallback: unknown) => fallback);
  conversationStates.clear();
  jest.mocked(persistConversationState).mockReset().mockResolvedValue(undefined);
  calls = [];
  createCompletionMock.mockReset().mockImplementation(defaultCreateCompletion);
  getModelMock.mockReset().mockResolvedValue({ id: 'model-1', name: 'test-model', provider: 'openai' });
  resolveKeyMock.mockReset().mockResolvedValue('sk-test');
  listRunResourcesMock.mockReset().mockResolvedValue([]); // no prior captures → no markers
  getRunResourceSettingsMock.mockReset().mockResolvedValue({
    autoCaptureEnabled: true,
    textThresholdChars: 8192,
    maxResourceBytes: 50 * 1024 * 1024,
    maxConversationBytes: 256 * 1024 * 1024,
    replaceLargeTextWithStub: false,
  });
  writeRunResourceMock.mockReset().mockResolvedValue({
    uri: 'flujo://run/conv-of/res-1',
    size: HUGE.length,
    kind: 'text',
    mimeType: 'text/plain',
  });
});

afterEach(() => jest.restoreAllMocks());

describe('compaction settings', () => {
  it('loads a saved percentage and falls back to the defaults after a settings error', async () => {
    loadItemMock.mockResolvedValueOnce({ experimental: { compactionThresholdPercent: 60 } });
    expect(await getCompactionGlobalSettings()).toMatchObject({ compactionThresholdPercent: 60 });
    loadItemMock.mockRejectedValueOnce(new Error('settings unavailable'));
    expect(await getCompactionGlobalSettings()).toEqual({});
  });

  it('loads settings saved by older versions and leaves out the keys no longer read', async () => {
    loadItemMock.mockResolvedValueOnce({ experimental: { compactionBufferTokens: 400_000, compactionKeepTokens: 3_000 } });
    const loaded = await getCompactionGlobalSettings();
    expect(loaded).toEqual({ compactionKeepTokens: 3_000 });
    expect(loaded).not.toHaveProperty('compactionBufferTokens');
  });
});

describe('context-length overflow refit', () => {
  it('reduces an already small image after provider tokenization rejects it', async () => {
    const sharp = (await import('sharp')).default;
    const bytes = await sharp({ create: { width: 320, height: 320, channels: 3, background: '#557799' } }).png().toBuffer();
    const url = 'data:image/png;base64,' + bytes.toString('base64');
    getModelMock.mockResolvedValue({ id: 'model-1', name: 'test-vision', provider: 'openai', contextWindow: 2048, maxTokens: 256 });
    const widths: number[] = [];
    createCompletionMock.mockImplementation((input: { messages: OpenAI.ChatCompletionMessageParam[] }) => {
      let sentUrl = '';
      for (const message of input.messages) {
        if (Array.isArray(message.content)) for (const part of message.content) {
          if (part.type === 'image_url') sentUrl = part.image_url.url;
        }
      }
      const decoded = Buffer.from(sentUrl.split(',')[1], 'base64');
      widths.push(decoded.readUInt32BE(16)); // PNG IHDR width produced by Sharp.
      if (widths.length === 1) return Promise.resolve({ completion: { error: { message: 'maximum context length is 2048 tokens; image input is too long' } } });
      return Promise.resolve({ completion: { id: 'cmpl-image-recovery', object: 'chat.completion', created: 1, model: 'test-vision',
        choices: [{ index: 0, finish_reason: 'stop', logprobs: null,
          message: { role: 'assistant', content: 'continued', refusal: null } }] } });
    });
    const messages = [{ role: 'user' as const, id: 'image-user', timestamp: 1,
      content: [{ type: 'text' as const, text: 'Describe this image.' }, { type: 'image_url' as const, image_url: { url } }] }];
    const before = JSON.stringify(messages);
    seedState('image-refit');
    const result = await ModelHandler.callModel({ modelId: 'model-1', prompt: '', messages, maxTokens: 256,
      nodeId: 'node-1', nodeName: 'Node', conversationId: 'image-refit' });
    expect(result.success).toBe(true);
    expect(widths).toHaveLength(2);
    expect(widths[1]).toBeLessThan(widths[0]);
    expect(JSON.stringify(messages)).toBe(before);
  });

  it('captures a recent tool result before Codex transport preflight and arms its exact resource', async () => {
    getModelMock.mockResolvedValue({ id: 'model-1', name: 'test-codex', provider: 'codex', adapter: 'codex-cli' });
    createCompletionMock.mockImplementation((input: { messages: OpenAI.ChatCompletionMessageParam[] }) => {
      calls.push(input.messages);
      return Promise.resolve({ completion: { id: 'cmpl-codex', object: 'chat.completion', created: 2, model: 'test-codex',
        choices: [{ index: 0, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content: 'ok', refusal: null } }] } });
    });
    const body = 'x'.repeat(1_100_000) + 'EXACT_TAIL';
    const messages = [
      { id: 'u1', timestamp: 1, role: 'user' as const, content: 'Read the exact tail; do not guess.' },
      { id: 'a1', timestamp: 2, role: 'assistant' as const, content: '',
        tool_calls: [{ id: 'call-1', type: 'function' as const, function: { name: 'read', arguments: '{}' } }] },
      { id: 't1', timestamp: 3, role: 'tool' as const, tool_call_id: 'call-1', content: body },
    ];
    const result = await ModelHandler.callModel({ modelId: 'model-1', prompt: '', messages,
      nodeName: 'Node', nodeId: 'node-1', conversationId: 'codex-large-tool' });
    expect(result.success).toBe(true);
    expect(createCompletionMock).toHaveBeenCalledTimes(1);
    expect(writeRunResourceMock).toHaveBeenCalledWith(expect.objectContaining({ data: { text: body } }));
    expect(createCompletionMock.mock.calls[0][0]).toEqual(expect.objectContaining({
      tools: expect.arrayContaining([expect.objectContaining({ function: expect.objectContaining({ name: 'read_resource' }) })]),
    }));
    expect(JSON.stringify(calls[0])).toContain('flujo://run/');
    expect(messages[2].content).toBe(body);
  });

  it('provides a scoped in-loop executor for a reader armed after native call preparation', async () => {
    getModelMock.mockResolvedValue({ id: 'model-1', name: 'test-codex', provider: 'codex',
      adapter: 'codex-cli', contextWindow: 10_000, maxTokens: 100 });
    const uri = 'flujo://run/late-reader/res-1';
    writeRunResourceMock.mockResolvedValue({ uri, size: HUGE.length, kind: 'text', mimeType: 'text/plain',
      producedBy: { toolCallId: 'call-1' } });
    readRunResourceBoundedMock.mockResolvedValue({ entry: { uri, kind: 'text', size: HUGE.length },
      content: 'tail receipt', truncated: false, range: { startChar: 390_000, endChar: 390_012 } });
    createCompletionMock.mockImplementationOnce(async (input: { messages: OpenAI.ChatCompletionMessageParam[];
      tools?: OpenAI.ChatCompletionFunctionTool[];
      localToolExecutors?: Record<string, (args: Record<string, unknown>) => Promise<unknown>> }) => {
      calls.push(input.messages);
      expect(input.tools?.some(tool => tool.function.name === 'read_resource')).toBe(true);
      expect(await input.localToolExecutors!.read_resource({ uri, start_char: 390_000, max_chars: 100 }))
        .toMatchObject({ content: 'tail receipt' });
      return { completion: { id: 'cmpl-native-recovery', object: 'chat.completion', created: 1, model: 'test-codex',
        choices: [{ index: 0, finish_reason: 'stop', logprobs: null,
          message: { role: 'assistant', content: 'recovered', refusal: null } }] } };
    });
    seedState('late-reader');
    const result = await callModel('late-reader');
    if (!result.success) throw new Error(result.error.message);
    expect(result).toMatchObject({ success: true });
    expect(readRunResourceBoundedMock).toHaveBeenCalledWith(uri,
      expect.objectContaining({ startChar: 390_000, maxChars: 100 }));
    expect(createCompletionMock).toHaveBeenCalledTimes(1);
  });

  it('does not retry by discarding an observation when its exact capture fails', async () => {
    seedState('capture-failed');
    writeRunResourceMock.mockRejectedValue(new Error('resource disk unavailable'));
    const result = await callModel('capture-failed');
    expect(result.success).toBe(false);
    expect(createCompletionMock).toHaveBeenCalledTimes(1);
    expect(toolContentOf(calls[0])).toBe(HUGE);
  });

  it('stores small results and long arguments once at the emergency boundary, so their groups can leave as exact receipts (#1327)', async () => {
    getModelMock.mockResolvedValue({ id: 'model-1', name: 'test-model', provider: 'openai', contextWindow: 6_100, maxTokens: 3700 });
    let written = 0;
    writeRunResourceMock.mockImplementation(async (request: { producedBy: { source: string; toolCallId: string } }) => ({
      uri: `flujo://run/small-store/${request.producedBy.source}-${request.producedBy.toolCallId}-${written++}`,
      size: 1, kind: 'text', mimeType: 'text/plain', producedBy: request.producedBy,
    }));
    const args = JSON.stringify({ query: 'q'.repeat(300) });
    const messages = [
      { role: 'user', content: 'Do not repeat any completed action.', id: 'u-old', timestamp: 1 },
      ...Array.from({ length: 8 }, (_, index) => [
        { role: 'assistant', content: '', id: 'a-' + index, timestamp: 2 + index,
          tool_calls: [{ id: 'call-' + index, type: 'function', function: { name: 'read', arguments: args } }] },
        // Each result is below the oversized-result size; none was stored before.
        { role: 'tool', tool_call_id: 'call-' + index, content: 'x'.repeat(1_500), id: 't-' + index, timestamp: 2 + index },
      ]).flat(),
      { role: 'user', content: 'Continue.', id: 'u-now', timestamp: 20 },
    ];
    seedState('small-store');
    const result = await ModelHandler.callModel({ modelId: 'model-1', prompt: '', messages,
      nodeId: 'node-1', nodeName: 'Node', conversationId: 'small-store', compactionMode: 'off',
    } as Parameters<typeof ModelHandler.callModel>[0]);
    if (!result.success) throw new Error(result.error.message);
    expect(createCompletionMock).toHaveBeenCalledTimes(1);
    const sent = JSON.stringify(calls[0]);
    expect(sent).toContain('flujo://run/small-store/tool-result-call-0');
    expect(sent).toContain('"arguments_resource\\":\\"flujo://run/small-store/tool-args-call-0');
    expect(sent).toContain('Do not repeat any completed action.');
    const sources = writeRunResourceMock.mock.calls.map(([request]) => request.producedBy.source);
    expect(sources.filter(source => source === 'tool-result')).toHaveLength(8);
    expect(sources.filter(source => source === 'tool-args')).toHaveLength(8);
  });

  it('retains the reader for captured small results introduced only by the emergency receipt', async () => {
    getModelMock.mockResolvedValue({ id: 'model-1', name: 'test-model', provider: 'openai', contextWindow: 6_100, maxTokens: 3700 });
    listRunResourcesMock.mockResolvedValue(Array.from({ length: 8 }, (_, index) => ({
      uri: 'flujo://run/small-receipt/resource-' + index, kind: 'text', size: 1_500,
      producedBy: { source: 'tool-result', toolCallId: 'call-' + index, payloadRole: 'tool-message' },
    })));
    let offered: OpenAI.ChatCompletionFunctionTool[] | undefined;
    createCompletionMock.mockImplementationOnce(async (input: { messages: OpenAI.ChatCompletionMessageParam[];
      tools?: OpenAI.ChatCompletionFunctionTool[] }) => {
      calls.push(input.messages);
      offered = input.tools;
      return { completion: { id: 'cmpl-small-recovery', object: 'chat.completion', created: 1, model: 'test-model',
        choices: [{ index: 0, finish_reason: 'stop', logprobs: null,
          message: { role: 'assistant', content: 'continued', refusal: null } }] } };
    });
    const messages = [
      { role: 'user', content: 'Do not repeat any completed action.', id: 'u-old', timestamp: 1 },
      ...Array.from({ length: 8 }, (_, index) => [
        { role: 'assistant', content: '', id: 'a-' + index, timestamp: 2 + index,
          tool_calls: [{ id: 'call-' + index, type: 'function', function: { name: 'read', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'call-' + index, content: 'x'.repeat(1_500), id: 't-' + index, timestamp: 2 + index },
      ]).flat(),
      { role: 'user', content: 'Continue.', id: 'u-now', timestamp: 20 },
    ];
    seedState('small-receipt');
    const result = await ModelHandler.callModel({ modelId: 'model-1', prompt: '', messages,
      tools: [{ type: 'function', function: { name: 'optional', description: 'schema '.repeat(8_000),
        parameters: { type: 'object', properties: {} } } }],
      nodeId: 'node-1', nodeName: 'Node', conversationId: 'small-receipt', compactionMode: 'off',
    } as Parameters<typeof ModelHandler.callModel>[0]);
    if (!result.success) throw new Error(result.error.message);
    expect(JSON.stringify(calls[0])).toContain('flujo://run/small-receipt/');
    expect(offered?.map(tool => tool.function.name)).toEqual(['read_resource']);
    expect(createCompletionMock).toHaveBeenCalledTimes(1);
  });

  it('retries once, shrinking the oversized recent tool result to a size-naming URI marker', async () => {
    seedState('conv-of');
    const result = await callModel('conv-of');

    // Retried exactly once (two provider calls total).
    expect(createCompletionMock).toHaveBeenCalledTimes(2);

    // First attempt carried the full result verbatim; the refit shrank it.
    expect(toolContentOf(calls[0]).length).toBe(400_000);
    const refit = toolContentOf(calls[1]);
    expect(refit.length).toBeLessThan(3000);
    expect(refit).toContain('flujo://run/conv-of/res-1');
    expect(refit).toContain('read_resource');
    expect(refit).toContain('400000'); // the full size is announced to the model

    // The uncaptured result was written to the store on the fly so it is recoverable.
    expect(writeRunResourceMock).toHaveBeenCalledTimes(1);
    const writeArg = writeRunResourceMock.mock.calls[0][0];
    expect(writeArg.data.text.length).toBe(400_000);
    expect(writeArg.producedBy.toolCallId).toBe('call-1');

    // The retry succeeded.
    expect(result.success).toBe(true);
    if (result.success) expect(result.value.content).toBe('ok');
  });

  it('remembers a refused size, so the next turn is shortened before it is sent, and forgets it later (#1327)', async () => {
    // A provider whose real window is smaller than anything FLUJO was told.
    const accepts = (messages: OpenAI.ChatCompletionMessageParam[]) => JSON.stringify(messages).length <= 250_000;
    createCompletionMock.mockImplementation((input: { messages: OpenAI.ChatCompletionMessageParam[] }) => {
      if (!String(input.messages[0].content).startsWith('You keep the running summary')) calls.push(input.messages);
      if (!accepts(input.messages)) return Promise.resolve({ completion: { error: { message: 'Prompt is too long' } } });
      return Promise.resolve({ completion: { id: 'cmpl-fit', object: 'chat.completion', created: 2, model: 'test-model',
        choices: [{ index: 0, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content: 'ok', refusal: null } }] } });
    });
    seedState('conv-learn-1');
    expect((await callModel('conv-learn-1')).success).toBe(true);
    expect(calls).toHaveLength(2);

    // The model publishes no context window, yet the next turn is not refused again.
    seedState('conv-learn-2');
    expect((await callModel('conv-learn-2')).success).toBe(true);
    expect(calls).toHaveLength(3);
    expect(accepts(calls[2])).toBe(true);
    expect(toolContentOf(calls[2])).toContain('flujo://run/conv-of/res-1');

    // An hour later the full request is tried again: a larger window needs no restart.
    const later = Date.now() + 60 * 60_000 + 1;
    jest.spyOn(Date, 'now').mockReturnValue(later);
    seedState('conv-learn-3');
    expect((await callModel('conv-learn-3')).success).toBe(true);
    expect(calls).toHaveLength(5);
    expect(toolContentOf(calls[3]).length).toBe(400_000);
  });

  it('shortens a result too large for a known window before the first provider call, keeping as much as fits', async () => {
    getModelMock.mockResolvedValue({
      id: 'model-1',
      name: 'test-model',
      provider: 'openai',
      contextWindow: 20_000,
      maxTokens: 4_096,
    });
    createCompletionMock.mockImplementation((input: { messages: OpenAI.ChatCompletionMessageParam[] }) => {
      calls.push(input.messages);
      return Promise.resolve({ completion: { id: 'cmpl-fit', object: 'chat.completion', created: 2, model: 'test-model',
        choices: [{ index: 0, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content: 'ok', refusal: null } }] } });
    });
    seedState('conv-budget');
    const result = await callModel('conv-budget');

    expect(createCompletionMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(calls[0]).length / 4).toBeLessThan(20_000 - 4_096);
    const sent = toolContentOf(calls[0]);
    expect(sent.length).toBeGreaterThan(10_000);
    expect(sent).toContain('flujo://run/conv-of/res-1');
    expect(writeRunResourceMock).toHaveBeenCalledTimes(1);
    expect(writeRunResourceMock.mock.calls[0][0]).toMatchObject({ data: { text: HUGE }, producedBy: { source: 'tool-result', toolCallId: 'call-1' } });
    expect(result.success).toBe(true);
  });

  it('does not retry on a non-overflow provider error', async () => {
    // A generic 400 must NOT trigger the (lossy) refit path.
    createCompletionMock.mockImplementationOnce((input: { messages: OpenAI.ChatCompletionMessageParam[] }) => {
      calls.push(input.messages);
      return Promise.resolve({ completion: { error: { message: 'Invalid request: bad tool schema' } } });
    });
    seedState('conv-plain');
    const result = await callModel('conv-plain');

    expect(createCompletionMock).toHaveBeenCalledTimes(1);
    expect(writeRunResourceMock).not.toHaveBeenCalled();
    expect(result.success).toBe(false);
  });

  it('recognizes Codex input_too_large and retries a self-orchestrating adapter with an emergency marker', async () => {
    getModelMock.mockResolvedValue({
      id: 'model-1',
      name: 'test-codex',
      provider: 'codex',
      adapter: 'codex-cli',
    });
    createCompletionMock
      .mockImplementationOnce((input: { messages: OpenAI.ChatCompletionMessageParam[] }) => {
        calls.push(input.messages);
        return Promise.resolve({
          completion: {
            error: {
              message: 'turn/start failed: Input exceeds the maximum length of 1048576 characters.',
              code: -32602,
              data: { input_error_code: 'input_too_large' },
            },
          },
        });
      })
      .mockImplementationOnce((input: { messages: OpenAI.ChatCompletionMessageParam[] }) => {
        calls.push(input.messages);
        return Promise.resolve({
          completion: {
            id: 'cmpl-codex-retry',
            object: 'chat.completion',
            created: 2,
            model: 'test-codex',
            choices: [
              { index: 0, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content: 'recovered', refusal: null } },
            ],
          },
        });
      });
    seedState('conv-codex-overflow');

    const messages = [
      { role: 'user' as const, content: 'original task', id: 'u0', timestamp: 1 },
      ...Array.from({ length: 12 }, (_, index) => ({
        role: 'assistant' as const,
        content: `old-${index}-${'x'.repeat(4_000)}`,
        id: `a${index}`,
        timestamp: index + 2,
      })),
      { role: 'user' as const, content: 'latest task', id: 'u1', timestamp: 20 },
    ];
    const result = await ModelHandler.callModel({
      modelId: 'model-1',
      prompt: 'continue',
      messages,
      nodeName: 'Node',
      nodeId: 'node-1',
      conversationId: 'conv-codex-overflow',
    });

    expect(result.success).toBe(true);
    expect(createCompletionMock).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(calls[1])).toContain('[FLUJO emergency context compaction]');
    expect(JSON.stringify(calls[1]).length).toBeLessThan(JSON.stringify(calls[0]).length);
  });

  it('does not dispatch the provider when preflight outlives the current Persona lease', async () => {
    let current = true;
    const lost = new Error('Persona generation replaced during provider preflight');
    const assertCurrent = jest.fn(async () => {
      if (!current) throw lost;
    });
    const commitWhileCurrent = jest.fn(async <T>(task: () => Promise<T>): Promise<T> => {
      if (!current) throw lost;
      return task();
    }) as unknown as jest.MockedFunction<NonNullable<FlowExecutionAuthority['commitWhileCurrent']>>;
    resolveKeyMock.mockImplementationOnce(async () => {
      current = false;
      return 'sk-test';
    });
    seedState('conv-preflight');

    const pending = ModelHandler.callModel({
      modelId: 'model-1',
      prompt: 'hello',
      messages: [{ role: 'user', content: 'hello', id: 'u1', timestamp: 1 }],
      nodeName: 'Node',
      nodeId: 'node-1',
      conversationId: 'conv-preflight',
      executionAuthority: {
        assertCurrent,
        commitWhileCurrent,
        signal: new AbortController().signal,
      },
      personaAttribution: { personaId: 'persona-1', activityId: 'activity-1' },
    });

    await expect(pending).rejects.toMatchObject({ code: 'flow_execution_authority_lost' });
    expect(createCompletionMock).not.toHaveBeenCalled();
    expect(writeRunResourceMock).not.toHaveBeenCalled();
    expect(commitWhileCurrent).not.toHaveBeenCalled();
  });

  it('drops late provider media before resource creation when the Persona lease is lost in flight', async () => {
    let releaseProvider!: () => void;
    const providerGate = new Promise<void>((resolve) => { releaseProvider = resolve; });
    let markStarted!: () => void;
    const providerStarted = new Promise<void>((resolve) => { markStarted = resolve; });
    createCompletionMock.mockImplementationOnce(async (input: { messages: OpenAI.ChatCompletionMessageParam[] }) => {
      calls.push(input.messages);
      markStarted();
      await providerGate;
      return {
        completion: {
          id: 'late-media',
          object: 'chat.completion',
          created: 3,
          model: 'test-model',
          choices: [
            { index: 0, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content: '', refusal: null } },
          ],
        },
        media: [{ type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' }],
      };
    });

    let current = true;
    const lost = new Error('Persona generation replaced during provider call');
    const assertCurrent = jest.fn(async () => {
      if (!current) throw lost;
    });
    const commitWhileCurrent = jest.fn(async <T>(task: () => Promise<T>): Promise<T> => {
      if (!current) throw lost;
      return task();
    }) as unknown as jest.MockedFunction<NonNullable<FlowExecutionAuthority['commitWhileCurrent']>>;
    seedState('conv-late-media');

    const pending = ModelHandler.callModel({
      modelId: 'model-1',
      prompt: 'draw',
      messages: [{ role: 'user', content: 'draw', id: 'u1', timestamp: 1 }],
      nodeName: 'Node',
      nodeId: 'node-1',
      conversationId: 'conv-late-media',
      executionAuthority: {
        assertCurrent,
        commitWhileCurrent,
        signal: new AbortController().signal,
      },
      personaAttribution: { personaId: 'persona-1', activityId: 'activity-1' },
    });

    await providerStarted;
    current = false;
    releaseProvider();

    await expect(pending).rejects.toMatchObject({ code: 'flow_execution_authority_lost' });
    expect(createCompletionMock).toHaveBeenCalledTimes(1);
    expect(writeRunResourceMock).not.toHaveBeenCalled();
    expect(commitWhileCurrent).not.toHaveBeenCalled();
  });
});
