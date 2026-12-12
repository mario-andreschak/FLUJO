/**
 * Adding a model while a long model call runs. A Claude CLI turn can hold the
 * model catalog for hours. Every catalog edit used to wait a short time for it
 * and was then refused with MODEL_CATALOG_BUSY, so where some chat always
 * runs, no model could ever be added. A model with a new id and new names
 * changes nothing a running call uses, so it is now saved at once. Editing or
 * deleting a model still waits for running calls, and a call still stops when
 * anything else in the catalog changed after it was admitted.
 *
 * Driven through the real routes, model service, locks and storage (Jest's
 * throwaway data folder).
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
import {
  admitCatalogModel,
  assertCatalogAdmissionCurrent,
  isIndependentAddition,
  withModelCatalogLease,
  withModelCatalogWriteLease,
  type ModelCatalogAdmission,
} from '@/backend/services/model/catalogAdmission';
import { retireIdleModelCatalogReader } from '@/backend/services/enduringAgents/runtimeLock';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { ensureWorkspaceDirs, getWorkspaceDbDir } from '@/utils/workspace';

const connection = {
  provider: 'openrouter',
  adapter: 'openai',
  ApiKey: '${global:or_key}',
  baseUrl: 'https://openrouter.ai/api/v1',
} as const;
const inUse: Model = { ...connection, id: 'in-use', name: 'anthropic/claude-opus-5.5', displayName: 'Lead' };
const other: Model = { ...connection, id: 'other', name: 'openai/gpt-6', displayName: 'Reviewer' };
const added: Model = { ...connection, id: 'added', name: 'qwen/qwen4-pool', displayName: 'Qwen pool' };
// A policy whose second member was deleted: adding a model with that id would join the policy.
const policy: Model = {
  id: 'policy', name: 'policy/lead', displayName: 'Lead or backup', ApiKey: '',
  fallbackPolicy: { modelIds: [inUse.id, 'missing-member'] },
} as Model;

const request = (body?: unknown) => ({ json: async () => body }) as never;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const stored = () => loadItem<Model[]>(StorageKey.MODELS, []);
const changed = (admission: ModelCatalogAdmission) =>
  withModelCatalogLease(() => assertCatalogAdmissionCurrent(admission));

const runningCalls = new Set<() => Promise<void>>();

/** A model call that holds the catalog until it is told to finish, then checks its admission as the next turn would. */
function startLongCall(modelId: string) {
  let finish!: () => void;
  let admitted!: (admission: ModelCatalogAdmission) => void;
  const finished = new Promise<void>(resolve => { finish = resolve; });
  const admission = new Promise<ModelCatalogAdmission>(resolve => { admitted = resolve; });
  const call = withModelCatalogLease(async () => {
    const own = await admitCatalogModel(modelId);
    admitted(own);
    await finished;
    await assertCatalogAdmissionCurrent(own);
  });
  call.catch(() => undefined);
  const end = () => { finish(); runningCalls.delete(end); return call; };
  runningCalls.add(end);
  return { admission, finish: end };
}

let savedWait: string | undefined;
beforeEach(async () => {
  savedWait = process.env.FLUJO_MODEL_CATALOG_WRITER_WAIT_MS;
  process.env.FLUJO_MODEL_CATALOG_WRITER_WAIT_MS = '100';
  await ensureWorkspaceDirs();
  await saveItem(StorageKey.MODELS, []);
});
afterEach(async () => {
  // A failed test must not leave its call holding the catalog for the next one.
  await Promise.allSettled([...runningCalls].map(end => end()));
  await retireIdleModelCatalogReader();
  if (savedWait === undefined) delete process.env.FLUJO_MODEL_CATALOG_WRITER_WAIT_MS;
  else process.env.FLUJO_MODEL_CATALOG_WRITER_WAIT_MS = savedWait;
});

describe('adding a model while a model call runs', () => {
  it('saves a model with a new id and new names at once, and the running call goes on', async () => {
    await saveItem(StorageKey.MODELS, [inUse, other]);
    const call = startLongCall(inUse.id);
    const admission = await call.admission;

    const response = await createModel(request(added));
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({ id: added.id });
    expect((await stored()).map(model => model.id)).toEqual([inUse.id, other.id, added.id]);

    // The call's next turn checks its admission before it sends anything.
    await expect(changed(admission)).resolves.toBeUndefined();
    await expect(call.finish()).resolves.toBeUndefined();
  });

  it('saves a copy that shares a technical name at once, as the Duplicate button and guided setup make', async () => {
    await saveItem(StorageKey.MODELS, [inUse]);
    const call = startLongCall(inUse.id);
    const admission = await call.admission;

    const copy = { ...inUse, id: 'copy', displayName: 'Lead copy' };
    expect((await createModel(request(copy))).status).toBe(201);
    expect((await stored()).map(model => model.id)).toEqual([inUse.id, copy.id]);
    await expect(changed(admission)).resolves.toBeUndefined();
    await expect(call.finish()).resolves.toBeUndefined();
  });

  it('still refuses to edit or delete a model while the call runs, and edits it once the call ends', async () => {
    await saveItem(StorageKey.MODELS, [inUse]);
    const call = startLongCall(inUse.id);
    await call.admission;

    const refused = [
      await putModel(request({ ...inUse, displayName: 'Renamed' }), ctx(inUse.id)),
      await deleteModel(request(), ctx(inUse.id)),
    ];
    for (const response of refused) {
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({ code: 'MODEL_CATALOG_BUSY' });
    }
    expect(await stored()).toEqual([inUse]);

    await call.finish();
    expect((await putModel(request({ ...inUse, displayName: 'Renamed' }), ctx(inUse.id))).status).toBe(200);
  });

  it.each([
    ['has a display name that is another model\'s technical name', { displayName: inUse.name }],
    ['has a technical name that is another model\'s display name', { name: 'Lead' }],
    ['has a technical name that is a fallback policy\'s alias', { name: policy.name }],
    ['has the id a fallback policy still lists', { id: 'missing-member' }],
  ])('waits for the call like an edit when the new model %s', async (_label, change) => {
    await saveItem(StorageKey.MODELS, [inUse, policy]);
    const call = startLongCall(inUse.id);
    await call.admission;

    const refused = await createModel(request({ ...added, ...change }));
    expect(refused.status).toBe(409);
    await expect(refused.json()).resolves.toMatchObject({ code: 'MODEL_CATALOG_BUSY' });
    expect(await stored()).toEqual([inUse, policy]);

    await call.finish();
    expect((await createModel(request({ ...added, ...change }))).status).toBe(201);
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
});

describe('a running call still notices every other catalog change', () => {
  it('stops when another existing model changed after the call was admitted', async () => {
    await saveItem(StorageKey.MODELS, [inUse, other]);
    const admission = await withModelCatalogLease(() => admitCatalogModel(inUse.id));
    expect((await createModel(request(added))).status).toBe(201);
    await expect(changed(admission)).resolves.toBeUndefined();

    const current = await stored();
    await withModelCatalogWriteLease(() => saveItem(StorageKey.MODELS,
      current.map(model => model.id === other.id ? { ...model, displayName: 'Changed' } : model)));
    await expect(changed(admission)).rejects.toThrow('execution_model_catalog_changed');
  });

  it('stops when a model added after the call was admitted is not independent of it', async () => {
    await saveItem(StorageKey.MODELS, [inUse, policy]);
    const admission = await withModelCatalogLease(() => admitCatalogModel(inUse.id));
    await withModelCatalogWriteLease(() => saveItem(StorageKey.MODELS, [inUse, policy, { ...added, id: 'missing-member' }]));
    await expect(changed(admission)).rejects.toThrow('execution_model_catalog_changed');
  });

  it('stops when a model was deleted, even if one was added in its place', async () => {
    await saveItem(StorageKey.MODELS, [inUse, other]);
    const admission = await withModelCatalogLease(() => admitCatalogModel(inUse.id));
    await withModelCatalogWriteLease(() => saveItem(StorageKey.MODELS, [inUse, added]));
    await expect(changed(admission)).rejects.toThrow('execution_model_catalog_changed');
  });
});

describe('isIndependentAddition', () => {
  const catalog = [inUse, other, policy];
  it.each([
    ['a new id and new names', added, true],
    ['an id already used', { ...added, id: other.id }, false],
    ['an id a fallback policy lists', { ...added, id: 'missing-member' }, false],
    ['a technical name an ordinary model already uses', { ...added, name: 'OPENAI/GPT-6' }, true],
    ['a technical name that is a fallback policy\'s alias', { ...added, name: 'POLICY/LEAD' }, false],
    ['a display name already used', { ...added, displayName: ' reviewer ' }, false],
    ['a display name that is another model\'s technical name', { ...added, displayName: other.name }, false],
    ['a technical name that is another model\'s display name', { ...added, name: 'Lead' }, false],
    ['an id that is another model\'s name', { ...added, id: 'Reviewer' }, false],
    ['a name that is another model\'s id', { ...added, displayName: 'in-use' }, false],
    ['no id', { ...added, id: '' }, false],
  ])('%s', (_label, model, expected) => {
    expect(isIndependentAddition(model as Model, catalog)).toBe(expected);
  });
});
