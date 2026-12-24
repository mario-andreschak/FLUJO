import type { ChatCompletionContentPart } from 'openai/resources/chat/completions';
import type { ChatPageApi, ChatPageStreamHandlers } from '@/frontend/chat/api';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ConversationListItem, MessagePageAnswer, StepLine } from '@/shared/types/chatPage';
import type { ExecutionEvent } from '@/shared/types/execution/events';
import { turnsCutBy } from '@/shared/utils/talkTurns';

/** How long the server takes for a page of messages. */
const ANSWER_AFTER = 80;

export type DemoMessage = Pick<FlujoChatMessage, 'timestamp' | 'tool_calls' | 'changedFiles' | 'ui'> & {
  role: 'user' | 'assistant' | 'tool';
  content: string | ChatCompletionContentPart[];
  tool_call_id?: string;
};

export interface DemoChat {
  total: number;
  /** Messages are made when they are asked for, so a chat of any length costs nothing. */
  messageAt: (index: number) => DemoMessage;
  seen?: number;
  /** The agent has been working since this message, and maybe a helper with it. */
  worksOn?: number;
  workingHelper?: StepLine;
  folder?: string;
  helpers?: Record<string, FlujoChatMessage[]>;
  /** What happens when somebody presses "Go on". */
  goOn?: (tell: DemoTeller) => Promise<void>;
}

type EventFacts = ExecutionEvent extends infer Event
  ? Event extends ExecutionEvent ? Omit<Event, 'conversationId' | 'seq' | 'timestamp'> : never
  : never;

export interface DemoTeller {
  event(facts: EventFacts): void;
  /** Adds a message to the talk and returns its id. */
  message(message: Omit<DemoMessage, 'timestamp'>): string;
  nextId(): string;
}

export const pause = (milliseconds: number) => new Promise<void>(resolve => { setTimeout(resolve, milliseconds); });

/** A server that has one chat, for looking at the reading column and measuring it. */
export function createDemoServer(chatId: string, chat: DemoChat) {
  const added: DemoMessage[] = [];
  let seq = 0;
  let stream: ChatPageStreamHandlers | undefined;

  const total = () => chat.total + added.length;
  const idOf = (index: number) => `${chatId}-${index}`;
  const indexOf = (id: string) => Number(id.slice(chatId.length + 1));
  const messageAt = (index: number) =>
    ({ ...(index < chat.total ? chat.messageAt(index) : added[index - chat.total]), id: idOf(index) }) as FlujoChatMessage;

  const page = (from: number, to: number): MessagePageAnswer => {
    const first = Math.max(from, 0);
    const end = Math.min(to, total());
    return {
      messages: Array.from({ length: Math.max(end - first, 0) }, (_, index) => messageAt(first + index)),
      ...(first > 0 ? { before: idOf(first) } : {}),
      ...(end < total() ? { after: idOf(end - 1) } : {}),
      ...turnsCutBy(messageAt, total(), first, end),
      seq,
    };
  };
  const around = (id: string | undefined, limit: number) => id === undefined
    ? page(total() - limit, total())
    : page(indexOf(id) - Math.floor(limit / 2), indexOf(id) + Math.ceil(limit / 2));

  const row: ConversationListItem = { id: chatId, title: chatId, flowId: null, createdAt: 0, updatedAt: 0, status: 'completed' };
  const at = () => ({ list: 0, matters: 0, chat: seq });

  const tell: DemoTeller = {
    event(facts) {
      seq += 1;
      const event = { conversationId: chatId, timestamp: Date.now(), ...facts, seq } as ExecutionEvent;
      stream?.onWord({ type: 'chat', data: { from: seq - 1, event } });
    },
    message(message) {
      added.push({ ...message, timestamp: Date.now() } as DemoMessage);
      const id = idOf(total() - 1);
      tell.event({ type: 'message', message: messageAt(total() - 1) });
      return id;
    },
    nextId: () => idOf(total()),
  };

  const api: Partial<ChatPageApi> = {
    list: async () => ({ groups: { needsYou: [], working: [] }, rows: [row], total: 1, version: 0 }),
    needsYou: async () => ({ version: 0, matters: [] }),
    async openChat(_, query) {
      return {
        ...around(query.around, query.limit ?? 60),
        at: at(),
        row,
        setup: {
          answerer: { kind: 'ai', id: 'demo', name: 'Demo' }, apps: [], level: 'ask',
          ...(chat.folder ? { folder: { path: chat.folder, name: chat.folder } } : {}),
        },
        outbox: [],
        matters: [],
        ...(chat.worksOn === undefined ? {} : {
          run: {
            id: 'run-0', startedAt: messageAt(chat.worksOn).timestamp, steps: chat.workingHelper ? [chat.workingHelper] : [],
          },
        }),
        ...(chat.seen === undefined ? {} : { seen: { messageId: idOf(chat.seen), at: messageAt(chat.seen).timestamp } }),
      };
    },
    async messages(_, { before, after, around: middle, limit = 60 }) {
      await pause(ANSWER_AFTER);
      if (before !== undefined) return page(indexOf(before) - limit, indexOf(before));
      if (after !== undefined) return page(indexOf(after) + 1, indexOf(after) + 1 + limit);
      return around(middle, limit);
    },
    stream(_, handlers) {
      stream = handlers;
      void Promise.resolve().then(() => {
        handlers.onWord({ type: 'hello', data: { life: 'demo', pingEvery: 0, from: at() } });
        handlers.onWord({ type: 'ping', data: { from: at() } });
      });
      return () => { stream = undefined; };
    },
  };
  return { api: api as ChatPageApi, goOn: () => chat.goOn?.(tell) };
}
