/** @jest-environment node */
import {
  __resetRequestCapabilityNegotiation,
  budgetToEffort,
  nearestEffortLevel,
  resolveRequestedThinking,
  withRequestedCapabilities,
} from '@/backend/services/model/adapters/requestCapabilities';
import { modelHasStructuredOutput } from '@/backend/execution/flow/helperAgents/startHelper';
import type { Model } from '@/shared/types/model';
import type { CompletionAdapter, CompletionInput } from '@/backend/services/model/adapters/types';

function makeModel(overrides: Partial<Model>): Model {
  return {
    id: 'test-model',
    name: 'test-model',
    ApiKey: '',
    promptTemplate: '',
    ...overrides,
  };
}

describe('requestCapabilities', () => {
  beforeEach(() => {
    __resetRequestCapabilityNegotiation();
  });

  it('keeps modelHasStructuredOutput untouched so internal helpers only use native schemas where verified', () => {
    expect(modelHasStructuredOutput({ adapter: 'codex-cli' })).toBe(true);
    expect(modelHasStructuredOutput({ adapter: 'openai', supportedParameters: ['structured_outputs'] })).toBe(true);
    expect(modelHasStructuredOutput({ adapter: 'openai-responses', supportedParameters: ['structured_outputs'] })).toBe(true);
    expect(modelHasStructuredOutput({ adapter: 'openai', supportedParameters: ['response_format'] })).toBe(false);
    expect(modelHasStructuredOutput({ adapter: 'anthropic' })).toBe(false);
    expect(modelHasStructuredOutput({ adapter: 'gemini' })).toBe(false);
    expect(modelHasStructuredOutput({ adapter: 'claude-cli' })).toBe(false);
  });

  it('picks exact or nearest supported effort level and converts token budgets to effort levels', () => {
    expect(nearestEffortLevel('xhigh', ['low', 'medium', 'high'])).toBe('high');
    expect(nearestEffortLevel('ultra', ['low', 'medium', 'high', 'xhigh', 'max'])).toBe('max');
    expect(nearestEffortLevel('minimal', ['low', 'medium', 'high'])).toBe('low');
    expect(nearestEffortLevel('off', ['none', 'low', 'high'])).toBe('none');
    expect(nearestEffortLevel('none', ['off', 'low', 'high'])).toBe('off');
    expect(nearestEffortLevel('medium', ['off', 'low', 'high'])).toBe('high');
    expect(nearestEffortLevel('custom-deep', ['custom-fast', 'custom-deep'])).toBe('custom-deep');
    expect(nearestEffortLevel('unrecognized', ['low', 'medium', 'high'])).toBeUndefined();

    expect(budgetToEffort(1024)).toBe('low');
    expect(budgetToEffort(4096)).toBe('medium');
    expect(budgetToEffort(16000)).toBe('high');
    expect(budgetToEffort(32000)).toBe('xhigh');
  });

  it('resolves thinking across Gemini, Codex, Claude CLI, Antigravity CLI, OpenRouter Agent and Anthropic generations', () => {
    const gemini3 = makeModel({ provider: 'gemini', adapter: 'gemini', name: 'gemini-3.5-flash' });
    expect(resolveRequestedThinking(gemini3, { kind: 'effort', effort: 'xhigh', param: 'reasoning.effort' })).toMatchObject({
      sentThinking: true,
      ignoredSettings: [],
      model: expect.objectContaining({ thinkingLevel: 'high' }),
    });

    const gemini2 = makeModel({ provider: 'gemini', adapter: 'gemini', name: 'gemini-2.0-flash' });
    expect(resolveRequestedThinking(gemini2, { kind: 'effort', effort: 'high', param: 'reasoning.effort' })).toMatchObject({
      sentThinking: false,
      ignoredSettings: ['reasoning.effort'],
    });

    const codex = makeModel({ provider: 'codex', adapter: 'codex-cli', name: 'gpt-5.4' });
    expect(resolveRequestedThinking(codex, { kind: 'effort', effort: 'xhigh', param: 'reasoning.effort' })).toMatchObject({
      sentThinking: true,
      ignoredSettings: [],
      model: expect.objectContaining({ reasoningEffort: 'xhigh' }),
    });

    const claudeCli5 = makeModel({ provider: 'claude-subscription', adapter: 'claude-cli', name: 'claude-sonnet-5-5' });
    expect(resolveRequestedThinking(claudeCli5, {
      kind: 'anthropic',
      thinking: { type: 'enabled', budget_tokens: 4096 },
      thinkingParam: 'thinking',
    })).toMatchObject({
      sentThinking: true,
      ignoredSettings: [],
      model: expect.objectContaining({ reasoningEffort: 'medium' }),
    });

    const agy = makeModel({ provider: 'antigravity-cli', adapter: 'antigravity-cli', name: 'gemini-3.1-pro' });
    expect(resolveRequestedThinking(agy, { kind: 'effort', effort: 'ultra', param: 'reasoning_effort' })).toMatchObject({
      sentThinking: true,
      ignoredSettings: [],
      model: expect.objectContaining({ reasoningEffort: 'max' }),
    });

    const orAgentPlain = makeModel({
      provider: 'openrouter',
      adapter: 'openrouter-agent',
      name: 'meta-llama/llama-3.1-8b-instruct',
      supportedParameters: ['temperature', 'tools'],
    });
    expect(resolveRequestedThinking(orAgentPlain, { kind: 'effort', effort: 'high', param: 'reasoning.effort' })).toMatchObject({
      sentThinking: false,
      ignoredSettings: ['reasoning.effort'],
    });

    const orAgentReasoning = makeModel({
      provider: 'openrouter',
      adapter: 'openrouter-agent',
      name: 'deepseek/deepseek-v4.1-flash',
      supportedParameters: ['reasoning', 'tools'],
    });
    expect(resolveRequestedThinking(orAgentReasoning, { kind: 'effort', effort: 'high', param: 'reasoning.effort' })).toMatchObject({
      sentThinking: true,
      ignoredSettings: [],
      model: expect.objectContaining({ reasoningEffort: 'high' }),
    });

    const claude35 = makeModel({ provider: 'anthropic', adapter: 'anthropic', name: 'claude-3-5-sonnet-20241022' });
    expect(resolveRequestedThinking(claude35, {
      kind: 'anthropic',
      thinking: { type: 'enabled', budget_tokens: 2048 },
      thinkingParam: 'thinking',
    })).toMatchObject({
      sentThinking: false,
      ignoredSettings: ['thinking'],
    });
  });

  it('propagates genuine non-thinking, non-schema 400 errors without retrying', async () => {
    const model = makeModel({
      provider: 'openai',
      adapter: 'openai',
      name: 'gpt-5.4',
      supportedParameters: ['reasoning', 'structured_outputs'],
    });
    let attempts = 0;
    const fakeAdapter: CompletionAdapter = {
      async createCompletion(_input: CompletionInput) {
        attempts += 1;
        throw Object.assign(new Error('Invalid tool parameters at tools[0].function.parameters'), {
          status: 400,
          param: 'tools[0].function.parameters',
        });
      },
    };
    const wrapped = withRequestedCapabilities(model, fakeAdapter);
    await expect(wrapped.createCompletion({
      model,
      apiKey: 'k',
      messages: [{ role: 'user', content: 'hi' }],
      requestedThinking: { kind: 'effort', effort: 'high', param: 'reasoning_effort' },
      responseFormat: { type: 'json_schema', json_schema: { name: 'out', schema: { type: 'object' } } },
    })).rejects.toThrow('Invalid tool parameters');
    expect(attempts).toBe(1);
  });
});
