import {
  chatStateOf,
  type ChatListQuery,
  type ChatRun,
  type ChatSetup,
  type ChatState,
  type ConversationListItem,
  type FileReference,
  type Matter,
  type MessagePage,
  type OutboxEntry,
  type RoomInAi,
  type SeenMessage,
} from '@/shared/types/chatPage';
import type { ChatSection, GroupBy } from '@/shared/chat/chatSections';
import type { I18nContextValue } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatGoal } from '@/shared/types/chatGoal';
import type { TodoEventItem } from '@/shared/types/execution/events';
import type { MeetingRecord } from '@/shared/types/meeting';
import type { UltrateamView } from '@/shared/types/ultrateam';
import type { WorkflowRunView } from '@/shared/types/workflow';
import type { SecondOpinion } from '../api';
import { findMessage } from './messagePages';

/** A sentence for the person: a key of the catalogs. `detail` is technical and belongs behind "What happened". */
export interface ChatProblem {
  key: TranslationKey;
  values?: Readonly<Record<string, string>>;
  detail?: string;
  /** The other workspace the chat lies in. */
  workspace?: string;
  /** Where it is said when the thing it is about is gone. */
  chats?: readonly string[];
  /** What "Try again" does. */
  again?: () => void;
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
  room?: RoomInAi;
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

export interface SectionInList extends ChatSection {
  /** All its chats are here. */
  isRead: boolean;
}

export interface ChatList {
  query: ChatListQuery;
  /** Chat ids in the order of `compareChats`: first those that need the person, then the working ones. */
  order: readonly string[];
  needsYou: number;
  working: number;
  by: GroupBy;
  /** The headings the server has counted, by key. Those on top, whose chats are all here, are not among them. */
  sections: ReadonlyMap<string, SectionInList>;
  /** All chats of this list on the server, loaded or not. */
  total: number;
  /** So many chats there would be without the search and the filters, when it has any. */
  outOf?: number;
  /** All chats there are, whatever this list shows. */
  whole?: number;
  /** An open section has chats that are not loaded. */
  more: boolean;
  loaded: boolean;
  /** The server is still reading chats that belong here. They come by themselves. */
  isReading?: true;
}

/** Where in the chats somebody said what the person looks for. */
export interface SaidPlace {
  /** The chat itself or one of its helpers. */
  chat: string;
  /** Missing when only the agent of the chat has this name. */
  message?: string;
  /** A sentence around the words. */
  text?: string;
}

/** Chats that a search finds although their title does not have the words. */
export interface SaidInChats {
  query: ChatListQuery;
  /** By chat, in the order they are shown. */
  places: ReadonlyMap<string, SaidPlace>;
  more: boolean;
  /** The server still reads older chats, so there may be more soon. */
  isReading: boolean;
  /** The server does not look for this, or not yet: only the titles were searched. */
  isRefused: boolean;
  /** Chats without a place of which not everything could be read. */
  unread: ReadonlyArray<{ id: string; title: string }>;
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
  /** What was typed or chosen in a card, the way the card needs it. */
  typed?: unknown;
  updatedAt: number;
}

export function isEmptyDraft({ text, files, skills, setup, commands, typed }: ChatDraft): boolean {
  return !text && !files.length && !skills?.length && !setup && !commands?.length && typed === undefined;
}

/** What was written somewhere else, with its text as it is sent. */
export interface WrittenBefore extends Partial<Pick<ChatDraft, 'files' | 'skills' | 'setup' | 'typed'>> {
  words: string;
}

/** What a message of a talk says. */
export interface NewWords {
  text: string;
  mentions?: Mentions;
  files?: readonly FileReference[];
  skills?: readonly string[];
}

/** Something this person did a moment ago and can still take back. */
export interface UndoOffer {
  says: (words: Pick<I18nContextValue, 't' | 'tp' | 'formatList'>) => string;
  undo: () => void | Promise<void>;
  /** The person did not undo it. */
  letGo?: () => void;
}

/** Work beside the talk of a chat, as the server told it last. */
export interface ChatWork {
  goal?: ChatGoal | null;
  workflows?: readonly WorkflowRunView[];
  teams?: readonly UltrateamView[];
  /** How many helpers did not finish and can go on together. */
  stuckHelpers?: number;
  /** Other AIs that read the chat now. */
  opinions?: readonly SecondOpinion[];
  /** How the meeting stands that this chat is. */
  meeting?: MeetingRecord;
}

export interface ReadingPlace {
  messageId: string;
  offset: number;
  /** The answer to this message stands there. */
  isAnswer?: true;
}

/** What the person asked for a whole chat and is not done yet. */
export type ChatDoing = 'stopping' | 'copying';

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

/** Git makes the folder a chat goes on in, or could not. */
export type FolderWork =
  /** `isAwaited`: a message goes out as soon as the folder is there. */
  | { isBusy: true; isAwaited?: true }
  | { isBusy: false; failed: TranslationKey; reason: string };

/** What the page shows: the server's copies with the person's own changes on top. */
export interface ChatPageState {
  rows: ReadonlyMap<string, ConversationListItem>;
  /** Those of them that stand above the days: what needs the person, what works, what is pinned and the automations. */
  onTop: ReadonlyMap<string, ConversationListItem>;
  list: ChatList;
  /** Missing while nobody searches, and until the first answer. */
  said?: SaidInChats;
  chats: ReadonlyMap<string, ChatContent>;
  doing: ReadonlyMap<string, ChatDoing>;
  openedChat?: string;
  matters: ReadonlyMap<string, Matter>;
  /** Whether the server has said once what waits. */
  mattersLoaded: boolean;
  drafts: ReadonlyMap<string, ChatDraft>;
  /** Per box. Missing where the folder is there. */
  folders: ReadonlyMap<string, FolderWork>;
  /** By the id of the file. A file that is there has no entry. */
  uploads: ReadonlyMap<string, FileUpload>;
  /** Per chat, the parts the person opened. */
  unfolded: ReadonlyMap<string, ReadonlySet<string>>;
  problems: ReadonlyMap<string, ChatProblem>;
  /** Oldest first. */
  undos: ReadonlyMap<string, UndoOffer>;
  /** Per chat, what somebody looked at. */
  work: ReadonlyMap<string, ChatWork>;
  connected: boolean;
  /** Of all windows of a workspace, this one goes on following while nobody looks at it. */
  keepsWatch: boolean;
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
  | 'go-back'
  | 'matter'
  /** "Try again" for chats of the list. */
  | 'again'
  | 'work'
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

/** The work is held before its next step. Before the chat has loaded only the list says so, and afterwards the list can be a moment behind. */
export function isHeldBeforeStep(state: ChatPageState, chatId: string): boolean {
  const chat = state.chats.get(chatId);
  return chat?.setup ? chat.run?.waitsFor === 'test' : state.rows.get(chatId)?.status === 'paused_debug';
}

/** How a chat stands, also while the server does not know yet what this person just sent. */
export function stateOfChat(state: ChatPageState, chatId: string): ChatState | undefined {
  const row = state.rows.get(chatId);
  const chat = state.chats.get(chatId);
  const now = row && chatStateOf(row);
  return now === 'done' && (chat?.run || messagesAtTheEnd(chat).length) ? 'working' : now;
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
  return all ? arrived / all : files.every(file => (uploads.get(file.id)?.share ?? 1) >= 1) ? 1 : 0;
}

/** What waits for the person is known, or cannot be read now. */
export const areChatsKnown = ({ list, mattersLoaded, problems }: ChatPageState): boolean =>
  (list.loaded || problems.has(problemId('list'))) && (mattersLoaded || problems.has(problemId('matters')));
