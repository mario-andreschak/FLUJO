import { putInTrash } from '@/backend/services/trash';
import { withPackageOperation } from '@/backend/services/packages/packageOperations';
import { restoreDeletedEntity } from '@/backend/services/trash/entityRestore';

const store = new Map<string, unknown>();
jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('../helpers/collectionStorage').collectionStorage(() => store),
  loadItem: async (_key: string, fallback: unknown) => fallback,
}));
const mockRecordChange = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('@/backend/services/sharedItems/guard', () => ({
  currentSharedEditor: async () => ({ id: 'ana' }),
  recordChange: (...args: unknown[]) => mockRecordChange(...args),
}));
jest.mock('@/backend/services/sharedItems/load', () => ({ loadSharedItem: async (_kind: string, id: string) => ({ id }) }));
const mockRestoreFlow = jest.fn(async () => 'new-id');
jest.mock('@/backend/services/flow', () => ({ flowService: { restoreFlow: () => mockRestoreFlow(), getFlow: async () => null } }));
jest.mock('@/backend/services/mcp', () => ({ mcpService: {} }));
jest.mock('@/backend/services/model', () => ({ modelService: {} }));
const mockRestorePackage = jest.fn(async (_record: unknown) => undefined);
jest.mock('@/backend/services/packages/installPackage', () => ({ restoreInstalledPackage: (record: unknown) => mockRestorePackage(record) }));
const mockTurns = new Map<string, Promise<unknown>>();
jest.mock('@/backend/services/packages/packageOperations', () => ({
  withPackageOperation: (name: string, task: () => Promise<unknown>) => {
    const turn = (mockTurns.get(name) ?? Promise.resolve()).then(task, task);
    mockTurns.set(name, turn);
    return turn;
  },
}));
jest.mock('@/backend/services/scheduler', () => ({}));
jest.mock('@/backend/services/ticket', () => ({}));

beforeEach(() => {
  store.clear();
  mockRecordChange.mockReset().mockResolvedValue(undefined);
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

it('brings all of a package back before anybody else changes that package', async () => {
  const record = { packageName: 'helpers', version: '1.0.0' };
  const parent = await putInTrash({ kind: 'package', itemId: 'helpers', label: 'Helpers', payload: record });
  await putInTrash({ kind: 'flow', itemId: 'old-id', label: 'Digest', payload: { id: 'old-id', nodes: [] }, parentId: parent.id });
  const done: string[] = [];
  const nextIsAsked = Promise.withResolvers<void>();
  mockRestoreFlow.mockImplementationOnce(async () => {
    await nextIsAsked.promise;
    done.push('its agent is back');
    return 'old-id';
  });
  mockRestorePackage.mockImplementationOnce(async () => { done.push('its record is back'); });

  const restoring = restoreDeletedEntity(parent.id);
  while (!mockTurns.has('helpers')) await new Promise(resolve => { setImmediate(resolve); });
  const next = withPackageOperation('helpers', async () => { done.push('installed again'); });
  await new Promise(resolve => { setImmediate(resolve); });
  nextIsAsked.resolve();
  await Promise.all([restoring, next]);

  expect(done).toEqual(['its agent is back', 'its record is back', 'installed again']);
  expect(mockRestorePackage).toHaveBeenCalledWith(record);
});
