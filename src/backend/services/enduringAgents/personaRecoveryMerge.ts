import { promises as fs } from 'node:fs';
import path from 'node:path';
import { unmarkConversationDeleted } from '@/backend/execution/flow/cancellation';
import { conversationIdFromPortableStateFile, restoreConversationFile } from '@/backend/execution/flow/conversationFiles';
import { refreshConversationInIndex } from '@/backend/execution/flow/conversationIndex';
import { flowService } from '@/backend/services/flow';
import { atomicWriteWithoutLinks } from '@/backend/services/workspace/backupRestoreFs';
import type { Persona } from '@/shared/types/enduringAgent';
import { deleteCollectionItem, PERSONA_SHARDED_COLLECTIONS, saveCollectionItem } from '@/utils/storage/backend';
import { getCurrentWorkspace, getWorkspaceDataDir } from '@/utils/workspace';
import { ENDURING_AGENT_COLLECTIONS as c } from './collections';
import { personaDeletionTombstoneId } from './ids';
import { saveIndexedCollectionItems, type IndexedCollection, type IndexedRecord } from './indexing';
import { forgetRecoveredPersonaDeletion } from './personaRecoveryOrigins';
import type { PersonaRecoveryPlannedFile, PersonaRecoveryRestorePlan } from './personaRecoveryPlan';
import { withPersonaRuntimeLock } from './runtimeLock';
import { getPersona, getPersonaDeletionTombstone } from './store';

const sharded = new Set<string>(PERSONA_SHARDED_COLLECTIONS);

async function exists(file: string): Promise<boolean> {
  return fs.lstat(file).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
}

/** The Personas of a backup that this workspace still has, or is just erasing. */
export async function personasStillThere(files: readonly PersonaRecoveryPlannedFile[]): Promise<Persona[]> {
  const saved = files.filter((file) => file.path.startsWith(`db/${c.personas}/`))
    .map((file) => JSON.parse(file.bytes.toString('utf8')) as Persona);
  const there = await Promise.all(saved.map(async (persona) => {
    const tombstone = await getPersonaDeletionTombstone(persona.id);
    if (tombstone) return tombstone.status === 'completed' ? null : persona;
    return getPersona(persona.id);
  }));
  return there.filter((persona) => persona !== null);
}

/**
 * Puts a backup into a workspace that is in use: what is there stays as it is, and what is missing comes back.
 * A Persona that is still there keeps everything of its own as it is now. The Personas come last, so a stop in
 * between leaves nothing half usable, and doing it again completes it.
 */
export async function addPersonaRecovery(plan: PersonaRecoveryRestorePlan, signal?: AbortSignal): Promise<{ kept: Persona[] }> {
  const root = getWorkspaceDataDir();
  const kept = await personasStillThere(plan.files);
  const keptIds = new Set(kept.map(({ id }) => id));
  const personas: Persona[] = [];
  const records = new Map<IndexedCollection, Map<string, IndexedRecord[]>>();
  let flowsChanged = false;

  for (const file of plan.files) {
    signal?.throwIfAborted();
    const [, collection, ...rest] = file.path.split('/');
    if (collection === 'persona-recovery' || (file.personaId && keptIds.has(file.personaId))) continue;
    const target = path.join(root, ...file.path.split('/'));
    const isSharded = sharded.has(collection);
    if (await exists(target) || (isSharded && await exists(path.join(root, 'db', collection, rest[1])))) continue;
    const value = () => JSON.parse(file.bytes.toString('utf8'));
    const conversationId = conversationIdFromPortableStateFile(file.path);
    if (conversationId) {
      await restoreConversationFile(conversationId, value());
      unmarkConversationDeleted(conversationId);
      await refreshConversationInIndex(conversationId);
    } else if (collection === c.personas) {
      personas.push(value());
    } else if (isSharded) {
      const shards = records.get(collection as IndexedCollection) ?? new Map<string, IndexedRecord[]>();
      records.set(collection as IndexedCollection, shards);
      shards.set(rest[0], [...shards.get(rest[0]) ?? [], value()]);
    } else if (file.path.startsWith('db/') && rest.length === 1 && rest[0].endsWith('.json')) {
      await saveCollectionItem(collection, rest[0].slice(0, -5), value());
      flowsChanged ||= collection === 'flows';
    } else {
      await atomicWriteWithoutLinks(root, target, file.bytes);
    }
  }
  for (const [collection, shards] of records) {
    for (const [personaId, missing] of shards) await saveIndexedCollectionItems(collection, personaId, missing);
  }
  for (const persona of personas) {
    await withPersonaRuntimeLock(persona.id, async () => {
      await deleteCollectionItem(c.deletionTombstones, personaDeletionTombstoneId(getCurrentWorkspace(), persona.id));
      await forgetRecoveredPersonaDeletion(persona.id);
      await saveCollectionItem(c.personas, persona.id, persona);
    });
  }
  if (flowsChanged) await flowService.reloadFlows();
  return { kept };
}
