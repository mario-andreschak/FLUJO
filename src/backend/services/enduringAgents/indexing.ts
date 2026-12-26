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
  saveShardedCollectionItem,
  saveTogether,
  type PersonaShardedCollection,
} from '@/utils/storage/backend';
import { FILES_AT_ONCE_WHEN_SOMEBODY_WAITS, inParallel, markOf } from '@/utils/storage/folderIndex';
import { deletePersonaCopies } from '@/utils/storage/personaCopies';
import { retryTransientFileOperation } from '@/utils/transientFileRetry';
import { noteFileChanged } from '@/utils/unchangedAnswer';
import { getWorkspaceDbDir, workspaceCacheKey } from '@/utils/workspace';
import { registerWorkspaceCache } from '@/utils/workspaceCaches';

import { ENDURING_AGENT_COLLECTIONS } from './collections';
import { personaIndexFile } from './filesOfPersona';
import { PersonaIndex, type List } from './personaIndex';
import { invalidatePersonaRecordCache } from './personaRecordCache';
import { legacyActivityOutcome } from './recordMigrations';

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

export type PersonaRecordIndex<T extends IndexEntry = IndexEntry> = List<T>;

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

declare global {
  var __flujo_persona_index_splits: Map<string, Promise<void>> | undefined;
}

const splits = global.__flujo_persona_index_splits ??= new Map();
registerWorkspaceCache(splits);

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

/** Where the copies of the records lie. */
const copiesFolder = (collection: string) => path.join(getWorkspaceDbDir(), 'indexes', collection);

function removeFile(file: string): Promise<void> {
  return retryTransientFileOperation(() => fs.rm(file, { recursive: true, force: true }), { label: 'persona-index-remove' }).finally(() => noteFileChanged(file));
}

function entryOf(collection: string, personaId: string, value: unknown): IndexEntry {
  const { buildEntry, validStatuses } = CONFIGS[collection as IndexedCollection];
  const entry = buildEntry(value);
  if (!entry || entry.personaId !== personaId || (validStatuses && !validStatuses.has(entry.status ?? ''))) {
    throw new Error(`An entry of ${collection} says too little.`);
  }
  return entry;
}

const index = new PersonaIndex({
  entryOf,
  read: async (collection, personaId, id) => {
    const record = await loadShardedCollectionItem<unknown>(collection as IndexedCollection, personaId, id, null);
    return record === null ? null : CONFIGS[collection as IndexedCollection].buildEntry(record);
  },
  readAll: async (collection, personaId) => (await listShardedCollectionItems<unknown>(collection as IndexedCollection, personaId))
    .map(CONFIGS[collection as IndexedCollection].buildEntry).filter(entry => entry !== null),
});

/** The entries of all Personas that the index of an older version lists; none when it was cut off. */
async function entriesOfSharedIndex(config: Config): Promise<IndexEntry[]> {
  const [shared, generation] = await Promise.all(sharedIndexFiles(config).map(async file => JSON.parse(await fs.readFile(file, 'utf8')))) as
    [{ revision: number; entries: IndexEntry[] }, { revision: number; sourceCount: number; dirty: boolean }];
  const values: unknown[] = [...shared.entries];
  await inParallel([...shared.entries.entries()], async ([at, entry]) => {
    if (config.saysTooLittle?.(entry)) values[at] = await loadShardedCollectionItem<unknown>(config.collection, entry.personaId, entry.id, null);
  }, FILES_AT_ONCE_WHEN_SOMEBODY_WAITS);
  const entries = values.map(config.buildEntry).filter(entry => entry !== null);
  return generation.dirty || shared.revision !== generation.revision || entries.length !== generation.sourceCount ? [] : entries;
}

const sharedIndexFiles = ({ collection }: Config) => ['index', 'generation'].map(part => path.join(getWorkspaceDbDir(), `${collection}.${part}.json`));

async function takeSharedIndexesApart(configs: readonly Config[]): Promise<void> {
  const personas = new Map<string, Map<string, IndexEntry[]>>();
  for (const config of configs) {
    const entries = await entriesOfSharedIndex(config).catch(error => {
      log.warn(`The ${config.collection} indexes are made again from the records.`, error);
      return [];
    });
    for (const [personaId, own] of Object.entries(groupBy(entries, 'personaId'))) {
      personas.set(personaId, (personas.get(personaId) ?? new Map()).set(config.collection, own));
    }
  }
  for (const [personaId, lists] of personas) await index.begin(personaId, lists);
}

/**
 * Up to 3.51 one index held the records of all Personas. The first start of a newer version takes it apart and
 * reads only the records of entries that say too little. The entries of Activities all do: their lists are made again from the
 * records, once. When there are indexes of Personas as well, somebody went back to such a version in between. They do not
 * know what it changed, so they go and are made again from the records.
 */
async function splitSharedIndexes(): Promise<void> {
  const configs = Object.values(CONFIGS);
  const isThere = await Promise.all(configs.map(async config => (await Promise.all(sharedIndexFiles(config).map(markOf))).some(Boolean)));
  const shared = configs.filter((_config, at) => isThere[at]);
  if (!shared.length) return;
  const folder = path.dirname(personaIndexFile('any'));
  if (await markOf(folder)) await Promise.all([folder, ...configs.map(({ collection }) => copiesFolder(collection))].map(removeFile));
  else await takeSharedIndexesApart(shared);
  await Promise.all(shared.flatMap(sharedIndexFiles).map(removeFile))
    .catch(error => log.warn('The old indexes could not be removed; the next start does it.', error));
}

/** Every use of an index starts here, so none is used before the shared ones are taken apart. */
export function sharedIndexesAreSplit(): Promise<void> {
  const key = workspaceCacheKey('persona-index-split');
  let split = splits.get(key);
  if (!split) {
    split = splitSharedIndexes();
    splits.set(key, split);
    split.catch(() => splits.delete(key));
  }
  return split;
}

async function getIndex<T extends IndexEntry>(collection: IndexedCollection, personaId: string): Promise<PersonaRecordIndex<T>> {
  assertSafeCollectionId(personaId);
  await sharedIndexesAreSplit();
  return index.list<T>(collection, personaId);
}

export const getMemoryIndex = (personaId: string) => getIndex<MemoryItemIndexEntry>(ENDURING_AGENT_COLLECTIONS.memoryItems, personaId);
export const getMailboxIndex = (personaId: string) => getIndex<PersonaMailboxItemIndexEntry>(ENDURING_AGENT_COLLECTIONS.mailboxItems, personaId);
export const getActivityIndex = (personaId: string) => getIndex<PersonaActivityIndexEntry>(ENDURING_AGENT_COLLECTIONS.activities, personaId);
export const getWorkItemIndex = (personaId: string) => getIndex<PersonaWorkItemIndexEntry>(ENDURING_AGENT_COLLECTIONS.workItems, personaId);
export const getLeaseHistoryIndex = (personaId: string) => getIndex<PersonaLeaseIndexEntry>(ENDURING_AGENT_COLLECTIONS.leaseHistory, personaId);

/** Whether the Persona has this record, for whoever holds its lock: until then others may add one. */
export async function isIndexed(collection: PersonaShardedCollection, personaId: string, id: string): Promise<boolean> {
  return (await getIndex(collection, personaId)).entries.some(entry => entry.id === id);
}

/** An id is given once: what another Persona has under it must neither be hidden nor be deleted. */
async function assertNotOfAnotherPersona(collection: IndexedCollection, personaId: string, ids: Iterable<string>): Promise<void> {
  const known = new Set((await getIndex(collection, personaId)).entries.map(entry => entry.id));
  for (const id of ids) {
    if (known.has(id)) continue;
    const owner = await findPersonaOfItem(collection, id);
    if (owner !== null && owner !== personaId) {
      throw new Error(`Indexed ${collection} record ${JSON.stringify(id)} belongs to another Persona.`);
    }
  }
}

function newEntryOf(collection: IndexedCollection, record: IndexedRecord): IndexEntry {
  const entry = CONFIGS[collection].buildEntry(record);
  if (!entry) throw new Error(`Cannot index ${collection} record.`);
  return entry;
}

/** `isIdOfPersona`: the id was made from the id of the Persona, so no other one can have it. */
export function saveIndexedCollectionItem(
  collection: IndexedCollection,
  record: IndexedRecord,
  options?: { isIdOfPersona: boolean },
): Promise<void> {
  return saveIndexedCollectionItems(collection, record.personaId, [record], options);
}

/** Save several records of one Persona, and that the index lists them, in one go. */
export async function saveIndexedCollectionItems(
  collection: IndexedCollection,
  personaId: string,
  records: readonly IndexedRecord[],
  { isIdOfPersona } = { isIdOfPersona: false },
): Promise<void> {
  if (!records.length) return;
  const saved = new Map(records.map(record => [record.id, newEntryOf(collection, record)]));
  if (!isIdOfPersona) await assertNotOfAnotherPersona(collection, personaId, saved.keys());
  await saveTogether(async () => {
    index.add(personaId, { collection, saved: [...saved.values()], removed: [] });
    for (const record of records) await saveShardedCollectionItem(collection, personaId, record.id, record);
  });
}

export async function deleteIndexedCollectionItem(
  collection: IndexedCollection,
  personaId: string,
  id: string,
): Promise<void> {
  await assertNotOfAnotherPersona(collection, personaId, [id]);
  try {
    await index.commit(personaId, [{ collection, saved: [], removed: [id] }], async before => {
      await before();
      await deleteShardedCollectionItem(collection, personaId, id);
    });
    await deletePersonaCopies(collection, personaId);
  } finally {
    invalidatePersonaRecordCache(collection, personaId);
  }
}

/** Removes the folder of a Persona, with what its index does not list, and what the index lists of it. */
export async function deleteIndexedPersonaCollectionShard(
  collection: IndexedCollection,
  personaId: string,
): Promise<void> {
  await sharedIndexesAreSplit();
  await index.drop(collection, personaId, async () => {
    await deletePersonaCollectionShard(collection, personaId);
    await deletePersonaCopies(collection, personaId);
  });
}

/** For a caller that found a record which its index does not list. */
export async function syncIndexEntry(
  collection: IndexedCollection,
  record: IndexedRecord,
): Promise<void> {
  await sharedIndexesAreSplit();
  await index.commit(record.personaId, [{ collection, saved: [newEntryOf(collection, record)], removed: [] }], before => before());
}
