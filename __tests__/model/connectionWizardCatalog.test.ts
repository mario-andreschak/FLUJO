import { buildGuidedModels, type GuidedConnectionKind } from '@/frontend/components/models/connectionWizardCatalog';
import {
  GEMINI_NATIVE_FALLBACK_MODELS,
  ANTIGRAVITY_CLI_GUIDED_MODELS,
  getProviderProfile,
  getProviderProfileById,
} from '@/shared/types/model/provider';

describe('guided model bundles', () => {
  it('uses OpenRouter’s exact free-router technical name', () => {
    const models = buildGuidedModels({ kind: 'openrouter-free', apiKey: 'secret' });

    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({
      name: 'openrouter/free',
      provider: 'openrouter',
      adapter: 'openai-responses',
      baseUrl: 'https://openrouter.ai/api/v1',
      ApiKey: 'secret',
    });
  });

  it('creates the full Claude subscription bundle with one setup token', () => {
    const models = buildGuidedModels({ kind: 'claude-subscription', apiKey: 'oauth-token' });

    expect(models.map((model) => model.name)).toEqual(['sonnet', 'opus', 'fable', 'haiku']);
    expect(models.every((model) => model.adapter === 'claude-cli')).toBe(true);
    expect(models.every((model) => model.ApiKey === 'oauth-token')).toBe(true);
  });

  it('creates keyless Codex models for the local ChatGPT login', () => {
    const models = buildGuidedModels({ kind: 'codex-subscription', codexModels: [{ id: 'future-model', name: 'Future model' }] });

    expect(models.map((model) => model.name)).toEqual(['future-model']);
    expect(models.every((model) => model.provider === 'codex' && model.ApiKey === '')).toBe(true);
  });

  it('brings Gemini models from the shared current catalogue', () => {
    const models = buildGuidedModels({ kind: 'gemini-native', apiKey: 'gemini-key' });

    expect(models.every(model => GEMINI_NATIVE_FALLBACK_MODELS.includes(model.name))).toBe(true);
    expect(models.every(model =>
      model.provider === 'gemini' &&
      model.adapter === 'gemini' &&
      model.ApiKey === 'gemini-key'
    )).toBe(true);
    expect(models[0].name).toBe('gemini-helium');
  });

  const withKey: GuidedConnectionKind[] = [
    'anthropic', 'openai', 'gemini-native', 'openrouter-paid', 'openrouter-free', 'requesty-paid', 'requesty-free', 'claude-subscription',
  ];

  it.each(withKey)('names only AIs FLUJO knows itself (%s)', kind => {
    const unknown = buildGuidedModels({ kind }).filter(({ name, provider, adapter }) =>
      !getProviderProfile(provider, adapter).defaultModels?.includes(name));
    if (unknown.length) {
      throw new Error(`${unknown.map(({ name }) => name).join(', ')}: not in FLUJO's list for "${kind}". Change TEMPLATES in `
        + 'src/frontend/components/models/connectionWizardCatalog.ts, or the defaultModels of this service in src/shared/types/model/provider.ts.');
    }
  });

  it('names the same Claude and GPT behind a gateway as at their maker', () => {
    const makers: Record<string, string> = { anthropic: 'anthropic-native', openai: 'openai-responses' };
    const plain = (name: string) => name.replaceAll('.', '-');
    for (const { name } of withKey.flatMap(kind => buildGuidedModels({ kind }))) {
      const [maker, model] = name.split('/');
      const profile = model && makers[maker] ? getProviderProfileById(makers[maker]) : undefined;
      if (profile && !profile.defaultModels?.map(plain).includes(plain(model))) {
        throw new Error(`${name} is not in the defaultModels of "${profile.id}" in src/shared/types/model/provider.ts any more. `
          + 'Change TEMPLATES in src/frontend/components/models/connectionWizardCatalog.ts.');
      }
    }
  });

  it('takes the newest version of each AI a service offers, and no other AI with a similar name', () => {
    const offered = ['gpt-6.2-sol', 'gpt-7-sol-2027-02-01', 'gpt-7-sol', 'gpt-7-sol-pro', 'gpt-6.1-terra', 'gpt-7-image'];
    const models = buildGuidedModels({ kind: 'openai', apiKey: 'key', offered });
    expect(models.map(({ name, displayName }) => [name, displayName])).toEqual([['gpt-7-sol', 'GPT-7 Sol'], ['gpt-6.1-terra', 'GPT-6.1 Terra']]);
  });

  it('keeps what it knows when a service lists nothing it recognises', () => {
    const known = buildGuidedModels({ kind: 'requesty-free' }).map(({ name }) => name);
    expect(buildGuidedModels({ kind: 'requesty-free', offered: ['something/else'] }).map(({ name }) => name)).toEqual(known);
    expect(buildGuidedModels({ kind: 'requesty-free', offered: [known[1]] }).map(({ name }) => name)).toEqual([known[1]]);
  });

  it('creates a practical account-mode Antigravity bundle without native generation controls', () => {
    const models = buildGuidedModels({ kind: 'antigravity-cli' });
    expect(models.map(model => model.name)).toEqual([...ANTIGRAVITY_CLI_GUIDED_MODELS]);
    expect(models.map(model => model.name)).toEqual(['default']);
    expect(models.every(model => model.provider === 'antigravity-cli' && model.adapter === 'antigravity-cli')).toBe(true);
    expect(models.every(model => model.ApiKey === '' && model.baseUrl === '')).toBe(true);
    expect(models.every(model => model.temperature === undefined && model.reasoningEffort === undefined)).toBe(true);
    expect(models.every(model => model.visionInputCapability === 'supported')).toBe(true);
    for (const model of models) expect(model.inputModalities).toEqual(['text', 'image']);
    expect(new Set(models.map(model => model.id)).size).toBe(models.length);
  });

  it('creates a practical Gemini-only API-key bundle and excludes account-only models', () => {
    const models = buildGuidedModels({ kind: 'antigravity-cli', apiKey: '  gemini-api-key  ' });
    expect(models.map(model => model.name)).toEqual(['default']);
    expect(models.every(model => model.ApiKey === 'gemini-api-key')).toBe(true);
    expect(models[0].displayName).toBe('Antigravity CLI Default');
  });

  it('uses discovered Antigravity IDs and labels without maintaining a versioned model list', () => {
    const models = buildGuidedModels({ kind: 'antigravity-cli', apiKey: 'key', antigravityModels: [
      { id: 'gemini-future-model', name: 'Future Gemini' },
    ] });
    expect(models.map(model => model.name)).toEqual(['default', 'gemini-future-model']);
    expect(models[1]).toMatchObject({ displayName: 'Antigravity Future Gemini', ApiKey: 'key' });
  });

  it('normalizes an Ollama server root to its OpenAI-compatible endpoint', () => {
    const [model] = buildGuidedModels({
      kind: 'ollama',
      ollamaModel: 'qwen2.5:7b',
      ollamaUrl: 'http://localhost:11434/',
    });

    expect(model).toMatchObject({
      name: 'qwen2.5:7b',
      provider: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      ApiKey: 'ollama',
    });
  });

  it('creates an Azure deployment model with its endpoint and API version', () => {
    const [model] = buildGuidedModels({
      kind: 'azure',
      apiKey: 'azure-secret',
      azureEndpoint: 'https://team.openai.azure.com/',
      azureDeployment: 'production-gpt',
      azureApiVersion: '2024-10-21',
    });

    expect(model).toMatchObject({
      name: 'production-gpt',
      displayName: 'Azure production-gpt',
      provider: 'azure',
      adapter: 'azure',
      baseUrl: 'https://team.openai.azure.com',
      azureApiVersion: '2024-10-21',
      ApiKey: 'azure-secret',
    });
  });
});
