import type { WaitingSaveKind } from '@/shared/types/waitingSave';
import { isStorageError, saveUntilStored } from '@/utils/durableSave';
import { createLogger } from '@/utils/logger';
import { deleteCollectionItem, listCollectionItems, loadCollectionItem, saveCollectionItem } from '@/utils/storage/backend';
import { collectionIndex, type CollectionIndex } from '@/utils/storage/collectionIndex';
import { tellStoredChange } from '@/utils/storage/storedChanges';
import { retryTransientFileOperation } from '@/utils/transientFileRetry';
import { workspaceCacheKey } from '@/utils/workspace';

const log = createLogger('utils/storage/heldRecords');

interface HeldRecord {
  id: string;
  value: unknown;
  stop: AbortController;
  stored: Promise<void>;
}

const host = globalThis as typeof globalThis & {
  __flujoHeldRecords?: Map<string, Map<string, HeldRecord>>;
  __flujoNewestRecordSaves?: Map<string, symbol>;
};
const collections = host.__flujoHeldRecords ??= new Map();
/** The newest save of a record while it is under way: an older one that ends after it has nothing to say any more. */
const newestSaves = host.__flujoNewestRecordSaves ??= new Map();

/**
 * A collection whose newest records count at once, also while the storage refuses them. A record that cannot be
 * stored is held in memory, read from there, shown as "not saved yet", and written as soon as the storage works
 * again. So nobody waits for a full disk: Stop, Pause and Delete work, and no state is lost while FLUJO runs.
 */
export class HeldCollection<T extends object> {
  constructor(private readonly collection: string, private readonly kind: WaitingSaveKind, private readonly idOf: (record: T) => string) {}

  private held(): Map<string, HeldRecord> {
    const key = workspaceCacheKey('held-records', this.collection);
    let held = collections.get(key);
    if (!held) collections.set(key, held = new Map());
    return held;
  }

  private saveKey(id: string): string {
    return workspaceCacheKey('newest-record-save', this.collection, id);
  }

  async load(id: string): Promise<T | null> {
    const held = this.held().get(id);
    if (held) return structuredClone(held.value) as T;
    return retryTransientFileOperation(() => loadCollectionItem<T | null>(this.collection, id, null), { label: `${this.kind}-read` });
  }

  async list(): Promise<T[]> {
    const stored = await listCollectionItems<T>(this.collection);
    const held = this.held();
    if (!held.size) return stored;
    return [
      ...stored.filter(record => !record || !held.has(this.idOf(record))),
      ...[...held.values()].map(record => structuredClone(record.value) as T),
    ];
  }

  /** A `collectionIndex` of the newest records, those the storage refuses included. */
  index<Entry>(describe: (record: T) => Entry | undefined): CollectionIndex<Entry> {
    const stored = collectionIndex<T, Entry>(this.collection, describe);
    const withHeld = (entries: ReadonlyMap<string, Entry>) => {
      const held = this.held();
      if (!held.size) return entries;
      const newest = new Map(entries);
      for (const { id, value } of held.values()) {
        const entry = describe(value as T);
        if (entry === undefined) newest.delete(id);
        else newest.set(id, entry);
      }
      return newest;
    };
    return {
      known: async () => withHeld(await stored.known()),
      checked: async () => withHeld(await stored.checked()),
    };
  }

  /** True when the record is stored, false when it is held until the storage takes it. */
  async save(id: string, value: T): Promise<boolean> {
    const held = this.held();
    const key = this.saveKey(id);
    const thisSave = Symbol(id);
    const isNewest = () => newestSaves.get(key) === thisSave;
    newestSaves.set(key, thisSave);
    try {
      if (!held.has(id)) {
        try {
          const stored = await retryTransientFileOperation(async () => {
            if (isNewest()) await saveCollectionItem(this.collection, id, value);
            return isNewest();
          }, { label: `${this.kind}-save` });
          return stored;
        } catch (error) {
          if (!isStorageError(error)) throw error;
          if (!isNewest()) return false;
          const record: HeldRecord = { id, value, stop: new AbortController(), stored: Promise.resolve() };
          held.set(id, record);
          record.stored = this.keepTrying(record, error);
        }
      }
      held.get(id)!.value = structuredClone(value);
      tellStoredChange(this.collection, id, value);
      return false;
    } finally {
      if (isNewest()) newestSaves.delete(key);
    }
  }

  /** Resolves once the storage has the newest state of the record. */
  async stored(id: string): Promise<void> {
    await this.held().get(id)?.stored;
  }

  async delete(id: string): Promise<void> {
    newestSaves.delete(this.saveKey(id));
    const held = this.held();
    held.get(id)?.stop.abort();
    held.delete(id);
    await retryTransientFileOperation(() => deleteCollectionItem(this.collection, id), { label: `${this.kind}-delete` });
  }

  private async keepTrying(record: HeldRecord, afterFailure: unknown): Promise<void> {
    const held = this.held();
    try {
      await saveUntilStored(async () => {
        let written: unknown;
        do {
          if (held.get(record.id) !== record) return;
          written = record.value;
          await saveCollectionItem(this.collection, record.id, written);
        } while (record.value !== written);
        if (held.get(record.id) === record) held.delete(record.id);
      }, { kind: this.kind, id: record.id, signal: record.stop.signal, afterFailure });
    } catch (error) {
      if (record.stop.signal.aborted) return;
      log.error('A record that waited for the storage could not be stored', { kind: this.kind, id: record.id, error });
      if (held.get(record.id) === record) held.delete(record.id);
    }
  }
}
