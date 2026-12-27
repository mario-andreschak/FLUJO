import { promises as fs } from 'node:fs';
import path from 'node:path';
import { makeRoomFor } from '@/backend/execution/flow/conversationTrash';
import { CONVERSATION_FILE_FOLDERS, conversationIdFromPortableStateFile, restoreConversationFile } from '@/backend/execution/flow/conversationFiles';
import { refreshConversationInIndex } from '@/backend/execution/flow/conversationIndex';
import { flowService } from '@/backend/services/flow';
import { atomicWriteWithoutLinks } from '@/backend/services/workspace/backupRestoreFs';
import type { Persona } from '@/shared/types/enduringAgent';
import { deleteCollectionItem, PERSONA_SHARDED_COLLECTIONS, saveCollectionItem } from '@/utils/storage/backend';
import { getCurrentWorkspace, getWorkspaceDataDir, withWorkspaceNamespaceMutation } from '@/utils/workspace';
import { ENDURING_AGENT_COLLECTIONS as c } from './collections';
import { personaDeletionTombstoneId } from './ids';
import { saveIndexedCollectionItems, type IndexedCollection, type IndexedRecord } from './indexing';
import { forgetRecoveredPersonaDeletion } from './personaRecoveryOrigins';
import { readPersonaRecoveryChat } from './personaRecoveryArchive';
import type { PersonaRecoveryPlanOptions, PersonaRecoveryPlannedFile, PersonaRecoveryRestorePlan } from './personaRecoveryPlan';
import { noted, personaRecoveryBytes } from './personaRecoveryZip';
import { withPersonaRuntimeLock } from './runtimeLock';
import { getPersona, getPersonaDeletionTombstone } from './store';
import { WHOLE_RECORDS_FOLDER } from './wholeRecords';

const sharded = new Set<string>(PERSONA_SHARDED_COLLECTIONS);

const jsonOf = async <T>(file: PersonaRecoveryPlannedFile) => JSON.parse((await personaRecoveryBytes(file)).toString('utf8')) as T;

const isOfHome = (file: PersonaRecoveryPlannedFile) => file.path.startsWith('userdata/');
const LARGE = ['userdata', ...['model-turns', WHOLE_RECORDS_FOLDER, CONVERSATION_FILE_FOLDERS.logs, CONVERSATION_FILE_FOLDERS.states].map(folder => `db/${folder}`)].map(folder => `${folder}/`);
const isLarge = (file: PersonaRecoveryPlannedFile) => LARGE.some(folder => file.path.startsWith(folder));

async function exists(file: string): Promise<boolean> {
  return fs.lstat(file).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
}

/** The Personas of a backup that this workspace still has, or is just erasing. */
export async function personasStillThere(files: readonly PersonaRecoveryPlannedFile[]): Promise<Persona[]> {
  const saved = await Promise.all(files.filter((file) => file.path.startsWith(`db/${c.personas}/`)).map(jsonOf<Persona>));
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
 * between leaves nothing half usable, and doing it again completes it. Only the small part at the end needs the
 * workspace to stay the way it is; chats and the files of the homes, which can be large, do not.
 */
export async function addPersonaRecovery(plan: PersonaRecoveryRestorePlan, { signal, onProgress }: PersonaRecoveryPlanOptions = {}): Promise<{ kept: Persona[] }> {
  const root = getWorkspaceDataDir();
  const kept = await personasStillThere(plan.files);
  const keptIds = new Set(kept.map(({ id }) => id));
  const personas: Persona[] = [];
  const records = new Map<IndexedCollection, Map<string, IndexedRecord[]>>();
  let flowsChanged = false;
  let done = 0;

  const bringBack = async (file: PersonaRecoveryPlannedFile) => {
    const [, collection, ...rest] = file.path.split('/');
    if (collection === 'persona-recovery' || (file.personaId && keptIds.has(file.personaId))) return;
    const target = path.join(root, ...file.path.split('/'));
    const isSharded = sharded.has(collection);
    const conversationId = conversationIdFromPortableStateFile(file.path);
    if (conversationId) await makeRoomFor(conversationId);
    if (await exists(target) || (isSharded && await exists(path.join(root, 'db', collection, rest[1])))) return;
    if (conversationId) {
      await restoreConversationFile(conversationId, await readPersonaRecoveryChat(file));
      await refreshConversationInIndex(conversationId);
    } else if (collection === c.personas && !isOfHome(file)) {
      personas.push(await jsonOf(file));
    } else if (isSharded) {
      const shards = records.get(collection as IndexedCollection) ?? new Map<string, IndexedRecord[]>();
      records.set(collection as IndexedCollection, shards);
      shards.set(rest[0], [...shards.get(rest[0]) ?? [], await jsonOf(file)]);
    } else if (rest.length === 1 && rest[0].endsWith('.json')) {
      await saveCollectionItem(collection, rest[0].slice(0, -5), await jsonOf(file));
      flowsChanged ||= collection === 'flows';
    } else {
      const before = done;
      await atomicWriteWithoutLinks(root, target, noted(file.chunks(), bytes => onProgress?.(before + bytes, plan.bytes)));
    }
  };
  const bringBackAll = async (files: readonly PersonaRecoveryPlannedFile[]) => {
    for (const file of files) {
      signal?.throwIfAborted();
      await bringBack(file);
      onProgress?.(done += file.size ?? 0, plan.bytes);
    }
  };

  await bringBackAll(plan.files.filter(isLarge));
  await withWorkspaceNamespaceMutation(async () => {
    await bringBackAll(plan.files.filter(file => !isLarge(file)));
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
  });
  return { kept };
}
