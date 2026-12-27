import { putInTrash } from '@/backend/services/trash';
import { restoreDeletedEntity } from '@/backend/services/trash/entityRestore';

const store = new Map<string, unknown>();
jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('../helpers/collectionStorage').collectionStorage(() => store),
  loadItem: async (_key: string, fallback: unknown) => fallback,
}));
const mockRecordChange = jest.fn(async (_editor: unknown, _change: unknown) => undefined);
jest.mock('@/backend/services/sharedItems/guard', () => ({
  currentSharedEditor: async () => ({ id: 'ana' }),
  recordChange: (editor: unknown, change: unknown) => mockRecordChange(editor, change),
}));
jest.mock('@/backend/services/sharedItems/load', () => ({ loadSharedItem: async (_kind: string, id: string) => ({ id }) }));
const restoreFlowMock = jest.fn(async (_flow?: unknown, _entry?: unknown) => 'new-id');
jest.mock('@/backend/services/flow', () => ({
  flowService: { restoreFlow: (flow: unknown, entry: unknown) => restoreFlowMock(flow, entry) },
}));
jest.mock('@/backend/services/mcp', () => ({ mcpService: {} }));
jest.mock('@/backend/services/model', () => ({ modelService: {} }));
const restoreInstalledPackageMock = jest.fn(async (_record?: unknown) => undefined);
const restoreInstalledPackageInTurnMock = jest.fn(async (_record?: unknown) => undefined);
let packageOperationChain = Promise.resolve<unknown>(undefined);
const withPackageOperationMock = jest.fn(<T>(_name: string, task: () => Promise<T>): Promise<T> => {
  const turn = packageOperationChain.then(task, task);
  packageOperationChain = turn.then(() => undefined, () => undefined);
  return turn;
});
jest.mock('@/backend/services/packages/installPackage', () => ({
  restoreInstalledPackage: (record: unknown) => restoreInstalledPackageMock(record),
  restoreInstalledPackageInTurn: (record: unknown) => restoreInstalledPackageInTurnMock(record),
}));
jest.mock('@/backend/services/packages/packageOperations', () => ({
  withPackageOperation: (name: string, task: () => Promise<unknown>) => withPackageOperationMock(name, task),
}));
jest.mock('@/backend/services/packages/packageFromFile', () => ({
  versionHere: async () => ({}),
}));
jest.mock('@/backend/services/scheduler', () => ({}));
jest.mock('@/backend/services/ticket', () => ({}));

beforeEach(() => {
  store.clear();
  packageOperationChain = Promise.resolve();
  mockRecordChange.mockReset().mockResolvedValue(undefined);
  restoreFlowMock.mockReset().mockResolvedValue('new-id');
  restoreInstalledPackageMock.mockReset().mockResolvedValue(undefined);
  restoreInstalledPackageInTurnMock.mockReset().mockResolvedValue(undefined);
  withPackageOperationMock.mockClear();
});

const deletedFlow = () => putInTrash({ kind: 'flow', itemId: 'old-id', label: 'Digest', payload: { id: 'old-id', nodes: [] } });

it('notes who brought a shared thing back, under the id it has now', async () => {
  await restoreDeletedEntity((await deletedFlow()).id);
  expect(mockRecordChange).toHaveBeenCalledWith(
    { id: 'ana' },
    { kind: 'flow', itemId: 'new-id', action: 'restored', before: null, after: { id: 'new-id' } },
  );
});

it('brings the thing back also when the note could not be written', async () => {
  mockRecordChange.mockRejectedValue(new Error('disk'));
  await expect(restoreDeletedEntity((await deletedFlow()).id)).resolves.toMatchObject({ itemId: 'old-id' });
  expect(store.size).toBe(0);
});

it('holds the package turn from its first restored member through its final ledger record', async () => {
  const record = {
    packageName: 'helpers',
    version: '1.0.0',
    installedAt: '2026-12-27T00:00:00.000Z',
    summary: {},
    entities: { flows: { old: 'old' }, models: {}, servers: [], plannedExecutions: [] },
  };
  const parent = await putInTrash({ kind: 'package', itemId: 'helpers', label: 'Helpers', payload: record });
  await putInTrash({
    kind: 'flow',
    itemId: 'old',
    label: 'Old helper',
    payload: { id: 'old', name: 'Old helper', nodes: [], edges: [] },
    parentId: parent.id,
  });
  let releaseMember!: () => void;
  let noteMember!: () => void;
  const memberMayFinish = new Promise<void>(resolve => { releaseMember = resolve; });
  const memberStarted = new Promise<void>(resolve => { noteMember = resolve; });
  restoreFlowMock.mockImplementation(async () => {
    noteMember();
    await memberMayFinish;
    return 'old';
  });

  const restoring = restoreDeletedEntity(parent.id);
  await memberStarted;
  let installEntered = false;
  const installing = withPackageOperationMock('helpers', async () => { installEntered = true; });
  await Promise.resolve();

  expect(installEntered).toBe(false);
  releaseMember();
  await Promise.all([restoring, installing]);
  expect(restoreInstalledPackageInTurnMock).toHaveBeenCalledWith(record);
  expect(restoreInstalledPackageMock).not.toHaveBeenCalled();
});
