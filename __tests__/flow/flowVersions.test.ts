/**
 * Flow version history: saveFlow archives the definition it overwrites
 * (skipping creates and no-op saves), capped per flow; revertFlow restores an
 * archived definition through saveFlow so the revert is itself reversible;
 * every version stays until deleteFlow removes the flow's history directory.
 */
import path from 'path';
import os from 'os';
import { promises as fsp } from 'fs';
import type { Flow } from '@/shared/types/flow';
// This suite models collections in memory; disk ownership/concurrency is covered
// by personaOwnedFlows.test.ts against the real authoring boundary.
jest.mock('@/backend/services/flow/personaOwnedFlows', () => ({
  ...jest.requireActual('@/backend/services/flow/personaOwnedFlows'),
  withFlowMutationLock: async (task: () => Promise<unknown>) => task(),
  readStoredFlow: async (id: string) => {
    const stored = await jest.requireMock('@/utils/storage/backend').loadCollectionItem('flows', id, null);
    return stored ? jest.requireActual('@/shared/types/enduringAgent').FlowSnapshotSchema.parse(stored) : null;
  },
}));
import { getWorkspaceDataDir } from '@/utils/workspace';

jest.mock('@/backend/execution/flow/FlowExecutor', () => ({
  FlowExecutor: { clearFlowCache: jest.fn() },
}));

// In-memory storage (same pattern as cacheInvalidation.test.ts) so neither the
// flow files nor the version records touch disk.
const collections: Record<string, Record<string, unknown>> = {};
jest.mock('@/utils/storage/backend', () => ({
  loadItem: async (_key: string, fallback: unknown) => fallback,
  saveCollectionItem: jest.fn(async (c: string, id: string, val: unknown) => {
    (collections[c] ??= {})[id] = JSON.parse(JSON.stringify(val));
  }),
  loadCollectionItem: jest.fn(async (c: string, id: string, fallback: unknown) =>
    collections[c] && id in collections[c] ? JSON.parse(JSON.stringify(collections[c][id])) : fallback),
  deleteCollectionItem: jest.fn(async (c: string, id: string) => {
    if (collections[c]) delete collections[c][id];
  }),
  listCollectionItems: jest.fn(async (c: string) => Object.values(collections[c] ?? {})),
  listCollectionItemsWithStats: jest.fn(async (c: string) =>
    Object.values(collections[c] ?? {}).map((item) => ({ item, mtimeMs: 1 }))),
  assertSafeCollectionId: jest.fn((id: string) => {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
      throw new Error(`Unsafe collection item id: ${JSON.stringify(id)}`);
    }
  }),
  migrateArrayFileToCollection: jest.fn(async () => 0),
}));

import { FlowService } from '@/backend/services/flow';
import { loadCollectionItem } from '@/utils/storage/backend';

let testDataDir: string;
let priorDataDir: string | undefined;

beforeAll(async () => {
  priorDataDir = process.env.FLUJO_DATA_DIR;
  testDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'flujo-flowversions-test-'));
  process.env.FLUJO_DATA_DIR = testDataDir;
});

afterAll(async () => {
  if (priorDataDir === undefined) delete process.env.FLUJO_DATA_DIR;
  else process.env.FLUJO_DATA_DIR = priorDataDir;
  await fsp.rm(testDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const flowFixture = (id: string, name: string, label = 'Start Node'): Flow =>
  ({
    id,
    name,
    nodes: [{ id: 'n1', type: 'start', position: { x: 0, y: 0 }, data: { label, type: 'start', properties: {} } }],
    edges: [],
  } as unknown as Flow);

beforeEach(() => {
  for (const k of Object.keys(collections)) delete collections[k];
  (global as unknown as { __flujo_flowsCache: unknown }).__flujo_flowsCache = null;
  (global as unknown as { __flujo_flowsMigration: unknown }).__flujo_flowsMigration = undefined;
});

describe('flow version history', () => {
  it('creating a new flow archives nothing', async () => {
    const svc = new FlowService();
    await svc.saveFlow(flowFixture('f1', 'one'));
    expect(await svc.listFlowVersions('f1')).toEqual([]);
  });

  it('overwriting a flow archives exactly the replaced definition', async () => {
    const svc = new FlowService();
    await svc.saveFlow(flowFixture('f1', 'one'));
    await svc.saveFlow(flowFixture('f1', 'one-renamed'));

    const versions = await svc.listFlowVersions('f1');
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({ name: 'one', nodeCount: 1, edgeCount: 0 });

    const record = await svc.getFlowVersion('f1', versions[0].versionId);
    expect(record?.flow.name).toBe('one');
  });

  it('finds the agent as it was at a given time', async () => {
    const svc = new FlowService();
    const now = jest.spyOn(Date, 'now');
    try {
      now.mockReturnValue(1_000);
      await svc.saveFlow(flowFixture('f1', 'first'));
      now.mockReturnValue(2_000);
      await svc.saveFlow(flowFixture('f1', 'second'));
      now.mockReturnValue(3_000);
      await svc.saveFlow(flowFixture('f1', 'third'));
    } finally {
      now.mockRestore();
    }

    expect((await svc.getFlowAsOf('f1', 1_500))?.name).toBe('first');
    expect((await svc.getFlowAsOf('f1', 2_500))?.name).toBe('second');
    expect((await svc.getFlowAsOf('f1', 3_500))?.name).toBe('third');
    expect(await svc.getFlowAsOf('unknown', 1_500)).toBeNull();
  });

  it('a no-op save (identical definition) archives nothing', async () => {
    const svc = new FlowService();
    await svc.saveFlow(flowFixture('f1', 'one'));
    await svc.saveFlow(flowFixture('f1', 'one'));
    expect(await svc.listFlowVersions('f1')).toEqual([]);
  });

  it('canonicalizes a legacy-only save without creating alias-only history', async () => {
    const rules = [{ effect: 'deny', action: 'question', resource: '*' }];
    (collections.flows ??= {}).f1 = {
      ...flowFixture('f1', 'one'),
      permissionRules: rules,
    };
    const incoming = {
      ...flowFixture('f1', 'one'),
      behaviorRules: rules,
    } as Flow;

    const svc = new FlowService();
    expect((await svc.saveFlow(incoming)).success).toBe(true);

    expect(await svc.listFlowVersions('f1')).toEqual([]);
    expect(collections.flows.f1).toMatchObject({ behaviorRules: rules });
    expect(collections.flows.f1).not.toHaveProperty('permissionRules');
  });

  it('normalizes historical legacy version records on read', async () => {
    const rules = [{ effect: 'deny', action: 'question', resource: '*' }];
    (collections['flow-versions/f1'] ??= {}).legacy = {
      versionId: 'legacy',
      flowId: 'f1',
      savedAt: 1,
      flow: {
        ...flowFixture('f1', 'one'),
        permissionRules: rules,
      },
    };

    const record = await new FlowService().getFlowVersion('f1', 'legacy');
    expect(record?.flow.behaviorRules).toEqual(rules);
    expect(record?.flow).not.toHaveProperty('permissionRules');
  });

  it('lists versions newest first', async () => {
    const svc = new FlowService();
    const t = jest.spyOn(Date, 'now');
    t.mockReturnValue(1000);
    await svc.saveFlow(flowFixture('f1', 'v1'));
    t.mockReturnValue(2000);
    await svc.saveFlow(flowFixture('f1', 'v2'));
    t.mockReturnValue(3000);
    await svc.saveFlow(flowFixture('f1', 'v3'));
    t.mockRestore();

    const versions = await svc.listFlowVersions('f1');
    expect(versions.map((v) => v.name)).toEqual(['v2', 'v1']);
    expect(versions[0].savedAt).toBeGreaterThan(versions[1].savedAt);
  });

  it('revertFlow restores the archived definition AND archives the reverted-away one', async () => {
    const svc = new FlowService();
    await svc.saveFlow(flowFixture('f1', 'original'));
    await svc.saveFlow(flowFixture('f1', 'edited'));

    const [archived] = await svc.listFlowVersions('f1');
    const result = await svc.revertFlow('f1', archived.versionId);
    expect(result.success).toBe(true);

    const current = await svc.getFlow('f1');
    expect(current?.name).toBe('original');

    // The 'edited' definition must now be in the history (revert is reversible).
    const names = (await svc.listFlowVersions('f1')).map((v) => v.name);
    expect(names).toContain('edited');
  });

  it('keeps the star and the folder the agent has today when it goes back', async () => {
    const svc = new FlowService();
    await svc.saveFlow({ ...flowFixture('f1', 'original'), folder: 'Old' });
    await svc.saveFlow({ ...flowFixture('f1', 'edited'), favorite: true, folder: 'New' });
    const [archived] = await svc.listFlowVersions('f1');
    expect((await svc.revertFlow('f1', archived.versionId)).success).toBe(true);
    expect(await svc.getFlow('f1')).toMatchObject({ name: 'original', favorite: true, folder: 'New' });
  });

  it('lists every version nobody has damaged, without opening one file after the other again', async () => {
    const svc = new FlowService();
    const names = ['one', 'two', 'three', 'four'];
    for (const name of names) await svc.saveFlow(flowFixture('f1', name));
    collections['flow-versions/f1'].damaged = { versionId: 'damaged', flowId: 'f1', savedAt: 1, flow: { id: 'f1' } };
    const now = (await svc.getFlow('f1'))!;
    jest.mocked(loadCollectionItem).mockClear();
    expect((await svc.listFlowVersionsFromNow(now)).map(({ name }) => name)).toEqual([...names].reverse());
    expect(jest.mocked(loadCollectionItem).mock.calls.filter(([collection]) => collection.startsWith('flow-versions/'))).toEqual([]);
  });

  it('lists the version in use once, also after a change was taken back', async () => {
    const svc = new FlowService();
    for (const name of ['one', 'two', 'one']) await svc.saveFlow(flowFixture('f1', name));
    const now = (await svc.getFlow('f1'))!;
    const shown = async (flow: Flow) => (await svc.listFlowVersionsFromNow(flow)).map(({ name, isInUse }) => [name, isInUse]);
    expect(await shown(now)).toEqual([['one', true], ['two', undefined], ['one', undefined]]);
    expect(await shown({ ...now, name: 'two' })).toEqual([['two', true], ['one', undefined]]);
  });

  it('revertFlow errors on an unknown version without touching the flow', async () => {
    const svc = new FlowService();
    await svc.saveFlow(flowFixture('f1', 'original'));
    const result = await svc.revertFlow('f1', 'no-such-version');
    expect(result.success).toBe(false);
    expect((await svc.getFlow('f1'))?.name).toBe('original');
  });

  it('keeps every version until its agent is deleted', async () => {
    const svc = new FlowService();
    const t = jest.spyOn(Date, 'now');
    for (let i = 0; i < 30; i++) {
      t.mockReturnValue(1000 + i);
      await svc.saveFlow(flowFixture('f1', `v${i}`));
    }
    t.mockRestore();
    const versions = await svc.listFlowVersions('f1');
    expect(versions).toHaveLength(29);
    expect(versions.at(-1)?.name).toBe('v0');
  });

  it('deleteFlow removes the version-history directory', async () => {
    const svc = new FlowService();
    const dir = path.join(getWorkspaceDataDir(), 'db', 'flow-versions', 'f1');
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, 'marker.json'), '{}');

    await svc.saveFlow(flowFixture('f1', 'one'));
    await svc.deleteFlow('f1');

    await expect(fsp.access(dir)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
