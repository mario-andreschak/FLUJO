/**
 * A host that runs FLUJO for its customers sets FLUJO_HOSTED_CUSTOMER=1: no
 * model may run through Claude Code, Codex or Antigravity, neither a new one nor
 * one saved before. Driven through the real model routes, model service and
 * storage (Jest's throwaway data folder). Without the switch nothing changes.
 */
import { StorageKey } from '@/shared/types/storage';
import type { Model } from '@/shared/types/model';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));
jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/backend/services/flow/defaultAgent', () => ({ adoptFirstModelForDefaultAgent: jest.fn(async () => false) }));

import { POST as createModel } from '@/app/api/model/route';
import { PUT as putModel } from '@/app/api/model/[id]/route';
import { modelService } from '@/backend/services/model';
import { getCompletionAdapter } from '@/backend/services/model/adapters';
import { shapeCompletionError } from '@/backend/execution/flow/handlers/providerErrorShape';
import { HostedCustomerRefusal, hostedCustomerModelRefusal, isHostedCustomer, runsThroughProgram } from '@/backend/services/security/hostedCustomer';
import { qualifyNativeCodex } from '@/backend/services/model/adapters/codexNativeQualification';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { ensureWorkspaceDirs } from '@/utils/workspace';

const claude = { name: 'claude-sonnet-4-5', displayName: 'Claude plan', provider: 'claude-subscription', adapter: 'claude-cli', ApiKey: '${global:claude_token}' };
const codex = { name: 'gpt-5-codex', displayName: 'Codex plan', provider: 'codex', adapter: 'codex-cli', ApiKey: '' };
const agy = { name: 'gemini-3-pro', displayName: 'Antigravity', provider: 'antigravity-cli', ApiKey: '' };
const openRouter = { name: 'openai/gpt-5', displayName: 'OpenRouter', provider: 'openrouter', adapter: 'openai', ApiKey: '${global:or_key}', baseUrl: 'https://openrouter.ai/api/v1' };
const programModels = [['Claude Code', claude], ['Codex', codex], ['Antigravity', agy]] as const;

const request = (body?: unknown) => ({ json: async () => body }) as never;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const stored = () => loadItem<Model[]>(StorageKey.MODELS, []);
const REFUSAL = /does not run Claude Code, Codex or Antigravity models/;

function hosted(on: boolean): void {
  if (on) process.env.FLUJO_HOSTED_CUSTOMER = '1';
  else delete process.env.FLUJO_HOSTED_CUSTOMER;
}

beforeEach(async () => {
  hosted(false);
  await ensureWorkspaceDirs();
  await saveItem(StorageKey.MODELS, []);
});
afterEach(() => { hosted(false); return modelService.saveHealedModelIds(); });

describe('which models run through Claude Code, Codex or Antigravity', () => {
  it('names them by adapter or by provider, and never a fallback policy', () => {
    expect(runsThroughProgram({ adapter: 'claude-cli' })).toBe(true);
    expect(runsThroughProgram({ provider: 'anthropic', adapter: 'claude-cli' })).toBe(true);
    expect(runsThroughProgram({ provider: 'claude-subscription', adapter: 'openai' })).toBe(true);
    expect(runsThroughProgram({ provider: 'codex' })).toBe(true);
    expect(runsThroughProgram({ provider: 'antigravity-cli' })).toBe(true);
    expect(runsThroughProgram({ provider: 'openai', adapter: 'codex-cli' })).toBe(true);
    expect(runsThroughProgram({ provider: 'anthropic', adapter: 'anthropic' })).toBe(false);
    expect(runsThroughProgram({ provider: 'openrouter' })).toBe(false);
    expect(runsThroughProgram({ fallbackPolicy: { modelIds: ['a'] } })).toBe(false);
  });

  it('refuses them whenever FLUJO_HOSTED_CUSTOMER is set to anything but empty or a plain "off"', () => {
    expect(hostedCustomerModelRefusal({ adapter: 'claude-cli' })).toBeUndefined();
    for (const off of ['', '  ', '0', 'false', 'FALSE', ' no ', 'off']) {
      process.env.FLUJO_HOSTED_CUSTOMER = off;
      expect([off, isHostedCustomer()]).toEqual([off, false]);
    }
    // A typo by the host never leaves the guard quietly off.
    for (const on of ['1', '1 ', 'true', 'TRUE', 'yes', 'on', 'hosted']) {
      process.env.FLUJO_HOSTED_CUSTOMER = on;
      expect([on, isHostedCustomer()]).toEqual([on, true]);
      expect(hostedCustomerModelRefusal({ adapter: 'claude-cli' })).toMatch(REFUSAL);
    }
    hosted(true);
    expect(hostedCustomerModelRefusal({ provider: 'openrouter' })).toBeUndefined();
  });
});

describe('a hosted FLUJO refuses to save such a model', () => {
  it.each(programModels)('refuses to add a %s model, in plain words', async (_name, model) => {
    hosted(true);
    const response = await createModel(request(model));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(REFUSAL);
    expect(await stored()).toEqual([]);
  });

  it('refuses to save a model saved earlier, even when only its name changes, and to turn another model into one', async () => {
    await saveItem(StorageKey.MODELS, [{ ...claude, id: 'old-claude' }, { ...openRouter, id: 'router' }]);
    hosted(true);
    const renamed = await putModel(request({ ...claude, displayName: 'Renamed' }), ctx('old-claude'));
    expect(renamed.status).toBe(400);
    expect((await renamed.json()).error).toMatch(REFUSAL);
    const switched = await putModel(request({ ...openRouter, adapter: 'codex-cli' }), ctx('router'));
    expect(switched.status).toBe(400);
    expect((await stored()).map(model => [model.id, model.displayName, model.adapter])).toEqual([
      ['old-claude', 'Claude plan', 'claude-cli'], ['router', 'OpenRouter', 'openai'],
    ]);
    expect((await putModel(request({ ...openRouter, displayName: 'Router 2' }), ctx('router'))).status).toBe(200);
  });

  it('still saves every model without the switch', async () => {
    for (const [, model] of programModels) expect((await createModel(request(model))).status).toBe(201);
    expect((await createModel(request(openRouter))).status).toBe(201);
    expect((await stored()).map(model => model.displayName)).toEqual(['Claude plan', 'Codex plan', 'Antigravity', 'OpenRouter']);
  });
});

describe('a hosted FLUJO refuses to run such a model saved earlier', () => {
  beforeEach(() => saveItem(StorageKey.MODELS, [{ ...claude, id: 'old-claude' }, { ...codex, id: 'old-codex' }]));

  it('never creates its adapter, so no chat, flow step or helper can start the program', () => {
    hosted(true);
    expect(() => getCompletionAdapter({ ...claude, id: 'old-claude' } as Model)).toThrow(HostedCustomerRefusal);
    expect(() => getCompletionAdapter({ ...agy, id: 'agy' } as Model)).toThrow(REFUSAL);
    expect(getCompletionAdapter({ ...openRouter, id: 'router' } as Model)).toBeDefined();
  });

  it('reports the refusal of a step as a permission error that is not retried', () => {
    const shaped = shapeCompletionError(new HostedCustomerRefusal('This hosted FLUJO does not run Claude Code, Codex or Antigravity models.'), 'old-claude', false);
    expect(shaped.success).toBe(false);
    if (shaped.success) return;
    expect(shaped.error).toMatchObject({ code: 'hosted_customer_refused', message: expect.stringMatching(REFUSAL),
      details: expect.objectContaining({ status: 403, type: 'permission_error' }) });
  });

  it('answers /v1/chat/completions with 403 before the program starts', async () => {
    hosted(true);
    const result = await modelService.generateChatCompletion({ caller: 'outside-app', modelIdentifier: 'Codex plan', messages: [{ role: 'user', content: 'Hi' }] });
    expect(result).toMatchObject({ success: false, statusCode: 403, error: { code: 'hosted_customer_refused', type: 'permission_error', param: 'model' } });
  });

  it('refuses Test model, and lists no models for it', async () => {
    hosted(true);
    await expect(modelService.testModel({ modelId: 'old-claude' })).rejects.toThrow(REFUSAL);
    await expect(modelService.fetchProviderModels('', 'old-codex')).resolves.toEqual([]);
  });

  it('refuses the native Codex check, which runs a real Codex turn before any adapter exists', async () => {
    hosted(true);
    const assertCurrent = jest.fn(async () => undefined);
    await expect(qualifyNativeCodex('gpt-5-codex', undefined, new AbortController().signal, assertCurrent))
      .rejects.toThrow(HostedCustomerRefusal);
    expect(assertCurrent).not.toHaveBeenCalled();
    // Without the switch it goes on as before (stopped here at its first own check).
    hosted(false);
    assertCurrent.mockRejectedValueOnce(new Error('stopped before Codex'));
    await expect(qualifyNativeCodex('gpt-5-codex', undefined, new AbortController().signal, assertCurrent))
      .rejects.toThrow('stopped before Codex');
    expect(assertCurrent).toHaveBeenCalledTimes(1);
  });

  it('creates its adapter as before without the switch', () => {
    expect(getCompletionAdapter({ ...claude, id: 'old-claude' } as Model)).toBeDefined();
    expect(getCompletionAdapter({ ...codex, id: 'old-codex' } as Model)).toBeDefined();
  });
});
