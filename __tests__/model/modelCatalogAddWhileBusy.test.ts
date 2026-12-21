/**
 * Per-model catalog concurrency (#1766, #1768).
 *
 * A long model call holds a catalog registration scoped to the model(s) it uses
 * (including every member of its fallback policy). Adding a model, or editing/
 * deleting a model that no active call uses, proceeds immediately without
 * waiting for unrelated chats, and running chats stay current across those
 * changes. Editing or deleting a model that an active call (or a helper started
 * inside it) uses waits up to the bounded writer wait and reports which model
 * it waited for instead of failing after 2 seconds.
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
import {
  DEFAULT_MODEL_CATALOG_WRITER_WAIT_MS,
  retireIdleModelCatalogReader,
} from '@/backend/services/enduringAgents/runtimeLock';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { ensureWorkspaceDirs, getWorkspaceDbDir } from '@/utils/workspace';
import { waitUntil } from '../helpers/waitFor';

const connection = {
  provider: 'openrouter',
  adapter: 'openai',
  ApiKey: '${global:or_key}',
  baseUrl: 'https://openrouter.ai/api/v1',
} as const;
const inUse: Model = { ...connection, id: 'in-use', name: 'anthropic/claude-opus-5.5', displayName: 'Lead' };
const other: Model = { ...connection, id: 'other', name: 'openai/gpt-6', displayName: 'Reviewer' };
const third: Model = { ...connection, id: 'third', name: 'google/gemini-3', displayName: 'Helper' };
const added: Model = { ...connection, id: 'added', name: 'qwen/qwen4-pool', displayName: 'Qwen pool' };
// A policy whose second member was deleted: adding a model with that id would join the policy.
const policy: Model = {
  id: 'policy', name: 'policy/lead', displayName: 'Lead or backup', ApiKey: '',
  fallbackPolicy: { modelIds: [inUse.id, 'missing-member'] },
} as Model;
const fullPolicy: Model = {
  id: 'full-policy', name: 'policy/team', displayName: 'Team fallback', ApiKey: '',
  fallbackPolicy: { modelIds: [inUse.id, other.id] },
} as Model;

const request = (body?: unknown) => ({ json: async () => body }) as never;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const stored = () => loadItem<Model[]>(StorageKey.MODELS, []);
const changed = (admission: ModelCatalogAdmission) =>
  withModelCatalogLease(() => assertCatalogAdmissionCurrent(admission));
const hasWaiterLock = async (): Promise<boolean> => {
  const lockDir = path.join(getWorkspaceDbDir(), '.runtime-locks', 'enduring-agents');
  const files = await fs.readdir(lockDir).catch(() => []);
  return files.some(name => name.startsWith('.model-catalog-waiter-'));
};

const runningCalls = new Set<() => Promise<void>>();

/** A model call that holds the catalog until it is told to finish, then checks its admission as the next turn would. */
function startLongCall(modelId: string, options?: { passModelId?: boolean }) {
  let finish!: () => void;
  let admitted!: (admission: ModelCatalogAdmission) => void;
  const finished = new Promise<void>(resolve => { finish = resolve; });
  const admission = new Promise<ModelCatalogAdmission>(resolve => { admitted = resolve; });
  const call = withModelCatalogLease(async () => {
    const own = await admitCatalogModel(modelId);
    admitted(own);
    await finished;
    await assertCatalogAdmissionCurrent(own);
  }, options?.passModelId ? { modelIds: [modelId] } : undefined);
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

describe('adding, editing, and deleting models while a model call runs (#1766, #1768)', () => {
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

  it('edits and deletes an unused model at once while another model runs, and the running call stays current (#1768)', async () => {
    await saveItem(StorageKey.MODELS, [inUse, other, third]);
    const call = startLongCall(inUse.id, { passModelId: true });
    const admission = await call.admission;

    const edited = await putModel(request({ ...other, displayName: 'Reviewer v2' }), ctx(other.id));
    expect(edited.status).toBe(200);
    await expect(edited.json()).resolves.toMatchObject({ id: other.id, displayName: 'Reviewer v2' });

    const deleted = await deleteModel(request(), ctx(third.id));
    expect(deleted.status).toBe(204);
    expect((await stored()).map(model => model.id)).toEqual([inUse.id, other.id]);

    // Running call on inUse continues cleanly across unrelated edits and deletes.
    await expect(changed(admission)).resolves.toBeUndefined();
    await expect(call.finish()).resolves.toBeUndefined();
  });

  it('waits for and refuses editing or deleting the in-use model with a message naming what it waited for', async () => {
    await saveItem(StorageKey.MODELS, [inUse]);
    const call = startLongCall(inUse.id);
    await call.admission;

    const refused = [
      await putModel(request({ ...inUse, displayName: 'Renamed' }), ctx(inUse.id)),
      await deleteModel(request(), ctx(inUse.id)),
    ];
    for (const response of refused) {
      expect(response.status).toBe(409);
      const body = await response.json();
      expect(body).toMatchObject({ code: 'MODEL_CATALOG_BUSY' });
      expect(body.error).toContain('Lead');
      expect(body.error).toMatch(/Waited .+ for an active model call/);
    }
    expect(await stored()).toEqual([inUse]);

    await call.finish();
    expect((await putModel(request({ ...inUse, displayName: 'Renamed' }), ctx(inUse.id))).status).toBe(200);
  });

  it('waits for an active call on the target model and succeeds once it finishes within the bounded wait', async () => {
    process.env.FLUJO_MODEL_CATALOG_WRITER_WAIT_MS = '2000';
    await saveItem(StorageKey.MODELS, [inUse]);
    const call = startLongCall(inUse.id, { passModelId: true });
    await call.admission;

    const editPromise = putModel(request({ ...inUse, displayName: 'Renamed after wait' }), ctx(inUse.id));
    await waitUntil(hasWaiterLock, { waitingFor: 'the model edit to start waiting on the active call' });
    await call.finish();

    const response = await editPromise;
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ displayName: 'Renamed after wait' });
  });

  it('uses a default bounded wait longer than 2 seconds (prefer waiting over refusing)', () => {
    expect(DEFAULT_MODEL_CATALOG_WRITER_WAIT_MS).toBeGreaterThan(2_000);
    expect(DEFAULT_MODEL_CATALOG_WRITER_WAIT_MS).toBe(15_000);
  });

  it('protects every member of an active fallback policy while still allowing unrelated edits (#1768)', async () => {
    await saveItem(StorageKey.MODELS, [inUse, other, third, fullPolicy]);
    const call = startLongCall(fullPolicy.id, { passModelId: true });
    const admission = await call.admission;

    // Editing a fallback member of the running policy must wait / be refused.
    const refusedMember = await putModel(request({ ...other, displayName: 'Member changed' }), ctx(other.id));
    expect(refusedMember.status).toBe(409);
    const body = await refusedMember.json();
    expect(body).toMatchObject({ code: 'MODEL_CATALOG_BUSY' });
    expect(body.error).toContain('Team fallback');

    // Editing a third model outside the policy succeeds immediately.
    const editedThird = await putModel(request({ ...third, displayName: 'Helper v2' }), ctx(third.id));
    expect(editedThird.status).toBe(200);

    await expect(changed(admission)).resolves.toBeUndefined();
    await expect(call.finish()).resolves.toBeUndefined();
    expect((await putModel(request({ ...other, displayName: 'Member changed' }), ctx(other.id))).status).toBe(200);
  });

  it('registers a helper model inside a running chat before use so edits to the helper model wait and do not deadlock (#1768)', async () => {
    await saveItem(StorageKey.MODELS, [inUse, other, third]);
    let helperReady!: () => void;
    let finishHelper!: () => void;
    let finishParent!: () => void;
    const helperStarted = new Promise<void>(resolve => { helperReady = resolve; });
    const helperDone = new Promise<void>(resolve => { finishHelper = resolve; });
    const parentDone = new Promise<void>(resolve => { finishParent = resolve; });
    let startHelperNow!: () => void;
    const helperTrigger = new Promise<void>(resolve => { startHelperNow = resolve; });
    let parentReady!: () => void;
    const parentStarted = new Promise<void>(resolve => { parentReady = resolve; });

    const parent = withModelCatalogLease(async () => {
      const parentAdmission = await admitCatalogModel(inUse.id);
      parentReady();
      await helperTrigger;
      // Helper started inside the parent chat's active lease using a different model.
      await withModelCatalogLease(async () => {
        const helperAdmission = await admitCatalogModel(other.id);
        helperReady();
        await helperDone;
        await assertCatalogAdmissionCurrent(helperAdmission);
      }, { modelIds: [other.id] });
      await parentDone;
      await assertCatalogAdmissionCurrent(parentAdmission);
    }, { modelIds: [inUse.id] });

    await parentStarted;
    // Start a waiting edit on the parent's model (inUse); the helper using `other`
    // must still register and run without deadlocking behind the writer for `inUse`.
    process.env.FLUJO_MODEL_CATALOG_WRITER_WAIT_MS = '5000';
    const waitingParentEdit = putModel(request({ ...inUse, displayName: 'Lead updated' }), ctx(inUse.id));
    await waitUntil(hasWaiterLock, { waitingFor: 'the parent edit to start waiting on the parent call' });

    startHelperNow();
    await helperStarted;

    // While helper holds `other`, editing `other` must be refused (with short wait override? use direct targeted write):
    process.env.FLUJO_MODEL_CATALOG_WRITER_WAIT_MS = '100';
    const refusedOther = await putModel(request({ ...other, displayName: 'Reviewer blocked' }), ctx(other.id));
    expect(refusedOther.status).toBe(409);
    await expect(refusedOther.json()).resolves.toMatchObject({ code: 'MODEL_CATALOG_BUSY' });

    // Meanwhile, unrelated `third` can still be edited immediately!
    const editedThird = await putModel(request({ ...third, displayName: 'Helper updated' }), ctx(third.id));
    expect(editedThird.status).toBe(200);

    finishHelper();
    finishParent();
    await expect(parent).resolves.toBeUndefined();
    const completedParentEdit = await waitingParentEdit;
    expect(completedParentEdit.status).toBe(200);
    await expect(completedParentEdit.json()).resolves.toMatchObject({ displayName: 'Lead updated' });
  });

  it.each([
    ['has a display name that is the running model\'s technical name', inUse.id, { displayName: inUse.name }],
    ['has a technical name that is the running model\'s display name', inUse.id, { name: 'Lead' }],
    ['has a technical name that is a running fallback policy\'s alias', policy.id, { name: policy.name }],
    ['has the id a running fallback policy still lists', policy.id, { id: 'missing-member' }],
  ])('waits for the running call when the new model %s', async (_label, runningId, change) => {
    await saveItem(StorageKey.MODELS, [inUse, policy]);
    const call = startLongCall(runningId);
    await call.admission;

    const refused = await createModel(request({ ...added, ...change }));
    expect(refused.status).toBe(409);
    await expect(refused.json()).resolves.toMatchObject({ code: 'MODEL_CATALOG_BUSY' });
    expect(await stored()).toEqual([inUse, policy]);

    await call.finish();
    expect((await createModel(request({ ...added, ...change }))).status).toBe(201);
  });

  it('allows an addition that collides only with an unused model or unused policy while another model runs', async () => {
    await saveItem(StorageKey.MODELS, [inUse, other, policy]);
    const call = startLongCall(inUse.id);
    const admission = await call.admission;

    expect((await createModel(request({ ...added, id: 'missing-member' }))).status).toBe(201);
    expect((await createModel(request({ ...added, id: 'names-other', displayName: other.name }))).status).toBe(201);

    await expect(changed(admission)).resolves.toBeUndefined();
    await expect(call.finish()).resolves.toBeUndefined();
  });

  it('refuses editing an unused model to shadow a running model\'s name', async () => {
    await saveItem(StorageKey.MODELS, [inUse, other]);
    const call = startLongCall(inUse.id);
    await call.admission;

    const refused = await putModel(request({ ...other, displayName: inUse.name }), ctx(other.id));
    expect(refused.status).toBe(409);
    await expect(refused.json()).resolves.toMatchObject({ code: 'MODEL_CATALOG_BUSY' });

    await call.finish();
    expect((await putModel(request({ ...other, displayName: inUse.name }), ctx(other.id))).status).toBe(200);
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

describe('a running call notices changes to its own model, its policy members, and name shadows', () => {
  it('stays valid when an unrelated model is edited or deleted, and stops when its own model changes', async () => {
    await saveItem(StorageKey.MODELS, [inUse, other]);
    const admission = await withModelCatalogLease(() => admitCatalogModel(inUse.id));
    expect((await createModel(request(added))).status).toBe(201);
    await expect(changed(admission)).resolves.toBeUndefined();

    expect((await putModel(request({ ...other, displayName: 'Changed' }), ctx(other.id))).status).toBe(200);
    await expect(changed(admission)).resolves.toBeUndefined();

    expect((await deleteModel(request(), ctx(other.id))).status).toBe(204);
    await expect(changed(admission)).resolves.toBeUndefined();

    await withModelCatalogWriteLease(() => saveItem(StorageKey.MODELS, [{ ...inUse, displayName: 'Lead mutated' }]));
    await expect(changed(admission)).rejects.toThrow('execution_model_catalog_changed');
  });

  it('stops when a model added after a policy was admitted fills a missing member slot', async () => {
    await saveItem(StorageKey.MODELS, [inUse, policy]);
    const admission = await withModelCatalogLease(() => admitCatalogModel(policy.id));
    await withModelCatalogWriteLease(() => saveItem(StorageKey.MODELS, [inUse, policy, { ...added, id: 'missing-member' }]));
    await expect(changed(admission)).rejects.toThrow('execution_model_catalog_changed');
  });

  it('stops when a member of an admitted fallback policy changes', async () => {
    await saveItem(StorageKey.MODELS, [inUse, other, fullPolicy]);
    const admission = await withModelCatalogLease(() => admitCatalogModel(fullPolicy.id));
    await withModelCatalogWriteLease(() => saveItem(StorageKey.MODELS, [
      inUse,
      { ...other, ApiKey: 'encrypted:rotated' },
      fullPolicy,
    ]));
    await expect(changed(admission)).rejects.toThrow('execution_model_catalog_changed');
  });

  it('stops when another model is added to shadow the admitted model\'s name', async () => {
    await saveItem(StorageKey.MODELS, [inUse]);
    const admission = await withModelCatalogLease(() => admitCatalogModel(inUse.id));
    await withModelCatalogWriteLease(() => saveItem(StorageKey.MODELS, [
      inUse,
      { ...added, displayName: inUse.name },
    ]));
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
