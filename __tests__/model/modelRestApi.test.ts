import { installPrivateProfileFixture } from '../utils/privateProfileFixture';
let privateFixture: Awaited<ReturnType<typeof installPrivateProfileFixture>>;
afterEach(async () => { await privateFixture?.restore(); });
/**
 * Regression test for the Model REST API.
 *
 * The model HTTP surface was reworked from an action-based POST dispatcher
 * (`{ action: 'addModel' | 'updateModel' | 'deleteModel' }` + `?id=` query params)
 * into standard REST resource routing:
 *
 *   GET    /api/model        -> list
 *   POST   /api/model        -> create (body = Model)
 *   GET    /api/model/{id}   -> read
 *   PUT    /api/model/{id}   -> update (path id authoritative)
 *   DELETE /api/model/{id}   -> delete (204)
 *
 * These tests drive the real route handlers + adapter + backend service against
 * in-memory storage, asserting status codes, the create/read/update/delete cycle,
 * that the path id wins on PUT, and that API keys are masked on the way out.
 */
import type { Model } from '@/shared/types/model';

// In-memory storage so the backend service never touches disk.
const store: Record<string, unknown> = {};
jest.mock('@/utils/storage/backend', () => ({
  saveItem: jest.fn(async (key: string, val: unknown) => { store[key] = val; }),
  loadItem: jest.fn(async (key: string, fallback: unknown) => (key in store ? store[key] : fallback)),
  runInWriteChain: jest.fn(async (_key: string, task: () => Promise<unknown>) => task()),
}));

// Deterministic, crypto-free encryption so we can assert key handling without key setup.
jest.mock('@/backend/services/model/encryption', () => ({
  encryptApiKey: jest.fn(async (k: string) => `encrypted:${k}`),
  decryptApiKey: jest.fn(async (k: string) => k),
  resolveAndDecryptApiKey: jest.fn(async (k: string) => k),
  isEncryptionConfigured: jest.fn(async () => true),
  isUserEncryptionEnabled: jest.fn(async () => false),
  setEncryptionKey: jest.fn(async () => ({ success: true })),
  initializeDefaultEncryption: jest.fn(async () => true),
}));

const mockAdoptFirstModel = jest.fn(async (_model: unknown) => true);
jest.mock('@/backend/services/flow/defaultAgent', () => ({
  adoptFirstModelForDefaultAgent: (model: unknown) => mockAdoptFirstModel(model),
}));
jest.mock('@/backend/services/flow', () => ({
  flowService: { loadFlows: async () => [] },
}));
jest.mock('@/backend/services/flow/flowRewrite', () => ({
  rewriteSavedFlow: jest.fn(),
}));

const mockTestModelConnection = jest.fn(async (_params: unknown) => ({ ok: true }));
jest.mock('@/backend/services/model/testConnection', () => ({
  testModelConnection: (params: unknown) => mockTestModelConnection(params),
}));

import { POST as testModel } from '@/app/api/model/test/route';
import { GET as listModels, POST as createModel } from '@/app/api/model/route';
import { GET as getModel, PUT as updateModel, DELETE as deleteModel } from '@/app/api/model/[id]/route';
import { withModelCatalogLease } from '@/backend/services/model/catalogAdmission';
import { MASKED_API_KEY } from '@/shared/types/constants';

// The handlers only call request.json(); a minimal stub stands in for NextRequest.
const req = (body?: unknown) => ({ json: async () => body }) as any;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

const modelFixture = (over: Partial<Model> = {}): Model => ({
  id: 'm1',
  name: 'gpt-test',
  displayName: 'GPT Test',
  provider: 'openai',
  ApiKey: 'sk-secret-123',
  baseUrl: 'https://api.openai.com/v1',
  ...over,
} as unknown as Model);

beforeEach(async () => {
  for (const k of Object.keys(store)) delete store[k];
  mockTestModelConnection.mockClear();
    privateFixture = await installPrivateProfileFixture(metadata => { store['encryption_key'] = metadata; });
});

describe('Model REST API', () => {
  it('GET /api/model returns an empty list initially', async () => {
    const res = await listModels();
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual([]);
  });

  it('POST /api/model creates a model (201) and masks the API key', async () => {
    const res = await createModel(req(modelFixture()));
    expect(res.status).toBe(201);
    const created = await res.json();
    expect(created.id).toBe('m1');
    // The real key must never leave the server.
    expect(created.ApiKey).toBe(MASKED_API_KEY);
  });

  it('a duplicate created from the masked key copies its source credential server-side (#1278)', async () => {
    await createModel(req(modelFixture()));
    const res = await createModel(req({
      ...modelFixture({ id: 'm2', displayName: 'GPT Test (copy)', name: 'gpt-other' }),
      ApiKey: MASKED_API_KEY,
      credentialSourceId: 'm1',
    }));
    expect(res.status).toBe(201);
    const stored = store['models'] as Array<Model & { credentialSourceId?: string }>;
    const copy = stored.find(model => model.id === 'm2')!;
    expect(copy.ApiKey).toBe('encrypted:sk-secret-123');
    expect(copy.credentialSourceId).toBeUndefined();
    // Without a source, the mask never becomes a key.
    await createModel(req({ ...modelFixture({ id: 'm3', displayName: 'No source' }), ApiKey: MASKED_API_KEY }));
    expect((store['models'] as Model[]).find(model => model.id === 'm3')!.ApiKey).toBe('');
  });

  describe('a stored key stays with the address and provider it was saved for', () => {
    const storedModel = (id = 'm1') => (store['models'] as Array<Model & Record<string, unknown>>).find(model => model.id === id)!;

    it.each<[string, Partial<Model>]>([
      ['another address', { baseUrl: 'https://other.example/v1' }],
      ['another port', { baseUrl: 'https://api.openai.com:8443/v1' }],
      ['another provider', { provider: 'openrouter' }],
      ['the address of a command-line tool', { provider: 'claude-subscription', adapter: 'claude-cli', baseUrl: '' }],
    ])('PUT saves %s and everything else, but asks for the key again', async (_, change) => {
      await createModel(req(modelFixture()));
      for (const ApiKey of [MASKED_API_KEY, 'encrypted:sk-secret-123']) {
        const res = await updateModel(req(modelFixture({ ...change, displayName: 'Renamed', ApiKey })), ctx('m1'));
        expect(res.status).toBe(200);
        expect((await res.json()).ApiKey).toBe('');
        expect(storedModel()).toMatchObject({ ...change, displayName: 'Renamed', ApiKey: '' });
        store['models'] = [modelFixture({ ApiKey: 'encrypted:sk-secret-123' })];
      }
    });

    it('PUT keeps the key for a new name and for another path at the same address', async () => {
      await createModel(req(modelFixture()));
      await updateModel(req(modelFixture({ displayName: 'Renamed', ApiKey: MASKED_API_KEY })), ctx('m1'));
      await updateModel(req(modelFixture({ baseUrl: 'https://API.openai.com./v2', ApiKey: MASKED_API_KEY })), ctx('m1'));
      expect(storedModel()).toMatchObject({ baseUrl: 'https://API.openai.com./v2', ApiKey: 'encrypted:sk-secret-123' });
    });

    it('PUT takes a key typed for the new address', async () => {
      await createModel(req(modelFixture()));
      await updateModel(req(modelFixture({ baseUrl: 'https://other.example/v1', ApiKey: 'sk-other' })), ctx('m1'));
      expect(storedModel()).toMatchObject({ baseUrl: 'https://other.example/v1', ApiKey: 'encrypted:sk-other' });
    });

    it('PUT keeps an Ollama model usable at another address, which needs no key', async () => {
      const ollama = { provider: 'ollama' as const, baseUrl: 'http://localhost:11434/v1' };
      await createModel(req(modelFixture({ ...ollama, ApiKey: 'ollama' })));
      await updateModel(req(modelFixture({ ...ollama, baseUrl: 'http://192.168.0.7:11434/v1', ApiKey: MASKED_API_KEY })), ctx('m1'));
      expect(storedModel().ApiKey).toBe('encrypted:ollama');
    });

    it('treats a workspace variable as stored until the person chooses it for the new address', async () => {
      const ApiKey = '${global:OPENAI}';
      await createModel(req(modelFixture({ ApiKey })));
      const moved = modelFixture({ ApiKey, baseUrl: 'https://other.example/v1' });
      await updateModel(req(moved), ctx('m1'));
      expect(storedModel().ApiKey).toBe('');

      store['models'] = [modelFixture({ ApiKey })];
      await updateModel(req({ ...moved, keyChosenHere: true }), ctx('m1'));
      expect(storedModel().ApiKey).toBe(ApiKey);
      expect(storedModel().keyChosenHere).toBeUndefined();
    });

    it('POST copies a key or a used variable only to the same address', async () => {
      await createModel(req(modelFixture()));
      const copy = modelFixture({ id: 'm2', displayName: 'Copy', ApiKey: MASKED_API_KEY, baseUrl: 'https://other.example/v1' });
      expect((await createModel(req({ ...copy, credentialSourceId: 'm1' }))).status).toBe(201);
      expect(storedModel('m2').ApiKey).toBe('');

      await createModel(req(modelFixture({ id: 'm3', displayName: 'Variable', ApiKey: '${global:OPENAI}' })));
      await createModel(req(modelFixture({ id: 'm4', displayName: 'Same variable', ApiKey: '${global:OPENAI}', baseUrl: 'https://other.example/v1' })));
      expect(storedModel('m3').ApiKey).toBe('${global:OPENAI}');
      expect(storedModel('m4').ApiKey).toBe('');
    });

    it.each<[string, Record<string, unknown>]>([
      ['another address', { baseUrl: 'https://other.example/v1' }],
      ['another provider', { provider: 'openrouter' }],
      ['another address with the masked key', { baseUrl: 'https://other.example/v1', apiKey: MASKED_API_KEY }],
      ['another address with the encrypted key', { baseUrl: 'https://other.example/v1', apiKey: 'encrypted:sk-secret-123' }],
    ])('the connection test never tries the stored key at %s', async (_, draft) => {
      await createModel(req(modelFixture()));
      const res = await testModel(req({ modelId: 'm1', ...draft }));
      await expect(res.json()).resolves.toMatchObject({
        ok: false, sdk: { skipped: true }, axios: { skipped: true },
        diagnosis: 'The saved key belongs to api.openai.com. Enter the key to use here.',
      });
      expect(mockTestModelConnection).not.toHaveBeenCalled();
    });

    it('the connection test uses the stored key at its own address and a typed key anywhere', async () => {
      await createModel(req(modelFixture()));
      await testModel(req({ modelId: 'm1', name: 'gpt-other', baseUrl: 'https://api.openai.com/v2' }));
      expect(mockTestModelConnection).toHaveBeenLastCalledWith(expect.objectContaining({ apiKey: 'encrypted:sk-secret-123' }));
      await testModel(req({ modelId: 'm1', baseUrl: 'https://other.example/v1', apiKey: 'sk-other' }));
      expect(mockTestModelConnection).toHaveBeenLastCalledWith(expect.objectContaining({ baseUrl: 'https://other.example/v1', apiKey: 'sk-other' }));
    });

    it('the connection test of an unsaved model never tries a variable another model uses elsewhere', async () => {
      await createModel(req(modelFixture({ ApiKey: '${global:OPENAI}' })));
      const draft = { name: 'gpt-other', provider: 'openai', baseUrl: 'https://other.example/v1', apiKey: '${global:OPENAI}' };
      await testModel(req(draft));
      expect(mockTestModelConnection).not.toHaveBeenCalled();
      await testModel(req({ ...draft, keyChosenHere: true }));
      expect(mockTestModelConnection).toHaveBeenCalledTimes(1);
    });
  });

  it('allows two models sharing a technical name when display names differ', async () => {
    // The technical name is the provider's model id and may legitimately repeat
    // (e.g. two "openrouter/auto" entries with different keys); only the display
    // name must be unique.
    await createModel(req(modelFixture()));
    const res = await createModel(req(modelFixture({ id: 'm2', displayName: 'Other' })));
    expect(res.status).toBe(201);
    await expect(res.json()).resolves.toMatchObject({ id: 'm2', name: 'gpt-test' });
  });

  it('rejects a duplicate display name with 409 (case-insensitive)', async () => {
    await createModel(req(modelFixture()));
    const res = await createModel(
      req(modelFixture({ id: 'm2', name: 'different-technical', displayName: 'gpt test' })),
    );
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toHaveProperty('error');
  });

  it('GET /api/model/{id} reads a model, 404 when missing', async () => {
    await createModel(req(modelFixture()));

    const ok = await getModel(req(), ctx('m1'));
    expect(ok.status).toBe(200);
    await expect(ok.json()).resolves.toMatchObject({ id: 'm1', displayName: 'GPT Test' });

    const missing = await getModel(req(), ctx('nope'));
    expect(missing.status).toBe(404);
  });

  it('PUT /api/model/{id} updates and treats the path id as authoritative', async () => {
    await createModel(req(modelFixture()));

    // Body carries a conflicting id; the path segment must win.
    const res = await updateModel(
      req(modelFixture({ id: 'WRONG', displayName: 'Renamed' })),
      ctx('m1'),
    );
    expect(res.status).toBe(200);
    const updated = await res.json();
    expect(updated.id).toBe('m1');
    expect(updated.displayName).toBe('Renamed');

    // 'WRONG' was never persisted.
    const wrong = await getModel(req(), ctx('WRONG'));
    expect(wrong.status).toBe(404);
  });

  it('PUT /api/model/{id} answers a broken body with 400, not 500 (#1556)', async () => {
    const broken = { json: async () => JSON.parse('{') } as never;
    const res = await updateModel(broken, ctx('m1'));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ error: 'The request body is not valid JSON.' });
  });

  it('PUT /api/model/{id} returns 404 for an unknown model', async () => {
    const res = await updateModel(req(modelFixture({ id: 'ghost' })), ctx('ghost'));
    expect(res.status).toBe(404);
  });

  it('DELETE /api/model/{id} removes the model (204), 404 when missing', async () => {
    await createModel(req(modelFixture()));

    const del = await deleteModel(req(), ctx('m1'));
    expect(del.status).toBe(204);

    const afterList = await listModels();
    await expect(afterList.json()).resolves.toEqual([]);

    const delAgain = await deleteModel(req(), ctx('m1'));
    expect(delAgain.status).toBe(404);
  });

  it('uses the first configured AI as the workspace standard when deleting another one', async () => {
    store.models = [
      modelFixture({ id: 'standard', name: 'standard', displayName: 'Standard' }),
      modelFixture({ id: 'starred', name: 'starred', displayName: 'Starred', favorite: true }),
      modelFixture({ id: 'leaving', name: 'leaving', displayName: 'Leaving' }),
      modelFixture({
        id: 'policy',
        name: 'policy/team',
        displayName: 'Team',
        ApiKey: '',
        fallbackPolicy: { modelIds: ['leaving'] },
      }),
    ];

    expect((await deleteModel(req(), ctx('leaving'))).status).toBe(204);
    const policy = (store.models as Model[]).find((model) => model.id === 'policy');
    expect(policy?.fallbackPolicy?.modelIds).toEqual(['standard']);
  });

  it('hands only the first AI to the shipped FLUJO agent', async () => {
    mockAdoptFirstModel.mockClear();
    expect((await createModel(req(modelFixture()))).status).toBe(201);
    expect(mockAdoptFirstModel).toHaveBeenCalledTimes(1);
    expect(mockAdoptFirstModel.mock.calls[0][0]).toMatchObject({ id: 'm1' });

    expect((await createModel(req(modelFixture({ id: 'm2', displayName: 'Second' })))).status).toBe(201);
    expect(mockAdoptFirstModel).toHaveBeenCalledTimes(1);
  });

  it('still saves the AI when the shipped agent cannot adopt it', async () => {
    mockAdoptFirstModel.mockRejectedValueOnce(new Error('flow store busy'));
    const res = await createModel(req(modelFixture()));
    expect(res.status).toBe(201);
    await expect(res.json()).resolves.toMatchObject({ id: 'm1' });
  });

  it('still blocks conflicting saves while a catalog is busy, but deletion succeeds at once', async () => {
    expect((await createModel(req(modelFixture()))).status).toBe(201);
    await withModelCatalogLease(async () => {
      expect((await createModel(req(modelFixture({ id: 'm3', name: 'gpt-new', displayName: 'New' })))).status).toBe(201);
      const requests = [
        createModel(req(modelFixture({ id: 'm2', displayName: 'gpt-test' }))),
        updateModel(req(modelFixture({ displayName: 'Renamed' })), ctx('m1')),
      ];
      for (const response of await Promise.all(requests)) {
        expect(response.status).toBe(409);
        await expect(response.json()).resolves.toMatchObject({ code: 'MODEL_CATALOG_BUSY' });
      }

      expect((await deleteModel(req(), ctx('m1'))).status).toBe(204);
    });
    expect((await getModel(req(), ctx('m1'))).status).toBe(404);
  });
});
