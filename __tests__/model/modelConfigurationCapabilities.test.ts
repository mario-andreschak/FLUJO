import { getModelConfigurationCapabilities, requestTemperature, validateModelConfiguration } from '@/shared/types/model/provider';
import { claudeTakesEffort, claudeThinksAdaptively, isOpenAiReasoningModel } from '@/shared/types/model/modelGenerations';

describe('provider-aware model configuration capabilities (#329)', () => {
  it('offers the Antigravity CLI effort vocabulary only where agy offers effort levels', () => {
    // `default` and names that already carry a level have no effort levels in agy's ACP model list.
    for (const name of ['default', '', 'gemini-3.1-pro-high', 'gemini-3.8-flash-low']) {
      expect(getModelConfigurationCapabilities('antigravity-cli', 'antigravity-cli', name))
        .toEqual({ maxOutputTokens: false });
    }
    expect(getModelConfigurationCapabilities('antigravity-cli', undefined, 'default'))
      .toEqual({ maxOutputTokens: false });
    // The editor narrows this to the levels agy's ACP model list names; agy refuses others.
    for (const name of ['gemini-3.1-pro', 'custom-model']) {
      expect(getModelConfigurationCapabilities('antigravity-cli', 'antigravity-cli', name))
        .toEqual({ effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], maxOutputTokens: false });
    }
    const antigravity = { provider: 'antigravity-cli' as const, adapter: 'antigravity-cli' as const };
    expect(validateModelConfiguration({ ...antigravity, name: 'gemini-3.1-pro', reasoningEffort: 'high' })).toBeUndefined();
    expect(validateModelConfiguration({ ...antigravity, name: 'gemini-3.1-pro-high', reasoningEffort: 'low' })).toMatch(/not supported/);
    expect(validateModelConfiguration({ ...antigravity, name: 'default', reasoningEffort: 'high' })).toMatch(/not supported/);
    expect(validateModelConfiguration({ ...antigravity, name: 'gemini-3.1-pro', reasoningEffort: 'ultra' })).toMatch(/not supported/);
    expect(validateModelConfiguration({ ...antigravity, name: 'gemini-3.1-pro', temperature: '0.2' })).toBeUndefined();
  });
  it('exposes effort and priority for Codex while hiding sampling/output caps', () => {
    expect(getModelConfigurationCapabilities('codex', 'codex-cli', 'gpt-6-astra')).toEqual({
      effortLevels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
      priority: true,
      maxOutputTokens: false,
    });
    expect(getModelConfigurationCapabilities('codex', 'codex-cli', 'gpt-5.6-sol')).toEqual({
      effortLevels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
      priority: true,
      maxOutputTokens: false,
    });

    expect(
      getModelConfigurationCapabilities('codex', 'codex-cli', 'gpt-5.4-mini').priority
    ).toBe(false);
  });

  it('uses Interactions thinking levels including Argon', () => {
    expect(
      getModelConfigurationCapabilities('gemini', 'gemini', 'gemini-2.5-pro')
    ).toMatchObject({ thinkingLevels: ['minimal', 'low', 'medium', 'high'], maxOutputTokens: true });

    for (const model of ['gemini-3.1-pro-preview', 'gemini-3.5-flash-lite']) {
      expect(
        getModelConfigurationCapabilities('gemini', 'gemini', model)
      ).toMatchObject({
        thinkingLevels: ['minimal', 'low', 'medium', 'high'],
        maxOutputTokens: true,
      });
    }

    for (const model of ['gemini-3.7-flash', 'gemini-3.8-flash', 'gemini-4-argon']) {
      expect(
        getModelConfigurationCapabilities('gemini', 'gemini', model)
      ).toMatchObject({
        thinkingLevels: ['low', 'medium', 'high'],
        maxOutputTokens: true,
      });
    }
  });

  it('knows that Gemini Helium is a Gemini 4 without a number: no Creativity, and it can think least of all', () => {
    expect(getModelConfigurationCapabilities('gemini', 'gemini', 'gemini-helium')).toEqual({
      thinkingLevels: ['minimal', 'low', 'medium', 'high'], maxOutputTokens: true,
    });
  });

  it('replaces creativity with effort on known reasoning/adaptive models', () => {
    const openAI = getModelConfigurationCapabilities('openai', 'openai-responses', 'gpt-5');
    expect(openAI.creativity).toBeUndefined();
    expect(openAI.effortLevels).toEqual(['low', 'medium', 'high']);

    const claude = getModelConfigurationCapabilities(
      'anthropic',
      'anthropic',
      'claude-opus-4-8'
    );
    expect(claude.creativity).toBeUndefined();
    expect(claude.effortLevels).toContain('max');
  });

  it('offers no Creativity on the Anthropic Messages format, for any model, and keeps a saved one', () => {
    for (const name of ['claude-3-5-sonnet-20241022', 'claude-sonnet-4-6', 'claude-haiku-4-5-20251001', 'claude-opus-5-5']) {
      const capabilities = getModelConfigurationCapabilities('anthropic', 'anthropic', name);
      expect(capabilities.creativity).toBeUndefined();
      expect(capabilities.keepsUnusedCreativity).toBe(true);
    }
    // The OpenAI-format Anthropic profile is a different request format and keeps its control.
    expect(getModelConfigurationCapabilities('anthropic', 'openai', 'claude-sonnet-4-6').creativity).toBeDefined();
  });

  it('offers creativity to ordinary request/response models', () => {
    expect(
      getModelConfigurationCapabilities('openrouter', 'openai', 'vendor/model').creativity
    ).toEqual({ min: 0, max: 2, step: 0.1 });
  });

  it('accepts medium effort for native and OpenRouter Opus 5.5 Messages models', () => {
    for (const name of ['claude-opus-5-5', 'anthropic/claude-opus-5.5', 'anthropic/claude-opus-4.8']) {
      const model = { provider: 'openrouter' as const, adapter: 'anthropic' as const, name, reasoningEffort: 'medium' };
      expect(validateModelConfiguration(model)).toBeUndefined();
      expect(getModelConfigurationCapabilities(model.provider, model.adapter, name).creativity).toBeUndefined();
    }
  });

  it('maps the Agent SDK effort controls to its supported request values', () => {
    const model = { provider: 'openrouter' as const, adapter: 'openrouter-agent' as const,
      name: 'anthropic/claude-opus-5.5', reasoningEffort: 'medium' };
    expect(validateModelConfiguration(model)).toBeUndefined();
    expect(validateModelConfiguration({ ...model, reasoningEffort: 'ultra' })).toBeDefined();
    expect(getModelConfigurationCapabilities(model.provider, model.adapter, model.name).creativity).toBeUndefined();
  });

  it('keeps Effort for newer versions of a Claude family, matched by family and version (#1701)', () => {
    for (const name of ['claude-sonnet-5', 'claude-sonnet-5-5', 'claude-opus-6', 'claude-opus-6-1-20270301', 'claude-haiku-5-5',
      'anthropic/claude-haiku-5.5', 'claude-fable-5-2', 'claude-mythos-5-2', 'claude-opus-4-6', 'claude-sonnet-4.6', 'opus', 'sonnet', 'haiku', 'fable']) {
      expect([name, claudeTakesEffort(name)]).toEqual([name, true]);
      expect(getModelConfigurationCapabilities('claude-subscription', 'claude-cli', name).effortLevels).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    }
    for (const name of ['claude-opus-4-5', 'claude-sonnet-4-5-20250929', 'claude-opus-4-20250514', 'claude-haiku-4-5', 'claude-3-5-sonnet-20241022', 'gpt-6']) {
      expect([name, claudeTakesEffort(name)]).toEqual([name, false]);
    }
    expect(getModelConfigurationCapabilities('anthropic', 'anthropic', 'claude-sonnet-5').effortLevels).toBeDefined();
    expect(validateModelConfiguration({ provider: 'anthropic', adapter: 'anthropic', name: 'claude-opus-6', reasoningEffort: 'xhigh' })).toBeUndefined();
    expect(claudeThinksAdaptively('claude-haiku-5-5')).toBe(true);
    expect(claudeThinksAdaptively('claude-opus-4-6')).toBe(false);
    expect(getModelConfigurationCapabilities('openrouter', 'openrouter-agent', 'anthropic/claude-sonnet-5.5').creativity).toBeUndefined();
  });

  it('treats GPT-5 onwards as OpenAI reasoning models, so gpt-6 gets Effort and no Creativity (#1701)', () => {
    for (const name of ['gpt-6', 'gpt-6-luna', 'openai/gpt-6-sol', 'gpt-5.5', 'o3-mini']) expect([name, isOpenAiReasoningModel(name)]).toEqual([name, true]);
    for (const name of ['gpt-4.1', 'gpt-35-turbo', 'gpt-oss-120b', 'gpt-4o-mini']) expect([name, isOpenAiReasoningModel(name)]).toEqual([name, false]);
    const capabilities = getModelConfigurationCapabilities('openai', 'openai', 'gpt-6');
    expect(capabilities.effortLevels).toEqual(['low', 'medium', 'high']);
    expect(capabilities.creativity).toBeUndefined();
  });

  it('saves, copies or installs a model that lost its Creativity control with the temperature it carries, and never sends it (#1701)', () => {
    const gpt6 = { provider: 'openai' as const, adapter: 'openai' as const, name: 'gpt-6', temperature: 0.7 };
    expect(validateModelConfiguration(gpt6)).toBeUndefined();
    const haikuOnOpenRouter = { provider: 'openrouter' as const, adapter: 'openrouter-agent' as const, name: 'anthropic/claude-haiku-5.5', temperature: '0.0' };
    expect(validateModelConfiguration(haikuOnOpenRouter)).toBeUndefined();
    expect(requestTemperature(haikuOnOpenRouter.temperature, haikuOnOpenRouter.provider, haikuOnOpenRouter.adapter, haikuOnOpenRouter.name)).toBeUndefined();
    expect(validateModelConfiguration({ provider: 'openai', adapter: 'openai', name: 'gpt-4.1', temperature: 3 })).toMatch(/between 0 and 2/);
    expect(requestTemperature(gpt6.temperature, gpt6.provider, gpt6.adapter, gpt6.name)).toBeUndefined();
    expect(requestTemperature(undefined, gpt6.provider, gpt6.adapter, gpt6.name)).toBeUndefined();
  });

  it('sends the old 0.0 only to models with a Creativity control, and leaves a malformed value out', () => {
    expect(requestTemperature(undefined, 'ollama', 'openai', 'qwen3:30b')).toBe(0);
    expect(requestTemperature('', 'ollama', 'openai', 'qwen3:30b')).toBe(0);
    expect(requestTemperature(0.4, 'ollama', 'openai', 'qwen3:30b')).toBe(0.4);
    expect(requestTemperature('warm', 'ollama', 'openai', 'qwen3:30b')).toBeUndefined();
    expect(requestTemperature(undefined, 'anthropic', 'anthropic', 'claude-opus-5-5')).toBeUndefined();
    expect(requestTemperature(1, 'codex', 'codex-cli', 'gpt-6-sol')).toBeUndefined();
  });

  it('accepts Automatic, Full or Light guidance and nothing else (#1701)', () => {
    const opus = { provider: 'anthropic' as const, adapter: 'anthropic' as const, name: 'claude-opus-5-5' };
    for (const guidance of ['automatic', 'full', 'light']) expect(validateModelConfiguration({ ...opus, guidance })).toBeUndefined();
    expect(validateModelConfiguration({ ...opus, guidance: 'minimal' })).toMatch(/Automatic, Full or Light/);
  });
});
