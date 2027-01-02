import { AsyncLocalStorage } from 'node:async_hooks';
import { v4 as uuidv4 } from 'uuid';
import { FILE_RECORD_ID_RULE } from '@/shared/recordId';
import { StorageKey } from '@/shared/types/storage';
import type { TrashEntry } from '@/shared/types/trash';
import { createLogger } from '@/utils/logger';
import { tellChange } from '@/utils/workspaceChanges';
import {
  deleteCollectionItem,
  listCollectionItems,
  loadCollectionItem,
  runInWriteChain,
  saveCollectionItem,
} from '@/utils/storage/backend';

declare global {
  var __flujoTrashTurn: AsyncLocalStorage<true> | undefined;
}

const log = createLogger('backend/services/trash');
const trashTurn = globalThis.__flujoTrashTurn ??= new AsyncLocalStorage();

export type { TrashEntry } from '@/shared/types/trash';

export const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export interface PutInTrashInput<T> {
  /** For an entry whose members were put in the trash before it. */
  id?: string;
  kind: string;
  itemId: string;
  label: string;
  ticketEvent?: TrashEntry['ticketEvent'];
  payload: T;
  parentId?: string;
  ownerId?: string;
  counts?: Record<string, number>;
}

export interface TrashOptions {
  now?: number;
}

export interface StoredTrashItem<T = unknown> extends TrashEntry {
  payload: T;
  /** The id or name it comes back under, written down by the first try before the thing is there. */
  comesBackAs?: string;
  /** Of an entry with members: which of their ids become which, written down before the first member is back. */
  newIds?: Record<string, string>;
}

/** By kind: whether something has this id now. */
export type InUse = Partial<Record<string, (id: string) => Promise<boolean>>>;

/**
 * Says where a thing comes back: at `place` on the first try, and after that wherever the first try wanted it. So a try
 * after a restart, or by a second FLUJO on the same folder, finds the thing instead of bringing it back twice.
 */
export type PlaceFor = (place: string, isInUse: (id: string) => boolean | Promise<boolean>) => Promise<{ id: string; isThere: boolean }>;

function metadata({ payload: _payload, ...entry }: StoredTrashItem): TrashEntry {
  return entry;
}

function inTrashTurn<T>(id: string, task: () => Promise<T>): Promise<T> {
  return runInWriteChain(`trash-turn/${id}`, () => trashTurn.run(true, task));
}

async function disposeWithMembers(item: StoredTrashItem): Promise<void> {
  const { discardExpiredTrashPayload } = await import('./expiration');
  for (const member of await withTrashMembers(item)) {
    await discardExpiredTrashPayload(member);
    await deleteCollectionItem(StorageKey.TRASH, member.id);
    if (member.kind === 'ticket') tellChange('tickets');
  }
}

/** Everything that can still be brought back, newest first, with what was saved of it. */
export async function readTrashItems<T = unknown>(
  { now = Date.now(), kind, itemId }: TrashOptions & { kind?: string; itemId?: string } = {},
): Promise<StoredTrashItem<T>[]> {
  return (await listCollectionItems<StoredTrashItem<T>>(StorageKey.TRASH))
    .filter(item => item.expiresAt > now && (!kind || item.kind === kind) && (!itemId || item.itemId === itemId))
    .sort((left, right) => right.deletedAt - left.deletedAt);
}

/**
 * Deletes what has been in the trash for its whole time. Members of an entry go with it. Whatever runs while a deleted
 * thing comes back or goes for good leaves this to the next one who looks: it would wait for the turn it has.
 */
export async function clearExpiredTrash({ now = Date.now() }: TrashOptions = {}): Promise<void> {
  if (trashTurn.getStore()) return;
  const items = await listCollectionItems<StoredTrashItem>(StorageKey.TRASH);
  const ids = new Set(items.map(({ id }) => id));
  for (const item of items) {
    if (item.expiresAt > now || (item.parentId && ids.has(item.parentId))) continue;
    await inTrashTurn(item.id, async () => {
      const current = await loadTrashItem(item.id);
      if (current && current.expiresAt <= now) await disposeWithMembers(current);
    }).catch(error => log.warn(`Could not clear ${item.kind} ${item.itemId} out of the trash yet:`, error));
  }
}

export async function putInTrash<T>(input: PutInTrashInput<T>, options?: TrashOptions): Promise<TrashEntry> {
  const now = options?.now ?? Date.now();
  const stored: StoredTrashItem<T> = { ...input, id: input.id ?? uuidv4(), deletedAt: now, expiresAt: now + TRASH_RETENTION_MS };
  await saveCollectionItem(StorageKey.TRASH, stored.id, stored);
  return metadata(stored);
}

/**
 * Deletes a thing so that it can come back: it is in the trash first, and then `takeAway` takes it out of its place.
 * Whoever brings it back meanwhile waits for that. Otherwise it would be found in its place and leave the trash, and
 * then it would be taken away for good.
 */
export function moveToTrash<T, Result>(input: PutInTrashInput<T>, takeAway: (entry: TrashEntry) => Promise<Result>): Promise<Result> {
  const id = input.id ?? uuidv4();
  return inTrashTurn(id, async () => takeAway(await putInTrash({ ...input, id })));
}

/** What a person can bring back, newest first. Members of an entry come back with it, so only the entry is listed. */
export async function listTrash({ kind, ownerId, ...options }: TrashOptions & { kind?: string; ownerId?: string } = {}): Promise<TrashEntry[]> {
  await clearExpiredTrash(options);
  const items = await readTrashItems(options);
  const ids = new Set(items.map(({ id }) => id));
  return items
    .filter(item => (!kind || item.kind === kind) && (!ownerId || item.ownerId === ownerId) && !(item.parentId && ids.has(item.parentId)))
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
export function deleteTrashItemForGood(id: string): Promise<boolean> {
  return inTrashTurn(id, async () => {
    const item = await loadTrashItem(id);
    if (!item) return false;
    await disposeWithMembers(item);
    return true;
  });
}

const KINDS_WITH_MEMBERS = new Set(['package', 'outside-agent']);
const MEMBER_RESTORE_ORDER: Record<string, number> = {
  model: 0,
  'mcp-server': 1,
  flow: 2,
  automation: 3,
};
const memberOrder = (kind: string): number => MEMBER_RESTORE_ORDER[kind] ?? 4;

/**
 * Everything that was deleted with an entry, for example the agents of a package, and then the entry itself. Members
 * were deleted a moment before it, so their time is over a moment earlier: they still count for as long as it does.
 */
export async function withTrashMembers<T>(item: StoredTrashItem<T>): Promise<StoredTrashItem<T>[]> {
  if (!KINDS_WITH_MEMBERS.has(item.kind)) return [item];
  const members = (await readTrashItems<T>({ now: 0 }))
    .filter(({ parentId }) => parentId === item.id)
    .sort((left, right) => memberOrder(left.kind) - memberOrder(right.kind) || right.deletedAt - left.deletedAt);
  return [...members, item];
}

const placeForThingOf = (trashId: string): PlaceFor => async (place, isInUse) => {
  const entry = await loadTrashItem(trashId);
  if (!entry) return { id: place, isThere: true };
  if (entry.comesBackAs) return { id: entry.comesBackAs, isThere: await isInUse(entry.comesBackAs) };
  await updateTrashItem({ ...entry, comesBackAs: place });
  return { id: place, isThere: false };
};

/**
 * Members whose ids are in use again, for example because their package was installed anew, come back beside the others
 * under new ids. All of these are known before the first member is back, so the members go on meaning each other.
 */
async function newIdsFor(item: StoredTrashItem, members: readonly StoredTrashItem[], isInUse: InUse): Promise<Record<string, string>> {
  if (item.newIds) return item.newIds;
  const newIds: Record<string, string> = {};
  for (const { id, kind, itemId } of members) if (await isInUse[kind]?.(itemId)) newIds[itemId] = id;
  await updateTrashItem({ ...item, newIds });
  return newIds;
}

function withIds<T>(payload: T, newIds: Record<string, string>): T {
  if (Object.keys(newIds).length === 0) return payload;
  return JSON.parse(JSON.stringify(payload), (_key, value: unknown) => typeof value === 'string' && Object.hasOwn(newIds, value) ? newIds[value] : value);
}

/**
 * Hands an entry and its members back to their owner, and lets go of each one that is back. When one fails, the
 * others still come back and the entry stays, so that restoring it again brings back the rest.
 */
export function restoreTrashItem<T>(
  id: string,
  restore: (payload: T, entry: TrashEntry, placeFor: PlaceFor) => Promise<void>,
  isInUse: InUse = {},
): Promise<TrashEntry | null> {
  return inTrashTurn(id, async () => {
    const item = await loadTrashItem<T>(id);
    if (!item) return null;
    const failures: unknown[] = [];
    const members = await withTrashMembers(item);
    const newIds = members.length > 1 ? await newIdsFor(item, members, isInUse) : {};
    for (const member of members) {
      if (member === item && failures.length > 0) break;
      try {
        await restore(withIds(member.payload, newIds), metadata(member), placeForThingOf(member.id));
        await deleteCollectionItem(StorageKey.TRASH, member.id);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) throw failures[0];
    return metadata(item);
  });
}
