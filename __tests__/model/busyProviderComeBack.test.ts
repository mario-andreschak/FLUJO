/**
 * A model step on a busy gateway (a 429 or 503 that says when to come back with
 * Retry-After) waits as often as the gateway asks, up to half an hour in all,
 * instead of failing after a few short tries. Helpers run the same model step,
 * so they wait too instead of ending with no answer. Without a Retry-After, and
 * for credit or usage-limit wording, the earlier rules stay.
 */
import type { SharedState } from '@/backend/execution/flow/types';
import OpenAI from 'openai';

jest.mock('@/backend/execution/flow/FlowExecutor', () => ({
  FlowExecutor: { conversationStates: new Map() },
}));

const getModelMock = jest.fn();
jest.mock('@/backend/services/model', () => ({
  modelService: {
    getModel: (...args: unknown[]) => getModelMock(...(args as [])),
    resolveAndDecryptApiKey: async () => 'sk-test',
  },
}));

const createCompletionMock = jest.fn();
jest.mock('@/backend/services/model/adapters', () => ({
  getCompletionAdapter: () => ({ createCompletion: createCompletionMock }),
}));

const waits: number[] = [];
/** The wait (counted from 1) during which the person presses Stop; 0 for never. */
let stopDuringWait = 0;
jest.mock('@/backend/execution/flow/retryAfter', () => ({
  ...jest.requireActual('@/backend/execution/flow/retryAfter'),
  waitForRetryWindow: async (delayMs: number) => {
    waits.push(delayMs);
    return waits.length === stopDuringWait ? 'aborted' : 'ready';
  },
}));

const emitMock = jest.fn();
jest.mock('@/backend/execution/flow/engine/ExecutionEventBus', () => ({
  executionEventBus: { emitterFor: () => emitMock },
}));

import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { ModelHandler } from '@/backend/execution/flow/handlers/ModelHandler';
import { COME_BACK_WAIT_BUDGET_MS } from '@/backend/execution/flow/retryAfter';

const conversationStates = FlowExecutor.conversationStates as Map<string, SharedState>;

const answer = {
  completion: {
    id: 'chatcmpl-test', object: 'chat.completion', created: 1, model: 'test-model',
    choices: [{ index: 0, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content: 'Done', refusal: null } }],
  },
};

const failure = (status: number, body: Record<string, unknown>, retryAfter?: string) =>
  new OpenAI.APIError(status, body, undefined, new Headers(retryAfter === undefined ? {} : { 'retry-after': retryAfter }));

const callModel = (conversationId: string) => {
  conversationStates.set(conversationId, {
    trackingInfo: { executionId: 'e1', startTime: 1, nodeExecutionTracker: [] },
    messages: [], flowId: 'flow-1', conversationId, status: 'running', title: 'Test', createdAt: 1, updatedAt: 1,
  } as unknown as SharedState);
  return ModelHandler.callModel({
    modelId: 'model-1',
    prompt: 'Respond.',
    messages: [{ role: 'user', content: 'Respond.', id: 'u1', timestamp: 1 }],
    nodeName: 'Node',
    nodeId: 'node-1',
    conversationId,
  } as Parameters<typeof ModelHandler.callModel>[0]);
};

const retryEvents = () => emitMock.mock.calls.map(([event]) => event).filter((event) => event?.type === 'recovery:retry');

beforeEach(() => {
  waits.length = 0;
  stopDuringWait = 0;
  emitMock.mockReset();
  conversationStates.clear();
  createCompletionMock.mockReset();
  getModelMock.mockReset().mockResolvedValue({ id: 'model-1', name: 'test-model', provider: 'openai' });
});

it('asks a busy gateway again each time it says, until the waits reach half an hour', async () => {
  createCompletionMock.mockRejectedValue(failure(429, { message: 'Too many requests', type: 'rate_limit_error' }, '600'));
  const result = await callModel('busy-429');
  expect(result.success).toBe(false);
  expect(waits).toEqual([600_000, 600_000, 600_000]);
  expect(waits.reduce((sum, wait) => sum + wait, 0)).toBe(COME_BACK_WAIT_BUDGET_MS);
  expect(createCompletionMock).toHaveBeenCalledTimes(4);
  expect(retryEvents()).toHaveLength(3);
  for (const event of retryEvents()) {
    expect(event.maxAttempts).toBeUndefined();
    expect(event.failure).toMatchObject({ category: 'rate_limit', status: 429 });
  }
});

it('follows a 503 that says when to come back past the old 40-second limit, then answers', async () => {
  createCompletionMock
    .mockRejectedValueOnce(failure(503, { message: 'The model is busy' }, '300'))
    .mockRejectedValueOnce(failure(503, { message: 'The model is busy' }, '300'))
    .mockRejectedValueOnce(failure(503, { message: 'The model is busy' }, '300'))
    .mockRejectedValueOnce(failure(503, { message: 'The model is busy' }, '300'))
    .mockResolvedValueOnce(answer);
  const result = await callModel('busy-503');
  expect(result.success).toBe(true);
  expect(waits).toEqual([300_000, 300_000, 300_000, 300_000]);
  expect(retryEvents()[0].failure).toMatchObject({ category: 'provider_failure', status: 503 });
});

it('keeps the three short waits for a 503 without a Retry-After', async () => {
  createCompletionMock.mockRejectedValue(failure(503, { message: 'Service unavailable' }));
  expect((await callModel('starting-503')).success).toBe(false);
  expect(waits).toEqual([5_000, 15_000, 40_000]);
  expect(retryEvents().map(event => event.maxAttempts)).toEqual([4, 4, 4]);
});

it('keeps the earlier rule for used-up credits even with a Retry-After', async () => {
  createCompletionMock.mockRejectedValue(failure(429, { message: 'You exceeded your current quota.', code: 'insufficient_quota' }, '30'));
  expect((await callModel('quota-429')).success).toBe(false);
  expect(waits).toEqual([30_000, 30_000, 30_000]);
  expect(retryEvents().map(event => event.maxAttempts)).toEqual([4, 4, 4]);
});

it('asks a gateway that keeps saying "now" 35 times in the half hour, with a growing wait, not 1,800 times', async () => {
  createCompletionMock.mockRejectedValue(failure(429, { message: 'Too many requests' }, '0'));
  expect((await callModel('busy-now')).success).toBe(false);
  expect(createCompletionMock).toHaveBeenCalledTimes(35);
  expect(waits.slice(0, 8)).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
  expect(waits.reduce((sum, wait) => sum + wait, 0)).toBeLessThanOrEqual(COME_BACK_WAIT_BUDGET_MS);
});

it('Stop during a come-back wait ends the call at once and never asks the model again', async () => {
  createCompletionMock.mockRejectedValue(failure(503, { message: 'The model is busy' }, '600'));
  stopDuringWait = 2;
  const result = await callModel('busy-stop');
  expect(result.success).toBe(false);
  expect(result.success ? undefined : result.error.code).toBe('cancelled');
  expect(waits).toEqual([600_000, 600_000]);
  expect(createCompletionMock).toHaveBeenCalledTimes(2);
});
