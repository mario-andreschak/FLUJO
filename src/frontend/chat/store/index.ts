import {
  stepLineOf,
  type ChatListResponse,
  type ChatDraft,
  type ChatPageStreamEvent,
  type ChatProblem,
  type ChatSetup,
  type ChatSnapshot,
  type ConversationListItem,
  type DraftFile,
  type Matter,
  type MatterAnswer,
  type MessagePage,
  type SendMessage,
} from '@/shared/types/chatPage';
import type { ExecutionEvent } from '@/shared/types/execution/events';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type {
  ChatPageApi,
  ChatPageStream,
} from '../api';
import {
  createDraftChannel,
  createIndexedDbDraftDatabase,
  type DraftChannel,
  type DraftDatabase,
} from './drafts';

export interface ReadingPlace {
  messageId: string;
  offset: number;
}

export interface ChatView extends ChatSnapshot {
  reading?: ReadingPlace;
  opened: Set<string>;
  folded: Set<string>;
  lastUsed: number;
}

export interface ChatStoreMetrics {
  listComparisons: number;
  listPublishes: number;
  statePublishes: number;
}

export interface ChatStoreState {
  rows: ReadonlyMap<string, ConversationListItem>;
  rowOrder: readonly string[];
  listVersion: number;
  listGroups: ChatListResponse['groups'];
  nextListCursor?: string;
  listTotal: number;
  chats: ReadonlyMap<string, ChatView>;
  openedChatId?: string;
  matters: ReadonlyMap<string, Matter>;
  matterVersion: number;
  drafts: ReadonlyMap<string, ChatDraft>;
  problems: ReadonlyMap<string, ChatProblem>;
  draftProblems: ReadonlyMap<string, ChatProblem>;
  connected: boolean;
  metrics: ChatStoreMetrics;
}

export type ChatStoreListener = () => void;

export interface ChatStoreOptions {
  api: ChatPageApi;
  drafts?: DraftDatabase;
  draftChannel?: DraftChannel;
  writerId?: string;
  now?: () => number;
  id?: () => string;
  chatCacheSize?: number;
  listPageSize?: number;
  schedule?: (callback: () => void, delay: number) => () => void;
}

export interface ChatStore {
  get(): ChatStoreState;
  set(update: ChatStoreState | ((state: ChatStoreState) => ChatStoreState)): void;
  subscribe(listener: ChatStoreListener): () => void;
  subscribeSelector<Value>(
    selector: (state: ChatStoreState) => Value,
    listener: (value: Value) => void,
    same?: (left: Value, right: Value) => boolean,
  ): () => void;
  start(): Promise<void>;
  openChat(chatId: string): Promise<void>;
  loadNextListPage(): Promise<void>;
  loadMessages(chatId: string, query: Parameters<ChatPageApi['messages']>[1]): Promise<MessagePage>;
  sendMessage(chatId: string, message: SendMessage): Promise<boolean>;
  patchMessage(chatId: string, clientId: string, patch: { text?: string; when?: 'now' | 'after' }): Promise<boolean>;
  deleteMessage(chatId: string, clientId: string): Promise<boolean>;
  renameChat(chatId: string, title: string): Promise<boolean>;
  deleteChat(chatId: string): Promise<boolean>;
  stopChat(chatId: string): Promise<boolean>;
  updateSetup(chatId: string, setup: ChatSetup): Promise<boolean>;
  answerMatter(matterId: string, answer: MatterAnswer): Promise<boolean>;
  setReadingPlace(chatId: string, reading: ReadingPlace): void;
  setDraft(chat: string, patch: Partial<Pick<ChatDraft, 'text' | 'files' | 'setup'>>): void;
  markDraftUntouched(chat: string): void;
  flushDrafts(): Promise<void>;
  resume(): Promise<void>;
  waitForIdle(): Promise<void>;
  destroy(): void;
}

const emptyGroups = { needsYou: 0, working: 0 };

function memorySize(): number {
  const memory = (globalThis.navigator as Navigator & { deviceMemory?: number } | undefined)?.deviceMemory;
  return typeof memory === 'number' && Number.isFinite(memory) ? memory : 4;
}

function cacheSizeForMachine(): number {
  return Math.max(10, Math.floor(memorySize() * 2.5));
}

function defaultSchedule(callback: () => void, delay: number): () => void {
  const timer = setTimeout(callback, delay);
  return () => clearTimeout(timer);
}

function statusOf(error: unknown): number | undefined {
  return error && typeof error === 'object' && 'status' in error && typeof error.status === 'number'
    ? error.status
    : undefined;
}

function detailOf(error: unknown): string | undefined {
  return error instanceof Error ? error.message : undefined;
}

function chatProblem(error: unknown): ChatProblem {
  return {
    key: 'chat.page.changeNotSaved',
    ...(detailOf(error) ? { detail: detailOf(error) } : {}),
  };
}

function rowRank(row: ConversationListItem): number {
  if (row.waitingFor !== undefined) return 0;
  if (row.status === 'running' || row.resumesAt !== undefined) return 1;
  if (row.pinned) return 2;
  return 3;
}

function compareRows(left: ConversationListItem, right: ConversationListItem): number {
  const rank = rowRank(left) - rowRank(right);
  if (rank !== 0) return rank;
  if (left.waitingFor !== undefined && right.waitingFor !== undefined) {
    const waiting = (left.waitingSince ?? left.updatedAt) - (right.waitingSince ?? right.updatedAt);
    if (waiting !== 0) return waiting;
  }
  return (right.lastUserMessageAt ?? right.updatedAt) - (left.lastUserMessageAt ?? left.updatedAt)
    || left.id.localeCompare(right.id);
}

function rowOrderChanged(left: ConversationListItem, right: ConversationListItem): boolean {
  return rowRank(left) !== rowRank(right)
    || left.updatedAt !== right.updatedAt
    || left.lastUserMessageAt !== right.lastUserMessageAt
    || left.waitingSince !== right.waitingSince;
}

function sameRow(left: ConversationListItem, right: ConversationListItem): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function messageText(message: FlujoChatMessage): string {
  return typeof message.content === 'string' ? message.content : '';
}

function userMessage(message: SendMessage, timestamp: number): FlujoChatMessage {
  return {
    id: message.clientId,
    role: 'user',
    content: message.text,
    timestamp,
  };
}

function draftFiles(files: SendMessage['files']): DraftFile[] {
  return (files ?? []).map(file => ({
    id: file.id,
    name: file.name,
    size: file.size ?? 0,
    type: file.mimeType ?? 'application/octet-stream',
    reference: file,
  }));
}

export function selectChatMessage(
  state: ChatStoreState,
  chatId: string,
  messageId: string,
): FlujoChatMessage | undefined {
  const chat = state.chats.get(chatId);
  if (chat?.open?.message.id === messageId) return chat.open.message;
  return chat?.messages.find(message => message.id === messageId);
}

export function selectChatPicture(state: ChatStoreState, chatId: string): ChatSnapshot | undefined {
  const chat = state.chats.get(chatId);
  if (!chat) return undefined;
  return {
    row: chat.row,
    setup: chat.setup,
    messages: chat.messages,
    ...(chat.before !== undefined ? { before: chat.before } : {}),
    ...(chat.after !== undefined ? { after: chat.after } : {}),
    ...(chat.open !== undefined ? { open: chat.open } : {}),
    ...(chat.run !== undefined ? { run: chat.run } : {}),
    outbox: chat.outbox,
    matters: chat.matters,
    seq: chat.seq,
    ...(chat.seen !== undefined ? { seen: chat.seen } : {}),
  };
}

export function createChatStore(options: ChatStoreOptions): ChatStore {
  const api = options.api;
  const database = options.drafts ?? createIndexedDbDraftDatabase();
  const channel = options.draftChannel ?? createDraftChannel();
  const writerId = options.writerId ?? options.id?.() ?? crypto.randomUUID();
  const now = options.now ?? Date.now;
  const cacheLimit = options.chatCacheSize ?? cacheSizeForMachine();
  const schedule = options.schedule ?? defaultSchedule;
  const listeners = new Set<ChatStoreListener>();
  const pending = new Set<Promise<unknown>>();
  const sendPromises = new Map<string, Promise<boolean>>();
  const unconfirmedSends = new Map<string, { chatId: string; message: SendMessage }>();
  const acceptedClientIds = new Set<string>();
  const optimisticMessages = new Map<string, Map<string, FlujoChatMessage>>();
  const pendingTitles = new Map<string, string>();
  const pendingDeleted = new Set<string>();
  const pendingMatterAnswers = new Set<string>();
  const draftTouched = new Set<string>();
  const dirtyDrafts = new Set<string>();
  const recoveries = new Map<string, Promise<void>>();
  let stream: ChatPageStream | undefined;
  let streamGeneration = 0;
  let destroyed = false;
  let started = false;
  let reconnectScheduled = false;
  let draftTimerCancel: (() => void) | undefined;
  let listFlushScheduled = false;
  let queuedListVersion = 0;
  const queuedRows = new Map<string, ConversationListItem>();
  const queuedRowVersions = new Map<string, number>();
  const queuedRemoved = new Set<string>();
  const queuedRemovedVersions = new Map<string, number>();
  const queuedVersions = new Set<number>();
  let useCounter = 0;

  let state: ChatStoreState = {
    rows: new Map(),
    rowOrder: [],
    listVersion: 0,
    listGroups: emptyGroups,
    listTotal: 0,
    chats: new Map(),
    matters: new Map(),
    matterVersion: 0,
    drafts: new Map(),
    problems: new Map(),
    draftProblems: new Map(),
    connected: false,
    metrics: {
      listComparisons: 0,
      listPublishes: 0,
      statePublishes: 0,
    },
  };

  const emit = (next: ChatStoreState) => {
    if (destroyed || next === state) return;
    state = {
      ...next,
      metrics: {
        ...next.metrics,
        statePublishes: next.metrics.statePublishes + 1,
      },
    };
    for (const listener of listeners) listener();
  };

  const update = (change: (current: ChatStoreState) => ChatStoreState) => emit(change(state));

  const track = <Value>(promise: Promise<Value>): Promise<Value> => {
    pending.add(promise);
    void promise.finally(() => pending.delete(promise)).catch(() => undefined);
    return promise;
  };

  const setProblem = (scope: string, problem?: ChatProblem) => {
    update(current => {
      const problems = new Map(current.problems);
      if (problem) problems.set(scope, problem);
      else problems.delete(scope);
      return { ...current, problems };
    });
  };

  const withPendingRow = (row: ConversationListItem): ConversationListItem => {
    const title = pendingTitles.get(row.id);
    return title !== undefined && title !== row.title ? { ...row, title } : row;
  };

  const updateRow = (serverRow: ConversationListItem) => {
    if (pendingDeleted.has(serverRow.id)) return;
    const row = withPendingRow(serverRow);
    update(current => {
      const previous = current.rows.get(row.id);
      const rows = new Map(current.rows);
      rows.set(row.id, row);
      let rowOrder = [...current.rowOrder];
      if (!previous) {
        rowOrder.push(row.id);
        rowOrder.sort((left, right) => compareRows(rows.get(left)!, rows.get(right)!));
      } else if (rowOrderChanged(previous, row)) {
        rowOrder = rowOrder.filter(id => id !== row.id);
        rowOrder.push(row.id);
        rowOrder.sort((left, right) => compareRows(rows.get(left)!, rows.get(right)!));
      }
      const chat = current.chats.get(row.id);
      let chats = current.chats;
      if (chat) {
        const changedChats = new Map(current.chats);
        changedChats.set(row.id, { ...chat, row });
        chats = changedChats;
      }
      return { ...current, rows, rowOrder, chats };
    });
  };

  const materializeSnapshot = (snapshot: ChatSnapshot): ChatSnapshot => {
    const row = withPendingRow(snapshot.row);
    const matters = snapshot.matters.filter(matter => !pendingMatterAnswers.has(matter.id));
    const overlays = optimisticMessages.get(snapshot.row.id);
    if (!overlays?.size) {
      return row === snapshot.row && matters.length === snapshot.matters.length
        ? snapshot
        : { ...snapshot, row, matters };
    }
    const ids = new Set(snapshot.messages.map(message => message.id));
    return {
      ...snapshot,
      row,
      matters,
      messages: [
        ...snapshot.messages,
        ...[...overlays.values()].filter(message => !ids.has(message.id)),
      ],
    };
  };

  const trimChats = (chats: Map<string, ChatView>, openedChatId: string | undefined): Map<string, ChatView> => {
    if (chats.size <= cacheLimit) return chats;
    const removable = [...chats.values()]
      .filter(chat => chat.row.id !== openedChatId)
      .sort((left, right) => left.lastUsed - right.lastUsed);
    const next = new Map(chats);
    while (next.size > cacheLimit && removable.length) next.delete(removable.shift()!.row.id);
    return next;
  };

  const installSnapshot = (snapshotInput: ChatSnapshot) => {
    if (pendingDeleted.has(snapshotInput.row.id)) return;
    const snapshot = materializeSnapshot(snapshotInput);
    update(current => {
      const previous = current.chats.get(snapshot.row.id);
      if (previous && previous.seq > snapshot.seq) return current;
      const chats = new Map(current.chats);
      chats.set(snapshot.row.id, {
        ...snapshot,
        reading: previous?.reading,
        opened: previous?.opened ?? new Set(),
        folded: previous?.folded ?? new Set(),
        lastUsed: previous?.lastUsed ?? ++useCounter,
      });
      const rows = new Map(current.rows);
      rows.set(snapshot.row.id, snapshot.row);
      const rowOrder = current.rowOrder.includes(snapshot.row.id)
        ? current.rowOrder
        : [...current.rowOrder, snapshot.row.id].sort((left, right) => compareRows(rows.get(left)!, rows.get(right)!));
      return {
        ...current,
        rows,
        rowOrder,
        chats: trimChats(chats, current.openedChatId),
      };
    });
  };

  const removeChat = (chatId: string, problem?: ChatProblem) => {
    optimisticMessages.delete(chatId);
    update(current => {
      const rows = new Map(current.rows);
      rows.delete(chatId);
      const chats = new Map(current.chats);
      chats.delete(chatId);
      const matters = new Map(current.matters);
      for (const [id, matter] of matters) if (matter.chat === chatId) matters.delete(id);
      const problems = new Map(current.problems);
      if (problem) problems.set(chatId, problem);
      return {
        ...current,
        rows,
        rowOrder: current.rowOrder.filter(id => id !== chatId),
        chats,
        matters,
        problems,
        openedChatId: current.openedChatId === chatId ? undefined : current.openedChatId,
      };
    });
  };

  const recoverChat = (chatId: string): Promise<void> => {
    const existing = recoveries.get(chatId);
    if (existing) return existing;
    const recovery = track(api.openChat(chatId, { limit: 60 })
      .then(snapshot => {
        installSnapshot(snapshot);
        setProblem(chatId);
      })
      .catch(error => {
        if (statusOf(error) === 404) {
          removeChat(chatId, {
            key: 'chat.page.deleted',
            ...(detailOf(error) ? { detail: detailOf(error) } : {}),
          });
          return;
        }
        setProblem(chatId, {
          key: 'chat.page.catchingUp',
          ...(detailOf(error) ? { detail: detailOf(error) } : {}),
        });
      })
      .finally(() => recoveries.delete(chatId)));
    recoveries.set(chatId, recovery);
    return recovery;
  };

  const applyExecutionEvent = (event: ExecutionEvent) => {
    const chat = state.chats.get(event.conversationId);
    if (!chat) return;
    if (event.seq <= chat.seq) return;
    if (event.seq !== chat.seq + 1) {
      void recoverChat(event.conversationId);
      return;
    }

    let next: ChatView = chat;
    switch (event.type) {
      case 'model:delta': {
        const existing = chat.open?.message.id === event.messageId
          ? chat.open.message
          : chat.messages.find(message => message.id === event.messageId);
        const message: FlujoChatMessage = existing
          ? {
              ...existing,
              content: `${messageText(existing)}${event.delta ?? ''}`,
              ...(event.mediaPart
                ? {
                    media: [
                      ...(existing.media ?? []),
                      ...(existing.media ?? []).some(part => part.url === event.mediaPart?.url
                        && part.resourceUri === event.mediaPart?.resourceUri) ? [] : [event.mediaPart],
                    ],
                  }
                : {}),
            }
          : {
              id: event.messageId,
              role: 'assistant',
              content: event.delta ?? '',
              timestamp: event.timestamp,
              processNodeId: event.node?.nodeId,
              ...(event.mediaPart ? { media: [event.mediaPart] } : {}),
            };
        next = {
          ...chat,
          open: { message },
          seq: event.seq,
        };
        break;
      }
      case 'message': {
        const index = chat.messages.findIndex(message => message.id === event.message.id);
        const messages = [...chat.messages];
        if (index >= 0) messages[index] = event.message;
        else messages.push(event.message);
        const overlay = optimisticMessages.get(event.conversationId);
        overlay?.delete(event.message.id);
        if (overlay?.size === 0) optimisticMessages.delete(event.conversationId);
        unconfirmedSends.delete(`${event.conversationId}:${event.message.id}`);
        acceptedClientIds.add(`${event.conversationId}:${event.message.id}`);
        next = {
          ...chat,
          messages,
          ...(chat.open?.message.id === event.message.id ? { open: undefined } : {}),
          seq: event.seq,
        };
        break;
      }
      case 'message:removed':
        next = {
          ...chat,
          messages: chat.messages.filter(message => message.id !== event.messageId),
          ...(chat.open?.message.id === event.messageId ? { open: undefined } : {}),
          seq: event.seq,
        };
        break;
      case 'model:end':
        next = {
          ...chat,
          ...(event.messageId && event.discard && chat.open?.message.id === event.messageId ? { open: undefined } : {}),
          seq: event.seq,
        };
        break;
      case 'run:start':
        next = {
          ...chat,
          row: { ...chat.row, status: 'running' },
          run: {
            id: `run-${event.seq}`,
            startedAt: event.timestamp,
            steps: [],
          },
          seq: event.seq,
        };
        break;
      case 'run:done':
        next = {
          ...chat,
          row: { ...chat.row, status: event.status },
          seq: event.seq,
        };
        break;
      case 'tool:call': {
        const step = stepLineOf({
          id: event.toolCallId,
          name: event.name,
          arguments: event.args,
          startedAt: event.timestamp,
          state: 'working',
          toolCallId: event.toolCallId,
        });
        const run = chat.run ?? { id: `run-${event.seq}`, startedAt: event.timestamp, steps: [] };
        const present = run.steps.findIndex(item => item.id === step.id);
        const steps = [...run.steps];
        if (present >= 0) steps[present] = step;
        else steps.push(step);
        next = { ...chat, run: { ...run, steps }, seq: event.seq };
        break;
      }
      case 'tool:progress':
        next = {
          ...chat,
          run: chat.run ? {
            ...chat.run,
            steps: chat.run.steps.map(step => step.id === event.toolCallId
              ? { ...step, state: 'working' }
              : step),
          } : chat.run,
          seq: event.seq,
        };
        break;
      case 'tool:result': {
        const existing = chat.run?.steps.find(step => step.id === event.toolCallId);
        const finished = existing
          ? { ...existing, endedAt: event.timestamp, state: event.isError ? 'failed' as const : 'done' as const }
          : stepLineOf({
              id: event.toolCallId,
              name: event.name,
              startedAt: event.timestamp,
              endedAt: event.timestamp,
              state: event.isError ? 'failed' : 'done',
              toolCallId: event.toolCallId,
            });
        const run = chat.run ?? { id: `run-${event.seq}`, startedAt: event.timestamp, steps: [] };
        const steps = run.steps.some(step => step.id === event.toolCallId)
          ? run.steps.map(step => step.id === event.toolCallId ? finished : step)
          : [...run.steps, finished];
        next = { ...chat, run: { ...run, steps }, seq: event.seq };
        break;
      }
      case 'recovery:retry':
        next = {
          ...chat,
          row: { ...chat.row, status: 'running', resumesAt: event.retryAt },
          run: chat.run ? { ...chat.run, retryAt: event.retryAt } : chat.run,
          seq: event.seq,
        };
        break;
      default:
        next = { ...chat, seq: event.seq };
        break;
    }

    update(current => {
      if (current.chats.get(event.conversationId) !== chat) return current;
      const chats = new Map(current.chats);
      chats.set(event.conversationId, next);
      const rows = next.row === chat.row ? current.rows : new Map(current.rows).set(next.row.id, next.row);
      return { ...current, chats, rows };
    });
  };

  const flushListEvents = () => {
    listFlushScheduled = false;
    if (destroyed || (!queuedRows.size && !queuedRemoved.size && queuedListVersion <= state.listVersion)) return;
    const incoming = [...queuedRows.values()];
    const removed = new Set(queuedRemoved);
    const version = queuedListVersion;
    let expectedVersion = state.listVersion + 1;
    let gap = false;
    while (expectedVersion <= version) {
      if (!queuedVersions.has(expectedVersion)) {
        gap = true;
        break;
      }
      expectedVersion++;
    }
    queuedRows.clear();
    queuedRowVersions.clear();
    queuedRemoved.clear();
    queuedRemovedVersions.clear();
    queuedVersions.clear();
    queuedListVersion = 0;

    update(current => {
      const rows = new Map(current.rows);
      const chats = new Map(current.chats);
      let rowOrder = [...current.rowOrder];
      let comparisons = 0;
      let changed = false;

      for (const id of removed) {
        if (!rows.delete(id)) continue;
        chats.delete(id);
        rowOrder = rowOrder.filter(rowId => rowId !== id);
        changed = true;
      }

      for (const serverRow of incoming) {
        if (pendingDeleted.has(serverRow.id)) continue;
        const row = withPendingRow(serverRow);
        const previous = rows.get(row.id);
        comparisons++;
        if (previous && sameRow(previous, row)) continue;
        rows.set(row.id, row);
        const chat = chats.get(row.id);
        if (chat) chats.set(row.id, { ...chat, row });
        if (!previous || rowOrderChanged(previous, row)) {
          rowOrder = rowOrder.filter(id => id !== row.id);
          let low = 0;
          let high = rowOrder.length;
          while (low < high) {
            const middle = (low + high) >>> 1;
            comparisons++;
            if (compareRows(row, rows.get(rowOrder[middle])!) < 0) high = middle;
            else low = middle + 1;
          }
          rowOrder.splice(low, 0, row.id);
        }
        changed = true;
      }

      if (!changed && version <= current.listVersion) return current;
      return {
        ...current,
        rows,
        rowOrder,
        chats,
        listVersion: Math.max(current.listVersion, version),
        metrics: {
          ...current.metrics,
          listComparisons: current.metrics.listComparisons + comparisons,
          listPublishes: current.metrics.listPublishes + 1,
        },
      };
    });

    if (gap) {
      track(loadList().catch(error => {
        setProblem('list', {
          key: 'chat.page.catchingUp',
          ...(detailOf(error) ? { detail: detailOf(error) } : {}),
        });
      }));
    }
  };

  const queueListEvent = (event: Extract<ChatPageStreamEvent, { type: 'list' }>) => {
    const version = event.data.version;
    if (version <= state.listVersion) return;
    queuedListVersion = Math.max(queuedListVersion, version);
    queuedVersions.add(version);
    for (const row of event.data.rows) {
      const presentVersion = Math.max(
        queuedRowVersions.get(row.id) ?? Number.NEGATIVE_INFINITY,
        queuedRemovedVersions.get(row.id) ?? Number.NEGATIVE_INFINITY,
      );
      if (presentVersion > version) continue;
      queuedRemoved.delete(row.id);
      queuedRemovedVersions.delete(row.id);
      queuedRows.set(row.id, row);
      queuedRowVersions.set(row.id, version);
    }
    for (const id of event.data.removed) {
      const presentVersion = Math.max(
        queuedRowVersions.get(id) ?? Number.NEGATIVE_INFINITY,
        queuedRemovedVersions.get(id) ?? Number.NEGATIVE_INFINITY,
      );
      if (presentVersion > version) continue;
      queuedRows.delete(id);
      queuedRowVersions.delete(id);
      queuedRemoved.add(id);
      queuedRemovedVersions.set(id, version);
    }
    if (listFlushScheduled) return;
    listFlushScheduled = true;
    queueMicrotask(flushListEvents);
  };

  const loadList = async () => {
    const response = await api.list({
      ...(options.listPageSize !== undefined ? { limit: options.listPageSize } : {}),
    });
    let comparisons = 0;
    const rows = new Map<string, ConversationListItem>();
    for (const serverRow of response.rows) {
      if (!pendingDeleted.has(serverRow.id)) rows.set(serverRow.id, withPendingRow(serverRow));
    }
    const rowOrder = [...rows.keys()].sort((left, right) => {
      comparisons++;
      return compareRows(rows.get(left)!, rows.get(right)!);
    });
    update(current => {
      const chats = new Map(current.chats);
      for (const row of rows.values()) {
        const chat = chats.get(row.id);
        if (chat) chats.set(row.id, { ...chat, row });
      }
      return {
        ...current,
        rows,
        rowOrder,
        chats,
        listVersion: response.version,
        listGroups: response.groups,
        nextListCursor: response.nextCursor,
        listTotal: response.total,
        metrics: {
          ...current.metrics,
          listComparisons: current.metrics.listComparisons + comparisons,
          listPublishes: current.metrics.listPublishes + 1,
        },
      };
    });
  };

  const applyMatters = (opened: Matter[], closed: string[], version: number) => {
    update(current => {
      const matters = new Map(current.matters);
      for (const id of closed) matters.delete(id);
      for (const matter of opened) {
        if (!pendingMatterAnswers.has(matter.id)) matters.set(matter.id, matter);
      }
      const chats = new Map(current.chats);
      const affected = new Set([...opened.map(matter => matter.chat)]);
      for (const chat of current.chats.values()) {
        if (chat.matters.some(matter => closed.includes(matter.id))) affected.add(chat.row.id);
      }
      for (const chatId of affected) {
        const chat = chats.get(chatId);
        if (!chat) continue;
        chats.set(chatId, {
          ...chat,
          matters: [...matters.values()].filter(matter => matter.chat === chatId),
        });
      }
      return {
        ...current,
        matters,
        chats,
        matterVersion: Math.max(current.matterVersion, version),
      };
    });
  };

  const applyStreamEvent = (event: ChatPageStreamEvent) => {
    switch (event.type) {
      case 'list':
        queueListEvent(event);
        break;
      case 'list-reset':
        track(loadList().catch(error => {
          setProblem('list', {
            key: 'chat.page.catchingUp',
            ...(detailOf(error) ? { detail: detailOf(error) } : {}),
          });
        }));
        break;
      case 'matters':
        applyMatters(event.data.opened, event.data.closed, event.data.version);
        break;
      case 'chat':
        applyExecutionEvent(event.data);
        break;
      case 'chat-reset':
        if (state.openedChatId) void recoverChat(state.openedChatId);
        break;
      case 'outbox':
        update(current => {
          const chat = current.chats.get(event.data.chat);
          if (!chat) return current;
          const failed = event.data.entries.filter(entry => entry.state === 'failed');
          if (failed.length) {
            const overlays = optimisticMessages.get(event.data.chat);
            for (const entry of failed) {
              overlays?.delete(entry.clientId);
              unconfirmedSends.delete(`${event.data.chat}:${entry.clientId}`);
            }
          }
          const chats = new Map(current.chats);
          chats.set(event.data.chat, { ...chat, outbox: event.data.entries });
          return { ...current, chats };
        });
        break;
      case 'ping':
        break;
    }
  };

  const connectStream = () => {
    if (destroyed || !started) return;
    streamGeneration++;
    const generation = streamGeneration;
    stream?.close();
    stream = api.stream({
      list: state.listVersion,
      ...(state.openedChatId ? {
        chat: state.openedChatId,
        from: state.chats.get(state.openedChatId)?.seq ?? 0,
      } : {}),
    }, {
      onOpen: () => {
        if (generation !== streamGeneration || destroyed) return;
        update(current => current.connected ? current : { ...current, connected: true });
      },
      onEvent: event => {
        if (generation === streamGeneration && !destroyed) applyStreamEvent(event);
      },
      onDisconnect: () => {
        if (generation !== streamGeneration || destroyed) return;
        update(current => current.connected ? { ...current, connected: false } : current);
        if (reconnectScheduled) return;
        reconnectScheduled = true;
        queueMicrotask(() => {
          reconnectScheduled = false;
          if (generation === streamGeneration && !destroyed) connectStream();
        });
      },
    });
  };

  const saveDirtyDrafts = async () => {
    draftTimerCancel?.();
    draftTimerCancel = undefined;
    const chats = [...dirtyDrafts];
    await Promise.all(chats.map(async chatId => {
      const draft = state.drafts.get(chatId);
      if (!draft) return;
      try {
        await database.put(draft);
        if (state.drafts.get(chatId)?.updatedAt === draft.updatedAt) dirtyDrafts.delete(chatId);
        update(current => {
          if (!current.draftProblems.has(chatId)) return current;
          const draftProblems = new Map(current.draftProblems);
          draftProblems.delete(chatId);
          return { ...current, draftProblems };
        });
        channel.post(draft);
      } catch (error) {
        update(current => {
          const draftProblems = new Map(current.draftProblems);
          draftProblems.set(chatId, {
            key: 'chat.draft.notSaved',
            ...(detailOf(error) ? { detail: detailOf(error) } : {}),
          });
          return { ...current, draftProblems };
        });
      }
    }));
  };

  const scheduleDraftSave = () => {
    draftTimerCancel?.();
    draftTimerCancel = schedule(() => {
      draftTimerCancel = undefined;
      track(saveDirtyDrafts());
    }, 300);
  };

  const retryUnconfirmedSends = async () => {
    for (const { chatId, message } of [...unconfirmedSends.values()]) {
      if (acceptedClientIds.has(`${chatId}:${message.clientId}`)) continue;
      await store.sendMessage(chatId, message);
    }
  };

  const channelUnsubscribe = channel.subscribe(draft => {
    if (destroyed || draft.writerId === writerId || draftTouched.has(draft.chat)) return;
    const current = state.drafts.get(draft.chat);
    if (current && current.updatedAt >= draft.updatedAt) return;
    update(value => {
      const drafts = new Map(value.drafts);
      drafts.set(draft.chat, draft);
      return { ...value, drafts };
    });
  });

  const onPageHide = () => {
    void saveDirtyDrafts();
  };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onPageHide);
  if (typeof window !== 'undefined') window.addEventListener('pagehide', onPageHide);

  const store: ChatStore = {
    get: () => state,
    set: change => emit(typeof change === 'function' ? change(state) : change),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    subscribeSelector(selector, listener, same = Object.is) {
      let value = selector(state);
      return store.subscribe(() => {
        const next = selector(state);
        if (same(value, next)) return;
        value = next;
        listener(next);
      });
    },
    async start() {
      if (started) return;
      started = true;
      const list = track(loadList().catch(error => {
        setProblem('list', {
          key: 'chat.page.listNotLoaded',
          ...(detailOf(error) ? { detail: detailOf(error) } : {}),
        });
      }));
      const matters = track(api.needsYou()
        .then(result => applyMatters(result.matters, [], result.version))
        .catch(error => {
          setProblem('matters', {
            key: 'chat.page.mattersNotLoaded',
            ...(detailOf(error) ? { detail: detailOf(error) } : {}),
          });
        }));
      void database.readAll()
        .then(saved => {
          update(current => {
            const drafts = new Map(current.drafts);
            for (const draft of saved) {
              const present = drafts.get(draft.chat);
              if (!present || present.updatedAt < draft.updatedAt) drafts.set(draft.chat, draft);
            }
            return { ...current, drafts };
          });
        })
        .catch(() => undefined);
      await Promise.all([list, matters]);
      connectStream();
    },
    async openChat(chatId) {
      const cached = state.chats.get(chatId);
      update(current => {
        const chats = new Map(current.chats);
        const chat = chats.get(chatId);
        if (chat) chats.set(chatId, { ...chat, lastUsed: ++useCounter });
        return {
          ...current,
          chats,
          openedChatId: chatId,
        };
      });
      connectStream();
      if (cached) return;
      await recoverChat(chatId);
      if (state.openedChatId === chatId) connectStream();
    },
    async loadNextListPage() {
      if (!state.nextListCursor) return;
      const response = await track(api.list({
        cursor: state.nextListCursor,
        ...(options.listPageSize !== undefined ? { limit: options.listPageSize } : {}),
      }));
      queuedListVersion = Math.max(queuedListVersion, response.version);
      for (const row of response.rows) queuedRows.set(row.id, row);
      flushListEvents();
      update(current => ({
        ...current,
        listGroups: response.groups,
        nextListCursor: response.nextCursor,
        listTotal: response.total,
      }));
    },
    async loadMessages(chatId, query) {
      const page = await track(api.messages(chatId, query));
      update(current => {
        const chat = current.chats.get(chatId);
        if (!chat) return current;
        const byId = new Map(chat.messages.map(message => [message.id, message]));
        for (const message of page.messages) byId.set(message.id, message);
        const messages = [...byId.values()].sort((left, right) => left.timestamp - right.timestamp);
        const chats = new Map(current.chats);
        chats.set(chatId, {
          ...chat,
          messages,
          before: page.before,
          after: page.after,
        });
        return { ...current, chats };
      });
      return page;
    },
    sendMessage(chatId, message) {
      const key = `${chatId}:${message.clientId}`;
      if (acceptedClientIds.has(key)) return Promise.resolve(true);
      const inFlight = sendPromises.get(key);
      if (inFlight) return inFlight;
      const chat = state.chats.get(chatId);
      if (!chat) return Promise.resolve(false);
      const optimistic = userMessage(message, now());
      const overlays = optimisticMessages.get(chatId) ?? new Map<string, FlujoChatMessage>();
      overlays.set(message.clientId, optimistic);
      optimisticMessages.set(chatId, overlays);
      unconfirmedSends.set(key, { chatId, message });
      if (!chat.messages.some(item => item.id === message.clientId)) {
        update(current => {
          const currentChat = current.chats.get(chatId);
          if (!currentChat || currentChat.messages.some(item => item.id === message.clientId)) return current;
          const chats = new Map(current.chats);
          chats.set(chatId, {
            ...currentChat,
            messages: [...currentChat.messages, optimistic],
          });
          return { ...current, chats };
        });
      }

      const request = track(api.sendMessage(chatId, message)
        .then(result => {
          acceptedClientIds.add(key);
          unconfirmedSends.delete(key);
          updateRow(result.row);
          update(current => {
            const currentChat = current.chats.get(chatId);
            if (!currentChat) return current;
            const chats = new Map(current.chats);
            const outbox = [
              ...currentChat.outbox.filter(entry => entry.clientId !== result.entry.clientId),
              result.entry,
            ];
            chats.set(chatId, { ...currentChat, outbox });
            return { ...current, chats };
          });
          setProblem(chatId);
          return true;
        })
        .catch(error => {
          if (statusOf(error) === undefined) {
            setProblem(chatId, {
              key: 'chat.page.waitingToSend',
              ...(detailOf(error) ? { detail: detailOf(error) } : {}),
            });
            return false;
          }
          unconfirmedSends.delete(key);
          optimisticMessages.get(chatId)?.delete(message.clientId);
          update(current => {
            const currentChat = current.chats.get(chatId);
            const chats = new Map(current.chats);
            if (currentChat) {
              chats.set(chatId, {
                ...currentChat,
                messages: currentChat.messages.filter(item => item.id !== message.clientId),
              });
            }
            return { ...current, chats };
          });
          store.setDraft(chatId, {
            text: message.text,
            files: draftFiles(message.files),
            ...(message.setup ? { setup: message.setup } : {}),
          });
          setProblem(chatId, chatProblem(error));
          return false;
        })
        .finally(() => sendPromises.delete(key)));
      sendPromises.set(key, request);
      return request;
    },
    async patchMessage(chatId, clientId, patch) {
      const chat = state.chats.get(chatId);
      const previous = chat?.outbox.find(entry => entry.clientId === clientId);
      if (!chat || !previous) return false;
      update(current => {
        const currentChat = current.chats.get(chatId);
        if (!currentChat) return current;
        const chats = new Map(current.chats);
        chats.set(chatId, {
          ...currentChat,
          outbox: currentChat.outbox.map(entry => entry.clientId === clientId ? { ...entry, ...patch } : entry),
        });
        return { ...current, chats };
      });
      try {
        const result = await track(api.patchMessage(chatId, clientId, patch));
        updateRow(result.row);
        update(current => {
          const currentChat = current.chats.get(chatId);
          if (!currentChat) return current;
          const chats = new Map(current.chats);
          chats.set(chatId, {
            ...currentChat,
            outbox: currentChat.outbox.map(entry => entry.clientId === clientId ? result.entry : entry),
          });
          return { ...current, chats };
        });
        setProblem(chatId);
        return true;
      } catch (error) {
        update(current => {
          const currentChat = current.chats.get(chatId);
          if (!currentChat) return current;
          const chats = new Map(current.chats);
          chats.set(chatId, {
            ...currentChat,
            outbox: currentChat.outbox.map(entry => entry.clientId === clientId ? previous : entry),
          });
          return { ...current, chats };
        });
        setProblem(chatId, chatProblem(error));
        return false;
      }
    },
    async deleteMessage(chatId, clientId) {
      const chat = state.chats.get(chatId);
      const previous = chat?.outbox ?? [];
      if (!chat) return false;
      update(current => {
        const currentChat = current.chats.get(chatId);
        if (!currentChat) return current;
        const chats = new Map(current.chats);
        chats.set(chatId, {
          ...currentChat,
          outbox: currentChat.outbox.filter(entry => entry.clientId !== clientId),
        });
        return { ...current, chats };
      });
      try {
        const result = await track(api.deleteMessage(chatId, clientId));
        updateRow(result.row);
        update(current => {
          const currentChat = current.chats.get(chatId);
          if (!currentChat) return current;
          const chats = new Map(current.chats);
          chats.set(chatId, { ...currentChat, outbox: result.entries });
          return { ...current, chats };
        });
        setProblem(chatId);
        return true;
      } catch (error) {
        update(current => {
          const currentChat = current.chats.get(chatId);
          if (!currentChat) return current;
          const chats = new Map(current.chats);
          chats.set(chatId, { ...currentChat, outbox: previous });
          return { ...current, chats };
        });
        setProblem(chatId, chatProblem(error));
        return false;
      }
    },
    async renameChat(chatId, title) {
      const previous = state.rows.get(chatId);
      if (!previous) return false;
      pendingTitles.set(chatId, title);
      updateRow({ ...previous, title });
      try {
        const saved = await track(api.renameChat(chatId, title));
        if (pendingTitles.get(chatId) === title) pendingTitles.delete(chatId);
        updateRow(saved);
        setProblem(chatId);
        return true;
      } catch (error) {
        if (pendingTitles.get(chatId) === title) {
          pendingTitles.delete(chatId);
          updateRow(previous);
        }
        setProblem(chatId, chatProblem(error));
        return false;
      }
    },
    async deleteChat(chatId) {
      const previousRow = state.rows.get(chatId);
      const previousChat = state.chats.get(chatId);
      const previousMatters = [...state.matters.values()].filter(matter => matter.chat === chatId);
      if (!previousRow) return false;
      pendingDeleted.add(chatId);
      removeChat(chatId);
      try {
        await track(api.deleteChat(chatId));
        pendingDeleted.delete(chatId);
        setProblem(chatId);
        return true;
      } catch (error) {
        pendingDeleted.delete(chatId);
        update(current => {
          const rows = new Map(current.rows);
          rows.set(chatId, previousRow);
          const chats = new Map(current.chats);
          if (previousChat) chats.set(chatId, previousChat);
          const matters = new Map(current.matters);
          for (const matter of previousMatters) matters.set(matter.id, matter);
          const rowOrder = [...current.rowOrder, chatId]
            .filter((id, index, all) => all.indexOf(id) === index)
            .sort((left, right) => compareRows(rows.get(left)!, rows.get(right)!));
          return { ...current, rows, chats, matters, rowOrder };
        });
        setProblem(chatId, chatProblem(error));
        return false;
      }
    },
    async stopChat(chatId) {
      const previous = state.rows.get(chatId);
      if (!previous) return false;
      updateRow({ ...previous, status: 'completed' });
      try {
        const result = await track(api.stopChat(chatId));
        updateRow(result.row);
        setProblem(chatId);
        return true;
      } catch (error) {
        updateRow(previous);
        setProblem(chatId, chatProblem(error));
        return false;
      }
    },
    async updateSetup(chatId, setup) {
      const previous = state.chats.get(chatId);
      if (!previous) return false;
      update(current => {
        const chats = new Map(current.chats);
        chats.set(chatId, { ...previous, setup });
        return { ...current, chats };
      });
      try {
        const result = await track(api.updateSetup(chatId, setup));
        updateRow(result.row);
        update(current => {
          const chat = current.chats.get(chatId);
          if (!chat) return current;
          const chats = new Map(current.chats);
          chats.set(chatId, { ...chat, setup: result.setup });
          return { ...current, chats };
        });
        setProblem(chatId);
        return true;
      } catch (error) {
        update(current => {
          const chat = current.chats.get(chatId);
          if (!chat || chat.setup !== setup) return current;
          const chats = new Map(current.chats);
          chats.set(chatId, { ...chat, setup: previous.setup });
          return { ...current, chats };
        });
        setProblem(chatId, chatProblem(error));
        return false;
      }
    },
    async answerMatter(matterId, answer) {
      const matter = state.matters.get(matterId);
      if (!matter) return false;
      pendingMatterAnswers.add(matterId);
      applyMatters([], [matterId], state.matterVersion);
      try {
        await track(api.answerMatter(matterId, answer));
        pendingMatterAnswers.delete(matterId);
        setProblem(matter.chat);
        return true;
      } catch (error) {
        pendingMatterAnswers.delete(matterId);
        applyMatters([matter], [], state.matterVersion);
        setProblem(matter.chat, chatProblem(error));
        return false;
      }
    },
    setReadingPlace(chatId, reading) {
      update(current => {
        const chat = current.chats.get(chatId);
        if (!chat) return current;
        const chats = new Map(current.chats);
        chats.set(chatId, { ...chat, reading });
        return { ...current, chats };
      });
    },
    setDraft(chat, patch) {
      const current = state.drafts.get(chat);
      const updatedAt = Math.max(now(), (current?.updatedAt ?? Number.NEGATIVE_INFINITY) + 1);
      const draft: ChatDraft = {
        chat,
        text: patch.text ?? current?.text ?? '',
        files: patch.files ?? current?.files ?? [],
        ...(patch.setup !== undefined
          ? { setup: patch.setup }
          : current?.setup !== undefined
            ? { setup: current.setup }
            : {}),
        updatedAt,
        writerId,
      };
      draftTouched.add(chat);
      dirtyDrafts.add(chat);
      update(value => {
        const drafts = new Map(value.drafts);
        drafts.set(chat, draft);
        return { ...value, drafts };
      });
      scheduleDraftSave();
    },
    markDraftUntouched(chat) {
      draftTouched.delete(chat);
    },
    flushDrafts: () => track(saveDirtyDrafts()),
    async resume() {
      connectStream();
      await Promise.resolve();
      await retryUnconfirmedSends();
      await store.waitForIdle();
    },
    async waitForIdle() {
      do {
        if (listFlushScheduled) await Promise.resolve();
        if (pending.size) await Promise.allSettled([...pending]);
        await Promise.resolve();
      } while (pending.size || listFlushScheduled);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      streamGeneration++;
      stream?.close();
      draftTimerCancel?.();
      channelUnsubscribe();
      channel.close();
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onPageHide);
      if (typeof window !== 'undefined') window.removeEventListener('pagehide', onPageHide);
      listeners.clear();
    },
  };

  return store;
}

export { createDraftChannel, createIndexedDbDraftDatabase };
export { useChatStore } from './useChatStore';
export type { DraftChannel, DraftDatabase };
