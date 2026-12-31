import path from 'node:path';
import { randomUUID } from 'node:crypto';
import compact from 'lodash/compact';
import isEqual from 'lodash/isEqual';
import mapValues from 'lodash/mapValues';
import omit from 'lodash/omit';
import orderBy from 'lodash/orderBy';
import partition from 'lodash/partition';
import uniq from 'lodash/uniq';
import { constants, promises as fs } from 'node:fs';
import { createLogger } from '@/utils/logger';
import { assertSafeCollectionId, runInWriteChain, writeFileAtomic } from '@/utils/storage/backend';
import { FILES_AT_ONCE_WHEN_SOMEBODY_WAITS, inParallel } from '@/utils/inParallel';
import { FolderIndex, idsIn, markOf, type ChangedFile } from '@/utils/storage/folderIndex';
import type { FileMark } from '@/utils/storage/storedChanges';
import { fileErrorCode, isTransientFileError, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { bindToCurrentWorkspace, getCurrentWorkspace, getWorkspaceDataDir, getWorkspaceDbDir, sameFilesystemPath } from '@/utils/workspace';
import { tellChange } from '@/utils/workspaceChanges';
import { getChatProject } from '@/backend/services/projects/projectStore';
import { FLEET_UNREACHABLE_STATUS } from '@/shared/fleetModels';
import type { ChatActivity } from '@/shared/types/chatPage';
import { CONVERSATION_SUMMARY_VERSION, type ConversationSummary } from '@/shared/types/conversationSummary';
import { factsOf, stepLineOf } from '@/shared/utils/stepLineOf';
import { isStoppedConversation } from '@/utils/shared/conversationStatus';
import { isConversationDeleted } from './cancellation';
import { conversationStateFiles, conversationSummaryFiles } from './conversationFiles';
import { withConversationLogReadAdmission } from './conversationLogReadAdmission';
import { readConversationNews, type ConversationNews } from './conversationNews';
import { forgetOutdatedCopy } from './conversationStateCache';
import { lineOf } from '@/shared/utils/lineOf';
import { chatFolderOf, isRunOfAutomation, summarizeConversation, withSummaryMessages } from './summarizeConversation';
import type { SharedState } from './types';
import { openWaitingDeletions } from './waitingDeletions';

const log = createLogger('backend/execution/flow/conversationIndex');
/** A list that was never made shows the chats that were read by then, the newest first, and the others as they are read. */
const FIRST_LOOK_MS = 1_000;
const FINISHED = new Set<ConversationSummary['status']>(['completed', 'error', 'capped']);

interface ConversationIndex {
  workspace: string;
  chatsDir: string;
  summariesDir: string;
  /** The summary of each chat. One without its file is only a first, older answer. */
  summaries: FolderIndex<ConversationSummary>;
  helpers: Map<string, Set<string>>;
  /** By the first version of a chat: the versions that came after it. */
  laterVersions: Map<string, Set<string>>;
  /** The runs of each automation that have a chat. */
  runs: Map<string, RunsOfAutomation & Record<'all' | 'atWork', Set<string>>>;
  /** The last step of a running chat. It is gone when the run ends or the server stops. */
  activity: Map<string, { says: ChatActivity; toolCallId?: string }>;
  /** The step an agent with several steps is at. */
  steps: Map<string, string>;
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
  /** Nothing was known yet. Until the newest chats are there. */
  firstLook?: Promise<void>;
  readingBeganAt?: number;
  onReadingBegins: Set<() => void>;
  /** The chats the list had not heard of at the start. They are read for it. */
  notReadYet: Set<string>;
  /** Some chats could not be read; they are tried again. */
  hasUnread: boolean;
}

const host = globalThis as typeof globalThis & {
  __flujoConversationIndexes?: Map<string, ConversationIndex>;
  __flujoServerLife?: string;
  __flujoEveryChatListeners?: Set<(workspace: string, id: string) => void>;
  __flujoWaitingStates?: WeakMap<ConversationSummary, Omit<SharedState, 'messages'>>;
};

/** Another one after every start of the server. */
export const serverLife = host.__flujoServerLife ??= randomUUID();

const everyChatListeners = host.__flujoEveryChatListeners ??= new Set();

function currentIndex(): ConversationIndex {
  const indexes = host.__flujoConversationIndexes ??= new Map();
  const key = getWorkspaceDataDir();
  let index = indexes.get(key);
  if (!index) {
    // The clock keeps numbers from being given twice when the last ones were not saved before a stop.
    const version = Date.now();
    const created: ConversationIndex = {
      workspace: getCurrentWorkspace(),
      chatsDir: conversationStateFiles(),
      summariesDir: conversationSummaryFiles(),
      summaries: new FolderIndex<ConversationSummary>({
        indexFile: path.join(getWorkspaceDbDir(), 'conversation-index.json'),
        folder: conversationStateFiles(),
        version: CONVERSATION_SUMMARY_VERSION,
        read: files => readChats(created, files),
        remove: id => remove(created, id),
        take: (id, summary, file) => remember(created, id, summary, file),
      }),
      helpers: new Map(), laterVersions: new Map(), runs: new Map(), activity: new Map(), steps: new Map(), changedAt: new Map(),
      firstVersion: version, version, listeners: new Set(), onReadingBegins: new Set(),
      loaded: false, compareAgainAt: 0, notReadYet: new Set(), hasUnread: false,
    };
    indexes.set(key, index = created);
    readConversationNews(bindToCurrentWorkspace(news => take(created, news)));
  }
  return index;
}

function parentOf(summary: ConversationSummary | undefined): string | undefined {
  return summary?.parentConversationId ?? undefined;
}

function putUnder(under: Map<string, Set<string>>, id: string, before: string | undefined, after: string | undefined): void {
  if (before === after) return;
  if (before) under.get(before)?.delete(id);
  if (after) under.set(after, (under.get(after) ?? new Set()).add(id));
}

const automationOf = (summary: ConversationSummary | undefined): string | undefined =>
  (summary && isRunOfAutomation(summary) && summary.plannedExecutionId) || undefined;

/** At work without anybody beside it. Until it has ended, the answer before it is the newest one there is. */
const isAtWork = (summary: ConversationSummary | undefined): boolean =>
  !summary?.hasPerson && (summary?.status === 'running' || summary?.status === 'awaiting_tool_approval');

/** Notes the run and says which other chats of the automation stand elsewhere in the list now, or say something else. */
function placeRun(index: ConversationIndex, id: string, automation: string, summary: ConversationSummary | undefined): string[] {
  const summaryOf = (run: string) => run === id ? summary : index.summaries.entries.get(run);
  const known = index.runs.get(automation) ?? { all: new Set<string>(), atWork: new Set<string>(), newest: undefined };
  const { all, atWork, newest: before } = known;
  const [wasAtWork, isNow] = [atWork.has(id), isAtWork(summary)];
  if (summary) all.add(id);
  else all.delete(id);
  if (isNow) atWork.add(id);
  else atWork.delete(id);
  const candidates = before !== undefined && before !== id && all.has(before) ? [before, id].filter(run => all.has(run)) : [...all];
  const [newest] = orderBy(candidates, [run => Number(isAtWork(summaryOf(run))), run => summaryOf(run)?.createdAt ?? 0], ['asc', 'desc']);
  if (newest === undefined) index.runs.delete(automation);
  else index.runs.set(automation, { all, atWork, newest });
  return newest === before && wasAtWork === isNow ? [] : uniq(compact([before, newest])).filter(run => run !== id && all.has(run));
}

function setSummary(index: ConversationIndex, id: string, summary: ConversationSummary | undefined, file?: FileMark): void {
  const before = index.summaries.entries.get(id);
  const [ranFor, runsFor] = [automationOf(before), automationOf(summary)];
  const others = [
    ...(ranFor !== undefined && ranFor !== runsFor ? placeRun(index, id, ranFor, undefined) : []),
    ...(runsFor !== undefined ? placeRun(index, id, runsFor, summary) : []),
  ];
  putUnder(index.helpers, id, parentOf(before), parentOf(summary));
  putUnder(index.laterVersions, id, before?.versionOf?.first, summary?.versionOf?.first);
  index.summaries.put(id, summary, file);
  if (index.loaded) others.forEach(other => changed(index, other));
}

const firstVersionIn = (index: ConversationIndex, id: string): string => index.summaries.entries.get(id)?.versionOf?.first ?? id;

/** All versions of a chat, the oldest first. Most chats have only one. */
function versionsIn(index: ConversationIndex, id: string): string[] {
  const first = firstVersionIn(index, id);
  const later = index.laterVersions.get(first);
  if (!later?.size) return [id];
  const { entries } = index.summaries;
  return [first, ...later].filter(version => entries.has(version))
    .sort((left, right) => entries.get(left)!.createdAt - entries.get(right)!.createdAt);
}

/** Which version stands in the list can change with each of them. */
function changed(index: ConversationIndex, id: string): void {
  index.version += 1;
  for (const version of new Set([id, ...versionsIn(index, id)])) {
    index.changedAt.set(version, index.version);
    index.listeners.forEach(listener => listener(version));
    everyChatListeners.forEach(listener => listener(index.workspace, version));
  }
}

const waitingStates = host.__flujoWaitingStates ??= new WeakMap();

export const waitingStateOf = (row: ConversationSummary): Omit<SharedState, 'messages'> | undefined => waitingStates.get(row);

function store(index: ConversationIndex, id: string, summary: ConversationSummary, file: FileMark, onlyIfChanged = false): void {
  const before = index.summaries.entries.get(id);
  const oldParent = parentOf(before);
  const wasReading = index.notReadYet.size > 0;
  setSummary(index, id, summary, file);
  index.notReadYet.delete(id);
  index.summaries.saveSoon();
  const endedReading = wasReading && index.notReadYet.size === 0;
  if (onlyIfChanged && !endedReading && isEqual(before, summary)) return;
  if (oldParent && oldParent !== parentOf(summary)) changed(index, oldParent);
  if (!before) for (const helper of index.helpers.get(id) ?? []) changed(index, helper);
  changed(index, id);
}

function forgetActivity({ activity, steps }: ConversationIndex, id: string): void {
  for (const known of [activity, steps]) known.delete(id);
}

function remove(index: ConversationIndex, id: string): void {
  const summary = index.summaries.entries.get(id);
  if (!summary) {
    index.summaries.files.delete(id);
    return;
  }
  const versions = versionsIn(index, id);
  setSummary(index, id, undefined);
  index.summaries.saveSoon();
  forgetActivity(index, id);
  const parent = parentOf(summary);
  const [otherVersion] = versions.filter(version => version !== id);
  for (const other of [id, ...(parent ? [parent] : []), ...(otherVersion ? [otherVersion] : []), ...(index.helpers.get(id) ?? [])]) changed(index, other);
}

function isSummaryOf(id: string, value: unknown): value is ConversationSummary {
  const summary = value as Partial<ConversationSummary> | undefined;
  return summary?.id === id && typeof summary.title === 'string'
    && Number.isFinite(summary.createdAt) && Number.isFinite(summary.updatedAt);
}

function sameFolder(folder: ConversationSummary['folder'], before: ConversationSummary['folder']): ConversationSummary['folder'] {
  return folder && folder.path === before?.path ? { ...before, ...folder } : folder;
}

/** The error was there already when this chat asked about nothing, as in a FLUJO that did not ask about errors yet. */
const isOldError = (next: ConversationSummary, before: ConversationSummary): boolean =>
  next.waitingFor === 'decision' && next.lastError !== undefined && !before.waitingFor && before.lastError?.message === next.lastError.message;

/** Everything comes from the saved chat. Only what the chat file does not say is taken from before. */
function withWhatWasKnown(summary: ConversationSummary, before: ConversationSummary): ConversationSummary {
  const next: ConversationSummary = isOldError(summary, before) ? omit(summary, 'waitingFor', 'waitingSince', 'waitingText') : { ...summary };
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
function remember(index: ConversationIndex, id: string, summary: unknown, file: FileMark | undefined): void {
  if (isConversationDeleted(id)) return;
  const newer = index.summaries.entries.get(id);
  if (summary === undefined && !newer) index.summaries.put(id, undefined, file);
  if (!isSummaryOf(id, summary)) return;
  if (newer) setSummary(index, id, withWhatWasKnown(newer, summary), index.summaries.files.get(id));
  else setSummary(index, id, summary, file);
}

async function loadSummaryFiles(index: ConversationIndex): Promise<void> {
  await inParallel(await idsIn(index.summariesDir), async id => {
    try {
      const { version, snapshotMtimeMs, snapshotSize, ...summary } =
        JSON.parse(await fs.readFile(path.join(index.summariesDir, `${id}.json`), 'utf8'));
      remember(index, id, summary, version === CONVERSATION_SUMMARY_VERSION ? { mtimeMs: snapshotMtimeMs, size: snapshotSize } : undefined);
    } catch (error) {
      log.warn(`Could not read the summary of chat ${id}; the chat itself is read.`, error);
    }
  });
}

function load(index: ConversationIndex): Promise<void> {
  if (index.loaded) return Promise.resolve();
  return index.loading ??= (async () => {
    await openWaitingDeletions().catch(error => log.warn('Could not read which chats were deleted last.', error));
    if (!await index.summaries.load()) {
      await loadSummaryFiles(index).catch(error => log.warn('Could not read the saved chat summaries.', error));
      index.summaries.saveSoon();
    }
    const there = await index.summaries.forgetGone().catch(error => log.warn('Could not look which chats are still there.', error));
    const { entries, files } = index.summaries;
    index.notReadYet = new Set(there?.filter(id => !entries.has(id) && !files.has(id) && !isConversationDeleted(id)));
    index.loaded = true;
  })();
}

async function folderOf(index: ConversationIndex, id: string): Promise<ConversationSummary['folder']> {
  try {
    const binding = await getChatProject(id);
    return binding && chatFolderOf(binding);
  } catch (error) {
    log.warn(`Could not read the folder of chat ${id}.`, error);
    return index.summaries.entries.get(id)?.folder;
  }
}

async function summaryOf(
  index: ConversationIndex, id: string, state: SharedState, earlier?: ConversationSummary,
): Promise<ConversationSummary> {
  const folder = await folderOf(index, id);
  const before = index.summaries.entries.get(id) ?? earlier;
  const next: ConversationSummary = { ...summarizeConversation(state, id), id, ...(folder ? { folder } : {}) };
  if (FINISHED.has(next.status) && !isStoppedConversation(state)) next.finishedAt = next.updatedAt;
  return before ? withWhatWasKnown(next, before) : next;
}

async function writeSummaryFile(index: ConversationIndex, id: string, summary: ConversationSummary, file: FileMark): Promise<void> {
  await runInWriteChain(`conversation-summaries/${id}`, async () => {
    if (index.summaries.entries.get(id) !== summary) return;
    await writeFileAtomic(path.join(index.summariesDir, `${id}.json`), JSON.stringify({
      version: CONVERSATION_SUMMARY_VERSION, ...summary, snapshotMtimeMs: file.mtimeMs, snapshotSize: file.size,
    }, null, 2));
  });
}

/** Reads one chat file. A save that arrives meanwhile is newer and wins. Returns how its summary is written down. */
async function readChat(
  index: ConversationIndex, id: string, earlier?: ConversationSummary, onlyIfChanged = false,
): Promise<(() => Promise<void>) | undefined> {
  const before = index.summaries.entries.get(id);
  let summary: ConversationSummary;
  let file: FileMark;
  try {
    const opened = await retryTransientFileOperation(
      () => fs.open(path.join(index.chatsDir, `${id}.json`), constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)),
      { label: 'chat-list-open' });
    try {
      const stats = await opened.stat();
      if (!stats.isFile()) throw new Error('This is not a chat file.');
      const state = await withConversationLogReadAdmission(stats.size,
        async () => withSummaryMessages(id, JSON.parse(await opened.readFile('utf8')) as SharedState));
      await forgetOutdatedCopy(id);
      summary = await summaryOf(index, id, state, earlier);
      if (summary.waitingFor !== undefined) waitingStates.set(summary, omit(state, 'messages'));
      file = { mtimeMs: stats.mtimeMs, size: stats.size };
    } finally {
      await opened.close();
    }
  } catch (error) {
    if (fileErrorCode(error) === 'ENOENT') {
      if (index.summaries.entries.get(id) === before) remove(index, id);
      return;
    }
    throw error;
  }
  if (index.summaries.entries.get(id) !== before || isConversationDeleted(id)) return;
  store(index, id, summary, file, onlyIfChanged);
  return () => writeSummaryFile(index, id, summary, file);
}

/** The disk gave the file, but it holds no chat. It is looked at again when it changes. */
const isDamage = (error: unknown) => fileErrorCode(error) === undefined;

/** One chat after the other, the newest first. The disk takes many summaries as fast as one, so nobody waits for each of them. */
async function readChats(index: ConversationIndex, files: ReadonlyArray<ChangedFile>): Promise<void> {
  index.readingBeganAt ??= Date.now();
  for (const listener of index.onReadingBegins) listener();
  index.onReadingBegins.clear();
  const missed = (id: string) => (error: unknown) => {
    if (isTransientFileError(error)) index.hasUnread = true;
    log.warn(`Could not read chat ${id} for the chat list.`, error);
  };
  let writing: Promise<void>[] = [];
  for (const { id, file } of files) {
    if (isConversationDeleted(id)) continue;
    const write = await readChat(index, id, undefined, true).catch((error: unknown) => {
      missed(id)(error);
      if (isDamage(error) && !index.summaries.entries.has(id)) index.summaries.set(id, undefined, file);
    });
    if (write) writing.push(write().catch(missed(id)));
    if (writing.length < FILES_AT_ONCE_WHEN_SOMEBODY_WAITS) continue;
    await Promise.all(writing);
    writing = [];
  }
  await Promise.all(writing);
}

async function compareOnce(index: ConversationIndex): Promise<void> {
  await load(index);
  const started = Date.now();
  const folder = await markOf(index.chatsDir);
  index.hasUnread = false;
  try {
    await index.summaries.compare();
  } finally {
    index.readingBeganAt = undefined;
    index.onReadingBegins.clear();
  }
  const [unreadable] = index.notReadYet;
  index.notReadYet.clear();
  if (unreadable) changed(index, unreadable);
  index.comparedFolder = index.hasUnread ? undefined : folder?.mtimeMs ?? 0;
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

const cannotCompare = (error: unknown) => log.warn('Could not compare the chat list with the chat files.', error);

/** The newest chats, or all when they are read soon. */
function lookFirst(index: ConversationIndex): Promise<void> {
  return index.firstLook ??= new Promise<void>(resolve => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      const wait = Math.max(0, FIRST_LOOK_MS - (Date.now() - (index.readingBeganAt ?? Date.now())));
      timer = setTimeout(resolve, wait);
    };
    if (index.readingBeganAt !== undefined) arm();
    else index.onReadingBegins.add(arm);
    void compare(index).catch(cannotCompare).then(resolve).finally(() => {
      index.onReadingBegins.delete(arm);
      clearTimeout(timer);
    });
  }).finally(() => { index.firstLook = undefined; });
}

/** The runs of an automation that have a chat. */
export interface RunsOfAutomation {
  all: Iterable<string>;
  /** Those that have not come to an end yet. */
  atWork: Iterable<string>;
  /** The one with the newest answer, or the newest one as long as there is no answer. */
  newest: string;
}

export interface ConversationIndexView {
  version: number;
  /** More chats are there. They are being read and follow as changes. */
  isReading: boolean;
  /** Those chats. */
  notReadYet: ReadonlySet<string>;
  get(id: string): ConversationSummary | undefined;
  helpersOf(id: string): Iterable<string>;
  /** All versions of a chat, the oldest first. */
  versionsOf(id: string): readonly string[];
  runsOf(automation: string): RunsOfAutomation | undefined;
  ids(): Iterable<string>;
}

/** What a person sets for a chat counts for all its versions and is saved under the first one. */
export const firstVersionOf = (id: string): string => firstVersionIn(currentIndex(), id);

/** All versions of a chat that are known now. */
export const chatVersionsOf = (id: string): string[] => versionsIn(currentIndex(), id);

/**
 * The chats as far as they are known now. What changed in the files meanwhile follows as a change. Who needs one chat
 * says so with `chat` and does not wait for the newest ones, and it may not be among them yet.
 */
export async function openConversationIndex(chat?: string): Promise<ConversationIndexView> {
  const index = currentIndex();
  await load(index);
  const isFirst = index.firstLook !== undefined || (index.summaries.entries.size === 0 && index.comparedFolder === undefined);
  if (!isFirst) void compareInBackground(index).catch(cannotCompare);
  else if (chat === undefined) await lookFirst(index);
  else void lookFirst(index);
  return {
    get version() { return index.version; },
    get isReading() { return index.notReadYet.size > 0; },
    get notReadYet() { return index.notReadYet; },
    get: id => index.summaries.entries.get(id),
    helpersOf: id => index.helpers.get(id) ?? [],
    versionsOf: id => versionsIn(index, id),
    runsOf: automation => index.runs.get(automation),
    ids: () => index.summaries.entries.keys(),
  };
}

/** The same with every chat, for callers that act on a chat that is not there. */
export async function openWholeConversationIndex(): Promise<ConversationIndexView> {
  const chats = await openConversationIndex();
  if (chats.isReading) await compare(currentIndex()).catch(cannotCompare);
  return chats;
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
  return [...index.summaries.entries.values()];
}

/** Puts a chat that was just saved into the list. A save never waits for the list to be loaded. */
export async function indexSavedConversation(id: string, state: SharedState, file: FileMark): Promise<void> {
  assertSafeCollectionId(id);
  const index = currentIndex();
  void load(index);
  const summary = await summaryOf(index, id, state);
  if (summary.waitingFor !== undefined) waitingStates.set(summary, omit(state, 'messages'));
  const newer = index.summaries.entries.get(id);
  const newerFile = index.summaries.files.get(id);
  if (isConversationDeleted(id) || (newer && newerFile && (newerFile.mtimeMs > file.mtimeMs
    || (newerFile.mtimeMs === file.mtimeMs && newer.updatedAt > summary.updatedAt)))) return;
  const saved = { mtimeMs: file.mtimeMs, size: file.size };
  store(index, id, summary, saved);
  await writeSummaryFile(index, id, summary, saved);
}

/** Reads a chat file that was written or put back by something else than a normal save. `earlier`: its last summary. */
export async function refreshConversationInIndex(id: string, earlier?: ConversationSummary): Promise<void> {
  assertSafeCollectionId(id);
  await (await readChat(currentIndex(), id, earlier))?.();
  tellChange('chats');
}

/** What the list knows of a chat, and the state of the file it is from. */
export interface IndexedChat { summary: ConversationSummary; file?: FileMark }

/** Returns what was known of them. The newest run of an automation goes last: only without it another one is looked for. */
export function removeConversationsFromIndex(ids: Iterable<string>): Map<string, IndexedChat> {
  const index = currentIndex();
  const known = new Map<string, IndexedChat>();
  for (const id of ids) {
    const summary = index.summaries.entries.get(id);
    if (summary) known.set(id, { summary, file: index.summaries.files.get(id) });
  }
  const isNewest = ([id, { summary }]: [string, IndexedChat]) => index.runs.get(automationOf(summary) ?? '')?.newest === id;
  for (const chats of partition([...known], chat => !isNewest(chat))) for (const [id] of chats) remove(index, id);
  tellChange('chats');
  return known;
}

/** Their files did not change since they were taken out. */
export function putConversationsBackInIndex(chats: ReadonlyMap<string, Required<IndexedChat>>): void {
  const index = currentIndex();
  for (const [id, { summary, file }] of chats) store(index, id, summary, file);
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

/** The row of an automation says something else now. `everyRun`: its earlier runs may do too. */
export function touchRunsInIndex(automation: string, everyRun: boolean): void {
  const runs = currentIndex().runs.get(automation);
  if (runs) touchConversationsInIndex(everyRun ? runs.all : [runs.newest]);
}

export function renameAgentInConversationIndex(flowId: string, agentName: string): void {
  const index = host.__flujoConversationIndexes?.get(getWorkspaceDataDir());
  if (!index) return;
  const before = index.version;
  for (const [id, summary] of index.summaries.entries) {
    if (summary.flowId !== flowId || summary.personaId || summary.agentName === agentName) continue;
    index.summaries.entries.set(id, { ...summary, agentName });
    changed(index, id);
  }
  if (index.version === before) return;
  index.summaries.saveSoon();
  tellChange('chats');
}

/** Chats with agents with memory show what those are called now. */
export function renamePersonasInConversationIndex(names: ReadonlyMap<string, string>): void {
  const index = host.__flujoConversationIndexes?.get(getWorkspaceDataDir());
  if (!index) return;
  const before = index.version;
  for (const [id, summary] of index.summaries.entries) {
    const agentName = summary.personaId && !summary.personaArchived ? names.get(summary.personaId) : undefined;
    if (!agentName || summary.agentName === agentName) continue;
    index.summaries.entries.set(id, { ...summary, agentName });
    changed(index, id);
  }
  if (index.version === before) return;
  index.summaries.saveSoon();
  tellChange('chats');
}

export function conversationActivity(id: string): ChatActivity | undefined {
  return currentIndex().activity.get(id)?.says;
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

/** The same for the chats of every workspace, also of those that are made later. */
export function watchEveryConversationIndex(listener: (workspace: string, id: string) => void): () => void {
  everyChatListeners.add(listener);
  return () => { everyChatListeners.delete(listener); };
}

function take(index: ConversationIndex, news: ConversationNews): void {
  if (news.type === 'branch:changed') {
    const before = index.version;
    for (const [chatId, summary] of index.summaries.entries) {
      if (!summary.folder || !sameFilesystemPath(summary.folder.path, news.folder)) continue;
      if ((summary.folder.branch ?? null) === news.branch) continue;
      const folder = news.branch ? { ...summary.folder, branch: news.branch } : omit(summary.folder, 'branch');
      index.summaries.entries.set(chatId, { ...summary, folder });
      changed(index, chatId);
    }
    if (index.version !== before) {
      index.summaries.saveSoon();
      tellChange('chats', index.workspace);
    }
    return;
  }
  const id = news.conversationId;
  const patch = (fields: Partial<ConversationSummary>) => {
    const summary = index.summaries.entries.get(id);
    if (summary) index.summaries.entries.set(id, { ...summary, ...fields });
  };
  const does = (says: ChatActivity, toolCallId?: string) => {
    if (isEqual(says, index.activity.get(id)?.says)) return;
    index.activity.set(id, { says, toolCallId });
    changed(index, id);
  };
  const thinks = () => does(index.steps.get(id) ?? { key: 'chat.step.thought' });
  switch (news.type) {
    case 'model:start':
      if (news.model) patch({ ai: news.model });
      changed(index, id);
      break;
    case 'node:enter': {
      const { nodeName, nodeType } = news.node;
      const summary = index.summaries.entries.get(id);
      if (nodeName && nodeType !== 'finish' && (summary?.agentName || summary?.personaId)) index.steps.set(id, nodeName);
      thinks();
      break;
    }
    case 'tool:result':
      if (index.activity.get(id)?.toolCallId === news.toolCallId) thinks();
      break;
    case 'tool:call': {
      const folder = index.summaries.entries.get(id)?.folder?.path;
      const { key, values } = stepLineOf({ ...factsOf(news), arguments: news.args }, folder);
      const words = values && { values: mapValues(values, value => lineOf(value) ?? '') };
      does({ key, ...words, startedAt: news.timestamp }, news.toolCallId);
      break;
    }
    case 'tool:progress': {
      const text = news.name === 'subflow' && lineOf(news.message);
      if (text) does(text, news.toolCallId);
      break;
    }
    case 'model:status':
      if (news.kind === FLEET_UNREACHABLE_STATUS) changed(index, id);
      break;
    case 'run:start':
      patch({ finishedAt: undefined, lastError: undefined, waitingFor: undefined, waitingSince: undefined, waitingText: undefined, waitingAbout: undefined, resumesAt: undefined });
      changed(index, id);
      break;
    case 'run:done':
    case 'run:paused':
      forgetActivity(index, id);
      changed(index, id);
      break;
    case 'run:held':
    case 'run:begins':
    case 'run:awaiting_approval':
    case 'run:awaiting_question':
    case 'run:awaiting_elicitation':
    case 'run:question_resolved':
    case 'run:elicitation_resolved':
    case 'run:elicitation_cancelled':
    case 'recovery:transition':
    case 'recovery:retry':
    case 'team:moved':
    case 'approval:answered': changed(index, id); break;
    case 'folder:changed':
      void folderOf(index, id).then(folder => {
        patch({ folder: sameFolder(folder, index.summaries.entries.get(id)?.folder) });
        changed(index, id);
        index.summaries.saveSoon();
      });
      break;
  }
}

/** When the chats of every workspace that stand still until an AI takes work again go on. */
export function pausedChatsGoOnAt(): number[] {
  const times: number[] = [];
  for (const { summaries } of host.__flujoConversationIndexes?.values() ?? []) {
    for (const { resumesAt } of summaries.entries.values()) if (resumesAt !== undefined) times.push(resumesAt);
  }
  return times;
}

/** Loads the list and compares it with the chat files, without anybody waiting for it. */
export function startConversationIndex(): void {
  void openConversationIndex().catch(error => log.warn('Could not load the chat list; it is tried again when it is opened.', error));
}
