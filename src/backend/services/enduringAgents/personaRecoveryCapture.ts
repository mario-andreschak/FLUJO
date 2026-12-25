import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import applicationPackage from '../../../../package.json';
import { chatFileLines } from '@/backend/services/backups/chatFile';
import { isDiskFull } from '@/backend/services/backups/layout';
import { LeftOutList } from '@/backend/services/backups/leftOut';
import { openResumableZip } from '@/backend/services/backups/resumableZip';
import { isTextContent, RoomToCome } from '@/backend/services/backups/roomToCome';
import { createSnapshotFolder } from '@/backend/services/workspace/snapshotInput';
import { whileWritersWait } from '@/backend/services/workspace/whileWritersWait';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { sleep } from '@/backend/utils/sleep';
import {
  CONVERSATION_FILE_FOLDERS,
  portableConversation,
  portableConversationMessageFiles,
  portableConversationStateFile,
} from '@/backend/execution/flow/conversationFiles';
import { listConversationSummaries, openConversationIndex, type ConversationIndexView } from '@/backend/execution/flow/conversationIndex';
import { isArchived } from '@/backend/execution/flow/modelTurnOldFiles';
import { AGENTS_SELECTION, type LeftOut } from '@/shared/types/backup';
import { EnduringAgentIdSchema } from '@/shared/types/enduringAgent';
import { abortable } from '@/utils/abortable';
import { PERSONA_SHARDED_COLLECTIONS } from '@/utils/storage/backend';
import { isNotThere, removeWithRetry } from '@/utils/transientFileRetry';
import { getCurrentWorkspace, getWorkspaceDataDir } from '@/utils/workspace';
import { ENDURING_AGENT_COLLECTIONS as c } from './collections';
import { homeFiles, openHomeFile, type HomeFile } from './personaHomeFiles';
import {
  createPersonaRecoveryManifest, inspectPersonaRecoveryFiles, parsePersonaRecoveryJson,
  PERSONA_RECOVERY_MANIFEST, type PersonaRecoveryManifest,
} from './personaRecoveryArchive';
import { PersonaRecoveryChangedError, PersonaRecoveryError } from './personaRecoveryError';
import { PersonaRecoveryFileReader, type PersonaRecoverySource } from './personaRecoveryFiles';
import { validatePersonaRecoveryGraph, type PersonaRecoveryRecordInput } from './personaRecoveryGraph';
import { PERSONA_RECOVERY_ORIGIN_PATH } from './personaRecoveryOrigins';
import { PERSONA_RECOVERY_RECORD_SPECS } from './personaRecoveryRecords';
import { noted, personaRecoveryBytes, personaRecoveryFile, PersonaRecoveryPaths } from './personaRecoveryZip';
import { getPersonaFilesystemClock } from './runtimeClock';
import { WHOLE_RECORDS_FOLDER } from './wholeRecords';

const sharded = new Set<string>(PERSONA_SHARDED_COLLECTIONS);
const id = (value: unknown) => EnduringAgentIdSchema.parse(value);
const LOOK_AGAIN_MS = 1_000;
const HOME = 'home/';

export interface PersonaRecoveryCaptureOptions {
  signal?: AbortSignal;
  /** `roomToCome` is what the rest will take on the disk. */
  onProgress?: (bytesDone: number, bytesTotal: number, roomToCome: number) => void;
  /** With this file the work goes on after an interruption where `keep` was last called. */
  journal?: string;
  /** Called again and again between two files and within a large one. */
  onFile?: (keep: () => Promise<void>) => Promise<void>;
}

type Inspected = Pick<Awaited<ReturnType<typeof inspectPersonaRecoveryFiles>>, 'counts' | 'requiredModelIds' | 'requiredAppNames'>;
/** One moment of the workspace with everything but the homes. It stays valid while the homes are added. */
interface Moment extends Inspected { generation: number; capturedAt: number; personaIds: string[]; weight: number }
interface Collected { generation: number; files: PersonaRecoverySource[]; personaIds: string[]; stamps: Map<string, string> }
interface Look {
  generation: number;
  signal?: AbortSignal;
  /** What the first look found. Whatever is different by now is copied to `copies` at once. */
  first?: ReadonlyMap<string, string>;
  copies: string;
}
const GROWS = { grows: true };

function recordSource(path: string, bytes: Buffer): PersonaRecoverySource {
  return { ...personaRecoveryFile(path, bytes), weight: bytes.length, changedAt: Infinity, stamp: createHash('sha256').update(bytes).digest('hex') };
}

/** The chats of agents, each with the whole family it belongs to. Other chats are not even looked at. */
function chatsOfAgents(conversationRefs: readonly string[], chats: ConversationIndexView): string[] {
  const selected = new Set(conversationRefs);
  for (const chat of chats.ids()) if (chats.get(chat)?.personaOwned) selected.add(chat);
  for (const chat of selected) {
    const { parentConversationId, rootConversationId } = chats.get(chat) ?? {};
    for (const relative of [parentConversationId, rootConversationId, ...chats.helpersOf(chat)]) if (relative) selected.add(relative);
  }
  return [...selected].map(id).sort();
}

/** A chat that is saved in message files is put together into one file, one message after the other. */
async function chatSource(reader: PersonaRecoveryFileReader, conversationId: string, state: PersonaRecoverySource): Promise<PersonaRecoverySource> {
  const parts = await Promise.all((await reader.scan(portableConversationMessageFiles(conversationId))).map(relative => reader.required(relative)));
  if (parts.length === 0) return state;
  const byPath = new Map(parts.map(part => [part.path, part]));
  return {
    path: state.path,
    weight: parts.reduce((sum, { weight }) => sum + weight, state.weight),
    changedAt: parts.reduce((last, { changedAt }) => Math.max(last, changedAt), state.changedAt),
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

/**
 * Finds all that belongs to the backup without calling stores that migrate on read. Its content is read later, what
 * nobody has touched for the longest time first.
 */
async function collect(chats: ConversationIndexView, { generation, signal, first, copies }: Look): Promise<Collected> {
  const reader = new PersonaRecoveryFileReader(getWorkspaceDataDir(), { signal });
  const files = new Map<string, PersonaRecoverySource>();
  const add = (file: PersonaRecoverySource) => { files.set(file.path, file); };
  const addIfThere = (file: PersonaRecoverySource | undefined) => { if (file) add(file); };
  addIfThere(await reader.file('db/persona-recovery/origin.json', PERSONA_RECOVERY_ORIGIN_PATH));
  addIfThere(await reader.file('db/persona-recovery/source.zip', 'evidence/recovery-source.zip', GROWS));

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

  for (const conversationId of chatsOfAgents(graph.conversationRefs, chats)) {
    const state = await reader.file(portableConversationStateFile(conversationId), `conversations/${conversationId}.json`);
    if (!state) continue;
    add(await chatSource(reader, conversationId, state));
    for (const [kind, extension] of [[CONVERSATION_FILE_FOLDERS.logs, 'jsonl'], [CONVERSATION_FILE_FOLDERS.summaries, 'json']] as const) {
      addIfThere(await reader.file(`db/${kind}/${conversationId}.${extension}`, `${kind}/${conversationId}.${extension}`, { grows: extension === 'jsonl' }));
    }
    const turns = `db/model-turns/${conversationId}`;
    for (const relative of await reader.scan(turns)) {
      if (isArchived(relative.slice(turns.length + 1))) add(await reader.required(relative, relative.slice(3), GROWS));
    }
  }

  for (const personaId of personaIds) {
    for (const relative of await reader.scan(`db/persona-runtime-events/${personaId}`)) {
      add(await reader.required(relative, relative.replace('db/persona-runtime-events/', 'evidence/runtime-events/'), { grows: relative.endsWith('.jsonl') }));
    }
    for (const relative of await reader.scan(`db/${WHOLE_RECORDS_FOLDER}/${personaId}`)) add(await reader.required(relative, relative.slice(3)));
    addIfThere(await reader.file(`db/persona-runtime-events/${personaId}.jsonl`, `evidence/runtime-events/${personaId}/legacy.jsonl`, GROWS));
  }
  if (first) await reader.copyChanged(first, copies);
  await reader.verifyUnchanged();
  const oldestFirst = [...files.values()].sort((a, b) => a.changedAt === b.changedAt ? a.path.localeCompare(b.path) : a.changedAt < b.changedAt ? -1 : 1);
  return { generation, files: oldestFirst, personaIds: [...personaIds], stamps: reader.stamps() };
}

const sorted = (names: string[]) => names.sort((left, right) => left.localeCompare(right));

type ResumableZip = Awaited<ReturnType<typeof openResumableZip>>;

/** Adds files to the archive and tells how far that is. `begin` is the size of what is in it already. */
function adding({ zip, keep }: ResumableZip, files: Array<{ name: string; size: number }>, begin: number, options: PersonaRecoveryCaptureOptions) {
  const isThere = new Set(files.filter(({ name }) => zip.has(name)));
  let done = [...isThere].reduce((sum, { size }) => sum + size, begin);
  const total = files.reduce((sum, { size }) => sum + size, begin);
  const room = new RoomToCome();
  for (const file of files) {
    if (!isThere.has(file)) room.add(file.size, isTextContent(file.name));
    else if (isTextContent(file.name)) room.learn(file.size, zip, [file.name]);
  }
  const tell = () => options.onProgress?.(done, total, room.bytes);
  tell();
  return async (name: string, weight: number, stamp: string, open: () => Promise<{ size: number; chunks: AsyncIterable<Buffer> } | undefined>) => {
    await options.onFile?.(keep);
    options.signal?.throwIfAborted();
    const before = done;
    const isText = isTextContent(name);
    let left = weight;
    const pass = (bytes: number) => { left -= bytes; room.done(bytes, isText); };
    if (!zip.has(name)) {
      const hash = createHash('sha256');
      const content = await open();
      const hashed = async function* (chunks: AsyncIterable<Buffer>) {
        for await (const chunk of chunks) {
          hash.update(chunk);
          done = Math.min(done + chunk.length, before + weight);
          pass(Math.min(chunk.length, left));
          tell();
          await options.onFile?.(keep);
          yield chunk;
        }
      };
      try {
        if (content) zip.note(await zip.file(name, hashed(content.chunks), { size: content.size }), { stamp, sha256: hash.digest('hex') });
      } catch (error) {
        done = before;
        pass(isDiskFull(error) ? left - weight : left);
        tell();
        throw error;
      }
      if (isText) room.learn(weight, zip, [name]);
      pass(left);
      done = before + weight;
    }
    tell();
  };
}

async function addMoment(target: ResumableZip, { generation, files, personaIds }: Collected, options: PersonaRecoveryCaptureOptions): Promise<Moment> {
  const { zip } = target;
  const wanted = new Map(files.map(file => [file.path, file.stamp]));
  const changed = zip.names().find(name => zip.member(name)!.note?.stamp !== wanted.get(name));
  if (changed) await target.dropFrom(changed);
  const weight = files.reduce((sum, file) => sum + file.weight, 0);
  const add = adding(target, files.map(({ path, weight: size }) => ({ name: path, size })), 0, options);
  for (const file of files) await add(file.path, file.weight, file.stamp, async () => ({ size: file.weight, chunks: file.chunks() }));
  const written = sorted(zip.names()).map(path => ({ path, size: zip.member(path)!.size, chunks: () => noted(target.read(path), () => options.signal?.throwIfAborted()) }));
  const { counts, requiredModelIds, requiredAppNames } = await inspectPersonaRecoveryFiles(written, getCurrentWorkspace());
  const moment = { counts, requiredModelIds, requiredAppNames, generation, personaIds, weight, capturedAt: getPersonaFilesystemClock().now() };
  const last = zip.member(zip.names().at(-1) ?? '');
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
  const add = adding(target, files.map(({ name, size }) => ({ name: HOME + name, size })), moment.weight, options);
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
  const files = sorted(zip.names()).map(name => {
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

/** Everything but the homes, as it is at one moment. A file that changes before its turn comes makes that a later moment. */
async function takeMoment(target: ResumableZip, options: PersonaRecoveryCaptureOptions): Promise<Moment> {
  const { signal } = options;
  await listConversationSummaries();
  const chats = await openConversationIndex();
  let first: Map<string, string> | undefined;
  let refused: string | undefined;
  for (;;) {
    const copies = await createSnapshotFolder('agents-backup');
    try {
      const collected = await whileWritersWait(generation => collect(chats, { generation, signal, first, copies }), { signal });
      first ??= collected.stamps;
      return await addMoment(target, collected, options);
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof PersonaRecoveryError) || error.message === refused) throw error;
      if (!(error instanceof PersonaRecoveryChangedError)) refused = error.message;
    } finally { await removeWithRetry(copies); }
    await abortable(sleep(LOOK_AGAIN_MS), signal);
  }
}

/**
 * Writes the agents of the selected workspace, with all that belongs to them, into one file while they go on working.
 * Whoever writes in this workspace waits only while the list of files is made and what the agents work on is copied.
 * When something is half done at that moment it is tried again; only what stays wrong in an unchanged way is reported.
 * The HTTP boundary must separately enforce local, unlocked, non-worker access.
 */
export async function capturePersonaRecovery(archive: string, options: PersonaRecoveryCaptureOptions = {}): Promise<{ manifest: PersonaRecoveryManifest; leftOut: LeftOut[]; size: number }> {
  if (isWorkerMode()) throw new PersonaRecoveryError('Persona recovery is unavailable on execution workers.');
  const journal = options.journal ?? `${archive}.journal`;
  const target = await openResumableZip(archive, journal);
  let isDone = false;
  try {
    const { zip } = target;
    const saved = zip.names().map(name => zip.member(name)!.note?.moment as Moment | undefined).find(Boolean);
    const moment = saved ?? await takeMoment(target, options);
    const leftOut = await addHomes(target, moment, options);
    const manifest = await finish(target, moment);
    isDone = true;
    return { manifest, leftOut, size: target.size };
  } finally {
    await target.close();
    if (isDone || !options.journal) await fs.rm(journal, { force: true });
  }
}
