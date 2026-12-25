jest.mock('@/utils/logger', () => ({
  createLogger: jest.fn(() => ({
    debug: jest.fn(),
    verbose: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  })),
}));

jest.mock('@/utils/storage/backend', () => ({
  loadItem: jest.fn(),
  saveItem: jest.fn(),
}));

jest.mock('@/backend/services/model/encryption', () => ({
  encryptApiKey: jest.fn(),
  decryptApiKey: jest.fn(),
  resolveAndDecryptApiKey: jest.fn(),
  isEncryptionConfigured: jest.fn(),
  isUserEncryptionEnabled: jest.fn(),
  setEncryptionKey: jest.fn(),
  initializeDefaultEncryption: jest.fn(),
}));

jest.mock('@/backend/services/model/provider', () => ({
  fetchModelsFromProvider: jest.fn(),
  getProviderFromBaseUrl: jest.fn(() => 'ollama'),
}));

jest.mock('@/backend/services/model/cache', () => {
  const actual = jest.requireActual<typeof import('@/backend/services/model/cache')>('@/backend/services/model/cache');
  return {
    modelCache: {
      get: jest.fn(),
      set: jest.fn(),
      credentialFingerprint: actual.modelCache.credentialFingerprint.bind(actual.modelCache),
    },
    filterModels: jest.fn((models: unknown[]) => models),
  };
});

import { modelService } from '@/backend/services/model';
import { AntigravitySignInError } from '@/backend/services/model/adapters/antigravitySignIn';
import { antigravityProblem } from '@/backend/services/model/adapters/antigravityAcpErrors';
jest.mock('@/backend/services/model/adapters/codexDiscovery', () => ({ fetchCodexModels: jest.fn() }));
jest.mock('@/backend/services/model/adapters/antigravityCliDiscovery', () => ({ fetchAntigravityCliModels: jest.fn() }));

const storageMock = jest.requireMock('@/utils/storage/backend') as {
  loadItem: jest.Mock;
};
const encryptionMock = jest.requireMock('@/backend/services/model/encryption') as {
  resolveAndDecryptApiKey: jest.Mock;
};
const providerMock = jest.requireMock('@/backend/services/model/provider') as {
  fetchModelsFromProvider: jest.Mock;
};
const cacheMock = jest.requireMock('@/backend/services/model/cache') as {
  modelCache: {
    get: jest.Mock;
    set: jest.Mock;
  };
};

const discovered = [{ id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' }];

describe('profile-aware provider model service', () => {
  it('discovers Antigravity account and explicit API-key contexts through its separate native catalog', async () => {
    const discovery = jest.requireMock('@/backend/services/model/adapters/antigravityCliDiscovery') as { fetchAntigravityCliModels: jest.Mock };
    discovery.fetchAntigravityCliModels.mockResolvedValue(discovered);
    await expect(modelService.fetchProviderModels('', undefined, undefined, undefined, 'antigravity-cli')).resolves.toEqual(discovered);
    expect(discovery.fetchAntigravityCliModels).toHaveBeenLastCalledWith('');
    encryptionMock.resolveAndDecryptApiKey.mockResolvedValue('resolved-gemini-key');
    await modelService.fetchProviderModels('', undefined, undefined, 'direct-key', 'antigravity-cli');
    expect(discovery.fetchAntigravityCliModels).toHaveBeenLastCalledWith('resolved-gemini-key');
    expect(providerMock.fetchModelsFromProvider).not.toHaveBeenCalled();
  });

  it('passes on FLUJO\'s reason for not using the computer\'s Antigravity sign-in instead of a general failure (#1478)', async () => {
    const discovery = jest.requireMock('@/backend/services/model/adapters/antigravityCliDiscovery') as { fetchAntigravityCliModels: jest.Mock };
    const refusal = new AntigravitySignInError('antigravity_sign_in_one_person', 'Only the first admin may use it.');
    discovery.fetchAntigravityCliModels.mockRejectedValueOnce(refusal);
    await expect(modelService.fetchProviderModels('', undefined, undefined, undefined, 'antigravity-cli')).rejects.toBe(refusal);
  });

  it('passes on an Antigravity problem such as "not signed in", so AI models can offer sign-in (#1478)', async () => {
    const discovery = jest.requireMock('@/backend/services/model/adapters/antigravityCliDiscovery') as { fetchAntigravityCliModels: jest.Mock };
    const problem = antigravityProblem('sign_in_required');
    discovery.fetchAntigravityCliModels.mockRejectedValueOnce(problem);
    await expect(modelService.fetchProviderModels('', undefined, undefined, undefined, 'antigravity-cli')).rejects.toBe(problem);
  });

  it('honors a cleared Antigravity key, keeps saved keys on their provider and never falls back after key resolution fails', async () => {
    const discovery = jest.requireMock('@/backend/services/model/adapters/antigravityCliDiscovery') as { fetchAntigravityCliModels: jest.Mock };
    discovery.fetchAntigravityCliModels.mockResolvedValue(discovered);
    storageMock.loadItem.mockResolvedValue([{ id: 'saved', provider: 'antigravity-cli', adapter: 'antigravity-cli', ApiKey: 'encrypted:saved-key', name: 'default' }]);
    encryptionMock.resolveAndDecryptApiKey.mockResolvedValue('resolved-saved-key');
    await modelService.fetchProviderModels('', 'saved', undefined, undefined, 'antigravity-cli');
    expect(discovery.fetchAntigravityCliModels).toHaveBeenLastCalledWith('resolved-saved-key');
    await modelService.fetchProviderModels('', 'saved', undefined, '', 'antigravity-cli');
    expect(discovery.fetchAntigravityCliModels).toHaveBeenLastCalledWith('');
    discovery.fetchAntigravityCliModels.mockClear();
    encryptionMock.resolveAndDecryptApiKey.mockResolvedValue(null);
    await expect(modelService.fetchProviderModels('', 'saved', undefined, 'unresolved-reference', 'antigravity-cli')).rejects.toThrow('Provider catalogue request failed');
    expect(discovery.fetchAntigravityCliModels).not.toHaveBeenCalled();
    encryptionMock.resolveAndDecryptApiKey.mockResolvedValue('${global:UNDEFINED_KEY}');
    await expect(modelService.fetchProviderModels('', 'saved', undefined, '${global:UNDEFINED_KEY}', 'antigravity-cli')).rejects.toThrow('Provider catalogue request failed');
    await expect(modelService.testModel({ name: 'default', provider: 'antigravity-cli', apiKey: '${global:UNDEFINED_KEY}' })).rejects.toThrow('Could not resolve the selected Antigravity API key.');
    expect(discovery.fetchAntigravityCliModels).not.toHaveBeenCalled();
    storageMock.loadItem.mockResolvedValue([{ id: 'saved', provider: 'openai', ApiKey: 'encrypted:foreign-key', name: 'foreign' }]);
    expect(await modelService.fetchProviderModels('', 'saved', undefined, undefined, 'antigravity-cli')).toEqual([]);
    expect(await modelService.fetchProviderModels('https://untrusted.example', 'saved', undefined, 'key', 'antigravity-cli')).toEqual([]);
    expect(discovery.fetchAntigravityCliModels).not.toHaveBeenCalled();
  });

  it('discovers subscription Codex without a URL or API key', async () => {
    const discovery = jest.requireMock('@/backend/services/model/adapters/codexDiscovery') as { fetchCodexModels: jest.Mock };
    discovery.fetchCodexModels.mockResolvedValue([{ id: 'future-model', name: 'Future' }]);
    expect(await modelService.fetchProviderModels('', undefined, undefined, undefined, 'codex')).toEqual([{ id: 'future-model', name: 'Future' }]);
    expect(discovery.fetchCodexModels).toHaveBeenCalled();
    expect(providerMock.fetchModelsFromProvider).not.toHaveBeenCalled();
  });
  beforeEach(() => {
    const logger = jest.requireMock('@/utils/logger') as { createLogger: jest.Mock };
    logger.createLogger.mock.results.forEach(({ value }) => Object.values(value).forEach(fn => (fn as jest.Mock).mockClear()));
    storageMock.loadItem.mockReset().mockResolvedValue([]);
    encryptionMock.resolveAndDecryptApiKey.mockReset();
    providerMock.fetchModelsFromProvider.mockReset().mockResolvedValue(discovered);
    cacheMock.modelCache.get.mockReset().mockReturnValue(null);
    cacheMock.modelCache.set.mockReset();
  });

  it('uses a direct unsaved key with the validated native Gemini profile', async () => {
    encryptionMock.resolveAndDecryptApiKey.mockResolvedValue('resolved-direct-key');

    await expect(modelService.fetchProviderModels(
      '',
      'draft-id',
      undefined,
      'direct-key',
      'gemini-native',
    )).resolves.toEqual(discovered);

    expect(encryptionMock.resolveAndDecryptApiKey).toHaveBeenCalledWith('direct-key', expect.objectContaining({ kind: 'ai' }));
    expect(providerMock.fetchModelsFromProvider).toHaveBeenCalledWith(
      'gemini',
      '',
      'resolved-direct-key',
      'gemini',
    );

    const [identity] = cacheMock.modelCache.set.mock.calls[0];
    expect(identity).toMatchObject({
      baseUrl: '',
      provider: 'gemini',
      adapter: 'gemini',
      profileId: 'gemini-native',
    });
    expect(identity.credentialFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(identity)).not.toContain('resolved-direct-key');
  });

  it('falls back to the stored encrypted key for an existing native model', async () => {
    storageMock.loadItem.mockResolvedValue([{
      id: 'saved-id',
      name: 'gemini-3.8-flash',
      ApiKey: 'encrypted:stored-key',
      baseUrl: '',
      provider: 'gemini',
      adapter: 'gemini',
    }]);
    encryptionMock.resolveAndDecryptApiKey.mockResolvedValue('resolved-stored-key');

    await modelService.fetchProviderModels(
      '',
      'saved-id',
      undefined,
      undefined,
      'gemini-native',
    );

    expect(encryptionMock.resolveAndDecryptApiKey)
      .toHaveBeenCalledWith('encrypted:stored-key', expect.objectContaining({ kind: 'ai' }));
    expect(providerMock.fetchModelsFromProvider).toHaveBeenCalledWith(
      'gemini',
      '',
      'resolved-stored-key',
      'gemini',
    );
  });

  it('refuses catalogue and connectivity probes for an owner-bound saved model', async () => {
    storageMock.loadItem.mockResolvedValue([{
      id: 'owner-model', name: 'gpt-test', ApiKey: '', provider: 'openai', adapter: 'openai',
      baseUrl: 'https://owner.example/v1',
      ownerCredentialBinding: { ownerId: 'factory', credentialId: 'slot' },
    }]);
    await expect(modelService.fetchProviderModels(
      'https://owner.example/v1', 'owner-model', undefined, 'override-key',
    )).rejects.toThrow('authorized model-step transport');
    await expect(modelService.testModel({
      modelId: 'owner-model', apiKey: 'override-key',
    })).rejects.toThrow('authorized model-step transport');
    expect(providerMock.fetchModelsFromProvider).not.toHaveBeenCalled();
    expect(cacheMock.modelCache.get).not.toHaveBeenCalled();
  });

  it('refuses old policies with an owner-bound member before any catalogue or test traffic', async () => {
    storageMock.loadItem.mockResolvedValue([
      { id: 'bound', name: 'gpt-test', ApiKey: '', provider: 'openai',
        ownerCredentialBinding: { ownerId: 'factory', credentialId: 'slot' } },
      { id: 'backup', name: 'backup', ApiKey: 'encrypted:key', provider: 'openai' },
      { id: 'policy', name: 'policy/prod', ApiKey: '',
        fallbackPolicy: { modelIds: ['bound', 'backup'] } },
    ]);
    await expect(modelService.fetchProviderModels('https://owner.example/v1', 'policy'))
      .rejects.toThrow('authorized model-step transport');
    await expect(modelService.testModel({ modelId: 'policy', apiKey: 'override-key' }))
      .rejects.toThrow('authorized model-step transport');
    expect(await modelService.getModel('policy')).toBeNull();
    expect(providerMock.fetchModelsFromProvider).not.toHaveBeenCalled();
  });

  it('does not cache an empty provider response', async () => {
    encryptionMock.resolveAndDecryptApiKey.mockResolvedValue('resolved-key');
    providerMock.fetchModelsFromProvider.mockResolvedValue([]);

    await expect(modelService.fetchProviderModels(
      '',
      undefined,
      undefined,
      'direct-key',
      'gemini-native',
    )).resolves.toEqual([]);

    expect(cacheMock.modelCache.set).not.toHaveBeenCalled();
  });

  it('reuses the cache identity when different stored forms resolve to the same credential', async () => {
    encryptionMock.resolveAndDecryptApiKey.mockResolvedValue('SYNTHETIC-RESOLVED-CREDENTIAL');
    await modelService.fetchProviderModels('', undefined, undefined, '${global:SYNTHETIC}', 'gemini-native');
    const [firstIdentity] = cacheMock.modelCache.set.mock.calls[0];
    cacheMock.modelCache.get.mockImplementation(identity =>
      JSON.stringify(identity) === JSON.stringify(firstIdentity) ? discovered : null);

    expect(await modelService.fetchProviderModels('', undefined, undefined, 'encrypted:SYNTHETIC', 'gemini-native')).toEqual(discovered);
    expect(providerMock.fetchModelsFromProvider).toHaveBeenCalledTimes(1);
    expect(cacheMock.modelCache.set).toHaveBeenCalledTimes(1);
    expect(encryptionMock.resolveAndDecryptApiKey).toHaveBeenCalledTimes(2);
  });

  it('changes the cache identity when the resolved credential changes without leaking it in diagnostics', async () => {
    encryptionMock.resolveAndDecryptApiKey.mockResolvedValueOnce('SYNTHETIC-CREDENTIAL-A').mockResolvedValueOnce('SYNTHETIC-CREDENTIAL-B');
    await modelService.fetchProviderModels('', undefined, undefined, 'SYNTHETIC-INPUT-A', 'gemini-native');
    const [firstIdentity] = cacheMock.modelCache.set.mock.calls[0];
    cacheMock.modelCache.get.mockImplementation(identity =>
      JSON.stringify(identity) === JSON.stringify(firstIdentity) ? discovered : null);
    await modelService.fetchProviderModels('', undefined, undefined, 'SYNTHETIC-INPUT-B', 'gemini-native');

    const [secondIdentity] = cacheMock.modelCache.set.mock.calls[1];
    expect(secondIdentity.credentialFingerprint).not.toBe(firstIdentity.credentialFingerprint);
    expect(providerMock.fetchModelsFromProvider).toHaveBeenCalledTimes(2);
    const logger = jest.requireMock('@/utils/logger') as { createLogger: jest.Mock };
    const diagnostics = JSON.stringify(logger.createLogger.mock.results.flatMap(({ value }) =>
      Object.values(value).flatMap(fn => (fn as jest.Mock).mock.calls)));
    const identities = JSON.stringify([firstIdentity, secondIdentity]);
    for (const secret of ['SYNTHETIC-INPUT-A', 'SYNTHETIC-INPUT-B', 'SYNTHETIC-CREDENTIAL-A', 'SYNTHETIC-CREDENTIAL-B']) {
      expect(diagnostics).not.toContain(secret);
      expect(identities).not.toContain(secret);
    }
    expect(diagnostics).not.toContain(firstIdentity.credentialFingerprint);
    expect(diagnostics).not.toContain(secondIdentity.credentialFingerprint);
  });

  it.each(['https://other.example/v1', 'http://api.openai.com/v1', 'https://api.openai.com:8443/v1',
    'https://api.openai.com@other.example/v1'])
  ('lists models at the unsaved address %s without the stored key', async requested => {
    storageMock.loadItem.mockResolvedValue([{ id: 'saved-id', name: 'fixture', ApiKey: 'encrypted:stored-key',
      baseUrl: 'https://api.openai.com/v1', provider: 'openai', adapter: 'openai' }]);
    expect(await modelService.fetchProviderModels(requested, 'saved-id', undefined, '********')).toEqual(discovered);
    expect(encryptionMock.resolveAndDecryptApiKey).not.toHaveBeenCalled();
    expect(providerMock.fetchModelsFromProvider).toHaveBeenCalledWith('openai', requested, null, 'openai');
  });

  it.each(['gemini-native', 'openrouter', 'antigravity-cli', 'codex'])
  ('never resolves the stored key for the unsaved provider %s', async profileId => {
    storageMock.loadItem.mockResolvedValue([{ id: 'saved-id', name: 'fixture', ApiKey: 'encrypted:stored-key',
      baseUrl: 'https://api.openai.com/v1', provider: 'openai', adapter: 'openai' }]);
    await modelService.fetchProviderModels(profileId === 'openrouter' ? 'https://api.openai.com/v1' : '', 'saved-id', undefined, undefined, profileId);
    expect(encryptionMock.resolveAndDecryptApiKey).not.toHaveBeenCalled();
  });

  it('keeps the key of a Codex model with its own address away from api.openai.com', async () => {
    storageMock.loadItem.mockResolvedValue([{ id: 'saved-id', name: 'fixture', ApiKey: 'encrypted:stored-key',
      baseUrl: 'https://gateway.example/v1', provider: 'codex', adapter: 'codex-cli' }]);
    await modelService.fetchProviderModels('', 'saved-id', undefined, undefined, 'codex');
    expect(encryptionMock.resolveAndDecryptApiKey).not.toHaveBeenCalled();
  });

  it('lists models at another address with a variable only when the person chose it there', async () => {
    storageMock.loadItem.mockResolvedValue([{ id: 'saved-id', name: 'fixture', ApiKey: '${global:OPENAI}',
      baseUrl: 'https://api.openai.com/v1', provider: 'openai', adapter: 'openai' }]);
    encryptionMock.resolveAndDecryptApiKey.mockResolvedValue('variable-value');
    for (const modelId of ['saved-id', 'unsaved-id', undefined]) {
      await modelService.fetchProviderModels('https://other.example/v1', modelId, undefined, '${global:OPENAI}', 'openai');
    }
    expect(encryptionMock.resolveAndDecryptApiKey).not.toHaveBeenCalled();
    await modelService.fetchProviderModels('https://other.example/v1', 'saved-id', undefined, '${global:OPENAI}', 'openai', true);
    expect(providerMock.fetchModelsFromProvider).toHaveBeenLastCalledWith('openai', 'https://other.example/v1', 'variable-value', 'openai');
  });

  it.each(['https://API.OPENAI.COM:443/v1/', 'https://api.openai.com/v1', 'https://api.openai.com./v1', 'https://api.openai.com/other?account=2'])
  ('reuses the saved key at the same origin %s', async requested => {
    storageMock.loadItem.mockResolvedValue([{ id: 'saved-id', name: 'fixture', ApiKey: 'encrypted:stored-key',
      baseUrl: 'https://api.openai.com/v1', provider: 'openai', adapter: 'openai' }]);
    encryptionMock.resolveAndDecryptApiKey.mockResolvedValue('resolved-stored-key');
    expect(await modelService.fetchProviderModels(requested, 'saved-id')).toEqual(discovered);
    expect(encryptionMock.resolveAndDecryptApiKey).toHaveBeenCalledWith('encrypted:stored-key', { kind: 'ai', name: 'fixture', address: 'api.openai.com' });
    expect(providerMock.fetchModelsFromProvider).toHaveBeenCalledWith('openai', requested, 'resolved-stored-key', 'openai');
  });

  it('keeps configured local/custom-port catalogue destinations available', async () => {
    storageMock.loadItem.mockResolvedValue([{ id: 'saved-id', name: 'fixture', ApiKey: 'encrypted:stored-key',
      baseUrl: 'http://127.0.0.1:8787/v1', provider: 'ollama', adapter: 'openai' }]);
    encryptionMock.resolveAndDecryptApiKey.mockResolvedValue('resolved-stored-key');
    expect(await modelService.fetchProviderModels('http://127.0.0.1:8787/v1/', 'saved-id')).toEqual(discovered);
    expect(providerMock.fetchModelsFromProvider).toHaveBeenCalledWith('ollama', 'http://127.0.0.1:8787/v1/', 'resolved-stored-key', 'openai');
  });

  it('HTTP-compatible adapter changes at the same provider and endpoint do not move the credential destination', async () => {
    storageMock.loadItem.mockResolvedValue([{ id: 'saved-id', name: 'fixture', ApiKey: 'encrypted:stored-key',
      baseUrl: 'https://api.openai.com/v1', provider: 'openai', adapter: 'openai' }]);
    encryptionMock.resolveAndDecryptApiKey.mockResolvedValue('resolved-stored-key');
    expect(await modelService.fetchProviderModels('https://api.openai.com/v1', 'saved-id', undefined, undefined, 'openai-responses')).toEqual(discovered);
    expect(providerMock.fetchModelsFromProvider).toHaveBeenCalledWith('openai', 'https://api.openai.com/v1', 'resolved-stored-key', 'openai-responses');
  });

  it('a newly supplied key remains available for an explicitly changed destination', async () => {
    storageMock.loadItem.mockResolvedValue([{ id: 'saved-id', name: 'fixture', ApiKey: 'encrypted:stored-key',
      baseUrl: 'https://api.openai.com/v1', provider: 'openai', adapter: 'openai' }]);
    encryptionMock.resolveAndDecryptApiKey.mockResolvedValue('resolved-new-key');
    expect(await modelService.fetchProviderModels('https://new.example/v1', 'saved-id', undefined, 'new-key')).toEqual(discovered);
    expect(encryptionMock.resolveAndDecryptApiKey).toHaveBeenCalledWith('new-key', { kind: 'ai', name: 'fixture', address: 'new.example' });
    expect(encryptionMock.resolveAndDecryptApiKey).not.toHaveBeenCalledWith('encrypted:stored-key', expect.anything());
  });

  it('catalogue failure diagnostics and errors omit URL/search/upstream credential text', async () => {
    encryptionMock.resolveAndDecryptApiKey.mockRejectedValue(new Error('synthetic-key synthetic-upstream-echo'));
    await expect(modelService.fetchProviderModels('https://example.com/v1?key=synthetic-url-secret', undefined,
      'synthetic-search-secret', 'synthetic-key')).rejects.toThrow(/^Provider catalogue request failed$/);
    const logger = jest.requireMock('@/utils/logger') as { createLogger: jest.Mock };
    const diagnostics = JSON.stringify(logger.createLogger.mock.results.flatMap(({ value }) =>
      Object.values(value).flatMap(fn => (fn as jest.Mock).mock.calls)));
    for (const secret of ['synthetic-key', 'synthetic-upstream-echo', 'synthetic-url-secret', 'synthetic-search-secret']) expect(diagnostics).not.toContain(secret);
  });
});
