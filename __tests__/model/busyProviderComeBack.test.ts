/**
 * A model step follows every provider-named wait exactly. Without a named
 * time, temporary failures get growing pauses. Both keep going until the
 * provider answers or the person presses Stop.
 */
import type { SharedState } from '@/backend/execution/flow/types';
import OpenAI from 'openai';
import Anthropic from '@anthropic-ai/sdk';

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

it('asks a busy gateway beyond the old total wait and stops only when it answers', async () => {
  for (let attempt = 0; attempt < 4; attempt++) {
    createCompletionMock.mockRejectedValueOnce(failure(429, { message: 'Too many requests', type: 'rate_limit_error' }, '600'));
  }
  createCompletionMock.mockResolvedValueOnce(answer);
  const result = await callModel('busy-429');
  expect(result.success).toBe(true);
  expect(waits).toEqual([600_000, 600_000, 600_000, 600_000]);
  expect(createCompletionMock).toHaveBeenCalledTimes(5);
  expect(retryEvents()).toHaveLength(4);
  for (const event of retryEvents()) {
    expect(event).toMatchObject({ waitingSince: expect.any(Number), retryAt: expect.any(Number) });
    expect(event).not.toHaveProperty('maxAttempts');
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

it('keeps trying a 503 without Retry-After with growing pauses', async () => {
  jest.spyOn(Math, 'random').mockReturnValue(0.5);
  for (let attempt = 0; attempt < 4; attempt++) {
    createCompletionMock.mockRejectedValueOnce(failure(503, { message: 'Service unavailable' }));
  }
  createCompletionMock.mockResolvedValueOnce(answer);
  expect((await callModel('starting-503')).success).toBe(true);
  expect(waits).toEqual([5_000, 10_000, 20_000, 40_000]);
  expect(retryEvents().every(event => !('maxAttempts' in event))).toBe(true);
  jest.restoreAllMocks();
});

it('follows a named wait exactly even when the provider also says the plan is used up', async () => {
  for (let attempt = 0; attempt < 4; attempt++) {
    createCompletionMock.mockRejectedValueOnce(failure(429, { message: 'You exceeded your current quota.', code: 'insufficient_quota' }, '30'));
  }
  createCompletionMock.mockResolvedValueOnce(answer);
  expect((await callModel('quota-429')).success).toBe(true);
  expect(waits).toEqual([30_000, 30_000, 30_000, 30_000]);
});

it('asks at once when told "now", then ever less often while that keeps being untrue, and does not end by a count', async () => {
  for (let attempt = 0; attempt < 35; attempt++) {
    createCompletionMock.mockRejectedValueOnce(failure(429, { message: 'Too many requests' }, '0'));
  }
  createCompletionMock.mockResolvedValueOnce(answer);
  expect((await callModel('busy-now')).success).toBe(true);
  expect(createCompletionMock).toHaveBeenCalledTimes(36);
  expect(waits.slice(0, 9)).toEqual([0, 1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
  expect(waits.at(-1)).toBe(60_000);
});

it('waits for an AI whose address cannot be reached, with the error the real client throws', async () => {
  const unreachable = Object.assign(new Error('getaddrinfo ENOTFOUND api.example.test'), { code: 'ENOTFOUND' });
  createCompletionMock
    .mockRejectedValueOnce(new OpenAI.APIConnectionError({ message: 'Connection error.', cause: new TypeError('fetch failed', { cause: unreachable }) }))
    .mockRejectedValueOnce(new Anthropic.APIConnectionError({ message: 'Connection error.' }))
    .mockResolvedValueOnce(answer);
  expect((await callModel('unreachable')).success).toBe(true);
  expect(waits).toHaveLength(2);
  expect(retryEvents().map((event) => event.failure.category)).toEqual(['provider_failure', 'provider_failure']);
});

it('shows the real error at once when no wait can make the connection work', async () => {
  const expired = Object.assign(new Error('certificate has expired'), { code: 'CERT_HAS_EXPIRED' });
  createCompletionMock.mockRejectedValue(new OpenAI.APIConnectionError({ message: 'Connection error.', cause: new TypeError('fetch failed', { cause: expired }) }));
  expect((await callModel('expired-certificate')).success).toBe(false);
  expect(waits).toEqual([]);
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
