import path from 'node:path';
import { createLogger } from '@/utils/logger';
import { getWorkspaceDbDir, workspaceCacheKey } from '@/utils/workspace';
import { registerWorkspaceCache } from '@/utils/workspaceCaches';
import type { StorageKey } from '@/shared/types/storage';
import applicationPackage from '../../../package.json';
import { loadItem, readCollectionItems } from './backend';
import { FolderIndex, type ChangedFile } from './folderIndex';
import { onStoredChange, tellStoredChange } from './storedChanges';

const log = createLogger('utils/storage/collectionIndex');

type Describe = (item: unknown, id: string) => unknown;

interface IndexOptions {
  /** What an earlier FLUJO noted answers `known` after an update until its files were read again. */
  outlivesUpdate?: boolean;
}

interface Described extends IndexOptions { describe: Describe }

interface IndexState {
  index: FolderIndex<unknown>;
  /** Items saved or deleted while files are read. */
  changed: Set<string>;
  /** Items that could not be read; the next caller tries them again. */
  unread: ChangedFile[];
  isCompared: boolean;
  checking?: Promise<void>;
}

interface SharedIndexes {
  described: Map<string, Described>;
  states: Map<string, IndexState>;
  items: Map<string, Promise<unknown>>;
}

const shared = globalThis as typeof globalThis & { __flujoCollectionIndexes?: SharedIndexes };

function stateKey(collection: string): string {
  return workspaceCacheKey('collection-index', getWorkspaceDbDir(), collection);
}

function indexes(): SharedIndexes {
  if (shared.__flujoCollectionIndexes) return shared.__flujoCollectionIndexes;
  const created: SharedIndexes = { described: new Map(), states: new Map(), items: new Map() };
  shared.__flujoCollectionIndexes = created;
  registerWorkspaceCache(created.states);
  registerWorkspaceCache(created.items);
  onStoredChange(({ collection, id, value, file }) => {
    if (id === undefined && created.items.has(stateKey(collection))) created.items.set(stateKey(collection), Promise.resolve(value));
    const described = created.described.get(collection);
    const state = described && created.states.get(stateKey(collection));
    if (!state || id === undefined) return;
    state.changed.add(id);
    state.unread = state.unread.filter((item) => item.id !== id);
    state.index.set(id, value === undefined ? undefined : described.describe(value, id), file);
  });
  return created;
}

async function read(collection: string, state: IndexState, describe: Describe, files: readonly ChangedFile[]): Promise<void> {
  const { index, changed } = state;
  const isNews = await index.load();
  const marks = new Map(files.map(({ id, file }) => [id, file]));
  changed.clear();
  for await (const { id, item, error } of readCollectionItems(collection, [...marks.keys()])) {
    if (changed.has(id)) continue;
    const file = marks.get(id);
    if (error && !(error instanceof SyntaxError)) {
      state.unread.push({ id, file });
      continue;
    }
    const entry = item === undefined ? undefined : describe(item, id);
    const isOfEarlierFlujo = index.entries.has(id) && !index.files.has(id);
    if (isNews && !(isOfEarlierFlujo && JSON.stringify(entry) === JSON.stringify(index.entries.get(id)))) tellStoredChange(collection, id, item);
    index.set(id, entry, file);
  }
}

function stateOf(collection: string, { describe, outlivesUpdate }: Described): IndexState {
  const { states } = indexes();
  const key = stateKey(collection);
  let state = states.get(key);
  if (!state) {
    const created: IndexState = {
      changed: new Set(), unread: [], isCompared: false,
      index: new FolderIndex({
        indexFile: path.join(getWorkspaceDbDir(), 'indexes', `${collection}.json`),
        folder: path.join(getWorkspaceDbDir(), collection),
        version: `${applicationPackage.version} ${describe}`,
        read: (files) => read(collection, created, describe, files),
        remove: (id) => tellStoredChange(collection, id),
        ...(outlivesUpdate ? { take: (id, entry, file) => {
          const { index } = created;
          if (!index.entries.has(id) && !index.files.has(id)) index.put(id, entry, file);
        } } : {}),
      }),
    };
    states.set(key, state = created);
  }
  return state;
}

function check(collection: string, state: IndexState, describe: Describe): Promise<void> {
  return state.checking ??= (async () => {
    if (state.isCompared) {
      if (state.unread.length > 0) await read(collection, state, describe, state.unread.splice(0));
      return;
    }
    await state.index.compare();
    state.isCompared = true;
  })().finally(() => { state.checking = undefined; });
}

export interface CollectionIndex<Entry> {
  /** What is known now, for a page that shows it. When a file changed without FLUJO, a stored change is told soon after. */
  known(): Promise<ReadonlyMap<string, Entry>>;
  /** The same once every file was looked at since the start, for whoever acts on it. */
  checked(): Promise<ReadonlyMap<string, Entry>>;
}

/**
 * A small list of what one collection holds, for each workspace: it is saved in `db/indexes`, follows each save and
 * delete, and is compared with the files in the background after a start. So a job that runs every minute, or a page
 * that wants the items of one chat, never opens the items that do not concern it.
 *
 * `describe` keeps what the callers ask for, as plain JSON; `undefined` leaves an item out.
 */
export function collectionIndex<Item, Entry>(
  collection: string,
  describe: (item: Item, id: string) => Entry | undefined,
  options?: IndexOptions,
): CollectionIndex<Entry> {
  const described = { ...options, describe: describe as Describe };
  indexes().described.set(collection, described);
  const open = async (waits: boolean) => {
    const state = stateOf(collection, described);
    const checking = check(collection, state, described.describe);
    if (waits || !await state.index.load()) await checking;
    else checking.catch((error) => log.warn('Could not compare an index with its files; the next caller tries again.', { collection, error }));
    return state.index.entries as ReadonlyMap<string, Entry>;
  };
  return { known: () => open(false), checked: () => open(true) };
}

/**
 * Opens the indexes of the current workspace after a start, so the first page or job that needs one finds it ready. One
 * after the other: together they would ask for so many files that a page waits behind them. A page that needs one starts it.
 */
export async function openCollectionIndexes(): Promise<void> {
  for (const [collection, described] of indexes().described) {
    try {
      await check(collection, stateOf(collection, described), described.describe);
    } catch (error) {
      log.warn('Could not open an index yet; its first user tries again.', { collection, error });
    }
  }
}

/** What a single saved file holds: read once, then followed with each save. Callers must not change it. */
export async function rememberedItem<T>(key: StorageKey, defaultValue: T): Promise<T> {
  const { items } = indexes();
  const itemKey = stateKey(key);
  let held = items.get(itemKey);
  if (!held) {
    const read = loadItem(key, defaultValue);
    held = read;
    items.set(itemKey, read);
    read.catch(() => { if (items.get(itemKey) === read) items.delete(itemKey); });
  }
  await held;
  return (await items.get(itemKey) ?? defaultValue) as T;
}
