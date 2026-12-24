import type { ChatPageApi, ChatPageStream, ChatPageStreamHandlers, ChatPageStreamRequest } from '@/frontend/chat/api';
import type { DraftChannel, DraftDatabase } from '@/frontend/chat/store/drafts';
import {
  stepLineOf,
  type ChatListResponse,
  ChatPageStreamEvent,
  ChatSetup,
  ChatSnapshot,
  ConversationListItem,
  Matter,
  MessagePage,
  OutboxEntry,
  SendMessage,
} from '@/shared/types/chatPage';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ExecutionEvent, ModelDeltaEvent } from '@/shared/types/execution/events';

const clone = <Value>(value: Value): Value => structuredClone(value);

const userMessage = (id: string, text: string, timestamp: number): FlujoChatMessage => ({
  id,
  role: 'user',
  content: text,
  timestamp,
});

const assistantMessage = (id: string, text: string, timestamp: number): FlujoChatMessage => ({
  id,
  role: 'assistant',
  content: text,
  timestamp,
});

interface ServerChat {
  snapshot: ChatSnapshot;
  accepted: Map<string, { entry: OutboxEntry; row: ConversationListItem }>;
}

type Operation =
  | 'list'
  | 'open'
  | 'messages'
  | 'send'
  | 'patch-message'
  | 'delete-message'
  | 'stop'
  | 'setup'
  | 'matters'
  | 'answer'
  | 'rename'
  | 'delete';

interface PendingAnswer {
  operation: Operation;
  resolve: () => void;
}

interface Subscriber {
  request: ChatPageStreamRequest;
  handlers: ChatPageStreamHandlers;
  closed: boolean;
}

export class StandInApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'StandInApiError';
  }
}

export class StandInDraftDatabase implements DraftDatabase {
  private records = new Map<string, import('@/shared/types/chatPage').ChatDraft>();
  failReads: Error | null = null;
  failWrites: Error | null = null;

  async readAll(): Promise<import('@/shared/types/chatPage').ChatDraft[]> {
    if (this.failReads) throw this.failReads;
    return clone([...this.records.values()]);
  }

  async put(draft: import('@/shared/types/chatPage').ChatDraft): Promise<void> {
    if (this.failWrites) throw this.failWrites;
    this.records.set(draft.chat, clone(draft));
  }

  async delete(chat: string): Promise<void> {
    if (this.failWrites) throw this.failWrites;
    this.records.delete(chat);
  }
}

export class StandInDraftChannelHub {
  private listeners = new Set<(draft: import('@/shared/types/chatPage').ChatDraft) => void>();

  channel(): DraftChannel {
    return {
      post: draft => {
        for (const listener of this.listeners) listener(clone(draft));
      },
      subscribe: listener => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
      },
      close: () => undefined,
    };
  }
}

export class StandInChatServer {
  private chats = new Map<string, ServerChat>();
  private matters = new Map<string, Matter>();
  private subscribers = new Set<Subscriber>();
  private heldEvents: ChatPageStreamEvent[] = [];
  private chatHistory = new Map<string, ChatPageStreamEvent[]>();
  private listHistory: ChatPageStreamEvent[] = [];
  private listVersion = 1;
  private matterVersion = 1;
  private nowValue = 1_000;
  private holdEvents = false;
  private heldAnswers: PendingAnswer[] = [];
  private answersHeld = false;
  private rejected = new Map<Operation, Error[]>();
  private lostAnswers = new Map<Operation, number>();
  private breakAfterCount: number | null = null;
  private restarted = false;
  readonly calls: Record<Operation, number> = {
    list: 0,
    open: 0,
    messages: 0,
    send: 0,
    'patch-message': 0,
    'delete-message': 0,
    stop: 0,
    setup: 0,
    matters: 0,
    answer: 0,
    rename: 0,
    delete: 0,
  };

  now(): number {
    return this.nowValue;
  }

  advance(ms: number): void {
    this.nowValue += ms;
  }

  seedChat(input: {
    id: string;
    title?: string;
    messages?: FlujoChatMessage[];
    setup?: ChatSetup;
    updatedAt?: number;
  }): ChatSnapshot {
    const updatedAt = input.updatedAt ?? this.nowValue;
    const row: ConversationListItem = {
      id: input.id,
      title: input.title ?? input.id,
      flowId: null,
      createdAt: updatedAt,
      updatedAt,
      finishedAt: updatedAt,
      seenAt: updatedAt,
      status: 'completed',
    };
    const snapshot: ChatSnapshot = {
      row,
      setup: input.setup ?? {
        answerer: { kind: 'ai', id: 'ai-1', name: 'Stand-in AI' },
        apps: [],
        level: 'matters',
      },
      messages: clone(input.messages ?? []),
      outbox: [],
      matters: [],
      seq: 0,
    };
    this.chats.set(input.id, { snapshot, accepted: new Map() });
    return clone(snapshot);
  }

  seedRows(count: number): void {
    for (let index = 0; index < count; index++) {
      this.seedChat({
        id: `chat-${index.toString().padStart(5, '0')}`,
        title: `Chat ${index}`,
        updatedAt: this.nowValue - index,
      });
    }
  }

  seedMatter(matter: Matter): void {
    this.matters.set(matter.id, clone(matter));
    const chat = this.chats.get(matter.chat);
    if (chat) chat.snapshot.matters = [...chat.snapshot.matters.filter(item => item.id !== matter.id), clone(matter)];
  }

  repeatMatter(matterId: string): void {
    const matter = this.matters.get(matterId);
    if (!matter) throw new StandInApiError('This matter was already answered.', 404);
    this.matterVersion++;
    this.emit({
      type: 'matters',
      data: { version: this.matterVersion, opened: [clone(matter)], closed: [] },
    });
  }

  rejectNext(operation: Operation, message = 'The server did not accept the change.', status = 409): void {
    const queue = this.rejected.get(operation) ?? [];
    queue.push(new StandInApiError(message, status));
    this.rejected.set(operation, queue);
  }

  loseNextAnswer(operation: Operation): void {
    this.lostAnswers.set(operation, (this.lostAnswers.get(operation) ?? 0) + 1);
  }

  holdAnswers(): void {
    this.answersHeld = true;
  }

  releaseAnswers(order: 'forward' | 'reverse' = 'forward'): void {
    this.answersHeld = false;
    const pending = this.heldAnswers.splice(0);
    if (order === 'reverse') pending.reverse();
    for (const answer of pending) answer.resolve();
  }

  holdStream(): void {
    this.holdEvents = true;
  }

  flushStream(options: {
    order?: 'forward' | 'reverse';
    repeat?: number;
    drop?: ReadonlySet<number>;
  } = {}): void {
    this.holdEvents = false;
    const queued = this.heldEvents.splice(0);
    if (options.order === 'reverse') queued.reverse();
    queued.forEach((event, index) => {
      if (options.drop?.has(index)) return;
      const repeat = Math.max(1, options.repeat ?? 1);
      for (let count = 0; count < repeat; count++) this.deliver(event);
    });
  }

  breakAfter(events: number): void {
    this.breakAfterCount = Math.max(0, events);
    if (this.breakAfterCount === 0) this.breakStreams();
  }

  breakStreams(): void {
    const subscribers = [...this.subscribers];
    for (const subscriber of subscribers) {
      subscriber.closed = true;
      this.subscribers.delete(subscriber);
      subscriber.handlers.onDisconnect();
    }
  }

  restart(): void {
    this.restarted = true;
    this.chatHistory.clear();
    this.listHistory = [];
    this.breakStreams();
  }

  deleteOnServer(chatId: string): void {
    if (!this.chats.delete(chatId)) return;
    this.listVersion++;
    this.emit({
      type: 'list',
      data: { version: this.listVersion, rows: [], removed: [chatId] },
    });
    for (const matter of [...this.matters.values()]) {
      if (matter.chat === chatId) this.matters.delete(matter.id);
    }
  }

  changeRows(rows: ConversationListItem[]): void {
    const changed: ConversationListItem[] = [];
    for (const row of rows) {
      const chat = this.chats.get(row.id);
      if (!chat) continue;
      chat.snapshot.row = clone(row);
      changed.push(clone(row));
    }
    if (!changed.length) return;
    this.listVersion++;
    this.emit({
      type: 'list',
      data: { version: this.listVersion, rows: changed, removed: [] },
    });
  }

  startRun(chatId: string): void {
    const chat = this.mustChat(chatId);
    const seq = ++chat.snapshot.seq;
    chat.snapshot.row = { ...chat.snapshot.row, status: 'running' };
    chat.snapshot.run = {
      id: `run-${seq}`,
      startedAt: this.nowValue,
      steps: [],
    };
    this.emit({
      type: 'chat',
      data: {
        type: 'run:start',
        conversationId: chatId,
        flowId: chat.snapshot.row.flowId ?? 'flow-1',
        seq,
        timestamp: this.nowValue,
      },
    });
  }

  startTool(chatId: string, toolCallId: string, name: string, args?: string): void {
    const chat = this.mustChat(chatId);
    const seq = ++chat.snapshot.seq;
    const step = stepLineOf({
      id: toolCallId,
      name,
      arguments: args,
      startedAt: this.nowValue,
      state: 'working',
      toolCallId,
    });
    const run = chat.snapshot.run ?? { id: `run-${seq}`, startedAt: this.nowValue, steps: [] };
    chat.snapshot.run = { ...run, steps: [...run.steps, step] };
    this.emit({
      type: 'chat',
      data: {
        type: 'tool:call',
        conversationId: chatId,
        toolCallId,
        name,
        ...(args !== undefined ? { args } : {}),
        seq,
        timestamp: this.nowValue,
      },
    });
  }

  finishTool(chatId: string, toolCallId: string, name: string, isError = false): void {
    const chat = this.mustChat(chatId);
    const seq = ++chat.snapshot.seq;
    if (chat.snapshot.run) {
      chat.snapshot.run = {
        ...chat.snapshot.run,
        steps: chat.snapshot.run.steps.map(step => step.id === toolCallId
          ? { ...step, endedAt: this.nowValue, state: isError ? 'failed' : 'done' }
          : step),
      };
    }
    this.emit({
      type: 'chat',
      data: {
        type: 'tool:result',
        conversationId: chatId,
        toolCallId,
        name,
        isError,
        seq,
        timestamp: this.nowValue,
      },
    });
  }

  appendAssistantWord(chatId: string, messageId: string, word: string): ModelDeltaEvent {
    const chat = this.mustChat(chatId);
    const current = chat.snapshot.open?.message;
    const message = current?.id === messageId
      ? current
      : assistantMessage(messageId, '', this.nowValue);
    const next = { ...message, content: `${typeof message.content === 'string' ? message.content : ''}${word}` };
    chat.snapshot.open = { message: next };
    const event: ModelDeltaEvent = {
      type: 'model:delta',
      conversationId: chatId,
      messageId,
      delta: word,
      seq: ++chat.snapshot.seq,
      timestamp: this.nowValue,
    };
    this.emit({ type: 'chat', data: event });
    return clone(event);
  }

  finishAssistant(chatId: string): FlujoChatMessage | undefined {
    const chat = this.mustChat(chatId);
    const open = chat.snapshot.open?.message;
    if (!open) return undefined;
    chat.snapshot.open = undefined;
    chat.snapshot.messages = [...chat.snapshot.messages, clone(open)];
    const event: ExecutionEvent = {
      type: 'message',
      conversationId: chatId,
      message: clone(open),
      seq: ++chat.snapshot.seq,
      timestamp: this.nowValue,
    };
    this.emit({ type: 'chat', data: event });
    return clone(open);
  }

  picture(chatId: string): ChatSnapshot {
    return clone(this.mustChat(chatId).snapshot);
  }

  rows(): ConversationListItem[] {
    return [...this.chats.values()]
      .map(chat => clone(chat.snapshot.row))
      .sort((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id));
  }

  api(): ChatPageApi {
    return {
      list: query => this.answer('list', () => {
        const rows = this.rows();
        const offset = query?.cursor ? Number(query.cursor) : 0;
        const limit = query?.limit ?? rows.length;
        const page = rows.slice(offset, offset + limit);
        const next = offset + page.length;
        return {
          groups: {
            needsYou: rows.filter(row => row.waitingFor !== undefined).length,
            working: rows.filter(row => row.status === 'running' || row.resumesAt !== undefined).length,
          },
          rows: page,
          ...(next < rows.length ? { nextCursor: String(next) } : {}),
          total: rows.length,
          version: this.listVersion,
        } satisfies ChatListResponse;
      }),
      openChat: (chatId, _query) => this.answer('open', () => clone(this.mustChat(chatId).snapshot)),
      messages: (chatId, query) => this.answer('messages', () => {
        const messages = this.mustChat(chatId).snapshot.messages;
        const limit = query.limit ?? messages.length;
        let start = 0;
        if (query.after) start = Math.max(0, messages.findIndex(message => message.id === query.after) + 1);
        if (query.before) start = Math.max(0, messages.findIndex(message => message.id === query.before) - limit);
        if (query.around) start = Math.max(0, messages.findIndex(message => message.id === query.around) - Math.floor(limit / 2));
        const page = messages.slice(start, start + limit);
        return {
          messages: clone(page),
          ...(start > 0 ? { before: messages[start - 1]?.id } : {}),
          ...(start + page.length < messages.length ? { after: messages[start + page.length]?.id } : {}),
        } satisfies MessagePage;
      }),
      sendMessage: (chatId, message) => this.answer('send', () => this.acceptMessage(chatId, message)),
      patchMessage: (chatId, clientId, patch) => this.answer('patch-message', () => {
        const chat = this.mustChat(chatId);
        const entry = chat.snapshot.outbox.find(item => item.clientId === clientId);
        if (!entry || entry.state !== 'waiting') throw new StandInApiError('The message is no longer waiting.', 409);
        Object.assign(entry, patch);
        this.emit({ type: 'outbox', data: { chat: chatId, entries: clone(chat.snapshot.outbox) } });
        return { entry: clone(entry), row: clone(chat.snapshot.row) };
      }),
      deleteMessage: (chatId, clientId) => this.answer('delete-message', () => {
        const chat = this.mustChat(chatId);
        chat.snapshot.outbox = chat.snapshot.outbox.filter(entry => entry.clientId !== clientId);
        this.emit({ type: 'outbox', data: { chat: chatId, entries: clone(chat.snapshot.outbox) } });
        return { entries: clone(chat.snapshot.outbox), row: clone(chat.snapshot.row) };
      }),
      stopChat: chatId => this.answer('stop', () => {
        const chat = this.mustChat(chatId);
        chat.snapshot.row = { ...chat.snapshot.row, status: 'completed', updatedAt: this.nowValue };
        this.changeRows([chat.snapshot.row]);
        return { row: clone(chat.snapshot.row) };
      }),
      updateSetup: (chatId, setup) => this.answer('setup', () => {
        const chat = this.mustChat(chatId);
        chat.snapshot.setup = clone(setup);
        return { setup: clone(setup), row: clone(chat.snapshot.row) };
      }),
      needsYou: () => this.answer('matters', () => ({
        version: this.matterVersion,
        matters: clone([...this.matters.values()]),
      })),
      answerMatter: (matterId, answer) => this.answer('answer', () => {
        const matter = this.matters.get(matterId);
        if (!matter) return { accepted: true, answer: clone(answer) };
        this.matters.delete(matterId);
        this.matterVersion++;
        const chat = this.chats.get(matter.chat);
        if (chat) chat.snapshot.matters = chat.snapshot.matters.filter(item => item.id !== matterId);
        this.emit({
          type: 'matters',
          data: { version: this.matterVersion, opened: [], closed: [matterId] },
        });
        return { accepted: true, answer: clone(answer) };
      }),
      renameChat: (chatId, title) => this.answer('rename', () => {
        const chat = this.mustChat(chatId);
        chat.snapshot.row = { ...chat.snapshot.row, title };
        this.changeRows([chat.snapshot.row]);
        return clone(chat.snapshot.row);
      }),
      deleteChat: chatId => this.answer('delete', () => {
        this.mustChat(chatId);
        this.deleteOnServer(chatId);
      }),
      stream: (request, handlers) => this.openStream(request, handlers),
    };
  }

  private mustChat(chatId: string): ServerChat {
    const chat = this.chats.get(chatId);
    if (!chat) throw new StandInApiError('This chat was deleted.', 404);
    return chat;
  }

  private async answer<Value>(operation: Operation, action: () => Value): Promise<Value> {
    this.calls[operation]++;
    const rejection = this.rejected.get(operation)?.shift();
    if (rejection) throw rejection;
    const result = action();
    const lost = this.lostAnswers.get(operation) ?? 0;
    if (lost > 0) {
      this.lostAnswers.set(operation, lost - 1);
      throw new TypeError('The answer was lost.');
    }
    if (this.answersHeld) {
      await new Promise<void>(resolve => this.heldAnswers.push({ operation, resolve }));
    }
    return clone(result);
  }

  private acceptMessage(chatId: string, message: SendMessage): { entry: OutboxEntry; row: ConversationListItem } {
    const chat = this.mustChat(chatId);
    const existing = chat.accepted.get(message.clientId);
    if (existing) return clone(existing);
    const entry: OutboxEntry = {
      clientId: message.clientId,
      text: message.text,
      ...(message.files ? { files: clone(message.files) } : {}),
      when: message.when,
      state: 'delivered',
      acceptedAt: this.nowValue,
    };
    chat.snapshot.outbox = [...chat.snapshot.outbox, entry];
    const durable = userMessage(message.clientId, message.text, this.nowValue);
    chat.snapshot.messages = [...chat.snapshot.messages, durable];
    chat.snapshot.row = {
      ...chat.snapshot.row,
      updatedAt: this.nowValue,
      lastUserMessageAt: this.nowValue,
      status: 'running',
    };
    const answer = { entry: clone(entry), row: clone(chat.snapshot.row) };
    chat.accepted.set(message.clientId, clone(answer));
    this.listVersion++;
    this.emit({
      type: 'list',
      data: { version: this.listVersion, rows: [clone(chat.snapshot.row)], removed: [] },
    });
    const event: ExecutionEvent = {
      type: 'message',
      conversationId: chatId,
      message: durable,
      messageOrigin: 'input',
      seq: ++chat.snapshot.seq,
      timestamp: this.nowValue,
    };
    this.emit({ type: 'chat', data: event });
    this.emit({ type: 'outbox', data: { chat: chatId, entries: clone(chat.snapshot.outbox) } });
    return answer;
  }

  private openStream(request: ChatPageStreamRequest, handlers: ChatPageStreamHandlers): ChatPageStream {
    const subscriber: Subscriber = { request: { ...request }, handlers, closed: false };
    this.subscribers.add(subscriber);
    queueMicrotask(() => {
      if (subscriber.closed) return;
      if (request.list !== this.listVersion) {
        if (this.restarted && this.listHistory.length === 0) {
          handlers.onEvent({ type: 'list-reset', data: {} });
        } else {
          for (const event of this.listHistory) {
            if (event.type === 'list' && event.data.version > request.list) handlers.onEvent(clone(event));
          }
        }
      }
      if (request.chat) {
        const chat = this.chats.get(request.chat);
        if (!chat) {
          handlers.onEvent({ type: 'chat-reset', data: { reason: 'deleted' } });
        } else if ((request.from ?? 0) < chat.snapshot.seq) {
          const history = this.chatHistory.get(request.chat) ?? [];
          const replay = history.filter(event => event.type === 'chat' && event.data.seq > (request.from ?? 0));
          if (replay.length === 0 || (replay[0].type === 'chat' && replay[0].data.seq > (request.from ?? 0) + 1)) {
            handlers.onEvent({ type: 'chat-reset', data: { reason: 'gap' } });
          } else {
            for (const event of replay) handlers.onEvent(clone(event));
          }
        }
      }
      this.restarted = false;
    });
    return {
      close: () => {
        subscriber.closed = true;
        this.subscribers.delete(subscriber);
      },
    };
  }

  private emit(event: ChatPageStreamEvent): void {
    if (event.type === 'chat') {
      const history = this.chatHistory.get(event.data.conversationId) ?? [];
      history.push(clone(event));
      this.chatHistory.set(event.data.conversationId, history);
    }
    if (event.type === 'list') this.listHistory.push(clone(event));
    if (this.holdEvents) {
      this.heldEvents.push(clone(event));
      return;
    }
    this.deliver(event);
  }

  private deliver(event: ChatPageStreamEvent): void {
    for (const subscriber of [...this.subscribers]) {
      if (subscriber.closed) continue;
      if (event.type === 'outbox' && subscriber.request.chat !== event.data.chat) continue;
      if (event.type === 'chat' && subscriber.request.chat !== event.data.conversationId) continue;
      subscriber.handlers.onEvent(clone(event));
      if (this.breakAfterCount !== null) {
        this.breakAfterCount--;
        if (this.breakAfterCount <= 0) {
          this.breakAfterCount = null;
          this.breakStreams();
          break;
        }
      }
    }
  }
}
