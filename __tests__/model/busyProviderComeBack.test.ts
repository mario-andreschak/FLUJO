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
import { A2AModelError } from '@/backend/services/model/adapters/a2aAdapter';
import { antigravityProblem } from '@/backend/services/model/adapters/antigravityAcpErrors';
import { codexTurnFailure } from '@/backend/services/model/adapters/codexProtocol';
import { FallbackRoutingError } from '@/backend/services/model/adapters/fallbackAdapter';
import { FleetModelError } from '@/backend/services/model/adapters/fleetModelError';
import type { ModelRouteReceipt } from '@/shared/types/model/fallbackPolicy';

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

it('names the service of an AI that answers with an error, and none when a list of AIs was asked', async () => {
  createCompletionMock.mockRejectedValue(failure(402, { message: 'Insufficient credits' }));
  getModelMock.mockResolvedValue({ id: 'model-1', name: 'test-model', provider: 'openrouter' });
  expect(await callModel('no-credit')).toMatchObject({ success: false, error: { details: { provider: 'openrouter', status: 402 } } });
  getModelMock.mockResolvedValue({ id: 'model-1', name: 'test-model', provider: 'openrouter', fallbackPolicy: { models: [] } });
  expect((await callModel('no-credit-in-a-list') as { error: { details?: object } }).error.details).not.toHaveProperty('provider');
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

const codexFailure = (kind: string) => {
  const { message, ...facts } = codexTurnFailure({ codexErrorInfo: kind });
  return Object.assign(new Error(message), facts);
};
const fleetFailure = (status: number, code: string) => new FleetModelError('It did not answer.', { code: 'run-failed', machineName: 'office' }, status, code);
const listFailure = (outcome: ModelRouteReceipt['attempts'][number]['outcome']) =>
  new FallbackRoutingError({ policyId: 'model-1', attempts: [{ modelId: 'a', outcome: 'incompatible' }, { modelId: 'b', outcome }] });
const openAi = { provider: 'openai' };
const codex = { provider: 'openai', adapter: 'codex-cli' };
const antigravity = { provider: 'gemini', adapter: 'antigravity-cli' };
const fleet = { provider: 'fleet', adapter: 'fleet' };
const list = { provider: 'openai', fallbackPolicy: { modelIds: ['a', 'b'] } };

it.each([
  ['a plain error 500', openAi, failure(500, { message: 'Internal error' })],
  ['an error 502 inside an answer that was delivered', openAi, { completion: { error: { code: 502, message: 'Provider returned error' } } }],
  ['Codex that is overloaded', codex, codexFailure('serverOverloaded')],
  ['Codex with a problem on its side', codex, codexFailure('internalServerError')],
  ['Codex without a connection', codex, codexFailure('responseStreamDisconnected')],
  ['Antigravity without a network', antigravity, antigravityProblem('network')],
  ['Antigravity that Google keeps waiting', antigravity, antigravityProblem('rate_limited')],
  ['a linked machine that is off', fleet, fleetFailure(502, 'PEER_UNREACHABLE')],
  ['a linked machine whose clock is wrong for a moment', fleet, fleetFailure(401, 'CLOCK_SKEW')],
  ['a linked machine whose AI is busy', fleet, fleetFailure(503, 'model_failed')],
  ['a list of AIs that are all busy', list, listFailure('failed')],
  ['a list of AIs that are all resting', list, listFailure('cooldown')],
  ['a list that does not go on to its next AI when one is busy', list, failure(429, { message: 'Too many requests' })],
])('waits for %s and tries again', async (_what, model, problem) => {
  getModelMock.mockResolvedValue({ id: 'model-1', name: 'test-model', ...model });
  const answers = [problem, problem, answer];
  createCompletionMock.mockImplementation(async () => {
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next;
  });
  expect((await callModel('passing')).success).toBe(true);
  expect(createCompletionMock).toHaveBeenCalledTimes(3);
  expect(retryEvents()).toHaveLength(2);
});

it.each([
  ['Codex that is not signed in', codex, codexFailure('unauthorized')],
  ['a Codex plan that is used up', codex, codexFailure('usageLimitExceeded')],
  ['a missing Antigravity program', antigravity, antigravityProblem('agy_missing')],
  ['an account Google refuses', antigravity, antigravityProblem('google_refused')],
  ['a machine that is no longer linked', fleet, fleetFailure(403, 'NOT_LINKED')],
  ['a machine whose keys are locked', fleet, fleetFailure(503, 'KEY_STORE_LOCKED')],
  ['a list of AIs of which none may answer', list, listFailure('needs_api_key')],
  ['an outside agent, which may have begun', { provider: 'a2a', adapter: 'a2a', a2a: { peerId: 'p' } }, new A2AModelError('It did not answer.', 503, 'a2a_agent_unreachable')],
])('says at once what is wrong with %s', async (_what, model, problem) => {
  getModelMock.mockResolvedValue({ id: 'model-1', name: 'test-model', ...model });
  createCompletionMock.mockRejectedValue(problem);
  expect((await callModel('for-good')).success).toBe(false);
  expect(createCompletionMock).toHaveBeenCalledTimes(1);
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
