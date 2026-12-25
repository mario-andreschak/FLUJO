import { installPrivateProfileFixture } from '../utils/privateProfileFixture';
let privateFixture: Awaited<ReturnType<typeof installPrivateProfileFixture>>;
afterEach(async () => { await privateFixture?.restore(); });
/**
 * Tests for issue #53 — exposing configured FLUJO models on /v1/models and the
 * single-turn ModelService.generateChatCompletion used by /v1/chat/completions
 * for `model-<identifier>` requests.
 *
 * Covers:
 *  - /v1/models lists flow- AND model- entries with a strict id/object
 *    whitelist (secret-leak scan), one id for each, and degrades to
 *    flows-only when model storage fails.
 *  - identifier resolution: displayName first, technical-name fallback,
 *    case-insensitivity, model_not_found (404), model_ambiguous (400).
 *  - the adapter receives the decrypted key + resolved model; the returned
 *    completion is OpenAI-shaped with the public `model-` id.
 *  - provider errors (in-band and thrown) are sanitized: no raw provider
 *    payload, no API key, no model internals in what is returned.
 *  - models that run their own tool loop run the caller's tools (#1975).
 */
import type { Model } from '@/shared/types/model';
import Anthropic from '@anthropic-ai/sdk';

// In-memory storage so the backend service never touches disk.
const store: Record<string, unknown> = {};
const collections = new Map<string, unknown>();
jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('@/utils/storage/backend'),
  ...jest.requireActual('../helpers/collectionStorage').collectionStorage(() => collections),
  saveItem: jest.fn(async (key: string, val: unknown) => { store[key] = val; }),
  loadItem: jest.fn(async (key: string, fallback: unknown) => {
    if (store.__throwOnLoad === key) throw new Error('storage exploded');
    return key in store ? store[key] : fallback;
  }),
}));

jest.mock('@/backend/services/flow', () => ({ flowService: {
  loadFlows: jest.fn(async () => store.flows ?? []),
} }));

// Deterministic, crypto-free encryption so key handling can be asserted.
jest.mock('@/backend/services/model/encryption', () => ({
  encryptApiKey: jest.fn(async (k: string) => `encrypted:${k}`),
  decryptApiKey: jest.fn(async (k: string) => k),
  resolveAndDecryptApiKey: jest.fn(async (k: string) => (k ? k.replace(/^encrypted:/, '') : null)),
  isEncryptionConfigured: jest.fn(async () => true),
  isUserEncryptionEnabled: jest.fn(async () => false),
  setEncryptionKey: jest.fn(async () => ({ success: true })),
  initializeDefaultEncryption: jest.fn(async () => true),
}));

// The completion-adapter seam is mocked; these tests assert what crosses it.
const mockCreateCompletion = jest.fn();
jest.mock('@/backend/services/model/adapters', () => ({
  getCompletionAdapter: jest.fn(() => ({ createCompletion: mockCreateCompletion })),
}));
jest.mock('@/backend/services/model/testConnection', () => ({ testModelConnection: jest.fn() }));

import { modelService } from '@/backend/services/model';
import { outsideAppSignInError } from '@/backend/services/model/adapters/antigravitySignIn';
import { resolveAndDecryptApiKey } from '@/backend/services/model/encryption';
import { getCompletionAdapter } from '@/backend/services/model/adapters';
import { testModelConnection } from '@/backend/services/model/testConnection';
import { GET as listModels } from '@/app/v1/models/route';
import { StorageKey } from '@/shared/types/storage';

const SECRET = 'sk-super-secret-key-123';
const ownerBinding = { ownerId: 'factory', credentialId: 'original-model-slot' };

const modelFixture = (over: Partial<Model> = {}): Model => ({
  id: 'm1',
  name: 'gpt-test',
  displayName: 'GPT Test',
  provider: 'openai',
  ApiKey: `encrypted:${SECRET}`,
  baseUrl: 'https://api.internal-provider.example/v1',
  promptTemplate: 'internal prompt template',
  temperature: '0.5',
  ...over,
} as unknown as Model);

/** A model "Use here" saved from machine C, in its current shape, so reading the models changes nothing. */
const fleetModelFixture = (): Model => modelFixture({
  id: 'fleet:m_abcdefghijklmnopqrstuvwxyz:0123456789ab', name: 'model-Claude Haiku', displayName: 'Claude Haiku · C',
  provider: 'fleet', adapter: 'fleet', ApiKey: 'encrypted:relay', supportsTools: true, promptTemplate: undefined, temperature: undefined,
  baseUrl: 'http://127.0.0.1:4200/api/fleet/machines/m_abcdefghijklmnopqrstuvwxyz/v1',
  fleet: { machineId: 'm_abcdefghijklmnopqrstuvwxyz', offered: 'Claude Haiku', callAs: 'model-Claude Haiku', kind: 'model' },
});

const completionFixture = (over: Record<string, unknown> = {}) => ({
  id: 'chatcmpl-real-123',
  object: 'chat.completion',
  created: 1_700_000_000,
  model: 'gpt-test',
  choices: [
    { index: 0, message: { role: 'assistant', content: 'Hello!' }, finish_reason: 'stop' },
  ],
  usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
  ...over,
});

beforeEach(async () => {
  for (const k of Object.keys(store)) delete store[k];
  mockCreateCompletion.mockReset();
  (getCompletionAdapter as jest.Mock).mockClear();
  privateFixture = await installPrivateProfileFixture(metadata => { store['encryption_key'] = metadata; });
  jest.mocked(testModelConnection).mockClear();
});

describe('owner-bound model storage', () => {
  it('persists only a binding and refuses a mixed local credential', async () => {
    const bound = modelFixture({ ApiKey: '', ownerCredentialBinding: ownerBinding });
    expect(await modelService.addModel(bound)).toMatchObject({ success: true });
    expect((store[StorageKey.MODELS] as Model[])[0]).toMatchObject({
      ApiKey: '', ownerCredentialBinding: ownerBinding,
    });
    expect(await modelService.updateModel({ ...bound, ApiKey: 'new-local-key' }))
      .toMatchObject({ success: false });
    expect((store[StorageKey.MODELS] as Model[])[0].ApiKey).toBe('');
    expect(await modelService.addModel(modelFixture({
      id: 'mixed', displayName: 'Mixed', ownerCredentialBinding: ownerBinding,
    }))).toMatchObject({ success: false });
    expect(await modelService.addModel(modelFixture({
      id: 'wrong-route', displayName: 'Wrong route', ApiKey: '',
      provider: 'openrouter', adapter: 'openai', ownerCredentialBinding: ownerBinding,
    }))).toMatchObject({ success: false });
  });
});

describe('fallback policy lifecycle', () => {
  const policy = (): Model => ({ id: 'policy', name: 'policy/prod', ApiKey: '', fallbackPolicy: { modelIds: ['m1', 'm2'] } });
  beforeEach(() => { store[StorageKey.MODELS] = [modelFixture(), modelFixture({ id: 'm2', displayName: 'Backup' })]; });
  it('creates and updates a policy without a provider credential on the alias', async () => {
    expect((await modelService.addModel(policy())).success).toBe(true);
    expect((await modelService.updateModel({ ...policy(), displayName: 'Production' })).success).toBe(true);
    const saved = (store[StorageKey.MODELS] as Model[]).find(item => item.id === 'policy');
    expect(saved?.ApiKey).toBe('');
    expect(saved?.fallbackPolicy?.modelIds).toEqual(['m1', 'm2']);
  });
  it('rejects dangling references and keeps a list whose member was deleted', async () => {
    expect((await modelService.addModel({ ...policy(), fallbackPolicy: { modelIds: ['m1', 'missing'] } })).success).toBe(false);
    await modelService.addModel(policy());
    expect((await modelService.deleteModel('m1')).success).toBe(true);
    const saved = (store[StorageKey.MODELS] as Model[]).find(item => item.id === 'policy');
    expect(saved?.fallbackPolicy?.modelIds).toEqual(['m1', 'm2']);
  });
  it('refuses an owner-bound fallback member on save', async () => {
    store[StorageKey.MODELS] = [
      modelFixture({ ApiKey: '', ownerCredentialBinding: ownerBinding }),
      modelFixture({ id: 'm2', displayName: 'Backup' }),
    ];
    expect(await modelService.addModel(policy())).toMatchObject({ success: false });
  });
  it('resolves the policy alias independently of other display names and keeps the actual-model receipt', async () => {
    await modelService.addModel(policy());
    (store[StorageKey.MODELS] as Model[]).push(modelFixture({ id: 'collision', displayName: 'policy/prod' }));
    const routing = { policyId: 'policy', selectedModelId: 'm2', attempts: [] };
    mockCreateCompletion.mockResolvedValue({ completion: completionFixture({ model: 'actual-backup' }), routing });
    const result = await modelService.generateChatCompletion({ caller: 'outside-app', modelIdentifier: 'policy/prod', messages: [] });
    expect(result.success).toBe(true);
    if (result.success) expect(result.completion).toMatchObject({ model: 'actual-backup', flujo_routing: routing });
    expect(mockCreateCompletion.mock.calls[0][0]).toMatchObject({ model: { id: 'policy' }, apiKey: '' });
  });
});

describe('models that have the same name', () => {
  const messages = [{ role: 'user' as const, content: 'Hi' }];
  const listedIds = async () => ((await (await listModels()).json()).data as Array<{ id: string }>).map(({ id }) => id);
  const askedModel = async (modelIdentifier: string) => {
    mockCreateCompletion.mockClear().mockResolvedValue({ completion: completionFixture() });
    await modelService.generateChatCompletion({ caller: 'outside-app', modelIdentifier, messages });
    return mockCreateCompletion.mock.calls[0]?.[0].model.id;
  };

  it('are saved, listed and called under names of their own that stay when another one is renamed or deleted', async () => {
    await modelService.addModel(modelFixture());
    expect(await modelService.addModel(modelFixture({ id: 'm2', name: 'other-tech', displayName: 'gpt test' })))
      .toMatchObject({ success: true, model: { displayName: 'gpt test', apiName: 'gpt test-2' } });
    await modelService.addModel(modelFixture({ id: 'm3', name: 'third-tech', displayName: 'Third' }));
    expect(await modelService.updateModel(modelFixture({ id: 'm3', name: 'third-tech', displayName: 'GPT Test' })))
      .toMatchObject({ success: true });
    expect(await listedIds()).toEqual(['model-GPT Test', 'model-gpt test-2', 'model-GPT Test-3']);
    expect([await askedModel('GPT Test'), await askedModel('gpt test-2'), await askedModel('GPT Test-3')]).toEqual(['m1', 'm2', 'm3']);

    await modelService.updateModel(modelFixture({ displayName: 'Main' }));
    await modelService.updateModel(modelFixture({ id: 'm3', name: 'third-tech', displayName: 'GPT Test', temperature: '1' }));
    expect(await listedIds()).toEqual(['model-Main', 'model-gpt test-2', 'model-GPT Test-3']);
    await modelService.deleteModel('m2');
    expect(await askedModel('GPT Test-3')).toBe('m3');
  });

  it('that were saved before FLUJO gave them names of their own can be told apart too', async () => {
    store[StorageKey.MODELS] = [modelFixture(), modelFixture({ id: 'm2', name: 'other-tech' })];
    expect(await listedIds()).toEqual(['model-GPT Test', 'model-GPT Test-2']);
    expect(await askedModel('GPT Test-2')).toBe('m2');
  });
});

describe('/v1/models listing', () => {
  it('discovers policies using a stable alias with no credential fields', async () => {
    store[StorageKey.FLOWS] = [];
    store[StorageKey.MODELS] = [{ id: 'p', name: 'policy/prod', displayName: 'Production', ApiKey: '', fallbackPolicy: { modelIds: ['m1', 'm2'] } }];
    const response = await listModels();
    expect(await response.json()).toEqual({ object: 'list', data: [{ id: 'policy/prod', object: 'model' }] });
  });
  it('lists flow- and model- entries with only id/object (no secrets)', async () => {
    store[StorageKey.FLOWS] = [{ id: 'f1', name: 'MyFlow', nodes: [], edges: [] }];
    store[StorageKey.MODELS] = [modelFixture()];

    const res = await listModels();
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.object).toBe('list');
    expect(body.data).toEqual([
      { id: 'flow-MyFlow', object: 'model' },
      { id: 'model-GPT Test', object: 'model' },
    ]);

    // Hard FLUJO rule: no model internals may ever be serialized to clients.
    const raw = JSON.stringify(body);
    expect(raw).not.toContain(SECRET);
    expect(raw).not.toContain('encrypted:');
    expect(raw).not.toContain('internal-provider');
    expect(raw).not.toContain('prompt template');
  });

  it('falls back to the technical name, and gives every model an id of its own', async () => {
    store[StorageKey.FLOWS] = [];
    store[StorageKey.MODELS] = [
      modelFixture({ id: 'm1', displayName: undefined }),
      modelFixture({ id: 'm2', displayName: undefined }),
      modelFixture({ id: 'm3', displayName: 'Other' }),
    ];

    const res = await listModels();
    const body = await res.json();
    expect(body.data).toEqual([
      { id: 'model-gpt-test', object: 'model' },
      { id: 'model-gpt-test-2', object: 'model' },
      { id: 'model-Other', object: 'model' },
    ]);
  });

  it('hides Antigravity models on the computer\'s Google sign-in, and policies made only of them', async () => {
    store[StorageKey.FLOWS] = [];
    store[StorageKey.MODELS] = [
      modelFixture({ id: 'signed-in', displayName: 'Agy account', provider: 'antigravity-cli', adapter: 'antigravity-cli', ApiKey: '' }),
      modelFixture({ id: 'provider-only', displayName: 'Agy default', provider: 'antigravity-cli', adapter: undefined, ApiKey: '' }),
      modelFixture({ id: 'keyed', displayName: 'Agy keyed', provider: 'antigravity-cli', adapter: 'antigravity-cli' }),
      { id: 'p1', name: 'policy/agy-only', ApiKey: '', fallbackPolicy: { modelIds: ['signed-in', 'provider-only'] } },
      { id: 'p2', name: 'policy/mixed', ApiKey: '', fallbackPolicy: { modelIds: ['signed-in', 'keyed'] } },
    ];
    const body = await (await listModels()).json();
    expect(body.data).toEqual([
      { id: 'model-Agy keyed', object: 'model' },
      { id: 'policy/mixed', object: 'model' },
    ]);
  });

  it('degrades to flows-only when model storage fails', async () => {
    store[StorageKey.FLOWS] = [{ id: 'f1', name: 'MyFlow', nodes: [], edges: [] }];
    store.__throwOnLoad = StorageKey.MODELS;

    const res = await listModels();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual([{ id: 'flow-MyFlow', object: 'model' }]);
  });
});

describe('ModelService.testModel — local CLI authentication', () => {
  it('tests a saved Antigravity CLI model with an empty key', async () => {
    store[StorageKey.MODELS] = [modelFixture({ name: 'flash', provider: 'antigravity-cli', adapter: 'antigravity-cli', ApiKey: '' })];
    await modelService.testModel({ modelId: 'm1' });
    expect(testModelConnection).toHaveBeenCalledWith(expect.objectContaining({ apiKey: '', adapter: 'antigravity-cli', provider: 'antigravity-cli', modelName: 'flash' }));
  });

  it('tests an unsaved Antigravity CLI connection without requiring an API key', async () => {
    await modelService.testModel({ name: 'flash', adapter: 'antigravity-cli', provider: 'antigravity-cli' });
    expect(testModelConnection).toHaveBeenCalledWith(expect.objectContaining({ apiKey: '', adapter: 'antigravity-cli' }));
  });

  it('resolves a provider-only Antigravity CLI diagnostic request to the local-auth adapter', async () => {
    await modelService.testModel({ name: 'flash', provider: 'antigravity-cli' });
    expect(testModelConnection).toHaveBeenCalledWith(expect.objectContaining({
      apiKey: '', adapter: 'antigravity-cli', provider: 'antigravity-cli', modelName: 'flash',
    }));
  });

  it('tests a saved provider-only Antigravity CLI connection without requiring a key', async () => {
    store[StorageKey.MODELS] = [modelFixture({ name: 'flash', provider: 'antigravity-cli', adapter: undefined, ApiKey: '' })];
    await modelService.testModel({ modelId: 'm1' });
    expect(testModelConnection).toHaveBeenCalledWith(expect.objectContaining({ apiKey: '', adapter: 'antigravity-cli' }));
  });

  it('does not substitute a saved key after an explicitly supplied draft binding fails', async () => {
    store[StorageKey.MODELS] = [modelFixture({ provider: 'antigravity-cli', adapter: 'antigravity-cli' })];
    jest.mocked(resolveAndDecryptApiKey).mockClear();
    jest.mocked(resolveAndDecryptApiKey).mockResolvedValueOnce(null);
    await expect(modelService.testModel({ modelId: 'm1', apiKey: '${env:MISSING_DRAFT_KEY}' }))
      .rejects.toThrow('Could not resolve an API key');
    expect(resolveAndDecryptApiKey).toHaveBeenCalledTimes(1);
    expect(resolveAndDecryptApiKey).toHaveBeenCalledWith('${env:MISSING_DRAFT_KEY}', expect.objectContaining({ kind: 'ai' }));
    expect(testModelConnection).not.toHaveBeenCalled();
  });

  it('uses local Google authentication when a saved connection key is explicitly cleared for testing', async () => {
    store[StorageKey.MODELS] = [modelFixture({ provider: 'antigravity-cli', adapter: 'antigravity-cli' })];
    await modelService.testModel({ modelId: 'm1', apiKey: '' });
    expect(testModelConnection).toHaveBeenCalledWith(expect.objectContaining({ apiKey: '', adapter: 'antigravity-cli' }));
  });

  it('fails a key binding instead of switching the test to local Google authentication', async () => {
    store[StorageKey.MODELS] = [modelFixture({ provider: 'antigravity-cli', adapter: 'antigravity-cli', ApiKey: '${env:MISSING_KEY}' })];
    jest.mocked(resolveAndDecryptApiKey).mockResolvedValueOnce(null);
    await expect(modelService.testModel({ modelId: 'm1' })).rejects.toThrow('Could not resolve an API key');
    expect(testModelConnection).not.toHaveBeenCalled();
  });

  it('tests a saved Claude model without a token on the computer\'s claude login (#1740)', async () => {
    store[StorageKey.MODELS] = [modelFixture({ name: 'sonnet', provider: 'claude-subscription', adapter: 'claude-cli', ApiKey: '' })];
    await modelService.testModel({ modelId: 'm1' });
    expect(testModelConnection).toHaveBeenCalledWith(expect.objectContaining({ apiKey: '', adapter: 'claude-cli', modelName: 'sonnet' }));
  });

  it('fails a Claude token binding instead of switching to the computer\'s claude login', async () => {
    store[StorageKey.MODELS] = [modelFixture({ provider: 'claude-subscription', adapter: 'claude-cli', ApiKey: '${global:CLAUDE_TOKEN}' })];
    jest.mocked(resolveAndDecryptApiKey).mockResolvedValueOnce(null);
    await expect(modelService.testModel({ modelId: 'm1' })).rejects.toThrow('Could not resolve an API key');
    expect(testModelConnection).not.toHaveBeenCalled();
  });

  it('still rejects empty-key native Gemini diagnostic requests', async () => {
    await expect(modelService.testModel({ name: 'gemini-2.5-flash', provider: 'gemini', adapter: 'gemini' })).rejects.toThrow('Could not resolve an API key');
    expect(testModelConnection).not.toHaveBeenCalled();
  });
});

describe('ModelService.generateChatCompletion — resolution', () => {
  const messages = [{ role: 'user' as const, content: 'Hi' }];

  it('resolves by display name (case-insensitive) and calls the adapter with the decrypted key', async () => {
    store[StorageKey.MODELS] = [modelFixture()];
    mockCreateCompletion.mockResolvedValue({ completion: completionFixture() });

    const result = await modelService.generateChatCompletion({ caller: 'outside-app',
      modelIdentifier: 'gpt test'.toUpperCase(), // "GPT TEST" → matches "GPT Test"
      messages,
    });

    expect(result.success).toBe(true);
    expect(mockCreateCompletion).toHaveBeenCalledTimes(1);
    const input = mockCreateCompletion.mock.calls[0][0];
    expect(input.model.id).toBe('m1');
    expect(input.apiKey).toBe(SECRET); // decrypted, backend-only
    expect(input.messages).toEqual(messages);
    expect(input.temperature).toBe(0.5); // model default when the request has none
    expect(input.maxTurns).toBe(1); // single-turn semantics
  });

  it('refuses an owner-bound model before any direct adapter call', async () => {
    store[StorageKey.MODELS] = [modelFixture({ ApiKey: '', ownerCredentialBinding: ownerBinding })];
    const result = await modelService.generateChatCompletion({ caller: 'outside-app', modelIdentifier: 'GPT Test', messages });
    expect(result).toMatchObject({ success: false, statusCode: 403,
      error: { code: 'owner_model_step_required' } });
    expect(mockCreateCompletion).not.toHaveBeenCalled();
  });

  it.each([true, false])('refuses a bound technical-name/display-name collision before local key resolution (bound first: %s)', async boundFirst => {
    const bound = modelFixture({ id: 'bound', displayName: undefined, ApiKey: '', ownerCredentialBinding: ownerBinding });
    const ordinary = modelFixture({ id: 'ordinary', name: 'other-model', displayName: 'gpt-test' });
    store[StorageKey.MODELS] = boundFirst ? [bound, ordinary] : [ordinary, bound];
    (resolveAndDecryptApiKey as jest.Mock).mockClear();

    const result = await modelService.generateChatCompletion({ caller: 'outside-app', modelIdentifier: 'gpt-test', messages });

    expect(result).toMatchObject({ success: false, statusCode: 403,
      error: { code: 'owner_model_step_required' } });
    expect(resolveAndDecryptApiKey).not.toHaveBeenCalled();
    expect(mockCreateCompletion).not.toHaveBeenCalled();
  });

  it('keeps a distinct ordinary display alias usable beside a bound model', async () => {
    store[StorageKey.MODELS] = [
      modelFixture({ id: 'bound', displayName: undefined, ApiKey: '', ownerCredentialBinding: ownerBinding }),
      modelFixture({ id: 'ordinary', name: 'other-model', displayName: 'Ordinary' }),
    ];
    mockCreateCompletion.mockResolvedValue({ completion: completionFixture() });

    const result = await modelService.generateChatCompletion({ caller: 'outside-app', modelIdentifier: 'Ordinary', messages });

    expect(result.success).toBe(true);
    expect(mockCreateCompletion).toHaveBeenCalledWith(expect.objectContaining({
      model: expect.objectContaining({ id: 'ordinary' }), apiKey: SECRET,
    }));
  });

  it('refuses a persisted policy with an owner-bound member before routing', async () => {
    store[StorageKey.MODELS] = [
      modelFixture({ ApiKey: '', ownerCredentialBinding: ownerBinding }),
      modelFixture({ id: 'm2', displayName: 'Backup' }),
      { id: 'policy', name: 'policy/prod', ApiKey: '', fallbackPolicy: { modelIds: ['m1', 'm2'] } },
    ];
    const result = await modelService.generateChatCompletion({ caller: 'outside-app', modelIdentifier: 'policy/prod', messages });
    expect(result).toMatchObject({ success: false, statusCode: 403,
      error: { code: 'owner_model_step_required' } });
    expect(mockCreateCompletion).not.toHaveBeenCalled();
  });

  it('falls back to the technical name when no display name matches', async () => {
    store[StorageKey.MODELS] = [modelFixture({ displayName: 'Something Else' })];
    mockCreateCompletion.mockResolvedValue({ completion: completionFixture() });

    const result = await modelService.generateChatCompletion({ caller: 'outside-app',
      modelIdentifier: 'gpt-test',
      messages,
      temperature: 0.9,
    });

    expect(result.success).toBe(true);
    expect(mockCreateCompletion.mock.calls[0][0].temperature).toBe(0.9); // request wins
  });

  it('returns 404 model_not_found for an unknown identifier', async () => {
    store[StorageKey.MODELS] = [modelFixture()];

    const result = await modelService.generateChatCompletion({ caller: 'outside-app',
      modelIdentifier: 'nope',
      messages,
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.statusCode).toBe(404);
      expect(result.error.code).toBe('model_not_found');
    }
    expect(mockCreateCompletion).not.toHaveBeenCalled();
  });

  it('returns 400 model_ambiguous when the technical name matches several models', async () => {
    store[StorageKey.MODELS] = [
      modelFixture({ id: 'm1', name: 'openrouter/auto', displayName: 'A' }),
      modelFixture({ id: 'm2', name: 'openrouter/auto', displayName: 'B' }),
    ];

    const result = await modelService.generateChatCompletion({ caller: 'outside-app',
      modelIdentifier: 'openrouter/auto',
      messages,
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.statusCode).toBe(400);
      expect(result.error.code).toBe('model_ambiguous');
    }
    expect(mockCreateCompletion).not.toHaveBeenCalled();
  });

  // A model that runs its own tool loop (Claude, Codex, Antigravity, or a
  // policy) gets the caller's tools through the relay (#1975): its call comes
  // back as tool_calls with a FLUJO id, and the next request's result goes on
  // in the same run, which receives it as the tool result.
  const ownLoopAdapter = () => mockCreateCompletion.mockImplementation(async (input: {
    clientToolRelay?: { call: (call: { name: string; arguments: string; providerCallId?: string }, signal: AbortSignal) => Promise<{ content: Array<{ type: string; text?: string }> }> };
    signal: AbortSignal; maxTurns?: number;
  }) => {
    if (!input.clientToolRelay) throw new Error('The tool "lookup" was offered without a way to run it.');
    const result = await input.clientToolRelay.call({ name: 'lookup', arguments: '{"city":"Graz"}', providerCallId: 'native-1' }, input.signal);
    return { completion: completionFixture({ choices: [{ index: 0, finish_reason: 'stop', logprobs: null,
      message: { role: 'assistant', content: `The answer is ${result.content.map(part => part.text).join('')}.`, refusal: null } }] }) };
  });
  const lookupTool = [{ type: 'function' as const, function: { name: 'lookup', parameters: { type: 'object', properties: { city: { type: 'string' } } } } }];

  it.each([
    ['claude-cli', { adapter: 'claude-cli' }, 'outside-app'],
    ['codex-cli', { provider: 'openai', adapter: 'codex-cli' }, 'outside-app'],
    ['antigravity-cli, provider only', { provider: 'antigravity-cli', adapter: undefined }, 'outside-app'],
    ['antigravity-cli adapter', { provider: 'antigravity-cli', adapter: 'antigravity-cli', ApiKey: '' }, 'flujo'],
  ] as const)('runs caller tools for %s: the call comes back and the result continues the same run', async (_label, over, caller) => {
    store[StorageKey.MODELS] = [modelFixture(over as Partial<Model>)];
    ownLoopAdapter();

    const first = await modelService.generateChatCompletion({ caller, modelIdentifier: 'GPT Test', messages, tools: lookupTool });

    expect(first.success).toBe(true);
    if (!first.success) return;
    const choice = first.completion.choices[0];
    expect(choice.finish_reason).toBe('tool_calls');
    const call = choice.message.tool_calls![0] as { id: string; function: { name: string; arguments: string } };
    expect(call.id).toMatch(/^call_flujo_[0-9a-f]{32}$/);
    expect(call.function).toEqual({ name: 'lookup', arguments: '{"city":"Graz"}' });
    expect(mockCreateCompletion.mock.calls[0][0].maxTurns).toBeUndefined();

    const second = await modelService.generateChatCompletion({ caller, modelIdentifier: 'GPT Test', tools: lookupTool, messages: [
      ...messages,
      { role: 'assistant', content: null, tool_calls: [{ id: call.id, type: 'function', function: call.function }] },
      { role: 'tool', tool_call_id: call.id, content: '42' },
    ] });

    expect(second.success && second.completion.choices[0].message.content).toBe('The answer is 42.');
    expect(mockCreateCompletion).toHaveBeenCalledTimes(1);
  });

  it('runs caller tools for a fallback policy whose first member runs its own tool loop', async () => {
    const member = modelFixture({ id: 'member', name: 'claude-member', displayName: 'Claude Member', adapter: 'claude-cli' } as Partial<Model>);
    const second = modelFixture({ id: 'second', name: 'gpt-second', displayName: 'GPT Second' });
    store[StorageKey.MODELS] = [member, second, { id: 'policy', name: 'policy/team', ApiKey: '',
      fallbackPolicy: { modelIds: ['member', 'second'] } } as unknown as Model];
    ownLoopAdapter();

    const first = await modelService.generateChatCompletion({ caller: 'outside-app', modelIdentifier: 'policy/team', messages, tools: lookupTool });

    expect(first.success).toBe(true);
    if (!first.success) return;
    expect(first.completion.choices[0].finish_reason).toBe('tool_calls');
    expect(mockCreateCompletion.mock.calls[0][0].clientToolRelay).toBeDefined();
  });

  it('answers a late result from the history it was sent when the run that made the call is gone', async () => {
    store[StorageKey.MODELS] = [modelFixture({ adapter: 'claude-cli' } as Partial<Model>)];
    mockCreateCompletion.mockResolvedValue({ completion: completionFixture() });
    const lateId = `call_flujo_${'a'.repeat(32)}`;

    const result = await modelService.generateChatCompletion({ caller: 'outside-app', modelIdentifier: 'GPT Test', tools: lookupTool, messages: [
      ...messages,
      { role: 'assistant', content: null, tool_calls: [{ id: lateId, type: 'function', function: { name: 'lookup', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: lateId, content: '42' },
    ] });

    expect(result.success).toBe(true);
    const input = mockCreateCompletion.mock.calls[0][0];
    expect(input.messages.at(-1)).toEqual({ role: 'tool', tool_call_id: lateId, content: '42' });
    expect(input.clientToolRelay).toBeDefined();
  });


  it('runs an empty-key Antigravity CLI connection on local Google authentication for FLUJO itself', async () => {
    store[StorageKey.MODELS] = [modelFixture({ name: 'flash', provider: 'antigravity-cli', adapter: 'antigravity-cli', ApiKey: '' })];
    mockCreateCompletion.mockResolvedValue({ completion: completionFixture() });
    const result = await modelService.generateChatCompletion({ caller: 'flujo', modelIdentifier: 'GPT Test', messages });
    expect(result.success).toBe(true);
    expect(mockCreateCompletion).toHaveBeenCalledWith(expect.objectContaining({
      caller: 'flujo', apiKey: '', model: expect.objectContaining({ adapter: 'antigravity-cli' }),
    }));
  });

  it('runs a provider-only Antigravity CLI connection with its default local-auth adapter for FLUJO itself', async () => {
    store[StorageKey.MODELS] = [modelFixture({ name: 'flash', provider: 'antigravity-cli', adapter: undefined, ApiKey: '' })];
    mockCreateCompletion.mockResolvedValue({ completion: completionFixture() });
    const result = await modelService.generateChatCompletion({ caller: 'flujo', modelIdentifier: 'GPT Test', messages });
    expect(result.success).toBe(true);
    expect(mockCreateCompletion).toHaveBeenCalledWith(expect.objectContaining({
      apiKey: '', model: expect.objectContaining({ provider: 'antigravity-cli' }),
    }));
  });

  it.each([
    ['saved adapter', 'antigravity-cli' as const],
    ['provider only', undefined],
  ])('refuses an outside app an Antigravity model on the computer\'s Google sign-in (%s)', async (_label, adapter) => {
    store[StorageKey.MODELS] = [modelFixture({ name: 'flash', provider: 'antigravity-cli', adapter, ApiKey: '  ' })];
    const result = await modelService.generateChatCompletion({ caller: 'outside-app', modelIdentifier: 'GPT Test', messages });
    expect(result).toMatchObject({ success: false, statusCode: 403, error: {
      type: 'permission_error', code: 'antigravity_sign_in_not_for_outside_apps', param: 'model',
      message: expect.stringMatching(/Google sign-in of the computer running FLUJO[\s\S]*add a Gemini API key to the model in FLUJO, or choose another model/),
    } });
    expect(mockCreateCompletion).not.toHaveBeenCalled();
  });

  it('refuses an outside app, or a linked machine, a model that runs on another machine of the fleet (#1954)', async () => {
    const fleet = fleetModelFixture();
    store[StorageKey.MODELS] = [fleet, modelFixture({ id: 'own', displayName: 'Own model' })];
    const refused = await modelService.generateChatCompletion({ caller: 'outside-app', modelIdentifier: 'Claude Haiku · C', messages });
    expect(refused).toMatchObject({ success: false, statusCode: 403, error: {
      type: 'permission_error', code: 'fleet_model_not_for_outside_apps', param: 'model',
      message: expect.stringMatching(/runs on another machine of this FLUJO's fleet[\s\S]*use the model on the machine it runs on/),
    } });
    expect(mockCreateCompletion).not.toHaveBeenCalled();
    expect((await modelService.loadModelsFor('outside-app')).map(model => model.id)).toEqual(['own']);
    expect((await modelService.loadModelsFor('flujo')).map(model => model.id)).toEqual([fleet.id, 'own']);
  });

  it('refuses an outside app a policy whose members all run elsewhere, and lets it use one with a member of this machine', async () => {
    const fleet = fleetModelFixture();
    store[StorageKey.MODELS] = [
      fleet,
      modelFixture({ id: 'agy', displayName: 'Agy', provider: 'antigravity-cli', adapter: 'antigravity-cli', ApiKey: '' }),
      { id: 'p', name: 'policy/elsewhere', ApiKey: '', fallbackPolicy: { modelIds: [fleet.id, 'agy'] } },
    ];
    const refused = await modelService.generateChatCompletion({ caller: 'outside-app', modelIdentifier: 'policy/elsewhere', messages });
    expect(refused).toMatchObject({ success: false, statusCode: 403, error: { code: 'fleet_model_not_for_outside_apps',
      message: expect.stringMatching(/^Every model in this fallback policy runs on another machine/) } });
    expect(mockCreateCompletion).not.toHaveBeenCalled();
  });

  it('lets an outside app use an Antigravity model that has its own Gemini API key', async () => {
    store[StorageKey.MODELS] = [modelFixture({ name: 'flash', provider: 'antigravity-cli', adapter: 'antigravity-cli' })];
    mockCreateCompletion.mockResolvedValue({ completion: completionFixture() });
    const result = await modelService.generateChatCompletion({ caller: 'outside-app', modelIdentifier: 'GPT Test', messages });
    expect(result.success).toBe(true);
    expect(mockCreateCompletion).toHaveBeenCalledWith(expect.objectContaining({ caller: 'outside-app', apiKey: SECRET }));
  });

  it('refuses an outside app a policy whose members all run on the computer\'s Google sign-in', async () => {
    store[StorageKey.MODELS] = [
      modelFixture({ id: 'a', displayName: 'Agy A', provider: 'antigravity-cli', adapter: 'antigravity-cli', ApiKey: '' }),
      modelFixture({ id: 'b', displayName: 'Agy B', provider: 'antigravity-cli', adapter: 'antigravity-cli', ApiKey: '' }),
      { id: 'p', name: 'policy/agy', ApiKey: '', fallbackPolicy: { modelIds: ['a', 'b'] } },
    ];
    const refused = await modelService.generateChatCompletion({ caller: 'outside-app', modelIdentifier: 'policy/agy', messages });
    expect(refused).toMatchObject({ success: false, statusCode: 403, error: { code: 'antigravity_sign_in_not_for_outside_apps',
      message: expect.stringMatching(/^Every model in this fallback policy[\s\S]*add a Gemini API key to one of its models/) } });
    expect(mockCreateCompletion).not.toHaveBeenCalled();

    (store[StorageKey.MODELS] as Model[])[1] = modelFixture({ id: 'b', displayName: 'Keyed B', provider: 'antigravity-cli', adapter: 'antigravity-cli' });
    mockCreateCompletion.mockResolvedValue({ completion: completionFixture() });
    const allowed = await modelService.generateChatCompletion({ caller: 'outside-app', modelIdentifier: 'policy/agy', messages });
    expect(allowed.success).toBe(true);
    // The policy itself skips the sign-in member for this caller.
    expect(mockCreateCompletion).toHaveBeenCalledWith(expect.objectContaining({ caller: 'outside-app', model: expect.objectContaining({ id: 'p' }) }));
  });

  it('answers the refusal of a sign-in run that reaches the adapter in the same plain words', async () => {
    store[StorageKey.MODELS] = [modelFixture()];
    mockCreateCompletion.mockRejectedValue(outsideAppSignInError());
    const result = await modelService.generateChatCompletion({ caller: 'outside-app', modelIdentifier: 'GPT Test', messages });
    expect(result).toMatchObject({ success: false, statusCode: 403, error: {
      type: 'permission_error', code: 'antigravity_sign_in_not_for_outside_apps', param: 'model' } });
  });



  it('does not switch a failed Antigravity CLI key binding to the local Google account', async () => {
    store[StorageKey.MODELS] = [modelFixture({ provider: 'antigravity-cli', adapter: 'antigravity-cli', ApiKey: '${env:MISSING_KEY}' })];
    jest.mocked(resolveAndDecryptApiKey).mockResolvedValueOnce(null);
    const result = await modelService.generateChatCompletion({ caller: 'outside-app', modelIdentifier: 'GPT Test', messages });
    expect(result.success).toBe(false);
    expect(mockCreateCompletion).not.toHaveBeenCalled();
  });

  it('still requires an API key for native Gemini', async () => {
    store[StorageKey.MODELS] = [modelFixture({ provider: 'gemini', adapter: 'gemini', ApiKey: '' })];
    const result = await modelService.generateChatCompletion({ caller: 'outside-app', modelIdentifier: 'GPT Test', messages });
    expect(result.success).toBe(false);
    expect(mockCreateCompletion).not.toHaveBeenCalled();
  });
});

describe('ModelService.generateChatCompletion — responses & errors', () => {
  const messages = [{ role: 'user' as const, content: 'Hi' }];

  beforeEach(() => {
    store[StorageKey.MODELS] = [modelFixture()];
  });

  it('returns the OpenAI-shaped completion with the public model- id', async () => {
    mockCreateCompletion.mockResolvedValue({ completion: completionFixture() });

    const result = await modelService.generateChatCompletion({ caller: 'outside-app',
      modelIdentifier: 'GPT Test',
      messages,
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.completion.model).toBe('model-GPT Test');
      expect(result.completion.choices[0].message.content).toBe('Hello!');
      expect(result.completion.usage).toEqual({ prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 });

      // Nothing sensitive leaks through the serialized response.
      const raw = JSON.stringify(result.completion);
      expect(raw).not.toContain(SECRET);
      expect(raw).not.toContain('internal-provider');
    }
  });

  it('passes client tools through and returns tool_calls untouched', async () => {
    const toolCalls = [
      { id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Bogota"}' } },
    ];
    mockCreateCompletion.mockResolvedValue({
      completion: completionFixture({
        choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: toolCalls }, finish_reason: 'tool_calls' }],
      }),
    });

    const tools = [{ type: 'function' as const, function: { name: 'get_weather', parameters: {} } }];
    const result = await modelService.generateChatCompletion({ caller: 'outside-app',
      modelIdentifier: 'GPT Test',
      messages,
      tools,
    });

    expect(mockCreateCompletion.mock.calls[0][0].tools).toEqual(tools);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.completion.choices[0].message.tool_calls).toEqual(toolCalls);
    }
  });

  it('sanitizes an in-band provider error (no raw payload echo)', async () => {
    mockCreateCompletion.mockResolvedValue({
      completion: {
        error: {
          message: 'Provider exploded',
          code: 'upstream_boom',
          type: 'provider_error_type',
          metadata: {
            provider_name: 'SomeUpstream',
            raw: JSON.stringify({ error: { message: 'quota exceeded' } }),
            echoed_request_headers: { authorization: `Bearer ${SECRET}` },
          },
        },
      },
    });

    const result = await modelService.generateChatCompletion({ caller: 'outside-app',
      modelIdentifier: 'GPT Test',
      messages,
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.statusCode).toBe(502);
      expect(result.error.code).toBe('upstream_boom');
      expect(result.error.message).toContain('Provider exploded');
      expect(result.error.message).toContain('SomeUpstream');
      expect(result.error.message).toContain('quota exceeded');
      // The raw provider body (which echoed the key) must NOT pass through.
      const raw = JSON.stringify(result);
      expect(raw).not.toContain(SECRET);
      expect(raw).not.toContain('echoed_request_headers');
    }
  });

  it('maps a thrown error to a 500 without leaking internals', async () => {
    mockCreateCompletion.mockRejectedValue(new Error('socket hang up'));

    const result = await modelService.generateChatCompletion({ caller: 'outside-app',
      modelIdentifier: 'GPT Test',
      messages,
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.statusCode).toBe(500);
      expect(result.error.code).toBe('internal_error');
      expect(JSON.stringify(result)).not.toContain(SECRET);
    }
  });

  it('keeps the status of a refusal from the Anthropic SDK so the client does not retry it forever', async () => {
    const body = { type: 'error', error: { type: 'invalid_request_error', message: 'messages.142: `tool_use` ids were found without `tool_result` blocks' } };
    mockCreateCompletion.mockRejectedValue(new Anthropic.BadRequestError(400, body, undefined, new Headers({ 'request-id': 'req_1' })));

    const result = await modelService.generateChatCompletion({ caller: 'outside-app', modelIdentifier: 'GPT Test', messages });

    expect(result).toEqual({
      success: false,
      statusCode: 400,
      error: { message: body.error.message, type: 'invalid_request_error', code: 'provider_error', param: null },
    });
  });

  it('keeps the status of a provider refusal that has no readable body', async () => {
    mockCreateCompletion.mockRejectedValue(new Anthropic.RateLimitError(429, undefined, undefined, new Headers()));

    const result = await modelService.generateChatCompletion({ caller: 'outside-app', modelIdentifier: 'GPT Test', messages });

    expect(result).toMatchObject({ success: false, statusCode: 429, error: { message: 'The provider refused the request (HTTP 429).', code: 'provider_error' } });
  });

  it('rejects a completion without choices as an invalid provider response', async () => {
    mockCreateCompletion.mockResolvedValue({ completion: { id: 'x', choices: [] } });

    const result = await modelService.generateChatCompletion({ caller: 'outside-app',
      modelIdentifier: 'GPT Test',
      messages,
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.statusCode).toBe(502);
      expect(result.error.code).toBe('invalid_provider_response');
    }
  });
});
