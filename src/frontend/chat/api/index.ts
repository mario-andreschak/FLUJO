'use client';

import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type {
  AnsweredMatter,
  ChangeAnswer,
  ChatHelper,
  ChatListAnswer,
  ChatListQuery,
  ChatMarks,
  ChatPageStreamRequest,
  ChatPageWord,
  ChatSetup,
  ChatSnapshot,
  DeleteAnswer,
  MatterAnswer,
  MattersAnswer,
  MessagePageAnswer,
  SendAnswer,
  SendMessage,
  StopChat,
} from '@/shared/types/chatPage';

export interface ListPageQuery extends ChatListQuery {
  limit?: number;
  cursor?: string;
}

export interface MessagePageQuery {
  before?: string;
  after?: string;
  /** When this message is not there any more, the newest page is the answer. */
  around?: string;
  limit?: number;
}

export interface MessagePatch {
  text?: string;
  when?: 'now' | 'after';
}

export interface ChatPageStreamHandlers {
  onWord(word: ChatPageWord): void;
  /** The line is down, for whatever reason, and stays down. */
  onLost(): void;
}

export interface ChatPageApi {
  list(query: ListPageQuery): Promise<ChatListAnswer>;
  helpers(chatId: string): Promise<ChatHelper[]>;
  openChat(chatId: string, query: Pick<MessagePageQuery, 'around' | 'limit'>): Promise<ChatSnapshot>;
  messages(chatId: string, query: MessagePageQuery): Promise<MessagePageAnswer>;
  sendMessage(chatId: string, message: SendMessage): Promise<SendAnswer>;
  patchMessage(chatId: string, clientId: string, patch: MessagePatch): Promise<ChangeAnswer>;
  deleteMessage(chatId: string, clientId: string): Promise<ChangeAnswer>;
  stopChat(chatId: string, work: StopChat): Promise<ChangeAnswer>;
  changeSetup(chatId: string, setup: ChatSetup): Promise<ChangeAnswer>;
  renameChat(chatId: string, title: string): Promise<ChangeAnswer>;
  markChats(chatIds: readonly string[], marks: ChatMarks): Promise<ChangeAnswer>;
  deleteChats(chatIds: readonly string[]): Promise<DeleteAnswer>;
  restoreChats(chatIds: readonly string[]): Promise<ChangeAnswer>;
  /** Deletes the deleted chats that fit for good. */
  emptyTrash(query: ChatListQuery): Promise<ChangeAnswer>;
  /** Makes a chat with everything up to this message. */
  copyChat(chatId: string, messageId: string, title: string): Promise<{ conversationId: string }>;
  needsYou(): Promise<MattersAnswer>;
  answerMatter(matterId: string, answer: MatterAnswer): Promise<AnsweredMatter>;
  /** Opens the stream and returns what closes it. The handlers are called later, never before it returns. */
  stream(request: ChatPageStreamRequest, handlers: ChatPageStreamHandlers): () => void;
}

export class ChatPageApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ChatPageApiError';
  }
}

const words = Object.keys({
  hello: 0,
  ping: 0,
  list: 0,
  matters: 0,
  chat: 0,
  'chat-reset': 0,
  outbox: 0,
  setup: 0,
} satisfies Record<ChatPageWord['type'], 0>);

function withQuery(path: string, values: object): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) query.set(key, String(value));
  }
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}

async function answerOf<Value>(response: Response): Promise<Value> {
  if (response.ok) return await response.json() as Value;
  const text = await response.text();
  let said: string | undefined;
  try {
    const body = JSON.parse(text) as { error?: unknown; message?: unknown } | null;
    said = [body?.error, body?.message].find((value): value is string => typeof value === 'string');
  } catch {
    said = text;
  }
  throw new ChatPageApiError(said || `HTTP ${response.status}`, response.status);
}

export function createChatPageApi(): ChatPageApi {
  const ask = async <Value>(path: string, method = 'GET', body?: unknown): Promise<Value> => answerOf<Value>(
    await fetch(withWorkspaceUrl(path), {
      method,
      cache: 'no-store',
      ...(body === undefined ? {} : {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    }),
  );
  const chats = '/v1/chat/conversations';
  const chat = (chatId: string) => `${chats}/${encodeURIComponent(chatId)}`;
  const message = (chatId: string, clientId: string) => `${chat(chatId)}/messages/${encodeURIComponent(clientId)}`;

  return {
    list: query => ask(withQuery(`${chats}/list`, query)),
    helpers: async chatId => (await ask<{ children: ChatHelper[] }>(`${chat(chatId)}/helpers`)).children,
    openChat: (chatId, query) => ask(withQuery(`${chat(chatId)}/open`, query)),
    messages: (chatId, query) => ask(withQuery(`${chat(chatId)}/messages`, query)),
    sendMessage: (chatId, sent) => ask(`${chat(chatId)}/messages`, 'POST', sent),
    patchMessage: (chatId, clientId, patch) => ask(message(chatId, clientId), 'PATCH', patch),
    deleteMessage: (chatId, clientId) => ask(message(chatId, clientId), 'DELETE'),
    stopChat: (chatId, work) => ask(`${chat(chatId)}/stop`, 'POST', work),
    changeSetup: (chatId, setup) => ask(`${chat(chatId)}/setup`, 'PATCH', setup),
    renameChat: (chatId, title) => ask(chat(chatId), 'PATCH', { title }),
    markChats: (ids, marks) => ask(`${chats}/marks`, 'PATCH', { updates: ids.map(id => ({ id, marks })) }),
    deleteChats: ids => ask(`${chats}/delete`, 'POST', { ids }),
    restoreChats: ids => ask(`${chats}/restore`, 'POST', { ids }),
    emptyTrash: query => ask(`${chats}/delete`, 'POST', { filter: { ...query, view: 'deleted' } }),
    copyChat: (chatId, messageId, title) => ask(`${chat(chatId)}/fork`, 'POST', { messageId, half: 'head', title }),
    needsYou: () => ask('/api/needs-you'),
    answerMatter: (matterId, answer) => ask(`/api/needs-you/${encodeURIComponent(matterId)}`, 'POST', answer),
    stream(request, handlers) {
      const source = new EventSource(withWorkspaceUrl(withQuery('/v1/chat/stream', request)));
      const lost = () => {
        source.close();
        handlers.onLost();
      };
      source.onerror = lost;
      for (const type of words) {
        source.addEventListener(type, event => {
          let data: unknown;
          try {
            data = JSON.parse((event as MessageEvent<string>).data);
          } catch {
            lost();
            return;
          }
          handlers.onWord({ type, data } as ChatPageWord);
        });
      }
      return () => source.close();
    },
  };
}
