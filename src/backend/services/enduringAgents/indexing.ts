import { promises as fs } from 'fs';
import path from 'path';
import groupBy from 'lodash/groupBy';

import {
  ENDURING_AGENT_SCHEMA_VERSION,
  type MemoryItem,
  type PersonaActivity,
  type PersonaActivityOutcome,
  type PersonaLease,
  type PersonaMailboxItem,
  type PersonaWorkItem,
} from '@/shared/types/enduringAgent';
import { createLogger } from '@/utils/logger';
import {
  assertSafeCollectionId,
  deletePersonaCollectionShard,
  deleteShardedCollectionItem,
  findPersonaOfItem,
  listShardedCollectionItems,
  loadShardedCollectionItem,
  runInWriteChain,
  saveShardedCollectionItem,
  writeFileAtomic,
} from '@/utils/storage/backend';
import { shortTurn } from '@/utils/shortTurn';
import { FILES_AT_ONCE_WHEN_SOMEBODY_WAITS, inParallel, markOf } from '@/utils/storage/folderIndex';
import { deletePersonaCopies } from '@/utils/storage/personaCopies';
import { retryTransientFileOperation } from '@/utils/transientFileRetry';
import { noteFileChanged, noteFileOfAnswer } from '@/utils/unchangedAnswer';
import { getWorkspaceDbDir, workspaceCacheKey } from '@/utils/workspace';
import { registerWorkspaceCache } from '@/utils/workspaceCaches';

import { ENDURING_AGENT_COLLECTIONS } from './collections';
import { advancePersonaRecordCache, invalidatePersonaRecordCache } from './personaRecordCache';
import { legacyActivityOutcome, PERSONA_RECORD_INDEX_SCHEMA_VERSION } from './recordMigrations';

const log = createLogger('backend/services/enduringAgents/indexing');

const MEMORY_STATUSES = new Set(['candidate', 'active', 'superseded', 'forgotten']);
const MAILBOX_STATUSES = new Set(['queued', 'claimed', 'coalesced', 'completed', 'rejected']);

export interface BasePersonaIndexEntry {
  id: string;
  personaId: string;
  updatedAt: number;
  status?: string;
  kind?: string;
}
export interface MemoryItemIndexEntry extends BasePersonaIndexEntry {
  scope?: string;
  trust?: string;
  validFrom?: number | null;
  validUntil?: number | null;
  importance?: number;
  confidence?: number;
  backfillMergedInto?: string;
}
export interface PersonaMailboxItemIndexEntry extends BasePersonaIndexEntry {
  priority?: string;
  notBefore?: number | null;
}
/** What a page shows of an Activity, so nobody opens all of them to list a few. */
export type PersonaActivityIndexEntry = Pick<
  PersonaActivity, 'id' | 'personaId' | 'kind' | 'status' | 'conversationId' | 'meetingId' | 'createdAt' | 'updatedAt' | 'startedAt' | 'completedAt'
> & {
  source: Pick<PersonaActivity['source'], 'kind' | 'sourceId'>;
  outcome?: Pick<PersonaActivityOutcome, 'resolution' | 'blockerKind'>;
};
export type PersonaLeaseIndexEntry = BasePersonaIndexEntry;
export interface PersonaWorkItemIndexEntry extends BasePersonaIndexEntry {
  priority?: string;
  deadline?: number | null;
}
export type IndexEntry = MemoryItemIndexEntry | PersonaMailboxItemIndexEntry
  | PersonaActivityIndexEntry | PersonaLeaseIndexEntry | PersonaWorkItemIndexEntry;

export type IndexedCollection = typeof ENDURING_AGENT_COLLECTIONS.memoryItems
  | typeof ENDURING_AGENT_COLLECTIONS.mailboxItems
  | typeof ENDURING_AGENT_COLLECTIONS.activities
  | typeof ENDURING_AGENT_COLLECTIONS.workItems
  | typeof ENDURING_AGENT_COLLECTIONS.leaseHistory;

export interface PersonaRecordIndex<T extends IndexEntry = IndexEntry> {
  recordKind: 'PersonaRecordIndex';
  schemaVersion: typeof PERSONA_RECORD_INDEX_SCHEMA_VERSION;
  collection: IndexedCollection;
  revision: number;
  sourceRevision: number;
  sourceCount: number;
  generatedAt: number;
  entries: T[];
}

interface CollectionGeneration {
  schemaVersion: 1;
  collection: IndexedCollection;
  revision: number;
  sourceCount: number;
  dirty: boolean;
}

export type IndexedRecord = MemoryItem | PersonaMailboxItem | PersonaActivity | PersonaWorkItem
  | PersonaLease;
type Config<T extends IndexEntry = IndexEntry> = {
  collection: IndexedCollection;
  /** Of a record, and of an entry that was saved before. */
  buildEntry: (value: unknown) => T | null;
  /** Whether an entry of a version up to 3.51 says too little, so its record is read. */
  saysTooLittle?: (entry: IndexEntry) => boolean;
  validStatuses?: ReadonlySet<string>;
};

interface CachedPersonaRecordIndex {
  revision: number;
  sourceCount: number;
  mtimeMs: number;
  sizeBytes: number;
  index: PersonaRecordIndex<IndexEntry>;
}

declare global {
  var __flujo_persona_record_index_cache: Map<string, CachedPersonaRecordIndex> | undefined;
  var __flujo_persona_index_splits: Map<string, Promise<void>> | undefined;
}

const splits = global.__flujo_persona_index_splits ??= new Map();
registerWorkspaceCache(splits);

function recordIndexCache(): Map<string, CachedPersonaRecordIndex> {
  global.__flujo_persona_record_index_cache ??= new Map();
  return global.__flujo_persona_record_index_cache;
}

function indexKey(config: Config, personaId: string): string {
  return workspaceCacheKey('persona-record-index', config.collection, personaId);
}

function objectEntry(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}
function common(value: unknown): BasePersonaIndexEntry | null {
  const item = objectEntry(value);
  if (!item || typeof item.id !== 'string' || item.id.length === 0
    || typeof item.personaId !== 'string' || item.personaId.length === 0
    || typeof item.updatedAt !== 'number' || !Number.isSafeInteger(item.updatedAt)
    || item.updatedAt < 0) return null;
  return {
    id: item.id,
    personaId: item.personaId,
    updatedAt: item.updatedAt,
    ...(typeof item.status === 'string' ? { status: item.status } : {}),
    ...(typeof item.kind === 'string' ? { kind: item.kind } : {}),
  };
}
function memoryEntry(value: unknown): MemoryItemIndexEntry | null {
  const base = common(value); const item = objectEntry(value);
  if (!base || !item || !base.status || !MEMORY_STATUSES.has(base.status)) return null;
  return {
    ...base,
    ...(typeof item.scope === 'string' ? { scope: item.scope } : {}),
    ...(typeof item.trust === 'string' ? { trust: item.trust } : {}),
    ...(typeof item.validFrom === 'number' || item.validFrom === null ? { validFrom: item.validFrom } : {}),
    ...(typeof item.validUntil === 'number' || item.validUntil === null ? { validUntil: item.validUntil } : {}),
    ...(typeof item.importance === 'number' ? { importance: item.importance } : {}),
    ...(typeof item.confidence === 'number' ? { confidence: item.confidence } : {}),
    ...(typeof item.backfillMergedInto === 'string' ? { backfillMergedInto: item.backfillMergedInto } : {}),
  };
}
function mailboxEntry(value: unknown): PersonaMailboxItemIndexEntry | null {
  const base = common(value); const item = objectEntry(value);
  if (!base || !item || !base.status || !MAILBOX_STATUSES.has(base.status)) return null;
  return {
    ...base,
    ...(typeof item.priority === 'string' ? { priority: item.priority } : {}),
    ...(typeof item.notBefore === 'number' || item.notBefore === null ? { notBefore: item.notBefore } : {}),
  };
}
function activityEntry(value: unknown): PersonaActivityIndexEntry | null {
  const base = common(value);
  const activity = value as PersonaActivity;
  if (!base?.kind || !base.status || typeof activity.createdAt !== 'number' || typeof activity.source?.kind !== 'string') return null;
  const { id, personaId, kind, status, source, conversationId, meetingId, createdAt, updatedAt, startedAt, completedAt } = activity;
  const outcome = activity.outcome ?? (activity.schemaVersion === ENDURING_AGENT_SCHEMA_VERSION ? legacyActivityOutcome(activity) : undefined);
  return {
    id, personaId, kind, status, conversationId, meetingId, createdAt, updatedAt, startedAt, completedAt,
    source: { kind: source.kind, sourceId: source.sourceId },
    ...(outcome ? { outcome: { resolution: outcome.resolution, blockerKind: outcome.blockerKind } } : {}),
  };
}
function leaseEntry(value: unknown): PersonaLeaseIndexEntry | null {
  const item = objectEntry(value);
  const updatedAt = typeof item?.renewedAt === 'number'
    ? item.renewedAt
    : item?.updatedAt;
  if (!item || typeof item.id !== 'string' || item.id.length === 0
    || typeof item.personaId !== 'string' || item.personaId.length === 0
    || typeof updatedAt !== 'number' || !Number.isSafeInteger(updatedAt)
    || updatedAt < 0) return null;
  return {
    id: item.id,
    personaId: item.personaId,
    updatedAt,
    ...(typeof item.status === 'string' ? { status: item.status } : {}),
  };
}
function workItemEntry(value: unknown): PersonaWorkItemIndexEntry | null {
  const base = common(value); const item = objectEntry(value);
  if (!base || !item) return null;
  return {
    ...base,
    ...(typeof item.priority === 'string' ? { priority: item.priority } : {}),
    ...(typeof item.deadline === 'number' || item.deadline === null ? { deadline: item.deadline } : {}),
  };
}

const CONFIGS: Record<IndexedCollection, Config> = {
  [ENDURING_AGENT_COLLECTIONS.memoryItems]: {
    collection: ENDURING_AGENT_COLLECTIONS.memoryItems,
    buildEntry: memoryEntry,
    saysTooLittle: ({ status }) => status === 'forgotten',
    validStatuses: MEMORY_STATUSES,
  },
  [ENDURING_AGENT_COLLECTIONS.mailboxItems]: {
    collection: ENDURING_AGENT_COLLECTIONS.mailboxItems,
    buildEntry: mailboxEntry,
    validStatuses: MAILBOX_STATUSES,
  },
  [ENDURING_AGENT_COLLECTIONS.activities]: {
    collection: ENDURING_AGENT_COLLECTIONS.activities,
    buildEntry: activityEntry,
  },
  [ENDURING_AGENT_COLLECTIONS.workItems]: {
    collection: ENDURING_AGENT_COLLECTIONS.workItems,
    buildEntry: workItemEntry,
  },
  [ENDURING_AGENT_COLLECTIONS.leaseHistory]: {
    collection: ENDURING_AGENT_COLLECTIONS.leaseHistory,
    buildEntry: leaseEntry,
  },
};

function indexFolder(config: Config): string {
  return path.join(getWorkspaceDbDir(), 'indexes', config.collection);
}
function indexPath(config: Config, personaId: string): string {
  assertSafeCollectionId(personaId);
  return path.join(indexFolder(config), `${personaId}.json`);
}
function generationPath(config: Config, personaId: string): string {
  assertSafeCollectionId(personaId);
  return path.join(indexFolder(config), `${personaId}.generation.json`);
}
function removeFile(file: string): Promise<void> {
  return retryTransientFileOperation(() => fs.rm(file, { recursive: true, force: true }), { label: 'persona-index-remove' }).finally(() => noteFileChanged(file));
}
function chainKey(config: Config, personaId: string): string {
  return `persona-index/${config.collection}/${personaId}`;
}
function deterministicGeneratedAt(entries: readonly IndexEntry[]): number {
  return entries.reduce((latest, entry) => Math.max(latest, entry.updatedAt), 0);
}
function sortedEntries<T extends IndexEntry>(entries: readonly T[]): T[] {
  return [...entries].sort((left, right) => left.id.localeCompare(right.id));
}

/** Every use of an index starts here, so none is used before `splitSharedIndex` is through. */
async function loadGeneration(config: Config, personaId: string): Promise<CollectionGeneration | null> {
  await sharedIndexSplit(config);
  noteFileOfAnswer(generationPath(config, personaId));
  try {
    const value = JSON.parse(await fs.readFile(generationPath(config, personaId), 'utf8')) as unknown;
    const data = objectEntry(value);
    if (!data) return null;
    const { schemaVersion, collection, revision, sourceCount, dirty } = data;
    if (schemaVersion !== 1 || collection !== config.collection
      || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0
      || typeof sourceCount !== 'number' || !Number.isSafeInteger(sourceCount) || sourceCount < 0
      || typeof dirty !== 'boolean') return null;
    return { schemaVersion, collection: config.collection, revision, sourceCount, dirty };
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      log.warn(`Could not load ${config.collection} index generation; rebuilding.`, error);
    }
    return null;
  }
}

async function validateIndex<T extends IndexEntry>(
  config: Config<T>,
  personaId: string,
  value: unknown,
  generation: CollectionGeneration,
): Promise<PersonaRecordIndex<T> | null> {
  const data = objectEntry(value);
  if (!data || data.recordKind !== 'PersonaRecordIndex'
    || data.schemaVersion !== PERSONA_RECORD_INDEX_SCHEMA_VERSION
    || data.collection !== config.collection
    || !Number.isSafeInteger(data.revision) || (data.revision as number) < 0
    || data.sourceRevision !== data.revision
    || data.sourceRevision !== generation.revision
    || !Number.isSafeInteger(data.sourceCount) || (data.sourceCount as number) < 0
    || data.sourceCount !== generation.sourceCount
    || !Number.isSafeInteger(data.generatedAt) || (data.generatedAt as number) < 0
    || !Array.isArray(data.entries)) return null;

  const entries: T[] = [];
  const ids = new Set<string>();
  for (const valueEntry of data.entries) {
    await shortTurn();
    const entry = config.buildEntry(valueEntry);
    if (!entry || entry.personaId !== personaId || ids.has(entry.id)
      || entry.id.localeCompare(entries.at(-1)?.id ?? '') < 0
      || (config.validStatuses && (!entry.status || !config.validStatuses.has(entry.status)))) {
      return null;
    }
    ids.add(entry.id);
    entries.push(entry);
  }
  if (data.sourceCount !== entries.length
    || data.generatedAt !== deterministicGeneratedAt(entries)) return null;
  return {
    recordKind: 'PersonaRecordIndex',
    schemaVersion: PERSONA_RECORD_INDEX_SCHEMA_VERSION,
    collection: config.collection,
    revision: data.revision as number,
    sourceRevision: data.sourceRevision as number,
    sourceCount: data.sourceCount as number,
    generatedAt: data.generatedAt as number,
    entries,
  };
}

async function loadIndex<T extends IndexEntry>(
  config: Config<T>,
  personaId: string,
  generation: CollectionGeneration | null,
): Promise<PersonaRecordIndex<T> | null> {
  if (!generation || generation.dirty) return null;
  try {
    const text = await fs.readFile(indexPath(config, personaId), 'utf8');
    await shortTurn();
    return await validateIndex(config, personaId, JSON.parse(text), generation);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      log.warn(`Could not load ${config.collection} index; rebuilding.`, error);
    }
    return null;
  }
}

async function indexFingerprint(
  config: Config,
  personaId: string,
): Promise<{ mtimeMs: number; sizeBytes: number } | null> {
  noteFileOfAnswer(indexPath(config, personaId));
  try {
    const stats = await fs.stat(indexPath(config, personaId));
    return { mtimeMs: stats.mtimeMs, sizeBytes: stats.size };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function rememberIndex<T extends IndexEntry>(
  config: Config<T>,
  personaId: string,
  index: PersonaRecordIndex<T>,
): Promise<void> {
  const fingerprint = await indexFingerprint(config, personaId);
  if (!fingerprint) {
    recordIndexCache().delete(indexKey(config, personaId));
    return;
  }
  recordIndexCache().set(indexKey(config, personaId), {
    revision: index.revision,
    sourceCount: index.sourceCount,
    ...fingerprint,
    index: index as PersonaRecordIndex<IndexEntry>,
  });
}

async function loadCurrentIndex<T extends IndexEntry>(
  config: Config<T>,
  personaId: string,
  generation: CollectionGeneration | null,
): Promise<PersonaRecordIndex<T> | null> {
  if (!generation || generation.dirty) return null;
  const fingerprint = await indexFingerprint(config, personaId);
  const cached = recordIndexCache().get(indexKey(config, personaId));
  if (
    fingerprint
    && cached
    && cached.revision === generation.revision
    && cached.sourceCount === generation.sourceCount
    && cached.mtimeMs === fingerprint.mtimeMs
    && cached.sizeBytes === fingerprint.sizeBytes
  ) {
    return cached.index as PersonaRecordIndex<T>;
  }
  const loaded = await loadIndex(config, personaId, generation);
  if (loaded) await rememberIndex(config, personaId, loaded);
  return loaded;
}
async function writeGeneration(config: Config, personaId: string, generation: CollectionGeneration): Promise<void> {
  await writeFileAtomic(generationPath(config, personaId), JSON.stringify(generation));
}
function indexOf<T extends IndexEntry>(config: Config<T>, revision: number, entries: readonly T[]): PersonaRecordIndex<T> {
  return {
    recordKind: 'PersonaRecordIndex',
    schemaVersion: PERSONA_RECORD_INDEX_SCHEMA_VERSION,
    collection: config.collection,
    revision,
    sourceRevision: revision,
    sourceCount: entries.length,
    generatedAt: deterministicGeneratedAt(entries),
    entries: sortedEntries(entries),
  };
}
async function commitIndex<T extends IndexEntry>(
  config: Config<T>,
  personaId: string,
  index: PersonaRecordIndex<T>,
): Promise<void> {
  await writeFileAtomic(indexPath(config, personaId), JSON.stringify(index));
  await writeGeneration(config, personaId, {
    schemaVersion: 1,
    collection: config.collection,
    revision: index.revision,
    sourceCount: index.sourceCount,
    dirty: false,
  });
  await rememberIndex(config, personaId, index);
}
async function takeSharedIndexApart(config: Config, files: readonly string[]): Promise<void> {
  const [index, generation] = await Promise.all(files.map(async file => JSON.parse(await fs.readFile(file, 'utf8')))) as
    [PersonaRecordIndex, CollectionGeneration];
  const values: unknown[] = [...index.entries];
  await inParallel([...index.entries.entries()], async ([at, entry]) => {
    if (config.saysTooLittle?.(entry)) values[at] = await loadShardedCollectionItem<unknown>(config.collection, entry.personaId, entry.id, null);
  }, FILES_AT_ONCE_WHEN_SOMEBODY_WAITS);
  const entries = values.map(config.buildEntry).filter(entry => entry !== null);
  if (generation.dirty || index.revision !== generation.revision || entries.length !== generation.sourceCount) return;
  for (const [personaId, own] of Object.entries(groupBy(entries, 'personaId'))) {
    await commitIndex(config, personaId, indexOf(config, index.revision, own));
  }
}

/**
 * Up to 3.51 one index held the records of all Personas. The first start of a newer version takes it apart and
 * reads only the records of entries that say too little. The entries of Activities all do: their indexes are made again from the
 * records, once. When there are indexes here as well, somebody went back to such a version in between. They do not know what it
 * changed, so they go and are made again from the records.
 */
async function splitSharedIndex(config: Config): Promise<void> {
  const files = ['index', 'generation'].map(part => path.join(getWorkspaceDbDir(), `${config.collection}.${part}.json`));
  if ((await Promise.all(files.map(markOf))).every(file => !file)) return;
  if (await markOf(indexFolder(config))) await removeFile(indexFolder(config));
  else {
    await takeSharedIndexApart(config, files)
      .catch(error => log.warn(`The ${config.collection} indexes are made again from the records.`, error));
  }
  await Promise.all(files.map(removeFile))
    .catch(error => log.warn(`The old ${config.collection} index could not be removed; the next start does it.`, error));
}

function sharedIndexSplit(config: Config): Promise<void> {
  const key = workspaceCacheKey('persona-index-split', config.collection);
  let split = splits.get(key);
  if (!split) {
    split = splitSharedIndex(config);
    splits.set(key, split);
    split.catch(() => splits.delete(key));
  }
  return split;
}

export async function splitSharedIndexes(): Promise<void> {
  await Promise.all(Object.values(CONFIGS).map(config => sharedIndexSplit(config)
    .catch(error => log.warn(`The old ${config.collection} index is not taken apart yet; its first user tries again.`, error))));
}

async function buildIndex<T extends IndexEntry>(
  config: Config<T>,
  personaId: string,
  revision: number,
): Promise<PersonaRecordIndex<T>> {
  const values = await listShardedCollectionItems<unknown>(config.collection, personaId);
  return indexOf(config, revision, values.map(config.buildEntry).filter((entry): entry is T => entry !== null));
}
async function getIndex<T extends IndexEntry>(config: Config<T>, personaId: string): Promise<PersonaRecordIndex<T>> {
  const generation = await loadGeneration(config, personaId);
  const loaded = await loadCurrentIndex(config, personaId, generation);
  if (loaded) return loaded;
  return runInWriteChain(chainKey(config, personaId), async () => {
    const currentGeneration = await loadGeneration(config, personaId);
    const current = await loadCurrentIndex(config, personaId, currentGeneration);
    if (current) return current;
    const revision = Math.max(1, currentGeneration?.revision ?? 0);
    const rebuilt = await buildIndex(config, personaId, revision);
    // Asking about somebody who has nothing leaves nothing behind.
    if (!currentGeneration && rebuilt.sourceCount === 0) return rebuilt;
    await commitIndex(config, personaId, rebuilt)
      .catch(error => log.warn(`Could not save the ${config.collection} index; the next look makes it again.`, error));
    return rebuilt;
  });
}

export const getMemoryIndex = (personaId: string): Promise<PersonaRecordIndex<MemoryItemIndexEntry>> =>
  getIndex(CONFIGS[ENDURING_AGENT_COLLECTIONS.memoryItems] as Config<MemoryItemIndexEntry>, personaId);
export const getMailboxIndex = (personaId: string): Promise<PersonaRecordIndex<PersonaMailboxItemIndexEntry>> =>
  getIndex(CONFIGS[ENDURING_AGENT_COLLECTIONS.mailboxItems] as Config<PersonaMailboxItemIndexEntry>, personaId);
export const getActivityIndex = (personaId: string): Promise<PersonaRecordIndex<PersonaActivityIndexEntry>> =>
  getIndex(CONFIGS[ENDURING_AGENT_COLLECTIONS.activities] as Config<PersonaActivityIndexEntry>, personaId);
export const getWorkItemIndex = (personaId: string): Promise<PersonaRecordIndex<PersonaWorkItemIndexEntry>> =>
  getIndex(CONFIGS[ENDURING_AGENT_COLLECTIONS.workItems] as Config<PersonaWorkItemIndexEntry>, personaId);
export const getLeaseHistoryIndex = (personaId: string): Promise<PersonaRecordIndex<PersonaLeaseIndexEntry>> =>
  getIndex(CONFIGS[ENDURING_AGENT_COLLECTIONS.leaseHistory] as Config<PersonaLeaseIndexEntry>, personaId);

/** An id is given once: what another Persona has under it must neither be hidden nor be deleted. */
async function assertNotOfAnotherPersona(config: Config, personaId: string, ids: Iterable<string>, own: readonly IndexEntry[]): Promise<void> {
  const known = new Set(own.map(entry => entry.id));
  for (const id of ids) {
    if (known.has(id)) continue;
    const owner = await findPersonaOfItem(config.collection, id);
    if (owner !== null && owner !== personaId) {
      throw new Error(`Indexed ${config.collection} record ${JSON.stringify(id)} belongs to another Persona.`);
    }
  }
}

async function mutateIndex<T extends IndexEntry>(
  config: Config<T>,
  personaId: string,
  ids: Iterable<string>,
  mutateRecord: () => Promise<void>,
  mutateEntries: (entries: T[]) => T[],
  onCommitted?: (previousRevision: number, revision: number) => void,
): Promise<void> {
  await runInWriteChain(chainKey(config, personaId), async () => {
    const generation = await loadGeneration(config, personaId);
    const baselineRevision = generation?.revision ?? 0;
    const current = await loadCurrentIndex(config, personaId, generation)
      ?? await buildIndex(config, personaId, baselineRevision);
    await assertNotOfAnotherPersona(config, personaId, ids, current.entries);
    const revision = Math.max(1, baselineRevision + 1);
    const next = indexOf(config, revision, mutateEntries(current.entries));
    await writeGeneration(config, personaId, {
      schemaVersion: 1,
      collection: config.collection,
      revision,
      sourceCount: current.sourceCount,
      dirty: true,
    });
    await mutateRecord();
    await commitIndex(config, personaId, next);
    onCommitted?.(baselineRevision, revision);
  });
}

export function saveIndexedCollectionItem(
  collection: IndexedCollection,
  record: IndexedRecord,
): Promise<void> {
  return saveIndexedCollectionItems(collection, record.personaId, [record]);
}

/** Save several records of one Persona with a single rewrite of the index. */
export async function saveIndexedCollectionItems(
  collection: IndexedCollection,
  personaId: string,
  records: readonly IndexedRecord[],
): Promise<void> {
  const config = CONFIGS[collection];
  const saved = new Map(records.map(record => {
    const entry = config.buildEntry(record);
    if (!entry) throw new Error(`Cannot index ${collection} record.`);
    return [entry.id, entry] as const;
  }));
  try {
    await mutateIndex(
      config,
      personaId,
      saved.keys(),
      async () => {
        for (const record of records) {
          await saveShardedCollectionItem(collection, personaId, record.id, record);
        }
      },
      entries => [...entries.filter(entry => !saved.has(entry.id)), ...saved.values()],
      (previousRevision, revision) => advancePersonaRecordCache(
        collection, personaId, [...saved.keys()], previousRevision, revision,
      ),
    );
  } catch (error) {
    // A record may have committed before a later index write failed. The dirty
    // generation guarantees rebuild; dropping cached records completes recovery.
    invalidatePersonaRecordCache(collection, personaId);
    throw error;
  }
}

export async function deleteIndexedCollectionItem(
  collection: IndexedCollection,
  personaId: string,
  id: string,
): Promise<void> {
  const config = CONFIGS[collection];
  try {
    await mutateIndex(
      config,
      personaId,
      [id],
      () => deleteShardedCollectionItem(collection, personaId, id),
      entries => entries.filter(entry => entry.id !== id),
    );
    await deletePersonaCopies(collection, personaId);
  } finally {
    invalidatePersonaRecordCache(collection, personaId);
  }
}

/**
 * Removes the folder of a Persona, with what its index does not list, and the index itself. Until both are gone the
 * index counts as unfinished, so a retry after a crash finds what is left.
 */
export async function deleteIndexedPersonaCollectionShard(
  collection: IndexedCollection,
  personaId: string,
): Promise<void> {
  const config = CONFIGS[collection];
  await runInWriteChain(chainKey(config, personaId), async () => {
    try {
      const generation = await loadGeneration(config, personaId);
      await writeGeneration(config, personaId, {
        schemaVersion: 1, collection, revision: (generation?.revision ?? 0) + 1, sourceCount: 0, dirty: true,
      });
      await deletePersonaCollectionShard(collection, personaId);
      await deletePersonaCopies(collection, personaId);
      await removeFile(indexPath(config, personaId));
      await removeFile(generationPath(config, personaId));
    } finally {
      recordIndexCache().delete(indexKey(config, personaId));
      invalidatePersonaRecordCache(collection, personaId);
    }
  });
}

/** For a caller that found a record which its index does not list. */
export async function syncIndexEntry(
  collection: IndexedCollection,
  record: IndexedRecord,
): Promise<void> {
  const config = CONFIGS[collection];
  const entry = config.buildEntry(record);
  if (!entry) throw new Error(`Cannot index ${collection} record.`);
  await mutateIndex(
    config,
    record.personaId,
    [],
    async () => undefined,
    entries => [...entries.filter(candidate => candidate.id !== entry.id), entry],
  );
  invalidatePersonaRecordCache(collection, record.personaId);
}
