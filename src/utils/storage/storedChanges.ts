import { createLogger } from '@/utils/logger';
import { getCurrentWorkspace } from '@/utils/workspace';

const log = createLogger('utils/storage/storedChanges');

/** Which file an item was read from: another time or size is another file. */
export interface FileMark { mtimeMs: number; size: number }

/**
 * Tells the rest of FLUJO that something saved is different now, so nobody has to read files
 * again and again to find out. The storage functions tell it after the file is written.
 */
export interface StoredChange {
  workspace: string;
  /** The folder of the collection, or the storage key of a single file. */
  collection: string;
  /** The item inside the collection; a single file has none. */
  id?: string;
  /** What is saved now; `undefined` when it was deleted. */
  value?: unknown;
  /** The file it is saved in; missing while the storage does not take it. */
  file?: FileMark;
}

type Listener = (change: StoredChange) => void;

// Next bundles this module more than once; all copies share one set of listeners.
const shared = globalThis as typeof globalThis & { __flujoStoredChangeListeners?: Set<Listener> };
const listeners = shared.__flujoStoredChangeListeners ??= new Set();

export function onStoredChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** A listener that fails never fails the save it hears about. */
export function tellStoredChange(collection: string, id?: string, value?: unknown, file?: FileMark): void {
  const change: StoredChange = { workspace: getCurrentWorkspace(), collection, id, value, file };
  for (const listener of listeners) {
    try {
      listener(change);
    } catch (error) {
      log.warn('Could not pass on that a saved item changed', { collection, id, error });
    }
  }
}
