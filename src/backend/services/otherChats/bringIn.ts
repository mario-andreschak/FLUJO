import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { v5 as uuidv5 } from 'uuid';
import { emptyChat } from '@/backend/execution/flow/chatSetup/createChat';
import { prepareSetup } from '@/backend/execution/flow/chatSetup/prepareSetup';
import { nameOfAi, standardAnswerer } from '@/backend/execution/flow/chatSetup/setupOfChat';
import type { SetupFields } from '@/backend/execution/flow/chatSetup/types';
import { isConversationDeleted } from '@/backend/execution/flow/cancellation';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { loadConversationFileMetadata, removeMessageFiles, saveConversationOfFiles, saveMessageFiles } from '@/backend/execution/flow/conversationFiles';
import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { appendAsOne, deleteConversationLog } from '@/backend/execution/flow/conversationLog';
import { persistConversationSummary } from '@/backend/execution/flow/conversationSummaryStore';
import { deletedConversations } from '@/backend/execution/flow/conversationTrash';
import { chatHistory, eventsOfShownMessages, setChatHistory } from '@/backend/execution/flow/shownMessages';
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
import { inOrder } from './inOrder';
import { messagesOf } from './messages';
import { startReading, UnknownFormatError, type ChatSource, type Reading, type TalkPart } from './types';

const log = createLogger('backend/services/otherChats/bringIn');

const IDS = 'b1f0f0d4-6c1e-4b6f-9a55-3f6a3d0c7e21';
const MESSAGES_AT_ONCE = 200;
const BYTES_AT_ONCE = 1024 * 1024;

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

/** Looks for the copies of a chat. One that was deleted keeps its id, because it can come back from the trash. */
export async function copiesLookup(): Promise<(source: ChatSource, above?: Above) => Copies> {
  const [chats, deleted] = await Promise.all([openConversationIndex(), deletedConversations()]);
  return (source, above) => {
    let last: ConversationSummary | undefined;
    for (let time = 1; ; time += 1) {
      const next = chatId(source, above, time);
      const copy = chats.get(next);
      if (!copy && !deleted.has(next) && !isConversationDeleted(next)) return { last, next };
      last = copy ?? last;
    }
  };
}

/** An AI of the same maker answers next, where one is connected. */
async function setupFor(app: OtherApp, chat: string, empty: SharedState): Promise<Partial<SetupFields>> {
  const models = await modelService.loadModels();
  const ai = MAKERS[app].map(maker => standInModel(models.filter(({ provider }) => provider === maker))).find(Boolean);
  const answerers = [ai && { kind: 'ai' as const, id: ai.id, name: nameOfAi(ai) }, await standardAnswerer('ai', models)];
  for (const answerer of answerers) {
    if (!answerer) continue;
    try { return await prepareSetup(chat, empty, { answerer, apps: [], level: 'matters' }); }
    catch (error) { log.warn('Somebody else answers in a chat of another app', { answerer: answerer.name, error }); }
  }
  return {};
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

const markOfPart = ({ by, id, text, ...part }: TalkPart) => JSON.stringify([by, id, text, 'steps' in part ? part.steps.map(step => step.id) : []]);

interface Run {
  signal: AbortSignal;
  folders: ReturnType<typeof foldersOfChats>;
  reading?: Reading;
}

/** Writes the rest of a talk behind what is saved of it. Only what is on its way is in the memory. */
async function writeTalk(state: SharedState, saved: readonly ConversationMessageSegment[], source: ChatSource, helper: (id: string) => string, { signal, reading = startReading() }: Run) {
  const chat = state.conversationId!;
  const before = state.broughtIn;
  const segments = [...saved];
  const toMessage = messagesOf(chat, helper);
  const check = createHash('sha256');
  const count = { parts: 0, messages: before?.messages ?? 0, lastMessage: before?.lastMessage ?? '' };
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
  for await (const part of inOrder(source.talk(reading))) {
    signal.throwIfAborted();
    if (part.by !== 'step') {
      check.update(markOfPart(part));
      count.parts += 1;
    }
    if (before && count.parts <= before.parts) {
      if (count.parts === before.parts && check.copy().digest('hex') !== before.check) return undefined;
      continue;
    }
    const message = await toMessage(part);
    messages.push(message);
    bytes += part.text.length;
    count.messages += 1;
    count.lastMessage = message.id;
    if (part.by === 'person') state.lastUserMessageAt = message.timestamp;
    if (messages.length >= MESSAGES_AT_ONCE || bytes >= BYTES_AT_ONCE) await flush();
  }
  if (before && count.parts < before.parts) return undefined;
  await flush();
  return { segments, count: { ...count, check: check.digest('hex') } };
}

export type Brought = { chat: string; title: string; came: 'new' | 'more' | 'nothing' };

const originOf = ({ app, mark }: ChatSource) => ({ app, at: Date.now(), mark });

async function save(state: SharedState, segments: readonly ConversationMessageSegment[]): Promise<void> {
  await saveConversationOfFiles(state.conversationId!, state, segments);
  await persistConversationSummary(state.conversationId!, state);
}

async function removeUnfinished(chat: string): Promise<void> {
  await deleteConversationLog(chat);
  await removeMessageFiles(chat);
  await deleteRunResources(chat);
}

async function bringNew(source: ChatSource, chat: string, above: Above | undefined, helper: (id: string) => string, run: Run): Promise<Brought> {
  await removeUnfinished(chat);
  const { folder, isGone } = await run.folders(source.folder);
  const title = source.title || DEFAULT_CONVERSATION_TITLE;
  const empty = emptyChat(chat, title);
  const state: SharedState = {
    ...empty, ...await setupFor(source.app, chat, empty), createdAt: source.startedAt ?? source.at, updatedAt: source.at,
    ...(above ? { source: 'subflow', parentRunId: above.chat, parentConversationId: above.chat, rootConversationId: above.root } : { source: 'chat' }),
  };
  try {
    const written = await writeTalk(state, [], source, helper, run);
    if (!written?.count.messages) throw new UnknownFormatError(source.app, source.version);
    state.broughtIn = { ...originOf(source), ...written.count, ...(isGone ? { goneFolder: source.folder } : {}) };
    await withFolderOfChat(chat, folder, () => save(state, written.segments));
  } catch (error) {
    await removeUnfinished(chat);
    throw error;
  }
  return { chat, title, came: 'new' };
}

/** `undefined` when the chat went on here, or its beginning is another one over there by now. */
async function bringRest(source: ChatSource, chat: string, helper: (id: string) => string, run: Run): Promise<Brought | undefined> {
  const saved = await loadConversationFileMetadata<SharedState>(chat);
  const { broughtIn, title = '' } = saved ?? {};
  const segments = saved?.messageSegments ?? [];
  const messages = segments.reduce((sum, segment) => sum + segment.count, 0);
  if (!saved || !broughtIn || messages !== broughtIn.messages || segments.at(-1)?.lastId !== broughtIn.lastMessage) return undefined;
  const state: SharedState = { ...saved, messages: [] };
  setChatHistory(state, [], saved.coveredLogPosition);
  const written = await writeTalk(state, segments, source, helper, run);
  if (!written) return undefined;
  const came = written.count.messages > messages ? 'more' : 'nothing';
  state.broughtIn = { ...broughtIn, ...written.count, mark: source.mark, ...(came === 'more' ? { at: Date.now() } : {}) };
  if (came === 'more') state.updatedAt = Math.max(source.at, state.updatedAt ?? 0);
  await save(state, written.segments);
  return { chat, title, came };
}

/** Copies a chat of another app into FLUJO, with the chats of its helpers under it. The same chat never comes twice. */
export async function bringIn(source: ChatSource, run: Run, above?: Above): Promise<Brought> {
  const { last, next } = (await copiesLookup())(source, above);

  const into = (chat: string) => (session: string) => chatId({ ...source, session }, { chat, root: chat }, 1);
  const brought = last?.broughtIn?.mark === source.mark && { chat: last.id, title: last.title, came: 'nothing' as const }
    || last && await withConversationExecutionLock(last.id, () => bringRest(source, last.id, into(last.id), run))
    || await withConversationExecutionLock(next, () => bringNew(source, next, above, into(next), run));
  const root = above?.root ?? brought.chat;
  for (const helper of await source.helpers?.() ?? []) {
    run.signal.throwIfAborted();
    await bringIn(helper, { ...run, reading: undefined }, { chat: brought.chat, root }).catch(error => {
      if (!(error instanceof UnknownFormatError)) throw error;
    });
  }
  return brought;
}
