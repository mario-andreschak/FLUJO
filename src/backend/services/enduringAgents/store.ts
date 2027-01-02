import countBy from 'lodash/countBy';
import type { ZodType } from 'zod';
import { getRecoveredPersonaDeletionTombstone } from './personaRecoveryOrigins';

import {
  BehaviorBindingSchema,
  BehaviorMaintenanceRunSchema,
  BehaviorOutcomeMetricSchema,
  BehaviorProposalSchema,
  BehaviorRevisionSchema,
  MemoryItemSchema,
  PersonaAppGrantSchema,
  PersonaActivitySchema,
  PersonaDeletionTombstoneSchema,
  PersonaLeaseSchema,
  PersonaMailboxItemSchema,
  PersonaSchema,
  PersonaWorkItemSchema,
  RoleDefinitionSchema,
  RoleVersionSchema,
  type BehaviorBinding,
  type BehaviorMaintenanceRun,
  type BehaviorOutcomeMetric,
  type BehaviorRevision,
  type MemoryItem,
  type Persona,
  type PersonaAppGrant,
  type PersonaActivity,
  type PersonaDeletionTombstone,
  type PersonaLease,
  type PersonaMailboxItem,
  type PersonaWorkItem,
  type RoleDefinition,
  type RoleVersion,
} from '@/shared/types/enduringAgent';
import { readTrashItems } from '@/backend/services/trash';
import { isConfirmedNote } from '@/shared/utils/confirmedNote';
import { createLogger } from '@/utils/logger';
import { getCurrentWorkspace } from '@/utils/workspace';
import {
  assertSafeCollectionId,
  deleteCollectionItem,
  listAllShardedCollectionItems,
  listCollectionItemEntriesStrict,
  listCollectionItemIds,
  listCollectionItems,
  listShardedCollectionItems,
  loadCollectionItem,
  loadShardedCollectionItem,
  getShardedCollectionItemPath,
  openPersonaShard,
  parsePersonaShardRecord,
  runInWriteChain,
  saveCollectionItem,
  type PersonaShardedCollection,
} from '@/utils/storage/backend';
import { openPersonaCopies } from '@/utils/storage/personaCopies';
import { collectionIndex } from '@/utils/storage/collectionIndex';
import { isUnsaved } from '@/utils/storage/lockedFiles';

import {
  behaviorRevisionId,
  canonicalJson,
  hashBehaviorFlow,
  hashLegacyBehaviorFlow,
  roleTemplateMatchesBehaviorFlow,
  snapshotBehaviorFlow,
  withoutPerVisitScopesInClosure,
} from './behaviorRevisions';
import { DELETED_ROLES_COLLECTION, ENDURING_AGENT_COLLECTIONS } from './collections';
import { lockOfPersona } from './filesOfPersona';
import {
  type BasePersonaIndexEntry,
  type PersonaActivityIndexEntry,
  deleteIndexedCollectionItem,
  getActivityIndex,
  getLeaseHistoryIndex,
  getMailboxIndex,
  getMemoryIndex,
  getWorkItemIndex,
  saveIndexedCollectionItem,
  saveIndexedCollectionItems,
  syncIndexEntry,
} from './indexing';
import { leaseEnd } from './leaseEnd';
import { invalidatePersonaRecordCache, loadPersonaRecords } from './personaRecordCache';
import { personaAppGrantId, personaDeletionTombstoneId } from './ids';
import {
  UnsupportedEnduringAgentSchemaError,
  enduringAgentRecordMigrations,
  enduringAgentRecordSchemaVersion,
  migrateAndParseRecord,
} from './recordMigrations';
import {
  type PersonaRuntimeLock,
  recallUnderKeptLock,
  withIssuedPersonaRuntimeLockOperation,
  withPersonaRuntimeLock,
  withRoleDefinitionRuntimeLock,
} from './runtimeLock';

const log = createLogger('backend/services/enduringAgents/store');

type IdentifiedRecord = { id: string };

function parseRecord<T>(recordKind: string, schema: ZodType<T>, value: unknown): T {
  return migrateAndParseRecord({
    recordKind,
    value,
    currentVersion: enduringAgentRecordSchemaVersion(recordKind),
    schema,
    migrations: enduringAgentRecordMigrations(recordKind),
  });
}

function recordLabel(value: unknown, index: number): string {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const id = (value as { id?: unknown }).id;
    if (typeof id === 'string') return JSON.stringify(id);
  }
  return `item ${index + 1}`;
}

async function loadRecordOfPersona(collection: PersonaShardedCollection, personaId: string, id: string): Promise<unknown | null> {
  const file = getShardedCollectionItemPath(collection, personaId, id);
  const known = lockOfPersona(personaId) ? undefined : await recallUnderKeptLock(personaId, (files) => files.known(file) ?? undefined);
  return known === undefined ? loadShardedCollectionItem(collection, personaId, id, null) : parsePersonaShardRecord(known, collection, personaId, id);
}

async function getRecord<T extends IdentifiedRecord>(options: {
  collection: string;
  id: string;
  recordKind: string;
  schema: ZodType<T>;
  personaId?: string;
  /** Reads the file; without it the record is looked up on its own. */
  read?: (id: string) => Promise<unknown | null>;
  validate?: (record: T, raw: unknown) => void;
}): Promise<T | null> {
  assertSafeCollectionId(options.id);
  if (options.personaId) assertSafeCollectionId(options.personaId);
  const value = options.read ? await options.read(options.id) : options.personaId
    ? await loadRecordOfPersona(options.collection as PersonaShardedCollection, options.personaId, options.id)
    : await loadCollectionItem<unknown | null>(
        options.collection,
        options.id,
        null,
      );
  if (value === null) return null;

  const record = parseRecord(options.recordKind, options.schema, value);
  if (record.id !== options.id) {
    throw new Error(
      `${options.recordKind} storage id ${JSON.stringify(options.id)} does not match `
      + `record id ${JSON.stringify(record.id)}.`,
    );
  }
  if (
    options.personaId
    && (record as T & { personaId?: string }).personaId !== options.personaId
  ) {
    throw new Error(
      `${options.recordKind} ${JSON.stringify(options.id)} belongs to another Persona.`,
    );
  }
  options.validate?.(record, value);
  return record;
}

async function listRecords<T extends IdentifiedRecord>(options: {
  collection: string;
  recordKind: string;
  schema: ZodType<T>;
  /** Runtime authority scans fail closed instead of hiding malformed records. */
  strict?: boolean;
  /** For strict scans: whether to open the record with this id. */
  concerns?: (id: string) => boolean;
  validate?: (record: T, raw: unknown) => void;
}): Promise<T[]> {
  if (options.strict) {
    const entries = await listCollectionItemEntriesStrict<unknown>(options.collection, options.concerns);
    return entries.map(({ id, item }) => {
      const record = parseRecord(options.recordKind, options.schema, item);
      if (record.id !== id) {
        throw new Error(
          `${options.recordKind} storage id ${JSON.stringify(id)} does not match `
          + `record id ${JSON.stringify(record.id)}.`,
        );
      }
      options.validate?.(record, item);
      return record;
    }).sort((left, right) => left.id.localeCompare(right.id));
  }

  const values = await listCollectionItems<unknown>(options.collection);
  const records: T[] = [];
  values.forEach((value, index) => {
    try {
      const record = parseRecord(options.recordKind, options.schema, value);
      options.validate?.(record, value);
      records.push(record);
    } catch (error) {
      // A record from a newer schema is not ordinary bad data. Silently
      // omitting it would make an older build present an incomplete workspace
      // and could invite conflicting writes. Fail the whole read explicitly.
      if (error instanceof UnsupportedEnduringAgentSchemaError || options.strict) throw error;
      // listCollectionItems already isolates invalid JSON files. This second
      // boundary isolates records that are valid JSON but fail the versioned
      // domain schema, without logging their potentially private contents.
      log.warn(
        `Skipping invalid ${options.recordKind} ${recordLabel(value, index)} while listing.`,
        error,
      );
    }
  });

  return records.sort((left, right) => {
    const leftId = (left as { id?: unknown }).id;
    const rightId = (right as { id?: unknown }).id;
    return typeof leftId === 'string' && typeof rightId === 'string'
      ? leftId.localeCompare(rightId)
      : 0;
  });
}

function recordMutation<T>(
  collection: string,
  id: string,
  task: () => Promise<T>,
): Promise<T> {
  assertSafeCollectionId(id);
  // This is deliberately a logical key, not a captured filesystem path.
  // runInWriteChain qualifies it with the active workspace on every call.
  return runInWriteChain(`enduring-agent:${collection}/${id}`, task);
}

export interface PersonaRecordQueryOptions {
  ids?: string[];
  statuses?: string[];
  kinds?: string[];
  scopes?: string[];
  trust?: string[];
  priorities?: string[];
  validAt?: number;
  updatedSince?: number;
  dueBefore?: number;
  limit?: number;
  offset?: number;
  order?: 'updated_at' | 'memory_relevance';
  coreIds?: string[];
}

type QueryableIndexEntry = BasePersonaIndexEntry & {
  importance?: number;
  confidence?: number;
  scope?: string;
  trust?: string;
  priority?: string;
  validFrom?: number | null;
  validUntil?: number | null;
  deadline?: number | null;
};

function selectPersonaIndexEntries<T extends QueryableIndexEntry>(
  entries: readonly T[],
  personaId: string,
  options: PersonaRecordQueryOptions,
): T[] {
  const offset = options.offset ?? 0;
  const limit = options.limit ?? Number.POSITIVE_INFINITY;
  if (!Number.isSafeInteger(offset) || offset < 0
    || (!(limit === Number.POSITIVE_INFINITY) && (!Number.isSafeInteger(limit) || limit < 0))) {
    throw new Error('Persona record offset and limit must be non-negative integers.');
  }
  const ids = options.ids && new Set(options.ids);
  const selected = entries.filter((entry) => entry.personaId === personaId
    && (!ids || ids.has(entry.id))
    && (!options.statuses || (entry.status !== undefined && options.statuses.includes(entry.status)))
    && (!options.kinds || (entry.kind !== undefined && options.kinds.includes(entry.kind)))
    && (!options.scopes || (entry.scope !== undefined && options.scopes.includes(entry.scope)))
    && (!options.trust || (entry.trust !== undefined && options.trust.includes(entry.trust)))
    && (!options.priorities || (entry.priority !== undefined
      && options.priorities.includes(entry.priority)))
    && (options.updatedSince === undefined || entry.updatedAt >= options.updatedSince)
    && (options.dueBefore === undefined || (entry.deadline !== undefined
      && entry.deadline !== null && entry.deadline <= options.dueBefore))
    && (options.validAt === undefined
      || ((entry.validFrom === undefined || entry.validFrom === null || entry.validFrom <= options.validAt)
        && (entry.validUntil === undefined || entry.validUntil === null
          || entry.validUntil >= options.validAt))));
  const coreIds = new Set(options.coreIds ?? []);
  selected.sort(options.order === 'memory_relevance'
    ? (left, right) => (
      (right.importance ?? 0) - (left.importance ?? 0)
      || (right.confidence ?? 0) - (left.confidence ?? 0)
      || Number(coreIds.has(right.id)) - Number(coreIds.has(left.id))
      || right.updatedAt - left.updatedAt
      || left.id.localeCompare(right.id)
    )
    : (left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id));
  return selected.slice(offset, offset + limit);
}

/** So many files are looked at in the time in which one record is opened, read and checked. */
const SEEN_WHILE_ONE_IS_READ = 8;

async function listIndexedPersonaRecords<T extends IdentifiedRecord>(options: {
  personaId: string;
  query?: PersonaRecordQueryOptions;
  collection: PersonaShardedCollection;
  recordKind: string;
  schema: ZodType<T>;
  index: { revision: number; entries: readonly QueryableIndexEntry[] };
  tolerant?: boolean;
}): Promise<T[]> {
  const entries = selectPersonaIndexEntries(
    options.index.entries,
    options.personaId,
    options.query ?? {},
  );
  // The copies are compared with every file of the folder, so for a few of many records it is less work to open those.
  const openRecords = entries.length * SEEN_WHILE_ONE_IS_READ > options.index.entries.length ? openPersonaCopies : openPersonaShard;
  let shard: ReturnType<typeof openPersonaShard> | undefined;
  const records = await loadPersonaRecords<T>({
    collection: options.collection,
    personaId: options.personaId,
    revision: options.index.revision,
    entries,
    load: async (id, ofMany) => {
      try {
        const isKnownOnceRead = !ofMany && lockOfPersona(options.personaId);
        const read = isKnownOnceRead || isUnsaved(getShardedCollectionItemPath(options.collection, options.personaId, id)) ? undefined
          : (await (shard ??= (ofMany ? openRecords : openPersonaShard)(options.collection, options.personaId))).read;
        const record = await getRecord({
          collection: options.collection,
          id,
          recordKind: options.recordKind,
          schema: options.schema,
          personaId: options.personaId,
          read,
        });
        if (record && (record as T & { personaId?: string }).personaId !== options.personaId) {
          throw new Error(`${options.recordKind} ${id} belongs to another Persona.`);
        }
        return record;
      } catch (error) {
        if (!options.tolerant || error instanceof UnsupportedEnduringAgentSchemaError) throw error;
        log.warn(`Skipping invalid ${options.recordKind} ${id} while listing.`, error);
        return null;
      }
    },
  });
  try {
    await (await shard)?.verify();
  } catch (error) {
    invalidatePersonaRecordCache(options.collection, options.personaId);
    throw error;
  }
  return records.filter((record): record is T => record !== null);
}

/**
 * Acquire every logical uniqueness key in a stable order. A record id alone is
 * not sufficient for domains whose uniqueness also includes an ordinal (for
 * example RoleVersion `(roleDefinitionId, version)` and BehaviorRevision
 * `(behaviorId, revision)`). Stable ordering keeps nested acquisitions free of
 * lock-order inversions when two candidates overlap on only one key.
 */
function compositeMutation<T>(
  keys: string[],
  task: () => Promise<T>,
): Promise<T> {
  const orderedKeys = Array.from(new Set(keys)).sort();
  const acquire = (index: number): Promise<T> => (
    index === orderedKeys.length
      ? task()
      : runInWriteChain(orderedKeys[index], () => acquire(index + 1))
  );
  return acquire(0);
}

async function saveValidatedRecord<T extends IdentifiedRecord>(options: {
  collection: string;
  recordKind: string;
  schema: ZodType<T>;
  value: T;
}): Promise<T> {
  const record = parseRecord(options.recordKind, options.schema, options.value);
  assertSafeCollectionId(record.id);
  return recordMutation(options.collection, record.id, async () => {
    await saveCollectionItem(options.collection, record.id, record);
    return record;
  });
}

async function createOrReturnIdenticalRecord<T extends IdentifiedRecord>(options: {
  collection: string;
  recordKind: string;
  schema: ZodType<T>;
  value: T;
  immutable: boolean;
  validateReferences: (record: T) => Promise<void>;
  personaId?: string;
  persist?: (record: T) => Promise<void>;
}): Promise<T> {
  const record = parseRecord(options.recordKind, options.schema, options.value);
  assertSafeCollectionId(record.id);

  return recordMutation(options.collection, record.id, async () => {
    const existing = await getRecord({
      collection: options.collection,
      id: record.id,
      recordKind: options.recordKind,
      schema: options.schema,
      personaId: options.personaId,
    });
    if (existing) {
      if (canonicalJson(existing) === canonicalJson(record)) return existing;
      throw new Error(
        `${options.recordKind} ${JSON.stringify(record.id)} already exists with different content`
        + `${options.immutable ? ' and is immutable' : ''}.`,
      );
    }

    await options.validateReferences(record);
    if (options.persist) {
      await options.persist(record);
    } else {
      await saveCollectionItem(options.collection, record.id, record);
    }
    return record;
  });
}

export function getRoleDefinition(id: string): Promise<RoleDefinition | null> {
  return getRecord({
    collection: ENDURING_AGENT_COLLECTIONS.roleDefinitions,
    id,
    recordKind: 'RoleDefinition',
    schema: RoleDefinitionSchema,
  });
}

/** The Roles that can be used; a deleted one is not among them. */
export async function listRoleDefinitions(): Promise<RoleDefinition[]> {
  const [definitions, deleted] = await Promise.all([
    listRecords({
      collection: ENDURING_AGENT_COLLECTIONS.roleDefinitions,
      recordKind: 'RoleDefinition',
      schema: RoleDefinitionSchema,
    }),
    listDeletedRoleIds(),
  ]);
  return definitions.filter(({ id }) => !deleted.has(id));
}

export function listRoleDefinitionsStrict(): Promise<RoleDefinition[]> {
  return listRecords({
    collection: ENDURING_AGENT_COLLECTIONS.roleDefinitions,
    recordKind: 'RoleDefinition',
    schema: RoleDefinitionSchema,
    strict: true,
  });
}

export function saveRoleDefinition(record: RoleDefinition): Promise<RoleDefinition> {
  return saveValidatedRecord({
    collection: ENDURING_AGENT_COLLECTIONS.roleDefinitions,
    recordKind: 'RoleDefinition',
    schema: RoleDefinitionSchema,
    value: record,
  });
}

export async function listDeletedRoleIds(): Promise<Set<string>> {
  return new Set((await listCollectionItems<{ id: string }>(DELETED_ROLES_COLLECTION)).map(({ id }) => id));
}

export async function isRoleDeleted(id: string): Promise<boolean> {
  return await loadCollectionItem<{ id: string } | null>(DELETED_ROLES_COLLECTION, id, null) !== null;
}

export function markRoleDeleted(id: string): Promise<void> {
  return saveCollectionItem(DELETED_ROLES_COLLECTION, id, { id });
}

export function unmarkRoleDeleted(id: string): Promise<void> {
  return deleteCollectionItem(DELETED_ROLES_COLLECTION, id);
}

export function getRoleVersion(id: string): Promise<RoleVersion | null> {
  return getRecord({
    collection: ENDURING_AGENT_COLLECTIONS.roleVersions,
    id,
    recordKind: 'RoleVersion',
    schema: RoleVersionSchema,
  });
}

export async function listRoleVersions(roleDefinitionId?: string): Promise<RoleVersion[]> {
  if (roleDefinitionId !== undefined) assertSafeCollectionId(roleDefinitionId);
  const records = await listRecords({
    collection: ENDURING_AGENT_COLLECTIONS.roleVersions,
    recordKind: 'RoleVersion',
    schema: RoleVersionSchema,
  });
  return roleDefinitionId === undefined
    ? records
    : records.filter((record) => record.roleDefinitionId === roleDefinitionId);
}

export async function listRoleVersionsStrict(roleDefinitionId?: string): Promise<RoleVersion[]> {
  if (roleDefinitionId !== undefined) assertSafeCollectionId(roleDefinitionId);
  const records = await listRecords({
    collection: ENDURING_AGENT_COLLECTIONS.roleVersions,
    recordKind: 'RoleVersion',
    schema: RoleVersionSchema,
    strict: true,
  });
  return roleDefinitionId === undefined
    ? records
    : records.filter((record) => record.roleDefinitionId === roleDefinitionId);
}

export function createRoleVersion(value: RoleVersion): Promise<RoleVersion> {
  const record = parseRecord('RoleVersion', RoleVersionSchema, value);
  assertSafeCollectionId(record.id);

  return compositeMutation([
    `enduring-agent:${ENDURING_AGENT_COLLECTIONS.roleVersions}/id/${record.id}`,
    `enduring-agent:${ENDURING_AGENT_COLLECTIONS.roleVersions}/ordinal/`
      + `${record.roleDefinitionId}/${record.version}`,
  ], async () => {
    const existing = await getRoleVersion(record.id);
    if (existing) {
      if (canonicalJson(existing) === canonicalJson(record)) return existing;
      throw new Error(
        `RoleVersion ${JSON.stringify(record.id)} already exists with different content `
        + 'and is immutable.',
      );
    }

    if (!await getRoleDefinition(record.roleDefinitionId)) {
      throw new Error(
        `RoleVersion ${JSON.stringify(record.id)} references missing RoleDefinition `
        + `${JSON.stringify(record.roleDefinitionId)} in this workspace.`,
      );
    }

    const ordinalOwner = (await listRoleVersions(record.roleDefinitionId)).find(
      (candidate) => candidate.version === record.version,
    );
    if (ordinalOwner) {
      throw new Error(
        `RoleDefinition ${JSON.stringify(record.roleDefinitionId)} already has RoleVersion `
        + `${record.version} at ${JSON.stringify(ordinalOwner.id)}.`,
      );
    }

    await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.roleVersions, record.id, record);
    return record;
  });
}

/** Current settings and immutable history both retain Role versions. Fail closed on corrupt records. */
export async function listRoleVersionReferences(versionIds: ReadonlySet<string>): Promise<{ personaIds: string[]; pinnedRoleVersionIds: string[] }> {
  const [personas, inTrash, revisions, activities, proposals] = await Promise.all([
    listPersonasStrict(), readTrashItems<Persona>({ kind: 'persona' }), listBehaviorRevisions(), listActivitiesStrictForLeasePruning(),
    listRecords({ collection: ENDURING_AGENT_COLLECTIONS.behaviorProposals,
      recordKind: 'BehaviorProposal', schema: BehaviorProposalSchema, strict: true }),
  ]);
  const personaIds = new Set<string>();
  const pinned = new Set<string>();
  const add = (personaId: string, versionId: string | undefined) => {
    if (!versionId || !versionIds.has(versionId)) return;
    personaIds.add(personaId); pinned.add(versionId);
  };
  for (const persona of personas) add(persona.id, persona.roleVersionId);
  for (const { payload } of inTrash) {
    if (!await getPersonaDeletionTombstone(payload.id)) add(payload.id, payload.roleVersionId);
  }
  for (const revision of revisions) if (revision.source.kind === 'role_template') add(revision.personaId, revision.source.roleVersionId);
  for (const activity of activities) add(activity.personaId, activity.instructionContext?.roleVersionId);
  for (const proposal of proposals) {
    add(proposal.personaId, proposal.promotedRoleVersionId);
    for (const audit of proposal.auditTrail) add(proposal.personaId, audit.roleVersionId);
  }
  return { personaIds: [...personaIds].sort(), pinnedRoleVersionIds: [...pinned].sort() };
}

/** Delete one immutable RoleVersion only when neither current settings nor history pins it. */
export async function deleteRoleVersionRecord(id: string): Promise<void> {
  assertSafeCollectionId(id);
  const version = await getRoleVersion(id);
  if (!version) return;
  await withRoleDefinitionRuntimeLock(version.roleDefinitionId, async () => {
    const references = await listRoleVersionReferences(new Set([id]));
    if (references.personaIds.length) {
      throw new Error(`RoleVersion ${JSON.stringify(id)} is pinned by Persona settings or history; archive its Role instead.`);
    }
    await deleteCollectionItem(ENDURING_AGENT_COLLECTIONS.roleVersions, id);
  });
}

/** Delete an empty Role family after all of its immutable versions are removed. */
export async function deleteRoleDefinitionRecord(id: string): Promise<void> {
  assertSafeCollectionId(id);
  if ((await listRoleVersionsStrict(id)).length > 0) {
    throw new Error(`RoleDefinition ${JSON.stringify(id)} still has RoleVersions.`);
  }
  await deleteCollectionItem(ENDURING_AGENT_COLLECTIONS.roleDefinitions, id);
}

export function getPersona(id: string): Promise<Persona | null> {
  return getRecord({
    collection: ENDURING_AGENT_COLLECTIONS.personas,
    id,
    recordKind: 'Persona',
    schema: PersonaSchema,
  });
}

/** What is asked of it waits until somebody turns it on again. */
export async function isPersonaTurnedOff(id: string): Promise<boolean> {
  const lifecycleState = (await getPersona(id))?.lifecycleState;
  return lifecycleState === 'disabled' || lifecycleState === 'sleeping';
}

export function listPersonas(): Promise<Persona[]> {
  return listRecords({
    collection: ENDURING_AGENT_COLLECTIONS.personas,
    recordKind: 'Persona',
    schema: PersonaSchema,
  });
}

export function listPersonasStrict(): Promise<Persona[]> {
  return listRecords({
    collection: ENDURING_AGENT_COLLECTIONS.personas,
    recordKind: 'Persona',
    schema: PersonaSchema,
    strict: true,
  });
}

const ownerOf = (record: { personaId?: unknown } | null) =>
  typeof record?.personaId === 'string' ? record.personaId : undefined;
const bindingOwners = collectionIndex(ENDURING_AGENT_COLLECTIONS.behaviorBindings, ownerOf);
const revisionOwners = collectionIndex(ENDURING_AGENT_COLLECTIONS.behaviorRevisions, ownerOf);
const grantOwners = collectionIndex(ENDURING_AGENT_COLLECTIONS.appGrants, ownerOf);

/**
 * Tells by the id whether a record has to be opened to know what one Persona has. One whose owner is not
 * known, because it is damaged, is opened too, so a strict read still stops at it.
 */
async function mayBelongTo(personaId: string, owners: typeof bindingOwners): Promise<(id: string) => boolean> {
  const known = await owners.known();
  return (id) => (known.get(id) ?? personaId) === personaId;
}

export const listPersonaIds = (): Promise<string[]> => listCollectionItemIds(ENDURING_AGENT_COLLECTIONS.personas);

/** One page of Personas, in the order of `listPersonas`; only the records of the page are opened. */
export async function listPersonaPage(
  after: string | null,
  pageSize: number,
): Promise<{ personas: Persona[]; next: string | null; total: number }> {
  const ids = (await listPersonaIds()).sort((left, right) => left.localeCompare(right));
  const start = after === null ? 0 : ids.findIndex((id) => id.localeCompare(after) > 0);
  const page = start < 0 ? [] : ids.slice(start, start + pageSize);
  const personas = await Promise.all(page.map((id) => getPersona(id).catch((error) => {
    if (error instanceof UnsupportedEnduringAgentSchemaError) throw error;
    log.warn(`Skipping invalid Persona ${JSON.stringify(id)} while listing.`, error);
    return null;
  })));
  return {
    personas: personas.filter((persona) => persona !== null),
    next: start >= 0 && start + pageSize < ids.length ? page[page.length - 1] : null,
    total: ids.length,
  };
}

export interface PersonaSummaryRecords {
  behaviorBindings: string[];
  appGrants: string[];
  memoryItems: readonly BasePersonaIndexEntry[];
  workItems: readonly BasePersonaIndexEntry[];
  activities: readonly PersonaActivityIndexEntry[];
  mailboxItems: readonly BasePersonaIndexEntry[];
}

/**
 * What the gallery counts for each Persona of one page, taken from the indexes: no record of a
 * Persona is opened, so a Persona with years of finished work costs the same as a new one.
 */
export async function listPersonaSummaryRecords(
  personaIds: readonly string[],
): Promise<Map<string, PersonaSummaryRecords>> {
  personaIds.forEach((personaId) => assertSafeCollectionId(personaId));
  const byPersona = new Map(personaIds.map((personaId): [string, PersonaSummaryRecords] => [personaId, {
    behaviorBindings: [], appGrants: [], memoryItems: [], workItems: [], activities: [], mailboxItems: [],
  }]));
  if (byPersona.size === 0) return byPersona;

  const [bindings, grants] = await Promise.all([
    bindingOwners.known(), grantOwners.known(), ...[...byPersona].map(async ([personaId, records]) => {
      const [memories, workItems, activities, mailboxItems] = await Promise.all([
        getMemoryIndex(personaId), getWorkItemIndex(personaId), getActivityIndex(personaId), getMailboxIndex(personaId),
      ]);
      records.memoryItems = memories.entries;
      records.workItems = workItems.entries;
      records.activities = activities.entries;
      records.mailboxItems = mailboxItems.entries;
    }),
  ]);
  for (const [id, personaId] of bindings) byPersona.get(personaId)?.behaviorBindings.push(id);
  for (const [id, personaId] of grants) byPersona.get(personaId)?.appGrants.push(id);
  return byPersona;
}

export async function createPersona(value: Persona): Promise<Persona> {
  const record = parseRecord('Persona', PersonaSchema, value);
  assertSafeCollectionId(record.id);
  const selectedRoleVersion = await getRoleVersion(record.roleVersionId);
  if (!selectedRoleVersion) {
    throw new Error(
      `Persona ${JSON.stringify(record.id)} references missing RoleVersion `
      + `${JSON.stringify(record.roleVersionId)} in this workspace.`,
    );
  }

  return withRoleDefinitionRuntimeLock(selectedRoleVersion.roleDefinitionId, () => (
    recordMutation(ENDURING_AGENT_COLLECTIONS.personas, record.id, async () => {
      if (await getPersonaDeletionTombstone(record.id)) {
        throw new Error(
          `Persona ${JSON.stringify(record.id)} was deleted and cannot be recreated in this workspace.`,
        );
      }
      if (await getPersona(record.id)) {
        throw new Error(`Persona ${JSON.stringify(record.id)} already exists.`);
      }
      if (!await getRoleVersion(record.roleVersionId)) {
        throw new Error(
          `Persona ${JSON.stringify(record.id)} references missing RoleVersion `
          + `${JSON.stringify(record.roleVersionId)} in this workspace.`,
        );
      }
      await assertValidCoreMemoryItems(record);
      await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.personas, record.id, record);
      return record;
    })
  ));
}

export async function getPersonaDeletionTombstone(
  personaId: string,
): Promise<PersonaDeletionTombstone | null> {
  assertSafeCollectionId(personaId);
  const id = personaDeletionTombstoneId(getCurrentWorkspace(), personaId);
  return await getRecord({
    collection: ENDURING_AGENT_COLLECTIONS.deletionTombstones,
    id,
    recordKind: 'PersonaDeletionTombstone',
    schema: PersonaDeletionTombstoneSchema,
  }) ?? getRecoveredPersonaDeletionTombstone(personaId);
}

export function savePersonaDeletionTombstone(
  value: PersonaDeletionTombstone,
): Promise<PersonaDeletionTombstone> {
  const record = parseRecord(
    'PersonaDeletionTombstone',
    PersonaDeletionTombstoneSchema,
    value,
  );
  const expectedId = record.retainedPersonaId
    ? personaDeletionTombstoneId(record.workspaceId, record.retainedPersonaId)
    : record.id;
  if (record.workspaceId !== getCurrentWorkspace()) {
    throw new Error(
      `PersonaDeletionTombstone ${JSON.stringify(record.id)} belongs to another workspace.`,
    );
  }
  if (expectedId !== record.id) {
    throw new Error('PersonaDeletionTombstone id does not match its retained Persona identity.');
  }
  return recordMutation(ENDURING_AGENT_COLLECTIONS.deletionTombstones, record.id, async () => {
    const existing = await getRecord({
      collection: ENDURING_AGENT_COLLECTIONS.deletionTombstones,
      id: record.id,
      recordKind: 'PersonaDeletionTombstone',
      schema: PersonaDeletionTombstoneSchema,
    });
    if (existing) {
      const immutableExisting = {
        ...existing,
        status: undefined,
        updatedAt: undefined,
        completedAt: undefined,
      };
      const immutableCandidate = {
        ...record,
        status: undefined,
        updatedAt: undefined,
        completedAt: undefined,
      };
      if (canonicalJson(immutableExisting) !== canonicalJson(immutableCandidate)) {
        throw new Error(
          `PersonaDeletionTombstone ${JSON.stringify(record.id)} immutable audit fields changed.`,
        );
      }
      if (existing.status === 'completed' && record.status !== 'completed') {
        throw new Error(
          `PersonaDeletionTombstone ${JSON.stringify(record.id)} cannot return to deleting.`,
        );
      }
      if (record.updatedAt < existing.updatedAt) {
        throw new Error(
          `PersonaDeletionTombstone ${JSON.stringify(record.id)} updatedAt moved backwards.`,
        );
      }
    }
    await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.deletionTombstones, record.id, record);
    return record;
  });
}

async function requireWritablePersona(personaId: string, recordKind: string): Promise<Persona> {
  const persona = await getPersona(personaId);
  if (!persona) {
    throw new Error(
      `${recordKind} references missing Persona ${JSON.stringify(personaId)} in this workspace.`,
    );
  }
  if (await getPersonaDeletionTombstone(personaId)) {
    throw new Error(
      `${recordKind} cannot mutate Persona ${JSON.stringify(personaId)} while deletion is pending.`,
    );
  }
  return persona;
}

interface PersonaRoleVersionTransition {
  expectedCurrentRoleVersionId: string;
  nextRoleVersionId: string;
}

/**
 * Constrained Persona update used by runtime and administrative mutations.
 * Generic callers cannot move the immutable Role pin. The settings operation
 * must supply an exact, lock-scoped transition so an incidental whole-record
 * write can never change it.
 */
function updatePersonaRecord(
  value: Persona,
  roleTransition?: PersonaRoleVersionTransition,
): Promise<Persona> {
  const record = parseRecord('Persona', PersonaSchema, value);
  assertSafeCollectionId(record.id);

  return recordMutation(ENDURING_AGENT_COLLECTIONS.personas, record.id, async () => {
    const existing = await getPersona(record.id);
    if (!existing) {
      throw new Error(`Persona ${JSON.stringify(record.id)} does not exist.`);
    }
    if (record.createdAt !== existing.createdAt) {
      throw new Error(`Persona ${JSON.stringify(record.id)} createdAt is immutable.`);
    }
    if (
      record.roleVersionId !== existing.roleVersionId
      && (
        !roleTransition
        || roleTransition.expectedCurrentRoleVersionId !== existing.roleVersionId
        || roleTransition.nextRoleVersionId !== record.roleVersionId
      )
    ) {
      throw new Error(
        `Persona ${JSON.stringify(record.id)} cannot change RoleVersion through updatePersona.`,
      );
    }
    if (!await getRoleVersion(record.roleVersionId)) {
      throw new Error(
        `Persona ${JSON.stringify(record.id)} references missing RoleVersion `
        + `${JSON.stringify(record.roleVersionId)} in this workspace.`,
      );
    }
    await assertValidCoreMemoryItems(record);

    await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.personas, record.id, record);
    return record;
  });
}

/** Runtime-only merge path; the caller already owns the cross-process lock. */
export async function updatePersonaWithinRuntimeLock(
  value: Persona,
  lock: PersonaRuntimeLock,
): Promise<Persona> {
  // Parse and clone before the first await so the caller cannot mutate `id`
  // after capability scope validation but before the durable write.
  const record = parseRecord('Persona', PersonaSchema, value);
  return withIssuedPersonaRuntimeLockOperation(
    lock,
    record.id,
    () => updatePersonaRecord(record),
  );
}

/** Explicit Role-pin transition; callers must already own this Persona's runtime lock. */
export async function updatePersonaRoleVersionWithinRuntimeLock(
  value: Persona,
  transition: PersonaRoleVersionTransition,
  lock: PersonaRuntimeLock,
): Promise<Persona> {
  const record = parseRecord('Persona', PersonaSchema, value);
  assertSafeCollectionId(transition.expectedCurrentRoleVersionId);
  assertSafeCollectionId(transition.nextRoleVersionId);
  return withIssuedPersonaRuntimeLockOperation(
    lock,
    record.id,
    () => updatePersonaRecord(record, transition),
  );
}

/**
 * Administrative/provisioning update. It shares the Persona runtime lock and
 * fails while live work owns the actor, preventing whole-record lost updates.
 */
export function updatePersona(value: Persona): Promise<Persona> {
  const record = parseRecord('Persona', PersonaSchema, value);
  assertSafeCollectionId(record.id);
  return withPersonaRuntimeLock(record.id, async (lock) => {
    await requireWritablePersona(record.id, 'Persona update');
    const [lease, leaseHistory] = await Promise.all([
      getPersonaLease(record.id),
      listPersonaLeaseRecords(record.id),
    ]);
    const liveAcquisition = [lease, ...leaseHistory].find(
      (candidate) => candidate?.status === 'active' && leaseEnd(candidate) > Date.now(),
    );
    if (liveAcquisition) {
      throw new Error(
        `Persona ${JSON.stringify(record.id)} cannot be administratively updated while `
        + `Activity ${JSON.stringify(liveAcquisition.activityId)} holds its lease.`,
      );
    }
    return updatePersonaWithinRuntimeLock(record, lock);
  });
}

async function assertValidCoreMemoryItems(persona: Persona): Promise<void> {
  for (const memoryItemId of persona.coreMemoryItemIds ?? []) {
    // This is intentionally a lock-free point read. createPersona/updatePersona
    // already hold the Persona mutation key; acquiring a Memory mutation key
    // here would invert createMemoryItem's Memory -> Persona reference check.
    const memory = await getMemoryItem(persona.id, memoryItemId);
    if (!memory) {
      throw new Error(
        `Persona ${JSON.stringify(persona.id)} core memory references missing MemoryItem `
        + `${JSON.stringify(memoryItemId)} in this workspace.`,
      );
    }
    if (memory.personaId !== persona.id) {
      throw new Error(
        `Persona ${JSON.stringify(persona.id)} cannot use MemoryItem `
        + `${JSON.stringify(memoryItemId)} owned by another Persona.`,
      );
    }
    if (memory.status !== 'active') {
      throw new Error(
        `Persona ${JSON.stringify(persona.id)} core MemoryItem `
        + `${JSON.stringify(memoryItemId)} must be active.`,
      );
    }
    if (!isConfirmedNote(memory)) {
      throw new Error(
        `Persona ${JSON.stringify(persona.id)} core MemoryItem `
        + `${JSON.stringify(memoryItemId)} must be from the user or an app, or kept by the user.`,
      );
    }
  }
}

export function assertBehaviorRevisionIntegrity(
  record: BehaviorRevision,
  rawRecord: unknown = record,
): void {
  const canonicalSnapshot = snapshotBehaviorFlow(record.flowSnapshot);
  if (canonicalJson(canonicalSnapshot) !== canonicalJson(withoutPerVisitScopesInClosure(record.flowSnapshot))) {
    throw new Error(
      `BehaviorRevision ${JSON.stringify(record.id)} Flow snapshot contains `
      + 'timestamps or derived attachment state.',
    );
  }

  const rawSnapshot = rawRecord
    && typeof rawRecord === 'object'
    && !Array.isArray(rawRecord)
    && Object.prototype.hasOwnProperty.call(rawRecord, 'flowSnapshot')
    ? (rawRecord as { flowSnapshot: unknown }).flowSnapshot
    : record.flowSnapshot;
  const usesLegacyHash = rawSnapshot
    && typeof rawSnapshot === 'object'
    && !Array.isArray(rawSnapshot)
    && Object.prototype.hasOwnProperty.call(rawSnapshot, 'permissionRules');
  if (record.contentHash !== hashLegacyBehaviorFlow(rawSnapshot)
    && (usesLegacyHash || record.contentHash !== hashBehaviorFlow(record.flowSnapshot))) {
    throw new Error(`BehaviorRevision ${JSON.stringify(record.id)} content hash is invalid.`);
  }
  const expectedId = behaviorRevisionId({
    personaId: record.personaId,
    behaviorId: record.behaviorId,
    revision: record.revision,
    contentHash: record.contentHash,
  });
  if (record.id !== expectedId) {
    throw new Error(`BehaviorRevision ${JSON.stringify(record.id)} content-addressed id is invalid.`);
  }
}

export async function getBehaviorRevision(id: string): Promise<BehaviorRevision | null> {
  const record = await getRecord({
    collection: ENDURING_AGENT_COLLECTIONS.behaviorRevisions,
    id,
    recordKind: 'BehaviorRevision',
    schema: BehaviorRevisionSchema,
    validate: assertBehaviorRevisionIntegrity,
  });
  return record;
}

export async function listBehaviorRevisions(personaId?: string): Promise<BehaviorRevision[]> {
  if (personaId !== undefined) assertSafeCollectionId(personaId);
  const records = await listRecords({
    collection: ENDURING_AGENT_COLLECTIONS.behaviorRevisions,
    recordKind: 'BehaviorRevision',
    schema: BehaviorRevisionSchema,
    strict: true,
    concerns: personaId === undefined ? undefined : await mayBelongTo(personaId, revisionOwners),
    validate: assertBehaviorRevisionIntegrity,
  });
  // Revision integrity participates in ownership and ordinal uniqueness. A
  // corrupt record must therefore fail the read closed; skipping it could let
  // a later writer reuse an owner/ordinal that is already present on disk.
  return personaId === undefined
    ? records
    : records.filter((record) => record.personaId === personaId);
}

async function assertBehaviorRevisionReferences(
  record: BehaviorRevision,
  persona: Persona,
): Promise<void> {
  if (record.source.kind === 'role_template') {
    const source = record.source;
    if (source.slotKey !== record.slotKey) {
      throw new Error(
        `BehaviorRevision ${JSON.stringify(record.id)} role-template slot does not match `
        + `its owned slot ${JSON.stringify(record.slotKey)}.`,
      );
    }
    const roleVersion = await getRoleVersion(source.roleVersionId);
    if (!roleVersion) {
      throw new Error(
        `BehaviorRevision ${JSON.stringify(record.id)} references missing RoleVersion `
        + `${JSON.stringify(source.roleVersionId)} in this workspace.`,
      );
    }
    if (persona.roleVersionId !== roleVersion.id) {
      throw new Error(
        `BehaviorRevision ${JSON.stringify(record.id)} cannot use RoleVersion `
        + `${JSON.stringify(roleVersion.id)} because Persona ${JSON.stringify(persona.id)} `
        + `is pinned to ${JSON.stringify(persona.roleVersionId)}.`,
      );
    }
    const slot = roleVersion.behaviorSlots.find(
      (candidate) => candidate.key === source.slotKey,
    );
    if (!slot || slot.flowTemplate.id !== source.templateFlowId) {
      throw new Error(
        `BehaviorRevision ${JSON.stringify(record.id)} does not identify an existing `
        + `RoleVersion slot/template (${JSON.stringify(source.slotKey)}, `
        + `${JSON.stringify(source.templateFlowId)}).`,
      );
    }
    if (!roleTemplateMatchesBehaviorFlow(slot.flowTemplate, record.flowSnapshot)) {
      throw new Error(
        `BehaviorRevision ${JSON.stringify(record.id)} Flow does not match its claimed `
        + `RoleVersion template ${JSON.stringify(source.templateFlowId)}.`,
      );
    }
  }

  if (record.source.kind === 'persona_override' && record.source.parentRevisionId) {
    const parent = await getBehaviorRevision(record.source.parentRevisionId);
    if (!parent) {
      throw new Error(
        `BehaviorRevision ${JSON.stringify(record.id)} references missing parent BehaviorRevision `
        + `${JSON.stringify(record.source.parentRevisionId)} in this workspace.`,
      );
    }
    if (
      parent.personaId !== record.personaId
      || parent.behaviorId !== record.behaviorId
      || parent.slotKey !== record.slotKey
    ) {
      throw new Error(
        `BehaviorRevision ${JSON.stringify(record.id)} parent is owned by another Persona, `
        + 'Behavior, or slot.',
      );
    }
    if (parent.revision >= record.revision) {
      throw new Error(
        `BehaviorRevision ${JSON.stringify(record.id)} parent ordinal must precede `
        + `revision ${record.revision}.`,
      );
    }
  }
}

export function createBehaviorRevision(value: BehaviorRevision): Promise<BehaviorRevision> {
  const record = parseRecord('BehaviorRevision', BehaviorRevisionSchema, value);
  assertSafeCollectionId(record.id);
  assertSafeCollectionId(record.behaviorId);
  assertBehaviorRevisionIntegrity(record);

  return compositeMutation([
    `enduring-agent:${ENDURING_AGENT_COLLECTIONS.behaviorRevisions}/id/${record.id}`,
    `enduring-agent:${ENDURING_AGENT_COLLECTIONS.behaviorRevisions}/behavior/`
      + `${record.behaviorId}`,
  ], async () => {
    const existing = await getBehaviorRevision(record.id);
    if (existing) {
      if (canonicalJson(existing) === canonicalJson(record)) return existing;
      throw new Error(
        `BehaviorRevision ${JSON.stringify(record.id)} already exists with different content `
        + 'and is immutable.',
      );
    }

    const persona = await requireWritablePersona(
      record.personaId,
      `BehaviorRevision ${JSON.stringify(record.id)}`,
    );

    const revisions = await listBehaviorRevisions();
    const behaviorOwner = revisions.find(
      (candidate) => candidate.behaviorId === record.behaviorId,
    );
    if (
      behaviorOwner
      && (
        behaviorOwner.personaId !== record.personaId
        || behaviorOwner.slotKey !== record.slotKey
      )
    ) {
      throw new Error(
        `Behavior ${JSON.stringify(record.behaviorId)} is already owned by another Persona or slot.`,
      );
    }
    const ordinalOwner = revisions.find(
      (candidate) => candidate.behaviorId === record.behaviorId
        && candidate.revision === record.revision,
    );
    if (ordinalOwner) {
      throw new Error(
        `Behavior ${JSON.stringify(record.behaviorId)} already has revision `
        + `${record.revision} at ${JSON.stringify(ordinalOwner.id)}.`,
      );
    }

    const binding = await getBehaviorBinding(record.behaviorId);
    if (
      binding
      && (binding.personaId !== record.personaId || binding.slotKey !== record.slotKey)
    ) {
      throw new Error(
        `Behavior ${JSON.stringify(record.behaviorId)} is already bound to another Persona or slot.`,
      );
    }

    await assertBehaviorRevisionReferences(record, persona);
    await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.behaviorRevisions, record.id, record);
    return record;
  });
}

export function getBehaviorBinding(id: string): Promise<BehaviorBinding | null> {
  return getRecord({
    collection: ENDURING_AGENT_COLLECTIONS.behaviorBindings,
    id,
    recordKind: 'BehaviorBinding',
    schema: BehaviorBindingSchema,
  });
}

export async function listBehaviorBindings(personaId: string): Promise<BehaviorBinding[]> {
  assertSafeCollectionId(personaId);
  const records = await listRecords({
    collection: ENDURING_AGENT_COLLECTIONS.behaviorBindings,
    recordKind: 'BehaviorBinding',
    schema: BehaviorBindingSchema,
    strict: true,
    concerns: await mayBelongTo(personaId, bindingOwners),
  });
  return records.filter((record) => record.personaId === personaId);
}

function assertBindingOwnsRevision(
  binding: BehaviorBinding,
  revision: BehaviorRevision,
): void {
  if (
    revision.personaId !== binding.personaId
    || revision.behaviorId !== binding.id
    || revision.slotKey !== binding.slotKey
  ) {
    throw new Error(
      `BehaviorBinding ${JSON.stringify(binding.id)} cannot activate BehaviorRevision `
      + `${JSON.stringify(revision.id)} because its Persona, behavior, or slot ownership differs.`,
    );
  }
}

export function saveBehaviorBinding(value: BehaviorBinding): Promise<BehaviorBinding> {
  const record = parseRecord('BehaviorBinding', BehaviorBindingSchema, value);
  assertSafeCollectionId(record.id);

  return compositeMutation([
    `enduring-agent:${ENDURING_AGENT_COLLECTIONS.behaviorBindings}/id/${record.id}`,
    `enduring-agent:${ENDURING_AGENT_COLLECTIONS.behaviorBindings}/slot/`
      + `${record.personaId}/${record.slotKey}`,
  ], async () => {
    await requireWritablePersona(
      record.personaId,
      `BehaviorBinding ${JSON.stringify(record.id)}`,
    );

    const revision = await getBehaviorRevision(record.activeRevisionId);
    if (!revision) {
      throw new Error(
        `BehaviorBinding ${JSON.stringify(record.id)} references missing BehaviorRevision `
        + `${JSON.stringify(record.activeRevisionId)} in this workspace.`,
      );
    }
    assertBindingOwnsRevision(record, revision);

    const existing = await getBehaviorBinding(record.id);
    if (
      existing
      && (existing.personaId !== record.personaId || existing.slotKey !== record.slotKey)
    ) {
      throw new Error(
        `BehaviorBinding ${JSON.stringify(record.id)} is already owned by another Persona or slot.`,
      );
    }
    if (existing) {
      if (canonicalJson(existing) === canonicalJson(record)) return existing;
      throw new Error(
        `BehaviorBinding ${JSON.stringify(record.id)} already exists; activation updates require `
        + 'an explicit compare-and-swap operation.',
      );
    }

    const slotOwner = (await listBehaviorBindings(record.personaId)).find(
      (candidate) => candidate.slotKey === record.slotKey,
    );
    if (slotOwner) {
      throw new Error(
        `Persona ${JSON.stringify(record.personaId)} already binds slot `
        + `${JSON.stringify(record.slotKey)} at ${JSON.stringify(slotOwner.id)}.`,
      );
    }

    await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.behaviorBindings, record.id, record);
    return record;
  });
}

/**
 * Atomically install a Role-default BehaviorBinding. If a binding for the same
 * Persona-owned slot already exists, return it without changing its active
 * revision. This makes factory crash recovery unable to roll back a reviewed
 * override that won the race with initialization.
 */
export function createBehaviorBindingIfAbsent(
  value: BehaviorBinding,
): Promise<BehaviorBinding> {
  const record = parseRecord('BehaviorBinding', BehaviorBindingSchema, value);
  assertSafeCollectionId(record.id);

  return compositeMutation([
    `enduring-agent:${ENDURING_AGENT_COLLECTIONS.behaviorBindings}/id/${record.id}`,
    `enduring-agent:${ENDURING_AGENT_COLLECTIONS.behaviorBindings}/slot/`
      + `${record.personaId}/${record.slotKey}`,
  ], async () => {
    await requireWritablePersona(
      record.personaId,
      `BehaviorBinding ${JSON.stringify(record.id)}`,
    );

    const revision = await getBehaviorRevision(record.activeRevisionId);
    if (!revision) {
      throw new Error(
        `BehaviorBinding ${JSON.stringify(record.id)} references missing BehaviorRevision `
        + `${JSON.stringify(record.activeRevisionId)} in this workspace.`,
      );
    }
    assertBindingOwnsRevision(record, revision);

    const existing = await getBehaviorBinding(record.id);
    if (existing) {
      if (existing.personaId !== record.personaId || existing.slotKey !== record.slotKey) {
        throw new Error(
          `BehaviorBinding ${JSON.stringify(record.id)} is already owned by another Persona or slot.`,
        );
      }
      const activeRevision = await getBehaviorRevision(existing.activeRevisionId);
      if (!activeRevision) {
        throw new Error(
          `Existing BehaviorBinding ${JSON.stringify(existing.id)} references missing `
          + `BehaviorRevision ${JSON.stringify(existing.activeRevisionId)}.`,
        );
      }
      assertBindingOwnsRevision(existing, activeRevision);
      return existing;
    }

    const slotOwner = (await listBehaviorBindings(record.personaId)).find(
      (candidate) => candidate.slotKey === record.slotKey,
    );
    if (slotOwner) {
      throw new Error(
        `Persona ${JSON.stringify(record.personaId)} already binds slot `
        + `${JSON.stringify(record.slotKey)} at ${JSON.stringify(slotOwner.id)}.`,
      );
    }

    await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.behaviorBindings, record.id, record);
    return record;
  });
}

export function getBehaviorMaintenanceRun(id: string): Promise<BehaviorMaintenanceRun | null> {
  return getRecord({
    collection: ENDURING_AGENT_COLLECTIONS.behaviorMaintenanceRuns,
    id,
    recordKind: 'BehaviorMaintenanceRun',
    schema: BehaviorMaintenanceRunSchema,
  });
}

const maintenanceRunFacts = collectionIndex(ENDURING_AGENT_COLLECTIONS.behaviorMaintenanceRuns, (run: Partial<BehaviorMaintenanceRun> | null) =>
  run?.personaId && run.state ? { personaId: run.personaId, state: run.state } : undefined);

/** Every message ends with a run, so whoever looks for the few in some state opens only these. */
export async function listBehaviorMaintenanceRunsIn(
  states: ReadonlySet<BehaviorMaintenanceRun['state']>, personaId?: string,
): Promise<BehaviorMaintenanceRun[]> {
  const known = await maintenanceRunFacts.checked();
  const isWanted = (run: Pick<BehaviorMaintenanceRun, 'personaId' | 'state'>) =>
    states.has(run.state) && (personaId === undefined || run.personaId === personaId);
  return (await listRecords({
    collection: ENDURING_AGENT_COLLECTIONS.behaviorMaintenanceRuns,
    recordKind: 'BehaviorMaintenanceRun',
    schema: BehaviorMaintenanceRunSchema,
    strict: true,
    concerns: (id) => { const facts = known.get(id); return !facts || isWanted(facts); },
  })).filter(isWanted);
}

export async function listBehaviorMaintenanceRuns(personaId?: string): Promise<BehaviorMaintenanceRun[]> {
  if (personaId !== undefined) assertSafeCollectionId(personaId);
  const records = await listRecords({
    collection: ENDURING_AGENT_COLLECTIONS.behaviorMaintenanceRuns,
    recordKind: 'BehaviorMaintenanceRun',
    schema: BehaviorMaintenanceRunSchema,
    strict: true,
  });
  return personaId === undefined
    ? records
    : records.filter((record) => record.personaId === personaId);
}

export async function saveBehaviorMaintenanceRun(
  value: BehaviorMaintenanceRun,
): Promise<BehaviorMaintenanceRun> {
  const record = parseRecord(
    'BehaviorMaintenanceRun',
    BehaviorMaintenanceRunSchema,
    value,
  );
  await requireWritablePersona(record.personaId, `BehaviorMaintenanceRun ${JSON.stringify(record.id)}`);
  return saveValidatedRecord({
    collection: ENDURING_AGENT_COLLECTIONS.behaviorMaintenanceRuns,
    recordKind: 'BehaviorMaintenanceRun',
    schema: BehaviorMaintenanceRunSchema,
    value: record,
  });
}

export function getBehaviorOutcomeMetric(id: string): Promise<BehaviorOutcomeMetric | null> {
  return getRecord({
    collection: ENDURING_AGENT_COLLECTIONS.behaviorOutcomeMetrics,
    id,
    recordKind: 'BehaviorOutcomeMetric',
    schema: BehaviorOutcomeMetricSchema,
  });
}

export async function listBehaviorOutcomeMetrics(
  personaId?: string,
): Promise<BehaviorOutcomeMetric[]> {
  if (personaId !== undefined) assertSafeCollectionId(personaId);
  const records = await listRecords({
    collection: ENDURING_AGENT_COLLECTIONS.behaviorOutcomeMetrics,
    recordKind: 'BehaviorOutcomeMetric',
    schema: BehaviorOutcomeMetricSchema,
  });
  return personaId === undefined
    ? records
    : records.filter((record) => record.personaId === personaId);
}

/** Create or replace one outcome metric. Ownership and identity are immutable. */
export function saveBehaviorOutcomeMetric(
  value: BehaviorOutcomeMetric,
): Promise<BehaviorOutcomeMetric> {
  const record = parseRecord('BehaviorOutcomeMetric', BehaviorOutcomeMetricSchema, value);
  return recordMutation(
    ENDURING_AGENT_COLLECTIONS.behaviorOutcomeMetrics,
    record.id,
    async () => {
      const existing = await getBehaviorOutcomeMetric(record.id);
      if (existing) {
        if (
          existing.personaId !== record.personaId
          || existing.proposalId !== record.proposalId
          || existing.createdAt !== record.createdAt
        ) {
          throw new Error(
            `BehaviorOutcomeMetric ${JSON.stringify(record.id)} changed immutable ownership.`,
          );
        }
        if (record.updatedAt < existing.updatedAt) {
          throw new Error(
            `BehaviorOutcomeMetric ${JSON.stringify(record.id)} updatedAt moved backwards.`,
          );
        }
      }
      await saveCollectionItem(
        ENDURING_AGENT_COLLECTIONS.behaviorOutcomeMetrics,
        record.id,
        record,
      );
      return record;
    },
  );
}

/**
 * Serialize read-modify-write on one outcome metric so concurrent terminal
 * Activities cannot lose counter increments. Returning null from `mutate`
 * means "no change" and leaves the stored record untouched.
 */
export function mutateBehaviorOutcomeMetric(
  id: string,
  mutate: (
    current: BehaviorOutcomeMetric,
  ) => BehaviorOutcomeMetric | null | Promise<BehaviorOutcomeMetric | null>,
): Promise<BehaviorOutcomeMetric | null> {
  assertSafeCollectionId(id);
  return recordMutation(ENDURING_AGENT_COLLECTIONS.behaviorOutcomeMetrics, id, async () => {
    const current = await getBehaviorOutcomeMetric(id);
    if (!current) return null;
    const mutated = await mutate(current);
    if (!mutated) return current;
    const record = parseRecord('BehaviorOutcomeMetric', BehaviorOutcomeMetricSchema, mutated);
    if (
      record.id !== current.id
      || record.personaId !== current.personaId
      || record.proposalId !== current.proposalId
      || record.createdAt !== current.createdAt
    ) {
      throw new Error('A BehaviorOutcomeMetric update cannot change its identity or owner.');
    }
    await saveCollectionItem(
      ENDURING_AGENT_COLLECTIONS.behaviorOutcomeMetrics,
      record.id,
      record,
    );
    return record;
  });
}

export function getPersonaActivity(
  personaId: string,
  id: string,
): Promise<PersonaActivity | null> {
  return getRecord({
    collection: ENDURING_AGENT_COLLECTIONS.activities,
    personaId,
    id,
    recordKind: 'PersonaActivity',
    schema: PersonaActivitySchema,
  });
}

export async function listPersonaActivities(
  personaId: string,
  options?: PersonaRecordQueryOptions,
): Promise<PersonaActivity[]> {
  assertSafeCollectionId(personaId);
  return listIndexedPersonaRecords({
    personaId, query: options,
    collection: ENDURING_AGENT_COLLECTIONS.activities,
    recordKind: 'PersonaActivity', schema: PersonaActivitySchema,
    index: await getActivityIndex(personaId),
  });
}

/**
 * Complete workspace-wide Activity scan used only by guarded lease-history pruning.
 * This bypasses the mutable sidecar index but covers both current Persona shards and
 * legacy flat records. The collision-aware storage scan and schema parser fail closed
 * on malformed, mismatched, duplicated, or symlinked entries so an incomplete
 * reference view can never authorize deletion.
 */
export async function listActivitiesStrictForLeasePruning(): Promise<PersonaActivity[]> {
  const values = await listAllShardedCollectionItems<unknown>(
    ENDURING_AGENT_COLLECTIONS.activities,
  );
  return values
    .map(value => parseRecord('PersonaActivity', PersonaActivitySchema, value))
    .sort((left, right) => left.id.localeCompare(right.id));
}

/**
 * Full owner-scoped runtime record scan for guarded absence checks. The strict
 * storage walk rejects malformed or duplicate records instead of trusting a
 * mutable sidecar index.
 */
export async function listPersonaRuntimeRecordsStrict(personaId: string): Promise<{
  activities: PersonaActivity[];
  mailboxItems: PersonaMailboxItem[];
}> {
  assertSafeCollectionId(personaId);
  const [activityValues, mailboxValues] = await Promise.all([
    listShardedCollectionItems<unknown>(ENDURING_AGENT_COLLECTIONS.activities, personaId),
    listShardedCollectionItems<unknown>(ENDURING_AGENT_COLLECTIONS.mailboxItems, personaId),
  ]);
  return {
    activities: activityValues.map(value => parseRecord('PersonaActivity', PersonaActivitySchema, value)),
    mailboxItems: mailboxValues.map(value => parseRecord('PersonaMailboxItem', PersonaMailboxItemSchema, value)),
  };
}

export function savePersonaActivity(value: PersonaActivity): Promise<PersonaActivity> {
  const record = parseRecord('PersonaActivity', PersonaActivitySchema, value);
  return recordMutation(ENDURING_AGENT_COLLECTIONS.activities, record.id, async () => {
    const existing = await getPersonaActivity(record.personaId, record.id);
    if (existing) {
      if (existing.personaId !== record.personaId || existing.createdAt !== record.createdAt) {
        throw new Error('PersonaActivity changed immutable ownership.');
      }
      if (record.updatedAt < existing.updatedAt) {
        throw new Error('PersonaActivity updatedAt moved backwards.');
      }
    }
    await saveIndexedCollectionItem(ENDURING_AGENT_COLLECTIONS.activities, record);
    return record;
  });
}

export function getPersonaWorkItem(
  personaId: string,
  id: string,
): Promise<PersonaWorkItem | null> {
  return getRecord({
    collection: ENDURING_AGENT_COLLECTIONS.workItems,
    personaId,
    id,
    recordKind: 'PersonaWorkItem',
    schema: PersonaWorkItemSchema,
  });
}

export async function listPersonaWorkItems(
  personaId: string,
  options?: PersonaRecordQueryOptions,
): Promise<PersonaWorkItem[]> {
  assertSafeCollectionId(personaId);
  return listIndexedPersonaRecords({
    personaId, query: options,
    collection: ENDURING_AGENT_COLLECTIONS.workItems,
    recordKind: 'PersonaWorkItem', schema: PersonaWorkItemSchema,
    index: await getWorkItemIndex(personaId),
  });
}

export function getPersonaAppGrant(id: string): Promise<PersonaAppGrant | null> {
  return getRecord({
    collection: ENDURING_AGENT_COLLECTIONS.appGrants,
    id,
    recordKind: 'PersonaAppGrant',
    schema: PersonaAppGrantSchema,
  });
}

/** How many apps each Persona that has any may use. */
export async function countAppGrants(): Promise<Record<string, number>> {
  return countBy([...await grantOwners.known()], ([, personaId]) => personaId);
}

export async function listPersonaAppGrants(personaId: string): Promise<PersonaAppGrant[]> {
  assertSafeCollectionId(personaId);
  const records = await listRecords({
    collection: ENDURING_AGENT_COLLECTIONS.appGrants,
    recordKind: 'PersonaAppGrant',
    schema: PersonaAppGrantSchema,
    strict: true,
  });
  return records.filter((record) => record.personaId === personaId);
}

/** Persist one exact named config without creating any Flow/tool binding. */
export function createPersonaAppGrant(value: PersonaAppGrant): Promise<PersonaAppGrant> {
  const record = parseRecord('PersonaAppGrant', PersonaAppGrantSchema, value);
  assertSafeCollectionId(record.id);
  const expectedId = personaAppGrantId(record.personaId, record.mcpServerName);
  if (record.id !== expectedId) {
    throw new Error('PersonaAppGrant id does not match its Persona and MCP config identity.');
  }

  return recordMutation(ENDURING_AGENT_COLLECTIONS.appGrants, record.id, async () => {
    await requireWritablePersona(record.personaId, `PersonaAppGrant ${JSON.stringify(record.id)}`);
    const existing = await getPersonaAppGrant(record.id);
    if (existing) {
      if (
        existing.personaId === record.personaId
        && existing.mcpServerName === record.mcpServerName
      ) return existing;
      throw new Error(`PersonaAppGrant ${JSON.stringify(record.id)} already exists.`);
    }
    await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.appGrants, record.id, record);
    return record;
  });
}

/** Replace the policy on an existing exact Persona/config grant. */
export function updatePersonaAppGrant(value: PersonaAppGrant): Promise<PersonaAppGrant> {
  const record = parseRecord('PersonaAppGrant', PersonaAppGrantSchema, value);
  assertSafeCollectionId(record.id);
  const expectedId = personaAppGrantId(record.personaId, record.mcpServerName);
  if (record.id !== expectedId) {
    throw new Error('PersonaAppGrant id does not match its Persona and MCP config identity.');
  }

  return recordMutation(ENDURING_AGENT_COLLECTIONS.appGrants, record.id, async () => {
    await requireWritablePersona(record.personaId, `PersonaAppGrant ${JSON.stringify(record.id)}`);
    const existing = await getPersonaAppGrant(record.id);
    if (!existing || existing.personaId !== record.personaId) {
      throw new Error(`PersonaAppGrant ${JSON.stringify(record.id)} does not exist.`);
    }
    await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.appGrants, record.id, record);
    return record;
  });
}

export function deletePersonaAppGrantRecord(id: string): Promise<void> {
  assertSafeCollectionId(id);
  return recordMutation(ENDURING_AGENT_COLLECTIONS.appGrants, id, () => (
    deleteCollectionItem(ENDURING_AGENT_COLLECTIONS.appGrants, id)
  ));
}

async function assertValidWorkItemReferences(record: PersonaWorkItem): Promise<void> {
  await requireWritablePersona(record.personaId, `PersonaWorkItem ${JSON.stringify(record.id)}`);
  if (record.createdByActivityId) {
    const activity = await getPersonaActivity(record.personaId, record.createdByActivityId);
    if (!activity || activity.personaId !== record.personaId) {
      throw new Error(
        `PersonaWorkItem ${JSON.stringify(record.id)} references a missing or foreign Activity.`,
      );
    }
  }
  if (record.behaviorRevisionId) {
    const revision = await getBehaviorRevision(record.behaviorRevisionId);
    if (!revision || revision.personaId !== record.personaId) {
      throw new Error(
        `PersonaWorkItem ${JSON.stringify(record.id)} references a missing or foreign BehaviorRevision.`,
      );
    }
  }
  for (const dependencyId of record.dependencyIds) {
    const dependency = await getPersonaWorkItem(record.personaId, dependencyId);
    if (!dependency || dependency.personaId !== record.personaId) {
      throw new Error(
        `PersonaWorkItem ${JSON.stringify(record.id)} references a missing or foreign dependency `
        + `${JSON.stringify(dependencyId)}.`,
      );
    }
  }
}

/** Mutable WorkItem persistence. Runtime/API services provide the Persona lock. */
export function savePersonaWorkItem(value: PersonaWorkItem): Promise<PersonaWorkItem> {
  const record = parseRecord('PersonaWorkItem', PersonaWorkItemSchema, value);
  return recordMutation(ENDURING_AGENT_COLLECTIONS.workItems, record.id, async () => {
    const existing = await getPersonaWorkItem(record.personaId, record.id);
    if (existing) {
      if (existing.personaId !== record.personaId || existing.createdAt !== record.createdAt) {
        throw new Error(`PersonaWorkItem ${JSON.stringify(record.id)} changed immutable ownership.`);
      }
      if (record.updatedAt < existing.updatedAt) {
        throw new Error(`PersonaWorkItem ${JSON.stringify(record.id)} updatedAt moved backwards.`);
      }
    }
    await assertValidWorkItemReferences(record);
    await saveIndexedCollectionItem(ENDURING_AGENT_COLLECTIONS.workItems, record);
    return record;
  });
}

export class BehaviorBindingActivationNotFoundError extends Error {
  constructor(readonly recordKind: 'BehaviorBinding' | 'BehaviorRevision', readonly recordId: string) {
    super(`${recordKind} ${JSON.stringify(recordId)} was not found.`);
    this.name = 'BehaviorBindingActivationNotFoundError';
  }
}

export class BehaviorBindingActivationConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BehaviorBindingActivationConflictError';
  }
}

/**
 * Atomically move one Persona-owned binding to an existing immutable revision.
 * This is intentionally compare-and-swap only; callers cannot edit revision
 * evidence or activate a revision owned by another Persona/slot.
 */
export function activateBehaviorBindingRevision(options: {
  personaId: string;
  behaviorId: string;
  revisionId: string;
  /** Without it the newest choice counts. */
  expectedActiveRevisionId?: string;
}): Promise<BehaviorBinding> {
  assertSafeCollectionId(options.personaId);
  assertSafeCollectionId(options.behaviorId);
  assertSafeCollectionId(options.revisionId);
  if (options.expectedActiveRevisionId) assertSafeCollectionId(options.expectedActiveRevisionId);

  return compositeMutation([
    `enduring-agent:${ENDURING_AGENT_COLLECTIONS.behaviorBindings}/id/${options.behaviorId}`,
  ], async () => {
    await requireWritablePersona(
      options.personaId,
      `BehaviorBinding ${JSON.stringify(options.behaviorId)} activation`,
    );
    const binding = await getBehaviorBinding(options.behaviorId);
    if (!binding || binding.personaId !== options.personaId) {
      throw new BehaviorBindingActivationNotFoundError('BehaviorBinding', options.behaviorId);
    }
    if (options.expectedActiveRevisionId && binding.activeRevisionId !== options.expectedActiveRevisionId) {
      throw new BehaviorBindingActivationConflictError(
        `BehaviorBinding ${JSON.stringify(binding.id)} changed since it was inspected.`,
      );
    }

    const revision = await getBehaviorRevision(options.revisionId);
    if (!revision) {
      throw new BehaviorBindingActivationNotFoundError('BehaviorRevision', options.revisionId);
    }
    try {
      assertBindingOwnsRevision(binding, revision);
    } catch {
      throw new BehaviorBindingActivationConflictError(
        `BehaviorRevision ${JSON.stringify(revision.id)} does not belong to this Persona Behavior.`,
      );
    }
    if (binding.activeRevisionId === revision.id) return binding;

    const next = BehaviorBindingSchema.parse({
      ...binding,
      activeRevisionId: revision.id,
      updatedAt: Math.max(Date.now(), binding.updatedAt + 1),
    });
    await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.behaviorBindings, next.id, next);
    return next;
  });
}

export function deletePersonaWorkItemRecord(personaId: string, id: string): Promise<void> {
  assertSafeCollectionId(personaId);
  assertSafeCollectionId(id);
  return recordMutation(ENDURING_AGENT_COLLECTIONS.workItems, id, async () => {
    await deleteIndexedCollectionItem(ENDURING_AGENT_COLLECTIONS.workItems, personaId, id);
  });
}

export function getMemoryItem(personaId: string, id: string): Promise<MemoryItem | null> {
  return getRecord({
    collection: ENDURING_AGENT_COLLECTIONS.memoryItems,
    personaId,
    id,
    recordKind: 'MemoryItem',
    schema: MemoryItemSchema,
  });
}

export async function listMemoryItems(
  personaId: string,
  options?: PersonaRecordQueryOptions,
): Promise<MemoryItem[]> {
  assertSafeCollectionId(personaId);
  return listIndexedPersonaRecords({
    personaId, query: options,
    collection: ENDURING_AGENT_COLLECTIONS.memoryItems,
    recordKind: 'MemoryItem', schema: MemoryItemSchema,
    index: await getMemoryIndex(personaId), tolerant: true,
  });
}

export async function createMemoryItem(record: MemoryItem): Promise<MemoryItem> {
  const created = await createOrReturnIdenticalRecord({
    collection: ENDURING_AGENT_COLLECTIONS.memoryItems,
    recordKind: 'MemoryItem',
    schema: MemoryItemSchema,
    value: record,
    immutable: false,
    personaId: record.personaId,
    validateReferences: async (candidate) => {
      await requireWritablePersona(
        candidate.personaId,
        `MemoryItem ${JSON.stringify(candidate.id)}`,
      );
    },
    persist: candidate => saveIndexedCollectionItem(
      ENDURING_AGENT_COLLECTIONS.memoryItems,
      candidate,
    ),
  });
  return created;
}

async function assertValidMemoryReferences(record: MemoryItem, savedTogether: ReadonlySet<string>): Promise<void> {
  await requireWritablePersona(record.personaId, `MemoryItem ${JSON.stringify(record.id)}`);
  for (const relatedId of new Set([
    ...(record.supersedes ?? []),
    ...(record.conflictsWith ?? []),
    ...(record.conflictResolutions?.flatMap(audit => audit.memoryIds) ?? []),
    ...(record.backfillMerge?.memberIds ?? []),
    ...(record.backfillMergedInto ? [record.backfillMergedInto] : []),
  ])) {
    if (savedTogether.has(relatedId)) continue;
    const related = await getMemoryItem(record.personaId, relatedId);
    if (!related || related.personaId !== record.personaId) {
      throw new Error(
        `MemoryItem ${JSON.stringify(record.id)} references missing or foreign MemoryItem `
        + `${JSON.stringify(relatedId)}.`,
      );
    }
  }
}

/** Mutable lifecycle persistence; semantic corrections still create a successor item. */
export async function saveMemoryItem(value: MemoryItem): Promise<MemoryItem> {
  const [saved] = await saveMemoryItems(value.personaId, [value]);
  return saved;
}

/** Save several notes of one Persona with a single rewrite of the memory index. */
export async function saveMemoryItems(
  personaId: string,
  values: readonly MemoryItem[],
): Promise<MemoryItem[]> {
  if (values.length === 0) return [];
  const records = values.map((value) => {
    // expiresAt is the candidate-review deadline, and the schema rejects it on any
    // other status. Every lifecycle transition spreads the prior record
    // (`{ ...item, status: 'active' }`), so the stamp would otherwise ride along
    // and make activating, promoting, forgetting, or superseding an expiring
    // candidate fail validation. Retire the deadline with the candidacy it belongs
    // to, here at the one choke point every transition passes through.
    const { expiresAt, ...rest } = value;
    return parseRecord('MemoryItem', MemoryItemSchema, value.status === 'candidate' && expiresAt !== undefined
      ? value
      : rest);
  });
  for (const { id } of records) assertSafeCollectionId(id);
  const keys = records.map(({ id }) => `enduring-agent:${ENDURING_AGENT_COLLECTIONS.memoryItems}/${id}`);
  const savedTogether = new Set(records.map(({ id }) => id));
  return compositeMutation(keys, async () => {
    await Promise.all(records.map(async (record) => {
      const existing = await getMemoryItem(personaId, record.id);
      if (existing) {
        if (existing.personaId !== record.personaId || existing.createdAt !== record.createdAt) {
          throw new Error(`MemoryItem ${JSON.stringify(record.id)} changed immutable ownership.`);
        }
        if (record.updatedAt < existing.updatedAt) {
          throw new Error(`MemoryItem ${JSON.stringify(record.id)} updatedAt moved backwards.`);
        }
      }
      await assertValidMemoryReferences(record, savedTogether);
    }));
    await saveIndexedCollectionItems(ENDURING_AGENT_COLLECTIONS.memoryItems, personaId, records);
    return records;
  });
}

export function getPersonaMailboxItem(
  personaId: string,
  id: string,
): Promise<PersonaMailboxItem | null> {
  return getRecord({
    collection: ENDURING_AGENT_COLLECTIONS.mailboxItems,
    personaId,
    id,
    recordKind: 'PersonaMailboxItem',
    schema: PersonaMailboxItemSchema,
  });
}

export async function listPersonaMailboxItems(
  personaId: string,
  options?: PersonaRecordQueryOptions,
): Promise<PersonaMailboxItem[]> {
  assertSafeCollectionId(personaId);
  return listIndexedPersonaRecords({
    personaId, query: options,
    collection: ENDURING_AGENT_COLLECTIONS.mailboxItems,
    recordKind: 'PersonaMailboxItem', schema: PersonaMailboxItemSchema,
    index: await getMailboxIndex(personaId),
  });
}

export function savePersonaMailboxItem(value: PersonaMailboxItem): Promise<PersonaMailboxItem> {
  const record = parseRecord('PersonaMailboxItem', PersonaMailboxItemSchema, value);
  return recordMutation(ENDURING_AGENT_COLLECTIONS.mailboxItems, record.id, async () => {
    const existing = await getPersonaMailboxItem(record.personaId, record.id);
    if (existing) {
      if (existing.personaId !== record.personaId || existing.createdAt !== record.createdAt) {
        throw new Error('PersonaMailboxItem changed immutable ownership.');
      }
      if (record.updatedAt < existing.updatedAt) {
        throw new Error('PersonaMailboxItem updatedAt moved backwards.');
      }
    }
    await saveIndexedCollectionItem(ENDURING_AGENT_COLLECTIONS.mailboxItems, record);
    return record;
  });
}

/**
 * A lease is looked up by Persona ownership rather than by a caller-provided
 * lease id. The at-most-one invariant is checked even though lease mutation is
 * intentionally deferred to the fenced runtime service.
 */
export async function getPersonaLease(personaId: string): Promise<PersonaLease | null> {
  assertSafeCollectionId(personaId);
  const value = await loadCollectionItem<unknown | null>(
    ENDURING_AGENT_COLLECTIONS.leases,
    personaId,
    null,
  );
  if (value === null) return null;

  const lease = parseRecord('PersonaLease', PersonaLeaseSchema, value);
  if (lease.personaId !== personaId) {
    throw new Error(
      `PersonaLease stored for Persona ${JSON.stringify(personaId)} is owned by `
      + `${JSON.stringify(lease.personaId)}.`,
    );
  }
  if (lease.workspaceId !== getCurrentWorkspace()) {
    throw new Error(
      `PersonaLease ${JSON.stringify(lease.id)} belongs to workspace `
      + `${JSON.stringify(lease.workspaceId)}, not ${JSON.stringify(getCurrentWorkspace())}.`,
    );
  }
  return lease;
}

/** Resolve the durable acquisition record referenced by PersonaActivity.leaseId. */
export async function getPersonaLeaseRecord(personaId: string, id: string): Promise<PersonaLease | null> {
  const record = await getRecord({
    collection: ENDURING_AGENT_COLLECTIONS.leaseHistory,
    personaId,
    id,
    recordKind: 'PersonaLease',
    schema: PersonaLeaseSchema,
  });
  if (!record) return null;
  if (record.workspaceId !== getCurrentWorkspace()) {
    throw new Error(
      `PersonaLease ${JSON.stringify(record.id)} belongs to workspace `
      + `${JSON.stringify(record.workspaceId)}, not `
      + `${JSON.stringify(getCurrentWorkspace())}.`,
    );
  }
  if (!(await getLeaseHistoryIndex(record.personaId)).entries.some(entry => entry.id === id)) {
    await syncIndexEntry(ENDURING_AGENT_COLLECTIONS.leaseHistory, record);
  }
  return record;
}

export async function listPersonaLeaseRecords(
  personaId: string,
  options?: PersonaRecordQueryOptions,
): Promise<PersonaLease[]> {
  assertSafeCollectionId(personaId);
  const records = await listIndexedPersonaRecords({
    personaId,
    query: options,
    collection: ENDURING_AGENT_COLLECTIONS.leaseHistory,
    recordKind: 'PersonaLease',
    schema: PersonaLeaseSchema,
    index: await getLeaseHistoryIndex(personaId),
  });
  for (const record of records) {
    if (record.workspaceId !== getCurrentWorkspace()) {
      throw new Error(
        `PersonaLease ${JSON.stringify(record.id)} belongs to workspace `
        + `${JSON.stringify(record.workspaceId)}, not ${JSON.stringify(getCurrentWorkspace())}.`,
      );
    }
  }
  return records.sort((left, right) => left.id.localeCompare(right.id));
}

export function savePersonaLease(value: PersonaLease): Promise<PersonaLease> {
  const record = parseRecord('PersonaLease', PersonaLeaseSchema, value);
  return recordMutation(ENDURING_AGENT_COLLECTIONS.leaseHistory, record.id, async () => {
    const existing = await getPersonaLeaseRecord(record.personaId, record.id);
    if (existing) {
      if (existing.personaId !== record.personaId || existing.acquiredAt !== record.acquiredAt) {
        throw new Error('PersonaLease changed immutable ownership.');
      }
      if (record.renewedAt < existing.renewedAt) {
        throw new Error('PersonaLease renewedAt moved backwards.');
      }
    }
    await saveIndexedCollectionItem(ENDURING_AGENT_COLLECTIONS.leaseHistory, record);
    return record;
  });
}

/**
 * Narrow, retry-safe deletion primitive for guarded lease-history pruning.
 * The caller supplies the exact record selected under the Persona runtime lock;
 * disappearance or mutation before deletion is surfaced and stops the sweep.
 */
export function deletePersonaLeaseRecord(expected: PersonaLease): Promise<void> {
  const record = parseRecord('PersonaLease', PersonaLeaseSchema, expected);
  return recordMutation(ENDURING_AGENT_COLLECTIONS.leaseHistory, record.id, async () => {
    const current = await getPersonaLeaseRecord(record.personaId, record.id);
    if (!current) {
      throw new Error('PersonaLease disappeared before guarded pruning completed.');
    }
    if (
      current.personaId !== record.personaId
      || current.workspaceId !== getCurrentWorkspace()
      || JSON.stringify(current) !== JSON.stringify(record)
    ) {
      throw new Error('PersonaLease changed before guarded pruning completed.');
    }
    await deleteIndexedCollectionItem(
      ENDURING_AGENT_COLLECTIONS.leaseHistory,
      record.personaId,
      record.id,
    );
  });
}

export interface PersonaBundle {
  persona: Persona;
  roleVersion: RoleVersion;
  behaviorBindings: BehaviorBinding[];
  /** Complete immutable revision history for inspectability and rollback. */
  behaviorRevisions: BehaviorRevision[];
  /** Direct-device grants only; never merged into Behavior execution authority. */
  appGrants: PersonaAppGrant[];
  memoryItems: MemoryItem[];
  workItems: PersonaWorkItem[];
  activities: PersonaActivity[];
  mailboxItems: PersonaMailboxItem[];
  /** Inspection-only state; deliberately omits the opaque holder capability. */
  lease: PersonaLeaseInspection | null;
}

/** Who a Persona is and what it can do. */
export type PersonaSetup = Pick<PersonaBundle, 'persona' | 'roleVersion' | 'behaviorBindings' | 'behaviorRevisions'>;

export type PersonaLeaseInspection = Omit<PersonaLease, 'id' | 'holderId'>;

export function inspectPersonaLease(lease: PersonaLease | null): PersonaLeaseInspection | null {
  if (!lease) return null;
  const { id: _id, holderId: _holderId, ...inspection } = lease;
  return inspection;
}

export async function getPersonaSetup(personaId: string): Promise<PersonaSetup | null> {
  assertSafeCollectionId(personaId);
  const persona = await getPersona(personaId);
  if (!persona) return null;

  const [
    roleVersion,
    behaviorBindings,
    behaviorRevisions,
  ] = await Promise.all([
    getRoleVersion(persona.roleVersionId),
    listBehaviorBindings(personaId),
    listBehaviorRevisions(personaId),
  ]);

  if (!roleVersion) {
    throw new Error(
      `Persona ${JSON.stringify(persona.id)} references missing RoleVersion `
      + `${JSON.stringify(persona.roleVersionId)} in this workspace.`,
    );
  }

  await Promise.all(behaviorBindings.map(async (binding) => {
    const revision = await getBehaviorRevision(binding.activeRevisionId);
    if (!revision) {
      throw new Error(
        `BehaviorBinding ${JSON.stringify(binding.id)} references missing BehaviorRevision `
        + `${JSON.stringify(binding.activeRevisionId)} in this workspace.`,
      );
    }
    assertBindingOwnsRevision(binding, revision);
  }));

  return {
    persona,
    roleVersion,
    behaviorBindings,
    behaviorRevisions: behaviorRevisions.sort((left, right) => (
      left.slotKey.localeCompare(right.slotKey)
      || right.revision - left.revision
      || left.id.localeCompare(right.id)
    )),
  };
}

export async function listPersonaBundle(personaId: string): Promise<PersonaBundle | null> {
  const setup = await getPersonaSetup(personaId);
  if (!setup) return null;
  const [appGrants, memoryItems, workItems, activities, mailboxItems, lease] = await Promise.all([
    listPersonaAppGrants(personaId),
    listMemoryItems(personaId),
    listPersonaWorkItems(personaId),
    listPersonaActivities(personaId),
    listPersonaMailboxItems(personaId),
    getPersonaLease(personaId),
  ]);
  return {
    ...setup,
    appGrants: appGrants.sort((left, right) => (
      left.mcpServerName.localeCompare(right.mcpServerName) || left.id.localeCompare(right.id)
    )),
    memoryItems,
    workItems,
    activities,
    mailboxItems,
    lease: inspectPersonaLease(lease),
  };
}
