import type {
  ChatListQuery,
  ChatRun,
  ChatSetup,
  ConversationListItem,
  FileReference,
  Matter,
  MessagePage,
  OutboxEntry,
  SeenMessage,
} from '@/shared/types/chatPage';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { UltrateamView } from '@/shared/types/ultrateam';
import type { WorkflowRunView } from '@/shared/types/workflow';
import type { SecondOpinion } from '../api';
import { findMessage } from './messagePages';

/** A sentence for the person: a key of the catalogs. `detail` is technical and belongs behind "Details". */
export interface ChatProblem {
  key: string;
  detail?: string;
  /** Where it is said when the thing it is about is gone. */
  chats?: readonly string[];
}

/** A message of this person that does not stand in the pages yet. */
export interface OwnMessage extends Omit<OutboxEntry, 'state'> {
  state: 'sending' | OutboxEntry['state'];
  problem?: ChatProblem;
}

export interface ChatContent {
  /** Missing while the chat is not loaded: then only own messages are known. */
  setup?: ChatSetup;
  /** Oldest first. A page says with `before` and `after` where messages are missing. */
  pages: readonly MessagePage[];
  /** The message being written. */
  open?: FlujoChatMessage;
  run?: ChatRun;
  /** The person asked the chat to stop and it is still working. */
  stopping?: true;
  outbox: readonly OwnMessage[];
  seen?: SeenMessage;
  /** The chat was opened again, and what happened meanwhile may still be on its way. */
  catchingUp?: true;
  /** The number of the newest message that came while the end of the talk was not loaded. */
  unplacedSeq?: number;
}

export interface ChatList {
  query: ChatListQuery;
  /** Chat ids in the order of `compareChats`: first those that need the person, then the working ones. */
  order: readonly string[];
  needsYou: number;
  working: number;
  /** All chats of this list on the server, loaded or not. */
  total: number;
  more: boolean;
  loaded: boolean;
}

export interface DraftFile {
  id: string;
  name: string;
  size: number;
  type: string;
  /** Set when the server has the file. */
  reference?: FileReference;
}

export interface ChatDraft {
  chat: string;
  text: string;
  files: readonly DraftFile[];
  setup?: ChatSetup;
  /** What was typed or chosen in a card, the way the card needs it. */
  typed?: unknown;
  updatedAt: number;
}

export interface NewWords {
  text: string;
  files?: readonly FileReference[];
}

/** The person went back in this chat and may undo it. */
export interface WentBack {
  chat: string;
  operationId: string;
  /** What went from the talk into the message box. */
  words?: NewWords;
}

/** Work beside the talk of a chat, as the server told it last. */
export interface ChatWork {
  workflows?: readonly WorkflowRunView[];
  teams?: readonly UltrateamView[];
  /** Other AIs that read the chat now. */
  opinions?: readonly SecondOpinion[];
}

export interface ReadingPlace {
  messageId: string;
  offset: number;
}

/** The draft and the setup of the chat that does not exist yet. */
export const NEW_CHAT = 'new';

/** What is typed into a part of a chat is a draft like the message, in a box of its own. */
export function boxIn(chatId: string, part: string): string {
  return `${chatId}/${part}`;
}

export function boxOfMatter({ id, chat }: Matter): string {
  return boxIn(chat, `matter:${id}`);
}

export function matterOfBox(box: string): string | undefined {
  return /\/matter:(.+)$/.exec(box)?.[1];
}

/** What the page shows: the server's copies with the person's own changes on top. */
export interface ChatPageState {
  rows: ReadonlyMap<string, ConversationListItem>;
  list: ChatList;
  chats: ReadonlyMap<string, ChatContent>;
  openedChat?: string;
  matters: ReadonlyMap<string, Matter>;
  drafts: ReadonlyMap<string, ChatDraft>;
  /** Per chat, the parts the person opened. */
  unfolded: ReadonlyMap<string, ReadonlySet<string>>;
  problems: ReadonlyMap<string, ChatProblem>;
  /** By the id of the operation. */
  wentBack: ReadonlyMap<string, WentBack>;
  /** Per chat, what somebody looked at. */
  work: ReadonlyMap<string, ChatWork>;
  connected: boolean;
}

export type ProblemAbout =
  | 'list'
  | 'matters'
  | 'chat'
  | 'messages'
  | 'rename'
  | 'marks'
  | 'delete'
  | 'restore'
  | 'stop'
  | 'setup'
  | 'message'
  | 'go-back'
  | 'matter'
  | 'draft'
  | 'device';

export function problemId(about: ProblemAbout, id = ''): string {
  return id ? `${about}:${id}` : about;
}

export function messageOf(state: ChatPageState, chatId: string, messageId: string): FlujoChatMessage | undefined {
  const chat = state.chats.get(chatId);
  if (!chat) return undefined;
  return chat.open?.id === messageId ? chat.open : findMessage(chat.pages, messageId);
}

/** What is open in this chat, also when it is the chat of a helper. */
export function mattersOf(state: ChatPageState, chatId: string): Matter[] {
  return [...state.matters.values()].filter(matter => matter.chat === chatId || matter.helper === chatId);
}

const atWork = new Set<ConversationListItem['status']>(['running', 'awaiting_tool_approval', 'paused_debug']);

/** The agent works, or stands in the middle of its work. */
export function isAtWork(state: ChatPageState, chatId: string): boolean {
  return state.chats.get(chatId)?.run !== undefined || atWork.has(state.rows.get(chatId)?.status);
}

function standsInTalk(message: OwnMessage): boolean {
  return message.state === 'delivered' || (message.when === 'now' && message.state !== 'waiting');
}

/** Own messages at the end of the talk, until the server has placed them. */
export function messagesAtTheEnd(chat: Pick<ChatContent, 'outbox'>): OwnMessage[] {
  return chat.outbox.filter(standsInTalk);
}

/** Own messages above the box: they wait until the agent is finished. */
export function waitingMessages(chat: ChatContent): OwnMessage[] {
  return chat.outbox.filter(message => !standsInTalk(message));
}
