/**
 * Tests for the "AI decides" poll evaluator in both flavors — llm-gate (one
 * pinned-model completion) and flow-gate (one ephemeral checker-flow run):
 * change-gated checks, daily budget, verdict parsing (fail-closed on
 * garbage), and error handling. The model service, completion adapter, and
 * runFlow are mocked at the module boundaries the evaluator lazy-imports.
 */
import { evaluateAiGate, evaluateTriggerAiGate, parseVerdict } from '@/backend/services/scheduler/triggers/llmGate';
import { hashResult } from '@/backend/services/scheduler/triggers/pollEvaluators';
import type { PlannedExecutionState } from '@/shared/types/plannedExecution';

const createCompletionMock = jest.fn();
const getModelMock = jest.fn();
const loadModelsMock = jest.fn();
const resolveKeyMock = jest.fn();
const runFlowMock = jest.fn();

jest.mock('@/backend/services/model', () => ({
  modelService: {
    getModel: (...args: unknown[]) => getModelMock(...args),
    loadModels: () => loadModelsMock(),
    resolveAndDecryptApiKey: (...args: unknown[]) => resolveKeyMock(...args),
  },
}));

jest.mock('@/backend/services/model/adapters', () => ({
  getCompletionAdapter: () => ({
    createCompletion: (...args: unknown[]) => createCompletionMock(...args),
  }),
}));

jest.mock('@/backend/execution/flow/runFlow', () => ({
  runFlow: (...args: unknown[]) => runFlowMock(...args),
}));

const gateConfig = (overrides: Record<string, unknown> = {}) => ({
  mode: 'llm-gate' as const,
  condition: 'any email mentions an invoice',
  modelId: 'model-1',
  ...overrides,
});

const modelAnswer = (text: string) => ({
  completion: { choices: [{ message: { content: text } }] },
});

const today = new Date().toISOString().slice(0, 10);

beforeEach(() => {
  getModelMock.mockReset().mockResolvedValue({ id: 'model-1', name: 'small', ApiKey: 'enc' });
  loadModelsMock.mockReset().mockResolvedValue([{ id: 'model-1' }]);
  resolveKeyMock.mockReset().mockResolvedValue('test-key');
  createCompletionMock.mockReset().mockResolvedValue(modelAnswer('{"fire": true, "reason": "invoice found"}'));
});

describe('shared trigger condition', () => {
  it.each(['schedule', 'schedule-catchup', 'webhook', 'file', 'mcp-poll', 'url-watch', 'flow-event'])(
    'checks the first %s event immediately, including repeated identical payloads',
    async kind => {
      const event = { kind, context: { invoice: true } };
      expect(await evaluateTriggerAiGate(event, gateConfig())).toEqual({ fire: true, reason: 'invoice found' });
      await evaluateTriggerAiGate(event, gateConfig());
      expect(createCompletionMock).toHaveBeenCalledTimes(2);
      const request = createCompletionMock.mock.calls[0][0];
      expect(request.messages[1].content).toContain(kind);
      expect(request.messages[1].content).toContain('invoice');
    },
  );

  it('preserves a negative verdict and rejects malformed answers', async () => {
    createCompletionMock.mockResolvedValueOnce(modelAnswer('{"fire":false,"reason":"not relevant"}'));
    expect(await evaluateTriggerAiGate({}, gateConfig())).toEqual({ fire: false, reason: 'not relevant' });
    createCompletionMock.mockResolvedValueOnce(modelAnswer('probably yes'));
    await expect(evaluateTriggerAiGate({}, gateConfig())).rejects.toThrow(/unreadable/);
  });

  it('passes event context and increasing chain depth to a checker flow', async () => {
    runFlowMock.mockResolvedValueOnce({ status: 'completed', outputText: '{"fire":true,"reason":"verified"}' });
    const verdict = await evaluateTriggerAiGate({ kind: 'webhook', context: { priority: 'high' } }, {
      mode: 'flow-gate', flowId: 'checker', condition: 'priority is high',
    }, 4);
    expect(verdict.fire).toBe(true);
    expect(runFlowMock).toHaveBeenLastCalledWith(expect.objectContaining({
      flowId: 'checker', mode: 'ephemeral', source: 'trigger', chainDepth: 5,
      prompt: expect.stringContaining('priority'),
    }));
  });
});

describe('parseVerdict', () => {
  it.each([
    ['{"fire": true, "reason": "x"}', { fire: true, reason: 'x' }],
    ['Sure! ```json\n{"fire": false, "reason": "nothing"}\n```', { fire: false, reason: 'nothing' }],
    ['{"fire": "yes"}', null], // fire must be a boolean
    ['no json at all', null],
    ['{broken', null],
  ])('%s', (text, expected) => {
    expect(parseVerdict(text as string)).toEqual(expected);
  });
});

describe('evaluateLlmGate', () => {
  it.each(['antigravity-cli', undefined])('uses local authentication for an Antigravity CLI gate with adapter %s', async adapter => {
    getModelMock.mockResolvedValue({ id: 'model-1', name: 'default', provider: 'antigravity-cli', adapter, ApiKey: '' });
    resolveKeyMock.mockResolvedValue(null);
    const result = await evaluateAiGate({ v: 2 }, gateConfig(), { lastHash: hashResult({ v: 1 }) });
    expect(result.fire).toBe(true);
    expect(createCompletionMock).toHaveBeenCalledWith(expect.objectContaining({ apiKey: '' }));
  });

  it('rejects a failed Antigravity CLI key binding instead of using the local account for a gate', async () => {
    getModelMock.mockResolvedValue({ id: 'model-1', name: 'default', provider: 'antigravity-cli', adapter: 'antigravity-cli', ApiKey: '${env:MISSING_KEY}' });
    resolveKeyMock.mockResolvedValue(null);
    const result = await evaluateAiGate({ v: 2 }, gateConfig(), { lastHash: hashResult({ v: 1 }) });
    expect(result.fire).toBe(false);
    expect(result.error).toBe('Could not resolve the AI-check model API key');
    expect(createCompletionMock).not.toHaveBeenCalled();
  });

  it('still requires an API key for a native Gemini gate', async () => {
    getModelMock.mockResolvedValue({ id: 'model-1', name: 'gemini-2.5-flash', provider: 'gemini', adapter: 'gemini', ApiKey: '' });
    resolveKeyMock.mockResolvedValue(null);
    const result = await evaluateAiGate({ v: 2 }, gateConfig(), { lastHash: hashResult({ v: 1 }) });
    expect(result.fire).toBe(false);
    expect(result.error).toBe('Could not resolve the AI-check model API key');
    expect(createCompletionMock).not.toHaveBeenCalled();
  });

  it('primes on first poll without calling the model', async () => {
    const result = await evaluateAiGate({ v: 1 }, gateConfig(), {});
    expect(result.fire).toBe(false);
    expect(result.newState.lastHash).toBe(hashResult({ v: 1 }));
    expect(createCompletionMock).not.toHaveBeenCalled();
  });

  it('skips the model when the result is unchanged', async () => {
    const state: PlannedExecutionState = { lastHash: hashResult({ v: 1 }) };
    const result = await evaluateAiGate({ v: 1 }, gateConfig(), state);
    expect(result.fire).toBe(false);
    expect(createCompletionMock).not.toHaveBeenCalled();
  });

  it('consults the model on change and fires on a positive verdict', async () => {
    const state: PlannedExecutionState = { lastHash: hashResult({ v: 1 }) };
    const result = await evaluateAiGate({ v: 2 }, gateConfig(), state);

    expect(createCompletionMock).toHaveBeenCalledTimes(1);
    const input = createCompletionMock.mock.calls[0][0];
    expect(input.temperature).toBe(0);
    expect(input.messages[1].content).toContain('any email mentions an invoice');
    expect(input.messages[1].content).toContain('"v": 2');

    expect(result.fire).toBe(true);
    expect(result.summary).toBe('AI condition met');
    expect((result.context as { aiReason: string }).aiReason).toBe('invoice found');
    expect(result.newState.lastHash).toBe(hashResult({ v: 2 }));
    expect(result.newState.llmCallsDay).toBe(today);
    expect(result.newState.llmCallsCount).toBe(1);
  });

  it('does not fire on a negative verdict but still advances state', async () => {
    createCompletionMock.mockResolvedValue(modelAnswer('{"fire": false, "reason": "nothing new"}'));
    const state: PlannedExecutionState = { lastHash: hashResult({ v: 1 }), llmCallsDay: today, llmCallsCount: 3 };
    const result = await evaluateAiGate({ v: 2 }, gateConfig(), state);
    expect(result.fire).toBe(false);
    expect(result.error).toBeUndefined();
    expect(result.newState.llmCallsCount).toBe(4);
    expect(result.newState.lastHash).toBe(hashResult({ v: 2 }));
  });

  it('fails closed on unparseable model output', async () => {
    createCompletionMock.mockResolvedValue(modelAnswer('I think you should probably run it!'));
    const state: PlannedExecutionState = { lastHash: hashResult({ v: 1 }) };
    const result = await evaluateAiGate({ v: 2 }, gateConfig(), state);
    expect(result.fire).toBe(false);
    expect(result.error).toMatch(/unreadable answer/);
    // The call still counts against the budget.
    expect(result.newState.llmCallsCount).toBe(1);
  });

  it('enforces the daily budget and resets it on day rollover', async () => {
    const state: PlannedExecutionState = {
      lastHash: hashResult({ v: 1 }),
      llmCallsDay: today,
      llmCallsCount: 2,
    };
    const capped = await evaluateAiGate({ v: 2 }, gateConfig({ maxCallsPerDay: 2 }), state);
    expect(capped.fire).toBe(false);
    expect(capped.error).toMatch(/budget reached/);
    expect(capped.newState.lastHash).toBeUndefined();
    expect(createCompletionMock).not.toHaveBeenCalled();

    // Yesterday's spend does not count today.
    const yesterdayState: PlannedExecutionState = {
      lastHash: hashResult({ v: 1 }),
      llmCallsDay: '2020-01-01',
      llmCallsCount: 999,
    };
    const fresh = await evaluateAiGate({ v: 2 }, gateConfig({ maxCallsPerDay: 2 }), yesterdayState);
    expect(createCompletionMock).toHaveBeenCalledTimes(1);
    expect(fresh.newState.llmCallsCount).toBe(1);
  });

  it('lets another AI check while the chosen one is deleted, as it does for agents', async () => {
    getModelMock.mockResolvedValue(null);
    const other = { id: 'other', name: 'other', ApiKey: 'enc' };
    loadModelsMock.mockResolvedValue([other]);
    expect(await evaluateAiGate({ v: 2 }, gateConfig(), { lastHash: hashResult({ v: 1 }) })).toMatchObject({ fire: true });
    expect(createCompletionMock).toHaveBeenCalledWith(expect.objectContaining({ model: other }));
  });

  it('asks no other AI when the chosen one is here but may not answer', async () => {
    getModelMock.mockResolvedValue(null);
    loadModelsMock.mockResolvedValue([{ id: 'model-1' }, { id: 'other', name: 'other', ApiKey: 'enc' }]);
    expect(await evaluateAiGate({ v: 2 }, gateConfig(), { lastHash: hashResult({ v: 1 }) })).toMatchObject({ fire: false, error: expect.any(String) });
    expect(createCompletionMock).not.toHaveBeenCalled();
  });

  it('reports a missing model as a trigger error without firing', async () => {
    loadModelsMock.mockResolvedValue([]);
    const state: PlannedExecutionState = { lastHash: hashResult({ v: 1 }) };
    const result = await evaluateAiGate({ v: 2 }, gateConfig(), state);
    expect(result.fire).toBe(false);
    expect(result.error).toMatch(/no longer exists/);
  });

  it('denies an owner-bound model without resolving a key or advancing the result hash', async () => {
    getModelMock.mockResolvedValueOnce({
      id: 'model-1', name: 'bound', ApiKey: '', ownerCredentialBinding: null,
    });
    const state: PlannedExecutionState = { lastHash: hashResult({ v: 1 }) };
    const result = await evaluateAiGate({ v: 2 }, gateConfig(), state);

    expect(result.fire).toBe(false);
    expect(result.error).toMatch(/authorized model-step transport/i);
    expect(result.newState.lastHash).toBe(hashResult({ v: 2 }));
    expect(createCompletionMock).not.toHaveBeenCalled();
  });

  it('keeps the change pending (lastHash unmoved) when the completion call throws', async () => {
    createCompletionMock.mockRejectedValue(new Error('provider 500'));
    const oldHash = hashResult({ v: 1 });
    const state: PlannedExecutionState = { lastHash: oldHash };
    const result = await evaluateAiGate({ v: 2 }, gateConfig(), state);
    expect(result.fire).toBe(false);
    expect(result.error).toMatch(/provider 500/);
    // lastHash not advanced → the same change is re-judged next poll.
    expect(result.newState.lastHash).toBeUndefined();
  });
});

describe('evaluateAiGate (flow-gate)', () => {
  const flowGateConfig = (overrides: Record<string, unknown> = {}) => ({
    mode: 'flow-gate' as const,
    condition: 'the deployment finished successfully',
    flowId: 'checker-flow',
    ...overrides,
  });

  beforeEach(() => {
    runFlowMock.mockReset().mockResolvedValue({
      status: 'completed',
      outputText: 'Verdict: {"fire": true, "reason": "deploy done"}',
    });
  });

  it('runs the checker flow headlessly with the condition + verdict contract', async () => {
    const state: PlannedExecutionState = { lastHash: hashResult({ v: 1 }) };
    const result = await evaluateAiGate({ v: 2 }, flowGateConfig(), state);

    expect(runFlowMock).toHaveBeenCalledTimes(1);
    const input = runFlowMock.mock.calls[0][0];
    expect(input.flowId).toBe('checker-flow');
    expect(input.source).toBe('trigger');
    expect(input.mode).toBe('ephemeral');
    expect(input.requireApproval).toBe(false);
    expect(input.userTurn).toBe(true);
    expect(input.prompt).toContain('the deployment finished successfully');
    expect(input.prompt).toContain('"v": 2');
    expect(input.prompt).toContain('"fire": true|false');

    expect(result.fire).toBe(true);
    expect(result.summary).toBe('Flow condition met');
    expect((result.context as { aiReason: string }).aiReason).toBe('deploy done');
    expect(result.newState.llmCallsCount).toBe(1);
    // The model path was never touched.
    expect(createCompletionMock).not.toHaveBeenCalled();
  });

  it('does not consult the flow when the result is unchanged', async () => {
    const state: PlannedExecutionState = { lastHash: hashResult({ v: 1 }) };
    await evaluateAiGate({ v: 1 }, flowGateConfig(), state);
    expect(runFlowMock).not.toHaveBeenCalled();
  });

  it('fails closed when the flow errors, keeping the change pending', async () => {
    runFlowMock.mockResolvedValue({ status: 'error', error: { message: 'node exploded' } });
    const oldHash = hashResult({ v: 1 });
    const result = await evaluateAiGate({ v: 2 }, flowGateConfig(), { lastHash: oldHash });
    expect(result.fire).toBe(false);
    expect(result.error).toMatch(/node exploded/);
    expect(result.newState.lastHash).toBeUndefined();
  });

  it('fails closed on an unparseable flow answer', async () => {
    runFlowMock.mockResolvedValue({ status: 'completed', outputText: 'All looks good to me!' });
    const result = await evaluateAiGate({ v: 2 }, flowGateConfig(), { lastHash: hashResult({ v: 1 }) });
    expect(result.fire).toBe(false);
    expect(result.error).toMatch(/unreadable answer/);
  });

  it('shares the daily budget', async () => {
    const state: PlannedExecutionState = {
      lastHash: hashResult({ v: 1 }),
      llmCallsDay: today,
      llmCallsCount: 1,
    };
    const capped = await evaluateAiGate({ v: 2 }, flowGateConfig({ maxCallsPerDay: 1 }), state);
    expect(capped.fire).toBe(false);
    expect(capped.error).toMatch(/budget reached/);
    expect(runFlowMock).not.toHaveBeenCalled();
  });
});
