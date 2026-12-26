/**
 * An empty reply that is retried still cost tokens. They count in the run's
 * processed total, and never in the context meter (the kept call's usage).
 */
import type { SharedState } from '@/backend/execution/flow/types';
import type OpenAI from 'openai';
import { createDiscardedUsageLedger } from '@/backend/execution/flow/handlers/emptyCompletionRecovery';
import { accumulateUsage } from '@/backend/execution/flow/runUsage';
import type { FlujoChatMessage } from '@/shared/types/chat';

jest.mock('@/backend/execution/flow/FlowExecutor', () => ({
  FlowExecutor: { conversationStates: new Map() },
}));

const getModelMock = jest.fn();
const resolveKeyMock = jest.fn();
jest.mock('@/backend/services/model', () => ({
  modelService: {
    getModel: (...args: unknown[]) => getModelMock(...(args as [])),
    resolveAndDecryptApiKey: (...args: unknown[]) => resolveKeyMock(...(args as [])),
  },
}));

const createCompletionMock = jest.fn();
jest.mock('@/backend/services/model/adapters', () => ({
  getCompletionAdapter: () => ({ createCompletion: createCompletionMock }),
}));

import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { ModelHandler } from '@/backend/execution/flow/handlers/ModelHandler';

const conversationStates = FlowExecutor.conversationStates as Map<string, SharedState>;
jest.mock('@/backend/execution/flow/engine/ExecutionEventBus', () => ({
  executionEventBus: { emitterFor: () => jest.fn() },
}));

const completion = (content: string, finishReason: 'stop' | 'length', usage?: OpenAI.CompletionUsage) => ({
  completion: {
    id: 'chatcmpl-test', object: 'chat.completion', created: 1, model: 'test-model',
    choices: [{ index: 0, finish_reason: finishReason, logprobs: null, message: { role: 'assistant', content, refusal: null } }],
    ...(usage ? { usage } : {}),
  },
});

const emptyAttemptUsage = {
  prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500,
  prompt_tokens_details: { cached_tokens: 800, cache_write_tokens: 150 },
};
const keptUsage = { prompt_tokens: 1100, completion_tokens: 40, total_tokens: 1140, prompt_tokens_details: { cached_tokens: 1000 } };

beforeEach(() => {
  conversationStates.clear();
  createCompletionMock.mockReset();
  getModelMock.mockReset().mockResolvedValue({ id: 'model-1', name: 'test-model', provider: 'openai' });
  resolveKeyMock.mockReset().mockResolvedValue('sk-test');
});

const run = (conversationId: string) => {
  conversationStates.set(conversationId, {
    trackingInfo: { executionId: 'e1', startTime: 1, nodeExecutionTracker: [] }, messages: [], flowId: 'flow-1',
    conversationId, status: 'running', title: 'Test', createdAt: 1, updatedAt: 1,
  } as unknown as SharedState);
  return ModelHandler.callModel({
    modelId: 'model-1', prompt: 'Respond.', messages: [{ role: 'user', content: 'Respond.', id: 'u1', timestamp: 1 }],
    nodeName: 'Node', nodeId: 'node-1', conversationId,
  } as Parameters<typeof ModelHandler.callModel>[0]);
};

it('carries the usage of a discarded empty attempt next to the kept reply, not inside it', async () => {
  createCompletionMock
    .mockResolvedValueOnce(completion('', 'length', emptyAttemptUsage))
    .mockResolvedValueOnce(completion('Answer', 'stop', keptUsage));
  const result = await run('discarded-usage');
  expect(result.success).toBe(true);
  if (!result.success) return;
  const reply = result.value.messages[result.value.messages.length - 1];
  expect(reply.usage).toMatchObject({ promptTokens: 1100, completionTokens: 40, cacheReadTokens: 1000 });
  expect(reply.discardedUsage).toEqual({
    attempts: 1, promptTokens: 1000, completionTokens: 500, totalTokens: 1500, cacheReadTokens: 800, cacheWriteTokens: 150,
  });
});

it('adds nothing when no attempt was discarded', async () => {
  createCompletionMock.mockResolvedValueOnce(completion('Answer', 'stop', keptUsage));
  const result = await run('no-discard');
  expect(result.success && result.value.messages[result.value.messages.length - 1].discardedUsage).toBeUndefined();
});

describe('run totals', () => {
  const stateWithUsage = (message: Partial<FlujoChatMessage>) => {
    const sharedState = {} as SharedState;
    const emit = jest.fn();
    accumulateUsage(sharedState, emit, { id: 'm', role: 'assistant', content: 'x', timestamp: 1, processNodeId: 'n1', ...message } as FlujoChatMessage);
    return { sharedState, emit };
  };

  it('counts the discarded attempts in the processed total once, per node as well', () => {
    const { sharedState, emit } = stateWithUsage({
      usage: { promptTokens: 1100, completionTokens: 40, totalTokens: 1140, cacheReadTokens: 1000 },
      discardedUsage: { attempts: 2, promptTokens: 2000, completionTokens: 900, totalTokens: 2900, cacheReadTokens: 1600, cacheWriteTokens: 300 },
    });
    expect(sharedState.usage).toMatchObject({
      promptTokens: 3100, completionTokens: 940, totalTokens: 4040, cacheReadTokens: 2600, cacheWriteTokens: 300,
      byNode: { n1: { promptTokens: 3100, completionTokens: 940, totalTokens: 4040 } },
    });
    expect(emit).toHaveBeenCalledTimes(2);
  });

  it('counts what the service says that the calls cost, for the run and per node', () => {
    const { sharedState } = stateWithUsage({
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, costUsd: 0.25 },
      discardedUsage: { attempts: 1, promptTokens: 1, completionTokens: 1, totalTokens: 2, costUsd: 0.5 },
    });
    expect(sharedState.usage).toMatchObject({ costUsd: 0.75, byNode: { n1: { costUsd: 0.75 } } });
  });

  it('counts discarded attempts even when the kept reply reported no usage', () => {
    const { sharedState } = stateWithUsage({
      usageNotReported: true,
      discardedUsage: { attempts: 1, promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    });
    expect(sharedState.usage).toMatchObject({ promptTokens: 10, totalTokens: 15, unreportedCalls: 1 });
  });
});

describe('ledger', () => {
  const failed = (usage?: object) => ({
    success: false as const,
    error: { type: 'model', code: 'api_error', message: 'empty', details: { rawResponse: usage ? { usage } : {} } },
  }) as unknown as Parameters<ReturnType<typeof createDiscardedUsageLedger>['note']>[0];

  it('sums failed attempts that reported usage and ignores the others', () => {
    const ledger = createDiscardedUsageLedger();
    ledger.note(failed({ prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 }));
    ledger.note(failed());
    ledger.note(failed({ prompt_tokens: 20, completion_tokens: 3, total_tokens: 23 }));
    const kept = { success: true as const, value: { messages: [] } };
    expect(ledger.attach(kept)).toMatchObject({ value: { discardedUsage: { attempts: 2, promptTokens: 30, completionTokens: 5, totalTokens: 35 } } });
  });

  it('leaves a failed final result untouched', () => {
    const ledger = createDiscardedUsageLedger();
    ledger.note(failed({ prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }));
    const final = failed();
    expect(ledger.attach(final as never)).toBe(final);
  });
});
