import { v4 as uuidv4 } from 'uuid';
import { FILE_RECORD_ID_RULE } from '@/shared/recordId';
import { StorageKey } from '@/shared/types/storage';
import type { TrashEntry } from '@/shared/types/trash';
import { createLogger } from '@/utils/logger';
import {
  deleteCollectionItem,
  listCollectionItems,
  loadCollectionItem,
  runInWriteChain,
  saveCollectionItem,
} from '@/utils/storage/backend';

const log = createLogger('backend/services/trash');

export type { TrashEntry } from '@/shared/types/trash';

export const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export interface PutInTrashInput<T> {
  kind: string;
  itemId: string;
  label: string;
  ticketEvent?: TrashEntry['ticketEvent'];
  payload: T;
  parentId?: string;
  counts?: Record<string, number>;
}

export interface TrashOptions {
  now?: number;
}

export interface StoredTrashItem<T = unknown> extends TrashEntry {
  payload: T;
}

function metadata({ payload: _payload, ...entry }: StoredTrashItem): TrashEntry {
  return entry;
}

async function dispose(item: StoredTrashItem): Promise<void> {
  const { discardExpiredTrashPayload } = await import('./expiration');
  await discardExpiredTrashPayload(item);
  await deleteCollectionItem(StorageKey.TRASH, item.id);
}

/** Everything that can still be brought back, newest first. What has expired is cleared away on the way. */
export async function readTrashItems<T = unknown>(
  { now = Date.now(), kind, itemId }: TrashOptions & { kind?: string; itemId?: string } = {},
): Promise<StoredTrashItem<T>[]> {
  const items: StoredTrashItem<T>[] = [];
  for (const item of await listCollectionItems<StoredTrashItem<T>>(StorageKey.TRASH)) {
    if (item.expiresAt > now) {
      if ((!kind || item.kind === kind) && (!itemId || item.itemId === itemId)) items.push(item);
      continue;
    }
    await dispose(item).catch(error => log.warn(`Could not clear ${item.kind} ${item.itemId} out of the trash yet:`, error));
  }
  return items.sort((left, right) => right.deletedAt - left.deletedAt);
}

export async function putInTrash<T>(input: PutInTrashInput<T>, options?: TrashOptions): Promise<TrashEntry> {
  const now = options?.now ?? Date.now();
  const stored: StoredTrashItem<T> = { ...input, id: uuidv4(), deletedAt: now, expiresAt: now + TRASH_RETENTION_MS };
  await saveCollectionItem(StorageKey.TRASH, stored.id, stored);
  return metadata(stored);
}

export async function listTrash(
  { parentId, ...options }: TrashOptions & { kind?: string; parentId?: string | null } = {},
): Promise<TrashEntry[]> {
  return (await readTrashItems(options))
    .filter(item => parentId === undefined || (item.parentId ?? null) === parentId)
    .map(metadata);
}

/** Changes what a deleted thing looks like when it comes back. */
export function updateTrashItem<T>(item: StoredTrashItem<T>): Promise<void> {
  return saveCollectionItem(StorageKey.TRASH, item.id, item);
}

/** Takes an entry out without touching what belongs to it, for example because the delete did not happen. */
export function discardTrashItem(id: string): Promise<void> {
  return deleteCollectionItem(StorageKey.TRASH, id);
}

export async function loadTrashItem<T = unknown>(id: string): Promise<StoredTrashItem<T> | null> {
  if (!FILE_RECORD_ID_RULE.pattern.test(id)) return null;
  return loadCollectionItem<StoredTrashItem<T> | null>(StorageKey.TRASH, id, null);
}

/** Deletes an entry and everything that was kept with it. */
export async function deleteTrashItemForGood(id: string): Promise<boolean> {
  const item = await loadTrashItem(id);
  if (!item) return false;
  for (const member of (await withTrashChildren(item)).reverse()) await dispose(member);
  return true;
}

/** An entry and everything that was deleted with it, for example the agents of a package. */
export async function withTrashChildren<T>(item: StoredTrashItem<T>): Promise<StoredTrashItem<T>[]> {
  const others = await readTrashItems<T>();
  const family = [item];
  for (const parent of family) family.push(...others.filter(({ parentId }) => parentId === parent.id));
  return family;
}

/** Hands an entry and the entries under it back to their owner, and lets go of each one that is back. */
export function restoreTrashItem<T>(
  id: string,
  restore: (payload: T, entry: TrashEntry) => Promise<void>,
): Promise<TrashEntry | null> {
  return runInWriteChain(`trash-restore/${id}`, async () => {
    const item = await loadTrashItem<T>(id);
    if (!item) return null;
    for (const member of await withTrashChildren(item)) {
      await restore(member.payload, metadata(member));
      await deleteCollectionItem(StorageKey.TRASH, member.id);
    }
    return metadata(item);
  });
}
