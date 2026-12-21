/**
 * "/compact" (#1225): a person's request makes the next model call fold older
 * messages into the conversation checkpoint even below the automatic
 * threshold, and later calls keep sending that checkpoint without summarizing
 * again (#1877).
 */
import type { SharedState } from '@/backend/execution/flow/types';
import { COMPACTION_SUMMARY_MARKER } from '@/backend/execution/flow/handlers/summarizingCompaction';
import {
  isManualCompactionPending,
  markManualCompactionAttempted,
  previewManualCompaction,
} from '@/backend/execution/flow/compaction/manualRequest';

const loadItemMock = jest.fn();
jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('@/utils/storage/backend'),
  loadItem: (...args: unknown[]) => loadItemMock(...args),
}));
jest.mock('@/backend/execution/flow/persistConversationState', () => ({ persistConversationState: jest.fn(async () => undefined) }));
jest.mock('@/backend/execution/flow/FlowExecutor', () => ({
  FlowExecutor: { conversationStates: new Map() },
}));
jest.mock('@/backend/execution/flow/conversationStateRegistry', () => ({
  getConversationStates: () => jest.requireMock<{ FlowExecutor: { conversationStates: Map<string, unknown> } }>('@/backend/execution/flow/FlowExecutor').FlowExecutor.conversationStates,
}));
jest.mock('@/backend/services/model', () => ({
  modelService: { getModel: jest.fn(), resolveAndDecryptApiKey: jest.fn() },
}));
const writeRunResourceMock = jest.fn();
jest.mock('@/backend/services/runResources', () => ({
  listRunResources: jest.fn(async () => []),
  writeRunResource: (...a: unknown[]) => writeRunResourceMock(...a),
  getRunResourceSettings: jest.fn(),
  readRunResourceBounded: jest.fn(),
  parseRunResourceUri: () => null,
}));
jest.mock('@/backend/services/model/adapters', () => ({
  getCompletionAdapter: () => ({ createCompletion: jest.fn() }),
}));

import { ModelHandler } from '@/backend/execution/flow/handlers/ModelHandler';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';

const conversationStates = FlowExecutor.conversationStates as Map<string, SharedState>;
const runtime = ModelHandler as unknown as {
  buildWireContext: (...args: unknown[]) => Promise<{ wireMessages: SharedState['messages']; summarizedMessageIds: string[] } | null>;
  generateCompletion: (...args: unknown[]) => Promise<{ success: true; value: { content: string } }>;
};
const summary = 'The person wants the work continued and nothing published.';
// A large window keeps every call far below the automatic threshold.
const model = { id: 'model-1', contextWindow: 1_000_000 };

const source: SharedState['messages'] = [
  { id: 'u-old', role: 'user', content: 'Never publish.', timestamp: 1 },
  { id: 'a-old', role: 'assistant', content: 'historical observation '.repeat(800), timestamp: 2 },
  { id: 'a-tail', role: 'assistant', content: 'recent observation '.repeat(40), timestamp: 3 },
  { id: 'u-now', role: 'user', content: 'Continue.', timestamp: 4 },
];

function seed(conversationId: string, request?: SharedState['compactionRequest']): SharedState {
  const state = {
    trackingInfo: { executionId: 'e1', startTime: 1, nodeExecutionTracker: [] },
    messages: [], flowId: 'flow-1', conversationId, status: 'running', title: 'T', createdAt: 1, updatedAt: 1,
    ...(request ? { compactionRequest: request } : {}),
  } as unknown as SharedState;
  conversationStates.set(conversationId, state);
  return state;
}

const compact = (conversationId: string, messages: SharedState['messages']) =>
  runtime.buildWireContext(messages, conversationId, 'node-1', 'full-history', model, 100);
const checkpointText = (wire: SharedState['messages'] | undefined) =>
  String(wire?.find(message => String(message.content).startsWith(COMPACTION_SUMMARY_MARKER))?.content ?? '');

let generate: jest.SpiedFunction<typeof runtime.generateCompletion>;

beforeEach(() => {
  conversationStates.clear();
  loadItemMock.mockReset().mockResolvedValue({ experimental: {} });
  writeRunResourceMock.mockReset().mockImplementation(async (input: { conversationId: string; name: string }) => ({
    uri: `flujo://run/${input.conversationId}/${input.name}`, size: 1, kind: 'text', mimeType: 'application/json',
  }));
  generate = jest.spyOn(runtime, 'generateCompletion').mockResolvedValue({ success: true, value: { content: summary } });
});

afterEach(() => jest.restoreAllMocks());

describe('manual compaction request', () => {
  it('leaves a chat below the threshold alone when nobody asked', async () => {
    seed('plain');
    expect(await compact('plain', source)).toBeNull();
    expect(generate).not.toHaveBeenCalled();
  });

  it('folds everything before the newest message once a person asked, and uses the request up', async () => {
    const state = seed('asked', { requestedAt: 1 });
    const result = await compact('asked', source);
    expect(generate).toHaveBeenCalledTimes(1);
    const block = checkpointText(result?.wireMessages);
    expect(block).toContain(summary);
    // The person's rule stays word for word; the latest message is sent as it is.
    expect(block).toContain('Never publish.');
    expect(result?.wireMessages.at(-1)).toBe(source[3]);
    expect(result?.wireMessages).not.toContainEqual(source[1]);
    expect(state.compactionRequest?.attemptedAt).toEqual(expect.any(Number));
    expect(Object.keys(state.contextCheckpoints ?? {})).toEqual(['node-1:full-history']);
  });

  it('keeps sending that checkpoint on later turns without summarizing again', async () => {
    seed('kept', { requestedAt: 1 });
    const first = await compact('kept', source);
    const later: SharedState['messages'] = [...source,
      { id: 'a-answer', role: 'assistant', content: 'Done.', timestamp: 5 },
      { id: 'u-next', role: 'user', content: 'And now the next part.', timestamp: 6 },
    ];
    const result = await compact('kept', later);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(result?.wireMessages.slice(0, first!.wireMessages.length)).toEqual(first?.wireMessages);
    expect(result?.wireMessages.slice(-2)).toEqual(later.slice(-2));
  });

  it('never retries a request that found nothing to fold', async () => {
    const state = seed('small', { requestedAt: 1 });
    const only = [source[3]];
    expect(await compact('small', only)).toBeNull();
    expect(state.compactionRequest?.attemptedAt).toEqual(expect.any(Number));
    expect(await compact('small', only)).toBeNull();
    expect(generate).not.toHaveBeenCalled();
  });

  it('respects a Process node that switched summaries off, and still uses the request up', async () => {
    const state = seed('off', { requestedAt: 1 });
    expect(await runtime.buildWireContext(source, 'off', 'node-1', 'full-history', model, 100, { compactionMode: 'off' })).toBeNull();
    expect(generate).not.toHaveBeenCalled();
    expect(state.compactionRequest?.attemptedAt).toEqual(expect.any(Number));
  });
});

describe('keep setting', () => {
  const small = { id: 'model-1', contextWindow: 20_000 };
  const long: SharedState['messages'] = [
    ...Array.from({ length: 12 }, (_, turn): SharedState['messages'] => [
      { id: `u-${turn}`, role: 'user', content: `Question ${turn}.`, timestamp: turn * 2 + 1 },
      { id: `a-${turn}`, role: 'assistant', content: `answer ${turn} `.repeat(700), timestamp: turn * 2 + 2 },
    ]).flat(),
    { id: 'u-now', role: 'user', content: 'Continue.', timestamp: 100 },
  ];
  const keptWordForWord = async (conversationId: string, nodeCompaction?: { compactionKeepTokens: number }) => {
    seed(conversationId);
    const result = await runtime.buildWireContext(long, conversationId, 'node-1', 'full-history', small, 100, nodeCompaction);
    expect(result).not.toBeNull();
    return result!.wireMessages.filter(message => long.some(original => original.id === message.id)).length;
  };

  it('keeps less of the newest history word for word when a step or the global setting asks for it', async () => {
    const byDefault = await keptWordForWord('default');
    const byStep = await keptWordForWord('step', { compactionKeepTokens: 1 });
    loadItemMock.mockResolvedValue({ experimental: { compactionKeepTokens: 1, compactionBufferTokens: 400_000 } });
    const byGlobal = await keptWordForWord('global');
    expect(byStep).toBeGreaterThan(0);
    expect(byDefault).toBeGreaterThan(byStep);
    expect(byGlobal).toBe(byStep);
  });
});

describe('manual compaction helpers', () => {
  it('forces one fold per request', () => {
    expect(isManualCompactionPending(undefined)).toBe(false);
    expect(isManualCompactionPending({ requestedAt: 'soon' })).toBe(false);
    expect(isManualCompactionPending({ requestedAt: 10 })).toBe(true);
    expect(isManualCompactionPending(markManualCompactionAttempted({ requestedAt: 10 }, 20))).toBe(false);
  });
});

describe('manual compaction preview', () => {
  const call = (id: string, callId: string, timestamp: number): SharedState['messages'][number] => ({
    id, role: 'assistant', content: '', timestamp,
    tool_calls: [{ id: callId, type: 'function', function: { name: 'read_file', arguments: '{}' } }],
  } as SharedState['messages'][number]);
  const result = (id: string, callId: string, timestamp: number): SharedState['messages'][number] => ({
    id, role: 'tool', tool_call_id: callId, content: 'file text', timestamp,
  } as SharedState['messages'][number]);

  it('shows exactly the fold "/compact" then makes', async () => {
    const preview = previewManualCompaction(source, undefined, model.contextWindow);
    expect(preview).toEqual({ estimatedTokens: expect.any(Number), summarizedMessages: 3, keptRecentMessages: 1, standingInstructions: 1 });
    const state = seed('previewed', { requestedAt: 1 });
    const folded = await compact('previewed', source);
    expect(folded?.summarizedMessageIds).toHaveLength(preview.summarizedMessages);
    expect(folded?.wireMessages.slice(-preview.keptRecentMessages)).toEqual(source.slice(-1));
    expect(state.contextCheckpoints?.['node-1:full-history'].rules).toHaveLength(preview.standingInstructions);
  });

  it('counts the request of a turn under way among the messages kept word for word', async () => {
    const working: SharedState['messages'] = [
      { id: 'u-task', role: 'user', content: 'Read both files.', timestamp: 1 },
      call('a-call-1', 'call-1', 2), result('t-1', 'call-1', 3),
      call('a-call-2', 'call-2', 4), result('t-2', 'call-2', 5),
    ];
    const preview = previewManualCompaction(working, undefined, model.contextWindow);
    expect(preview).toMatchObject({ summarizedMessages: 3, keptRecentMessages: 3 });
    seed('working', { requestedAt: 1 });
    const folded = await compact('working', working);
    expect(folded?.summarizedMessageIds).toHaveLength(preview.summarizedMessages);
    expect(folded?.wireMessages.slice(-preview.keptRecentMessages)).toEqual([working[0], ...working.slice(-2)]);
  });

  it('counts only what is new since the last fold, and nothing while only the newest exchange is left', async () => {
    const state = seed('again', { requestedAt: 1 });
    await compact('again', source);
    expect(previewManualCompaction(source, state.contextCheckpoints, model.contextWindow))
      .toMatchObject({ summarizedMessages: 0, keptRecentMessages: 1 });
    const later: SharedState['messages'] = [...source,
      { id: 'a-answer', role: 'assistant', content: 'Done.', timestamp: 5 },
      { id: 'u-next', role: 'user', content: 'And now the next part.', timestamp: 6 },
    ];
    expect(previewManualCompaction(later, state.contextCheckpoints, model.contextWindow))
      .toMatchObject({ summarizedMessages: 2, keptRecentMessages: 1, standingInstructions: 1 });
    expect(previewManualCompaction([source[3]], undefined).summarizedMessages).toBe(0);
  });
});
