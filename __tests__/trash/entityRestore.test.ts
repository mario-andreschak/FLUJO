import { putInTrash } from '@/backend/services/trash';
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
jest.mock('@/backend/services/flow', () => ({ flowService: { restoreFlow: async () => 'new-id' } }));
jest.mock('@/backend/services/mcp', () => ({ mcpService: {} }));
jest.mock('@/backend/services/model', () => ({ modelService: {} }));
jest.mock('@/backend/services/packages/installPackage', () => ({}));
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
