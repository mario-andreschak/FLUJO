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
import { findMessage } from './messagePages';

/** A sentence for the person: a key of the catalogs. `detail` is technical and belongs behind "Details". */
export interface ChatProblem {
  key: string;
  detail?: string;
}

/** A message of this person that does not stand in the pages yet. */
export interface OwnMessage extends Omit<OutboxEntry, 'state'> {
  state: 'sending' | OutboxEntry['state'];
  /** How much of its files is on the server, from 0 to 1. Missing when all are there. */
  uploaded?: number;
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

/** On its way to the server. */
export interface FileUpload {
  /** From 0 to 1. */
  share: number;
  problem?: ChatProblem;
  /** It ended without the file on the server: only the person starts it again. */
  failed?: true;
}

/** What an `@name` in a text stands for, by the name: the words the AI gets for it. */
export type Mentions = Readonly<Record<string, string>>;

export interface ChatDraft {
  chat: string;
  text: string;
  mentions?: Mentions;
  files: readonly DraftFile[];
  /** Skills the AI gets with this message. */
  skills?: readonly string[];
  /** What is chosen so far. A chat needs somebody who answers. */
  setup?: Partial<ChatSetup>;
  updatedAt: number;
}

export interface ReadingPlace {
  messageId: string;
  offset: number;
}

/** The draft and the setup of the chat that does not exist yet. */
export const NEW_CHAT = 'new';

/** What the page shows: the server's copies with the person's own changes on top. */
export interface ChatPageState {
  rows: ReadonlyMap<string, ConversationListItem>;
  list: ChatList;
  chats: ReadonlyMap<string, ChatContent>;
  openedChat?: string;
  matters: ReadonlyMap<string, Matter>;
  drafts: ReadonlyMap<string, ChatDraft>;
  /** By the id of the file. A file that is there has no entry. */
  uploads: ReadonlyMap<string, FileUpload>;
  /** Per chat, the parts the person opened. */
  unfolded: ReadonlyMap<string, ReadonlySet<string>>;
  problems: ReadonlyMap<string, ChatProblem>;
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

/** The same message, with how far its files are. */
export function withUploads(message: OwnMessage, uploads: ChatPageState['uploads']): OwnMessage {
  const files = message.files ?? [];
  if (!files.some(file => uploads.has(file.id))) return message;
  const all = files.reduce((sum, file) => sum + (file.size ?? 0), 0);
  const arrived = files.reduce((sum, file) => sum + (file.size ?? 0) * (uploads.get(file.id)?.share ?? 1), 0);
  return { ...message, uploaded: all ? arrived / all : 0 };
}
