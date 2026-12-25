import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { forgetLeftoverHistories } from '@/backend/services/sharedItems/forgetHistory';
import { listHistory, recordHistory } from '@/backend/services/sharedItems/history';
import type { SharedItemKind } from '@/backend/services/sharedItems/kinds';
import { clearExpiredTrash, deleteTrashItemForGood, putInTrash, TRASH_RETENTION_MS } from '@/backend/services/trash';
import { StorageKey } from '@/shared/types/storage';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { saveCollectionItem, saveItem } from '@/utils/storage/backend';

jest.mock('@/backend/services/mcp/serverDeletion', () => ({ releaseServerFiles: async () => undefined }));
jest.mock('@/backend/services/flow', () => ({ flowService: { forgetDeleted: async () => undefined } }));

const KINDS: SharedItemKind[] = ['flow', 'model', 'mcp-server'];
const previous = process.env.FLUJO_DATA_DIR;
let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-forget-history-'));
  process.env.FLUJO_DATA_DIR = dir;
});
afterEach(async () => {
  if (previous === undefined) delete process.env.FLUJO_DATA_DIR;
  else process.env.FLUJO_DATA_DIR = previous;
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

const changed = (kind: SharedItemKind, itemId: string) => recordHistory({
  kind, itemId, action: 'saved', actor: { userId: 'u_anna000000000000000', name: 'Anna' }, revision: 'r2', previousRevision: 'r1', snapshot: { itemId },
});
const deleted = (kind: SharedItemKind, itemId: string) => putInTrash({ kind, itemId, label: itemId, payload: { id: itemId, name: itemId } });
const remembers = async (kind: SharedItemKind, itemId: string) => (await listHistory(kind, itemId)).length > 0;

async function save(itemId: string): Promise<void> {
  await saveCollectionItem(StorageKey.FLOWS, itemId, { id: itemId });
  await saveItem(StorageKey.MODELS, [{ id: itemId }]);
  await saveItem(StorageKey.MCP_SERVERS, { [itemId]: { transport: 'stdio' } });
}

it.each(KINDS)('keeps who changed a deleted %s while it can come back, and forgets it with the thing itself', async (kind) => {
  await changed(kind, 'gone');
  await deleted(kind, 'gone');
  await clearExpiredTrash();
  await forgetLeftoverHistories();
  expect(await remembers(kind, 'gone')).toBe(true);
  await clearExpiredTrash({ now: Date.now() + TRASH_RETENTION_MS + 1 });
  expect(await remembers(kind, 'gone')).toBe(false);
});

it.each(KINDS)('keeps the changes of a %s that has the same id again, and of one that was deleted twice', async (kind) => {
  await changed(kind, 'again');
  const first = await deleted(kind, 'again');
  const second = await deleted(kind, 'again');
  await deleteTrashItemForGood(first.id);
  expect(await remembers(kind, 'again')).toBe(true);
  await save('again');
  await deleteTrashItemForGood(second.id);
  expect(await remembers(kind, 'again')).toBe(true);
});

it.each(KINDS)('clears what earlier versions left of a %s, and keeps the changes of what is there', async (kind) => {
  await save('here');
  await changed(kind, 'here');
  await changed(kind, 'long gone');
  await forgetLeftoverHistories();
  expect(await remembers(kind, 'here')).toBe(true);
  expect(await remembers(kind, 'long gone')).toBe(false);
});

it('forgets nothing while the saved things cannot be read', async () => {
  await save('here');
  await changed('model', 'here');
  await fs.writeFile(path.join(getWorkspaceDataDir(), 'db', 'models.json'), '');
  await forgetLeftoverHistories();
  expect(await remembers('model', 'here')).toBe(true);
});

it('keeps the changes of agents that still wait for their move into files of their own', async () => {
  await fs.mkdir(path.join(getWorkspaceDataDir(), 'db'), { recursive: true });
  await fs.writeFile(path.join(getWorkspaceDataDir(), 'db', 'flows.json'), JSON.stringify([{ id: 'old' }]));
  await changed('flow', 'old');
  await forgetLeftoverHistories();
  expect(await remembers('flow', 'old')).toBe(true);
});
