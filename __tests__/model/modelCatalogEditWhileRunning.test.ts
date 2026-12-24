/**
 * Models are changed through the real routes, model service, lock and storage
 * while a step works with them.
 */
import { promises as fs } from 'fs';
import path from 'path';
import { StorageKey } from '@/shared/types/storage';
import type { Model } from '@/shared/types/model';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));
jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/backend/services/flow/defaultAgent', () => ({ adoptFirstModelForDefaultAgent: jest.fn(async () => false) }));

import { POST as createModel } from '@/app/api/model/route';
import { PUT as putModel, DELETE as deleteModel } from '@/app/api/model/[id]/route';
import { admitCatalogModel } from '@/backend/services/model/catalogAdmission';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { ensureWorkspaceDirs, getWorkspaceDbDir } from '@/utils/workspace';

const connection = {
  provider: 'openrouter',
  adapter: 'openai',
  ApiKey: '${global:or_key}',
  baseUrl: 'https://openrouter.ai/api/v1',
} as const;
const lead: Model = { ...connection, id: 'lead', name: 'anthropic/claude-opus-5.5', displayName: 'Lead' };
const backup: Model = { ...connection, id: 'backup', name: 'openai/gpt-6', displayName: 'Backup' };
const added: Model = { ...connection, id: 'added', name: 'qwen/qwen4-pool', displayName: 'Lead' };
const policy: Model = {
  id: 'policy', name: 'policy/team', displayName: 'Lead or backup', ApiKey: '',
  fallbackPolicy: { modelIds: [lead.id, backup.id] },
};

const request = (body?: unknown) => ({ json: async () => body }) as never;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const stored = () => loadItem<Model[]>(StorageKey.MODELS, []);

beforeEach(async () => {
  await ensureWorkspaceDirs();
  await saveItem(StorageKey.MODELS, []);
});

it('saves changes to the model, its fallback members and new models with the same name at once; the step keeps its copy', async () => {
  await saveItem(StorageKey.MODELS, [lead, backup, policy]);
  const [step, viaPolicy] = [await admitCatalogModel(lead.id), await admitCatalogModel(policy.id)];

  expect((await putModel(request({ ...lead, name: 'anthropic/claude-opus-6' }), ctx(lead.id))).status).toBe(200);
  expect((await putModel(request({ ...backup, name: 'openai/gpt-7' }), ctx(backup.id))).status).toBe(200);
  expect((await createModel(request(added))).status).toBe(201);

  expect(step.model.name).toBe(lead.name);
  expect(viaPolicy.policyMembers!.map(model => model.name)).toEqual([lead.name, backup.name]);
  expect((await admitCatalogModel(lead.id)).model.name).toBe('anthropic/claude-opus-6');
  expect((await admitCatalogModel(policy.id)).policyMembers!.map(model => model.name))
    .toEqual(['anthropic/claude-opus-6', 'openai/gpt-7']);
});

it('deletes the model at once; the step keeps its copy and the next one says the model is gone', async () => {
  await saveItem(StorageKey.MODELS, [lead, backup]);
  const step = await admitCatalogModel(lead.id);
  expect((await deleteModel(request(), ctx(lead.id))).ok).toBe(true);
  expect(step.model).toMatchObject({ id: lead.id, name: lead.name, ApiKey: lead.ApiKey });
  await expect(admitCatalogModel(lead.id)).rejects.toMatchObject({ code: 'execution_model_not_found' });
});

it('keeps every one of many models added and changed at the same moment', async () => {
  await saveItem(StorageKey.MODELS, [lead]);
  const responses = await Promise.all([
    putModel(request({ ...lead, name: 'anthropic/claude-opus-6' }), ctx(lead.id)),
    ...Array.from({ length: 10 }, (_, index) => createModel(request({ ...added, id: `added-${index}` }))),
  ]);
  expect(responses.map(response => response.ok)).not.toContain(false);
  const models = await stored();
  expect(models).toHaveLength(11);
  expect(models.find(model => model.id === lead.id)?.name).toBe('anthropic/claude-opus-6');
  expect(new Set(models.map(model => (model.apiName ?? model.displayName)!.toLowerCase())).size).toBe(11);
});

it('never replaces a catalog it cannot read with one holding only the new model', async () => {
  const file = path.join(getWorkspaceDbDir(), `${StorageKey.MODELS}.json`);
  await fs.writeFile(file, '{"unfinished": ');
  const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const response = await createModel(request(added));
    expect(response.status).toBe(400);
    expect(await fs.readFile(file, 'utf8')).toBe('{"unfinished": ');
  } finally {
    logged.mockRestore();
    const backups = (await fs.readdir(getWorkspaceDbDir())).filter(name => name.startsWith(`${StorageKey.MODELS}.json.corrupted.`));
    await Promise.all(backups.map(name => fs.rm(path.join(getWorkspaceDbDir(), name))));
  }
});
