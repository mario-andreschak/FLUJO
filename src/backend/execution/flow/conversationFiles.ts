import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import sumBy from 'lodash/sumBy';
import { withoutOldSessions } from '@/backend/services/model/adapters/responsesSessionState';
import { followAppNames } from './appNamesInChat';
import { withConversationExecutionLock } from './conversationExecutionLock';
import { withConversationLogReadAdmission } from './conversationLogReadAdmission';
import { freezeFinishedMessage, freezeFinishedMessages } from './conversationMessages';
import { KindInChats } from './grownChat';
import { inShortTurns, shortTurn } from '@/utils/shortTurn';
import {
  chatHistory,
  isInModelContext,
  mergeShownMessages,
  setChatHistory,
  tellsContextUsage,
  tellsMachine,
  type ChatHistory,
  type LogPosition,
} from './shownMessages';
import type { ConversationMessageSegment, FlujoChatMessage } from '@/shared/types/chat';
import {
  assertSafeCollectionId,
  getCollectionItemStats,
  listCollectionItemIds,
  listCollectionItemEntriesStrict,
  loadItem,
  loadItemForBackup,
  saveItem,
  withConversationSnapshot,
} from '@/utils/storage/backend';
import { getWorkspaceDataDir, workspaceCacheKey } from '@/utils/workspace';
import type { MessagePage, TurnPart } from '@/shared/types/chatPage';
import type { StorageKey } from '@/shared/types/storage';
import { belongsToTalk, startsTurn, turnPartOf, turnsCutBy, withFiles } from '@/shared/utils/talkTurns';
import { publishConversation } from './conversationPublication';
import { getConversationStates } from './conversationStateRegistry';
import { withConversationPublicationIntent } from './conversationPublicationIO';
import { isWaitingForTrash, openWaitingDeletions } from './waitingDeletions';
import { withWorkspaceMutation } from '@/backend/services/workspace/workspaceMutationGate';
import { isNotThere, removeWithRetry, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { markOf } from '@/utils/storage/folderIndex';
import type { FileMark } from '@/utils/storage/storedChanges';
import { createLogger } from '@/utils/logger';

/**
 * The saved form of a chat. `<id>.json` holds everything but the messages; it names the
 * message files, each with up to 200 messages or 1 MB. A message file never changes: a save
 * writes the groups that are new under new names, then replaces `<id>.json`, and only then
 * removes the files it no longer names. So a crash at any point leaves a whole chat.
 */
const log = createLogger('backend/execution/flow/conversationFiles');

export const CONVERSATION_FILE_FOLDERS = Object.freeze({
  states: 'conversations',
  logs: 'conversation-logs',
  messages: 'conversation-messages',
  summaries: 'conversation-summaries',
});

const COLLECTION = CONVERSATION_FILE_FOLDERS.states;
const LOG_FOLDER = CONVERSATION_FILE_FOLDERS.logs;
const MESSAGE_FOLDER = CONVERSATION_FILE_FOLDERS.messages;
const SUMMARY_FOLDER = CONVERSATION_FILE_FOLDERS.summaries;
const SEGMENT_MESSAGES = 200;
const SEGMENT_BYTES = 1024 * 1024;
const FILES_AT_ONCE = 8;
const SEPARATELY_SAVED = new Set(['messages', 'openMessage']);

/** What `<id>.json` holds: the state, and where its messages are. */
type SavedChat = Record<string, unknown> & {
  messages?: FlujoChatMessage[];
  messageSegments?: ConversationMessageSegment[];
  /** Messages for the AI that the chat never shows, with their place among the ones it is given. */
  systemMessages?: Array<{ index: number; message: FlujoChatMessage }>;
  /** Everything in the log up to here is part of the messages. Without it the whole log has to be read. */
  coveredLogPosition?: LogPosition;
};

/** A saved chat without its messages. The type keeps it from being saved as if it had none. */
export type ConversationMetadata<T> = Omit<T, 'messages' | 'openMessage'> & Pick<SavedChat, 'messageSegments' | 'coveredLogPosition'>;

export interface ConversationMessagePageQuery {
  limit: number;
  before?: string;
  after?: string;
  around?: string;
  /** The place of the first message, counted from 0. Without it and an anchor, the page is the last one. */
  from?: number;
}

export interface ConversationMessagePage extends Pick<MessagePage, 'begin' | 'end'> {
  messages: FlujoChatMessage[];
  totalCount: number;
  startIndex: number;
  endIndex: number;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
}

export class ConversationMessageNotFoundError extends Error {
  constructor(readonly messageId: string) {
    super(`Conversation message not found: ${messageId}`);
    this.name = 'ConversationMessageNotFoundError';
  }
}

const databaseDirectory = () => path.join(getWorkspaceDataDir(), 'db');

export const conversationStateFiles = () => path.join(databaseDirectory(), COLLECTION);
export const conversationLogFiles = () => path.join(databaseDirectory(), LOG_FOLDER);
export const conversationSummaryFiles = () => path.join(databaseDirectory(), SUMMARY_FOLDER);
/** What the search reads, and the copy it searches in. */
export const conversationSearchFiles = () => ({
  home: databaseDirectory(),
  folders: CONVERSATION_FILE_FOLDERS,
  database: path.join(databaseDirectory(), 'search', 'chats.sqlite'),
});
export const portableConversationStateFiles = () => path.posix.join('db', COLLECTION);

export function portableConversationMessageFiles(conversationId: string): string {
  assertSafeCollectionId(conversationId);
  return path.posix.join('db', MESSAGE_FOLDER, conversationId);
}

export function portableConversationStateFile(conversationId: string): string {
  assertSafeCollectionId(conversationId);
  return path.posix.join(portableConversationStateFiles(), `${conversationId}.json`);
}

export function conversationIdFromPortableStateFile(relative: string): string | undefined {
  const prefix = `${portableConversationStateFiles()}/`;
  if (!relative.startsWith(prefix) || !relative.endsWith('.json')) return undefined;
  const conversationId = relative.slice(prefix.length, -'.json'.length);
  if (!conversationId || conversationId.includes('/')) return undefined;
  assertSafeCollectionId(conversationId);
  return conversationId;
}

export function conversationMessageFiles(conversationId: string): string {
  assertSafeCollectionId(conversationId);
  return path.join(databaseDirectory(), MESSAGE_FOLDER, conversationId);
}

export function conversationStateFile(conversationId: string): string {
  assertSafeCollectionId(conversationId);
  return path.join(conversationStateFiles(), `${conversationId}.json`);
}

export function conversationLogFile(conversationId: string): string {
  assertSafeCollectionId(conversationId);
  return path.join(conversationLogFiles(), `${conversationId}.jsonl`);
}

function conversationSummaryFile(conversationId: string): string {
  assertSafeCollectionId(conversationId);
  return path.join(conversationSummaryFiles(), `${conversationId}.json`);
}

function conversationStorageKey(conversationId: string): StorageKey {
  assertSafeCollectionId(conversationId);
  return `${COLLECTION}/${conversationId}` as StorageKey;
}

function segmentStorageKey(conversationId: string, file: string): StorageKey {
  assertSafeCollectionId(conversationId);
  assertSafeCollectionId(file.slice(0, -'.json'.length));
  return `${MESSAGE_FOLDER}/${conversationId}/${file.slice(0, -'.json'.length)}` as StorageKey;
}

const publicationKey = (conversationId: string) => workspaceCacheKey('conversation-publication', conversationId);

type MessageGroup = { messages: readonly FlujoChatMessage[]; bytes: number; saved?: { home: string; segment: ConversationMessageSegment } };
const host = globalThis as typeof globalThis & {
  /** The saved group that begins with a message, for as long as that message is in memory. */
  __flujoSavedMessageGroupsV1?: WeakMap<object, MessageGroup>;
};
const savedGroups = host.__flujoSavedMessageGroupsV1 ??= new WeakMap();

function jsonBytes(value: unknown): number {
  if (typeof value === 'string') return Buffer.byteLength(value) + 2;
  if (value === null || typeof value !== 'object') return 8;
  let bytes = 2;
  for (const [key, child] of Object.entries(value)) bytes += key.length + 4 + jsonBytes(child);
  return bytes;
}

function idMark(id: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < id.length; index++) hash = Math.imul(hash ^ id.charCodeAt(index), 0x01000193);
  return (hash ^ (hash >>> 16)) & 0xffff;
}

function idMarks(messages: readonly FlujoChatMessage[]): string {
  const marks = Buffer.alloc(messages.length * 2);
  messages.forEach((message, index) => marks.writeUInt16LE(idMark(message.id), index * 2));
  return marks.toString('base64');
}

function mayHoldMessage(segment: ConversationMessageSegment, id: string): boolean {
  const mark = idMark(id), marks = Buffer.from(segment.idMarks, 'base64');
  for (let offset = 0; offset + 1 < marks.length; offset += 2) if (marks.readUInt16LE(offset) === mark) return true;
  return false;
}

/**
 * Keeps every group that is saved unchanged. New messages can no longer change in place, and join
 * the group before them while it has room. Other work runs in between.
 */
async function groupMessages(home: string, messages: readonly FlujoChatMessage[], present: ReadonlySet<string>): Promise<MessageGroup[]> {
  const groups: MessageGroup[] = [];
  let open: { messages: FlujoChatMessage[]; bytes: number } | undefined;
  for (let at = 0; at < messages.length;) {
    const saved = savedGroups.get(messages[at]);
    if (saved?.saved?.home === home && present.has(saved.saved.segment.file)
      && saved.messages.every((message, index) => message === messages[at + index])) {
      groups.push(saved);
      open = undefined;
      at += saved.messages.length;
      continue;
    }
    await shortTurn();
    const message = freezeFinishedMessage(messages[at++]), bytes = jsonBytes(message);
    const last = groups.at(-1);
    if (last && last.messages.length < SEGMENT_MESSAGES && last.bytes + bytes <= SEGMENT_BYTES) {
      if (!open) groups[groups.length - 1] = open = { messages: [...last.messages], bytes: last.bytes };
      open.messages.push(message);
      open.bytes += bytes;
    } else {
      groups.push(open = { messages: [message], bytes });
    }
  }
  return groups;
}

async function filesOf(home: string): Promise<string[]> {
  try { return await fs.readdir(home); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function saveGroup(conversationId: string, home: string, position: number, group: MessageGroup): Promise<void> {
  if (group.saved) return;
  const { messages, bytes } = group, first = messages[0], last = messages[messages.length - 1];
  const file = `${position}-${randomUUID()}.json`;
  await saveItem(segmentStorageKey(conversationId, file), messages);
  group.saved = { home, segment: { file, count: messages.length, bytes, idMarks: idMarks(messages),
    firstId: first.id, lastId: last.id, firstAt: first.timestamp, lastAt: last.timestamp, turn: turnPartOf(messages),
    ...(messages.some(message => isInModelContext(message) && tellsContextUsage(message)) ? { tellsContextUsage: true } : {}),
    ...(messages.some(message => isInModelContext(message) && tellsMachine(message)) ? { tellsMachine: true } : {}) } };
}

/** Settles only when no task is running any more, also after a failure. */
async function eachAtOnce<T>(items: readonly T[], task: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = await Promise.allSettled(Array.from({ length: Math.min(FILES_AT_ONCE, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      try { await task(items[index], index); }
      catch (error) { next = items.length; throw error; }
    }
  }));
  const failed = workers.find(worker => worker.status === 'rejected');
  if (failed) throw failed.reason;
}

interface CapturedChat {
  messages: readonly FlujoChatMessage[];
  logged: readonly FlujoChatMessage[];
  history: ChatHistory;
}

/** The chat's messages at this moment. */
export function captureChat(state: object): CapturedChat {
  const history = chatHistory(state);
  return { messages: ((state as SavedChat).messages ?? []).slice(), logged: history.logged.list().slice(), history };
}

const messagesForAiOnly = new KindInChats(({ role }) => role === 'system');

async function holdsEvery(logged: readonly FlujoChatMessage[], messages: readonly FlujoChatMessage[]): Promise<boolean> {
  const ids = new Set<string>();
  await inShortTurns(logged, message => { ids.add(message.id); });
  let holds = true;
  await inShortTurns(messages, message => { holds &&= message.role === 'system' || ids.has(message.id); });
  return holds;
}

/**
 * Saves a captured chat inside its publication. `metadata` is the captured rest of the state.
 * A chat whose log does not hold its messages yet is saved in one piece, so that FLUJO 3.51.4
 * and older, which know only the log and the one piece, can always open what they find.
 */
export async function writeConversationFile(conversationId: string, metadata: object, chat: CapturedChat): Promise<void> {
  const home = conversationMessageFiles(conversationId), state = withoutSavedForm(metadata as SavedChat);
  await withWorkspaceMutation(() => withConversationPublicationIntent(conversationId, async () => {
    const present = await filesOf(home);
    const { covered } = chat.history;
    chat.history.holdsChat ||= await holdsEvery(chat.logged, chat.messages);
    const groups: MessageGroup[] = [];
    let saved: SavedChat = { ...state, messages: chat.messages as FlujoChatMessage[] };
    try {
      if (covered && covered.offset > 0 && chat.history.holdsChat) {
        groups.push(...await groupMessages(home, mergeShownMessages(chat.logged, chat.messages, id => chat.history.logged.get(id)), new Set(present)));
        await eachAtOnce(groups, (group, index) => saveGroup(conversationId, home, index, group));
        const systemMessages = messagesForAiOnly.of(chat.messages).map(index => ({ index, message: chat.messages[index] }));
        saved = {
          ...state,
          messages: [],
          messageSegments: groups.map(group => group.saved!.segment),
          ...(systemMessages.length > 0 ? { systemMessages } : {}),
          coveredLogPosition: covered,
        };
      }
      await saveItem(conversationStorageKey(conversationId), saved);
    } catch (error) {
      await removeUnnamedFiles(conversationId, home);
      throw error;
    }
    for (const group of groups) savedGroups.set(group.messages[0], group);
    chat.history.file = await fileNow(conversationId);
    chat.history.savedBytes = groups.length > 0 ? sumBy(groups, 'bytes') : undefined;
    const named = new Set(groups.map(group => group.saved!.segment.file));
    await removeFiles(home, present.filter(file => !named.has(file)));
  }));
}

/**
 * Writes the next messages of a chat that comes piece by piece, because all of it may be more than the memory holds.
 * `position`: how many files it has. `saveConversationOfFiles` makes a chat of them.
 */
export async function saveMessageFiles(
  conversationId: string, messages: readonly FlujoChatMessage[], position: number,
): Promise<ConversationMessageSegment[]> {
  const home = conversationMessageFiles(conversationId);
  const groups = await groupMessages(home, messages, new Set());
  await eachAtOnce(groups, (group, index) => saveGroup(conversationId, home, position + index, group));
  return groups.map(group => group.saved!.segment);
}

/** Saves a chat whose messages and log are on the disk already. */
export async function saveConversationOfFiles(
  conversationId: string, state: object, messageSegments: readonly ConversationMessageSegment[],
): Promise<void> {
  const saved = { ...withoutSavedForm(state as SavedChat), messages: [], messageSegments, coveredLogPosition: chatHistory(state).covered };
  await publishConversation(publicationKey(conversationId), null, () => withWorkspaceMutation(
    () => withConversationPublicationIntent(conversationId, async () => {
      await saveItem(conversationStorageKey(conversationId), saved);
      await removeUnnamedFiles(conversationId, conversationMessageFiles(conversationId));
    })));
  getConversationStates().delete(conversationId);
}

/** Removes the messages of a chat that never became one. */
export function removeMessageFiles(conversationId: string): Promise<void> {
  return removeWithRetry(conversationMessageFiles(conversationId));
}

/** Files a save no longer names. One that cannot be removed now is found again by the next save. */
async function removeFiles(home: string, files: readonly string[]): Promise<void> {
  await eachAtOnce(files, async file => {
    try { await retryTransientFileOperation(() => fs.unlink(path.join(home, file)), { label: 'chat-messages-cleanup' }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('An unused chat message file stays until the next save', { file, error });
    }
  });
}

/**
 * A save that failed leaves nothing behind, so a full disk does not get fuller with every attempt.
 * The chat on the disk decides what stays: it may have been replaced before the failure.
 */
async function removeUnnamedFiles(conversationId: string, home: string): Promise<void> {
  try {
    const saved = await loadItemForBackup<SavedChat | undefined>(conversationStorageKey(conversationId), undefined);
    const named = new Set(saved?.messageSegments?.map(segment => segment.file));
    await removeFiles(home, (await filesOf(home)).filter(file => !named.has(file)));
  } catch (error) { log.warn('Message files of a failed save stay until the next save', { conversationId, error }); }
}

export function saveConversationFile<T>(conversationId: string, value: T): Promise<void> {
  if (value === null || typeof value !== 'object') return saveItem(conversationStorageKey(conversationId), value);
  const chat = captureChat(value);
  return publishConversation(publicationKey(conversationId), value,
    metadata => writeConversationFile(conversationId, metadata as object, chat), SEPARATELY_SAVED);
}

/** The message files a saved chat uses, unless it carries its messages itself (3.51.4 and older). */
function segmentsOf(saved: SavedChat): ConversationMessageSegment[] | undefined {
  return Array.isArray(saved.messageSegments) && !saved.messages?.length ? saved.messageSegments : undefined;
}

/** Unknown while the disk does not say. */
const fileNow = (conversationId: string): Promise<FileMark | undefined> => markOf(conversationStateFile(conversationId)).catch(() => undefined);

/** What the messages of a saved chat take in their files. */
export const savedMessageBytes = (saved: object): number => sumBy(segmentsOf(saved as SavedChat), 'bytes');

async function readSegment(home: string, conversationId: string, segment: ConversationMessageSegment): Promise<FlujoChatMessage[] | undefined> {
  let messages: FlujoChatMessage[] | undefined;
  try { messages = await loadItemForBackup<FlujoChatMessage[] | undefined>(segmentStorageKey(conversationId, segment.file), undefined); }
  catch (error) { log.warn('A chat message file could not be read', { conversationId, file: segment.file, error }); }
  if (!Array.isArray(messages) || messages.length === 0 || messages.length !== segment.count) return undefined;
  freezeFinishedMessages(messages);
  savedGroups.set(messages[0], { messages, bytes: segment.bytes, saved: { home, segment } });
  return messages;
}

async function readSegments(conversationId: string, segments: readonly ConversationMessageSegment[]) {
  const home = conversationMessageFiles(conversationId);
  const groups: Array<FlujoChatMessage[] | undefined> = [];
  await eachAtOnce(segments, async (segment, index) => { groups[index] = await readSegment(home, conversationId, segment); });
  return { messages: groups.flatMap(group => group ?? []), missing: segments.filter((_, index) => !groups[index]) };
}

/** Whether every message of these files is in the chat. */
export function holdsMessagesOf(segments: readonly ConversationMessageSegment[], shown: readonly FlujoChatMessage[]): boolean {
  const places = new Map(shown.map((message, index) => [message.id, index]));
  return segments.every(({ firstId, lastId, count }) => (places.get(lastId) ?? -1) - (places.get(firstId) ?? Infinity) + 1 >= count);
}

async function withMessages(saved: SavedChat, shown: FlujoChatMessage[]): Promise<SavedChat> {
  const { messageSegments: _segments, systemMessages, coveredLogPosition: _position, ...state } = saved;
  const messages: FlujoChatMessage[] = [];
  await inShortTurns(shown, message => { if (isInModelContext(message)) messages.push(message); });
  for (const { index, message } of systemMessages ?? []) messages.splice(index, 0, message);
  return { ...state, messages };
}

function withoutSavedForm(saved: SavedChat): SavedChat {
  const { messageSegments: _segments, systemMessages: _system, coveredLogPosition: _position, ...state } = saved;
  return withoutOldSessions(state);
}

/** An older FLUJO saved some messages without an id. Their place names them, so every read gives them the same one. */
function withMessageIds(chat: SavedChat): SavedChat {
  if (!Array.isArray(chat.messages) || chat.messages.every(message => message.id)) return chat;
  return { ...chat, messages: chat.messages.map((message, index) => message.id ? message : { ...message, id: `message-${index + 1}` }) };
}

async function withOldQuickChatCopy<T>(conversationId: string, saved: T, seen?: ReadonlySet<string>): Promise<T> {
  const chat = saved as { flowId?: unknown; flowSnapshot?: unknown } | null | undefined;
  if (!chat || chat.flowSnapshot || typeof chat.flowId !== 'string' || !chat.flowId.startsWith('quickchat-')) {
    return saved;
  }
  const { withQuickChatCopy } = await import('@/backend/services/flow/quickChatCopy');
  return withQuickChatCopy(conversationId, saved, seen);
}

/**
 * Reads the messages a saved chat names. A save that finished meanwhile has removed files this
 * read still looked for: then the newer chat is read. When files are really gone, the rest is
 * kept and nothing counts as covered, so the log fills the gap.
 */
export async function withSavedMessages<T>(conversationId: string, value: T, file?: FileMark): Promise<T> {
  if (value === null || typeof value !== 'object') return value;
  const chat = await followAppNames(await withOldQuickChatCopy(conversationId, await withMessagesOf(conversationId, value)));
  if (file) chatHistory(chat).file = file;
  return chat;
}

/**
 * Whether the saved chat is another one than this copy was read from or saved as: with two FLUJO on one folder, the other
 * one can have changed it. Unknown when the copy was never saved and there is a file. As long as the disk does not say, the
 * copy counts.
 */
export async function isChangedElsewhere(conversationId: string, copy: object): Promise<boolean | undefined> {
  const { file } = chatHistory(copy);
  try {
    const now = await markOf(conversationStateFile(conversationId));
    if (now && !file) return undefined;
    return now?.mtimeMs !== file?.mtimeMs || now?.size !== file?.size;
  } catch (error) {
    log.warn('Could not see whether a chat was changed elsewhere', { conversationId, error });
    return false;
  }
}

async function withMessagesOf<T extends object>(conversationId: string, value: T): Promise<T> {
  let saved = withoutOldSessions(value as SavedChat);
  for (;;) {
    const segments = segmentsOf(saved);
    if (!segments) return withMessageIds(saved.messageSegments ? withoutSavedForm(saved) : saved) as T;
    const { messages, missing } = await readSegments(conversationId, segments);
    if (missing.length > 0) {
      const newer = await loadItem<SavedChat | undefined>(conversationStorageKey(conversationId), undefined);
      const names = (chat: SavedChat) => chat.messageSegments?.map(segment => segment.file).join();
      if (newer && names(newer) !== names(saved)) { saved = newer; continue; }
      log.error('Message files of a chat are missing; its log fills the gap', { conversationId });
    }
    const state = await withMessages(saved, messages);
    setChatHistory(state, messages, missing.length > 0 ? undefined : saved.coveredLogPosition);
    Object.assign(chatHistory(state), { holdsChat: missing.length === 0, missing, savedBytes: sumBy(segments, 'bytes') });
    await chatHistory(state).logged.learnPlaces();
    return state as T;
  }
}

function pageRange(totalCount: number, query: ConversationMessagePageQuery, anchorIndex?: number): readonly [number, number] {
  if (!Number.isSafeInteger(query.limit) || query.limit <= 0) throw new TypeError('Conversation message page limit must be a positive safe integer');
  const anchors = [query.before, query.after, query.around].filter(value => value !== undefined);
  if (anchors.length > 1) throw new TypeError('Conversation message page accepts one anchor');
  if (anchors.length === 1 && anchorIndex === undefined) throw new ConversationMessageNotFoundError(anchors[0]!);
  if (query.before !== undefined) {
    const end = anchorIndex!;
    return [Math.max(0, end - query.limit), end];
  }
  if (query.after !== undefined) {
    const start = anchorIndex! + 1;
    return [start, Math.min(totalCount, start + query.limit)];
  }
  if (query.around !== undefined) {
    const count = Math.min(query.limit, totalCount);
    let start = anchorIndex! - Math.floor((count - 1) / 2);
    start = Math.max(0, Math.min(start, totalCount - count));
    return [start, start + count];
  }
  if (query.from !== undefined) {
    const start = Math.min(query.from, totalCount);
    return [start, Math.min(totalCount, start + query.limit)];
  }
  return [Math.max(0, totalCount - query.limit), totalCount];
}

export function pageConversationMessages(messages: readonly FlujoChatMessage[], query: ConversationMessagePageQuery): ConversationMessagePage {
  const anchor = query.before ?? query.after ?? query.around;
  const anchorIndex = anchor === undefined ? undefined : messages.findIndex(message => message.id === anchor);
  const [startIndex, endIndex] = pageRange(messages.length, query, anchorIndex === -1 ? undefined : anchorIndex);
  return {
    messages: messages.slice(startIndex, endIndex),
    totalCount: messages.length,
    startIndex,
    endIndex,
    hasMoreBefore: startIndex > 0,
    hasMoreAfter: endIndex < messages.length,
    ...turnsCutBy(index => messages[index], messages.length, startIndex, endIndex),
  };
}

/** Says the same as `turnsCutBy`. A long turn is not read for it: each file has a note of what it adds to its turn. */
async function turnsCutInFiles(
  segments: readonly ConversationMessageSegment[],
  read: (segment: ConversationMessageSegment) => Promise<readonly FlujoChatMessage[] | undefined>,
  page: readonly FlujoChatMessage[],
  startIndex: number,
  endIndex: number,
): Promise<Pick<MessagePage, 'begin' | 'end'>> {
  let total = 0;
  const placed = segments.map(segment => ({ segment, start: total, end: total += segment.count }));
  const partOf = async ({ segment, start, end }: typeof placed[number], from: number, to: number): Promise<TurnPart> =>
    from <= start && end <= to && segment.turn
      ? segment.turn : turnPartOf((await read(segment) ?? []).slice(Math.max(0, from - start), to - start));
  const cut: Pick<MessagePage, 'begin' | 'end'> = {};

  const first = page.find(belongsToTalk);
  if (startIndex > 0 && first && !startsTurn(first)) {
    const before = placed.filter(({ start }) => start < startIndex);
    let steps = 0;
    let files: TurnPart['files'] = [];
    let tokens: TurnPart['tokens'] = 0;
    let by: TurnPart['by'];
    let begin: TurnPart['begin'];
    for (const place of before.toReversed()) {
      const part = await partOf(place, 0, startIndex);
      steps += part.steps;
      files = withFiles(part.files, files);
      tokens = tokens === undefined || part.tokens === undefined ? undefined : tokens + part.tokens;
      by ??= part.by;
      begin = part.begin;
      if (begin) break;
    }
    for (const { segment } of begin ? [] : before) {
      const oldest = (await read(segment))?.find(belongsToTalk);
      if (!oldest) continue;
      if (oldest.id !== first.id) begin = { id: oldest.id, at: oldest.timestamp };
      break;
    }
    if (begin) cut.begin = { ...begin, steps, files, ...(tokens === undefined ? {} : { tokens }), ...(by ? { by } : {}) };
  }

  for (const place of placed.filter(({ end }) => end > endIndex)) {
    const { begin, last } = await partOf(place, endIndex, total);
    if (last !== undefined) cut.end = last;
    if (begin) break;
  }
  return cut;
}

/** A page of a saved chat, from the files it lies in. Undefined when the chat has to be read as a whole. */
export async function readConversationMessagePage(
  conversationId: string,
  saved: Pick<SavedChat, 'messageSegments'>,
  query: ConversationMessagePageQuery,
): Promise<ConversationMessagePage | undefined> {
  const segments = segmentsOf(saved as SavedChat);
  if (!segments) return undefined;
  const home = conversationMessageFiles(conversationId);
  const groups = new Map<ConversationMessageSegment, FlujoChatMessage[]>();
  const read = async (segment: ConversationMessageSegment) => {
    const messages = groups.get(segment) ?? await readSegment(home, conversationId, segment);
    if (messages) groups.set(segment, messages);
    return messages;
  };

  const anchor = query.before ?? query.after ?? query.around;
  const totalCount = segments.reduce((count, segment) => count + segment.count, 0);
  let anchorIndex: number | undefined;
  for (let index = 0, start = 0; anchor !== undefined && anchorIndex === undefined && index < segments.length; start += segments[index++].count) {
    if (!mayHoldMessage(segments[index], anchor)) continue;
    const messages = await read(segments[index]);
    if (!messages) return undefined;
    const found = messages.findIndex(message => message.id === anchor);
    if (found >= 0) anchorIndex = start + found;
  }

  const [startIndex, endIndex] = pageRange(totalCount, query, anchorIndex);
  const page: FlujoChatMessage[] = [];
  let start = 0;
  for (const segment of segments) {
    if (start < endIndex && start + segment.count > startIndex) {
      const messages = await read(segment);
      if (!messages) return undefined;
      page.push(...messages.slice(Math.max(0, startIndex - start), endIndex - start));
    }
    start += segment.count;
  }
  return {
    messages: page, totalCount, startIndex, endIndex, hasMoreBefore: startIndex > 0, hasMoreAfter: endIndex < totalCount,
    ...await turnsCutInFiles(segments, read, page, startIndex, endIndex),
  };
}

export async function loadConversationFileMetadata<T>(
  conversationId: string,
  seen?: ReadonlySet<string>,
): Promise<ConversationMetadata<T> | undefined> {
  if (await isWaitingForTrash(conversationId)) return undefined;
  const loaded = await loadItem<ConversationMetadata<T> | undefined>(conversationStorageKey(conversationId), undefined);
  return followAppNames(await withOldQuickChatCopy(conversationId, loaded, seen));
}

export async function loadConversationFile<T>(conversationId: string, defaultValue: T): Promise<T> {
  if (await isWaitingForTrash(conversationId)) return defaultValue;
  const file = await fileNow(conversationId);
  return withSavedMessages(conversationId, await loadItem(conversationStorageKey(conversationId), defaultValue), file);
}

/** The messages of a chat whose `<id>.json` was read already, some at a time, the newest first or last. */
export async function* savedConversationMessages(
  conversationId: string,
  saved: object,
  order: 'forwards' | 'backwards' = 'forwards',
  among: (segment: ConversationMessageSegment) => unknown = () => true,
): AsyncGenerator<readonly FlujoChatMessage[]> {
  const segments = segmentsOf(saved as SavedChat)?.filter(among);
  if (!segments) { yield (saved as SavedChat).messages ?? []; return; }
  const home = conversationMessageFiles(conversationId);
  for (const segment of order === 'forwards' ? segments : segments.toReversed()) {
    yield await readSegment(home, conversationId, segment) ?? [];
  }
}

/** The newest message the AI was given that `matches`, looked for in the files `among` lets through. */
export async function findLastSavedMessage(
  conversationId: string,
  saved: object,
  matches: (message: FlujoChatMessage) => boolean,
  among?: (segment: ConversationMessageSegment) => unknown,
): Promise<FlujoChatMessage | undefined> {
  for await (const messages of savedConversationMessages(conversationId, saved, 'backwards', among)) {
    const found = messages.findLast(message => isInModelContext(message) && matches(message));
    if (found) return found;
  }
  return undefined;
}

export async function conversationFileStats(conversationId: string) {
  return await isWaitingForTrash(conversationId) ? null : getCollectionItemStats(COLLECTION, conversationId);
}

export async function listConversationIds(): Promise<string[]> {
  const deleted = [...(await openWaitingDeletions()).values()];
  return (await listCollectionItemIds(COLLECTION)).filter(id => !deleted.some(({ waiting }) => waiting.has(id)));
}

/** Reads `<id>.json` as it is. A damaged file is an error and stays where it is. */
export function readSavedConversation<T>(conversationId: string): Promise<ConversationMetadata<T> | undefined> {
  return loadItemForBackup<ConversationMetadata<T> | undefined>(conversationStorageKey(conversationId), undefined);
}

/** Replaces `<id>.json` alone: the messages it names stay where they are. */
export function saveConversationMetadata<T>(conversationId: string, saved: ConversationMetadata<T>, assertCurrent?: () => Promise<void>): Promise<void> {
  return saveItem(conversationStorageKey(conversationId), saved, assertCurrent);
}

/** How much a chat takes on the disk, without its log and its files. */
export async function conversationFileBytes(conversationId: string): Promise<number> {
  const home = conversationMessageFiles(conversationId);
  const files = [conversationStateFile(conversationId), ...(await filesOf(home)).map(file => path.join(home, file))];
  let bytes = 0;
  await eachAtOnce(files, async file => {
    const { size } = await fs.stat(file).catch(error => { if (isNotThere(error)) return { size: 0 }; throw error; });
    bytes += size;
  });
  return bytes;
}

export function listConversationFileMetadata<T>(): Promise<Array<{ id: string; item: ConversationMetadata<T> }>> {
  return listCollectionItemEntriesStrict<ConversationMetadata<T>>(COLLECTION);
}

/** A saved chat in one piece, as every FLUJO can read it together with its log, which also holds what a lost message file held. */
export async function portableConversation(
  conversationId: string,
  saved: Record<string, unknown>,
  readFile: (relativePath: string) => Promise<Buffer | undefined>,
): Promise<Record<string, unknown>> {
  const segments = segmentsOf(saved as SavedChat);
  if (!segments) return withoutSavedForm(saved as SavedChat);
  const shown: FlujoChatMessage[] = [];
  for (const { file } of segments) {
    const bytes = await readFile(path.posix.join('db', MESSAGE_FOLDER, conversationId, file));
    if (bytes) shown.push(...JSON.parse(bytes.toString('utf8')) as FlujoChatMessage[]);
  }
  return withoutSavedForm(await withMessages(saved as SavedChat, shown));
}

/**
 * Saves a chat that came from elsewhere. What it says about files and logs is about another place. What FLUJO still had
 * in memory of this chat is older, so it goes; otherwise it would be shown, and saved over the restored one.
 */
export function restoreConversationFile(conversationId: string, conversation: Record<string, unknown>): Promise<void> {
  return withConversationExecutionLock(conversationId, async () => {
    await saveConversationFile(conversationId, withoutSavedForm(conversation));
    getConversationStates().delete(conversationId);
  });
}

export async function withConversationFile<T, R>(
  conversationId: string,
  consume: (state: T | undefined) => Promise<R>,
): Promise<R> {
  if (await isWaitingForTrash(conversationId)) return consume(undefined);
  const file = await fileNow(conversationId);
  return withConversationSnapshot<T, R>(conversationId, saved => withConversationLogReadAdmission(savedMessageBytes(saved ?? {}),
    async () => consume(await withSavedMessages(conversationId, saved, file))));
}
