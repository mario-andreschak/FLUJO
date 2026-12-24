import { workspaceCacheKey } from '@/utils/workspace';
import { registerWorkspaceCache } from '@/utils/workspaceCaches';
import type { StorageKey } from '@/shared/types/storage';
import { loadItem, readCollectionItems } from './backend';
import { onStoredChange } from './storedChanges';

type Describe = (item: unknown, id: string) => unknown;

interface IndexState {
  entries: Map<string, unknown>;
  /** Items that could not be read when the index was built; the next caller tries them again. */
  unread: Set<string>;
  /** Items saved or deleted while the index was being built. */
  changed: Set<string>;
  built?: Promise<void>;
}

interface SharedIndexes {
  describe: Map<string, Describe>;
  states: Map<string, IndexState>;
  items: Map<string, Promise<unknown>>;
}

const shared = globalThis as typeof globalThis & { __flujoCollectionIndexes?: SharedIndexes };

function stateKey(collection: string): string {
  return workspaceCacheKey('collection-index', collection);
}

function indexes(): SharedIndexes {
  if (shared.__flujoCollectionIndexes) return shared.__flujoCollectionIndexes;
  const created: SharedIndexes = { describe: new Map(), states: new Map(), items: new Map() };
  shared.__flujoCollectionIndexes = created;
  registerWorkspaceCache(created.states);
  registerWorkspaceCache(created.items);
  onStoredChange(({ collection, id, value }) => {
    if (id === undefined && created.items.has(stateKey(collection))) created.items.set(stateKey(collection), Promise.resolve(value));
    const describe = created.describe.get(collection);
    const state = describe && created.states.get(stateKey(collection));
    if (!state || id === undefined) return;
    state.changed.add(id);
    state.unread.delete(id);
    set(state, id, value === undefined ? undefined : describe(value, id));
  });
  return created;
}

function set(state: IndexState, id: string, entry: unknown): void {
  if (entry === undefined) state.entries.delete(id);
  else state.entries.set(id, entry);
}

async function read(collection: string, state: IndexState, describe: Describe, ids?: string[]): Promise<void> {
  state.changed.clear();
  for await (const { id, item, error } of readCollectionItems(collection, ids)) {
    if (state.changed.has(id)) continue;
    if (error && !(error instanceof SyntaxError)) state.unread.add(id);
    else {
      state.unread.delete(id);
      set(state, id, item === undefined ? undefined : describe(item, id));
    }
  }
}

/**
 * A small list of what one collection holds, kept in memory for each workspace: it reads every
 * item once, then follows each save and delete. So a job that runs every minute, or a page that
 * wants the items of one chat, never opens the items that do not concern it.
 *
 * `describe` keeps what the callers ask for; `undefined` leaves an item out.
 */
export function collectionIndex<T, E>(
  collection: string,
  describe: (item: T, id: string) => E | undefined,
): () => Promise<ReadonlyMap<string, E>> {
  indexes().describe.set(collection, describe as Describe);
  return async () => {
    const { states } = indexes();
    const key = stateKey(collection);
    let state = states.get(key);
    if (!state) {
      state = { entries: new Map(), unread: new Set(), changed: new Set() };
      states.set(key, state);
    }
    const current = state;
    if (!current.built || current.unread.size > 0) {
      const again = current.built ? [...current.unread] : undefined;
      const before = current.built;
      current.built = (before ?? Promise.resolve())
        .then(() => read(collection, current, describe as Describe, again))
        .catch((error) => {
          if (states.get(key) === current) states.delete(key);
          throw error;
        });
    }
    await current.built;
    return current.entries as ReadonlyMap<string, E>;
  };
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
