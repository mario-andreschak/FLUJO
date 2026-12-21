import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import {
  assertModelCatalogFilesystemLeaseOwned,
  ModelCatalogBusyError,
  retireIdleModelCatalogReader,
  scopeModelCatalogFilesystemLease,
  withModelCatalogFilesystemAdditionLease,
  withModelCatalogFilesystemLease,
  withModelCatalogFilesystemWriteLease,
  type ModelCatalogWaitInfo,
} from '@/backend/services/enduringAgents/runtimeLock';
import { getPersonaFilesystemClock } from '@/backend/services/enduringAgents/runtimeClock';
import { waitUntil } from '../helpers/waitFor';

jest.mock('@/utils/storage/backend', () => ({
  assertSafeCollectionId: jest.fn(),
  runInWriteChain: (_key: string, task: () => Promise<unknown>) => task(),
}));
jest.mock('@/utils/workspace', () => ({
  ensureWorkspaceDirs: jest.fn(async () => undefined),
  getCurrentWorkspace: () => 'catalog-lease-lifetime-test',
  getWorkspaceDbDir: () => mockDbDir,
}));

let mockDbDir: string;
let savedIdentity: Promise<string | null> | undefined;
const readerLease = withModelCatalogFilesystemLease;
const writerLease = withModelCatalogFilesystemWriteLease;
const additionLease = withModelCatalogFilesystemAdditionLease;
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
async function locks() {
  return fs.readdir(path.join(mockDbDir, '.runtime-locks', 'enduring-agents'));
}
async function readers() {
  return (await locks()).filter(name => name.startsWith('.model-catalog-reader-'));
}
const ENV = ['FLUJO_MODEL_CATALOG_READER_IDLE_MS', 'FLUJO_MODEL_CATALOG_WRITER_WAIT_MS'] as const;
let savedEnv: Array<string | undefined>;

beforeEach(async () => {
  savedEnv = ENV.map(name => process.env[name]);
  for (const name of ENV) delete process.env[name];
  mockDbDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-catalog-lease-lifetime-'));
  savedIdentity = global.__flujo_enduring_agent_process_birth_marker_v2;
  global.__flujo_enduring_agent_process_birth_marker_v2 = Promise.resolve('win32-v2:638927322190000000');
});
afterEach(async () => {
  await retireIdleModelCatalogReader();
  ENV.forEach((name, index) => {
    if (savedEnv[index] === undefined) delete process.env[name];
    else process.env[name] = savedEnv[index];
  });
  global.__flujo_enduring_agent_process_birth_marker_v2 = savedIdentity;
  if (path.dirname(path.resolve(mockDbDir)) !== path.resolve(os.tmpdir())
      || !path.basename(mockDbDir).startsWith('flujo-catalog-lease-lifetime-')) throw new Error('Unexpected test directory.');
  await fs.rm(mockDbDir, { recursive: true, force: true });
});

describe('model catalog lease dynamic lifetime', () => {
  it.each(['reader', 'writer'] as const)('admits a detached continuation after its inherited %s has released', async kind => {
    const gate = deferred();
    let continuation!: Promise<void>;
    await (kind === 'reader' ? readerLease : writerLease)(async () => {
      // Promise callbacks, like a scheduler timer, inherit the ALS store at
      // registration even when they execute after the creating call returns.
      continuation = gate.promise.then(async () => {
        await expect(assertModelCatalogFilesystemLeaseOwned()).rejects.toThrow();
        await readerLease(async () => {
          await assertModelCatalogFilesystemLeaseOwned();
          expect((await locks()).filter(name => name.startsWith('.model-catalog-reader-'))).toHaveLength(1);
        });
        await writerLease(async () => { await assertModelCatalogFilesystemLeaseOwned(); });
      });
    });
    // A reader's registration stays published for the next model call.
    expect(await readers()).toHaveLength(kind === 'reader' ? 1 : 0);
    expect((await locks()).length).toBe(kind === 'reader' ? 1 : 0);
    gate.resolve();
    await continuation;
    expect(await locks()).toEqual([]);
  });

  it.each(['reader', 'writer'] as const)('expires an inherited %s even when its callback fails', async kind => {
    const gate = deferred();
    let continuation!: Promise<void>;
    await expect((kind === 'reader' ? readerLease : writerLease)(async () => {
      continuation = gate.promise.then(() => writerLease(async () => { await assertModelCatalogFilesystemLeaseOwned(); }));
      throw new Error('planned callback failure');
    })).rejects.toThrow('planned callback failure');
    gate.resolve();
    await continuation;
    expect(await locks()).toEqual([]);
  });

  it('shares an active reader with awaited children and excludes catalog writes', async () => {
    await readerLease(async () => {
      const originalLocks = await locks();
      await readerLease(async () => {
        await assertModelCatalogFilesystemLeaseOwned();
        expect(await locks()).toEqual(originalLocks);
        await expect(writerLease(async () => undefined)).rejects.toBeInstanceOf(ModelCatalogBusyError);
      });
    });
    expect(await readers()).toHaveLength(1);
    // A catalog edit of this process retires the idle registration at once.
    await expect(writerLease(async () => 'edited')).resolves.toBe('edited');
    expect(await locks()).toEqual([]);
  });

  it('lets concurrent model calls of one process share one reader registration (#757)', async () => {
    const inside = deferred();
    const finish = deferred();
    let entered = 0;
    const calls = Array.from({ length: 8 }, () => readerLease(async () => {
      if (++entered === 8) inside.resolve();
      await finish.promise;
      await assertModelCatalogFilesystemLeaseOwned();
    }));
    await inside.promise;
    expect(await readers()).toHaveLength(1);
    // An edit waits for the running calls instead of being refused at once:
    // it sleeps between its checks for live readers.
    const writerPolls = jest.spyOn(getPersonaFilesystemClock(), 'sleep');
    let edited = false;
    const edit = writerLease(async () => { edited = true; return 'edited'; });
    try {
      await Promise.race([edit, waitUntil(() => writerPolls.mock.calls.length > 0, {
        waitingFor: 'the edit to wait for the running model calls',
      })]);
    } finally { writerPolls.mockRestore(); }
    expect(edited).toBe(false);
    finish.resolve();
    await Promise.all(calls);
    await expect(edit).resolves.toBe('edited');
    expect(await locks()).toEqual([]);
  });

  it('drains an already admitted child before releasing its physical reader', async () => {
    const started = deferred();
    const finish = deferred();
    let child!: Promise<void>;
    let parentFinished = false;
    const parent = readerLease(async () => {
      child = readerLease(async () => {
        started.resolve();
        await finish.promise;
        await assertModelCatalogFilesystemLeaseOwned();
      });
      await started.promise;
    }).then(() => { parentFinished = true; });
    await started.promise;
    await new Promise(resolve => setImmediate(resolve));
    expect(parentFinished).toBe(false);
    finish.resolve();
    await Promise.all([parent, child]);
    expect(await readers()).toHaveLength(1);
  });

  it('does not treat a lost active reader as an expired context to reacquire', async () => {
    await readerLease(async () => {
      const reader = (await locks()).find(name => name.startsWith('.model-catalog-reader-'))!;
      const readFile = fs.readFile.bind(fs);
      const spy = jest.spyOn(fs, 'readFile').mockImplementation(async (...args) => {
        if (String(args[0]).endsWith(reader)) throw Object.assign(new Error('planned observation failure'), { code: 'EIO' });
        return readFile(...args);
      });
      try {
        const task = jest.fn(async () => undefined);
        await expect(readerLease(task)).rejects.toThrow('planned observation failure');
        expect(task).not.toHaveBeenCalled();
      } finally { spy.mockRestore(); }
    });
  });

  it('keeps one reader registration for model calls that follow each other (#1408)', async () => {
    const seen: string[][] = [];
    for (let call = 0; call < 3; call++) {
      await readerLease(async () => {
        await assertModelCatalogFilesystemLeaseOwned();
        seen.push(await readers());
      });
    }
    expect(seen[0]).toHaveLength(1);
    expect(seen).toEqual([seen[0], seen[0], seen[0]]);
    expect(await readers()).toEqual(seen[0]);
  });

  it('releases the registration after every call when its idle time is 0', async () => {
    process.env.FLUJO_MODEL_CATALOG_READER_IDLE_MS = '0';
    await readerLease(async () => { expect(await readers()).toHaveLength(1); });
    expect(await locks()).toEqual([]);
  });

  it('retires an idle registration when its idle time ends', async () => {
    process.env.FLUJO_MODEL_CATALOG_READER_IDLE_MS = '60';
    await readerLease(async () => undefined);
    expect(await readers()).toHaveLength(1);
    await waitUntil(async () => (await readers()).length === 0, { waitingFor: 'the idle registration to retire' });
    expect(await locks()).toEqual([]);
  });

  it('retires an idle registration while another process waits to edit the catalog', async () => {
    await readerLease(async () => undefined);
    expect(await readers()).toHaveLength(1);
    // Another process's writer holds the admission lock while it waits for readers.
    const admission = path.join(mockDbDir, '.runtime-locks', 'enduring-agents', '.model-catalog-admission.lock');
    await fs.writeFile(admission, '{}');
    try {
      await waitUntil(async () => (await readers()).length === 0, {
        waitingFor: 'the idle registration to retire for the waiting edit',
      });
      expect(await readers()).toEqual([]);
    } finally {
      await fs.rm(admission, { force: true });
    }
  });

  it('refuses an edit when a model call outlasts the bounded wait, and admits calls again', async () => {
    process.env.FLUJO_MODEL_CATALOG_WRITER_WAIT_MS = '100';
    const inside = deferred();
    const finish = deferred();
    const call = readerLease(async () => {
      inside.resolve();
      await finish.promise;
      await assertModelCatalogFilesystemLeaseOwned();
    });
    await inside.promise;
    await expect(writerLease(async () => 'edited')).rejects.toBeInstanceOf(ModelCatalogBusyError);
    finish.resolve();
    await call;
    await expect(readerLease(async () => 'next call')).resolves.toBe('next call');
    await expect(writerLease(async () => 'edited')).resolves.toBe('edited');
  });

  it('lets an addition through while a model call runs, even from inside that call', async () => {
    process.env.FLUJO_MODEL_CATALOG_WRITER_WAIT_MS = '100';
    const inside = deferred();
    const finish = deferred();
    const call = readerLease(async () => {
      inside.resolve();
      await finish.promise;
      await expect(additionLease(async () => 'added inside')).resolves.toBe('added inside');
      await assertModelCatalogFilesystemLeaseOwned();
    });
    await inside.promise;
    await expect(additionLease(async () => {
      await assertModelCatalogFilesystemLeaseOwned();
      return 'added';
    })).resolves.toBe('added');
    await expect(writerLease(async () => 'edited')).rejects.toBeInstanceOf(ModelCatalogBusyError);
    finish.resolve();
    await call;
    expect(await readers()).toHaveLength(1);
    await expect(writerLease(async () => 'edited')).resolves.toBe('edited');
    expect(await locks()).toEqual([]);
  });

  it('runs an addition after an edit that holds the catalog, never beside it', async () => {
    const editing = deferred();
    const finishEdit = deferred();
    const order: string[] = [];
    const edit = writerLease(async () => {
      editing.resolve();
      await finishEdit.promise;
      await expect(additionLease(async () => 'nested')).rejects.toBeInstanceOf(ModelCatalogBusyError);
      order.push('edit');
    });
    await editing.promise;
    const lockPolls = jest.spyOn(getPersonaFilesystemClock(), 'sleep');
    let addition!: Promise<void>;
    try {
      addition = additionLease(async () => { order.push('addition'); });
      await waitUntil(() => lockPolls.mock.calls.length > 0, { waitingFor: 'the addition to wait for the edit' });
    } finally { lockPolls.mockRestore(); }
    expect(order).toEqual([]);
    finishEdit.resolve();
    await Promise.all([edit, addition]);
    expect(order).toEqual(['edit', 'addition']);
    expect(await locks()).toEqual([]);
  });

  it('publishes per-model scopes on disk so edits to unrelated models never wait (#1768)', async () => {
    process.env.FLUJO_MODEL_CATALOG_WRITER_WAIT_MS = '100';
    const inside = deferred();
    const finish = deferred();
    const call = readerLease(async () => {
      inside.resolve();
      await finish.promise;
      await assertModelCatalogFilesystemLeaseOwned();
    }, { modelIds: ['model-a', 'member-a'] });

    await inside.promise;
    const readerFiles = await readers();
    expect(readerFiles).toHaveLength(1);
    const lockRecord = JSON.parse(await fs.readFile(
      path.join(mockDbDir, '.runtime-locks', 'enduring-agents', readerFiles[0]),
      'utf8',
    ));
    expect(lockRecord.catalogModels).toEqual(['member-a', 'model-a']);

    // Editing an unrelated model succeeds at once without disturbing model-a's registration.
    await expect(writerLease(async () => 'edited-b', {
      targetScope: ['model-b'],
      modelLabels: ['Model B'],
    })).resolves.toBe('edited-b');
    expect(await readers()).toEqual(readerFiles);

    // Editing model-a or its fallback member waits and reports what it waited for.
    const waits: ModelCatalogWaitInfo[] = [];
    await expect(writerLease(async () => 'edited-a', {
      targetScope: ['member-a'],
      modelLabels: ['Member A'],
      onWait: info => waits.push(info),
    })).rejects.toThrow(/Waited .+ for an active model call using "Member A"/);
    expect(waits).toHaveLength(1);
    expect(waits[0]).toMatchObject({
      targetScope: ['member-a'],
      blockingModelIds: ['member-a'],
      modelLabels: ['Member A'],
      activeReaders: 1,
    });

    finish.resolve();
    await call;
    await expect(writerLease(async () => 'edited-a', {
      targetScope: ['member-a'],
      modelLabels: ['Member A'],
    })).resolves.toBe('edited-a');
    expect(await locks()).toEqual([]);
  });

  it('narrows unscoped readers on scopeModelCatalogFilesystemLease and widens safely for fallback members', async () => {
    process.env.FLUJO_MODEL_CATALOG_WRITER_WAIT_MS = '100';
    const narrowed = deferred();
    const widened = deferred();
    const finish = deferred();
    const call = readerLease(async () => {
      const first = await scopeModelCatalogFilesystemLease(['policy-1']);
      expect(first).toEqual({ changed: true, widened: false });
      narrowed.resolve();
      await widened.promise;
      const second = await scopeModelCatalogFilesystemLease(['policy-1', 'member-1', 'member-2']);
      expect(second).toEqual({ changed: true, widened: true });
      await assertModelCatalogFilesystemLeaseOwned();
      await finish.promise;
    });

    await narrowed.promise;
    // Narrowed to policy-1 only, so member-1 is not yet blocked.
    await expect(writerLease(async () => 'ok', { targetScope: ['unrelated'] })).resolves.toBe('ok');
    widened.resolve();
    await waitUntil(async () => {
      const files = await readers();
      if (files.length !== 1) return false;
      const rec = JSON.parse(await fs.readFile(path.join(mockDbDir, '.runtime-locks', 'enduring-agents', files[0]), 'utf8'));
      return Array.isArray(rec.catalogModels) && rec.catalogModels.includes('member-2');
    }, { waitingFor: 'reader registration to widen to policy members' });

    await expect(writerLease(async () => 'blocked', { targetScope: ['member-2'] }))
      .rejects.toBeInstanceOf(ModelCatalogBusyError);
    await expect(writerLease(async () => 'ok', { targetScope: ['unrelated'] })).resolves.toBe('ok');
    finish.resolve();
    await call;
  });

  it('lets a nested helper register a different model while a writer waits on its parent without deadlock (#1768)', async () => {
    process.env.FLUJO_MODEL_CATALOG_WRITER_WAIT_MS = '5000';
    const parentInside = deferred();
    const triggerHelper = deferred();
    const helperInside = deferred();
    const finishHelper = deferred();
    const finishParent = deferred();

    const parent = readerLease(async () => {
      parentInside.resolve();
      await triggerHelper.promise;
      await readerLease(async () => {
        helperInside.resolve();
        await finishHelper.promise;
        await assertModelCatalogFilesystemLeaseOwned();
      }, { modelIds: ['helper-model'] });
      await finishParent.promise;
    }, { modelIds: ['parent-model'] });

    await parentInside.promise;
    const waitStarted = deferred();
    const parentWriter = writerLease(async () => 'parent-updated', {
      targetScope: ['parent-model'],
      modelLabels: ['Parent'],
      onWait: () => waitStarted.resolve(),
    });
    await waitStarted.promise;

    // Even while parentWriter is waiting on parent-model, the nested helper registers helper-model immediately.
    triggerHelper.resolve();
    await helperInside.promise;

    // A writer targeting helper-model is blocked while the helper runs.
    process.env.FLUJO_MODEL_CATALOG_WRITER_WAIT_MS = '100';
    await expect(writerLease(async () => 'helper-blocked', {
      targetScope: ['helper-model'],
      modelLabels: ['Helper'],
    })).rejects.toThrow(/Helper/);

    // A writer targeting an unrelated model succeeds immediately even while parentWriter waits.
    await expect(writerLease(async () => 'unrelated-ok', {
      targetScope: ['unrelated-model'],
    })).resolves.toBe('unrelated-ok');

    finishHelper.resolve();
    finishParent.resolve();
    await parent;
    await expect(parentWriter).resolves.toBe('parent-updated');
    // Only the helper's idle registration remains (parent's registration and the waiter are gone).
    const remaining = await locks();
    expect(remaining).toHaveLength(1);
    const remainingRecord = JSON.parse(await fs.readFile(
      path.join(mockDbDir, '.runtime-locks', 'enduring-agents', remaining[0]),
      'utf8',
    ));
    expect(remainingRecord.catalogModels).toEqual(['helper-model']);
    await retireIdleModelCatalogReader();
    expect(await locks()).toEqual([]);
  });

  it('treats legacy reader lock files without catalogModels as blocking all targeted writes', async () => {
    process.env.FLUJO_MODEL_CATALOG_WRITER_WAIT_MS = '100';
    const inside = deferred();
    const finish = deferred();
    // Unscoped reader (cannot name its model) blocks targeted writes just like a legacy process.
    const call = readerLease(async () => {
      inside.resolve();
      await finish.promise;
    });
    await inside.promise;
    await expect(writerLease(async () => 'blocked', {
      targetScope: ['specific-model'],
      modelLabels: ['Specific'],
    })).rejects.toBeInstanceOf(ModelCatalogBusyError);
    finish.resolve();
    await call;
    await expect(writerLease(async () => 'ok', { targetScope: ['specific-model'] })).resolves.toBe('ok');
  });

  it('retires a stale waiter lock left behind by a dead process so readers are never stuck', async () => {
    const lockRoot = path.join(mockDbDir, '.runtime-locks', 'enduring-agents');
    await fs.mkdir(lockRoot, { recursive: true });
    const deadWaiter = path.join(lockRoot, '.model-catalog-waiter-11111111-1111-4111-8111-111111111111.lock');
    await fs.writeFile(deadWaiter, JSON.stringify({
      ownerId: '22222222-2222-4222-8222-222222222222',
      processInstanceId: 'dead-process',
      pid: 999_999_999,
      workspace: 'catalog-lease-lifetime-test',
      acquiredAt: Date.now() - 60_000,
      catalogModels: ['model-a'],
    }));

    await expect(readerLease(async () => 'admitted', { modelIds: ['model-a'] })).resolves.toBe('admitted');
    expect((await locks()).filter(name => name.startsWith('.model-catalog-waiter-'))).toEqual([]);
  });
});
