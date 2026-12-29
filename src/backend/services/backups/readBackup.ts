import { promises as fs } from 'node:fs';
import path from 'node:path';
import mapValues from 'lodash/mapValues';
import { writeEvenly } from '@/backend/utils/evenWrites';
import { zipMemberChunks, type StoredZipMember, type ZipInput } from '@/backend/utils/zip/zipReader';
import { deletedChatMoved, makeRoomFor, setConversationAside } from '@/backend/execution/flow/conversationTrash';
import { isConversationExecutionLocked, withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { loadConversationFileMetadata } from '@/backend/execution/flow/conversationFiles';
import { restoreConversation } from '@/backend/execution/flow/copyConversation';
import { refreshConversationInIndex } from '@/backend/execution/flow/conversationIndex';
import { isPersonaConversationSnapshot } from '@/backend/execution/flow/personaConversationOwnership';
import type { SharedState } from '@/backend/execution/flow/types';
import { anonymizePersonaConversationState } from '@/backend/services/enduringAgents/personaDeletion';
import { flowService } from '@/backend/services/flow';
import { adoptSavedModelForDefaultAgent, ensureDefaultFlujoAgent } from '@/backend/services/flow/defaultAgent';
import { mayStartHostProgram } from '@/backend/services/accounts/hostAccess';
import { agentAsNow } from '@/backend/services/mcp/appNames';
import { restoreServerConfigs, restoredSharedValues } from '@/backend/services/mcp/serverConfigRestore';
import { decryptApiKey } from '@/backend/services/model/encryption';
import { askingForWhatIsGone } from '@/backend/services/workspace/backupExport';
import { restoreModels } from '@/backend/services/model/restoredModels';
import { restoreRunResourceEntries, restoreRunResourceFile, runResourceFiles } from '@/backend/services/runResources';
import { restoreFolderFromZipLinkSafe } from '@/backend/services/workspace/backupRestoreFs';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { getSchedulerService } from '@/backend/services/scheduler';
import type { AutomationsBack, LeftOut, LeftOutReason, RestoreResponse, RestoreSelectionResult } from '@/shared/types/backup';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { Model } from '@/shared/types/model';
import type { Flow } from '@/shared/types/flow';
import { RUN_RESOURCE_SCHEME, type RunResourceEntry } from '@/shared/types/runResources';
import { StorageKey, type Settings } from '@/shared/types/storage';
import { isEncryptionLocked } from '@/utils/encryption/secure';
import { findStoredCiphertext } from '@/utils/encryption/storedCiphertext';
import { createLogger } from '@/utils/logger';
import { inItemTurn, loadItem, saveItem } from '@/utils/storage/backend';
import { isDiskFull } from '@/utils/transientFileRetry';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { readChatFile } from './chatFile';
import { APPS_FOLDER, CHATS, CHAT_FILES, SHOWN_MESSAGES, STORAGE_KEYS, isRecord } from './layout';
import { LeftOutList } from './leftOut';
import { isSafeId, leftToRestore } from './leftToRestore';
import { openBackup, readJson } from './openBackup';
import { stillNeeded } from './stillNeeded';
import { loadServerConfigs } from '../mcp/config';
import { loadStoredModels } from '../model/storedModels';
import { placesChosen } from '../sharedValues/agreedPlaces';
import type { SavedThings } from '../sharedValues/usedPlaces';

const log = createLogger('backend/services/backups');
const RUN_RESOURCE_KINDS: ReadonlySet<unknown> = new Set<RunResourceEntry['kind']>(['text', 'image', 'audio', 'blob', 'link']);
const LEFT_OUT_REASONS: ReadonlySet<unknown> = new Set<LeftOutReason>(['agent-memory', 'unreadable', 'incomplete', 'missing', 'host-access']);

/** Far enough into a chat's file: its title stands in front of its messages. */
const TITLE_WITHIN = 64 * 1024;
/** The list of a chat's files is written anew when the files since the last time are worth it: as many as it has lines, or fewer large ones. */
const WORTH_A_LINE = 64 * 1024;

/** An entry of the backup that came back, and how much it brought. */
export interface RestoredEntry {
  entry: string;
  selection: string;
  restored: number;
  automations?: AutomationsBack;
}

export interface RestoreRun {
  input: ZipInput;
  selections: readonly string[];
  /** Holds each file while it is unpacked. On the disk of the workspace. */
  unpackTo: string;
  /** The id a chat gets when an agent with memory has a chat with its id here. The same each time. */
  newId: (conversationId: string) => string;
  /** Chats that stay as they are here. */
  keep?: ReadonlySet<string>;
  /** A chat that is here already goes into the trash with this time, and the one from the backup takes its place. */
  asideAt?: number;
  /** What came back before an interruption. Everything else is tried again. */
  before?: readonly RestoredEntry[];
  signal?: AbortSignal;
  /** `roomToCome` is what the rest will take on the disk beyond what is here already. */
  onProgress?: (bytesDone: number, bytesTotal: number, roomToCome: number) => void;
  /** Hears what came back for good, and is called once before the first. */
  onEntry?: (...entries: RestoredEntry[]) => Promise<void> | void;
}

const belongsToAgentMemory = async (id: string) =>
  isPersonaConversationSnapshot(await loadConversationFileMetadata<Record<string, unknown>>(id));

function historyEntryId(entry: unknown): string | undefined {
  return isRecord(entry) ? [entry.conversationId, entry.id].find((id): id is string => typeof id === 'string') : undefined;
}

/**
 * What a file says about an agent with memory has no authority here: a chat it answers comes back to read, and one
 * where somebody else answers by now without it.
 */
function onlyToRead<T>(chat: T): T {
  const state = chat as T & SharedState;
  if (!isPersonaConversationSnapshot(chat) && !state.nextSetup?.fields?.personaTargetId) return chat;
  anonymizePersonaConversationState(state);
  if (!['completed', 'error', 'capped'].includes(String(state.status))) state.status = 'error';
  return state;
}

/** A chat of an agent with memory stays as it is; another restored chat with the same id is added beside it. */
async function historyBesideAgentMemory(restored: unknown, newId: RestoreRun['newId']): Promise<unknown> {
  const existing = await loadItem<unknown>(StorageKey.CHAT_HISTORY, null);
  const kept = (Array.isArray(existing) ? existing : [existing]).filter(isPersonaConversationSnapshot);
  const keptIds = new Set(kept.map(historyEntryId));
  const entries = (await Promise.all((Array.isArray(restored) ? restored : [restored]).map(async entry => {
    const id = historyEntryId(entry);
    if (!id || !(keptIds.has(id) || isSafeId(id) && await belongsToAgentMemory(id))) return [onlyToRead(entry)];
    if (isPersonaConversationSnapshot(entry)) return [];
    return [{ ...entry, [entry.conversationId === id ? 'conversationId' : 'id']: newId(id) }];
  }))).flat();
  return Array.isArray(restored) || kept.length ? [...kept, ...entries] : entries[0];
}

const isSettings = (value: unknown): value is Settings => isRecord(value);

/** What counts for this computer when its own settings cannot be read. */
const STRICTEST: Partial<Settings> = { mcp: { folderAccess: 'always' }, telemetry: { enabled: false } };

/**
 * How far this computer may be reached and which folders apps may use belongs to it, not to a backup. Who turned the
 * daily sign of life off on either one keeps it off.
 */
function withSettingsOfThisComputer(here: Partial<Settings> | null, archived: unknown): unknown {
  if (!isSettings(archived)) throw new Error('Invalid settings');
  const { network: _network, mcp, telemetry, ...settings } = archived;
  const enabled = telemetry?.enabled !== false && here?.telemetry?.enabled !== false;
  return { ...settings, network: here?.network, mcp: { ...mcp, folderAccess: here?.mcp?.folderAccess }, telemetry: { enabled } };
}

/** What a backup leaves out on purpose, such as a key, and what was added since stay as they are here. */
function onTopOf(here: unknown, archived: unknown): unknown {
  if (!isRecord(here) || !isRecord(archived)) return archived;
  return { ...here, ...Object.fromEntries(Object.entries(archived).map(([name, value]) => [name, onTopOf(here[name], value)])) };
}

async function withoutLostKeys(value: unknown): Promise<unknown> {
  if (typeof value === 'string') return value.startsWith('encrypted:') && await decryptApiKey(value) === null ? '' : value;
  if (Array.isArray(value)) return Promise.all(value.map(withoutLostKeys));
  if (!isRecord(value)) return value;
  return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([name, item]) => [name, await withoutLostKeys(item)] as const)));
}

/**
 * Older backups hold keys, encrypted. One that nothing here opens is no key, and an app asks for it again. While FLUJO
 * is locked nobody knows that: the keys come back as they are and work once the password is entered.
 */
async function withKeysOfHere(key: StorageKey, stored: unknown): Promise<unknown> {
  if (key === StorageKey.ENCRYPTION_KEY || await isEncryptionLocked()) return stored;
  const known = await withoutLostKeys(stored);
  if (key !== StorageKey.MCP_SERVERS || !isRecord(stored) || !isRecord(known)) return known;
  return mapValues(known, (app, name) => isRecord(app) ? askingForWhatIsGone(stored[name] as object, app) : app);
}

/** The title of a chat whose file in the backup is damaged, from the part in front of the damage. */
async function titleInFrontOfDamage(input: ZipInput, member: StoredZipMember): Promise<string | undefined> {
  const inPieces = { range: async function* (start: number, length: number) {
    for await (const bytes of input.range(start, length)) for (let from = 0; from < bytes.length; from += 64) yield bytes.subarray(from, from + 64);
  } };
  const decoder = new TextDecoder();
  let text = '';
  try {
    for await (const chunk of zipMemberChunks(inPieces, member)) {
      text += decoder.decode(chunk, { stream: true });
      const title = /"title":\s*("(?:[^"\\]|\\.)+")/.exec(text)?.[1];
      if (title) return JSON.parse(title) as string;
      if (text.length > TITLE_WITHIN) return undefined;
    }
  } catch { return undefined; }
  return undefined;
}

function namedInBackup(value: unknown, selections: readonly string[]): LeftOut[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord).flatMap(({ selection, name, chat, reason, count }) =>
    typeof selection === 'string' && selections.includes(selection) && typeof name === 'string' && LEFT_OUT_REASONS.has(reason)
      ? [{ selection, name, reason: reason as LeftOutReason, ...(typeof chat === 'string' ? { chat } : {}), ...(typeof count === 'number' ? { count } : {}) }]
      : []);
}

/** Everything the chat shows: `messages`, and at their places the ones only the backup's second file holds. */
function shownInBackup(messages: readonly FlujoChatMessage[], others: ReadonlyMap<number, FlujoChatMessage>): FlujoChatMessage[] {
  const given = messages.filter(message => message.role !== 'system');
  const shown: FlujoChatMessage[] = [];
  for (let next = 0; next < given.length || others.has(shown.length);) {
    const other = others.get(shown.length);
    shown.push(other ?? given[next]);
    if (!other || other.id === given[next]?.id) next++;
  }
  return shown;
}

/** Brings back what a person chose from a backup, one chat and one file at a time. */
export async function readBackup(run: RestoreRun): Promise<RestoreResponse> {
  const { input, selections, unpackTo, newId, keep, asideAt = Date.now(), before = [], signal, onProgress, onEntry } = run;
  const { members, metadata } = await openBackup(input);
  const failedInBackup = isRecord(metadata.selectionResults) ? metadata.selectionResults : {};
  const chatTitles = isRecord(metadata.chatTitles) ? metadata.chatTitles : {};
  const results: Record<string, RestoreSelectionResult> = Object.fromEntries(selections.map(selection =>
    [selection, { restored: 0, failed: failedInBackup[selection] === 'failed' ? 1 : 0 }]));
  const sum = (field: 'restored' | 'failed') => Object.values(results).reduce((total, result) => total + result[field], 0);
  const failedBefore = sum('failed');
  const done = new Set(before.map(({ entry }) => entry));
  for (const { selection, restored } of before) results[selection].restored += restored;
  let automations = before.find(entry => entry.automations)?.automations;
  const leftOut = new LeftOutList();
  leftOut.entries.push(...namedInBackup(metadata.leftOut, selections));
  let hostAccessNeeded = false;
  const madeAt = Date.parse(String(metadata.timestamp)) || Date.now();

  const wanted = [...members.values()].filter(({ name, directory }) => !directory && selections.some(selection =>
    selection === 'mcpServersFolder' ? name.startsWith(APPS_FOLDER)
      : STORAGE_KEYS[selection].some(key => name === `storage/${key}.json`)
        || selection === 'chatHistory' && [CHATS, SHOWN_MESSAGES, CHAT_FILES].some(prefix => name.startsWith(prefix))));
  const isBack = ({ name }: StoredZipMember) => done.has(name) || name.startsWith(APPS_FOLDER) && done.has(APPS_FOLDER)
    || name.startsWith(SHOWN_MESSAGES) && done.has(`${CHATS}${name.slice(SHOWN_MESSAGES.length)}`);
  const filesOfChats = new Map<string, StoredZipMember[]>();
  for (const member of wanted) {
    const [id, file, ...deeper] = member.name.startsWith(CHAT_FILES) ? member.name.slice(CHAT_FILES.length).split('/') : [];
    if (!file || deeper.length > 0) continue;
    const files = filesOfChats.get(id);
    if (files) files.push(member);
    else filesOfChats.set(id, [member]);
  }

  const { shown, passed } = await leftToRestore(wanted.map(member => ({ member, isBack: isBack(member) })), filesOfChats, onProgress, signal);
  await onEntry?.();

  const failed = (selection: string, name: string, error: unknown, chat?: string) => {
    if (signal?.aborted || isDiskFull(error)) throw error;
    log.error('Could not restore an entry of the backup', { entry: name, error });
    results[selection].failed++;
    leftOut.add({ selection, name, reason: 'unreadable', ...(chat === undefined ? {} : { chat }) });
  };
  const restored = async (entry: string, selection: string, count: number) => {
    results[selection].restored += count;
    await onEntry?.({ entry, selection, restored: count, ...(selection === 'automations' ? { automations } : {}) });
  };

  const broughtBack: SavedThings & { others: unknown[] } = { others: [] };
  const restoreStored = async (selection: string, key: StorageKey, data: unknown): Promise<number> => {
    const result = results[selection];
    const leaveToHostAccess = (names: string[], reason: LeftOutReason) => {
      result.failed += names.length;
      hostAccessNeeded ||= names.length > 0;
      for (const name of names) leftOut.add({ selection, name, reason });
    };
    if (key === StorageKey.FLOWS) {
      if (!Array.isArray(data)) throw new Error('Invalid flow collection');
      const flows = data.filter((flow): flow is Flow => isRecord(flow));
      result.failed += data.length - flows.length;
      const answers = await flowService.restoreFlows(await Promise.all(flows.map(flow => agentAsNow(flow, madeAt))));
      broughtBack.others.push(...flows);
      const refused = answers.filter(({ success }) => !success);
      result.failed += refused.length;
      for (const { error } of refused) log.warn('A flow was not restored', { error });
      // An older backup brings back its older built-in Agent. It gets the upgrade of a start now.
      if (!isWorkerMode()) await ensureDefaultFlujoAgent().catch(error => log.warn('The next start upgrades the restored built-in Agent', { error }));
      return answers.length - refused.length;
    }
    if (key === StorageKey.PLANNED_EXECUTIONS) {
      if (!Array.isArray(data)) throw new Error('Invalid automations');
      broughtBack.others.push(...data);
      const { count, refused, ...back } = await getSchedulerService().bringBack(data, madeAt);
      automations = back;
      result.failed += refused.length;
      for (const name of refused) leftOut.add({ selection, name, reason: 'unreadable' });
      return count;
    }
    if (key === StorageKey.ENCRYPTION_KEY) {
      if (await findStoredCiphertext({ fresh: true })) return 0;
      await saveItem(key, data);
    } else if (key === StorageKey.MCP_SERVERS) {
      const { keptAsIs } = await restoreServerConfigs(data, madeAt);
      leaveToHostAccess(keptAsIs, 'host-access');
      const apps = await loadServerConfigs();
      broughtBack.apps = Array.isArray(apps) ? apps : [];
    } else if (key === StorageKey.CHAT_HISTORY) {
      await saveItem(key, await historyBesideAgentMemory(data, newId));
    } else if (key === StorageKey.MODELS) {
      if (!Array.isArray(data)) throw new Error('Invalid AI models');
      const models = data.filter(isRecord);
      result.failed += data.length - models.length;
      await restoreModels(models as Partial<Model>[] as Model[]);
      broughtBack.models = (await loadStoredModels()).models;
    } else if (key === StorageKey.GLOBAL_ENV_VARS) {
      const keptAsIs = await inItemTurn(key, async save => {
        const back = await restoredSharedValues(await loadItem(key, {}), data);
        await save(back.values);
        return back.keptAsIs;
      });
      leaveToHostAccess(keptAsIs, 'start-value');
    } else await inItemTurn(key, async save => {
      const here = await loadItem<unknown>(key, null).catch(error => { if (key === StorageKey.SPEECH_SETTINGS) return STRICTEST; throw error; });
      const together = onTopOf(here, data);
      await save(key === StorageKey.SPEECH_SETTINGS ? withSettingsOfThisComputer(isSettings(here) ? here : null, together) : together);
    });
    return 1;
  };

  const archived: Partial<Record<StorageKey, unknown>> = {};
  for (const [selection, keys] of Object.entries(STORAGE_KEYS)) {
    if (!selections.includes(selection)) continue;
    for (const key of keys) {
      const member = members.get(`storage/${key}.json`);
      if (!member) continue;
      signal?.throwIfAborted();
      try {
        const data = await withKeysOfHere(key, await readJson(input, member));
        if (!done.has(member.name)) await restored(member.name, selection, await restoreStored(selection, key, data));
        archived[key] = data;
      } catch (error) { failed(selection, '', error); }
      passed(member);
    }
  }
  await placesChosen({}, broughtBack);
  if (!isWorkerMode() && (archived[StorageKey.MODELS] !== undefined || archived[StorageKey.FLOWS] !== undefined)) {
    await adoptSavedModelForDefaultAgent().catch(error => log.warn('The next start chooses a restored AI for the built-in Agent', { error }));
  }

  const restoreChat = async (member: StoredZipMember) => {
    const id = member.name.slice(CHATS.length, -'.json'.length);
    if (!member.name.endsWith('.json') || !isSafeId(id)) throw new Error('This is no name of a chat.');
    if (keep?.has(id)) return;
    const isBack = done.has(member.name);
    if (!isBack) await deletedChatMoved(id);
    const isAgents = !isBack && await belongsToAgentMemory(id);
    // A chat that is being answered keeps going; the restored one is added beside it. No await from here until the lock
    // is taken, so a message sent now waits for the restored chat instead of being overwritten by it.
    const isBeside = isBack ? await loadConversationFileMetadata(newId(id)) !== undefined : isAgents || isConversationExecutionLocked(id);
    const target = isBeside ? newId(id) : id;
    const files = filesOfChats.get(id) ?? [];
    const others = members.get(`${SHOWN_MESSAGES}${id}.json`);
    const cameBack = isBack || await withConversationExecutionLock(target, async () => {
      const renamed = (line: string) => target === id ? line : line.replaceAll(`${RUN_RESOURCE_SCHEME}${id}/`, `${RUN_RESOURCE_SCHEME}${target}/`);
      const chat = await readChatFile(zipMemberChunks(input, member), renamed);
      if (!isRecord(chat) || chat.conversationId !== id) throw new Error('The chat names another id.');
      if (isAgents && isPersonaConversationSnapshot(chat)) {
        results.chatHistory.restored++;
        return false;
      }
      const messages = Array.isArray(chat.messages) ? chat.messages as FlujoChatMessage[] : [];
      const second = others && await readChatFile(zipMemberChunks(input, others), renamed) as { messages: Array<{ index: number; message: FlujoChatMessage }> };
      const shown = second && shownInBackup(messages, new Map(second.messages.map(({ index, message }) => [index, message])));
      await makeRoomFor(target);
      if (await loadConversationFileMetadata(target)) await setConversationAside(target, asideAt);
      await restoreConversation(target, { ...onlyToRead(chat), conversationId: target }, shown);
      await refreshConversationInIndex(target);
      await restored(member.name, 'chatHistory', 1);
      return true;
    });
    passed(others);
    if (!cameBack) return files.forEach(member => passed(member));
    if (files.length === 0) return;
    const { title } = await loadConversationFileMetadata<{ title?: string }>(target) ?? {};
    await restoreFiles(id, target, title ?? id, files);
  };

  const restoreFiles = async (id: string, target: string, chat: string, files: readonly StoredZipMember[]) => {
    const list = files.find(({ name }) => name === `${CHAT_FILES}${id}/index.json`);
    const entries = list ? await readJson(input, list).catch(error => { failed('chatHistory', 'index.json', error, chat); return []; }) : [];
    const known = new Map((Array.isArray(entries) ? entries : []).filter((entry): entry is RunResourceEntry & Record<string, unknown> =>
      isRecord(entry) && typeof entry.id === 'string' && isSafeId(entry.id) && RUN_RESOURCE_KINDS.has(entry.kind) && isRecord(entry.producedBy))
      .map(entry => [`${CHAT_FILES}${id}/${entry.id}.dat`, entry as RunResourceEntry]));
    const here = new Map((await runResourceFiles(target)).map(({ entry }) => [entry.id, entry]));
    let lines = here.size;
    let unlisted: Array<{ member: StoredZipMember; entry: RunResourceEntry }> = [];
    let worth = 0;
    const writeList = async () => {
      await restoreRunResourceEntries(target, unlisted.map(({ entry }) => entry));
      await onEntry?.(...unlisted.map(({ member }) => ({ entry: member.name, selection: 'chatHistory', restored: 0 })));
      lines += unlisted.length;
      unlisted = [];
      worth = 0;
    };
    try {
      for (const member of files) {
        const entry = known.get(member.name);
        if (!entry || done.has(member.name)) { passed(member); continue; }
        signal?.throwIfAborted();
        let unpacked = 0;
        const counted = async function* () {
          for await (const chunk of zipMemberChunks(input, member)) {
            signal?.throwIfAborted();
            yield chunk;
            unpacked += chunk.length;
            shown(chunk.length);
          }
        };
        try {
          await fs.mkdir(path.dirname(unpackTo), { recursive: true });
          const file = await fs.open(unpackTo, 'w', 0o600);
          try { await writeEvenly(file, counted()); } finally { await file.close(); }
          await restoreRunResourceFile(target, here.get(entry.id) ?? entry, unpackTo);
        } catch (error) {
          shown(-unpacked);
          failed('chatHistory', entry.name ?? entry.id, error, chat);
          passed(member);
          continue;
        } finally { await fs.rm(unpackTo, { force: true }); }
        passed(member, unpacked);
        unlisted.push({ member, entry });
        worth += 1 + member.size / WORTH_A_LINE;
        if (worth >= lines) await writeList();
      }
    } finally { await writeList(); }
    await restoreRunResourceEntries(target, [...known.values()].filter(({ kind, size }) => kind === 'link' || size <= 0));
  };

  for (const member of wanted.filter(({ name }) => name.startsWith(CHATS))) {
    signal?.throwIfAborted();
    try { await restoreChat(member); }
    catch (error) {
      const id = member.name.slice(CHATS.length).replace(/\.json$/, '');
      const title = chatTitles[id] ?? await titleInFrontOfDamage(input, member);
      failed('chatHistory', typeof title === 'string' && title ? title : id, error);
    }
    passed(member);
  }

  if (selections.includes('mcpServersFolder') && !done.has(APPS_FOLDER)) {
    const inFolder = [...members.values()].filter(({ name }) => name.startsWith(APPS_FOLDER));
    if (inFolder.length > 0 && !(await mayStartHostProgram())) {
      results.mcpServersFolder.failed++;
      leftOut.add({ selection: 'mcpServersFolder', name: '', reason: 'host-access' });
      hostAccessNeeded = true;
    } else if (inFolder.length > 0) {
      let count = 0;
      try {
        await restoreFolderFromZipLinkSafe(
          { files: Object.fromEntries(inFolder.map(member => [member.name, { dir: member.directory, content: () => zipMemberChunks(input, member) }])) },
          APPS_FOLDER.slice(0, -1), path.join(getWorkspaceDataDir(), 'mcp-servers'), getWorkspaceDataDir(),
          (name, reason) => { failed('mcpServersFolder', name, reason); passed(members.get(name)); },
          { onRestored: name => { count++; passed(members.get(name)); } },
        );
        if (results.mcpServersFolder.failed === 0) await restored(APPS_FOLDER, 'mcpServersFolder', count);
        else results.mcpServersFolder.restored += count;
      } catch (error) { failed('mcpServersFolder', '', error); }
    }
  }

  for (const member of wanted) passed(member);
  const needed = await stillNeeded(archived, madeAt);
  const status = sum('failed') ? (sum('restored') ? 'partial' : 'failed') : (sum('restored') ? 'complete' : 'empty');
  return {
    success: status === 'complete', status, selectionResults: results, leftOut: [...leftOut.entries], ...(automations ? { automations } : {}),
    ...(needed.length > 0 ? { stillNeeded: needed } : {}), ...(sum('failed') > failedBefore ? { retryHelps: true } : {}), ...(hostAccessNeeded ? { code: 'HOST_ACCESS_REQUIRED' } : {}),
  };
}
