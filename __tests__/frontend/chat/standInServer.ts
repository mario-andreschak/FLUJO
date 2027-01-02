/**
 * A server that keeps the agreement of src/shared/types/chatPage.ts, for tests of the chat page. It is not kinder than
 * a real one: long lists and talks come in pages, waiting messages wait, a restart loses what was not saved yet, and
 * between it and a window lies a network that can hold, repeat and lose what travels.
 */
import omit from 'lodash/omit';
import pick from 'lodash/pick';
import { localDay, startOfDay } from '@/backend/services/statistics/timeZones';
import { chatGroupIn, readSections, SECTION_SETTINGS, sectionsAskedFor } from '@/shared/chat/chatSections';
import { isFromPerson, seenPartOf } from '@/shared/utils/talkTurns';
import type {
  AgentState, AskedForOpinion, BranchHalf, ChatPageApi, ChatPageStreamHandlers, FileToUpload, MeetingWish, MessagePageQuery, RestoreMode,
  RevertPreview, SecondOpinion,
} from '@/frontend/chat/api';
import type { DeviceNews, DeviceStorage, LeftDrafts, SavedList, SavedOpened, SavedPlace, UnsentMessage } from '@/frontend/chat/store/deviceStorage';
import { beginningAgain, isBeginningAgain } from '@/shared/chatRun';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatGoal } from '@/shared/types/chatGoal';
import { isEmptyDraft, type ChatDraft, type DraftFile } from '@/frontend/chat/store/state';
import {
  type AnsweredBy,
  chatGroupOf,
  compareChats,
  countNews,
  isInChatList,
  newsMarksOf,
  chatOfEnd,
  isUnread,
  matterOfEnd,
  type ChatFilterChoices,
  type ChatHelper,
  type ChatListAnswer,
  type ChatListQuery,
  type ChatPageWord,
  type ChatsOfOthers,
  type ChatSearchAnswer,
  type FoundChat,
  type ChatRun,
  type ChatSetup,
  type ChatSnapshot,
  type ChatVersion,
  type ConversationListItem,
  type FileReference,
  type Matter,
  type MatterAnswer,
  type MatterMachine,
  type MessagePage,
  type OneAnswerer,
  type OutboxEntry,
  type Positions,
  type SeenMessage,
  type SendMessage,
  type StopChat,
  type ChatPageStreamRequest,
  type ChangedPlaces,
} from '@/shared/types/chatPage';
import type { ExecutionEvent, TodoEventItem } from '@/shared/types/execution/events';
import type { MeetingNote, MeetingRecord } from '@/shared/types/meeting';
import type { UltrateamView } from '@/shared/types/ultrateam';
import type { WorkflowRunView } from '@/shared/types/workflow';
import { holdsWords, searchWords } from '@/shared/utils/searchWords';
import { turnsCutBy } from '@/shared/utils/talkTurns';
import { RequestError } from '@/frontend/utils/request';

export class StandInApiError extends RequestError {
  constructor(words: string, status: number, workspace?: string) {
    super({ error: words, workspace }, status);
  }
}

const standInAi: OneAnswerer = { kind: 'ai', id: 'model-1', name: 'Claude' };

export const standInSetup: ChatSetup = {
  answerer: standInAi,
  apps: [],
  level: 'ask',
};

type Word = Exclude<ChatPageWord, { type: 'hello' | 'ping' }>;
type ListWord = Extract<ChatPageWord, { type: 'list' }>;
type ChatWord = Extract<ChatPageWord, { type: 'chat' | 'outbox' | 'setup' | 'chat-reset' }>;
type Kept<Item extends Word> = { to: number; word: Item };
/** What the stand-in fills into an event by itself. */
export type EventFacts = { type: ExecutionEvent['type']; depth?: number } & Record<string, unknown>;

interface ServerChat {
  setup: ChatSetup;
  messages: FlujoChatMessage[];
  open?: FlujoChatMessage;
  run?: ChatRun;
  todos?: TodoEventItem[];
  /** The messages of the person the run works on. */
  worksOn: Set<string>;
  outbox: OutboxEntry[];
  taken: Map<string, OutboxEntry>;
  takenOut: Set<string>;
  seq: number;
  savedSeq: number;
  words: Array<Kept<ChatWord>>;
}

interface Listener {
  chat?: string;
  deliver: (word: ChatPageWord) => void;
  end: () => void;
}

/** What a chat does right now stands in its row. */
const changesRow = new Set<ExecutionEvent['type']>([
  'node:enter', 'model:start', 'model:end', 'tool:call', 'tool:result', 'run:start', 'run:done',
]);

const copy = <Value>(value: Value): Value => JSON.parse(JSON.stringify(value)) as Value;

function placeOf(messages: readonly FlujoChatMessage[], messageId: string): number {
  const place = messages.findIndex(({ id }) => id === messageId);
  if (place < 0) throw new StandInApiError('This message is gone.', 404);
  return place;
}

export class StandInServer {
  pingEvery = 15_000;
  /** How far the clock of the server is ahead of the one of the device. */
  clockAhead = 0;
  /** Streams stay open but nothing comes any more, as behind a sleeping network card. */
  silent = false;
  readonly undeletable = new Set<string>();
  /** What it says when it is asked whose chats these are. */
  ofOthers: ChatsOfOthers = { count: 0, people: [], onlyForOwners: 0 };
  /** Chats that were deleted before the message that would have made them arrived. */
  private readonly deletedBefore = new Set<string>();
  readonly gotTexts = new Set<string>();
  /** While set, the agent works on for a while after the server was told to stop it. */
  stopsSlowly = false;
  answerers: OneAnswerer[] = [standInAi];
  /** The files that change when somebody goes back. */
  changedFiles: RevertPreview['files'] = [];
  /** A command may have changed files FLUJO does not see. */
  isElsewhere = false;
  /** Another program has these files open. */
  heldFiles: string[] = [];
  /** Every try to put files back again. */
  filesTriedAgain: Array<readonly string[]> = [];
  /** Work beside the talk. `setWork` changes it and says so, as the real server does. */
  opinions = new Map<string, SecondOpinion[]>();
  private readonly replaced = new Map<string, Matter>();
  askedForOpinion: Array<[messageId: string, asked: AskedForOpinion]> = [];
  workflows = new Map<string, WorkflowRunView[]>();
  goals = new Map<string, ChatGoal>();
  /** How many helpers of a chat did not finish. */
  readonly stuckHelpers = new Map<string, number>();
  /** Agents with memory, and how they are. */
  agents = new Map<string, AgentState>();
  readonly stoppedSteps: Array<[chat: string, step: string]> = [];
  teams = new Map<string, UltrateamView[]>();
  /** Chats that are meetings. */
  meetings = new Map<string, MeetingRecord>();
  notes = new Map<string, MeetingNote[]>();
  readonly wishes: Array<[chat: string, wish: MeetingWish | { rounds?: number } | { team: string } | { goOn: 'this' | 'all' }]> = [];
  private readonly corrections = new Map<string, Omit<NonNullable<ChatVersion['corrected']>, 'message'>>();
  private wentBack = new Map<string, { taken: FlujoChatMessage[]; head: string[]; isUndone?: true }>();
  /** While set, messages wait before the agent takes them, as when every place for work is taken. */
  isFull = false;
  /** What the server says the AI gets of a file. */
  noteOfFiles?: FileReference['note'];
  private lives = 1;
  private clock = 1_000;
  private rows = new Map<string, ConversationListItem>();
  private listVersion = 0;
  private listWords: Array<Kept<ListWord>> = [];
  private chats = new Map<string, ServerChat>();
  private matters = new Map<string, Matter>();
  /** What the server says about an answer. Like the real one it does not repeat what the person typed into a form. */
  private answers = new Map<string, MatterAnswer>();
  private answeredOn = new Map<string, string>();
  private answersToEnd = new Set<string | undefined>();
  /** Why a chat had ended before this answer let it begin again. */
  private takenUp = new Map<MatterAnswer['id'], { row: ConversationListItem; matter?: Matter }>();
  /** Agents that were made of a chat, by the id the page gave them. */
  readonly savedAgents = new Map<string, { chat: string; name: string; setup: ChatSetup }>();
  /** The answers that count, as they came. */
  readonly given = new Map<string, MatterAnswer>();
  private files = new Map<string, FileReference>();
  private mattersVersion = 0;
  private mattersWords: Array<Kept<Extract<Word, { type: 'matters' }>>> = [];
  private listeners = new Set<Listener>();

  now(): number {
    this.clock += 1;
    return this.clock;
  }

  // What happens on the server, and in other windows.

  addChat({ messages = [], setup = standInSetup, ...row }: Partial<ConversationListItem> & {
    id: string;
    messages?: FlujoChatMessage[];
    setup?: ChatSetup;
  }): void {
    const at = this.now();
    this.chats.set(row.id, {
      setup,
      messages: [...messages],
      worksOn: new Set(),
      outbox: [],
      taken: new Map(),
      takenOut: new Set(),
      seq: 0,
      savedSeq: 0,
      words: [],
    });
    this.changeRow(row.id, { title: row.id, flowId: null, createdAt: at, updatedAt: at, status: 'completed', ...row });
  }

  addChats(count: number): void {
    for (let index = 0; index < count; index += 1) this.addChat({ id: `chat-${index}` });
  }

  changeRow(id: string, patch: Partial<ConversationListItem>): void {
    const next = { ...this.rows.get(id), ...patch, id } as ConversationListItem;
    this.rows.set(id, copy(next));
    this.sayList([next], []);
  }

  row(id: string): ConversationListItem {
    return copy(this.rows.get(id)!);
  }

  /** The chat is gone and cannot be restored. */
  purge(id: string): void {
    this.rows.delete(id);
    this.chats.delete(id);
    this.sayList([], [id]);
  }

  event(chatId: string, facts: EventFacts, saved = true): void {
    const chat = this.chat(chatId);
    const from = chat.seq;
    chat.seq += 1;
    if (saved) chat.savedSeq = chat.seq;
    const event = { conversationId: chatId, seq: chat.seq, timestamp: this.now(), ...facts } as ExecutionEvent;
    if (event.type === 'todo:update' && !event.depth) chat.todos = event.todos;
    this.sayChat(chatId, chat.seq, { type: 'chat', data: { from, event } });
    if (changesRow.has(event.type)) this.sayList([this.rows.get(chatId)!], []);
  }

  setWork(chatId: string, work: { goal?: ChatGoal; opinions?: SecondOpinion[]; workflows?: WorkflowRunView[]; teams?: UltrateamView[] }): void {
    if (work.goal) this.goals.set(chatId, work.goal);
    if (work.opinions) this.opinions.set(chatId, work.opinions);
    if (work.workflows) this.workflows.set(chatId, work.workflows);
    if (work.teams) this.teams.set(chatId, work.teams);
    for (const [name, value] of Object.entries(work)) {
      if (value) this.event(chatId, { type: `${name.replace(/s$/, '')}:update` } as EventFacts);
    }
  }

  /** The AI writes. The text is kept only when the message is finished. */
  write(chatId: string, messageId: string, text: string): void {
    const chat = this.chat(chatId);
    if (chat.open?.id !== messageId) {
      chat.open = { id: messageId, role: 'assistant', content: '', timestamp: this.clock } as FlujoChatMessage;
    }
    chat.open = { ...chat.open, content: `${String(chat.open.content)}${text}` } as FlujoChatMessage;
    this.event(chatId, {
      type: 'model:delta',
      node: { nodeId: 'node-1', nodeName: 'Agent' },
      messageId,
      kind: 'text',
      delta: text,
    }, false);
  }

  /** The person saw everything up to this message, at another device. The rest came later. */
  setSeen(chatId: string, messageId: string): void {
    const { messages } = this.chat(chatId);
    this.changeRow(chatId, {
      seenAt: messages.find(({ id }) => id === messageId)!.timestamp, finishedAt: messages.at(-1)!.timestamp,
    });
  }

  private seen(chatId: string): SeenMessage | undefined {
    const row = this.rows.get(chatId)!;
    const last = isUnread(row) ? this.chat(chatId).messages.findLast(message => message.timestamp <= (row.seenAt ?? 0) || (isFromPerson(message) && !message.writtenBy)) : undefined;
    return last && { messageId: last.id, at: last.timestamp };
  }

  addMessage(chatId: string, message: Partial<FlujoChatMessage> & { id: string }): void {
    const chat = this.chat(chatId);
    if (chat.messages.some(known => known.id === message.id)) return;
    const full = { role: 'assistant', content: message.id, timestamp: this.now(), ...message } as FlujoChatMessage;
    if (chat.open?.id === full.id) chat.open = undefined;
    chat.messages.push(full);
    this.event(chatId, { type: 'message', message: copy(full) });
  }

  finishWriting(chatId: string): void {
    const { open } = this.chat(chatId);
    if (open) this.addMessage(chatId, { ...open, timestamp: this.now() });
  }

  /** The person goes back to an earlier message in another window: what came behind it is gone. */
  goBack(chatId: string, count: number): void {
    const chat = this.chat(chatId);
    const from = chat.seq;
    chat.messages.splice(Math.max(0, chat.messages.length - count));
    chat.seq += 1;
    chat.savedSeq = chat.seq;
    this.sayChat(chatId, chat.seq, { type: 'chat-reset', data: { chat: chatId, from, seq: chat.seq } });
  }

  findInChat(chatId: string, words: string) {
    const said = this.chat(chatId).messages.filter(({ role, content }) =>
      words ? String(content).toLowerCase().includes(words.toLowerCase()) : role === 'user');
    return {
      hits: said.map(({ id, role, timestamp, content }) => ({
        messageId: id, role, at: timestamp, text: String(content),
      })).reverse(),
    };
  }

  previewGoBack(chatId: string, messageId: string): RevertPreview {
    const { messages, run } = this.chat(chatId);
    if (run) throw new StandInApiError('Wait for the conversation to stop before restoring it', 409);
    const from = placeOf(messages, messageId);
    return {
      messageId,
      previewId: `${messageId}:${messages.length}`,
      files: this.changedFiles,
      isElsewhere: this.isElsewhere,
      seen: seenPartOf(messages.slice(from)),
    };
  }

  takeBack(chatId: string, messageId: string, previewId: string, mode: RestoreMode, operationId: string): readonly string[] {
    const filesLeft = mode === 'chat-only' ? [] : [...this.heldFiles];
    if (this.wentBack.has(operationId)) return filesLeft;
    const preview = this.previewGoBack(chatId, messageId);
    if (preview.previewId !== previewId) throw new StandInApiError('The chat has changed. Look again.', 409);
    const taken = mode === 'files-only' ? [] : this.chat(chatId).messages.slice(this.chat(chatId).messages.findIndex(({ id }) => id === messageId));
    if (taken.length) this.goBack(chatId, taken.length);
    this.wentBack.set(operationId, { taken, head: this.chat(chatId).messages.map(({ id }) => id) });
    return filesLeft;
  }

  putFilesBack(files: readonly string[]): readonly string[] {
    this.filesTriedAgain.push(files);
    return files.filter(file => this.heldFiles.includes(file));
  }

  undoGoBack(chatId: string, operationId: string): readonly string[] {
    const operation = this.wentBack.get(operationId);
    if (!operation) throw new StandInApiError('Undo operation not found', 404);
    if (operation.isUndone) return [];
    if (operation.taken.length && this.chat(chatId).messages.length !== operation.head.length) {
      throw new StandInApiError('The chat went on after the restore, so it can no longer be undone', 410);
    }
    operation.isUndone = true;
    operation.taken.forEach(message => this.addMessage(chatId, message));
    return [];
  }

  branchChat(chatId: string, messageId: string, id: string, half: BranchHalf = 'head'): string {
    if (this.chats.has(id)) return id;
    const { messages, setup } = this.chat(chatId);
    const { title } = this.row(chatId);
    this.addChat({
      id, title: `${title} 2`, setup, source: 'chat', branchOf: { chat: chatId, title },
      messages: copy(half === 'tail' ? messages.slice(placeOf(messages, messageId)) : messages.slice(0, placeOf(messages, messageId) + 1)),
    });
    return id;
  }

  correctMessage(chat: string, message: string, id: string, again?: boolean): string {
    if (this.chats.has(id)) return id;
    const { messages, setup } = this.chat(chat);
    const index = placeOf(messages, message);
    const { title, versions = [{ chat }], automation, parentConversationId } = this.row(chat);
    const before = copy(messages.slice(0, index));
    if (automation || parentConversationId) {
      this.addChat({ id, title: `${title} 2`, setup, source: 'chat', branchOf: { chat, title }, messages: before });
      return id;
    }
    this.addChat({ id, title, setup, source: 'chat', messages: before });
    this.corrections.set(id, { replaces: { chat, message }, ...(again ? { again } : {}) });
    this.tellVersions([...versions, { chat: id }], chat);
    return id;
  }

  /** The first message in a new version of a chat stands in place of the corrected one, and the list shows this version. */
  private noteCorrection(chat: string, message: string): void {
    const correction = this.corrections.get(chat);
    if (!correction || !this.corrections.delete(chat)) return;
    this.tellVersions(this.row(chat).versions!.map(version => version.chat === chat ? { chat, corrected: { message, ...correction } } : version), chat);
  }

  private tellVersions(versions: ChatVersion[], shown: string): void {
    for (const { chat } of versions) {
      this.changeRow(chat, { versions: versions.length > 1 ? versions : undefined, shownAs: chat === shown ? undefined : shown });
    }
  }

  dropVersion(id: string): void {
    if (!this.chats.has(id)) return;
    const { versions = [], shownAs } = this.row(id);
    this.purge(id);
    const others = versions.filter(({ chat }) => chat !== id);
    if (others.length) this.tellVersions(others, shownAs ?? others.at(-1)!.chat);
  }

  leaveOut(chatId: string, messageId: string, disabled: boolean) {
    const { messages } = this.chat(chatId);
    const index = messages.findIndex(({ id }) => id === messageId);
    if (index < 0) throw new StandInApiError('This message is gone.', 404);
    messages[index] = { ...messages[index], disabled };
    this.event(chatId, { type: 'message', message: copy(messages[index]) });
    return { at: this.at(chatId) };
  }

  /** A message is no longer sent to the AI: its memory was shortened, or an answer broke off. It stays in the talk. */
  leaveMemory(chatId: string, count: number): void {
    const message = this.chat(chatId).messages.at(-1 - count);
    if (message) this.event(chatId, { type: 'message:removed', messageId: message.id });
  }

  /** The same as going back, as it stands in the saved log. */
  takeOutOfChat(chatId: string, count: number): void {
    const { messages } = this.chat(chatId);
    for (const { id } of messages.splice(Math.max(0, messages.length - count)).reverse()) {
      this.event(chatId, { type: 'message:removed', messageId: id, fromChat: true });
    }
  }

  startRun(chatId: string, who?: ChatSetup['answerer']): void {
    const chat = this.chat(chatId);
    if (chat.run && !isBeginningAgain(chat.run)) return;
    const answeredBy: AnsweredBy | undefined = who && { ...who, ais: [], apps: [], level: chat.setup.level };
    chat.run = { id: `run-${chat.seq + 1}`, startedAt: this.clock + 1, steps: [], ...(answeredBy ? { answeredBy } : {}) };
    this.event(chatId, { type: 'run:start', flowId: 'flow-1', ...(answeredBy ? { answeredBy } : {}) });
    this.changeRow(chatId, { status: 'running', run: chat.run.id });
  }

  callTool(chatId: string, id: string, name = 'Read'): void {
    const chat = this.chat(chatId);
    this.startRun(chatId);
    chat.run!.steps.push({ id, toolName: name, arguments: '{}', startedAt: this.clock + 1, state: 'working' });
    this.event(chatId, { type: 'tool:call', toolCallId: id, name, args: '{}' });
  }

  finishTool(chatId: string, id: string): void {
    const step = this.chat(chatId).run?.steps.find(item => item.id === id);
    if (!step) return;
    Object.assign(step, { state: 'done', endedAt: this.clock + 1 });
    this.event(chatId, { type: 'tool:result', toolCallId: id, name: step.toolName, result: 'ok', isError: false });
  }

  /** The work ends early, and the chat asks how it goes on. */
  failRun(chatId: string, lastError: NonNullable<ConversationListItem['lastError']>): void {
    if (!this.endRun(chatId)) return;
    this.changeRow(chatId, { status: 'error', lastError });
    this.ask(chatId, matterOfEnd(chatId), {
      kind: 'decision', text: lastError.message, actions: ['retry', 'put-away'], options: { error: lastError },
    });
  }

  /** The agent is finished: the next message that waits is its next work. */
  finishRun(chatId: string): void {
    if (!this.endRun(chatId)) return;
    const next = this.chat(chatId).outbox.find(entry => entry.state === 'waiting');
    if (next) this.deliver(chatId, next.clientId);
  }

  ask(chatId: string, id: string, facts: Partial<Matter> = {}): void {
    const matter: Matter = {
      id,
      kind: 'question',
      source: 'chat',
      chat: chatId,
      title: this.rows.get(chatId)?.title ?? '',
      text: 'Which one?',
      actions: ['answer', 'decline'],
      askedAt: this.now(),
      ...facts,
    };
    this.matters.set(id, matter);
    this.sayMatters([matter], []);
    const waitingFor = matter.kind === 'decision' ? 'decision' : 'question';
    this.changeRow(chatId, { waitingFor, waitingSince: matter.askedAt, waitingText: matter.text });
  }

  /** Something waits on a linked machine. The list of chats has none of its chats. */
  askElsewhere(machine: MatterMachine, chat: string, id: string, facts: Partial<Matter> = {}): void {
    const matter: Matter = {
      id: `${machine.id}~${id}`,
      kind: 'question',
      source: 'chat',
      chat: `${machine.id}~${chat}`,
      title: chat,
      text: 'Which one?',
      options: [{ prompt: 'Which one?', options: [] }],
      actions: ['answer', 'decline'],
      askedAt: this.now(),
      machine,
      ...facts,
    };
    this.waits(matter);
  }

  /** Something waits that belongs to no chat here. */
  waits(matter: Matter): void {
    this.matters.set(matter.id, matter);
    this.sayMatters([matter], []);
  }

  /** What was not saved is lost and all numbers begin anew. The work that ran is over. */
  restart(): void {
    this.lives += 1;
    this.listVersion = 0;
    this.listWords = [];
    this.mattersVersion = 0;
    this.mattersWords = [];
    for (const [id, chat] of this.chats) {
      chat.seq = chat.savedSeq;
      chat.words = [];
      chat.open = undefined;
      if (chat.run) {
        chat.run = undefined;
        chat.worksOn.clear();
        this.rows.set(id, copy({ ...this.rows.get(id)!, status: 'completed', run: undefined }));
      }
    }
    this.breakStreams();
  }

  /** Too much happened: the words so far cannot be said again. */
  forgetWords(): void {
    this.listWords = [];
    this.mattersWords = [];
    for (const chat of this.chats.values()) chat.words = [];
  }

  breakStreams(): void {
    for (const listener of [...this.listeners]) listener.end();
  }

  // What the server knows, to compare a window with.

  wholeList(query = {}): string[] {
    return [...this.rows.values()].filter(row => isInChatList(row, query)).sort(compareChats).map(row => row.id);
  }

  has(chatId: string): boolean {
    return this.chats.has(chatId);
  }

  openMatters(): string[] {
    return [...this.matters.keys()].sort();
  }

  uploadedFiles(): string[] {
    return [...this.files.values()].map(file => file.name);
  }

  gotText(text: string): boolean {
    return this.gotTexts.has(text);
  }

  talk(chatId: string) {
    const { messages, open, run, outbox, setup } = this.chat(chatId);
    return copy({ messages, open, run, outbox, setup });
  }

  // The routes.

  list({ cursor, limit = 60, ...settings }: Parameters<ChatPageApi['list']>[0]): ChatListAnswer {
    const query = omit(settings, SECTION_SETTINGS);
    if (query.q === '') throw new StandInApiError('The filter "q" is not known or its value does not fit.', 400);
    const calendarIn = (zone: unknown) => ({
      dayOf: (time: number) => localDay(time, String(zone)), startOf: (day: string) => startOfDay(day, String(zone)),
    });
    const { grouping, ...page } = sectionsAskedFor(pick(settings, SECTION_SETTINGS), calendarIn, key => { throw new StandInApiError(`"${key}" does not fit.`, 400); });
    const groupOf = (row: ConversationListItem) => chatGroupIn(grouping?.by ?? 'day', row);
    const all = [...this.rows.values()].filter(row => isInChatList(row, query)).sort((left, right) => compareChats(left, right, groupOf));
    const last = cursor === undefined ? undefined : JSON.parse(cursor) as ConversationListItem;
    const needsYou = last ? [] : all.filter(row => groupOf(row) === 'needs-you');
    const working = last ? [] : all.filter(row => groupOf(row) === 'working');
    const automations = last ? [] : all.filter(row => groupOf(row) === 'automations');
    const others = all
      .filter(row => ['pinned', 'others'].includes(groupOf(row)))
      .filter(row => !last || compareChats(row, last) > 0);
    const bySections = grouping && readSections(others, grouping, { limit, ...page });
    const rows = others.slice(0, limit);
    const isFiltered = Object.keys(omit(query, 'view', 'runs')).length > 0;
    const archivedThatWait = [...this.rows.values()].filter(row => chatGroupOf(row) === 'needs-you' && isInChatList(row, { view: 'archived' }));
    return {
      groups: { needsYou, working, automations },
      archivedThatWait,
      ...(bySections ?? { rows, ...(rows.length < others.length ? { nextCursor: JSON.stringify(rows.at(-1)) } : {}) }),
      total: all.length,
      ...(bySections && isFiltered ? { outOf: this.wholeList(pick(query, 'view', 'runs')).length } : {}),
      ...(query.newsFrom === undefined ? {} : { news: countNews(all), newsOf: newsMarksOf(all) }),
      ...(this.isReading ? { isReading: true as const } : {}),
      version: this.listVersion,
    };
  }

  helpers(chatId: string): ChatHelper[] {
    return [...this.rows.values()]
      .filter(row => row.parentConversationId === chatId)
      .map(row => ({ ...row, children: this.helpers(row.id) }));
  }

  openChat(chatId: string, query: MessagePageQuery): ChatSnapshot {
    const chat = this.living(chatId);
    const seen = this.seen(chatId);
    return {
      ...this.page(chat, query),
      at: { list: this.listVersion, matters: this.mattersVersion, chat: chat.seq },
      row: this.rows.get(chatId)!,
      setup: chat.setup,
      ...(chat.open ? { open: { message: chat.open } } : {}),
      ...(chat.run ? { run: chat.run } : {}),
      ...(seen ? { seen } : {}),
      ...(chat.todos ? { todos: chat.todos } : {}),
      outbox: chat.outbox,
      matters: [...this.matters.values()].filter(matter => matter.chat === chatId || matter.helper === chatId),
    };
  }

  messages(chatId: string, query: MessagePageQuery) {
    const chat = this.chat(chatId);
    return { ...this.page(chat, query), seq: chat.seq };
  }

  upload({ id, name, type }: FileToUpload, size: number): FileReference {
    const file = { id, name, size, mimeType: type, href: `/api/chat/attachments/${id}`, note: this.noteOfFiles };
    this.files.set(id, file);
    return file;
  }

  /** Nobody used the file for a long time. */
  forgetFile(id: string): void {
    this.files.delete(id);
  }

  send(chatId: string, message: SendMessage) {
    if (this.deletedBefore.has(chatId)) throw new StandInApiError('This chat was deleted.', 410);
    const missing = message.files?.find(file => !this.files.has(file.id));
    if (missing) throw new StandInApiError(`${missing.name} is not here.`, 400);
    if (!this.chats.has(chatId) && message.setup) {
      this.addChat({ id: chatId, title: message.text, setup: message.setup, source: 'chat' });
    }
    const chat = this.living(chatId);
    const known = chat.taken.get(message.clientId);
    if (known) return { at: this.at(chatId), entry: known };
    this.gotTexts.add(message.text);
    const entry: OutboxEntry = {
      clientId: message.clientId,
      text: message.text,
      ...(message.files ? { files: message.files } : {}),
      when: chat.run ? message.when : 'now',
      state: 'waiting',
      acceptedAt: this.now(),
    };
    chat.taken.set(entry.clientId, entry);
    chat.outbox = [...chat.outbox, entry];
    this.sayOutbox(chatId);
    this.takeSoon(chatId);
    return { at: this.at(chatId), entry };
  }

  patchMessage(chatId: string, clientId: string, patch: { text?: string; when?: 'now' | 'after' }) {
    const chat = this.living(chatId);
    const known = chat.taken.get(clientId);
    if (!known) throw new StandInApiError('There is no such message.', 404);
    if (known.state === 'delivered' && patch.text !== undefined && patch.text !== known.text) {
      throw new StandInApiError('The agent has this message.', 409);
    }
    if (known.state !== 'delivered') {
      const next: OutboxEntry = { ...known, ...patch, state: 'waiting' };
      chat.taken.set(clientId, next);
      chat.outbox = chat.outbox.map(entry => entry.clientId === clientId ? next : entry);
      this.sayOutbox(chatId);
      this.takeSoon(chatId);
    }
    return { at: this.at(chatId) };
  }

  deleteMessage(chatId: string, clientId: string) {
    const chat = this.living(chatId);
    if (!chat.takenOut.has(clientId)) {
      const known = chat.taken.get(clientId);
      if (!known) throw new StandInApiError('There is no such message.', 404);
      if (known.state === 'delivered') throw new StandInApiError('The agent has this message.', 409);
      chat.takenOut.add(clientId);
      chat.outbox = chat.outbox.filter(entry => entry.clientId !== clientId);
      this.sayOutbox(chatId);
    }
    return { at: this.at(chatId) };
  }

  /** A waiting message that could not be given to the agent. */
  failWaiting(chatId: string): void {
    const chat = this.chat(chatId);
    const entry = chat.outbox.find(item => item.state === 'waiting');
    if (!entry) return;
    const failed: OutboxEntry = { ...entry, state: 'failed' };
    chat.taken.set(entry.clientId, failed);
    chat.outbox = chat.outbox.map(item => item.clientId === entry.clientId ? failed : item);
    this.sayOutbox(chatId);
  }

  stop(chatId: string, { run, messages }: StopChat) {
    const chat = this.living(chatId);
    const isMeant = chat.run?.id === run || messages.some(id => chat.worksOn.has(id));
    if (isMeant && !this.stopsSlowly) this.endRun(chatId);
    return { at: this.at(chatId) };
  }

  changeSetup(chatId: string, setup: ChatSetup) {
    const chat = this.living(chatId);
    const from = chat.seq;
    chat.setup = copy(setup);
    chat.seq += 1;
    chat.savedSeq = chat.seq;
    this.sayChat(chatId, chat.seq, { type: 'setup', data: { chat: chatId, from, seq: chat.seq, setup: chat.setup } });
    return { at: this.at(chatId) };
  }

  saveAsAgent(chatId: string, id: string, name: string) {
    const { setup } = this.living(chatId);
    if (!this.savedAgents.has(id)) this.savedAgents.set(id, { chat: chatId, name, setup: copy(setup) });
    return { id, name: this.savedAgents.get(id)!.name };
  }

  private oldPinsTaken = false;

  takeLegacyPins(ids: readonly string[]) {
    if (!ids.length || this.oldPinsTaken) return;
    this.oldPinsTaken = true;
    const here = ids.filter(id => this.rows.has(id));
    if (here.length) this.changeRows(here, row => ({ ...row, pinned: true }));
  }

  /** Chats of linked machines have no row here: what was seen of them stands at what they ask. */
  mark(ids: readonly string[], marks: Partial<ConversationListItem>) {
    const elsewhere = [...this.matters.values()].filter(({ chat, machine }) => machine && ids.includes(chat));
    if (!elsewhere.length) return this.changeRows(ids, row => ({ ...row, ...marks }));
    const seen = elsewhere.map(matter => ({ ...matter, seenAt: marks.seenAt }));
    for (const matter of seen) this.matters.set(matter.id, matter);
    this.sayMatters(seen, []);
    const here = ids.filter(id => this.rows.has(id));
    return here.length ? this.changeRows(here, row => ({ ...row, ...marks })) : { at: { list: this.listVersion, matters: this.mattersVersion } };
  }

  changeRows(ids: readonly string[], change: (row: ConversationListItem) => ConversationListItem) {
    const rows = ids.flatMap(id => {
      const row = this.rows.get(id);
      return row ? [change(row)] : [];
    });
    if (!rows.length && ids.length) throw new StandInApiError('There is no such chat.', 404);
    for (const row of rows) this.rows.set(row.id, copy(row));
    this.sayList(rows, []);
    return { at: { list: this.listVersion, matters: this.mattersVersion } };
  }

  delete(asked: readonly string[]) {
    const kept = asked.filter(id => this.undeletable.has(id)).map(id => ({ id, reason: 'It is still at work.' }));
    if (kept.length === asked.length) throw new StandInApiError(kept[0].reason, 409);
    const ids = asked.filter(id => !this.undeletable.has(id));
    for (const id of ids) if (!this.chats.has(id)) this.deletedBefore.add(id);
    const closed = [...this.matters.values()].filter(matter => ids.includes(matter.chat)).map(matter => matter.id);
    for (const id of closed) this.matters.delete(id);
    if (closed.length) this.sayMatters([], closed);
    this.changeRows(ids.filter(id => this.rows.has(id)), row => ({ ...row, deletedAt: row.deletedAt ?? this.now() }));
    return { deleted: ids, kept, at: { list: this.listVersion, matters: this.mattersVersion } };
  }

  restore(ids: readonly string[]) {
    for (const id of ids) this.deletedBefore.delete(id);
    if (!ids.some(id => this.rows.has(id))) throw new StandInApiError('These chats are not in the trash.', 404);
    return this.changeRows(ids, row => ({ ...row, deletedAt: undefined }));
  }

  emptyTrash(query: ChatListQuery) {
    for (const id of this.wholeList({ ...query, view: 'deleted' })) this.purge(id);
    return { at: { list: this.listVersion } };
  }

  deleteForGood(ids: readonly string[]) {
    for (const id of ids) if (this.row(id)?.deletedAt !== undefined) this.purge(id);
    return { at: { list: this.listVersion } };
  }

  /** This server makes its list for the first time. */
  isReading = false;
  /** Below 1 while the search of this server still reads older chats. */
  indexed = 1;
  /** Chats that this server cannot read to their end. */
  readonly unread = new Set<string>();

  searchChats({ q, limit = 60, cursor = '0', ...filter }: Parameters<ChatPageApi['searchChats']>[0]): ChatSearchAnswer {
    const words = searchWords(q);
    const found = [...this.rows.values()]
      .filter(row => isInChatList(row, filter) && !holdsWords(row.title, words)).sort(compareChats)
      .flatMap((chat): FoundChat[] => {
        if (holdsWords(chat.agentName ?? '', words)) return [{ chat }];
        for (const id of [chat.id, ...this.helpers(chat.id).map(helper => helper.id)]) {
          const said = this.chats.get(id)?.messages.findLast(({ content }) => holdsWords(String(content), words));
          if (said) return [{ chat, hit: { chat: id, messageId: said.id, role: said.role, at: said.timestamp, text: String(said.content) } }];
        }
        return [];
      });
    const end = Number(cursor) + limit;
    return copy({
      hits: found.slice(Number(cursor), end),
      ...(end < found.length ? { nextCursor: String(end) } : {}),
      ...(this.indexed < 1 ? { indexed: this.indexed } : {}),
      ...(this.unread.size > 0 ? { unread: [...this.unread].map(id => ({ id, title: this.row(id)!.title })) } : {}),
    });
  }

  idsOfList({ q, ...query }: ChatListQuery): string[] {
    if (!q) return this.wholeList(query);
    const titles = this.wholeList({ ...query, q });
    return [...new Set([...titles, ...this.searchChats({ ...query, q, limit: Infinity }).hits.map(({ chat }) => chat.id)])];
  }

  filterChoices(): ChatFilterChoices {
    const rows = [...this.wholeList({ view: 'all' }), ...this.wholeList({ view: 'deleted' })].map(id => this.row(id));
    const of = (read: (row: ConversationListItem) => string | undefined) =>
      [...new Set(rows.map(read))].flatMap(name => name ? [{ value: name, name }] : []);
    return {
      agent: of(row => row.agentName),
      ai: of(row => row.ai),
      machine: of(row => row.machine),
      folder: of(row => row.folder?.path)
        .map(({ value }) => ({ value, name: rows.find(row => row.folder?.path === value)!.folder!.name })),
    };
  }

  needsYou() {
    return { version: this.mattersVersion, matters: [...this.matters.values()] };
  }

  /** A chat that ended early goes on, or stays as it is. The same answer sent again changes nothing. */
  private answerToEnd(chatId: string, { action, id }: MatterAnswer): void {
    if (action === 'take-back') {
      const end = this.takenUp.get(id);
      if (!end) throw new StandInApiError('Nothing waits for this answer any more.', 404);
      this.endRun(chatId);
      if (end.matter) this.waits(end.matter);
      this.changeRow(chatId, { ...end.row, run: undefined });
      return;
    }
    if (this.answersToEnd.has(id)) return;
    this.answersToEnd.add(id);
    const asksNothing = { waitingFor: undefined, waitingSince: undefined, waitingText: undefined, lastError: undefined };
    if (action !== 'retry') {
      this.changeRow(chatId, { ...asksNothing, status: 'completed', recovery: { classification: 'cancelled' } as ConversationListItem['recovery'] });
      return;
    }
    this.takenUp.set(id, { row: this.row(chatId), matter: this.matters.get(matterOfEnd(chatId)) });
    const chat = this.chat(chatId);
    const waits = this.isFull ? { waitsFor: 'place' as const } : undefined;
    chat.run = { ...beginningAgain(id!, this.now()), ...waits };
    this.event(chatId, { type: 'run:begins', id });
    if (waits) this.event(chatId, { type: 'run:held', ...waits });
    this.changeRow(chatId, { ...asksNothing, status: 'running', run: chat.run.id, recovery: undefined });
    if (!this.isFull) this.startRun(chatId);
  }

  /** `on`: the linked machine on which the person answers, when it is not this one. */
  answer(matterId: string, given: MatterAnswer, on?: string) {
    const ended = chatOfEnd(matterId);
    if (ended !== undefined && this.chats.has(ended)) {
      this.answerToEnd(ended, given);
      this.answers.set(matterId, copy(given));
    }
    const matter = this.matters.get(matterId) ?? (given.action === 'put-back' ? this.replaced.get(matterId) : undefined);
    const by = this.answeredOn.get(matterId);
    const { automations, agents } = (matter?.kind === 'missing' ? matter.options : {}) as Partial<ChangedPlaces>;
    const changed = given.action === 'replace' && automations && agents ? { automations, agents } : undefined;
    if (matter && changed) this.replaced.set(matterId, matter);
    if (matter) {
      const { reason, content, value, ...heard } = copy(given);
      this.given.set(matterId, copy(given));
      this.answers.set(matterId, { ...heard, ...(matter.takesReason && reason ? { reason } : {}) });
      if (matter.machine?.knownAt === undefined) {
        this.matters.delete(matterId);
        this.sayMatters([], [matterId]);
      } else {
        this.matters.set(matterId, { ...matter, answeredAt: this.now() });
        this.sayMatters([this.matters.get(matterId)!], []);
      }
      const open = [...this.matters.values()].some(other => other.chat === matter.chat);
      if (on) this.answeredOn.set(matterId, on);
      if (!open && this.rows.has(matter.chat)) {
        this.changeRow(matter.chat, { waitingFor: undefined, waitingSince: undefined, waitingText: undefined });
      }
    }
    const answer = this.answers.get(matterId);
    if (!answer) throw new StandInApiError('Nothing waits for this answer any more.', 404);
    return { at: { matters: this.mattersVersion, list: this.listVersion }, answer, ...(by && { by }), ...(changed && { changed }) };
  }

  listen(request: ChatPageStreamRequest, say: Listener['deliver'], end: () => void): () => void {
    let dead = this.silent;
    const deliver = (word: ChatPageWord) => {
      dead ||= this.silent;
      if (!dead) say(word);
    };
    const ping = () => {
      const said = request.chat === undefined ? undefined : this.chats.get(request.chat)?.seq ?? 0;
      deliver({ type: 'ping', data: { now: Date.now() + this.clockAhead, from: { list: this.listVersion, matters: this.mattersVersion, chat: said } } });
    };
    const pings = setInterval(ping, this.pingEvery);
    const goOn = <Item extends Word>(position: number | undefined, now: number, words: Array<Kept<Item>>) => {
      const missed = position === undefined ? [] : words.filter(({ to }) => to > position);
      const canGoOn = position !== undefined && missed.length > 0 && missed[0].word.data.from <= position;
      return { from: canGoOn ? position : now, words: canGoOn ? missed.map(({ word }) => copy(word)) : [] };
    };
    const chat = request.chat === undefined ? undefined : this.chats.get(request.chat);
    const list = goOn(request.list, this.listVersion, this.listWords);
    const listWords = list.words.map(word => this.listWordFor(request.chat, word));
    const matters = goOn(request.matters, this.mattersVersion, this.mattersWords);
    const talk = chat && goOn(request.from, chat.seq, chat.words);
    deliver({
      type: 'hello',
      data: {
        life: `life-${this.lives}`,
        pingEvery: this.pingEvery,
        now: Date.now() + this.clockAhead,
        from: { list: list.from, matters: matters.from, ...(talk ? { chat: talk.from } : {}) },
      },
    });
    for (const word of [...listWords, ...matters.words, ...talk?.words ?? []]) deliver(word);
    ping();
    const listener: Listener = {
      chat: request.chat,
      deliver,
      end: () => {
        stop();
        end();
      },
    };
    const stop = () => {
      clearInterval(pings);
      this.listeners.delete(listener);
    };
    this.listeners.add(listener);
    return stop;
  }

  get streams(): number {
    return this.listeners.size;
  }

  endRun(chatId: string): boolean {
    const chat = this.chat(chatId);
    if (!chat.run) return false;
    chat.run = undefined;
    chat.worksOn.clear();
    chat.open = undefined;
    this.event(chatId, { type: 'run:done', status: 'completed' });
    this.changeRow(chatId, { status: 'completed', run: undefined, finishedAt: this.now() });
    return true;
  }

  private chat(chatId: string): ServerChat {
    const chat = this.chats.get(chatId);
    if (!chat) throw new StandInApiError('There is no such chat.', 404);
    return chat;
  }

  private living(chatId: string): ServerChat {
    const chat = this.chat(chatId);
    if (this.rows.get(chatId)?.deletedAt) throw new StandInApiError('This chat was deleted.', 410);
    return chat;
  }

  private at(chatId: string): Positions {
    return { list: this.listVersion, chat: this.chat(chatId).seq };
  }

  private page({ messages }: ServerChat, { before, after, around, from, limit = 60 }: MessagePageQuery): MessagePage {
    const place = (id: string | undefined) => messages.findIndex(message => message.id === id);
    let start = Math.max(0, messages.length - limit);
    let end = messages.length;
    if (from !== undefined) {
      start = from;
      end = Math.min(messages.length, start + limit);
    } else if (place(before) >= 0) {
      end = place(before);
      start = Math.max(0, end - limit);
    } else if (place(after) >= 0) {
      start = place(after) + 1;
      end = Math.min(messages.length, start + limit);
    } else if (place(around) >= 0) {
      start = Math.max(0, place(around) - Math.floor(limit / 2));
      end = Math.min(messages.length, start + limit);
    }
    const page = messages.slice(start, end);
    return {
      messages: page,
      ...(start > 0 && page.length ? { before: page[0].id } : {}),
      ...(end < messages.length && page.length ? { after: page.at(-1)!.id } : {}),
      ...turnsCutBy(index => messages[index], messages.length, start, end),
    };
  }

  /** The server answers first. The agent takes the messages that are meant for now after that. */
  private takeSoon(chatId: string): void {
    void Promise.resolve().then(() => { if (!this.isFull) this.takeMessages(chatId); });
  }

  takeMessages(chatId: string): void {
    const waiting = this.chats.get(chatId)?.outbox.filter(({ when, state }) => when === 'now' && state === 'waiting') ?? [];
    for (const { clientId } of waiting) this.deliver(chatId, clientId);
  }

  /** Gives a message of the person to the agent. The work begins before the message stands in the talk. */
  private deliver(chatId: string, clientId: string): void {
    const chat = this.chat(chatId);
    this.startRun(chatId);
    chat.worksOn.add(clientId);
    const entry = chat.taken.get(clientId)!;
    chat.taken.set(clientId, { ...entry, state: 'delivered' });
    chat.outbox = chat.outbox.filter(item => item.clientId !== clientId);
    this.addMessage(chatId, {
      id: clientId,
      role: 'user',
      content: entry.text,
      ...(entry.files?.length ? {
        media: entry.files.map(({ name, mimeType, href }) => ({
          type: mimeType?.startsWith('image/') ? 'image' as const : 'file' as const, name, mimeType, url: href,
        })),
      } : {}),
    });
    this.sayOutbox(chatId);
    this.changeRow(chatId, { lastUserMessageAt: this.now() });
    this.noteCorrection(chatId, clientId);
  }

  private sayOutbox(chatId: string): void {
    const chat = this.chat(chatId);
    const from = chat.seq;
    chat.seq += 1;
    chat.savedSeq = chat.seq;
    this.sayChat(chatId, chat.seq, {
      type: 'outbox',
      data: { chat: chatId, from, seq: chat.seq, entries: chat.outbox },
    });
  }

  private sayChat(chatId: string, to: number, word: ChatWord): void {
    this.chat(chatId).words.push({ to, word: copy(word) });
    for (const listener of this.listeners) if (listener.chat === chatId) listener.deliver(copy(word));
  }

  private sayList(rows: ConversationListItem[], removed: string[]): void {
    const from = this.listVersion;
    this.listVersion += 1;
    const word: ListWord = {
      type: 'list',
      data: copy({ from, version: this.listVersion, rows, removed, total: this.wholeList().length, ...(this.isReading ? { isReading: true as const } : {}) }),
    };
    this.listWords.push({ to: this.listVersion, word });
    for (const listener of this.listeners) listener.deliver(copy(this.listWordFor(listener.chat, word)));
  }

  /** The row of a helper is told only where a chat of its family is open. Every window hears of the chat it works for. */
  private listWordFor(openedChat: string | undefined, word: ListWord): ListWord {
    const opened = openedChat === undefined ? undefined : this.rows.get(openedChat);
    const family = opened && this.chatItWorksFor(opened).id;
    const rows = word.data.rows.flatMap(row => {
      const worksFor = this.chatItWorksFor(row);
      if (worksFor === row) return row;
      return worksFor.id === family ? [worksFor, row] : worksFor;
    });
    return { ...word, data: { ...word.data, rows } };
  }

  private chatItWorksFor(row: ConversationListItem): ConversationListItem {
    const parent = row.parentConversationId ? this.rows.get(row.parentConversationId) : undefined;
    return parent ? this.chatItWorksFor(parent) : row;
  }

  private sayMatters(opened: Matter[], closed: string[]): void {
    const from = this.mattersVersion;
    this.mattersVersion += 1;
    const word: Extract<Word, { type: 'matters' }> = {
      type: 'matters',
      data: copy({ from, version: this.mattersVersion, opened, closed }),
    };
    this.mattersWords.push({ to: this.mattersVersion, word });
    for (const listener of this.listeners) listener.deliver(copy(word));
  }
}

type Route = Exclude<keyof ChatPageApi, 'stream'>;

/** The way between one window and the server. */
export class StandInNetwork {
  offline = false;
  readonly calls = {} as Record<Route | 'stream', number>;
  /** Set to an empty list, the network keeps what travels until a test lets it go on. */
  held: Array<() => void> | undefined;
  /** Set to an empty list, words of the stream stay there until `deliver`. */
  heldWords: ChatPageWord[] | undefined;
  /** What stops each search that was made. */
  readonly searches: Array<AbortSignal | undefined> = [];
  readonly lastRequests: ChatPageStreamRequest[] = [];
  private refusals = new Map<Route, Error[]>();
  private lostAnswers = new Map<Route, number>();
  private handlers: ChatPageStreamHandlers | undefined;

  constructor(readonly server: StandInServer) {}

  /** The next request of this kind gets a no, or finds a server that cannot answer now. */
  refuseNext(route: Route, status: number, message = 'No', workspace?: string): void {
    this.refusals.set(route, [...this.refusals.get(route) ?? [], new StandInApiError(message, status, workspace)]);
  }

  /** The server does what it is asked, but the window never hears of it. */
  loseNextAnswer(route: Route): void {
    this.lostAnswers.set(route, (this.lostAnswers.get(route) ?? 0) + 1);
  }

  count(route: Route | 'stream'): number {
    return this.calls[route] ?? 0;
  }

  /** Lets everything go on that is on its way, in the given order, and stops holding. */
  release(order: (held: Array<() => void>) => Array<() => void> = held => held): void {
    const held = this.held ?? [];
    this.held = undefined;
    for (const goOn of order(held)) goOn();
  }

  /** Hands the held words to the page: all, or what `change` makes of them. */
  deliver(change: (words: ChatPageWord[]) => ChatPageWord[] = words => words): void {
    const words = this.heldWords ?? [];
    this.heldWords = undefined;
    for (const word of change(words)) this.say(word);
  }

  say(word: ChatPageWord): void {
    this.handlers?.onWord(word);
  }

  api(): ChatPageApi {
    const { server } = this;
    const ask = <Value>(route: Route, work: () => Value) => this.travel(route, work);
    return {
      list: query => ask('list', () => server.list(query)),
      searchChats: query => ask('searchChats', () => server.searchChats(query)),
      chatIds: query => ask('chatIds', () => server.idsOfList(query)),
      chatsOfOthers: () => ask('chatsOfOthers', () => server.ofOthers),
      filterChoices: () => ask('filterChoices', () => server.filterChoices()),
      helpers: id => ask('helpers', () => server.helpers(id)),
      openChat: (id, query) => ask('openChat', () => server.openChat(id, query)),
      messages: (id, query) => ask('messages', () => server.messages(id, query)),
      sendMessage: (id, message) => ask('sendMessage', () => server.send(id, message)),
      patchMessage: (id, clientId, patch) => ask('patchMessage', () => server.patchMessage(id, clientId, patch)),
      deleteMessage: (id, clientId) => ask('deleteMessage', () => server.deleteMessage(id, clientId)),
      uploadFile: (file, bytes, { signal, onProgress }) => {
        onProgress(0.5);
        return this.travel('uploadFile', () => {
          signal.throwIfAborted();
          return server.upload(file, bytes.size);
        });
      },
      stopChat: (id, work) => ask('stopChat', () => server.stop(id, work)),
      changeSetup: (id, setup) => ask('changeSetup', () => server.changeSetup(id, setup)),
      saveAsAgent: (id, creationId, name) => ask('saveAsAgent', () => server.saveAsAgent(id, creationId, name)),
      renameChat: (id, title) => ask('renameChat', () => server.changeRows([id], row => ({ ...row, title }))),
      markChats: (ids, marks, legacyPinnedIds) => ask('markChats', () => {
        if (legacyPinnedIds?.length) server.takeLegacyPins(legacyPinnedIds);
        const given = Object.fromEntries(Object.entries(marks).map(([mark, value]) => [mark, value ?? undefined]));
        return server.mark(ids, given);
      }),
      deleteChats: ids => ask('deleteChats', () => server.delete(ids)),
      deleteForGood: ids => ask('deleteForGood', () => server.deleteForGood(ids)),
      restoreChats: ids => ask('restoreChats', () => server.restore(ids)),
      emptyTrash: query => ask('emptyTrash', () => server.emptyTrash(query)),
      needsYou: () => ask('needsYou', () => server.needsYou()),
      answerMatter: (id, answer) => ask('answerMatter', () => server.answer(id, answer)),
      findInChat: (id, words, signal) => {
        this.searches.push(signal);
        return ask('findInChat', () => server.findInChat(id, words));
      },
      previewGoBack: (id, messageId) => ask('previewGoBack', () => server.previewGoBack(id, messageId)),
      goBack: (id, messageId, previewId, mode, operationId) => ask('goBack', () =>
        server.takeBack(id, messageId, previewId, mode, operationId)),
      undoGoBack: (id, operationId) => ask('undoGoBack', () => server.undoGoBack(id, operationId)),
      putFilesBack: (_id, _operationId, files) => ask('putFilesBack', () => server.putFilesBack(files)),
      branchChat: (id, messageId, branch, half) => ask('branchChat', () => server.branchChat(id, messageId, branch, half)),
      correctMessage: (id, messageId, version, again) => ask('correctMessage', () => server.correctMessage(id, messageId, version, again)),
      dropVersion: id => ask('dropVersion', () => server.dropVersion(id)),
      leaveOut: (id, messageId, disabled) => ask('leaveOut', () => server.leaveOut(id, messageId, disabled)),
      stopStep: (id, step) => ask('stopStep', () => { server.stoppedSteps.push([id, step]); }),
      stateOfAgent: id => ask('stateOfAgent', () => server.agents.get(id)),
      wakeAgent: id => ask('wakeAgent', () => { server.agents.set(id, 'idle'); }),
      askAnotherAi: (id, messageId, asked) => ask('askAnotherAi', () => {
        server.askedForOpinion.push([messageId, asked]);
        server.setWork(id, {
          opinions: [{
            id: `opinion-${id}`, participantNames: asked.answerers?.length ? asked.answerers.map(({ name }) => name) : ['Gemini'], state: 'asking', at: Date.now(),
          }],
        });
      }),
      secondOpinions: id => ask('secondOpinions', () => server.opinions.get(id) ?? []),
      actOnSecondOpinion: (id, action) => ask('actOnSecondOpinion', () => {
        for (const [chat, asked] of server.opinions) {
          const others = asked.filter(one => one.id !== id);
          const again = action === 'go-on' ? asked.filter(one => one.id === id) : [];
          server.setWork(chat, { opinions: [...others, ...again.map(one => ({ ...one, state: 'asking' as const }))] });
        }
      }),
      workflows: id => ask('workflows', () => server.workflows.get(id) ?? []),
      actOnWorkflow: (id, runId, action) => ask('actOnWorkflow', () => {
        const run = server.workflows.get(id)?.find(one => one.runId === runId);
        if (!run) throw new StandInApiError('This workflow is gone.', 404);
        run.status = action === 'pause' ? 'paused' : action === 'stop' ? 'stopped' : 'running';
        server.setWork(id, { workflows: server.workflows.get(id) });
      }),
      meeting: id => ask('meeting', () => {
        const meeting = server.meetings.get(id);
        if (!meeting) throw new StandInApiError('There is no such meeting.', 404);
        return meeting;
      }),
      goOnWithMeeting: (id, rounds) => ask('goOnWithMeeting', () => { server.wishes.push([id, { rounds }]); }),
      askMeeting: (id, wish) => ask('askMeeting', () => { server.wishes.push([id, wish]); }),
      notesOfMeeting: id => ask('notesOfMeeting', () => server.notes.get(id) ?? []),
      noteInMeeting: (id, content) => ask('noteInMeeting', () => {
        const notes = server.notes.get(id) ?? [];
        server.notes.set(id, [...notes, { id: `note-${notes.length + 1}`, content, at: Date.now() }]);
      }),
      teamsOfMeeting: id => ask('teamsOfMeeting', () => server.teams.get(id) ?? []),
      startTeamInMeeting: (id, team) => ask('startTeamInMeeting', () => { server.wishes.push([id, { team }]); }),
      stuckHelpers: id => ask('stuckHelpers', () => server.stuckHelpers.get(id) ?? 0),
      letHelpersGoOn: (id, which) => ask('letHelpersGoOn', () => { server.wishes.push([id, { goOn: which }]); }),
      goal: id => ask('goal', () => server.goals.get(id) ?? null),
      actOnGoal: (id, action) => ask('actOnGoal', () => {
        const goal = server.goals.get(id);
        if (!goal) throw new StandInApiError('This chat has no goal.', 404);
        server.setWork(id, { goal: { ...goal, state: action === 'pause' ? 'paused' : 'active' } });
      }),
      teams: id => ask('teams', () => server.teams.get(id) ?? []),
      actOnTeam: (teamId, { action }) => ask('actOnTeam', () => {
        for (const [chat, teams] of server.teams) {
          const team = teams.find(one => one.teamId === teamId);
          if (!team) continue;
          team.status = action === 'pause' ? 'paused' : action === 'stop' ? 'stopped' : 'working';
          server.setWork(chat, { teams });
        }
      }),
      answerers: () => ask('answerers', () => server.answerers),
      stream: (request, handlers) => this.stream(request(), handlers),
    };
  }

  private async travel<Value>(route: Route, work: () => Value): Promise<Value> {
    this.calls[route] = this.count(route) + 1;
    await this.leg();
    if (this.offline) throw new TypeError('Failed to fetch');
    const refusal = this.refusals.get(route)?.shift();
    if (refusal) throw refusal;
    const answer = work();
    const sent = answer === undefined ? answer : copy(answer);
    await this.leg();
    const lost = this.lostAnswers.get(route) ?? 0;
    if (lost) this.lostAnswers.set(route, lost - 1);
    if (this.offline || lost) throw new TypeError('Failed to fetch');
    return sent;
  }

  private leg(): Promise<void> {
    return new Promise(resolve => {
      if (this.held) this.held.push(resolve);
      else resolve();
    });
  }

  private stream(request: ChatPageStreamRequest, handlers: ChatPageStreamHandlers): () => void {
    this.calls.stream = this.count('stream') + 1;
    this.lastRequests.push(request);
    let open = true;
    let stop = () => undefined as void;
    const later = (work: () => void) => void Promise.resolve().then(() => { if (open) work(); });
    const lose = () => {
      open = false;
      stop();
      handlers.onLost();
    };
    if (this.offline) later(lose);
    else {
      this.handlers = handlers;
      if (this.heldWords) this.heldWords = [];
      stop = this.server.listen(request, word => {
        if (this.heldWords && word.type !== 'hello') this.heldWords.push(word);
        else later(() => handlers.onWord(word));
      }, () => later(lose));
    }
    return () => {
      open = false;
      stop();
    };
  }
}

/** The storage of one device, shared by its windows. */
export class StandInDevice {
  readonly drafts = new Map<string, ChatDraft>();
  readonly files = new Map<string, Blob>();
  readonly unsent = new Map<string, UnsentMessage>();
  readonly places = new Map<string, SavedPlace>();
  readonly opened = new Map<string, SavedOpened>();
  list: SavedList | undefined;
  /** What each page left that went away. */
  readonly left = new Map<symbol, LeftDrafts>();
  readonly writtenFiles: string[] = [];
  /** While set, the device can neither read nor write. */
  broken = false;
  /** While it is open, the device takes its time to read and write. */
  busy: Promise<void> = Promise.resolve();
  private windows = new Set<(news: DeviceNews) => void>();

  storage(): DeviceStorage {
    const page = Symbol('page');
    const listeners = new Set<(news: DeviceNews) => void>();
    const later = async <Value>(work: () => Value): Promise<Value> => {
      await this.busy;
      if (this.broken) throw new Error('The disk is full.');
      return work();
    };
    const tell = (news: DeviceNews) => {
      for (const listener of this.windows) if (!listeners.has(listener)) listener(copy(news));
    };
    const dropFiles = (files: readonly DraftFile[] = []) => {
      const needed = new Set([...this.drafts.values(), ...this.unsent.values()]
        .flatMap(item => item.files?.map(file => file.id) ?? []));
      for (const { id } of files) if (!needed.has(id)) this.files.delete(id);
    };
    const dropDraft = (chat: string, upTo = Infinity) => {
      const saved = this.drafts.get(chat);
      if (!saved || saved.updatedAt > upTo) return;
      this.drafts.delete(chat);
      dropFiles(saved.files);
    };
    const dropUnsent = (clientId: string) => {
      const files = this.unsent.get(clientId)?.files;
      this.unsent.delete(clientId);
      dropFiles(files);
    };
    return {
      readAll: () => later(() => copy({
        drafts: [...this.drafts.values()],
        unsent: [...this.unsent.values()],
        places: [...this.places.values()],
        opened: [...this.opened.values()],
      })),
      putDraft: (draft, files) => later(() => {
        const saved = this.drafts.get(draft.chat);
        if ((saved?.updatedAt ?? 0) > draft.updatedAt) return;
        for (const { id } of draft.files) {
          if (this.files.has(id) || !files.has(id)) continue;
          this.files.set(id, files.get(id)!);
          this.writtenFiles.push(id);
        }
        if (isEmptyDraft(draft)) this.drafts.delete(draft.chat);
        else this.drafts.set(draft.chat, copy(draft));
        dropFiles(saved?.files);
        tell({ draft });
      }),
      leaveDrafts: left => {
        if (left) this.left.set(page, copy(left));
        else this.left.delete(page);
      },
      takeLeftDrafts: () => [...this.left].flatMap(([from, left]) => from !== page && this.left.delete(from) ? [left] : []),
      readFile: id => later(() => this.files.get(id)),
      putUnsent: (message, from, files) => later(() => {
        this.unsent.set(message.clientId, copy(message));
        for (const { id } of message.files ?? []) {
          const blob = files?.get(id);
          if (blob && !this.files.has(id)) this.files.set(id, blob);
        }
        if (!from) return;
        dropDraft(from.chat, from.updatedAt);
        tell({ draft: { ...from, text: '', files: [] } });
      }),
      dropUnsent: clientId => later(() => {
        dropUnsent(clientId);
        tell({ sent: clientId });
      }),
      putPlace: (chat, place) => later(() => {
        if (place) this.places.set(chat, { chat, ...place });
        else this.places.delete(chat);
      }),
      putOpened: (chat, changed, isOpen) => later(() => {
        const before = this.opened.get(chat)?.parts.filter(part => !changed.includes(part)) ?? [];
        this.opened.set(chat, { chat, parts: [...before, ...(isOpen ? changed : [])] });
      }),
      forgetChats: (ids, deletedAt) => later(() => {
        for (const id of ids) {
          for (const box of [...this.drafts.keys()]) if (box === id || box.startsWith(`${id}/`)) dropDraft(box, deletedAt);
          this.places.delete(id);
          this.opened.delete(id);
          for (const message of [...this.unsent.values()]) {
            if (message.chat === id && message.createdAt < deletedAt) dropUnsent(message.clientId);
          }
        }
      }),
      readList: () => this.broken ? undefined : copy(this.list ?? null) ?? undefined,
      putList: list => {
        if (!this.broken) this.list = list && copy(list);
      },
      listen: onNews => {
        listeners.add(onNews);
        this.windows.add(onNews);
        return () => {
          listeners.delete(onNews);
          this.windows.delete(onNews);
        };
      },
    };
  }
}
