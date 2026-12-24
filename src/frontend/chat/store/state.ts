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
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { TodoEventItem } from '@/shared/types/execution/events';
import { findMessage } from './messagePages';

/** A sentence for the person: a key of the catalogs. `detail` is technical and belongs behind "Details". */
export interface ChatProblem {
  key: TranslationKey;
  detail?: string;
}

/** A message of this person that does not stand in the pages yet. */
export interface OwnMessage extends Omit<OutboxEntry, 'state'> {
  state: 'sending' | OutboxEntry['state'];
  /** The run it was sent into, or null when the agent did nothing then. Missing when only the server knows it. */
  into?: string | null;
  /** See `uploadedShare`. */
  uploaded?: number;
  problem?: ChatProblem;
}

/** What belongs to a chat and does not stand in the talk. A part that shows it reads it when it is opened. */
export type ChatTopic = 'goal' | 'team' | 'workflows' | 'files' | 'usage' | 'helpers' | 'debugger';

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
  todos?: readonly TodoEventItem[];
  /** Counts how often each topic changed. Whoever shows a topic reads it again when its number is another one. */
  changes?: Readonly<Record<ChatTopic, number>>;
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

/** A skill the AI gets with a message. The server knows it by its key. */
export interface DraftSkill {
  key: string;
  name: string;
}

export interface ChatDraft {
  chat: string;
  text: string;
  mentions?: Mentions;
  files: readonly DraftFile[];
  skills?: readonly DraftSkill[];
  /** What the person chose for a new chat. For the rest a new chat begins as the last one did. */
  setup?: Partial<ChatSetup>;
  /** Commands that are being tried, as they are sent. Those that did nothing come back into the text. */
  commands?: readonly string[];
  updatedAt: number;
}

export function isEmptyDraft({ text, files, skills, setup, commands }: ChatDraft): boolean {
  return !text && !files.length && !skills?.length && !setup && !commands?.length;
}

export interface ReadingPlace {
  messageId: string;
  offset: number;
}

/** What the person asked for a whole chat and is not done yet. */
export type ChatDoing = 'stopping' | 'copying';

/** The draft and the setup of the chat that does not exist yet. */
export const NEW_CHAT = 'new';

/** What the page shows: the server's copies with the person's own changes on top. */
export interface ChatPageState {
  rows: ReadonlyMap<string, ConversationListItem>;
  list: ChatList;
  chats: ReadonlyMap<string, ChatContent>;
  doing: ReadonlyMap<string, ChatDoing>;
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
  | 'copy'
  | 'stop'
  | 'helpers'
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

type Outbox = Pick<ChatContent, 'outbox' | 'run'> | undefined;

/**
 * A message for an agent that works stands above the box until the agent takes it; any other one begins the work and
 * stands in the talk. What the server says on its way does not count here, so a message never moves back and forth.
 */
function standsInTalk({ state, when, into, acceptedAt }: OwnMessage, run: ChatRun | undefined): boolean {
  if (state === 'delivered' || when === 'after') return state === 'delivered';
  if (!run) return true;
  return into === undefined ? acceptedAt <= run.startedAt : into !== run.id;
}

/** Own messages at the end of the talk, until the server has placed them. */
export function messagesAtTheEnd(chat: Outbox): OwnMessage[] {
  return chat?.outbox.filter(message => standsInTalk(message, chat.run)) ?? [];
}

/** Own messages above the box: the agent takes them at the next good moment, or when it is finished. */
export function waitingMessages(chat: Outbox): OwnMessage[] {
  return chat?.outbox.filter(message => !standsInTalk(message, chat.run)) ?? [];
}

/** How much of a message's files is on the server, from 0 to 1. Undefined when all are there. */
export function uploadedShare({ files = [] }: OwnMessage, uploads: ChatPageState['uploads']): number | undefined {
  if (!files.some(file => uploads.has(file.id))) return undefined;
  const all = files.reduce((sum, file) => sum + (file.size ?? 0), 0);
  const arrived = files.reduce((sum, file) => sum + (file.size ?? 0) * (uploads.get(file.id)?.share ?? 1), 0);
  return all ? arrived / all : 0;
}
