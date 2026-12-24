const discardExpiredTrashPayload = jest.fn(async (_item: unknown) => undefined);
jest.mock('@/backend/services/trash/expiration', () => ({
  discardExpiredTrashPayload: (item: unknown) => discardExpiredTrashPayload(item),
}));

import {
  listTrash,
  putInTrash,
  restoreTrashItem,
  TRASH_RETENTION_MS,
} from '@/backend/services/trash';
import { runWithWorkspace } from '@/utils/workspace';

let sequence = 0;

function workspace(task: () => Promise<void>) {
  return runWithWorkspace(`trash-service-${process.pid}-${++sequence}`, task);
}

describe('workspace trash', () => {
  beforeEach(() => discardExpiredTrashPayload.mockClear());
  it('keeps a complete private payload while listing metadata only', () => workspace(async () => {
    const deletedAt = Date.UTC(2026, 0, 2);
    const entry = await putInTrash({
      kind: 'flow',
      itemId: 'research',
      label: 'Research',
      payload: {
        item: { id: 'research', name: 'Research', folderId: 'starred', starred: true },
        references: [{ kind: 'automation', id: 'nightly' }],
        secret: 'encrypted:v1:ciphertext',
      },
    }, { now: deletedAt });

    expect(entry).toMatchObject({
      kind: 'flow',
      itemId: 'research',
      label: 'Research',
      deletedAt,
      expiresAt: deletedAt + TRASH_RETENTION_MS,
    });
    expect(entry).not.toHaveProperty('payload');
    await expect(listTrash({ kind: 'flow', now: deletedAt })).resolves.toEqual([entry]);

    let restored: unknown;
    await expect(restoreTrashItem(entry.id, async (payload) => {
      restored = payload;
    }, { now: deletedAt })).resolves.toEqual(entry);
    expect(restored).toEqual({
      item: { id: 'research', name: 'Research', folderId: 'starred', starred: true },
      references: [{ kind: 'automation', id: 'nightly' }],
      secret: 'encrypted:v1:ciphertext',
    });
    await expect(listTrash({ now: deletedAt })).resolves.toEqual([]);
  }));

  it('keeps an item when restore fails so the person can try again', () => workspace(async () => {
    const entry = await putInTrash({
      kind: 'model',
      itemId: 'private-model',
      label: 'Private model',
      payload: { apiKey: 'encrypted:v1:ciphertext' },
    }, { now: 100 });

    await expect(restoreTrashItem(entry.id, async () => {
      throw new Error('disk asleep');
    }, { now: 100 })).rejects.toThrow('disk asleep');
    await expect(listTrash({ now: 100 })).resolves.toEqual([entry]);
  }));

  it('restores a parent and its hidden children together', () => workspace(async () => {
    const parent = await putInTrash({
      kind: 'package',
      itemId: 'helpers',
      label: 'Helpers',
      payload: { item: 'package' },
    }, { now: 100 });
    const child = await putInTrash({
      kind: 'flow',
      itemId: 'helper',
      label: 'Helper',
      parentId: parent.id,
      payload: { item: 'flow' },
    }, { now: 100 });

    await expect(listTrash({ parentId: null, now: 100 })).resolves.toEqual([parent]);
    await expect(listTrash({ parentId: parent.id, now: 100 })).resolves.toEqual([child]);
    const restored: string[] = [];
    await restoreTrashItem(parent.id, async (payload: { item: string }) => {
      restored.push(payload.item);
    }, { now: 100 });

    expect(restored).toEqual(['package', 'flow']);
    await expect(listTrash({ now: 100 })).resolves.toEqual([]);
  }));

  it('removes expired items after 30 days and keeps workspaces separate', async () => {
    const first = `trash-first-${process.pid}-${++sequence}`;
    const second = `trash-second-${process.pid}-${++sequence}`;
    const entry = await runWithWorkspace(first, () => putInTrash({
      kind: 'mcp-server',
      itemId: 'notes',
      label: 'Notes',
      payload: { name: 'notes' },
    }, { now: 0 }));

    await runWithWorkspace(second, async () => {
      await expect(listTrash({ now: TRASH_RETENTION_MS - 1 })).resolves.toEqual([]);
    });
    await runWithWorkspace(first, async () => {
      await expect(listTrash({ now: TRASH_RETENTION_MS - 1 })).resolves.toEqual([entry]);
      await expect(listTrash({ now: TRASH_RETENTION_MS })).resolves.toEqual([]);
      expect(discardExpiredTrashPayload).toHaveBeenCalledWith(expect.objectContaining({ id: entry.id }));
    });
  });
});
