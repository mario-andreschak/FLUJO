import { newRecordId } from '@/shared/recordId';
import { StorageKey } from '@/shared/types/storage';
import { loadItem, runInWriteChain, saveItem } from '@/utils/storage/backend';

export const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export interface TrashEntry {
  id: string;
  kind: string;
  itemId: string;
  label: string;
  deletedAt: number;
  expiresAt: number;
  parentId?: string;
  counts?: Record<string, number>;
}

export interface PutInTrashInput<T> {
  kind: string;
  itemId: string;
  label: string;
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

interface TrashFile {
  version: 1;
  items: StoredTrashItem[];
}

const EMPTY_TRASH: TrashFile = { version: 1, items: [] };

function metadata(item: StoredTrashItem): TrashEntry {
  const { payload: _payload, ...entry } = item;
  return structuredClone(entry);
}

function currentTime(options?: TrashOptions): number {
  return options?.now ?? Date.now();
}

function liveItems(file: TrashFile, now: number): StoredTrashItem[] {
  return file.items.filter((item) => item.expiresAt > now);
}

async function loadTrashFile(): Promise<TrashFile> {
  const loaded = await loadItem<TrashFile>(StorageKey.TRASH, EMPTY_TRASH);
  if (!loaded || loaded.version !== 1 || !Array.isArray(loaded.items)) {
    return { ...EMPTY_TRASH, items: [] };
  }
  return loaded;
}

async function mutateTrash<T>(
  now: number,
  task: (items: StoredTrashItem[]) => Promise<{ items: StoredTrashItem[]; result: T }> | { items: StoredTrashItem[]; result: T },
): Promise<T> {
  return runInWriteChain('trash-service', async () => {
    const file = await loadTrashFile();
    const live = liveItems(file, now);
    const expired = file.items.filter((item) => item.expiresAt <= now);
    if (expired.length > 0) {
      const { discardExpiredTrashPayload } = await import('./expiration');
      await Promise.all(expired.map(discardExpiredTrashPayload));
    }
    const { items, result } = await task(live);
    if (live.length !== file.items.length || items !== live) {
      await saveItem(StorageKey.TRASH, { version: 1, items } satisfies TrashFile);
    }
    return result;
  });
}

export async function putInTrash<T>(
  input: PutInTrashInput<T>,
  options?: TrashOptions,
): Promise<TrashEntry> {
  const now = currentTime(options);
  const created = newRecordId(undefined);
  if (!created.ok) throw new Error(created.error);
  const stored: StoredTrashItem<T> = {
    id: created.id,
    kind: input.kind,
    itemId: input.itemId,
    label: input.label,
    deletedAt: now,
    expiresAt: now + TRASH_RETENTION_MS,
    ...(input.parentId ? { parentId: input.parentId } : {}),
    ...(input.counts ? { counts: structuredClone(input.counts) } : {}),
    payload: structuredClone(input.payload),
  };
  return mutateTrash(now, (items) => ({
    items: [stored, ...items],
    result: metadata(stored),
  }));
}

export async function listTrash(
  options: TrashOptions & { kind?: string; parentId?: string | null } = {},
): Promise<TrashEntry[]> {
  const now = currentTime(options);
  return mutateTrash(now, (items) => ({
    items,
    result: items
      .filter((item) => !options.kind || item.kind === options.kind)
      .filter((item) => options.parentId === undefined
        || (options.parentId === null ? !item.parentId : item.parentId === options.parentId))
      .map(metadata),
  }));
}

export async function readTrashItems<T = unknown>(
  options: TrashOptions & { kind?: string; itemId?: string } = {},
): Promise<StoredTrashItem<T>[]> {
  const now = currentTime(options);
  return mutateTrash(now, (items) => ({
    items,
    result: items
      .filter((item) => !options.kind || item.kind === options.kind)
      .filter((item) => !options.itemId || item.itemId === options.itemId)
      .map((item) => structuredClone(item) as StoredTrashItem<T>),
  }));
}

export async function discardTrashItem(id: string, options?: TrashOptions): Promise<boolean> {
  const now = currentTime(options);
  return mutateTrash(now, (items) => {
    const next = items.filter((item) => item.id !== id);
    return { items: next, result: next.length !== items.length };
  });
}

export async function restoreTrashItem<T>(
  id: string,
  restore: (payload: T, entry: TrashEntry) => Promise<void>,
  options?: TrashOptions,
): Promise<TrashEntry | null> {
  const now = currentTime(options);
  const items = await readTrashItems<T>({ now });
  const item = items.find((candidate) => candidate.id === id);
  if (!item) return null;
  const children = new Map<string, StoredTrashItem<T>[]>();
  for (const candidate of items) {
    if (!candidate.parentId) continue;
    const siblings = children.get(candidate.parentId) ?? [];
    siblings.push(candidate);
    children.set(candidate.parentId, siblings);
  }
  const family: StoredTrashItem<T>[] = [];
  const collect = (candidate: StoredTrashItem<T>): void => {
    family.push(candidate);
    for (const child of children.get(candidate.id) ?? []) collect(child);
  };
  collect(item);
  for (const candidate of family) {
    await restore(structuredClone(candidate.payload), metadata(candidate));
  }
  const restoredIds = new Set(family.map((candidate) => candidate.id));
  await mutateTrash(now, (current) => ({
    items: current.filter((candidate) => !restoredIds.has(candidate.id)),
    result: undefined,
  }));
  return metadata(item);
}
