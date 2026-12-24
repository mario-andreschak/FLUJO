import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import applicationPackage from '../../../../package.json';
import { chatFileLines } from '@/backend/services/backups/chatFile';
import { isDiskFull } from '@/backend/services/backups/layout';
import { LeftOutList } from '@/backend/services/backups/leftOut';
import { openResumableZip } from '@/backend/services/backups/resumableZip';
import { whileWritersWait } from '@/backend/services/workspace/whileWritersWait';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { sleep } from '@/backend/utils/sleep';
import {
  CONVERSATION_FILE_FOLDERS,
  conversationIdFromPortableStateFile,
  portableConversation,
  portableConversationMessageFiles,
  portableConversationStateFiles,
} from '@/backend/execution/flow/conversationFiles';
import { isArchived } from '@/backend/execution/flow/modelTurnOldFiles';
import { AGENTS_SELECTION, type LeftOut } from '@/shared/types/backup';
import { EnduringAgentIdSchema } from '@/shared/types/enduringAgent';
import { abortable } from '@/utils/abortable';
import { PERSONA_SHARDED_COLLECTIONS } from '@/utils/storage/backend';
import { isNotThere } from '@/utils/transientFileRetry';
import { getCurrentWorkspace, getWorkspaceDataDir } from '@/utils/workspace';
import { ENDURING_AGENT_COLLECTIONS as c } from './collections';
import { homeFiles, openHomeFile, type HomeFile } from './personaHomeFiles';
import {
  createPersonaRecoveryManifest, inspectPersonaRecoveryFiles, parsePersonaRecoveryJson,
  PERSONA_RECOVERY_MANIFEST, readPersonaRecoveryChat, type PersonaRecoveryManifest,
} from './personaRecoveryArchive';
import { PersonaRecoveryChangedError, PersonaRecoveryError } from './personaRecoveryError';
import { PersonaRecoveryFileReader, type PersonaRecoverySource } from './personaRecoveryFiles';
import { validatePersonaRecoveryGraph, type PersonaRecoveryRecordInput } from './personaRecoveryGraph';
import { PERSONA_RECOVERY_ORIGIN_PATH } from './personaRecoveryOrigins';
import { PERSONA_RECOVERY_RECORD_SPECS } from './personaRecoveryRecords';
import { personaRecoveryBytes, personaRecoveryFile, PersonaRecoveryPaths } from './personaRecoveryZip';
import { getPersonaFilesystemClock } from './runtimeClock';

const sharded = new Set<string>(PERSONA_SHARDED_COLLECTIONS);
const id = (value: unknown) => EnduringAgentIdSchema.parse(value);
/** When files change this often while they are read, everybody waits until they are. */
const LOOKS_WHILE_OTHERS_WORK = 2;
const LOOK_AGAIN_MS = 1_000;
const HOME = 'home/';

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
type Inspected = Pick<Awaited<ReturnType<typeof inspectPersonaRecoveryFiles>>, 'counts' | 'requiredModelIds' | 'requiredAppNames'>;
/** One moment of the workspace with everything but the homes. It stays valid while the homes are added. */
interface Moment extends Inspected { generation: number; capturedAt: number; personaIds: string[]; weight: number }
interface Collected { generation: number; files: PersonaRecoverySource[]; personaIds: string[] }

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
async function collect(families: Map<string, ChatFamily>, generation: number, signal?: AbortSignal): Promise<Collected> {
  const reader = new PersonaRecoveryFileReader(getWorkspaceDataDir(), { signal });
  const files = new Map<string, PersonaRecoverySource>();
  const add = (file: PersonaRecoverySource) => { files.set(file.path, file); };
  const addIfThere = (file: PersonaRecoverySource | undefined) => { if (file) add(file); };
  addIfThere(await reader.file('db/persona-recovery/origin.json', PERSONA_RECOVERY_ORIGIN_PATH));
  addIfThere(await reader.file('db/persona-recovery/source.zip', 'evidence/recovery-source.zip'));

  const stored: Array<PersonaRecoveryRecordInput & { name: string; bytes: Buffer; value: Record<string, unknown> }> = [];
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
      stored.push({ collection, storageId, value, name, bytes });
    }
  }
  const personaIds = new Set(stored.filter(({ collection }) => collection === c.personas).map(({ storageId }) => storageId));
  const records: PersonaRecoveryRecordInput[] = [];
  const recordBytes = new Map<string, Buffer>();
  for (const { name, bytes, ...record } of stored) {
    // What belongs to a Persona in the trash stays in the trash.
    if (typeof record.value.personaId === 'string' && !personaIds.has(record.value.personaId)) continue;
    // The storage migration deliberately permits identical flat/shard
    // duplicates. Preserve their exact common bytes once; conflicts fail.
    const previous = recordBytes.get(name);
    if (previous && !previous.equals(bytes)) throw new PersonaRecoveryError(`Conflicting legacy and current Persona recovery records: ${name}`);
    if (previous) continue;
    recordBytes.set(name, bytes);
    records.push(record);
    add(recordSource(name, bytes));
  }
  const graph = validatePersonaRecoveryGraph(records, getCurrentWorkspace());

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

  for (const personaId of personaIds) {
    for (const relative of await reader.scan(`db/persona-runtime-events/${personaId}`)) {
      add(await reader.required(relative, relative.replace('db/persona-runtime-events/', 'evidence/runtime-events/')));
    }
    addIfThere(await reader.file(`db/persona-runtime-events/${personaId}.jsonl`, `evidence/runtime-events/${personaId}/legacy.jsonl`));
  }
  await reader.verifyUnchanged();
  return { generation, files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path)), personaIds: [...personaIds] };
}

type ResumableZip = Awaited<ReturnType<typeof openResumableZip>>;

/** Adds files to the archive and tells how far that is. */
function adding({ zip, keep }: ResumableZip, total: number, begin: number, options: PersonaRecoveryCaptureOptions) {
  let done = begin;
  options.onProgress?.(done, total);
  return async (name: string, weight: number, stamp: string, open: () => Promise<{ size: number; chunks: AsyncIterable<Buffer> } | undefined>) => {
    await options.onFile?.(keep);
    options.signal?.throwIfAborted();
    const before = done;
    if (!zip.has(name)) {
      const hash = createHash('sha256');
      const content = await open();
      const hashed = async function* (chunks: AsyncIterable<Buffer>) {
        for await (const chunk of chunks) {
          hash.update(chunk);
          options.onProgress?.(Math.min(done += chunk.length, before + weight), total);
          yield chunk;
        }
      };
      try {
        if (content) zip.note(await zip.file(name, hashed(content.chunks), { size: content.size }), { stamp, sha256: hash.digest('hex') });
      } finally { done = before; }
    }
    options.onProgress?.(done = before + weight, total);
  };
}

async function addMoment(target: ResumableZip, { generation, files, personaIds }: Collected, options: PersonaRecoveryCaptureOptions): Promise<Moment> {
  const { zip } = target;
  const wanted = new Map(files.map(file => [file.path, file.stamp]));
  if (zip.names().some(name => zip.member(name)!.note?.stamp !== wanted.get(name))) {
    throw new PersonaRecoveryChangedError('Files changed since the backup was interrupted.');
  }
  const { counts, requiredModelIds, requiredAppNames } = await inspectPersonaRecoveryFiles(files, getCurrentWorkspace());
  const weight = files.reduce((sum, file) => sum + file.weight, 0);
  const add = adding(target, weight, 0, options);
  for (const file of files) await add(file.path, file.weight, file.stamp, async () => ({ size: file.weight, chunks: file.chunks() }));
  const moment = { counts, requiredModelIds, requiredAppNames, generation, personaIds, weight, capturedAt: getPersonaFilesystemClock().now() };
  const last = zip.member(files.at(-1)?.path ?? '');
  if (last) zip.note(last, { ...last.note!, moment });
  return moment;
}

/** Programs may go on writing in the homes. Every file is taken as it is when its turn comes. */
async function addHomes(target: ResumableZip, moment: Moment, options: PersonaRecoveryCaptureOptions): Promise<LeftOut[]> {
  const { zip } = target;
  const leftOut = new LeftOutList();
  const skip = (name: string, reason: LeftOut['reason']) => leftOut.add({ selection: AGENTS_SELECTION, name, reason });
  const names = new PersonaRecoveryPaths();
  for (const name of zip.names()) if (name.startsWith(HOME)) names.reserve(name);
  const files: HomeFile[] = [];
  for (const personaId of moment.personaIds) {
    for await (const file of homeFiles(personaId, skip)) {
      try { if (!zip.has(HOME + file.name)) names.reserve(HOME + file.name); } catch { skip(file.name, 'name'); continue; }
      files.push(file);
    }
  }
  const add = adding(target, files.reduce((sum, { size }) => sum + size, moment.weight), moment.weight, options);
  for (const file of files) {
    try { await add(HOME + file.name, file.size, 'home', () => openHomeFile(file)); }
    catch (error) {
      if (options.signal?.aborted || isDiskFull(error)) throw error;
      skip(file.name, 'unreadable');
    }
  }
  return leftOut.entries;
}

async function finish(target: ResumableZip, { counts, requiredModelIds, requiredAppNames, generation, capturedAt }: Moment): Promise<PersonaRecoveryManifest> {
  const { zip } = target;
  const files = zip.names().sort((left, right) => left.localeCompare(right)).map(name => {
    const { size, note } = zip.member(name)!;
    return { path: name, bytes: size, sha256: note!.sha256 };
  });
  const home = files.filter(({ path }) => path.startsWith(HOME)).length;
  const manifest = createPersonaRecoveryManifest({ requiredModelIds, requiredAppNames, counts: home ? { ...counts, home } : counts }, files, {
    sourceWorkspace: getCurrentWorkspace(), applicationVersion: applicationPackage.version, captureId: randomUUID(), generation, capturedAt,
  });
  await zip.file(PERSONA_RECOVERY_MANIFEST, Buffer.from(JSON.stringify(manifest)));
  await zip.finish();
  await target.save();
  return manifest;
}

/**
 * Writes the agents of the selected workspace, with all that belongs to them, into one file while they go on working.
 * Whoever writes in this workspace waits only while the list of files is made. A file that changes before it was read
 * starts the work anew, and a moment in which something is half done is waited out; only what stays wrong in an
 * unchanged way is reported. The HTTP boundary must separately enforce local, unlocked, non-worker access.
 */
export async function capturePersonaRecovery(archive: string, options: PersonaRecoveryCaptureOptions = {}): Promise<{ manifest: PersonaRecoveryManifest; leftOut: LeftOut[]; size: number }> {
  if (isWorkerMode()) throw new PersonaRecoveryError('Persona recovery is unavailable on execution workers.');
  const { signal } = options;
  const journal = options.journal ?? `${archive}.journal`;
  const families = new Map<string, ChatFamily>();
  await lookAtChats(new PersonaRecoveryFileReader(getWorkspaceDataDir(), { signal }), families).catch(error => {
    if (!(error instanceof PersonaRecoveryError) && !isNotThere(error)) throw error;
  });
  const look = (generation: number) => collect(families, generation, signal);
  let refused: string | undefined;
  for (let changes = 0; ;) {
    const target = await openResumableZip(archive, journal);
    try {
      const { zip } = target;
      const moment = zip.names().map(name => zip.member(name)!.note?.moment as Moment | undefined).find(Boolean)
        ?? (changes < LOOKS_WHILE_OTHERS_WORK
          ? await addMoment(target, await whileWritersWait(look, { signal }), options)
          : await whileWritersWait(async generation => addMoment(target, await look(generation), options), { signal }));
      const leftOut = await addHomes(target, moment, options);
      const manifest = await finish(target, moment);
      await fs.rm(journal, { force: true });
      return { manifest, leftOut, size: target.size };
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof PersonaRecoveryChangedError) {
        changes++;
        await fs.rm(journal, { force: true });
      } else if (error instanceof PersonaRecoveryError && error.message !== refused) refused = error.message;
      else throw error;
    } finally {
      await target.close();
      if (!options.journal) await fs.rm(journal, { force: true });
    }
    await abortable(sleep(LOOK_AGAIN_MS), signal);
  }
}
