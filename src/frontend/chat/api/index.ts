'use client';

import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type {
  ChatListResponse,
  ChatPageStreamEvent,
  ChatSetup,
  ChatSnapshot,
  ConversationListItem,
  Matter,
  MatterAnswer,
  MessagePage,
  OutboxEntry,
  SendMessage,
} from '@/shared/types/chatPage';

export interface ChatListQuery {
  view?: 'active' | 'archived' | 'all' | 'deleted';
  state?: string;
  agent?: string;
  ai?: string;
  folder?: string;
  machine?: string;
  from?: number;
  to?: number;
  q?: string;
  limit?: number;
  cursor?: string;
}

export interface OpenChatQuery {
  limit?: number;
  around?: string;
}

export interface MessagePageQuery {
  before?: string;
  after?: string;
  around?: string;
  limit?: number;
}

export interface ChatPageStreamRequest {
  list: number;
  chat?: string;
  from?: number;
}

export interface ChatPageStreamHandlers {
  onEvent(event: ChatPageStreamEvent): void;
  onDisconnect(): void;
  onOpen?(): void;
}

export interface ChatPageStream {
  close(): void;
}

export interface ChatPageApi {
  list(query?: ChatListQuery): Promise<ChatListResponse>;
  openChat(chatId: string, query?: OpenChatQuery): Promise<ChatSnapshot>;
  messages(chatId: string, query: MessagePageQuery): Promise<MessagePage>;
  sendMessage(chatId: string, message: SendMessage): Promise<{ entry: OutboxEntry; row: ConversationListItem }>;
  patchMessage(
    chatId: string,
    clientId: string,
    patch: { text?: string; when?: 'now' | 'after' },
  ): Promise<{ entry: OutboxEntry; row: ConversationListItem }>;
  deleteMessage(
    chatId: string,
    clientId: string,
  ): Promise<{ entries: OutboxEntry[]; row: ConversationListItem }>;
  stopChat(chatId: string): Promise<{ row: ConversationListItem }>;
  updateSetup(chatId: string, setup: ChatSetup): Promise<{ setup: ChatSetup; row: ConversationListItem }>;
  needsYou(): Promise<{ version: number; matters: Matter[] }>;
  answerMatter(matterId: string, answer: MatterAnswer): Promise<{ accepted: boolean; answer: MatterAnswer }>;
  renameChat(chatId: string, title: string): Promise<ConversationListItem>;
  deleteChat(chatId: string): Promise<void>;
  stream(request: ChatPageStreamRequest, handlers: ChatPageStreamHandlers): ChatPageStream;
}

export class ChatPageApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown,
  ) {
    super(message);
    this.name = 'ChatPageApiError';
  }
}

export interface ChatPageApiOptions {
  fetcher?: typeof fetch;
  eventSource?: (url: string) => EventSource;
}

const conversations = '/v1/chat/conversations';

function queryString(values: object): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values as Record<string, string | number | undefined>)) {
    if (value !== undefined) query.set(key, String(value));
  }
  const text = query.toString();
  return text ? `?${text}` : '';
}

async function responseBody<Value>(response: Response): Promise<Value> {
  if (response.status === 204) return undefined as Value;
  const text = await response.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = text;
  }
  if (!response.ok) {
    const record = body && typeof body === 'object' ? body as Record<string, unknown> : undefined;
    const message = typeof record?.error === 'string'
      ? record.error
      : typeof record?.message === 'string'
        ? record.message
        : `Request failed with status ${response.status}`;
    throw new ChatPageApiError(message, response.status, body);
  }
  return body as Value;
}

export function createChatPageApi(options: ChatPageApiOptions = {}): ChatPageApi {
  const fetcher = options.fetcher ?? fetch;
  const makeEventSource = options.eventSource ?? (url => new EventSource(url));

  const request = async <Value>(path: string, init?: RequestInit): Promise<Value> => {
    const response = await fetcher(withWorkspaceUrl(path), {
      cache: 'no-store',
      ...init,
    });
    return responseBody<Value>(response);
  };

  return {
    list: query => request<ChatListResponse>(`${conversations}/list${queryString(query ?? {})}`),
    openChat: (chatId, query = {}) => request<ChatSnapshot>(
      `${conversations}/${encodeURIComponent(chatId)}/open${queryString(query)}`,
    ),
    messages: (chatId, query) => request<MessagePage>(
      `${conversations}/${encodeURIComponent(chatId)}/messages${queryString(query)}`,
    ),
    sendMessage: (chatId, message) => request(
      `${conversations}/${encodeURIComponent(chatId)}/messages`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(message),
      },
    ),
    patchMessage: (chatId, clientId, patch) => request(
      `${conversations}/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(clientId)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      },
    ),
    deleteMessage: (chatId, clientId) => request(
      `${conversations}/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(clientId)}`,
      { method: 'DELETE' },
    ),
    stopChat: chatId => request(
      `${conversations}/${encodeURIComponent(chatId)}/stop`,
      { method: 'POST' },
    ),
    updateSetup: (chatId, setup) => request(
      `${conversations}/${encodeURIComponent(chatId)}/setup`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(setup),
      },
    ),
    needsYou: () => request('/api/needs-you'),
    answerMatter: (matterId, answer) => request(
      `/api/needs-you/${encodeURIComponent(matterId)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(answer),
      },
    ),
    renameChat: (chatId, title) => request(
      `${conversations}/${encodeURIComponent(chatId)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title }),
      },
    ),
    deleteChat: chatId => request(
      `${conversations}/${encodeURIComponent(chatId)}`,
      { method: 'DELETE' },
    ),
    stream: (streamRequest, handlers) => {
      const source = makeEventSource(withWorkspaceUrl(
        `/v1/chat/stream${queryString(streamRequest)}`,
      ));
      const eventNames: ChatPageStreamEvent['type'][] = [
        'list',
        'list-reset',
        'matters',
        'chat',
        'chat-reset',
        'outbox',
        'ping',
      ];
      for (const name of eventNames) {
        source.addEventListener(name, event => {
          try {
            const data = JSON.parse((event as MessageEvent<string>).data) as unknown;
            handlers.onEvent({ type: name, data } as ChatPageStreamEvent);
          } catch {
            handlers.onDisconnect();
          }
        });
      }
      source.onopen = () => handlers.onOpen?.();
      source.onerror = () => {
        if (source.readyState === EventSource.CLOSED) handlers.onDisconnect();
      };
      return {
        close: () => source.close(),
      };
    },
  };
}
