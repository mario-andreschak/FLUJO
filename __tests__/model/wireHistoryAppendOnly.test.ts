/**
 * The history FLUJO sends to a provider is append-only (issue #1500).
 *
 * A provider caches the start of every request. When request N starts with
 * exactly the bytes of request N-1, only the new tail is billed at the full
 * price; when an old message changes, everything after it is written to the
 * cache again at the cache-write price. A single agent run with dozens of tool
 * rounds paid that surcharge on almost every call while old tool results were
 * shortened one turn at a time.
 *
 * Every tool result here has a stored run resource, so the opt-in shortening
 * has something to shorten: the tests show it rewrites the start of the
 * request, and that the default does not.
 */
import type { SharedState } from '@/backend/execution/flow/types';
import type OpenAI from 'openai';
import { StorageKey } from '@/shared/types/storage/storage';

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
jest.mock('@/backend/execution/flow/engine/ExecutionEventBus', () => ({
  executionEventBus: { emitterFor: () => jest.fn() },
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
jest.mock('@/backend/services/runResources', () => ({
  listRunResources: (...a: unknown[]) => listRunResourcesMock(...(a as [])),
  writeRunResource: jest.fn(async () => ({ uri: 'flujo://run/conv/res-x', size: 1, kind: 'text', mimeType: 'text/plain' })),
  getRunResourceSettings: jest.fn(async () => ({
    autoCaptureEnabled: true,
    textThresholdChars: 8192,
    maxResourceBytes: 50 * 1024 * 1024,
    maxConversationBytes: 256 * 1024 * 1024,
    replaceLargeTextWithStub: false,
  })),
  readRunResourceBounded: jest.fn(),
  parseRunResourceUri: () => null,
}));

let wires: string[][] = [];
const createCompletionMock = jest.fn((input: { messages: OpenAI.ChatCompletionMessageParam[] }) => {
  wires.push(input.messages.map((message) => JSON.stringify(message)));
  return Promise.resolve({
    completion: {
      id: 'cmpl-1',
      object: 'chat.completion',
      created: 1,
      model: 'test-model',
      choices: [{ index: 0, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content: 'ok', refusal: null } }],
    },
  });
});
jest.mock('@/backend/services/model/adapters', () => ({
  getCompletionAdapter: () => ({ createCompletion: createCompletionMock }),
}));

import { ModelHandler } from '@/backend/execution/flow/handlers/ModelHandler';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';

const conversationStates = FlowExecutor.conversationStates as Map<string, SharedState>;

const ROUNDS = 14;
const BULKY_RESULT = (round: number) => `result ${round}\n${'payload line with some text\n'.repeat(1000)}`;

type Message = Parameters<typeof ModelHandler.callModel>[0]['messages'][number];

const historyAfter = (rounds: number): Message[] => {
  const messages: Message[] = [{ role: 'user', content: 'Fix the issue.', id: 'u1', timestamp: 1 }];
  for (let round = 1; round <= rounds; round += 1) {
    messages.push({
      role: 'assistant',
      content: `Looking at step ${round}.`,
      tool_calls: [{ id: `call-${round}`, type: 'function', function: { name: 'read', arguments: `{"step":${round}}` } }],
      id: `a${round}`,
      timestamp: round * 2,
    } as Message);
    messages.push({ role: 'tool', tool_call_id: `call-${round}`, content: BULKY_RESULT(round), id: `t${round}`, timestamp: round * 2 + 1 } as Message);
  }
  return messages;
};

const seedState = (conversationId: string) => {
  conversationStates.set(conversationId, {
    trackingInfo: { executionId: 'e1', startTime: 1, nodeExecutionTracker: [] },
    messages: [],
    flowId: 'flow-1',
    conversationId,
    status: 'running',
    title: 'T',
    createdAt: 1,
    updatedAt: 1,
  } as unknown as SharedState);
};

const runRounds = async (conversationId: string) => {
  seedState(conversationId);
  for (let round = 1; round <= ROUNDS; round += 1) {
    const result = await ModelHandler.callModel({
      modelId: 'model-1',
      prompt: 'Work.',
      messages: historyAfter(round),
      nodeName: 'Node',
      nodeId: 'node-1',
      conversationId,
    } as Parameters<typeof ModelHandler.callModel>[0]);
    expect(result.success).toBe(true);
  }
};

const firstChangedIndex = (previous: string[], next: string[]): number => {
  const shared = Math.min(previous.length, next.length);
  for (let index = 0; index < shared; index += 1) {
    if (previous[index] !== next[index]) return index;
  }
  return previous.length > next.length ? next.length : -1;
};

beforeEach(() => {
  wires = [];
  conversationStates.clear();
  createCompletionMock.mockClear();
  getModelMock.mockReset().mockResolvedValue({ id: 'model-1', name: 'test-model', provider: 'openai', contextWindow: 1_000_000 });
  resolveKeyMock.mockReset().mockResolvedValue('sk-test');
  loadItemMock.mockReset().mockImplementation(async (_key: unknown, fallback: unknown) => fallback);
  listRunResourcesMock.mockReset().mockResolvedValue(
    Array.from({ length: ROUNDS }, (_unused, index) => ({
      uri: `flujo://run/conv/res-${index + 1}`,
      producedBy: { toolCallId: `call-${index + 1}`, source: 'tool-result' },
    })),
  );
});

describe('provider wire history', () => {
  it('starts every request with the exact messages of the previous request', async () => {
    await runRounds('append-only-default');

    expect(wires).toHaveLength(ROUNDS);
    for (let call = 1; call < wires.length; call += 1) {
      expect({ call, firstChangedIndex: firstChangedIndex(wires[call - 1], wires[call]) })
        .toEqual({ call, firstChangedIndex: -1 });
      expect(wires[call].length).toBeGreaterThan(wires[call - 1].length);
    }
    expect(wires[ROUNDS - 1].join('\n')).not.toContain('tool result truncated for context');
  });

  it('shortens old messages only when the user opts in, and then only in whole blocks of the kept window', async () => {
    loadItemMock.mockImplementation(async (key: unknown, fallback: unknown) =>
      key === StorageKey.SPEECH_SETTINGS ? { experimental: { historyKeepRecentMessages: 6 } } : fallback);

    await runRounds('append-only-opt-in');

    const rewritten = wires.slice(1).filter((wire, index) => firstChangedIndex(wires[index], wire) >= 0);
    const keep = 6;
    const messagesAddedPerRound = 2;
    expect(rewritten.length).toBeGreaterThan(0);
    expect(rewritten.length).toBeLessThanOrEqual(Math.ceil((ROUNDS * messagesAddedPerRound) / keep) + 1);
    expect(wires[ROUNDS - 1].join('\n')).toContain('tool result truncated for context');
  });
});
