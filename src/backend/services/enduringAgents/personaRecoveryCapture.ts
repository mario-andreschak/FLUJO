import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import applicationPackage from '../../../../package.json';
import { chatFileLines } from '@/backend/services/backups/chatFile';
import { LeftOutList } from '@/backend/services/backups/leftOut';
import { openResumableZip } from '@/backend/services/backups/resumableZip';
import { whileWritersWait } from '@/backend/services/workspace/whileWritersWait';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import {
  CONVERSATION_FILE_FOLDERS,
  conversationIdFromPortableStateFile,
  portableConversation,
  portableConversationMessageFiles,
  portableConversationStateFiles,
} from '@/backend/execution/flow/conversationFiles';
import { isArchived } from '@/backend/execution/flow/modelTurnOldFiles';
import { AGENTS_SELECTION, type LeftOut, type LeftOutReason } from '@/shared/types/backup';
import { EnduringAgentIdSchema } from '@/shared/types/enduringAgent';
import { PERSONA_SHARDED_COLLECTIONS } from '@/utils/storage/backend';
import { isNotThere } from '@/utils/transientFileRetry';
import { getCurrentWorkspace, getWorkspaceDataDir } from '@/utils/workspace';
import { ENDURING_AGENT_COLLECTIONS as c } from './collections';
import {
  createPersonaRecoveryManifest, inspectPersonaRecoveryFiles, isPersonaRecoveryDatabase, parsePersonaRecoveryJson, PERSONA_RECOVERY_MANIFEST,
  readPersonaRecoveryChat, type PersonaRecoveryManifest,
} from './personaRecoveryArchive';
import { PersonaRecoveryChangedError, PersonaRecoveryError } from './personaRecoveryError';
import { PersonaRecoveryFileReader, type PersonaRecoverySource } from './personaRecoveryFiles';
import { validatePersonaRecoveryGraph } from './personaRecoveryGraph';
import { PERSONA_RECOVERY_ORIGIN_PATH } from './personaRecoveryOrigins';
import { PERSONA_RECOVERY_RECORD_SPECS } from './personaRecoveryRecords';
import { personaRecoveryBytes, personaRecoveryFile, PersonaRecoveryPaths } from './personaRecoveryZip';
import { getPersonaFilesystemClock } from './runtimeClock';

const sharded = new Set<string>(PERSONA_SHARDED_COLLECTIONS);
const id = (value: unknown) => EnduringAgentIdSchema.parse(value);
/** When files change this often while they are read, everybody waits until they are. */
const LOOKS_WHILE_OTHERS_WORK = 2;

export interface PersonaRecoveryCaptureOptions {
  signal?: AbortSignal;
  onProgress?: (bytesDone: number, bytesTotal: number) => void;
  /** With this file the work goes on after an interruption where `keep` was last called. */
  journal?: string;
  /** Called again and again between two files. */
  onFile?: (keep: () => Promise<void>) => Promise<void>;
}

/** What says that chats belong together, and to an agent. */
interface ChatFamily { stamp: string; relatives: string[]; ofAgent: boolean }
interface Collected { generation: number; files: PersonaRecoverySource[]; leftOut: LeftOut[] }

function recordSource(path: string, bytes: Buffer): PersonaRecoverySource {
  return { ...personaRecoveryFile(path, bytes), weight: bytes.length, stamp: createHash('sha256').update(bytes).digest('hex') };
}

async function lookAtChats(reader: PersonaRecoveryFileReader, families: Map<string, ChatFamily>): Promise<Map<string, PersonaRecoverySource>> {
  const chats = new Map<string, PersonaRecoverySource>();
  for (const relative of await reader.scan(portableConversationStateFiles())) {
    const storedConversationId = conversationIdFromPortableStateFile(relative);
    if (!storedConversationId) throw new PersonaRecoveryError('Unsupported conversation storage layout.');
    const conversationId = id(storedConversationId);
    const state = await reader.required(relative, `conversations/${conversationId}.json`);
    chats.set(conversationId, state);
    if (families.get(conversationId)?.stamp === state.stamp) continue;
    const value = await readPersonaRecoveryChat(state);
    families.set(conversationId, {
      stamp: state.stamp,
      relatives: [value.parentConversationId, value.rootConversationId].filter(parent => parent !== undefined && parent !== null).map(id),
      ofAgent: Boolean(value.personaAttribution || value.personaTargetId || value.personaInstructionContext) || value.personaArchived === true,
    });
  }
  return chats;
}

/** The chats of agents with all chats they are connected to, without unrelated standalone chats. */
function connectedChats(families: ReadonlyMap<string, ChatFamily>, conversationRefs: readonly string[]): string[] {
  const adjacent = new Map<string, Set<string>>();
  const connect = (from: string, to: string) => { adjacent.set(from, (adjacent.get(from) ?? new Set()).add(to)); };
  for (const [conversationId, { relatives }] of families) {
    for (const relative of relatives) { connect(conversationId, relative); connect(relative, conversationId); }
  }
  const selected = new Set([...conversationRefs, ...[...families].filter(([, { ofAgent }]) => ofAgent).map(([conversationId]) => conversationId)]);
  for (const conversationId of selected) for (const relative of adjacent.get(conversationId) ?? []) selected.add(relative);
  return [...selected].sort();
}

/** A chat that is saved in message files is put together into one file, one message after the other. */
async function chatSource(reader: PersonaRecoveryFileReader, conversationId: string, state: PersonaRecoverySource): Promise<PersonaRecoverySource> {
  const parts = await Promise.all((await reader.scan(portableConversationMessageFiles(conversationId))).map(relative => reader.required(relative)));
  if (parts.length === 0) return state;
  const byPath = new Map(parts.map(part => [part.path, part]));
  return {
    path: state.path,
    weight: parts.reduce((sum, { weight }) => sum + weight, state.weight),
    stamp: createHash('sha256').update([state, ...parts].map(({ stamp }) => stamp).join('\n')).digest('hex'),
    async *chunks() {
      const saved = parsePersonaRecoveryJson(await personaRecoveryBytes(state), state.path);
      const { messages = [], ...chat } = await portableConversation(conversationId, saved, async relative => {
        const part = byPath.get(relative);
        return part && personaRecoveryBytes(part);
      });
      yield* chatFileLines(chat, messages as unknown[]);
    },
  };
}

/** Finds all that belongs to the backup without calling stores that migrate on read. Its content is read later. */
async function collect(sourceWorkspace: string, families: Map<string, ChatFamily>, generation: number, signal?: AbortSignal): Promise<Collected> {
  const reader = new PersonaRecoveryFileReader(getWorkspaceDataDir(), { signal });
  const files = new Map<string, PersonaRecoverySource>();
  const leftOut = new LeftOutList();
  const add = (file: PersonaRecoverySource) => { files.set(file.path, file); };
  const addIfThere = (file: PersonaRecoverySource | undefined) => { if (file) add(file); };
  addIfThere(await reader.file('db/persona-recovery/origin.json', PERSONA_RECOVERY_ORIGIN_PATH));
  addIfThere(await reader.file('db/persona-recovery/source.zip', 'evidence/recovery-source.zip'));

  const records = [];
  const recordBytes = new Map<string, Buffer>();
  for (const collection of Object.keys(PERSONA_RECOVERY_RECORD_SPECS)) {
    for (const relative of await reader.scan(`db/${collection}`)) {
      const parts = relative.slice(`db/${collection}/`.length).split('/');
      if (parts.length > (sharded.has(collection) ? 2 : 1) || !parts.at(-1)!.endsWith('.json')) {
        throw new PersonaRecoveryError(`Unsupported Persona storage layout in ${collection}; finish recovery or migration before capture.`);
      }
      const bytes = (await reader.read(relative))!;
      const value = parsePersonaRecoveryJson(bytes, relative);
      const storageId = id(parts.at(-1)!.slice(0, -5));
      if (parts.length === 2 && id(parts[0]) !== value.personaId) throw new PersonaRecoveryError('Persona recovery found a foreign shard owner.');
      const name = sharded.has(collection)
        ? `records/${collection}/${id(value.personaId)}/${storageId}.json`
        : `records/${collection}/${storageId}.json`;
      // The storage migration deliberately permits identical flat/shard
      // duplicates. Preserve their exact common bytes once; conflicts fail.
      const previous = recordBytes.get(name);
      if (previous && !previous.equals(bytes)) throw new PersonaRecoveryError(`Conflicting legacy and current Persona recovery records: ${name}`);
      if (previous) continue;
      recordBytes.set(name, bytes);
      records.push({ collection, storageId, value });
      add(recordSource(name, bytes));
    }
  }
  const graph = validatePersonaRecoveryGraph(records, sourceWorkspace);
  const personaIds = graph.records.filter((record) => record.collection === c.personas).map((record) => record.id);

  // All ordinary Flows in this workspace are included: dynamic callable Flow
  // selection cannot be represented by a static dependency-only traversal.
  const flowIds = new Set<string>();
  for (const relative of await reader.scan('db/flows')) {
    if (!/^db\/flows\/[^/]+\.json$/.test(relative)) throw new PersonaRecoveryError('Unsupported Flow storage layout.');
    flowIds.add(id(relative.slice('db/flows/'.length, -5)));
    add(await reader.required(relative, relative.slice(3)));
  }
  const legacyFlows = await reader.read('db/flows.json');
  if (legacyFlows) {
    let values: unknown;
    try { values = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(legacyFlows)); } catch { throw new PersonaRecoveryError('Invalid legacy Flow storage.'); }
    if (!Array.isArray(values)) throw new PersonaRecoveryError('Invalid legacy Flow collection.');
    for (const value of values) {
      if (!value || typeof value !== 'object') throw new PersonaRecoveryError('Invalid legacy Flow definition.');
      const flowId = id((value as { id: unknown }).id);
      // Concurrent/unfinished legacy migrations must be completed first; a
      // byte-different current definition cannot be silently replaced.
      if (flowIds.has(flowId)) throw new PersonaRecoveryError('Finish the legacy Flow storage migration before Persona recovery capture.');
      flowIds.add(flowId);
      add(recordSource(`flows/${flowId}.json`, Buffer.from(JSON.stringify(value))));
    }
  }
  for (const flowId of flowIds) {
    for (const relative of await reader.scan(`db/flow-versions/${flowId}`)) add(await reader.required(relative, relative.slice(3)));
  }

  const chats = await lookAtChats(reader, families);
  for (const known of families.keys()) if (!chats.has(known)) families.delete(known);
  for (const conversationId of connectedChats(families, graph.conversationRefs)) {
    const state = chats.get(conversationId);
    if (!state) throw new PersonaRecoveryError(`Persona recovery is missing conversation ${conversationId}.`);
    add(await chatSource(reader, conversationId, state));
    for (const [kind, extension] of [[CONVERSATION_FILE_FOLDERS.logs, 'jsonl'], [CONVERSATION_FILE_FOLDERS.summaries, 'json']] as const) {
      addIfThere(await reader.file(`db/${kind}/${conversationId}.${extension}`, `${kind}/${conversationId}.${extension}`));
    }
    const turns = `db/model-turns/${conversationId}`;
    for (const relative of await reader.scan(turns)) {
      if (isArchived(relative.slice(turns.length + 1))) add(await reader.required(relative, relative.slice(3)));
    }
  }

  const homeFiles = new PersonaRecoveryPaths();
  for (const personaId of personaIds) {
    const home = `userdata/personas/${personaId}`;
    const skip = (relative: string, reason: LeftOutReason) => leftOut.add({ selection: AGENTS_SELECTION, name: relative.slice('userdata/personas/'.length), reason });
    for (const relative of await reader.scan(home, link => skip(link, 'link'))) {
      const name = relative.replace('userdata/personas/', 'home/');
      try { homeFiles.reserve(name); } catch { skip(relative, 'name'); continue; }
      const file = await reader.required(relative, name);
      if (await isPersonaRecoveryDatabase(file)) skip(relative, 'database');
      else add(file);
    }
    for (const relative of await reader.scan(`db/persona-runtime-events/${personaId}`)) {
      add(await reader.required(relative, relative.replace('db/persona-runtime-events/', 'evidence/runtime-events/')));
    }
    addIfThere(await reader.file(`db/persona-runtime-events/${personaId}.jsonl`, `evidence/runtime-events/${personaId}/legacy.jsonl`));
  }
  await reader.verifyUnchanged();
  return { generation, files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path)), leftOut: leftOut.entries };
}

type ResumableZip = Awaited<ReturnType<typeof openResumableZip>>;

async function write(target: ResumableZip, sourceWorkspace: string, { generation, files }: Collected, options: PersonaRecoveryCaptureOptions): Promise<PersonaRecoveryManifest> {
  const { zip } = target;
  const total = files.reduce((sum, { weight }) => sum + weight, 0);
  let done = 0;
  options.onProgress?.(done, total);
  const wanted = new Map(files.map(file => [file.path, file.stamp]));
  if (zip.names().some(name => zip.member(name)!.note?.stamp !== wanted.get(name))) {
    throw new PersonaRecoveryChangedError('Files changed since the backup was interrupted.');
  }
  const inspected = await inspectPersonaRecoveryFiles(files, sourceWorkspace);
  const contents: PersonaRecoveryManifest['files'] = [];
  for (const file of files) {
    options.signal?.throwIfAborted();
    await options.onFile?.(target.keep);
    const before = done;
    const hash = createHash('sha256');
    const hashed = async function* () {
      for await (const chunk of file.chunks()) {
        hash.update(chunk);
        options.onProgress?.(Math.min(done += chunk.length, before + file.weight), total);
        yield chunk;
      }
    };
    const member = zip.member(file.path) ?? await zip.file(file.path, hashed(), { size: file.weight });
    member.note ??= { stamp: file.stamp, sha256: hash.digest('hex') };
    contents.push({ path: file.path, bytes: member.size, sha256: member.note.sha256 });
    options.onProgress?.(done = before + file.weight, total);
  }
  const manifest = createPersonaRecoveryManifest(inspected, contents, {
    sourceWorkspace, applicationVersion: applicationPackage.version, captureId: randomUUID(), generation,
    capturedAt: getPersonaFilesystemClock().now(),
  });
  await zip.file(PERSONA_RECOVERY_MANIFEST, Buffer.from(JSON.stringify(manifest)));
  await zip.finish();
  await target.save();
  return manifest;
}

/**
 * Writes the agents of the selected workspace, with all that belongs to them, into one file. Whoever writes in this
 * workspace waits only while the list of files is made. A file that changes before it was read starts the work anew.
 * The HTTP boundary must separately enforce local, unlocked, non-worker access.
 */
export async function capturePersonaRecovery(archive: string, options: PersonaRecoveryCaptureOptions = {}): Promise<{ manifest: PersonaRecoveryManifest; leftOut: LeftOut[]; size: number }> {
  if (isWorkerMode()) throw new PersonaRecoveryError('Persona recovery is unavailable on execution workers.');
  const { signal } = options;
  const sourceWorkspace = getCurrentWorkspace();
  const journal = options.journal ?? `${archive}.journal`;
  const families = new Map<string, ChatFamily>();
  await lookAtChats(new PersonaRecoveryFileReader(getWorkspaceDataDir(), { signal }), families).catch(error => {
    if (!(error instanceof PersonaRecoveryError) && !isNotThere(error)) throw error;
  });
  for (let looks = 1; ; looks++) {
    const target = await openResumableZip(archive, journal);
    const look = (generation: number) => collect(sourceWorkspace, families, generation, signal);
    const finished = async (collected: Collected) => ({ leftOut: collected.leftOut, manifest: await write(target, sourceWorkspace, collected, options), size: target.size });
    try {
      const result = looks <= LOOKS_WHILE_OTHERS_WORK
        ? await finished(await whileWritersWait(look, { signal }))
        : await whileWritersWait(async generation => finished(await look(generation)), { signal });
      await fs.rm(journal, { force: true });
      return result;
    } catch (error) {
      if (!(error instanceof PersonaRecoveryChangedError) || looks > LOOKS_WHILE_OTHERS_WORK) throw error;
    } finally {
      await target.close();
      if (!options.journal) await fs.rm(journal, { force: true });
    }
    await fs.rm(journal, { force: true });
  }
}
