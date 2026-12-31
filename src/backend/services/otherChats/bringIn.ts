import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { v5 as uuidv5 } from 'uuid';
import { savedLevel } from '@/backend/execution/flow/approvalSetting';
import { emptyChat } from '@/backend/execution/flow/chatSetup/createChat';
import { prepareSetup } from '@/backend/execution/flow/chatSetup/prepareSetup';
import { lastChoices } from '@/backend/execution/flow/chatSetup/lastChoices';
import { nameOfAi, usualAnswerer } from '@/backend/execution/flow/chatSetup/newChat';
import type { SetupFields } from '@/backend/execution/flow/chatSetup/types';
import { isConversationDeleted } from '@/backend/execution/flow/cancellation';
import { isDiskFull } from '@/utils/transientFileRetry';
import { saveBetweenRuns } from '@/backend/execution/flow/conversationChange';
import { isConversationExecutionLocked, withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import {
  conversationFileStats, loadConversationFileMetadata, removeMessageFiles, savedConversationMessages, saveConversationOfFiles, saveMessageFiles,
  type ConversationMetadata,
} from '@/backend/execution/flow/conversationFiles';
import { openWholeConversationIndex, refreshConversationInIndex } from '@/backend/execution/flow/conversationIndex';
import { appendAsOne, deleteConversationLog } from '@/backend/execution/flow/conversationLog';
import { persistConversationSummary } from '@/backend/execution/flow/conversationSummaryStore';
import { deletedConversations } from '@/backend/execution/flow/conversationTrash';
import { runningChat } from '@/backend/execution/flow/restingChat';
import { chatHistory, eventsOfShownMessages, isInModelContext, setChatHistory } from '@/backend/execution/flow/shownMessages';
import type { SharedState } from '@/backend/execution/flow/types';
import { modelService } from '@/backend/services/model';
import { placeInFolder, withFolderOfChat } from '@/backend/services/projects/chatFolder';
import type { ChatProjectBinding } from '@/backend/services/projects/chatProjectBindings';
import { addProject } from '@/backend/services/projects/projectStore';
import { deleteRunResources } from '@/backend/services/runResources';
import type { OtherApp } from '@/shared/types/broughtChats';
import type { ConversationMessageSegment, FlujoChatMessage } from '@/shared/types/chat';
import type { ConversationSummary } from '@/shared/types/conversationSummary';
import { createLogger } from '@/utils/logger';
import { DEFAULT_CONVERSATION_TITLE } from '@/utils/shared/conversationTitle';
import { standInModel } from '@/utils/shared/flowModelReplacement';
import { isQuickChatFlowId, quickChatFlowId } from '@/utils/shared/quickChat';
import { inOrder } from './inOrder';
import { messagesOf } from './messages';
import { startReading, type ChatSource, type Reading, type TalkPart } from './types';

const log = createLogger('backend/services/otherChats/bringIn');

const IDS = 'b1f0f0d4-6c1e-4b6f-9a55-3f6a3d0c7e21';
const MESSAGES_AT_ONCE = 200;
const BYTES_AT_ONCE = 1024 * 1024;
const LOOK_AGAIN_MS = 100;

const MAKERS: Record<OtherApp, readonly string[]> = {
  'claude-code': ['claude-subscription', 'anthropic'], claude: ['claude-subscription', 'anthropic'],
  codex: ['codex', 'openai'], chatgpt: ['codex', 'openai'],
};

/** The chat a helper belongs under. */
export interface Above { chat: string; root: string }

const chatId = ({ app, session }: ChatSource, above: Above | undefined, time: number) =>
  uuidv5([app, session, above?.chat ?? '', time].join(' '), IDS);

export interface Copies {
  /** The copy that came last and is not deleted. */
  last?: ConversationSummary;
  /** What the next one would be called. */
  next: string;
}

/**
 * Looks for the copies of a chat. One that was deleted keeps its id, because it can come back from the trash. `taken`:
 * further ids somebody has.
 */
export async function copiesLookup(taken?: ReadonlySet<string>): Promise<(source: ChatSource, above?: Above) => Copies> {
  const [chats, deleted] = await Promise.all([openWholeConversationIndex(), deletedConversations()]);
  return (source, above) => {
    let last: ConversationSummary | undefined;
    for (let time = 1; ; time += 1) {
      const next = chatId(source, above, time);
      const copy = chats.get(next);
      if (!copy && !deleted.has(next) && !taken?.has(next) && !isConversationDeleted(next)) return { last, next };
      last = copy ?? last;
    }
  };
}

/** An AI of the same maker answers next, where one is connected. Until there is any, nobody does. */
async function setupFor(app: OtherApp, chat: string, empty: SharedState): Promise<Partial<SetupFields>> {
  const models = await modelService.loadModels();
  const ai = MAKERS[app].map(maker => standInModel(models.filter(({ provider }) => provider === maker))).find(Boolean);
  const answerers = [ai && { kind: 'ai' as const, id: ai.id, name: nameOfAi(ai) }, await usualAnswerer()];
  const { level = 'matters' } = await lastChoices();
  for (const answerer of answerers) {
    if (!answerer) continue;
    try { return await prepareSetup(chat, empty, { answerer, apps: [], level }); }
    catch (error) { log.warn('Somebody else answers in a chat of another app', { answerer: answerer.name, error }); }
  }
  return savedLevel(level, {});
}

export function setupsOfChats() {
  const known = new Map<OtherApp, Promise<Partial<SetupFields>>>();
  return async (app: OtherApp, chat: string, empty: SharedState): Promise<Partial<SetupFields>> => {
    let first = known.get(app);
    if (!first) known.set(app, first = setupFor(app, chat, empty));
    const setup = await first;
    if (!setup.flowId || !isQuickChatFlowId(setup.flowId)) return setup;
    const flowId = quickChatFlowId(chat);
    return { ...setup, flowId, ...(setup.flowSnapshot ? { flowSnapshot: { ...setup.flowSnapshot, id: flowId } } : {}) };
  };
}

/** The folders of chats as FLUJO knows them. Many chats have the same one. */
export function foldersOfChats() {
  const known = new Map<string, Promise<{ folder: ChatProjectBinding | null; isGone: boolean }>>();
  const find = async (folder: string) => {
    if (!path.isAbsolute(folder) || !await fs.stat(folder).then(stats => stats.isDirectory(), () => false)) return { folder: null, isGone: true };
    try {
      return { folder: await placeInFolder(folder).catch(async () => placeInFolder(await addProject(folder, false))), isGone: false };
    } catch (error) {
      log.info('A chat of another app comes without its folder', { error });
      return { folder: null, isGone: false };
    }
  };
  return async (folder: string | undefined) => {
    if (!folder) return { folder: null, isGone: false };
    if (!known.has(folder)) known.set(folder, find(folder));
    return known.get(folder)!;
  };
}

const wordsOf = (part: TalkPart) => [part.text, part.files?.length ?? 0, ...(part.by === 'ai' ? part.steps.map(({ id }) => id) : [])];
const markOfLast = (together: readonly TalkPart[]) =>
  createHash('sha256').update(JSON.stringify(together.map(part => [part.id, ...wordsOf(part)]))).digest('hex');

/** Each part of a talk with the results of its steps. */
async function* withResults(parts: AsyncIterable<TalkPart>): AsyncGenerator<TalkPart[]> {
  let together: TalkPart[] = [];
  for await (const part of parts) {
    if (part.by !== 'step' && together.length > 0) {
      yield together;
      together = [];
    }
    together.push(part);
  }
  if (together.length > 0) yield together;
}

/** The AI goes on from a summary. What was before it is still shown. */
async function takeOutOfContext(state: SharedState, segments: ConversationMessageSegment[]): Promise<void> {
  const chat = state.conversationId!;
  let place = segments.length;
  for await (const messages of savedConversationMessages(chat, { messageSegments: segments }, 'backwards')) {
    if (!messages.some(isInModelContext)) return;
    await appendAsOne(state, messages.map(({ id }) => ({ type: 'message:removed', messageId: id })));
    place -= 1;
    segments.splice(place, 1, ...await saveMessageFiles(chat, messages.map(message => ({ ...message, outOfContext: true })), place));
  }
}

async function dropLastMessages(chat: string, segments: ConversationMessageSegment[], count: number): Promise<void> {
  let left = count;
  for await (const messages of savedConversationMessages(chat, { messageSegments: segments }, 'backwards')) {
    if (left <= 0) return;
    const { count: held } = segments.pop()!;
    if (messages.length !== held) throw new Error('A message file of the copy could not be read.');
    if (held > left) segments.push(...await saveMessageFiles(chat, messages.slice(0, held - left), segments.length));
    left -= held;
  }
}

interface Run {
  signal: AbortSignal;
  folders: ReturnType<typeof foldersOfChats>;
  setups?: ReturnType<typeof setupsOfChats>;
  reading?: Reading;
}

interface Talk {
  state: SharedState;
  /** The files with the messages that are there. */
  saved?: readonly ConversationMessageSegment[];
  source: ChatSource;
  helper: (id: string) => string;
  /** Nothing is written: only whether anything would be. */
  mayGrow?: boolean;
}

/**
 * Writes the rest of a talk behind what is saved of it. Only what is on its way is in the memory. `undefined`: the talk
 * began another way than the saved one, or it has more and may not grow.
 */
async function writeTalk({ state, saved = [], source, helper, mayGrow = true }: Talk, { signal, reading = startReading() }: Run) {
  const chat = state.conversationId!;
  const before = state.broughtIn;
  Object.assign(reading, startReading());
  const segments = [...saved];
  const toMessage = messagesOf(chat, helper);
  const check = createHash('sha256');
  const count = { parts: 0, messages: before?.messages ?? 0, lastMessage: before?.lastMessage ?? '' };
  let last: TalkPart[] = [];
  let isMore = false;
  let messages: FlujoChatMessage[] = [];
  let bytes = 0;
  const flush = async () => {
    if (messages.length === 0) return;
    await appendAsOne(state, eventsOfShownMessages(messages));
    segments.push(...await saveMessageFiles(chat, messages, segments.length));
    setChatHistory(state, [], chatHistory(state).covered);
    messages = [];
    bytes = 0;
  };
  for await (const together of withResults(inOrder(source.talk(reading)))) {
    signal.throwIfAborted();
    const [part] = together;
    check.update(JSON.stringify([...last.slice(0, 1).flatMap(wordsOf), part.by, part.id]));
    last = together;
    count.parts += 1;
    if (before && count.parts < before.parts) continue;
    if (before && count.parts === before.parts) {
      if (check.copy().digest('hex') !== before.check) return undefined;
      if (markOfLast(together) === before.last) continue;
    }
    if (!mayGrow) return undefined;
    if (before && count.parts === before.parts) {
      await dropLastMessages(chat, segments, before.lastMessages);
      count.messages -= before.lastMessages;
    }
    isMore = true;
    if (part.by === 'summary') {
      await flush();
      await takeOutOfContext(state, segments);
    }
    for (const one of together) {
      const message = await toMessage(one);
      messages.push(message);
      bytes += one.text.length;
      count.messages += 1;
      count.lastMessage = message.id;
      if (one.by === 'person') state.lastUserMessageAt = message.timestamp;
      if (messages.length >= MESSAGES_AT_ONCE || bytes >= BYTES_AT_ONCE) await flush();
    }
  }
  if (before && count.parts < before.parts) return undefined;
  await flush();
  return { segments, isMore, came: { ...count, check: check.digest('hex'), last: markOfLast(last), lastMessages: last.length } };
}

export type Brought = { chat: string; title: string; came: 'new' | 'more' | 'nothing' };

const originOf = ({ app, mark }: ChatSource) => ({ app, at: Date.now(), mark });

async function save(state: SharedState, segments: readonly ConversationMessageSegment[]): Promise<void> {
  await saveConversationOfFiles(state.conversationId!, state, segments);
  await persistConversationSummary(state.conversationId!, state);
}

/** Leaves nothing of a chat that never became one. */
async function removeUnfinished(chat: string): Promise<void> {
  if (await conversationFileStats(chat)) return;
  await deleteConversationLog(chat);
  await removeMessageFiles(chat);
  await deleteRunResources(chat);
}

/** `undefined` when nobody said anything in it. */
async function bringNew(source: ChatSource, chat: string, above: Above | undefined, helper: (id: string) => string, run: Run): Promise<Brought | undefined> {
  await removeUnfinished(chat);
  const { folder, isGone } = await run.folders(source.folder);
  const title = source.title || DEFAULT_CONVERSATION_TITLE;
  const empty = emptyChat(chat, title);
  const setup = await (run.setups ? run.setups(source.app, chat, empty) : setupFor(source.app, chat, empty));
  const state: SharedState = {
    ...empty, ...setup, createdAt: source.startedAt ?? source.at, updatedAt: source.at,
    ...(above ? { source: 'subflow', parentRunId: above.chat, parentConversationId: above.chat, rootConversationId: above.root } : { source: 'chat' }),
  };
  try {
    const written = (await writeTalk({ state, source, helper }, run))!;
    if (above ? written.came.messages === 0 : state.lastUserMessageAt === undefined) return undefined;
    state.broughtIn = { ...originOf(source), ...written.came, ...(isGone ? { goneFolder: source.folder } : {}) };
    await withFolderOfChat(chat, folder, () => save(state, written.segments));
  } finally {
    await removeUnfinished(chat);
  }
  return { chat, title, came: 'new' };
}

type Saved = ConversationMetadata<SharedState>;

/** Whether nobody wrote in a copy here since it came. */
function isAsItCame({ broughtIn, messageSegments = [] }: Saved): boolean {
  return messageSegments.reduce((sum, { count }) => sum + count, 0) === broughtIn?.messages
    && messageSegments.at(-1)?.lastId === broughtIn.lastMessage;
}

/** `undefined` when the chat went on both here and over there, or its beginning is another one over there by now. */
async function bringRest(source: ChatSource, chat: string, helper: (id: string) => string, run: Run): Promise<Brought | undefined> {
  const load = () => loadConversationFileMetadata<SharedState>(chat);
  let copy = await load();
  while (isConversationExecutionLocked(chat) && !runningChat(chat) && copy && isAsItCame(copy)) {
    await pause(LOOK_AGAIN_MS, undefined, { signal: run.signal });
    copy = await load();
  }
  if (!copy?.broughtIn) return undefined;
  const { title = '' } = copy;
  if (runningChat(chat) || !isAsItCame(copy)) {
    if (!await writeTalk({ state: { ...copy, messages: [] }, source, helper, mayGrow: false }, run)) return undefined;
    if (!isConversationExecutionLocked(chat)) {
      await saveBetweenRuns(chat, state => {
        if (state.broughtIn) state.broughtIn = { ...state.broughtIn, mark: source.mark };
        return true;
      });
    }
    return { chat, title, came: 'nothing' };
  }
  const brought = await withConversationExecutionLock(chat, async () => {
    const saved = await load();
    if (!saved?.broughtIn || !isAsItCame(saved)) return 'went-on-here';
    const state: SharedState = { ...saved, messages: [] };
    setChatHistory(state, [], saved.coveredLogPosition);
    const written = await writeTalk({ state, saved: saved.messageSegments, source, helper }, run);
    if (!written) return undefined;
    const { isMore, came, segments } = written;
    state.broughtIn = { ...saved.broughtIn, ...came, mark: source.mark, ...(isMore ? { at: Date.now() } : {}) };
    if (isMore) state.updatedAt = Math.max(source.at, state.updatedAt ?? 0);
    await save(state, segments);
    return { chat, title, came: isMore ? 'more' as const : 'nothing' as const };
  });
  return brought === 'went-on-here' ? bringRest(source, chat, helper, run) : brought;
}

/** The same chat never comes twice, also when several people bring it in at the same time. */
async function bringOne(source: ChatSource, run: Run, above: Above | undefined): Promise<Brought | undefined> {
  const into = (chat: string) => (session: string) => chatId({ ...source, session }, { chat, root: chat }, 1);
  const taken = new Set<string>();
  for (;;) {
    const { last, next } = (await copiesLookup(taken))(source, above);
    if (last && last.broughtIn?.mark === source.mark) return { chat: last.id, title: last.title, came: 'nothing' };
    const more = last && await bringRest(source, last.id, into(last.id), run);
    if (more) return more;
    while (isConversationExecutionLocked(next)) await pause(LOOK_AGAIN_MS, undefined, { signal: run.signal });
    const isTaken = await withConversationExecutionLock(next, async () => {
      if (await conversationFileStats(next)) return true;
      return { brought: await bringNew(source, next, above, into(next), run) };
    });
    if (isTaken !== true) return isTaken.brought;
    taken.add(next);
    await refreshConversationInIndex(next);
  }
}

/** Copies a chat of another app into FLUJO, with the chats of its helpers under it. `undefined` when nobody said anything in it. */
export async function bringIn(source: ChatSource, run: Run, above?: Above): Promise<Brought | undefined> {
  const brought = await bringOne(source, run, above);
  if (!brought) return undefined;
  const root = above?.root ?? brought.chat;
  for (const helper of await source.helpers?.() ?? []) {
    run.signal.throwIfAborted();
    await bringIn(helper, { ...run, reading: undefined }, { chat: brought.chat, root }).catch(error => {
      if (run.signal.aborted || isDiskFull(error)) throw error;
      log.warn('A helper of a chat of another app stays out', { app: source.app, error });
    });
  }
  return brought;
}
