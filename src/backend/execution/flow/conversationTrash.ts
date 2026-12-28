import path from 'node:path';
import { promises as fs } from 'node:fs';
import { currentAccountPrincipal } from '@/backend/services/accounts/context';
import { withRunResourcesOf } from '@/backend/services/runResources';
import { TRASH_RETENTION_MS } from '@/backend/services/trash';
import type { ConversationSummary } from '@/shared/types/conversationSummary';
import partition from 'lodash/partition';
import { FILES_AT_ONCE_WHEN_SOMEBODY_WAITS, inParallel } from '@/utils/inParallel';
import { createLogger } from '@/utils/logger';
import { assertSafeCollectionId, runInWriteChain } from '@/utils/storage/backend';
import { fileErrorCode, isDiskFull, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { bindToCurrentWorkspace, getWorkspaceDataDir, workspaceCacheKey } from '@/utils/workspace';
import { withWorkspaceMutation } from '@/backend/services/workspace/workspaceMutationGate';
import { unmarkConversationDeleted } from './cancellation';
import { forgetOutbox, openOutbox } from './chatOutbox';
import { inOutboxLane, outboxFile } from './chatOutboxStore';
import { isConversationExecutionLocked, outsideConversationExecutionLock, withConversationExecutionLock } from './conversationExecutionLock';
import { CONVERSATION_FILE_FOLDERS, loadConversationFile } from './conversationFiles';
import {
  listConversationSummaries,
  openConversationIndex,
  openWholeConversationIndex,
  putConversationsBackInIndex,
  refreshConversationInIndex,
  removeConversationsFromIndex,
  touchConversationsInIndex,
  type IndexedChat,
} from './conversationIndex';
import { flushConversationLogForRead } from './conversationLog';
import { forgetConversationMarks } from './conversationMarks';
import { getConversationStates } from './conversationStateRegistry';
import { isConversationPublicationError, publishConversation } from './conversationPublication';
import { inModelTurnQueue } from './modelTurnArchive';
import { summarizeConversation } from './summarizeConversation';
import type { SharedState } from './types';
import { addWaitingDeletion, chatMoved, conversationTrashDir as trashDir, openWaitingDeletions, takeOutOfDeletions } from './waitingDeletions';

const log = createLogger('backend/execution/flow/conversationTrash');

const LONGEST_TIMER_MS = 2_147_483_647;
const FIRST_RETRY_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** One deletion of one chat: a folder `<time>-<id>` with the files at the places they had. `isWaiting`: they still stand there. */
interface TrashRecord extends Partial<IndexedChat> { id: string; deletedAt: number; folder: string; isWaiting?: true; by?: string }
export interface DeletedConversation { summary: ConversationSummary; deletedAt: number; deletedBy?: string }
interface Trash {
  records: Map<string, TrashRecord>;
  timer?: ReturnType<typeof setTimeout>;
  failures: number;
  /** Those whose files did not move into the trash yet, and the work that moves them. */
  waiting: Set<TrashRecord>;
  moving?: Promise<void>;
}

const host = globalThis as typeof globalThis & { __flujoConversationTrash?: Map<string, Promise<Trash>> };
const known = host.__flujoConversationTrash ??= new Map();

const dbDir = () => path.join(getWorkspaceDataDir(), 'db');
const stateFile = (id: string) => path.join(CONVERSATION_FILE_FOLDERS.states, `${id}.json`);
/** Holds who deleted the chat, in a FLUJO with several people. */
const DELETED_BY_FILE = 'deleted-by';
const summaryFile = (id: string) => path.join(CONVERSATION_FILE_FOLDERS.summaries, `${id}.json`);

async function exists(file: string): Promise<boolean> {
  try {
    await retryTransientFileOperation(() => fs.stat(file), { label: 'chat-trash-look' });
    return true;
  } catch (error) {
    if (fileErrorCode(error) === 'ENOENT') return false;
    throw error;
  }
}

/** The saved chat and its log, behind everything that is still being written for this chat. */
async function inPublicationQueue(id: string, task: () => Promise<void>): Promise<void> {
  const move = () => withWorkspaceMutation(task);
  try {
    await publishConversation(workspaceCacheKey('conversation-publication', id), null, move);
  } catch (error) {
    // The queue also turns work away when memory is short. A deletion needs none of it.
    if (!isConversationPublicationError(error)) throw error;
    await move();
  }
}

interface Part { files: string[]; queue(task: () => Promise<void>): Promise<void> }

/** What was said in a chat, beside its state. */
const partsOfTalk = (id: string): Part[] => [
  { files: [summaryFile(id)], queue: task => runInWriteChain(`conversation-summaries/${id}`, task) },
  { files: [path.join(CONVERSATION_FILE_FOLDERS.messages, id), path.join(CONVERSATION_FILE_FOLDERS.logs, `${id}.jsonl`)],
    queue: task => inPublicationQueue(id, task) },
];

/** What belongs to a chat beside its state, each with the queue of the code that writes it. */
function partsBeside(id: string): Part[] {
  return [
    ...partsOfTalk(id),
    { files: [path.join('chat-projects', `${id}.json`)], queue: task => runInWriteChain(`chat-projects/${id}`, task) },
    { files: [path.join('a2a_chats', `${id}.json`)], queue: task => runInWriteChain(`a2a_chats/${id}`, task) },
    { files: [path.join('model-turns', id)], queue: task => inModelTurnQueue(id, task) },
    { files: [path.join('run-resources', id)], queue: task => withRunResourcesOf(id, task) },
    { files: [outboxFile(id)], queue: task => inOutboxLane(id, async () => { forgetOutbox(id); await task(); }) },
  ];
}

async function moveIfThere(from: string, to: string): Promise<boolean> {
  if (!await exists(from)) return false;
  await fs.mkdir(path.dirname(to), { recursive: true });
  await retryTransientFileOperation(() => fs.rename(from, to), { label: 'chat-trash-move' });
  return true;
}

/** The trash as it lies on disk; read once, then kept up to date by the functions here. A failed reading is tried again. */
function openTrash(): Promise<Trash> {
  const key = trashDir();
  const opened = known.get(key);
  if (opened) return opened;
  const opening = (async () => {
    const trash: Trash = { records: new Map(), failures: 0, waiting: new Set() };
    let names: string[] = [];
    try {
      names = await retryTransientFileOperation(() => fs.readdir(trashDir()), { label: 'chat-trash-read' });
    } catch (error) {
      if (fileErrorCode(error) !== 'ENOENT') throw error;
    }
    for (const folder of names) {
      const [, deletedAt, id] = /^(\d+)-([A-Za-z0-9_-]+)$/.exec(folder) ?? [];
      if (id) trash.records.set(folder, { id, deletedAt: Number(deletedAt), folder });
    }
    const left = [...await openWaitingDeletions()].flatMap(([deletedAt, { waiting, by }]) =>
      [...waiting].map(id => letWait(trash, { id, deletedAt, by, folder: `${deletedAt}-${id}` })));
    if (left.length) moveSoon(trash, left);
    return trash;
  })();
  known.set(key, opening);
  opening.catch(() => known.delete(key));
  return opening;
}

async function summaryIn(record: TrashRecord): Promise<ConversationSummary | undefined> {
  if (record.summary) return record.summary;
  const folder = record.isWaiting && await exists(path.join(dbDir(), stateFile(record.id))) ? dbDir() : path.join(trashDir(), record.folder);
  const read = async (file: string) => JSON.parse(await fs.readFile(file, 'utf8'));
  try {
    if (!await exists(path.join(folder, stateFile(record.id)))) return undefined;
    const summary = await read(path.join(folder, summaryFile(record.id)))
      .catch(async () => summarizeConversation(await read(path.join(folder, stateFile(record.id))) as SharedState, record.id));
    if (!record.isWaiting) record.by ??= await fs.readFile(path.join(folder, DELETED_BY_FILE), 'utf8').catch(() => undefined);
    record.summary = { ...summary, id: record.id };
    return record.summary;
  } catch (error) {
    log.warn(`Could not read the deleted chat ${record.id}.`, error);
    return undefined;
  }
}

/** Where the deleted chats are saved, without what belongs to them. */
export async function deletedChatFiles(): Promise<Array<{ id: string; file: string }>> {
  const trash = await openTrash();
  await trash.moving;
  return [...trash.records.values()].map(({ id, folder }) => ({ id, file: path.join(trashDir(), folder, stateFile(id)) }));
}

const newestFirst = (left: TrashRecord, right: TrashRecord) => right.deletedAt - left.deletedAt;

const isUnderWay = ({ status }: ConversationSummary) => status === 'running' || status === 'awaiting_tool_approval';

const firstVersion = (summary: ConversationSummary) => summary.versionOf?.first ?? summary.id;

/** The chats in the trash, each as it was deleted last. */
export async function deletedConversations(): Promise<Map<string, DeletedConversation>> {
  const [trash, chats] = await Promise.all([openTrash(), openConversationIndex()]);
  const found = new Map<string, DeletedConversation>();
  for (const record of [...trash.records.values()].sort(newestFirst)) {
    if (found.has(record.id) || chats.get(record.id)) continue;
    const summary = await summaryIn(record);
    if (summary) found.set(record.id, { summary, deletedAt: record.deletedAt, deletedBy: record.by });
  }
  return found;
}

/** The folder of each chat in the trash. Its files come there soon after it was deleted. A trash nobody can read holds nothing up. */
export async function foldersOfDeletedChats(): Promise<Map<string, string>> {
  try {
    const [trash, chats] = await Promise.all([openTrash(), openConversationIndex()]);
    return new Map([...trash.records.values()].filter(({ id }) => !chats.get(id))
      .sort((left, right) => left.deletedAt - right.deletedAt)
      .map(({ id, folder }) => [id, path.join(trashDir(), folder)]));
  } catch (error) {
    log.warn('Could not read which chats are deleted; what was said in them is not found for now.', error);
    return new Map();
  }
}

async function removePartsBeside(id: string, parts = partsBeside(id)): Promise<void> {
  for (const part of parts) {
    await part.queue(async () => {
      for (const file of part.files) {
        await retryTransientFileOperation(() => fs.rm(path.join(dbDir(), file), { recursive: true, force: true }),
          { label: 'chat-trash-parts' });
      }
    });
  }
}

/** A full disk never keeps a chat from being deleted: the oldest trash makes room. False when there is none left. */
async function folderFor(record: TrashRecord, trash: Trash): Promise<boolean> {
  let oldestLast: TrashRecord[] | undefined;
  for (;;) {
    try {
      await fs.mkdir(path.join(trashDir(), record.folder, CONVERSATION_FILE_FOLDERS.states), { recursive: true });
      return true;
    } catch (error) {
      if (!isDiskFull(error)) throw error;
      oldestLast ??= [...trash.records.values()].filter(other => !other.isWaiting).sort(newestFirst);
      const oldest = oldestLast.pop();
      if (!oldest) return false;
      await throwAway([oldest], trash);
    }
  }
}

function letWait(trash: Trash, record: TrashRecord): TrashRecord {
  const waiting: TrashRecord = { ...record, isWaiting: true };
  trash.records.set(waiting.folder, waiting);
  trash.waiting.add(waiting);
  return waiting;
}

/**
 * From now on these chats are deleted, also after a restart. The caller has marked them. Their files follow behind, once
 * `atRest` says that nothing works in them any more.
 */
export async function putConversationsInTrash(ids: readonly string[], deletedAt: number, atRest: Promise<unknown>): Promise<void> {
  ids.forEach(assertSafeCollectionId);
  const [trash] = await Promise.all([openTrash(), openConversationIndex()]);
  const known = removeConversationsFromIndex(ids);
  const by = currentAccountPrincipal()?.userId;
  const records = ids.map(id => letWait(trash, { id, deletedAt, by, folder: `${deletedAt}-${id}`, ...known.get(id) }));
  await addWaitingDeletion(ids, deletedAt, by);
  moveSoon(trash, records, atRest);
}

/** Waits until the run of the chat has let go of it. */
async function moveOne(trash: Trash, record: TrashRecord): Promise<void> {
  try {
    await withConversationExecutionLock(record.id, async () => {
      if (!trash.waiting.has(record)) return;
      getConversationStates().delete(record.id);
      await moveConversationToTrash(record.id, record.deletedAt);
      await chatMoved(record.id, record.deletedAt);
    });
  } catch (error) {
    record.file = undefined;
    log.warn(`The files of the deleted chat ${record.id} did not move into the trash; it is tried again.`, error);
  }
}

/** One chat after the other, so whoever reads or saves a chat meanwhile is never behind many of these. */
async function moveAll(trash: Trash, records: readonly TrashRecord[]): Promise<void> {
  const [atWork, atRest] = partition(records, ({ id }) => isConversationExecutionLocked(id));
  const letGo = Promise.all(atWork.map(record => moveOne(trash, record)));
  for (const record of atRest) await moveOne(trash, record);
  void letGo.then(() => {
    const left = records.filter(record => trash.waiting.has(record));
    if (left.length) setTimeout(bindToCurrentWorkspace(() => moveSoon(trash, left)), FIRST_RETRY_MS).unref?.();
  });
}

function moveSoon(trash: Trash, records: readonly TrashRecord[], atRest?: Promise<unknown>): void {
  const before = trash.moving;
  trash.moving = outsideConversationExecutionLock(async () => {
    await Promise.allSettled([before, atRest]);
    await moveAll(trash, records);
  });
}

/** Waits until the deleted chat with this id, if there is one, is in the trash with its files. */
export async function deletedChatMoved(id: string): Promise<void> {
  const trash = await openTrash();
  for (const record of trash.waiting) {
    if (record.id !== id) continue;
    await moveOne(trash, record);
    if (trash.waiting.has(record)) throw new Error(`The deleted chat ${id} could not be moved into the trash yet.`);
  }
}

/** Another chat gets this id, or the same one from elsewhere. A deleted one that had it goes into the trash first. */
export async function makeRoomFor(id: string): Promise<void> {
  await deletedChatMoved(id);
  await takeOutOfDeletions(new Set([id]));
  unmarkConversationDeleted(id);
}

/** For whoever needs the files of deleted chats in their final place. */
export async function deletedChatsMoved(): Promise<void> {
  const trash = await openTrash();
  await trash.moving;
  await Promise.all([...trash.waiting].map(record => moveOne(trash, record)));
}

/** The caller holds the lock of the chat and has marked it as deleted. The chat is deleted as soon as its state has moved. */
export const moveConversationToTrash = (id: string, deletedAt: number): Promise<void> => moveToTrash(id, deletedAt, partsBeside(id));

/**
 * Makes room for the same chat as a backup has it: what was said in it goes into the trash, its files stay. The caller
 * holds the lock of the chat. Asked again after an interruption, what lies in the trash since the first time stays there.
 */
export async function setConversationAside(id: string, at: number): Promise<void> {
  const { records } = await openTrash();
  if (!records.has(`${at}-${id}`) || !await exists(path.join(trashDir(), `${at}-${id}`, stateFile(id)))) return moveToTrash(id, at, partsOfTalk(id));
  await removePartsBeside(id, partsOfTalk(id));
}

export async function conversationsSetAside(at: number): Promise<string[]> {
  return [...(await openTrash()).records.values()].filter(({ deletedAt }) => deletedAt === at).map(({ id }) => id);
}

/** Takes the place of the chat a backup had. That one stays in the trash until its time is over. */
export function putConversationBack(id: string, at: number): Promise<void> {
  return withConversationExecutionLock(id, async () => {
    const trash = await openTrash();
    const record = trash.records.get(`${at}-${id}`);
    if (!record) return;
    await flushConversationLogForRead(id);
    await putBack(record, trash);
    getConversationStates().delete(id);
    await refreshConversationInIndex(id);
  });
}

async function moveToTrash(id: string, deletedAt: number, parts: readonly Part[]): Promise<void> {
  assertSafeCollectionId(id);
  const [trash, chats] = await Promise.all([openTrash(), openConversationIndex()]);
  await flushConversationLogForRead(id);
  const state = path.join(dbDir(), stateFile(id));
  const name = `${deletedAt}-${id}`;
  const own: TrashRecord = trash.records.get(name) ?? { id, deletedAt, folder: name, summary: chats.get(id) };
  const record: TrashRecord | undefined = await exists(state) || await exists(path.join(trashDir(), name, stateFile(id)))
    ? own : [...trash.records.values()].filter(other => other.id === id && other !== own).sort(newestFirst)[0];
  const folder = record && path.join(trashDir(), record.folder);
  const kept = record !== undefined && await folderFor(record, trash);
  if (kept && record.by) {
    await fs.writeFile(path.join(folder!, DELETED_BY_FILE), record.by)
      .catch(error => log.warn(`Who deleted the chat ${id} could not be written down.`, error));
  }
  await inPublicationQueue(id, async () => {
    if (kept) await moveIfThere(state, path.join(folder!, stateFile(id)));
    else await fs.rm(state, { force: true });
  });
  delete own.isWaiting;
  trash.records.delete(name);
  if (kept) trash.records.set(record.folder, record);
  if (chats.get(id)) removeConversationsFromIndex([id]);
  else if (!kept) touchConversationsInIndex([id]);
  for (const part of parts) {
    try {
      await part.queue(async () => {
        for (const file of part.files) {
          if (kept) await moveIfThere(path.join(dbDir(), file), path.join(folder!, file));
          else await fs.rm(path.join(dbDir(), file), { recursive: true, force: true });
        }
      });
    } catch (error) {
      log.warn(`A part of the deleted chat ${id} stays behind until the trash is emptied.`, error);
    }
  }
  trash.waiting.delete(own);
  sweepLater(trash);
}

/**
 * Puts one chat back. The state comes last, so a restore that was interrupted goes on where it stopped. What was written
 * at a place meanwhile is never overwritten: it goes into the record, which then stays until its time is over.
 */
async function putBack(record: TrashRecord, trash: Trash): Promise<void> {
  const { id } = record;
  const folder = path.join(trashDir(), record.folder);
  let kept = false;
  for (const part of [...partsBeside(id), { files: [stateFile(id)], queue: (task: () => Promise<void>) => inPublicationQueue(id, task) }]) {
    await part.queue(async () => {
      for (const file of part.files) {
        const [from, to] = [path.join(folder, file), path.join(dbDir(), file)];
        if (!await exists(from)) continue;
        if (await exists(to)) kept = await moveIfThere(to, path.join(folder, `replaced-${Date.now()}`, file)) || kept;
        await moveIfThere(from, to);
      }
    });
  }
  if (kept) return;
  await retryTransientFileOperation(() => fs.rm(folder, { recursive: true, force: true }), { label: 'chat-trash-restored' });
  trash.records.delete(record.folder);
}

/** Chats whose files never left their place are back as soon as the list knows them. Returns those. */
function takeBackAtOnce(ids: ReadonlySet<string>, trash: Trash): Set<string> {
  const back = new Map<string, Required<IndexedChat>>();
  for (const record of trash.waiting) {
    const { id, summary, file } = record;
    if (!ids.has(id) || !summary || !file || isUnderWay(summary) || summary.owesResult || isConversationExecutionLocked(id)) continue;
    trash.waiting.delete(record);
    trash.records.delete(record.folder);
    unmarkConversationDeleted(id);
    back.set(id, { summary, file });
  }
  if (back.size) putConversationsBackInIndex(back);
  return new Set(back.keys());
}

/** What was asked in it is asked again, and what was in the middle of its work goes on. The caller holds the lock of the chat. */
async function pickUp(id: string): Promise<void> {
  const chat = await loadConversationFile<SharedState | undefined>(id, undefined);
  if (!chat) return;
  const [{ bringToRest, goesOnFromTrash }, { persistConversationAtRest }, { recordWaitingHumanTask }] = await Promise.all([
    import('./interruptedRun'), import('./persistConversationState'), import('@/backend/services/humanTasks/humanTaskIndex')]);
  if (!goesOnFromTrash(chat)) await bringToRest(chat);
  await persistConversationAtRest(id, chat);
  await recordWaitingHumanTask(chat, id, chat.pendingToolCalls?.map(call => call.id) ?? []);
}

/** A deletion that did not succeed leaves its chat as it was: it goes on. */
export async function undoFailedDeletion(id: string): Promise<void> {
  unmarkConversationDeleted(id);
  await withConversationExecutionLock(id, async () => { if (!getConversationStates().has(id)) await pickUp(id); });
  await goOnWithWork([id]);
}

async function goOnWithWork(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const { goOnWith } = await import('@/backend/services/pendingInputs/goOnAfterRestart');
  for (const id of ids) await goOnWith(id);
}

/**
 * Brings chats back, with the versions and helpers that were deleted together with them. A chat that is there already counts as
 * restored, so the same request can be made again. Returns the chats that were asked for and are there now.
 */
export async function restoreConversations(
  ids: string[],
  mayRestore: (summary: ConversationSummary) => boolean,
): Promise<string[]> {
  const trash = await openTrash();
  const deleted = await deletedConversations();
  const back = new Set(ids.filter(id => { const found = deleted.get(id); return found && mayRestore(found.summary); }));
  const helpers = new Map<string, string[]>();
  const versions = new Map<string, string[]>();
  const put = (under: Map<string, string[]>, key: string, id: string) => under.set(key, [...under.get(key) ?? [], id]);
  for (const [id, { summary }] of deleted) {
    if (summary.parentConversationId) put(helpers, summary.parentConversationId, id);
    put(versions, firstVersion(summary), id);
  }
  for (const id of back) {
    const { summary, deletedAt } = deleted.get(id)!;
    for (const other of [...helpers.get(id) ?? [], ...versions.get(firstVersion(summary))!]) {
      if (deleted.get(other)!.deletedAt === deletedAt) back.add(other);
    }
  }
  await takeOutOfDeletions(back);
  const isBack = takeBackAtOnce(back, trash);
  const cutOff: string[] = [];
  await inParallel([...back].filter(id => !isBack.has(id)), async (id) => {
    await withConversationExecutionLock(id, async () => {
      const { deletedAt, summary } = deleted.get(id)!;
      const record = trash.records.get(`${deletedAt}-${id}`);
      if (record) {
        trash.waiting.delete(record);
        await putBack(record, trash);
      }
      unmarkConversationDeleted(id);
      if (isUnderWay(summary) || summary.owesResult) await pickUp(id);
      else await refreshConversationInIndex(id, summary);
      if (isUnderWay(summary)) cutOff.push(id);
    });
  }, FILES_AT_ONCE_WHEN_SOMEBODY_WAITS);
  const { deliverSoon } = await import('./chatDelivery');
  await inParallel([...back], async (id) => {
    const outbox = await inOutboxLane(id, () => openOutbox(id))
      .catch(error => { log.warn(`Could not reopen the outbox of restored chat ${id}.`, error); return undefined; });
    if (outbox?.messages.length) deliverSoon(id);
  }, FILES_AT_ONCE_WHEN_SOMEBODY_WAITS);
  await goOnWithWork(cutOff);
  const [{ resumeTeamsOfRestoredChat }, { resumeChatGoalsOfRestoredChats }, { resumeWorkflowsOfRestoredChats }] = await Promise.all([
    import('@/backend/services/ultrateam'),
    import('@/backend/services/chatGoals/chatGoalRuntime'),
    import('./ultracode/workflowEngine'),
  ]);
  await Promise.all([
    ...[...back].map(id => resumeTeamsOfRestoredChat(id)
      .catch(error => log.warn(`Could not resume a team of restored chat ${id}; the team sweep tries again.`, error))),
    resumeChatGoalsOfRestoredChats(back)
      .catch(error => log.warn('Could not resume the goals of restored chats; the goal sweep tries again.', error)),
    resumeWorkflowsOfRestoredChats(back)
      .catch(error => log.warn('Could not resume the workflows of restored chats; the workflow sweep tries again.', error)),
  ]);
  for (const id of ids) if (!deleted.has(id)) unmarkConversationDeleted(id);
  const chats = await openConversationIndex();
  return ids.filter(id => { const chat = chats.get(id); return chat && mayRestore(chat); });
}

/** The marks of a chat stand under its first version. Nobody needs them once no version is left, in the list or in the trash. */
async function forgetMarksOf(gone: ReadonlySet<string>): Promise<void> {
  const [trash, chats] = await Promise.all([openTrash(), openWholeConversationIndex()]);
  const over = new Set(gone);
  const left = new Set<string>();
  for (const record of trash.records.values()) {
    const summary = await summaryIn(record);
    if (summary) (gone.has(record.id) ? over : left).add(firstVersion(summary));
  }
  const isLeft = (id: string) => left.has(id) || chats.versionsOf(id).some(version => chats.get(version));
  await forgetConversationMarks(new Set([...over].filter(id => !isLeft(id))));
}

/** The chats that were deleted from one moment on, until another. */
export async function restoreConversationsDeletedSince(from: number, until = Infinity): Promise<void> {
  await listConversationSummaries();
  const deleted = await deletedConversations();
  await restoreConversations([...deleted].filter(([, { deletedAt }]) => deletedAt >= from && deletedAt <= until).map(([id]) => id), () => true);
}

/**
 * Removes what these chats left outside the trash, while their records are still in it: what cannot be removed now is
 * found again with the next try. Returns the chats that have to wait for it.
 */
async function removeRecordsOf(chats: ReadonlySet<string>): Promise<Set<string>> {
  if (!chats.size) return new Set();
  try {
    const { deleteChatRecords } = await import('@/backend/services/storageCare/chatRecords');
    const unfinished = await deleteChatRecords(chats);
    await forgetMarksOf(new Set([...chats].filter(id => !unfinished.has(id))));
    return unfinished;
  } catch (error) {
    log.warn('Could not remove what deleted chats left behind; it is tried again.', error);
    return new Set(chats);
  }
}

/** False when something is left. Never throws. */
async function throwAway(records: TrashRecord[], trash: Trash): Promise<boolean> {
  for (const record of records) if (record.isWaiting) await moveOne(trash, record);
  const meant = new Set(records);
  const staying = new Set([...trash.records.values()].filter(record => !meant.has(record)).map(record => record.id));
  const last = new Set<string>();
  const waiting = new Set(records.filter(record => record.isWaiting).map(({ id }) => id));
  for (const { id } of records) {
    try {
      if (!staying.has(id) && !await exists(path.join(dbDir(), stateFile(id)))) last.add(id);
    } catch (error) {
      waiting.add(id);
      log.warn(`Could not look for chat ${id}; its trash is emptied with the next try.`, error);
    }
  }
  for (const id of await removeRecordsOf(last)) waiting.add(id);
  const gone = new Set<string>();
  let all = waiting.size === 0;
  for (const record of records) {
    if (waiting.has(record.id)) continue;
    try {
      if (last.has(record.id)) await removePartsBeside(record.id);
      await retryTransientFileOperation(() => fs.rm(path.join(trashDir(), record.folder), { recursive: true, force: true }),
        { label: 'chat-trash-empty' });
      trash.records.delete(record.folder);
      if (last.has(record.id)) gone.add(record.id);
    } catch (error) {
      all = false;
      log.warn(`Could not empty the trash of chat ${record.id}; it is tried again.`, error);
    }
  }
  if (gone.size) touchConversationsInIndex(gone);
  return all;
}

/** Empties the trash now, of these chats. */
export async function emptyConversationTrash(isMeant: (summary: ConversationSummary) => boolean): Promise<void> {
  const trash = await openTrash();
  const meant: TrashRecord[] = [];
  for (const record of trash.records.values()) {
    const summary = await summaryIn(record);
    if (summary && isMeant(summary)) meant.push(record);
  }
  if (!await throwAway(meant, trash)) throw new Error('Not all deleted chats could be removed.');
}

function sweepLater(trash: Trash, waitAtLeast = 0): void {
  if (trash.timer || trash.records.size === 0) return;
  const oldest = Math.min(...[...trash.records.values()].map(record => record.deletedAt));
  const wait = Math.max(waitAtLeast, oldest + TRASH_RETENTION_MS - Date.now());
  trash.timer = setTimeout(bindToCurrentWorkspace(() => {
    trash.timer = undefined;
    void sweep(trash);
  }), Math.min(LONGEST_TIMER_MS, wait));
  trash.timer.unref?.();
}

async function sweep(trash: Trash): Promise<void> {
  const over = [...trash.records.values()].filter(record => record.deletedAt + TRASH_RETENTION_MS <= Date.now());
  trash.failures = await throwAway(over, trash) ? 0 : trash.failures + 1;
  sweepLater(trash, trash.failures ? Math.min(LONGEST_TIMER_MS, FIRST_RETRY_MS * 2 ** trash.failures) : 0);
}

/** Nobody looks for a try of an agent long after it. Then it goes the way of every deleted chat. */
async function putOldTriesAway(): Promise<void> {
  await listConversationSummaries();
  const chats = await openConversationIndex();
  const isOld = (id: string) => chats.get(id)!.updatedAt + TRASH_RETENTION_MS <= Date.now();
  const old = [...chats.ids()].filter(id => chats.get(id)!.isTry && chats.versionsOf(id).every(isOld));
  if (old.length === 0) return;
  const { deleteConversations } = await import('./deleteConversations');
  await deleteConversations(old, 'never', 'helpers-too');
}

/** Runs beside the start of the server: a trash that cannot be read or emptied never holds anything up. */
export function startConversationTrash(): void {
  setInterval(bindToCurrentWorkspace(() => void putOldTriesAway()
    .catch(error => log.warn('Old tries of agents stay for another day.', error))), DAY_MS).unref();
  void openTrash().then(async trash => {
    await sweep(trash);
    await putOldTriesAway();
    const { deleteOwnerRunsWithoutChat } = await import('@/backend/services/storageCare/chatRecords');
    const inTrash = new Set([...trash.records.values()].map(({ id }) => id));
    await deleteOwnerRunsWithoutChat(id => inTrash.has(id));
  }).catch(error => log.warn('The trash of the chats could not be looked through; it is tried again when it is used.', error));
}
