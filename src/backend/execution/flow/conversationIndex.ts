import path from 'node:path';
import { randomUUID } from 'node:crypto';
import isEqual from 'lodash/isEqual';
import mapValues from 'lodash/mapValues';
import { constants, promises as fs } from 'node:fs';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createLogger } from '@/utils/logger';
import { assertSafeCollectionId, runInWriteChain, writeFileAtomic } from '@/utils/storage/backend';
import { fileErrorCode, isTransientFileError, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { bindToCurrentWorkspace, getWorkspaceDataDir } from '@/utils/workspace';
import { tellChange } from '@/utils/workspaceChanges';
import { getChatProject } from '@/backend/services/projects/projectStore';
import type { ChatActivity } from '@/shared/types/chatPage';
import { CONVERSATION_SUMMARY_VERSION, type ConversationSummary } from '@/shared/types/conversationSummary';
import { stepLineOf } from '@/shared/utils/stepLineOf';
import { isStoppedConversation } from '@/utils/shared/conversationStatus';
import { isConversationDeleted } from './cancellation';
import { conversationStateFiles, conversationSummaryFiles } from './conversationFiles';
import { withConversationLogReadAdmission } from './conversationLogReadAdmission';
import { readConversationNews, type ConversationNews } from './conversationNews';
import { forgetOlderThan } from './conversationStateCache';
import { lineOf } from '@/shared/utils/lineOf';
import { chatFolderOf, summarizeConversation, withSummaryMessages } from './summarizeConversation';
import type { SharedState } from './types';

const log = createLogger('backend/execution/flow/conversationIndex');
const WRITE_EVERY_MS = 2_000;
const WRITE_SLICE = 500;
const FILES_AT_ONCE = 8;
const FINISHED = new Set<ConversationSummary['status']>(['completed', 'error', 'capped']);

export interface FileMark { mtimeMs: number; size: number }

/** `file` is the chat file the summary was made from. It is missing while the summary is only a first, older answer. */
interface Entry { summary: ConversationSummary; file?: FileMark }

interface ConversationIndex {
  indexFile: string;
  chatsDir: string;
  summariesDir: string;
  entries: Map<string, Entry>;
  helpers: Map<string, Set<string>>;
  /** The last step of a running chat. It is gone when the run ends or the server stops. */
  activity: Map<string, ChatActivity>;
  /** The number of the last change of each chat. */
  changedAt: Map<string, number>;
  firstVersion: number;
  version: number;
  listeners: Set<(id: string) => void>;
  loading?: Promise<void>;
  loaded: boolean;
  comparing?: Promise<void>;
  comparedFolder?: number;
  compareAgainAt: number;
  unsaved: boolean;
  saving?: Promise<void>;
  saveTimer?: ReturnType<typeof setTimeout>;
}

const host = globalThis as typeof globalThis & {
  __flujoConversationIndexes?: Map<string, ConversationIndex>;
  __flujoServerLife?: string;
};

/** Another one after every start of the server. */
export const serverLife = host.__flujoServerLife ??= randomUUID();

function currentIndex(): ConversationIndex {
  const indexes = host.__flujoConversationIndexes ??= new Map();
  const key = getWorkspaceDataDir();
  let index = indexes.get(key);
  if (!index) {
    // The clock keeps numbers from being given twice when the last ones were not saved before a stop.
    const version = Date.now();
    index = {
      indexFile: path.join(getWorkspaceDataDir(), 'db', 'conversation-index.json'),
      chatsDir: conversationStateFiles(),
      summariesDir: conversationSummaryFiles(),
      entries: new Map(), helpers: new Map(), activity: new Map(), changedAt: new Map(),
      firstVersion: version, version, listeners: new Set(),
      loaded: false, compareAgainAt: 0, unsaved: false,
    };
    indexes.set(key, index);
    const created = index;
    readConversationNews(bindToCurrentWorkspace(news => take(created, news)));
  }
  return index;
}

function parentOf(entry: Entry | undefined): string | undefined {
  return entry?.summary.parentConversationId ?? undefined;
}

function setEntry(index: ConversationIndex, id: string, entry: Entry | undefined): void {
  const before = parentOf(index.entries.get(id));
  const after = parentOf(entry);
  if (before !== after) {
    if (before) index.helpers.get(before)?.delete(id);
    if (after) index.helpers.set(after, (index.helpers.get(after) ?? new Set()).add(id));
  }
  if (entry) index.entries.set(id, entry);
  else index.entries.delete(id);
}

function changed(index: ConversationIndex, id: string): void {
  index.version += 1;
  index.changedAt.set(id, index.version);
  index.listeners.forEach(listener => listener(id));
}

function store(index: ConversationIndex, id: string, entry: Entry): void {
  const before = index.entries.get(id);
  const oldParent = parentOf(before);
  setEntry(index, id, entry);
  if (oldParent && oldParent !== parentOf(entry)) changed(index, oldParent);
  if (!before) for (const helper of index.helpers.get(id) ?? []) changed(index, helper);
  changed(index, id);
  saveSoon(index);
}

function remove(index: ConversationIndex, id: string): void {
  const entry = index.entries.get(id);
  if (!entry) return;
  setEntry(index, id, undefined);
  index.activity.delete(id);
  const parent = parentOf(entry);
  for (const other of [id, ...(parent ? [parent] : []), ...(index.helpers.get(id) ?? [])]) changed(index, other);
  saveSoon(index);
}

function saveSoon(index: ConversationIndex): void {
  index.unsaved = true;
  if (index.saveTimer || index.saving) return;
  index.saveTimer = setTimeout(bindToCurrentWorkspace(() => {
    index.saveTimer = undefined;
    if (index.unsaved) void save(index);
  }), WRITE_EVERY_MS);
  index.saveTimer.unref?.();
}

async function indexText(index: ConversationIndex): Promise<string> {
  const parts: string[] = [];
  const entries = [...index.entries];
  for (let at = 0; at < entries.length; at += WRITE_SLICE) {
    parts.push(entries.slice(at, at + WRITE_SLICE)
      .map(([id, entry]) => `${JSON.stringify(id)}:${JSON.stringify(entry)}`).join(','));
    await nextTurn();
  }
  return `{"summaryVersion":${CONVERSATION_SUMMARY_VERSION},"chats":{${parts.join(',')}}}`;
}

async function save(index: ConversationIndex): Promise<void> {
  if (index.saving) return index.saving;
  index.saving = (async () => {
    index.unsaved = false;
    try {
      // Without chats there is nothing to remember, and a workspace that was removed must not come back.
      if (await exists(index.chatsDir)) await writeFileAtomic(index.indexFile, await indexText(index));
    } catch (error) {
      index.unsaved = true;
      log.warn('Could not save the chat list; it is tried again.', error);
    }
  })();
  await index.saving;
  index.saving = undefined;
  if (index.unsaved) saveSoon(index);
}

async function markOf(file: string): Promise<FileMark | undefined> {
  try {
    const { mtimeMs, size } = await retryTransientFileOperation(() => fs.stat(file), { label: 'chat-list-stat' });
    return { mtimeMs, size };
  } catch (error) {
    if (fileErrorCode(error) === 'ENOENT') return undefined;
    throw error;
  }
}

async function exists(file: string): Promise<boolean> {
  return await markOf(file) !== undefined;
}

function sameFile(left: FileMark | undefined, right: FileMark | undefined): boolean {
  return left !== undefined && right !== undefined && left.mtimeMs === right.mtimeMs && left.size === right.size;
}

function isSummaryOf(id: string, value: unknown): value is ConversationSummary {
  const summary = value as Partial<ConversationSummary> | undefined;
  return summary?.id === id && typeof summary.title === 'string'
    && Number.isFinite(summary.createdAt) && Number.isFinite(summary.updatedAt);
}

async function inParallel<T>(items: T[], task: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(FILES_AT_ONCE, items.length) }, async () => {
    while (next < items.length) await task(items[next++]);
  }));
}

function sameFolder(folder: ConversationSummary['folder'], before: ConversationSummary['folder']): ConversationSummary['folder'] {
  return folder && folder.path === before?.path ? { ...before, ...folder } : folder;
}

/** Everything comes from the saved chat. Only what the chat file does not say is taken from before. */
function withWhatWasKnown(summary: ConversationSummary, before: ConversationSummary): ConversationSummary {
  const next = { ...summary };
  if (before.ai && !next.ai) next.ai = before.ai;
  if (next.folder) next.folder = sameFolder(next.folder, before.folder);
  const isNewWork = (next.lastUserMessageAt ?? 0) > (before.lastUserMessageAt ?? 0);
  if (next.finishedAt && before.finishedAt && !isNewWork) next.finishedAt = before.finishedAt;
  if (next.waitingFor && next.waitingFor === before.waitingFor && next.waitingText === before.waitingText) {
    next.waitingSince = before.waitingSince;
  }
  return next;
}

/** A chat that was saved or read while the index was loading is newer than what the index remembered. */
function remember(index: ConversationIndex, id: string, summary: unknown, version: unknown, file: FileMark | undefined): void {
  if (!isSummaryOf(id, summary) || isConversationDeleted(id)) return;
  const newer = index.entries.get(id);
  setEntry(index, id, newer
    ? { ...newer, summary: withWhatWasKnown(newer.summary, summary) }
    : { summary, ...(version === CONVERSATION_SUMMARY_VERSION && file ? { file } : {}) });
}

async function loadIndexFile(index: ConversationIndex): Promise<boolean> {
  try {
    const text = await retryTransientFileOperation(() => fs.readFile(index.indexFile, 'utf8'), { label: 'chat-list-read' });
    const stored = JSON.parse(text) as { summaryVersion?: unknown; chats?: Record<string, Partial<Entry> | null> };
    if (!stored.chats || typeof stored.chats !== 'object') return false;
    for (const [id, entry] of Object.entries(stored.chats)) {
      remember(index, id, entry?.summary, stored.summaryVersion, entry?.file);
    }
    return true;
  } catch (error) {
    if (fileErrorCode(error) !== 'ENOENT') log.warn('The saved chat list could not be read; it is built again.', error);
    return false;
  }
}

async function loadSummaryFiles(index: ConversationIndex): Promise<void> {
  const files = await namesIn(index.summariesDir);
  await inParallel(files, async id => {
    try {
      const { version, snapshotMtimeMs, snapshotSize, ...summary } =
        JSON.parse(await fs.readFile(path.join(index.summariesDir, `${id}.json`), 'utf8'));
      remember(index, id, summary, version, { mtimeMs: snapshotMtimeMs, size: snapshotSize });
    } catch (error) {
      log.warn(`Could not read the summary of chat ${id}; the chat itself is read.`, error);
    }
  });
}

/** The ids that have a `.json` file in this folder. */
async function namesIn(folder: string): Promise<string[]> {
  try {
    const files = await retryTransientFileOperation(() => fs.readdir(folder), { label: 'chat-list-folder' });
    return files.flatMap(file => /^[A-Za-z0-9_-]+\.json$/.test(file) ? [file.slice(0, -5)] : []);
  } catch (error) {
    if (fileErrorCode(error) === 'ENOENT') return [];
    throw error;
  }
}

function load(index: ConversationIndex): Promise<void> {
  if (index.loaded) return Promise.resolve();
  return index.loading ??= (async () => {
    if (!await loadIndexFile(index)) {
      await loadSummaryFiles(index).catch(error => log.warn('Could not read the saved chat summaries.', error));
      saveSoon(index);
    }
    index.loaded = true;
  })();
}

async function folderOf(index: ConversationIndex, id: string): Promise<ConversationSummary['folder']> {
  try {
    const binding = await getChatProject(id);
    return binding && chatFolderOf(binding);
  } catch (error) {
    log.warn(`Could not read the folder of chat ${id}.`, error);
    return index.entries.get(id)?.summary.folder;
  }
}

async function summaryOf(
  index: ConversationIndex, id: string, state: SharedState, earlier?: ConversationSummary,
): Promise<ConversationSummary> {
  const folder = await folderOf(index, id);
  const before = index.entries.get(id)?.summary ?? earlier;
  const next: ConversationSummary = { ...summarizeConversation(state, id), id, ...(folder ? { folder } : {}) };
  if (FINISHED.has(next.status) && !isStoppedConversation(state)) next.finishedAt = next.updatedAt;
  return before ? withWhatWasKnown(next, before) : next;
}

async function writeSummaryFile(index: ConversationIndex, id: string, entry: Entry): Promise<void> {
  await runInWriteChain(`conversation-summaries/${id}`, async () => {
    if (index.entries.get(id) !== entry) return;
    await writeFileAtomic(path.join(index.summariesDir, `${id}.json`), JSON.stringify({
      version: CONVERSATION_SUMMARY_VERSION, ...entry.summary,
      snapshotMtimeMs: entry.file?.mtimeMs, snapshotSize: entry.file?.size,
    }, null, 2));
  });
}

/** Reads one chat file. A save that arrives meanwhile is newer and wins. */
async function readChat(index: ConversationIndex, id: string, earlier?: ConversationSummary): Promise<void> {
  const before = index.entries.get(id);
  let entry: Entry;
  try {
    const opened = await retryTransientFileOperation(
      () => fs.open(path.join(index.chatsDir, `${id}.json`), constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)),
      { label: 'chat-list-open' });
    try {
      const stats = await opened.stat();
      if (!stats.isFile()) throw new Error('This is not a chat file.');
      const state = await withConversationLogReadAdmission(stats.size,
        async () => withSummaryMessages(id, JSON.parse(await opened.readFile('utf8')) as SharedState));
      forgetOlderThan(id, state.recovery);
      entry = { summary: await summaryOf(index, id, state, earlier), file: { mtimeMs: stats.mtimeMs, size: stats.size } };
    } finally {
      await opened.close();
    }
  } catch (error) {
    if (fileErrorCode(error) === 'ENOENT') {
      if (index.entries.get(id) === before) remove(index, id);
      return;
    }
    throw error;
  }
  if (index.entries.get(id) !== before || isConversationDeleted(id)) return;
  store(index, id, entry);
  await writeSummaryFile(index, id, entry);
}

async function compareOnce(index: ConversationIndex): Promise<void> {
  await load(index);
  const started = Date.now();
  const folder = await markOf(index.chatsDir);
  const files = new Set(await namesIn(index.chatsDir));
  for (const [id, entry] of [...index.entries]) {
    if (files.has(id)) continue;
    const still = await exists(path.join(index.chatsDir, `${id}.json`));
    if (!still && index.entries.get(id) === entry) remove(index, id);
  }
  const unread: Array<{ id: string; mtimeMs: number }> = [];
  await inParallel([...files], async id => {
    try {
      const file = await markOf(path.join(index.chatsDir, `${id}.json`));
      if (file && !sameFile(file, index.entries.get(id)?.file)) unread.push({ id, mtimeMs: file.mtimeMs });
    } catch (error) {
      log.warn(`Could not look at chat ${id}.`, error);
    }
  });
  unread.sort((left, right) => right.mtimeMs - left.mtimeMs);
  let allRead = true;
  for (const { id } of unread) {
    try {
      await readChat(index, id);
    } catch (error) {
      if (isTransientFileError(error)) allRead = false;
      log.warn(`Could not read chat ${id} for the chat list.`, error);
    }
  }
  index.comparedFolder = allRead ? folder?.mtimeMs ?? 0 : undefined;
  index.compareAgainAt = Date.now() + 10 * (Date.now() - started);
}

function compare(index: ConversationIndex): Promise<void> {
  return index.comparing ??= compareOnce(index).finally(() => { index.comparing = undefined; });
}

/** Files can also change without FLUJO, for example when a folder is copied back. */
async function compareInBackground(index: ConversationIndex): Promise<void> {
  if (index.comparing || Date.now() < index.compareAgainAt) return;
  const folder = await markOf(index.chatsDir);
  if (index.comparedFolder === undefined || (folder?.mtimeMs ?? 0) !== index.comparedFolder) await compare(index);
}

/** The chats as far as they are known now. What changed in the files meanwhile follows as a change. */
export interface ConversationIndexView {
  version: number;
  get(id: string): ConversationSummary | undefined;
  helpersOf(id: string): Iterable<string>;
  ids(): Iterable<string>;
}

export async function openConversationIndex(): Promise<ConversationIndexView> {
  const index = currentIndex();
  await load(index);
  const nothingKnown = index.entries.size === 0 && index.comparedFolder === undefined;
  const comparing = (nothingKnown ? compare(index) : compareInBackground(index))
    .catch(error => log.warn('Could not compare the chat list with the chat files.', error));
  if (nothingKnown) await comparing;
  return {
    get version() { return index.version; },
    get: id => index.entries.get(id)?.summary,
    helpersOf: id => index.helpers.get(id) ?? [],
    ids: () => index.entries.keys(),
  };
}

/** The chats as they are known now, for a page that shows them; it looks at no chat file. */
export async function knownConversationSummaries(): Promise<ConversationSummary[]> {
  const known = await openConversationIndex();
  return [...known.ids()].flatMap(id => known.get(id) ?? []);
}

/** Every chat file is looked at first. For callers that act on the answer; the list does not wait for this. */
export async function listConversationSummaries(): Promise<ConversationSummary[]> {
  const index = currentIndex();
  await index.comparing?.catch(() => undefined);
  await compare(index);
  return [...index.entries.values()].map(entry => entry.summary);
}

/** Puts a chat that was just saved into the list. A save never waits for the list to be loaded. */
export async function indexSavedConversation(id: string, state: SharedState, file: FileMark): Promise<void> {
  assertSafeCollectionId(id);
  const index = currentIndex();
  void load(index);
  const entry: Entry = { summary: await summaryOf(index, id, state), file: { mtimeMs: file.mtimeMs, size: file.size } };
  const newer = index.entries.get(id);
  if (isConversationDeleted(id) || (newer?.file && (newer.file.mtimeMs > file.mtimeMs
    || (newer.file.mtimeMs === file.mtimeMs && newer.summary.updatedAt > entry.summary.updatedAt)))) return;
  store(index, id, entry);
  await writeSummaryFile(index, id, entry);
}

/** Reads a chat file that was written or put back by something else than a normal save. `earlier`: its last summary. */
export async function refreshConversationInIndex(id: string, earlier?: ConversationSummary): Promise<void> {
  assertSafeCollectionId(id);
  await readChat(currentIndex(), id, earlier);
  tellChange('chats');
}

export function removeConversationFromIndex(id: string): void {
  remove(currentIndex(), id);
  tellChange('chats');
}

/** A mark, the trash or something else beside the chat file changed what the list shows. Returns the new number. */
export function touchConversationsInIndex(ids: Iterable<string>): number {
  const index = currentIndex();
  const before = index.version;
  for (const id of ids) changed(index, id);
  if (index.version !== before) tellChange('chats');
  return index.version;
}

export function conversationActivity(id: string): ChatActivity | undefined {
  return currentIndex().activity.get(id);
}

/** The chats that changed after this number, or undefined when that is not known any more. */
export function conversationsChangedSince(version: number): string[] | undefined {
  const index = currentIndex();
  if (version < index.firstVersion || version > index.version) return undefined;
  return [...index.changedAt].flatMap(([id, at]) => at > version ? [id] : []);
}

export function watchConversationIndex(listener: (id: string) => void): () => void {
  const { listeners } = currentIndex();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function take(index: ConversationIndex, news: ConversationNews): void {
  const id = news.conversationId;
  const patch = (fields: Partial<ConversationSummary>) => {
    const entry = index.entries.get(id);
    if (entry) index.entries.set(id, { ...entry, summary: { ...entry.summary, ...fields } });
  };
  const does = (activity: ChatActivity) => {
    if (isEqual(activity, index.activity.get(id))) return;
    index.activity.set(id, activity);
    changed(index, id);
  };
  switch (news.type) {
    case 'model:start':
      if (news.model) patch({ ai: news.model });
      break;
    case 'tool:call': {
      const folder = index.entries.get(id)?.summary.folder?.path;
      const { key, values } = stepLineOf({ toolName: news.name, arguments: news.args }, folder);
      does({ key, ...(values ? { values: mapValues(values, value => lineOf(value) ?? '') } : {}) });
      break;
    }
    case 'tool:progress': {
      const text = lineOf(news.message);
      if (text) does(text);
      break;
    }
    case 'run:start':
      patch({ finishedAt: undefined, waitingFor: undefined, waitingSince: undefined, waitingText: undefined, resumesAt: undefined });
      changed(index, id);
      break;
    case 'run:done':
    case 'run:paused':
      index.activity.delete(id);
      changed(index, id);
      break;
    case 'run:awaiting_approval':
    case 'run:awaiting_question':
    case 'run:awaiting_elicitation':
    case 'run:question_resolved':
    case 'run:elicitation_resolved':
    case 'run:elicitation_cancelled':
    case 'recovery:transition':
    case 'recovery:retry':
    case 'approval:answered': changed(index, id); break;
    case 'folder:changed':
      void folderOf(index, id).then(folder => {
        patch({ folder: sameFolder(folder, index.entries.get(id)?.summary.folder) });
        changed(index, id);
        saveSoon(index);
      });
      break;
  }
}

/** When the chats of every workspace that stand still until an AI takes work again go on. */
export function pausedChatsGoOnAt(): number[] {
  const times: number[] = [];
  for (const { entries } of host.__flujoConversationIndexes?.values() ?? []) {
    for (const { summary: { resumesAt } } of entries.values()) if (resumesAt !== undefined) times.push(resumesAt);
  }
  return times;
}

/** Loads the list and compares it with the chat files, without anybody waiting for it. */
export function startConversationIndex(): void {
  void openConversationIndex().catch(error => log.warn('Could not load the chat list; it is tried again when it is opened.', error));
}

export async function saveConversationIndexNow(): Promise<void> {
  const index = currentIndex();
  await index.saving;
  if (index.unsaved) await save(index);
}
