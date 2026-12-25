/**
 * "One after the other" was a switch of its own before every calling step named how many helpers may work at once.
 * Whoever reads such an agent gets today's form; the file, its hash and the version kept on the next save stay the original.
 */
import type { Flow, FlowNode } from '@/shared/types/flow';

const collections: Record<string, Record<string, unknown>> = {};
const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const mockItems = (name: string) => (collections[name] ??= {});
jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('@/utils/storage/backend'),
  loadItemForBackup: jest.fn(async (_key: string, fallback: unknown) => fallback),
  saveCollectionItem: jest.fn(async (c: string, id: string, value: unknown) => { mockItems(c)[id] = copy(value); }),
  loadCollectionItem: jest.fn(async (c: string, id: string, fallback: unknown) => copy(mockItems(c)[id] ?? fallback)),
  listCollectionItems: jest.fn(async (c: string) => Object.values(mockItems(c)).map(copy)),
  listCollectionItemsWithStats: jest.fn(async (c: string) => Object.values(mockItems(c)).map((item) => ({ item: copy(item), mtimeMs: 1 }))),
  listCollectionItemEntriesStrict: jest.fn(async (c: string) => Object.entries(mockItems(c)).map(([id, item]) => ({ id, item: copy(item) }))),
  migrateArrayFileToCollection: jest.fn(async () => 0),
}));
jest.mock('@/backend/services/flow/personaOwnedFlows', () => ({
  withFlowMutationLock: async (task: () => Promise<unknown>) => task(),
  readStoredFlow: async (id: string) => copy(mockItems('flows')[id] ?? null),
}));
jest.mock('@/backend/services/workspace/workspaceMutationGate', () => ({
  withWorkspaceMutation: async (task: () => Promise<unknown>) => task(),
}));
jest.mock('@/backend/services/fleet/machineChanges', () => ({
  forgetMachineChanges: async () => undefined, itemChangedBy: async () => null, noteItemSave: async () => undefined,
}));

import { FlowConverter } from '@/backend/execution/flow/FlowConverter';
import type { SubflowNodeProperties } from '@/backend/execution/flow/types';
import { FlowService } from '@/backend/services/flow';
import { hashFlowExecutionSnapshot } from '@/backend/services/flow/executionSnapshot';
import { getFlowVersion } from '@/backend/services/flow/flowVersions';

const step = (id: string, type: string, properties: Record<string, unknown>): FlowNode => ({
  id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties },
});
const original = (): Flow => ({
  id: 'checker', name: 'Checker', edges: [{ id: 'start-each', source: 'start', target: 'each' }],
  nodes: [
    step('start', 'start', {}),
    step('each', 'subflow', { subflowId: 'reader', mapOverList: true, sequential: true, concurrencyLimit: 4, resultPresentation: 'joined' }),
    step('several', 'subflow', { subflowId: 'reader', mapOverList: true, concurrencyLimit: 4 }),
  ],
});
const helpersAtOnce = (flow: Flow | null | undefined) => flow?.nodes.map(({ data }) => data.properties?.concurrencyLimit);
const TODAY = [undefined, 1, 4];

beforeEach(() => {
  for (const key of Object.keys(collections)) delete collections[key];
  Object.assign(global, { __flujo_flowsCache: null, __flujo_flowsMigration: undefined });
  collections.flows = { checker: original() };
});

it("shows today's form wherever the agent is read and leaves its file and hash alone", async () => {
  const service = new FlowService();
  expect(helpersAtOnce(await service.getFlow('checker'))).toEqual(TODAY);
  expect(helpersAtOnce((await service.loadFlows())[0])).toEqual(TODAY);
  expect(helpersAtOnce((await service.loadFlowsForBackup())[0])).toEqual(TODAY);
  expect((await service.getFlow('checker'))?.nodes[1].data.properties).not.toHaveProperty('sequential');
  expect(collections.flows.checker).toEqual(original());
  expect((await service.readFlowExecutionSnapshot('checker'))?.contentHash).toBe(hashFlowExecutionSnapshot(original()));
});

it('runs an unchanged copy from before one helper at a time', async () => {
  const start = await FlowConverter.convert(original()).getStartNode();
  const [each] = start.successors.values();
  expect((each.node_params as { properties: SubflowNodeProperties }).properties.concurrencyLimit).toBe(1);
});

it('writes the new form with the next save and keeps the original as a version', async () => {
  const service = new FlowService();
  const { success } = await service.saveFlow({ ...(await service.getFlow('checker'))!, name: 'Careful checker' });
  expect(success).toBe(true);
  expect(helpersAtOnce(collections.flows.checker as Flow)).toEqual(TODAY);
  const [[versionId, kept]] = Object.entries(collections['flow-versions/checker'] as Record<string, { flow: Flow }>);
  expect(kept.flow.nodes[1].data.properties).toEqual(original().nodes[1].data.properties);
  expect(helpersAtOnce((await getFlowVersion('checker', versionId))?.flow)).toEqual(TODAY);
});

it('takes in an agent another FLUJO exported in the old form', async () => {
  collections.flows = {};
  expect(await new FlowService().saveFlow(original())).toEqual({ success: true });
  expect(helpersAtOnce(collections.flows.checker as Flow)).toEqual(TODAY);
});
