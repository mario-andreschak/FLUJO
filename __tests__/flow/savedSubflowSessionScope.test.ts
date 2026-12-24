/**
 * A step that calls another agent and was saved before steps named their
 * session scope starts a fresh conversation on every visit. Every way of
 * reading a saved agent says so, and the next save writes it down.
 */
import type { Flow, FlowNode } from '@/shared/types/flow';

const collections: Record<string, Record<string, unknown>> = {};
const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
jest.mock('@/utils/storage/backend', () => ({
  loadItemForBackup: jest.fn(async (_key: string, fallback: unknown) => fallback),
  saveCollectionItem: jest.fn(async (c: string, id: string, value: unknown) => { (collections[c] ??= {})[id] = copy(value); }),
  loadCollectionItem: jest.fn(async (c: string, id: string, fallback: unknown) => copy(collections[c]?.[id] ?? fallback)),
  listCollectionItemsWithStats: jest.fn(async (c: string) => Object.values(collections[c] ?? {}).map((item) => ({ item: copy(item), mtimeMs: 1 }))),
  listCollectionItemEntriesStrict: jest.fn(async (c: string) => Object.entries(collections[c] ?? {}).map(([id, item]) => ({ id, item: copy(item) }))),
  assertSafeCollectionId: jest.fn(),
  migrateArrayFileToCollection: jest.fn(async () => 0),
}));
jest.mock('@/backend/services/flow/personaOwnedFlows', () => ({
  withFlowMutationLock: async (task: () => Promise<unknown>) => task(),
  readStoredFlow: async () => null,
}));
jest.mock('@/backend/services/workspace/workspaceMutationGate', () => ({
  withWorkspaceMutation: async (task: () => Promise<unknown>) => task(),
}));
jest.mock('@/backend/execution/flow/FlowExecutor', () => ({ FlowExecutor: { clearFlowCache: jest.fn() } }));

import { FlowService } from '@/backend/services/flow';
import { getFlowVersion } from '@/backend/services/flow/flowVersions';
import { flowUsesAdvancedFeatures } from '@/utils/shared/flowAuthoringProfile';

const step = (id: string, type: string, properties: Record<string, unknown>): FlowNode => ({
  id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties },
});
const saved = (): Flow => ({
  id: 'caller', name: 'caller', edges: [],
  nodes: [
    step('old', 'subflow', { subflowId: 'child' }),
    step('keyed', 'subflow', { subflowId: 'child', sessionScope: 'per-key' }),
    step('work', 'process', { promptTemplate: 'work' }),
  ],
});
const scopes = (flow: Flow | null | undefined) => flow?.nodes.map((node) => node.data.properties?.sessionScope);
const NAMED = ['per-visit', 'per-key', undefined];

beforeEach(() => {
  for (const key of Object.keys(collections)) delete collections[key];
  Object.assign(global, { __flujo_flowsCache: null, __flujo_flowsMigration: undefined });
  collections.flows = { caller: saved() };
});

it('names the scope wherever the saved agent is read', async () => {
  const service = new FlowService();
  expect(scopes(await service.getFlow('caller'))).toEqual(NAMED);
  expect(scopes((await service.loadFlows())[0])).toEqual(NAMED);
  expect(scopes((await service.loadFlowsForBackup())[0])).toEqual(NAMED);
  expect(scopes((await service.readFlowExecutionSnapshot('caller'))?.flow)).toEqual(NAMED);

  collections['flow-versions/caller'] = { v1: { versionId: 'v1', flowId: 'caller', savedAt: 1, flow: saved() } };
  expect(scopes((await getFlowVersion('caller', 'v1'))?.flow)).toEqual(NAMED);
});

it('writes the scope into the file with the next save', async () => {
  const service = new FlowService();
  expect(await service.saveFlow(saved())).toEqual({ success: true });
  expect(scopes(collections.flows.caller as Flow)).toEqual(NAMED);
});

it('leaves an agent of the simple builder editable there', async () => {
  collections.flows.caller = { ...saved(), nodes: [step('old', 'subflow', { subflowId: 'child' })] };
  expect(flowUsesAdvancedFeatures((await new FlowService().getFlow('caller'))!)).toBe(false);
});
