import { followMatters } from '@/backend/services/pendingInputs/matterNews';
import { bringToMemberChat } from '@/backend/services/ultrateam/chatTeams';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { isUnread, sourceOf, type ChatSnapshot, type ConversationListItem, type MessagePage, type RoomInAi, type SeenMessage } from '@/shared/types/chatPage';
import { belongsToTalk, isFromPerson } from '@/shared/utils/talkTurns';
import { createLogger } from '@/utils/logger';
import { roomIn } from '@/shared/utils/roomInAi';
import type { FollowedEvent } from './chatNews';
import { openOutbox, outboxEntries } from './chatOutbox';
import { inOutboxLane } from './chatOutboxStore';
import { otherWorkspaceOf } from './chatInOtherWorkspace';
import { ChatInOtherWorkspaceError, ChatRequestError } from './chatRequestError';
import { setupOfChat } from './chatSetup/setupOfChat';
import { noteSetup } from './chatSetup/tellSetup';
import { chatRunOf } from './chatWork';
import { buildContextInfo } from './conversationContextInfo';
import { withConversationExecutionLock } from './conversationExecutionLock';
import {
  ConversationMessageNotFoundError, savedConversationMessages, savedMessageBytes, type ConversationMessagePage, type ConversationMessagePageQuery,
} from './conversationFiles';
import { refreshConversationInIndex } from './conversationIndex';
import { openChats, rowMaker, type Chats } from './conversationList';
import { currentSequence, warmConversationSequence } from './conversationLog';
import { hasRoomToReadAhead } from './conversationLogReadAdmission';
import { loadConversationMarks, signedInPerson } from './conversationMarks';
import { readConversationPage, type ConversationPage } from './conversationPage';
import { canBeGivenBack } from './conversationStateCache';
import { getConversationStates } from './conversationStateRegistry';
import { deletedConversations } from './conversationTrash';
import { executionEventBus } from './engine/ExecutionEventBus';
import { loadConversationState } from './loadConversationState';
import { heldRunOf } from './pausedWork';
import { displayedMessage } from './shownMessages';
import type { SharedState } from './types';

const log = createLogger('backend/execution/flow/chatSnapshot');

export function messagePageOf({ messages, hasMoreBefore, begin, hasMoreAfter, end }: ConversationMessagePage): MessagePage {
  return {
    messages,
    ...(hasMoreBefore && messages.length ? { before: messages[0].id } : {}),
    ...(begin ? { begin } : {}),
    ...(hasMoreAfter && messages.length ? { after: messages[messages.length - 1].id } : {}),
    ...(end === undefined ? {} : { end }),
  };
}

/** One page of a talk. The place somebody asks for may be gone meanwhile; they get the newest messages then. */
export async function readTalkPage(chat: string, query: ConversationMessagePageQuery): Promise<ConversationPage | undefined> {
  let page: ConversationPage | undefined;
  try {
    page = await readConversationPage(chat, query);
  } catch (error) {
    if (!(error instanceof ConversationMessageNotFoundError)) throw error;
    page = await readConversationPage(chat, { limit: query.limit });
  }
  if (!page || page.hasMoreAfter) return page;
  const { dueConsultMessages } = await import('@/backend/execution/meeting/chatConsult');
  const due = await dueConsultMessages(chat, page.state);
  if (!due.length) return page;
  const savedMessages = (page.state as Partial<SharedState>).messages ?? page.messages;
  const known = new Set(savedMessages.map(message => message.id));
  const afterDue = query.after === undefined ? -1 : due.findIndex(message => message.id === query.after);
  const beforeDue = query.before === undefined ? -1 : due.findIndex(message => message.id === query.before);
  const slice = due.slice(afterDue >= 0 ? afterDue + 1 : 0, beforeDue >= 0 ? beforeDue : undefined);
  const visible = slice
    .map(displayedMessage)
    .filter(message => !known.has(message.id));
  const addedCount = due.filter(message => !known.has(message.id)).length;
  if (!visible.length && beforeDue < 0 && afterDue < 0) return page;
  const baseMessages = afterDue >= 0 ? [] : page.messages;
  const startIndex = afterDue >= 0 ? page.endIndex + afterDue + 1 : page.startIndex;
  return {
    ...page,
    messages: [...baseMessages, ...visible],
    totalCount: page.totalCount + addedCount,
    startIndex,
    endIndex: (afterDue >= 0 ? startIndex : page.endIndex) + visible.length,
    hasMoreBefore: afterDue >= 0 ? page.totalCount + afterDue + 1 > 0 : page.hasMoreBefore,
    hasMoreAfter: beforeDue >= 0,
  };
}

/** The chat for this caller, or why there is none. */
async function visibleChats(chat: string, personas: boolean): Promise<Chats> {
  let chats = await openChats(personas, chat);
  if (!chats.get(chat) && !chats.isHidden(chat)) {
    const { bringToRoom } = await import('@/backend/execution/meeting/room/meetingRoom');
    await bringToRoom(chat);
    await bringToMemberChat(chat);
    await refreshConversationInIndex(chat);
    chats = await openChats(personas, chat);
  }
  if (chats.get(chat)) return chats;
  if (!chats.isHidden(chat) && (await deletedConversations()).has(chat)) throw new ChatRequestError(410, 'This chat was deleted.', 'chat-gone');
  const workspace = await otherWorkspaceOf(chat, personas);
  throw workspace ? new ChatInOtherWorkspaceError(workspace) : new ChatRequestError(404, 'There is no such chat.', 'chat-gone');
}

const isRewrite = (event: FollowedEvent) => event.type === 'rewrite' || event.type === 'message:removed';

function withNewer(messages: FlujoChatMessage[], news: FollowedEvent[]): FlujoChatMessage[] {
  const all = new Map(messages.map(message => [message.id, message]));
  for (const event of news) {
    if (event.type === 'message' && !event.depth) all.set(event.message.id, displayedMessage(event.message));
  }
  return [...all.values()];
}

/**
 * The newest message the person saw, when something is new since then. What they wrote themselves they have seen with
 * all that stood before it, and so they have what another chat had said when this one began with it.
 */
async function lastSeen(
  chat: string, state: ConversationPage['state'], row: ConversationListItem, me: string | undefined,
): Promise<SeenMessage | undefined> {
  const wasNeverOpened = row.seenAt === undefined && row.author !== undefined && !row.author.isMe;
  if (!isUnread(row) || wasNeverOpened) return undefined;
  const { branchOf, versionOf } = state as SharedState;
  const until = Math.max(row.seenAt ?? 0, branchOf || versionOf ? row.createdAt : 0);
  const wrote = sourceOf(row) === 'chat' ? row.lastUserMessageAt ?? 0 : 0;
  const isMine = (message: FlujoChatMessage) => message.timestamp <= wrote && isFromPerson(message) && (!message.writtenBy || message.writtenBy.id === me);
  for await (const messages of savedConversationMessages(chat, state, 'backwards', ({ firstAt }) => firstAt <= Math.max(until, wrote))) {
    const seen = messages.findLast(message => belongsToTalk(message) && (message.timestamp <= until || isMine(message)));
    if (seen) return { messageId: seen.id, at: seen.timestamp };
  }
  return undefined;
}

/** A page further up does not say it, the end of the talk does. */
async function roomOf(chat: string, page: ConversationPage): Promise<RoomInAi | undefined> {
  const { contextUsage, state } = (page.hasMoreAfter ? await readConversationPage(chat, { limit: 1 }) : undefined) ?? page;
  return contextUsage && roomIn(await buildContextInfo({ ...state, messages: [contextUsage] }));
}

/** Whoever opens a chat may write in it next. All of it is read meanwhile, so that message goes out at once. */
function getReadyForMessage(chat: string, { live, state }: ConversationPage): void {
  if (live || !canBeGivenBack(state) || !hasRoomToReadAhead(savedMessageBytes(state))) return;
  void withConversationExecutionLock(chat, () => loadConversationState(chat)).catch(error =>
    log.info('A chat is read when a message comes, because it could not be read before', { chat, error }));
}

/**
 * Everything a window needs to show a chat, as it is at one moment. What happens while the parts are read is heard and
 * goes into the answer, so the numbers in `at` are true for all of it.
 */
export async function readChatSnapshot(
  chat: string,
  query: ConversationMessagePageQuery,
  personas: boolean,
): Promise<ChatSnapshot> {
  await visibleChats(chat, personas);
  await warmConversationSequence(chat);
  await inOutboxLane(chat, () => openOutbox(chat));
  let news: FollowedEvent[] = [];
  const stop = executionEventBus.follow(chat, event => news.push(event));
  try {
    for (;;) {
      news = [];
      const page = await readTalkPage(chat, query);
      if (!page) throw new ChatRequestError(404, 'There is no such chat.', 'chat-gone');
      const setup = await setupOfChat(chat, page.state as SharedState);
      noteSetup(chat, setup);
      const matters = await followMatters({ personas, machines: false }, chat);
      const marks = await loadConversationMarks();
      const seen = await lastSeen(chat, page.state, rowMaker(await visibleChats(chat, personas), marks)(chat), signedInPerson(marks));
      const roomBefore = await roomOf(chat, page);
      const chats = await visibleChats(chat, personas);
      if (news.some(isRewrite)) continue;
      const open = getConversationStates().get(chat)?.openMessage;
      const run = chatRunOf(chat) ?? heldRunOf(page.state as SharedState);
      const todos = news.flatMap(event => event.type === 'todo:update' && !event.depth ? [event.todos] : []).at(-1) ?? page.state.todos;
      const room = news.map(event => event.type === 'message' && !event.depth ? roomIn(event.message.contextUsage) : undefined)
        .findLast(said => said !== undefined) ?? roomBefore;
      const talk = messagePageOf(page);
      getReadyForMessage(chat, page);
      return {
        ...talk,
        messages: page.hasMoreAfter ? talk.messages : withNewer(talk.messages, news),
        at: { list: chats.version, matters: matters.version, chat: currentSequence(chat) },
        row: rowMaker(chats, marks)(chat),
        setup: news.findLast(event => event.type === 'setup')?.setup ?? setup,
        ...(open ? { open: { message: open } } : {}),
        ...(run ? { run } : {}),
        ...(room ? { room } : {}),
        outbox: outboxEntries(chat),
        matters: matters.of(chat),
        ...(todos?.length ? { todos } : {}),
        ...(seen ? { seen } : {}),
      };
    }
  } finally {
    stop();
  }
}
