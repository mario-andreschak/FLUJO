/**
 * A reply that ends at the output cap with no answer is not replayed unchanged:
 * every identical attempt is billed in full and runs out the same way.
 */
import type { SharedState } from '@/backend/execution/flow/types';
import type OpenAI from 'openai';
import type { Result } from '@/backend/execution/flow/errors';
import {
  EMPTY_LENGTH_COMPLETION_REASON,
  planEmptyLengthRecovery,
  type EmptyLengthRecovery,
} from '@/backend/execution/flow/handlers/emptyCompletionRecovery';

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

jest.mock('@/backend/execution/flow/engine/ExecutionEventBus', () => ({
  executionEventBus: { emitterFor: () => jest.fn() },
}));

const conversationStates = FlowExecutor.conversationStates as Map<string, SharedState>;

const failure = (details: Record<string, unknown>) =>
  ({ success: false, error: { type: 'model', code: 'api_error', message: 'empty', details } }) as unknown as Result<unknown>;

const emptyLength = (completionTokens: number) =>
  failure({ reason: EMPTY_LENGTH_COMPLETION_REASON, rawResponse: { usage: { completion_tokens: completionTokens } } });

describe('planEmptyLengthRecovery', () => {
  const anthropic = { provider: 'anthropic', adapter: 'anthropic', reasoningEffort: 'xhigh', maxTokens: 1500 } as const;

  it('lowers the thinking level of a model whose cap the user set', () => {
    const recovery: EmptyLengthRecovery = {};
    expect(planEmptyLengthRecovery(emptyLength(1500), anthropic, false, recovery)).toBe('continue');
    expect(recovery).toEqual({ reasoningEffort: 'medium' });
    expect(planEmptyLengthRecovery(emptyLength(1500), anthropic, false, recovery)).toBe('continue');
    expect(recovery.reasoningEffort).toBe('low');
  });

  it('raises a cap nobody configured before it touches the thinking level', () => {
    const recovery: EmptyLengthRecovery = {};
    const model = { ...anthropic, maxTokens: undefined };
    expect(planEmptyLengthRecovery(emptyLength(8192), model, true, recovery)).toBe('continue');
    expect(recovery).toEqual({ maxTokens: 16384 });
  });

  it('lowers the thinking level once the default cap is already the largest', () => {
    const recovery: EmptyLengthRecovery = {};
    const model = { ...anthropic, maxTokens: undefined };
    expect(planEmptyLengthRecovery(emptyLength(64_000), model, true, recovery)).toBe('continue');
    expect(recovery).toEqual({ reasoningEffort: 'medium' });
  });

  it('allows one plain retry when nothing is left to change, then stops', () => {
    const recovery: EmptyLengthRecovery = {};
    const model = { ...anthropic, reasoningEffort: 'low' } as const;
    expect(planEmptyLengthRecovery(emptyLength(1500), model, false, recovery)).toBe('continue');
    expect(planEmptyLengthRecovery(emptyLength(1500), model, false, recovery)).toBe('stop');
    expect(recovery.exhausted).toBe(true);
  });

  it('turns reasoning off for OpenRouter and never stops that loop', () => {
    const recovery: EmptyLengthRecovery = {};
    const model = { provider: 'openrouter', adapter: 'openai', maxTokens: 256 } as const;
    expect(planEmptyLengthRecovery(emptyLength(256), model, false, recovery)).toBe('continue');
    expect(recovery).toEqual({ disableReasoning: true });
  });

  it('ignores replies that are not an empty length stop', () => {
    const recovery: EmptyLengthRecovery = {};
    const other = failure({ reason: 'other' });
    expect(planEmptyLengthRecovery(other, anthropic, false, recovery)).toBe('continue');
    expect(recovery).toEqual({});
  });
});

describe('ModelHandler with a user-set Anthropic cap', () => {
  const completion = (content: string, finishReason: 'stop' | 'length') => ({
    completion: {
      id: 'chatcmpl-test', object: 'chat.completion', created: 1, model: 'claude-test',
      choices: [{ index: 0, finish_reason: finishReason, logprobs: null, message: { role: 'assistant', content, refusal: null } }],
      usage: { prompt_tokens: 700, completion_tokens: 1500, total_tokens: 2200 } satisfies OpenAI.CompletionUsage,
    },
  });

  const run = (conversationId: string, reasoningEffort: string) => {
    getModelMock.mockResolvedValue({
      id: 'model-1', name: 'claude-test', provider: 'anthropic', adapter: 'anthropic', maxTokens: 1500, reasoningEffort,
    });
    conversationStates.set(conversationId, {
      trackingInfo: { executionId: 'e1', startTime: 1, nodeExecutionTracker: [] }, messages: [], flowId: 'flow-1',
      conversationId, status: 'running', title: 'Test', createdAt: 1, updatedAt: 1,
    } as unknown as SharedState);
    return ModelHandler.callModel({
      modelId: 'model-1', prompt: 'Respond.', messages: [{ role: 'user', content: 'Respond.', id: 'u1', timestamp: 1 }],
      nodeName: 'Node', nodeId: 'node-1', conversationId,
    } as Parameters<typeof ModelHandler.callModel>[0]);
  };

  beforeEach(() => {
    conversationStates.clear();
    createCompletionMock.mockReset();
    getModelMock.mockReset();
    resolveKeyMock.mockReset().mockResolvedValue('sk-ant-test');
  });

  it('answers on the retry that asks for less thinking and counts the empty attempt', async () => {
    createCompletionMock
      .mockResolvedValueOnce(completion('', 'length'))
      .mockResolvedValueOnce(completion('Answer', 'stop'));
    const result = await run('lower-effort', 'xhigh');
    expect(result.success).toBe(true);
    expect(createCompletionMock.mock.calls[0][0].reasoningEffortForRecovery).toBeUndefined();
    expect(createCompletionMock.mock.calls[1][0]).toMatchObject({ reasoningEffortForRecovery: 'medium', maxTokens: 1500 });
    if (result.success) expect(result.value.messages[result.value.messages.length - 1].discardedUsage?.attempts).toBe(1);
  });

  it('gives up after one plain retry when the thinking level is already the lowest', async () => {
    createCompletionMock.mockResolvedValue(completion('', 'length'));
    const result = await run('nothing-left', 'low');
    expect(result.success).toBe(false);
    expect(createCompletionMock).toHaveBeenCalledTimes(2);
  });
});
