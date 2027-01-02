/**
 * What the chat page and the server say to each other. The words, the numbers and what happens after a gap or a
 * restart are explained in docs/architecture/chat-page-state.md.
 */
import { stricterLevel, type ApprovalLevel, type AskedCall, type DemandedLevel } from '@/shared/types/approval';
import type { AttachmentNote } from '@/shared/chatAttachments/limits';
import type { ProblemCode } from '@/shared/problemCodes';
import { isMachineId, type FleetErrorText } from '@/shared/fleetModels';
import { holdsWords, searchWords } from '@/shared/utils/searchWords';
import type { HumanTaskCallArguments } from '@/utils/shared/humanStep';
import type { Person } from './accounts';
import type { BroughtIn } from './broughtChats';
import type { FlujoChatMessage, McpAppModelContextMap } from './chat';
import type { TurnFile } from './earlierFiles';
import type { NormalizedChatError } from './execution/errors';
import type { ExecutionEvent, QuestionPrompt, RecoveryRecord, TodoEventItem } from './execution/events';
import type { StepSentence } from '../utils/stepLineOf';
import type { FleetEvent } from './fleet';
import type { MeetingPlan } from './meeting';
import type { MissingInChat } from './gone';
import type { AutomationTell } from './plannedExecution';
import type { ChatSection, SectionRead } from '../chat/chatSections';

export type ChatState = 'needs-you' | 'working' | 'paused' | 'done' | 'failed';
/** `note`: the agent is done and wants to remember something; the person keeps it or not. */
export type ChatWaitingFor = 'question' | 'form' | 'approval' | 'decision' | 'note' | 'program';
export type ChatRunStatus =
  | 'running'
  | 'awaiting_tool_approval'
  | 'paused_debug'
  | 'completed'
  | 'error'
  | 'capped';

/** The last step of a working chat, with its start until its result is there. In a meeting: the last line of who writes. */
export type ChatActivity = string | StepSentence & { startedAt?: number };

/** What a list needs to know of an error to say in a few words why a chat ended. */
export const END_REASON = ['message', 'code', 'errorClass', 'httpStatus', 'providerType', 'provider', 'app', 'fleet'] as const;
export type EndReason = Pick<NormalizedChatError, typeof END_REASON[number]>;

/** The AI team of a chat: how many of its tasks are done. */
export interface TeamOfChat {
  isPaused: boolean;
  done: number;
  total: number;
}

/** The chat is a run of an automation. All its runs together have one row in the list, that of the newest. */
export interface RunInList {
  tell: AutomationTell;
  /** The chat with the newest answer, this one or a later one. */
  newest: string;
  /** The run that is at work now, when this is the newest answer until it is done. */
  atWork?: string;
  /** The automation was deleted. */
  isGone?: true;
  /** It starts more than once a day. */
  isFrequent?: true;
  /** The beginning of what this run came to. */
  answer?: string;
  /** What it asks waits quietly, because the automation was switched off, paused or deleted since. */
  isQuiet?: true;
  /** It came to an end, but something was not right. */
  hasTrouble?: true;
  /** A person went on here. */
  hasPerson?: true;
}

export interface ConversationListItem {
  id: string;
  title: string;
  flowId: string | null;
  createdAt: number;
  updatedAt: number;
  lastUserMessageAt?: number | null;
  status?: ChatRunStatus;
  /** The work that is going on, by the id of its `ChatRun`. */
  run?: string;
  recovery?: RecoveryRecord;
  source?: 'chat' | 'api' | 'schedule' | 'subflow' | 'meeting' | null;
  plannedExecutionId?: string | null;
  automation?: RunInList;
  parentConversationId?: string | null;
  rootConversationId?: string | null;
  sessionKey?: string;
  /** An agent looks through a talk for things to remember. It stands in the agent's history, not among the chats. */
  isMemoryUpkeep?: true;
  /** Somebody tries an agent while they build it. It is no work: it stands on the page of the agent, not among the chats. */
  isTry?: true;
  waitingFor?: ChatWaitingFor;
  waitingSince?: number;
  waitingText?: string;
  /** FLUJO itself asks for this, so the page has its own words for it. */
  waitingAbout?: Pick<QuestionPrompt, 'permission' | 'skill'> & Pick<AskedCall, 'helper' | 'own'> & { action?: StepSentence };
  activity?: ChatActivity;
  /** Its work goes on when this automation, which works alone, is done. */
  waitsForAutomation?: string;
  /** Its work goes on when this computer answers again. */
  waitsForMachine?: string;
  /** Its AI does not answer, and is asked again then. */
  retryAt?: number;
  finishedAt?: number;
  /** Why it ended, when it ended with an error. */
  lastError?: EndReason;
  helpers?: {
    total: number;
    working: number;
    waiting: number;
    /** In a meeting: those who take part. The others help them. */
    takePart?: number;
  };
  /** It works for this chat, or is paused. */
  team?: TeamOfChat;
  folder?: {
    path: string;
    name: string;
    branch?: string;
  };
  ai?: string;
  agentName?: string;
  /** An agent with memory answers there. Its chats cannot be copied. */
  withMemory?: true;
  machine?: string;
  /** A meeting that began in a chat, in another meeting or on another machine: the name of that. */
  from?: string;
  /** The chat is on a linked machine. Only what waits there is known here. `isAnswered`: all of it, but the machine does not have the answers yet. */
  elsewhere?: MatterMachine & { isAnswered?: true };
  /** This is no chat: something is missing that others need. */
  missing?: MissingThing;
  /** It is a copy of a chat of another app. */
  broughtIn?: BroughtIn;
  /** The person who began it, where several people sign in. Unknown for chats that are older than that. */
  author?: { name: string; isMe?: true };
  /** It began with what another chat had said. Without `chat` that one is gone. */
  branchOf?: { chat?: string; title: string };
  /** The person corrected messages in it: all its versions, the oldest first. */
  versions?: ChatVersion[];
  /** The list has this version of the chat in its place. */
  shownAs?: string;
  resumesAt?: number;
  pinned?: boolean;
  archivedAt?: number;
  seenAt?: number;
  deletedAt?: number;
  /** Until then a deleted chat can be brought back. */
  keptUntil?: number;
  /** The name of who deleted it, in a FLUJO with several people. */
  deletedBy?: string;
  /** Only an owner of the workspace may delete it for good. */
  onlyOwnersDelete?: true;
}

/**
 * One version of a chat. `corrected`: the message in it that stands in place of another one, which stands in the version it was
 * corrected in. The first version has none, and neither has one the person wrote nothing in yet. `again`: both messages are the
 * same, and the person wanted another answer.
 */
export interface ChatVersion {
  chat: string;
  /** Without `replaces.chat` the version the other message stood in is gone. */
  corrected?: { message: string; replaces: { chat?: string; message: string }; again?: true };
}

interface MessageVersion {
  chat: string;
  message: string;
}

function linkedTo(versions: readonly ChatVersion[], messageId: string): MessageVersion[] {
  const corrections = versions.flatMap(({ chat, corrected }) => corrected ? [{ chat, ...corrected }] : []);
  const found = new Set([messageId]);
  for (let known = 0; known !== found.size;) {
    known = found.size;
    for (const { message, replaces } of corrections) {
      if (found.has(message) || found.has(replaces.message)) found.add(message).add(replaces.message);
    }
  }
  if (found.size === 1) return [];
  const own = corrections.filter(({ message }) => found.has(message));
  const isCorrection = new Set(own.map(({ message }) => message));
  const first = own.find(({ replaces }) => replaces.chat !== undefined && !isCorrection.has(replaces.message))?.replaces;
  return [...(first?.chat ? [{ chat: first.chat, message: first.message }] : []), ...own.map(({ chat, message }) => ({ chat, message }))];
}

/** Where the answers to one message stand, the oldest first: each behind that message in its own chat. Nothing when it has one. */
export const answersToMessage = (versions: readonly ChatVersion[], messageId: string): MessageVersion[] =>
  linkedTo(versions.filter(({ corrected }) => corrected?.again), messageId);

/**
 * The versions of one message, the oldest first, each with the chat it stands in. Nothing when it was never corrected. Of a
 * message that was asked again there is only one: `messageId` itself, or the last one of another version.
 */
export function versionsOfMessage(versions: readonly ChatVersion[], messageId: string): MessageVersion[] {
  const known = new Set(answersToMessage(versions, messageId).map(({ message }) => message));
  known.delete(messageId);
  const all = linkedTo(versions, messageId).toReversed().filter(({ message }) => {
    if (known.has(message)) return false;
    answersToMessage(versions, message).forEach(same => known.add(same.message));
    return true;
  });
  return all.length > 1 ? all.reverse() : [];
}

/** It waits for an answer of a person, whether its run is still there or not. */
export const asksPerson = ({ waitingFor, status }: Pick<ConversationListItem, 'waitingFor' | 'status'>): boolean =>
  status === 'awaiting_tool_approval' || (waitingFor !== undefined && waitingFor !== 'note' && waitingFor !== 'program');

export function chatStateOf(row: ConversationListItem): ChatState {
  if (row.deletedAt !== undefined) return 'done';
  if (row.waitingFor === 'program') return 'paused';
  if (row.waitingFor === 'decision' && row.status !== 'awaiting_tool_approval' && (
    row.status === 'error'
    || row.recovery?.classification === 'permanent_failure'
    || row.recovery?.manualActionRequired === true
  )) return 'failed';
  if (asksPerson(row)) return 'needs-you';
  if (row.resumesAt !== undefined || row.status === 'paused_debug' || row.recovery?.classification === 'paused') {
    return 'paused';
  }
  if (row.status === 'running' || row.recovery?.classification === 'running') return 'working';
  if (row.status === 'error' || row.recovery?.classification === 'permanent_failure') return 'failed';
  if (row.helpers?.working || row.team?.isPaused === false) return 'working';
  return row.team ? 'paused' : 'done';
}

/** The newest thing in this chat a person has to have seen. */
export function chatNewsAt(row: ConversationListItem): number {
  return Math.max(row.finishedAt ?? 0, row.waitingSince ?? 0);
}

export function isUnread(row: ConversationListItem): boolean {
  return row.deletedAt === undefined && chatNewsAt(row) > (row.seenAt ?? 0);
}

export type ChatGroup = 'needs-you' | 'working' | 'pinned' | 'automations' | 'others';
const groupRank: Record<ChatGroup, number> = { 'needs-you': 0, working: 1, pinned: 2, automations: 3, others: 4 };

/** The one row that stands for an automation. */
export const isAutomationRow = ({ id, automation }: ConversationListItem): boolean => automation?.newest === id;

/**
 * A question stands under "Needs you" until it is answered, a chat that could not finish until somebody has seen that. An
 * automation keeps its place while it works. A deleted chat needs nobody.
 */
export function chatGroupOf(row: ConversationListItem): ChatGroup {
  if (row.deletedAt !== undefined) return 'others';
  const state = chatStateOf(row);
  if (state === 'needs-you' || row.waitingFor === 'note' || isNewFailure(row)) return 'needs-you';
  if (isAutomationRow(row)) return row.pinned ? 'pinned' : 'automations';
  if (state === 'working' || (state === 'paused' && row.waitingFor !== 'program')) return 'working';
  return row.pinned ? 'pinned' : 'others';
}

/** Chats that could not finish and that nobody has looked at. */
export const isNewFailure = (row: ConversationListItem): boolean => chatStateOf(row) === 'failed' && isUnread(row);

/** A helper goes on from the chat it helps, and a meeting has its own way to go on. */
export const canTryAgain = (row: ConversationListItem): boolean =>
  chatStateOf(row) === 'failed' && !row.parentConversationId && sourceOf(row) !== 'meeting';

/** What runs without the person has the same trouble again and again: all of it for one automation or one agent is one. */
export function troubleOf(row: ConversationListItem): string | undefined {
  if (chatStateOf(row) !== 'failed' || row.elsewhere) return undefined;
  if (row.plannedExecutionId) return `automation ${row.plannedExecutionId}`;
  const source = sourceOf(row);
  const agent = source === 'chat' || source === 'meeting' ? undefined : row.flowId ?? row.agentName;
  return agent && `agent ${agent}`;
}

/** A helper that is called again and again has one chat for each thing it works on. */
export const nameOfHelper = ({ title, sessionKey }: ConversationListItem) => sessionKey ? `${title} (${sessionKey})` : title;

/** The time a chat is sorted by, and the day it stands under in the list. */
export function chatTimeOf(row: ConversationListItem): number {
  return row.deletedAt ?? row.lastUserMessageAt ?? row.updatedAt;
}

/** Where a chat comes from. Old chats that do not say it were started by the person. */
export function sourceOf(row: ConversationListItem): NonNullable<ConversationListItem['source']> {
  return row.source ?? 'chat';
}

/** The person began it: no automation, no other program and no other chat did, and it is no thing that is missing. */
export const isOwnChat = (row: ConversationListItem): boolean =>
  ['chat', 'meeting'].includes(sourceOf(row)) && !row.plannedExecutionId && !row.from && !row.missing;

/**
 * What the person began stands before all else that needs them, and what an agent wants to remember at the end. What could
 * not finish and what is paused stand behind the others.
 */
const placeInGroup = (group: ChatGroup, row: ConversationListItem): number =>
  row.waitingFor === 'note' ? 4
    : Number(['failed', 'paused'].includes(chatStateOf(row))) + (group === 'needs-you' && !isOwnChat(row) ? 2 : 0);

/** Those that seldom start stand first, the newest answer on top. The others have fixed places, or the list would never stand still. */
function compareAutomations(left: ConversationListItem, right: ConversationListItem): number {
  const isFrequent = (row: ConversationListItem) => Number(row.automation?.isFrequent ?? false);
  const byRhythm = isFrequent(left) - isFrequent(right);
  if (byRhythm !== 0) return byRhythm;
  if (!isFrequent(left)) return chatTimeOf(right) - chatTimeOf(left);
  return left.title === right.title ? 0 : left.title < right.title ? -1 : 1;
}

function compareInGroup(group: ChatGroup, left: ConversationListItem, right: ConversationListItem): number {
  if (group === 'needs-you' || group === 'working') {
    const byKind = placeInGroup(group, left) - placeInGroup(group, right);
    if (byKind !== 0) return byKind;
  }
  const timeOf = group === 'needs-you' ? (row: ConversationListItem) => chatNewsAt(row) || row.updatedAt : chatTimeOf;
  const byTime = group === 'automations' ? compareAutomations(left, right) : timeOf(right) - timeOf(left);
  if (byTime !== 0) return byTime;
  if (left.id === right.id) return 0;
  return left.id < right.id ? -1 : 1;
}

/** The one order of the chat list. The server cuts its pages by it and the page places changed rows by it. */
export function compareChats(left: ConversationListItem, right: ConversationListItem, groupOf = chatGroupOf): number {
  const group = groupOf(left);
  return groupRank[group] - groupRank[groupOf(right)] || compareInGroup(group, left, right);
}

/** Many chats in that order, by group. The group of each is worked out once. */
export function groupChats(rows: readonly ConversationListItem[], groupOf = chatGroupOf): Record<ChatGroup, ConversationListItem[]> {
  const groups: Record<ChatGroup, ConversationListItem[]> = { 'needs-you': [], working: [], pinned: [], automations: [], others: [] };
  for (const row of rows) groups[groupOf(row)].push(row);
  for (const [group, own] of Object.entries(groups)) own.sort((left, right) => compareInGroup(group as ChatGroup, left, right));
  return groups;
}

export interface ChatListQuery {
  view?: 'active' | 'archived' | 'all' | 'deleted';
  state?: ChatState;
  /** `me`, `others`: which person began it, where several people sign in. */
  source?: NonNullable<ConversationListItem['source']> | 'me' | 'others';
  agent?: string;
  /** The tries of the agent with this id, and nothing else. */
  triesOf?: string;
  ai?: string;
  folder?: string;
  machine?: string;
  /** Every run of this automation, also those the list stands for with one row. */
  automation?: string;
  /** Every run of every automation has its own row, not one row for all of them. */
  runs?: 'all';
  only?: 'with-helpers';
  from?: number;
  to?: number;
  /** Chats that ended or began to wait after this time, and not after the other one. */
  newsFrom?: number;
  newsTo?: number;
  q?: string;
}

/** How many chats of a list ended, wait or could not go on, and how many of them nobody has looked at. */
export type ChatNewsCount = Record<'finished' | 'waiting' | 'failed' | 'unread', number>;

export function newsMarkOf(row: ConversationListItem): number {
  const state = chatStateOf(row);
  const kind = state === 'needs-you' ? 1 : state === 'failed' ? 2 : state === 'done' ? 3 : 0;
  return kind + (isUnread(row) ? 4 : 0);
}

export function addNewsMark(count: ChatNewsCount, mark: number, step: 1 | -1 = 1): void {
  const kind = mark & 3;
  if (kind === 1) count.waiting += step;
  else if (kind === 2) count.failed += step;
  else if (kind === 3) count.finished += step;
  if (mark & 4) count.unread += step;
}

export function countNews(rows: readonly ConversationListItem[]): ChatNewsCount {
  const count = { finished: 0, waiting: 0, failed: 0, unread: 0 };
  for (const row of rows) addNewsMark(count, newsMarkOf(row));
  return count;
}

export function newsMarksOf(rows: readonly ConversationListItem[]): Record<string, number> {
  const marks: Record<string, number> = {};
  for (const row of rows) {
    const mark = newsMarkOf(row);
    if (mark) marks[row.id] = mark;
  }
  return marks;
}

/** What the chats have that a list can be filtered by. `name` is what a person reads. */
export type ChatFilterChoices = Record<'agent' | 'ai' | 'folder' | 'machine', Array<{ value: string; name: string }>>;

/**
 * An automation has one row, and it is there as far as the person wants to hear of it. An earlier run has its own only
 * while it needs the person, while nobody has seen that it failed, or when a person went on in it.
 */
function isShownRun(row: ConversationListItem, isWhole: boolean): boolean {
  const { automation } = row;
  if (!automation || automation.hasPerson || row.pinned || row.waitingFor === 'note') return true;
  if (chatStateOf(row) === 'needs-you') return !automation.isQuiet;
  if (isWhole) return isAutomationRow(row);
  if (automation.tell === 'never') return false;
  if (!isAutomationRow(row)) return isNewFailure(row);
  return automation.tell === 'always' || automation.hasTrouble === true || chatStateOf(row) === 'failed';
}

/** Which chats a list holds. Shared, so that a changed chat enters and leaves a list without asking the server. */
export const isInChatList = (row: ConversationListItem, query: ChatListQuery): boolean =>
  fitsQuery(row, query) && (query.view === 'deleted' || query.automation !== undefined || query.runs === 'all' || isShownRun(row, (query.view ?? 'active') !== 'active'));

/**
 * Whether an open matter asks the person now. As in the list, an archived chat waits quietly, a try of an agent is no
 * work, and a chat that could not finish asks until somebody has looked at it.
 */
export const asksNow = ({ id, isTry, answeredAt }: Matter, row: ConversationListItem | undefined): boolean => (
  answeredAt === undefined && (row ? isInChatList(row, {}) && (chatOfEnd(id) === undefined || isNewFailure(row)) : !isTry)
);

const isFrom = (row: ConversationListItem, source: NonNullable<ChatListQuery['source']>): boolean =>
  source === 'me' || source === 'others'
    ? row.author !== undefined && (row.author.isMe ?? false) === (source === 'me')
    : sourceOf(row) === source;

/** Whether a chat fits the filters, also an earlier run of an automation, which has no row of its own in the list. */
export function fitsQuery(row: ConversationListItem, query: ChatListQuery): boolean {
  if (row.parentConversationId || row.shownAs || row.isMemoryUpkeep) return false;
  if (query.triesOf === undefined ? row.isTry : !row.isTry || row.flowId !== query.triesOf) return false;
  const view = query.view ?? 'active';
  if ((view === 'deleted') !== (row.deletedAt !== undefined)) return false;
  if (view === 'active' && row.archivedAt !== undefined) return false;
  if (view === 'archived' && row.archivedAt === undefined) return false;
  if (query.state !== undefined && (query.state === 'needs-you' ? chatGroupOf(row) : chatStateOf(row)) !== query.state) return false;
  if (query.source !== undefined && !isFrom(row, query.source)) return false;
  if (query.agent !== undefined && row.agentName !== query.agent) return false;
  if (query.ai !== undefined && row.ai !== query.ai) return false;
  if (query.folder !== undefined && row.folder?.path !== query.folder) return false;
  if (query.machine !== undefined && row.machine !== query.machine) return false;
  if (query.automation !== undefined && row.plannedExecutionId !== query.automation) return false;
  if (query.only === 'with-helpers' && !row.helpers) return false;
  if (query.from !== undefined && chatTimeOf(row) < query.from) return false;
  if (query.to !== undefined && chatTimeOf(row) > query.to) return false;
  if (query.newsFrom !== undefined && chatNewsAt(row) <= query.newsFrom) return false;
  if (query.newsTo !== undefined && chatNewsAt(row) > query.newsTo) return false;
  return !query.q || holdsWords(row.elsewhere ? `${row.title} ${row.elsewhere.name}` : row.title, searchWords(query.q));
}

/**
 * How far a copy goes: the version of the list, the version of the open matters, the last number of one chat.
 * Every answer to a change says at which numbers the change is in.
 */
export interface Positions {
  list?: number;
  matters?: number;
  chat?: number;
}

export interface ChangeAnswer {
  at: Positions;
}

export interface SetupAnswer extends ChangeAnswer {
  setup: ChatSetup;
}

export interface SavedAgentAnswer {
  agent: { id: string; name: string };
}

export interface ChatListAnswer {
  /** All chats of these groups stand in the first answer, however many there are. `rows` holds the others. */
  groups: {
    needsYou: ConversationListItem[];
    working: ConversationListItem[];
    automations: ConversationListItem[];
  };
  rows: ConversationListItem[];
  /** Not in this list, but known to the first page of it: archived chats that wait for the person, and do so quietly. */
  archivedThatWait?: ConversationListItem[];
  /** Goes on after the last row of this answer, whatever changed in between. */
  nextCursor?: string;
  /** For a list asked for by its headings: all of them with their numbers, and of which ones `rows` has chats, one behind the other. */
  sections?: ChatSection[];
  read?: SectionRead[];
  total: number;
  /** So many chats there would be without the search and the filters, when it has any. */
  outOf?: number;
  /** Of the whole list, when it was asked for by the time of its news. */
  news?: ChatNewsCount;
  newsOf?: Record<string, number>;
  /** The list is made for the first time: more chats are being read and follow as changes. */
  isReading?: true;
  version: number;
}

/** A place in the talk where the words stand that somebody looked for. */
export interface ChatHit {
  messageId: string;
  role: FlujoChatMessage['role'];
  at: number;
  /** A sentence around the words. */
  text: string;
}

export interface ChatFindAnswer {
  /** Newest first. Without words to look for: the messages of the person. */
  hits: ChatHit[];
  /** Below 1 while the server still reads older messages of this chat. */
  indexed?: number;
}

export interface FoundChat {
  chat: ConversationListItem;
  /** Without it the title or the name of the agent has the words. `chat`: the chat the message stands in, this one or one of its helpers. */
  hit?: ChatHit & { chat: string };
  /** Only with `helpers=own`: the Persona the chat belongs to. */
  persona?: { personaId?: string; personaArchived?: true };
}

export interface ChatSearchAnswer {
  /** Chats with the words in their title, then chats of an agent with this name, then chats in which somebody said them. Each part the newest first, each chat once. */
  hits: FoundChat[];
  nextCursor?: string;
  /** Below 1 while the server still reads older chats: there may be more. */
  indexed?: number;
  /** Chats without a hit of which not everything could be read, so the words may stand there. */
  unread?: Array<{ id: string; title: string }>;
}

export interface DeleteAnswer extends ChangeAnswer {
  deleted: string[];
  /** Chats that could not be deleted. When that is every chat, the request is refused. */
  kept: Array<{ id: string; reason: string; code?: ProblemCode }>;
}

/** What is worth knowing before chats are deleted that other people began. */
export interface ChatsOfOthers {
  count: number;
  people: string[];
  /** Those the person who asks may not delete for good. */
  onlyForOwners: number;
}

export interface ChatHelper extends ConversationListItem {
  children: ChatHelper[];
}

/** What a person set for a chat. `null` takes it away. */
export interface ChatMarks {
  pinned?: boolean | null;
  archivedAt?: number | null;
  seenAt?: number | null;
}

/** The one who answers in a chat. */
export interface OneAnswerer {
  kind: 'ai' | 'agent' | 'memory' | 'choice';
  id: string;
  name: string;
  /** The version of the agent this chat keeps. Without one the next answer comes from the newest. */
  version?: string;
}

export interface ChatSetup {
  /** Several answer in a meeting. */
  answerer: OneAnswerer | Omit<OneAnswerer, 'kind'> & { kind: 'meeting' };
  instructions?: string;
  apps: Array<{
    server: string;
    tools?: string[];
  }>;
  folder?: {
    path: string;
    name: string;
    branch?: string;
  };
  level: ApprovalLevel;
  /** How often this computer asks at least, whatever `level` says. Missing: it leaves that to every chat. */
  atLeast?: DemandedLevel;
  options?: {
    effort?: string;
    speed?: string;
    temperature?: number;
    maxTokens?: number;
    /** A step of the agent, or an ability of the agent with memory. */
    startAt?: string;
    /** The agent does only the step `startAt`. */
    alone?: true;
  };
  /** Somebody tries the agent while they build it: every answer comes from the newest version. */
  isTry?: true;
  /** Several take part in this chat: who they are, and how they talk. */
  meeting?: MeetingPlan;
  newerVersion?: boolean;
  /** The agent was changed since it answered last, and the next answer comes from the newest version. */
  newestNext?: true;
  /** Something the next answer needs was deleted. Nobody sends it; the server says it. */
  missing?: MissingInChat;
}

/** The level that counts, whatever was chosen. */
export const levelThatCounts = ({ level, atLeast }: Pick<ChatSetup, 'level' | 'atLeast'>): ApprovalLevel => atLeast ? stricterLevel(level, atLeast) : level;

/** What a new chat begins with. */
export type NewChat = Pick<ChatSetup, 'answerer' | 'folder' | 'level' | 'atLeast' | 'meeting' | 'missing'>;

/** Who and what gave an answer. It is written once, when the answer starts, and never changes. */
export interface AnsweredBy {
  kind: ChatSetup['answerer']['kind'];
  /** Of the AI or the agent. For an agent with memory it is a word only this chat knows: deleting that agent leaves no trace of it. */
  id: string;
  /** Empty for an agent with memory that was deleted, and on the live stream; the answers about the chat say it. */
  name: string;
  /** Which version of the agent it was. Two answers of the same version came from the same steps. */
  version?: string;
  /** Of an agent in which several steps speak: their names as they were then, by the `processNodeId` of a message. */
  steps?: Record<string, string>;
  /** Every AI that could work on it, and who is paid for it. What it did cost stands with the use of each message. */
  ais: Array<{ id: string; name: string; billing: 'subscription' | 'api' | 'local' }>;
  /** Two answers with the same mark had the same instructions. */
  instructions?: string;
  apps: ChatSetup['apps'];
  folder?: string;
  level: ChatSetup['level'];
  options?: ChatSetup['options'];
}

/** One step of the work: the facts. `stepLineOf` of the reading column makes the sentence of it. */
export interface StepLine {
  id: string;
  toolName: string;
  /** The app of the tool, when the run knows it. */
  app?: string;
  appShownAs?: string;
  arguments?: string;
  startedAt: number;
  endedAt?: number;
  state: 'working' | 'done' | 'failed';
  helperChat?: string;
  helperName?: string;
  /** The last line it wrote while it works. */
  said?: string;
  /** The end of everything it wrote, as long as it works. */
  output?: string;
  /** Set while its AI does not answer and FLUJO waits before it asks again. */
  retryAt?: number;
}

/** How much the AI has in view, and how much it can have, in tokens. Nobody knows it of every AI. */
export interface RoomInAi {
  used: number;
  total: number;
}

/** What comes next in work that is held before each step. */
export interface HeldWork {
  does: 'starts' | 'begins' | 'uses' | 'goesOn' | 'answered' | 'ends';
  /** The name of the step it is about, or what kind of step it is when nobody named it. */
  step?: string;
  kind?: string;
  call?: { tool: string; app?: string; arguments: string };
}

export interface ChatRun {
  /** `run-` and the number of its `run:start`. Before that, and when it was held as FLUJO was closed, `begins-` or `held-`. */
  id: string;
  /** Who writes the next message. */
  answeredBy?: AnsweredBy;
  startedAt: number;
  /** When something came last, give or take ten seconds. Missing while it has hardly begun. */
  heardAt?: number;
  /** The step of the agent that is at work, by its id, and the name of the AI it asks. */
  at?: { step: string; ai?: string; insteadOf?: string };
  steps: StepLine[];
  /** Set while the AI does not answer and FLUJO waits before it asks again. */
  retryAt?: number;
  /** What came back instead of the answer, word for word. */
  aiSaid?: string;
  /** Why another machine does not answer. */
  there?: FleetErrorText;
  /** What keeps the AI from going on with its answer. */
  waitsFor?: 'room' | 'claude' | 'claude-limit' | 'antigravity' | 'antigravity-restart' | 'agent' | 'machine' | 'machine-soon' | 'app' | 'place' | 'memory' | 'busy' | 'automation' | 'test';
  held?: HeldWork;
  /** The app that is updated, or the computer that has to be reachable, before the work can go on. */
  app?: string;
  /** The tool call that waits, when it is not the AI of the chat. */
  waitingCall?: string;
  /** The automation that works alone, so that everything else waits. */
  automation?: string;
  /** The agent with memory that works elsewhere right now. */
  agent?: string;
}

/**
 * The work a person wants to end: the one they saw when they pressed Stop. When it is over the server does nothing and
 * gives the same answer, so Stop asked twice, or late, never ends work that began later.
 */
export interface StopChat {
  run?: string;
  /** Messages whose work may not be known yet. The run that works on one of them ends; one that waits goes on waiting. */
  messages: string[];
}

export interface FileReference {
  id: string;
  name: string;
  size?: number;
  mimeType?: string;
  uri?: string;
  href?: string;
  /** What the AI gets of the file. */
  note?: AttachmentNote;
}

export interface SendMessage {
  /** Made by the page. The message has this id everywhere, also in the talk. */
  clientId: string;
  text: string;
  files?: FileReference[];
  when: 'now' | 'after';
  /** With the first message of a chat: this request makes the chat. Left out of account when the chat is there. */
  setup?: ChatSetup;
  skills?: string[];
  appContexts?: McpAppModelContextMap;
  /** Where the person's clock is. "Nine o'clock" in the message means theirs. */
  timeZone?: string;
  /** In a meeting: the one who is to answer. Without it everybody hears it and may answer. */
  to?: { id: string; name: string };
  /** The chat only tries an agent or asks FLUJO's helper, so the next new chat does not begin like it. */
  isTrial?: true;
}

export interface OutboxEntry extends Pick<SendMessage, 'to' | 'skills'> {
  clientId: string;
  text: string;
  files?: FileReference[];
  when: 'now' | 'after';
  state: 'waiting' | 'delivered' | 'failed';
  writtenBy?: Person;
  /** Why it failed, when nothing else in the chat says it. */
  why?: string;
  acceptedAt: number;
}

export interface SendAnswer extends ChangeAnswer {
  entry: OutboxEntry;
}

export interface Matter {
  id: string;
  kind: 'question' | 'form' | 'approval' | 'decision' | 'task' | 'ticket' | 'missing' | 'note';
  source: 'chat' | 'automation' | 'persona' | 'meeting';
  /** The chat it stands under in the list. Something that is missing has none and stands under its own id. */
  chat: string;
  /** The helper's chat it was asked in. */
  helper?: string;
  /** It is asked in a try of an agent. */
  isTry?: true;
  title: string;
  /** The name of the chat, when `title` is the name of something in it, such as a step or a helper. */
  chatTitle?: string;
  text: string;
  why?: string;
  options?: unknown;
  schema?: Record<string, unknown>;
  actions: string[];
  /** The no may come with a word to the AI: `reason`. */
  takesReason?: true;
  askedAt: number;
  /** The linked machine it waits on. Its id stands in front of the ids of the matter and of its chats. */
  machine?: MatterMachine;
  /** The workspace it is in, for a linked machine that asks for those of all workspaces. Missing for the default one. */
  workspace?: string;
  /** Of a linked machine: when it was answered here. The answer is on its way to that machine. */
  answeredAt?: number;
  /** Of a chat that could not finish: up to when the person has seen it, here or on its machine. */
  seenAt?: number;
}

/** The matter of a chat that ended before its work was done. It may be answered also when nobody is asked: after Stop. */
const END = '~ended';
export const matterOfEnd = (chat: string): string => `${chat}${END}`;

/** The chat whose end a matter is about. */
export const chatOfEnd = (matterId: string): string | undefined =>
  matterId.endsWith(END) ? matterId.slice(0, -END.length) : undefined;

/** A chat asks its questions before it says why it ended, and what an agent wants to remember comes last. */
export const placeOfMatter = ({ id, kind }: Pick<Matter, 'id' | 'kind'>): number =>
  kind === 'note' ? 2 : Number(chatOfEnd(id) !== undefined);

const NOTE = 'note.';
export const matterOfNote = (chat: string, noteId: string): string => `${chat}~${NOTE}${noteId}`;

/** The note a matter is about. */
export function noteOfMatter(matterId: string): string | undefined {
  const asked = matterId.slice(matterId.lastIndexOf('~') + 1);
  return asked.startsWith(NOTE) ? asked.slice(NOTE.length) : undefined;
}

export const chatNameOf = ({ chatTitle, title }: Matter): string => chatTitle ?? title;

/** The linked machine in front of the id of a matter or a chat that is not here. */
export function machineInId(id: string): string | undefined {
  const [machineId, ...there] = id.split('~');
  return there.length && isMachineId(machineId) ? machineId : undefined;
}

/** What is missing stands in the list like a chat with this in front of its id. */
export const MISSING = 'missing';
export const matterOfMissing = ({ kind, id }: Pick<MissingThing, 'kind' | 'id'>): string => `${MISSING}~${kind}:${id}`;

/**
 * Something a person or FLUJO deleted although automations or agents need it, or somebody who may not run things here
 * now although automations need their rights: who set them up (`starter`), or the owner of the workspace. Or an AI
 * whose service does not have its model any more.
 */
export interface MissingThing {
  kind: 'agent' | 'agent-with-memory' | 'app' | 'starter' | 'owner' | 'ai';
  id: string;
  /** The names of what cannot do its work without it. */
  automations: string[];
  agents: string[];
  /** What can take its place. Of an AI: the models its service has. */
  others: Array<{ id: string; name: string }>;
  /** The id of the one of them that is most like it. */
  suggested?: string;
}

/** Whether only what waits for the person is known here: something that is missing, or a chat on a linked machine. */
export const hasNoChatHere = (id: string): boolean => id.startsWith(`${MISSING}~`) || machineInId(id) !== undefined;

/** An id as it is on its machine, and the workspace that machine has it in when that is not the default one. */
export function placeThere(id: string): { id: string; workspace?: string } {
  const there = id.slice(id.indexOf('~') + 1);
  const [, workspace, inWorkspace] = /^@([^~]+)~(.+)$/.exec(there) ?? [];
  return workspace ? { id: inWorkspace, workspace } : { id: there };
}

export interface MatterMachine {
  id: string;
  name: string;
  /** The machine does not answer right now: when it said this last. */
  knownAt?: number;
  /** It is a cloud machine that sleeps. An answer wakes it up. */
  isAsleep?: true;
}

/** What is known of a call that FLUJO was closed in. */
export interface CutOffCall {
  startedAt: number;
  /** The end of what it had said. */
  output?: string;
  /** What is different in the folders of the step since it began: the first files by name, and how many there are. */
  files?: string[];
  fileCount?: number;
}

/** What a card reads from the `options` of a matter, by its kind. */
export interface MatterOptions {
  question: QuestionPrompt[];
  /** `app`: where the tool belongs, when its name does not say it. `arguments`: JSON as the AI wrote it. `asks`: why it asks, and what "always" would allow. */
  approval: { tool: string; app?: string; arguments?: string; asks?: AskedCall };
  /** With `url` the app asks for something on that page instead of a form. */
  form: { app?: string; url?: string };
  /** `goesBack`: what the person writes about the work goes back to the AI that did it. `goesOnAfterNo`: a no does not end the agent. */
  task: HumanTaskCallArguments & { goesBack?: true; goesOnAfterNo?: true };
  missing: MissingThing;
  /** `instead`: what the agent has noted until now. */
  note: { agent: string; instead?: string };
  /** Work that stopped: an error, FLUJO that was closed, or a call of which nobody knows whether it happened. */
  decision: { error?: NormalizedChatError; recovery?: RecoveryRecord; ai?: { id: string; name: string }; agent?: string } & Partial<MatterOptions['approval'] & CutOffCall>;
}

export interface MatterAnswer {
  action: string;
  /** Of the end of a chat, made by the page: the same answer sent again changes nothing. `take-back` has the id of the answer that is taken back. */
  id?: string;
  answers?: string[][];
  content?: Record<string, unknown>;
  /** Of a task: what the person typed or changed, and the digest of what they saw. Of something that is missing: the id of what takes its place. */
  value?: unknown;
  digest?: string;
  reason?: string;
}

export interface MattersAnswer {
  version: number;
  matters: Matter[];
}

export interface AnsweredMatter extends ChangeAnswer {
  /** The answer that counts: the first one the server got. It may leave out what the person wrote. */
  answer: MatterAnswer;
  /** The machine on which somebody gave that answer before, when it is not the one that asks now. */
  by?: string;
  /** What works with something else since this answer, by name. The action `put-back` on the same matter undoes it. */
  changed?: ChangedPlaces;
}

export interface ChangedPlaces {
  automations: string[];
  agents: string[];
  /** AIs that have another model now. */
  ais?: string[];
}

/** What was changed for the answers from here on. */
export interface SetupChange {
  answerer?: { name: string };
  folder?: { name: string } | null;
  level?: ChatSetup['level'];
  /** The names of the apps it has now. */
  apps?: string[];
  instructions?: true;
}

/** As much of the record of an answer as it takes to name who writes. */
export type WriterOfTurn = Pick<AnsweredBy, 'kind' | 'id' | 'name' | 'steps'>;

/** A turn of the talk, and what was done in it before a page that goes on in the middle of it. */
export interface TurnBegin {
  /** The message it began with. */
  id: string;
  at: number;
  /** The tools that were called and the helpers that answered. */
  steps: number;
  files: TurnFile[];
  /** Missing when an older FLUJO saved some of it: nobody counted them then. */
  tokens?: number;
  /** Who answered last. Missing when nobody did yet, or an older FLUJO saved it. */
  by?: WriterOfTurn;
}

/** What messages that stand behind one another add to the turn that goes through them. */
export interface TurnPart extends Pick<TurnBegin, 'steps' | 'files' | 'tokens' | 'by'> {
  /** The last turn that begins here. Without it the turn from before goes on. */
  begin?: Pick<TurnBegin, 'id' | 'at'>;
  /** The last message here of the turn from before. */
  last?: string;
}

/** Messages that stand directly behind one another. */
export interface MessagePage {
  messages: FlujoChatMessage[];
  /** The first message here, when older ones are missing in front of it. Ask for them with `before`. */
  before?: string;
  /** Goes with `before` when the first message here is in the middle of a turn. */
  begin?: TurnBegin;
  /** The last message here, when newer ones are missing behind it. Ask for them with `after`. */
  after?: string;
  /** Goes with `after` when the turn of the last message here goes on: the last message of that turn so far. */
  end?: string;
}

export interface MessagePageAnswer extends MessagePage {
  /** The number of the chat when this page was read. */
  seq: number;
}

/** The newest message the person saw. `at` is its time, for when it does not stand in what is loaded. */
export interface SeenMessage {
  messageId: string;
  at: number;
}

export interface ChatSnapshot extends MessagePage {
  /** The numbers of the list, the open matters and this chat when they were read for this answer. */
  at: Required<Positions>;
  row: ConversationListItem;
  setup: ChatSetup;
  /** The message being written, with all of its text so far. */
  open?: { message: FlujoChatMessage };
  /** Only while the chat works. */
  run?: ChatRun;
  room?: RoomInAi;
  /** Messages that wait or failed. One that was given to the agent stands in `messages`. */
  outbox: OutboxEntry[];
  /** What is open in this chat, also when it is the chat of a helper. */
  matters: Matter[];
  /** The agent's to-do list, when it has one. */
  todos?: TodoEventItem[];
  /** Where the person was last time. */
  seen?: SeenMessage;
}

/**
 * The words of the one stream a window has. `from` is the number a copy must have reached before this word; a copy
 * that has not missed something and is read again.
 */
export type ChatPageWord =
  /**
   * The first word. The stream says everything that comes behind the numbers in `from`: the ones it was asked for, or
   * the ones of now when it was asked for none or cannot go back that far.
   * `life` is another one after every start of the server: numbers it had given but not kept may be given again, so
   * nothing counts on from the life before. A stream that is silent for two pings is broken.
   * `build` is another one after FLUJO was renewed: then the page belongs to a version that is gone.
   * `now` is the time of the server, here and in every ping: the clock of the device can be wrong.
   */
  | { type: 'hello'; data: { life: string; build?: string; pingEvery: number; now: number; from: Positions; leftOut?: LeftOut[] } }
  /**
   * Everything up to the numbers in `from` was said on this stream. A copy that is behind them missed a word. The first
   * one comes right behind the words that `hello` goes on from, so that the page knows when it has caught up.
   */
  | { type: 'ping'; data: { now: number; from: Positions } }
  | {
      type: 'list';
      data: {
        from: number;
        version: number;
        /**
         * Changed chats of the list, and changed helpers of the family the chat of this stream belongs to. They carry
         * `parentConversationId`. A deleted chat has `deletedAt`.
         */
        rows: ConversationListItem[];
        /** Chats that are gone for good. */
        removed: string[];
        /** All chats of the list without a filter. */
        total: number;
        /** More chats are being read. */
        isReading?: true;
      };
    }
  | { type: 'matters'; data: { from: number; version: number; opened: Matter[]; closed: string[] } }
  | { type: 'chat'; data: { from: number; event: ExecutionEvent } }
  | { type: 'outbox'; data: { chat: string; from: number; seq: number; entries: OutboxEntry[] } }
  | { type: 'setup'; data: { chat: string; from: number; seq: number; setup: ChatSetup } }
  /** The chat became another one, for example because the person went back to an earlier message. It is read again. */
  | { type: 'chat-reset'; data: { chat: string; from: number; seq: number } };

/** What the stream is about and how far the copies of this window are. A copy that is not read yet has no number. */
export interface ChatPageStreamRequest {
  list?: number;
  matters?: number;
  chat?: string;
  from?: number;
}

/** The numbers on a stream that several windows share: one for each chat they show. A chat that may not be seen has none. */
export interface SharedPositions extends Omit<Positions, 'chat'> {
  chats: Record<string, number>;
}
type OnSharedStream<Word> = Word extends { type: infer Type; data: { from: Positions } }
  ? { type: Type; data: Omit<Word['data'], 'from'> & { from: SharedPositions } } : Word;

/** What a stream does not say while the keys are locked. Whoever wants to hear it asks again. */
export type LeftOut = 'page' | 'fleet';

/** Something happened on the linked machines. Only a page that shows them asks for it. */
export interface FleetWord { type: 'fleet'; data: FleetEvent }

/** A word as it comes over the stream that all windows of a browser share. Each window makes its own of it. */
export type SharedPageWord = OnSharedStream<ChatPageWord>;
