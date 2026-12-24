import { PersonaRecoveryError, PersonaRecoverySourceChangedError } from './personaRecoveryError';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import applicationPackage from '../../../../package.json';
import { EnduringAgentIdSchema } from '@/shared/types/enduringAgent';
import {
  CONVERSATION_FILE_FOLDERS,
  portableConversation,
  portableConversationStateFile,
} from '@/backend/execution/flow/conversationFiles';
import { listConversationSummaries, openConversationIndex, type ConversationIndexView } from '@/backend/execution/flow/conversationIndex';
import { isArchived } from '@/backend/execution/flow/modelTurnOldFiles';
import { PERSONA_SHARDED_COLLECTIONS } from '@/utils/storage/backend';
import { getCurrentWorkspace, getWorkspaceDataDir } from '@/utils/workspace';
import { withWorkspaceRecoveryCapture } from '@/backend/services/workspace/workspaceMutationGate';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { ENDURING_AGENT_COLLECTIONS as c } from './collections';
import { PERSONA_RECOVERY_RECORD_SPECS } from './personaRecoveryRecords';
import type { PersonaRecoveryRecordInput } from './personaRecoveryGraph';
import { PersonaRecoveryFileReader } from './personaRecoveryFiles';
import {
  createPersonaRecoveryManifest, parsePersonaRecoveryJson, PERSONA_RECOVERY_MANIFEST,
} from './personaRecoveryArchive';
import { encodePersonaRecoveryZip, type PersonaRecoveryZipFile } from './personaRecoveryZip';
import { getPersonaFilesystemClock } from './runtimeClock';
import { PERSONA_RECOVERY_ORIGIN_PATH } from './personaRecoveryOrigins';
import { WHOLE_RECORDS_FOLDER } from './wholeRecords';

const sharded = new Set<string>(PERSONA_SHARDED_COLLECTIONS);
const id = (value: unknown) => EnduringAgentIdSchema.parse(value);

const CAPTURE_AGAIN_MS = 1_000;
const STILL_WRITING = new Set(['WorkspaceSnapshotBusyError', 'WorkspaceSnapshotTimeoutError']);

/**
 * Capture one selected workspace while its Personas go on working. A moment in
 * which something is half done or still being written is waited out; only what
 * stays wrong in an unchanged way is reported.
 */
export async function capturePersonaRecovery({ signal }: { signal?: AbortSignal } = {}) {
  if (isWorkerMode()) throw new PersonaRecoveryError('Persona recovery is unavailable on execution workers.');
  const { manifest, files, leftOut } = await captureWhole(signal);
  return { manifest, leftOut, bytes: await encodePersonaRecoveryZip(files) };
}

async function captureWhole(signal: AbortSignal | undefined) {
  for (let refused: string | undefined;;) {
    try {
      return await captureOnce(signal);
    } catch (error) {
      signal?.throwIfAborted();
      const { name, message } = error as Error;
      if (!STILL_WRITING.has(name) && !(error instanceof PersonaRecoverySourceChangedError)) {
        if (message === refused || !(error instanceof PersonaRecoveryError)) throw error;
        refused = message;
      }
      await delay(CAPTURE_AGAIN_MS, undefined, { signal });
    }
  }
}

type Stored = PersonaRecoveryRecordInput & { name: string; bytes: Buffer; value: Record<string, unknown> };

/** Reads without invoking stores that migrate on read. */
async function readStored(reader: PersonaRecoveryFileReader, chats: ConversationIndexView) {
  const files = new Map<string, Buffer>();
  const add = (name: string, bytes: Buffer) => {
    const previous = files.get(name);
    if (previous && !previous.equals(bytes)) throw new PersonaRecoveryError(`Conflicting legacy and current Persona recovery records: ${name}`);
    files.set(name, bytes);
  };
  const stored: Stored[] = [];
  const origins = await reader.read('db/persona-recovery/origin.json');
  if (origins) add(PERSONA_RECOVERY_ORIGIN_PATH, origins);
  const priorRecovery = await reader.read('db/persona-recovery/source.zip');
  if (priorRecovery) add('evidence/recovery-source.zip', priorRecovery);
  for (const collection of Object.keys(PERSONA_RECOVERY_RECORD_SPECS)) {
    for (const relative of await reader.scan(`db/${collection}`)) {
      const parts = relative.slice(`db/${collection}/`.length).split('/');
      if (parts.length > (sharded.has(collection) ? 2 : 1) || !parts.at(-1)!.endsWith('.json')) {
        throw new PersonaRecoveryError(`Unsupported Persona storage layout in ${collection}; finish recovery or migration before capture.`);
      }
      const bytes = (await reader.read(relative, true))!;
      const value = parsePersonaRecoveryJson(bytes, relative);
      const storageId = id(parts.at(-1)!.slice(0, -5));
      if (parts.length === 2 && id(parts[0]) !== value.personaId) throw new PersonaRecoveryError('Persona recovery found a foreign shard owner.');
      const name = sharded.has(collection)
        ? `records/${collection}/${id(value.personaId)}/${storageId}.json`
        : `records/${collection}/${storageId}.json`;
      stored.push({ collection, storageId, value, name, bytes });
    }
  }
  const personaIds = new Set(stored.filter(({ collection }) => collection === c.personas).map(({ storageId }) => storageId));
  // What belongs to a Persona in the trash stays in the trash.
  const records = stored.filter(({ value }) => typeof value.personaId !== 'string' || personaIds.has(value.personaId));
  // The storage migration deliberately permits identical flat/shard
  // duplicates. Preserve their exact common bytes once; conflicts fail.
  for (const { name, bytes } of records) add(name, bytes);

  // All ordinary Flows in this workspace are included: dynamic callable Flow
  // selection cannot be represented by a static dependency-only traversal.
  for (const relative of await reader.scan('db/flows')) {
    if (!/^db\/flows\/[^/]+\.json$/.test(relative)) throw new PersonaRecoveryError('Unsupported Flow storage layout.');
    add(relative.slice(3), (await reader.read(relative, true))!);
  }
  const legacyFlows = await reader.read('db/flows.json');
  if (legacyFlows) {
    let values: unknown;
    try { values = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(legacyFlows)); } catch { throw new PersonaRecoveryError('Invalid legacy Flow storage.'); }
    if (!Array.isArray(values)) throw new PersonaRecoveryError('Invalid legacy Flow collection.');
    for (const value of values) {
      if (!value || typeof value !== 'object') throw new PersonaRecoveryError('Invalid legacy Flow definition.');
      const name = `flows/${id((value as { id: unknown }).id)}.json`;
      // Concurrent/unfinished legacy migrations must be completed first; a
      // byte-different current definition cannot be silently replaced.
      if (files.has(name)) throw new PersonaRecoveryError('Finish the legacy Flow storage migration before Persona recovery capture.');
      add(name, Buffer.from(JSON.stringify(value)));
    }
  }
  for (const name of [...files.keys()].filter((name) => name.startsWith('flows/'))) {
    const flowId = id(name.slice(6, -5));
    for (const relative of await reader.scan(`db/flow-versions/${flowId}`)) add(relative.slice(3), (await reader.read(relative, true))!);
  }

  for (const conversationId of [...personaChats(records, chats)].sort()) {
    const relative = portableConversationStateFile(conversationId);
    const bytes = await reader.read(relative);
    if (!bytes) continue;
    const value = parsePersonaRecoveryJson(bytes, relative);
    add(`conversations/${conversationId}.json`, value.messageSegments
      ? Buffer.from(JSON.stringify(await portableConversation(conversationId, value, file => reader.read(file))))
      : bytes);
    for (const [kind, extension] of [[CONVERSATION_FILE_FOLDERS.logs, 'jsonl'], [CONVERSATION_FILE_FOLDERS.summaries, 'json']] as const) {
      const kept = await reader.read(`db/${kind}/${conversationId}.${extension}`);
      if (kept) add(`${kind}/${conversationId}.${extension}`, kept);
    }
    const turns = `db/model-turns/${conversationId}`;
    for (const turn of await reader.scan(turns)) {
      if (isArchived(turn.slice(turns.length + 1))) add(turn.slice(3), (await reader.read(turn, true))!);
    }
  }
  for (const personaId of personaIds) {
    for (const relative of await reader.scan(`db/persona-runtime-events/${personaId}`)) {
      add(relative.replace('db/persona-runtime-events/', 'evidence/runtime-events/'), (await reader.read(relative, true))!);
    }
    for (const relative of await reader.scan(`db/${WHOLE_RECORDS_FOLDER}/${personaId}`)) {
      add(relative.slice(3), (await reader.read(relative, true))!);
    }
    const legacy = await reader.read(`db/persona-runtime-events/${personaId}.jsonl`);
    if (legacy) add(`evidence/runtime-events/${personaId}/legacy.jsonl`, legacy);
  }
  return { files, personaIds };
}

/** The chats of Personas, each with the whole family it belongs to. Unrelated chats are not even opened. */
function personaChats(records: readonly Stored[], chats: ConversationIndexView): Set<string> {
  const selected = new Set<string>();
  for (const { collection, value } of records) {
    if (collection === c.activities && typeof value.conversationId === 'string') selected.add(id(value.conversationId));
  }
  for (const chat of chats.ids()) if (chats.get(chat)?.personaOwned) selected.add(chat);
  for (const chat of selected) {
    const summary = chats.get(chat);
    for (const relative of [summary?.parentConversationId, summary?.rootConversationId, ...chats.helpersOf(chat)]) {
      if (relative) selected.add(id(relative));
    }
  }
  return selected;
}

/**
 * The HTTP boundary must separately enforce local, unlocked, non-worker access.
 * Writes wait only while the files that changed since a first reading are read
 * again; everything else happens before or after that.
 */
async function captureOnce(signal: AbortSignal | undefined) {
  const root = getWorkspaceDataDir();
  await listConversationSummaries();
  const chats = await openConversationIndex();
  const before = new PersonaRecoveryFileReader(root, { signal });
  await readStored(before, chats).catch(() => signal?.throwIfAborted());
  const { files, personaIds, generation } = await withWorkspaceRecoveryCapture(async (current) => {
    const reader = new PersonaRecoveryFileReader(root, { signal, before });
    const stored = await readStored(reader, chats);
    await reader.verifyUnchanged();
    return { ...stored, generation: current };
  }, { signal });

  const homes = new PersonaRecoveryFileReader(root, { signal, othersWrite: true });
  for (const personaId of personaIds) {
    for (const relative of await homes.scan(`userdata/personas/${personaId}`)) {
      const bytes = await homes.readWhileOthersWrite(relative);
      if (bytes) files.set(relative.replace('userdata/personas/', 'home/'), bytes);
    }
  }
  const payload: PersonaRecoveryZipFile[] = [...files].map(([name, bytes]) => ({ path: name, bytes }))
    .sort((a, b) => a.path.localeCompare(b.path));
  const manifest = createPersonaRecoveryManifest(payload, {
    sourceWorkspace: getCurrentWorkspace(), applicationVersion: applicationPackage.version, captureId: randomUUID(), generation,
    capturedAt: getPersonaFilesystemClock().now(),
  });
  return {
    manifest, leftOut: homes.leftOut.map((relative) => relative.split('/').slice(3).join('/')),
    files: [...payload, { path: PERSONA_RECOVERY_MANIFEST, bytes: Buffer.from(JSON.stringify(manifest)) }],
  };
}
