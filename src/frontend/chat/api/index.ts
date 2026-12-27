'use client';

import { fetchAndKeep } from '@/frontend/utils/fetchAndKeep';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';
import { PART_BYTES } from '@/frontend/utils/uploadInParts';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { Ask } from './ask';
import { createMeetingsApi, type MeetingsApi } from './meetings';
import { createTalkApi, type TalkApi } from './talk';
import type {
  AnsweredMatter,
  ChangeAnswer,
  ChatHelper,
  ChatFilterChoices,
  ChatsOfOthers,
  ChatListAnswer,
  ChatListQuery,
  ChatMarks,
  ChatPageStreamRequest,
  ChatPageWord,
  ChatSearchAnswer,
  ChatSetup,
  SavedAgentAnswer,
  ChatSnapshot,
  DeleteAnswer,
  FileReference,
  MatterAnswer,
  MattersAnswer,
  MessagePageAnswer,
  SendAnswer,
  SendMessage,
  StopChat,
} from '@/shared/types/chatPage';
import { listen } from '@/frontend/services/oneStream';

export interface ListPageQuery extends ChatListQuery {
  limit?: number;
  cursor?: string;
}

export interface MessagePageQuery {
  before?: string;
  after?: string;
  /** When this message is not there any more, the newest page is the answer. */
  around?: string;
  /** The place of the first message, counted from 0. */
  from?: number;
  limit?: number;
}

export interface MessagePatch {
  text?: string;
  when?: 'now' | 'after';
}

export interface FileToUpload {
  id: string;
  name: string;
  type: string;
}

export interface UploadHandlers {
  signal: AbortSignal;
  /** From 0 to 1. */
  onProgress(share: number): void;
}

export interface ChatPageStreamHandlers {
  onWord(word: ChatPageWord): void;
  /** The line is down, for whatever reason, and stays down. */
  onLost(): void;
}

export type * from './meetings';
export type * from './talk';

export interface ChatPageApi extends TalkApi, MeetingsApi {
  list(query: ListPageQuery): Promise<ChatListAnswer>;
  /** Chats in which somebody said the words, or whose agent has them in its name. Not those with the words in their title. */
  searchChats(query: ListPageQuery & { q: string }): Promise<ChatSearchAnswer>;
  /** All chats of a list, also those that were not read yet. Of a search also those in which somebody said the words. */
  chatIds(query: ChatListQuery): Promise<readonly string[]>;
  /** How many of these chats, or of the chats of a list, other people began. */
  chatsOfOthers(asked: { ids: readonly string[] } | { filter: ChatListQuery }): Promise<ChatsOfOthers>;
  filterChoices(): Promise<ChatFilterChoices>;
  helpers(chatId: string): Promise<ChatHelper[]>;
  openChat(chatId: string, query: Pick<MessagePageQuery, 'around' | 'limit'>): Promise<ChatSnapshot>;
  messages(chatId: string, query: MessagePageQuery): Promise<MessagePageAnswer>;
  sendMessage(chatId: string, message: SendMessage): Promise<SendAnswer>;
  patchMessage(chatId: string, clientId: string, patch: MessagePatch): Promise<ChangeAnswer>;
  deleteMessage(chatId: string, clientId: string): Promise<ChangeAnswer>;
  /** The page makes the id. The same file sent twice is one file. */
  uploadFile(file: FileToUpload, bytes: Blob, handlers: UploadHandlers): Promise<FileReference>;
  stopChat(chatId: string, work: StopChat): Promise<ChangeAnswer>;
  changeSetup(chatId: string, setup: ChatSetup): Promise<ChangeAnswer>;
  /** Makes an agent of who answers next in this chat. The same `creationId` makes no second one. */
  saveAsAgent(chatId: string, creationId: string, name: string): Promise<SavedAgentAnswer['agent']>;
  renameChat(chatId: string, title: string): Promise<ChangeAnswer>;
  markChats(chatIds: readonly string[], marks: ChatMarks): Promise<ChangeAnswer>;
  deleteChats(chatIds: readonly string[]): Promise<DeleteAnswer>;
  restoreChats(chatIds: readonly string[]): Promise<ChangeAnswer>;
  /** Deletes chats that are in the trash already. */
  deleteForGood(chatIds: readonly string[]): Promise<ChangeAnswer>;
  /** Deletes the deleted chats that fit for good. */
  emptyTrash(query: ChatListQuery): Promise<ChangeAnswer>;
  needsYou(): Promise<MattersAnswer>;
  answerMatter(matterId: string, answer: MatterAnswer): Promise<AnsweredMatter>;
  /**
   * Opens the stream and returns what closes it. The handlers are called later, never before it returns. `request` is
   * asked again when another window goes on with the connection.
   */
  stream(request: () => ChatPageStreamRequest, handlers: ChatPageStreamHandlers): () => void;
}

export class ChatPageApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Where the chat lies that is not here. */
    readonly workspace?: string,
  ) {
    super(message);
    this.name = 'ChatPageApiError';
  }
}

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
  let workspace: string | undefined;
  try {
    const body = JSON.parse(text) as { error?: unknown; message?: unknown; workspace?: string } | null;
    workspace = body?.workspace;
    said = [body?.error, body?.message].find((value): value is string => typeof value === 'string');
  } catch {
    said = text;
  }
  throw new ChatPageApiError(said || `HTTP ${response.status}`, response.status, workspace);
}

/** `fetch` does not say how much of a body has gone out. */
function put(path: string, body: Blob | null, { signal, onProgress }: UploadHandlers): Promise<Response> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const request = new XMLHttpRequest();
    const abort = () => request.abort();
    request.open('PUT', withWorkspaceUrl(path));
    if (body) request.setRequestHeader('Content-Type', 'application/octet-stream');
    request.upload.onprogress = ({ loaded }) => onProgress(loaded);
    request.onload = () => resolve(new Response(request.responseText, { status: request.status }));
    request.onerror = () => reject(new TypeError('Failed to upload'));
    request.onabort = () => reject(signal.reason);
    request.onloadend = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    request.send(body);
  });
}

/** Sends the parts the server does not have yet, then names the file. After a cut it goes on where it was. */
async function uploadFile(file: FileToUpload, bytes: Blob, { signal, onProgress }: UploadHandlers): Promise<FileReference> {
  const id = encodeURIComponent(file.id);
  const { size } = bytes;
  let received = 0;
  while (received < size) {
    const offset = received;
    const part = bytes.slice(offset, offset + PART_BYTES);
    const response = await put(withQuery(`/api/uploads/${id}`, { offset, size }), part, {
      signal, onProgress: sent => onProgress((offset + sent) / size),
    });
    const serverHasLess = response.status === 409;
    const answer: { received: number } = await (serverHasLess ? response.json() : answerOf(response));
    received = answer.received;
  }
  const named = withQuery(`/api/chat/attachments/${id}`, { name: file.name, type: file.type });
  return answerOf<FileReference>(await put(named, null, { signal, onProgress: () => undefined }));
}

export function createChatPageApi(): ChatPageApi {
  const ask: Ask = async <Value>(
    path: string, method = 'GET', body?: unknown, signal?: AbortSignal,
  ) => answerOf<Value>(
    await fetchAndKeep(withWorkspaceUrl(path), {
      method,
      cache: 'no-store',
      signal,
      ...(body === undefined ? {} : { headers: OWNER_ACTION_HEADERS, body: JSON.stringify(body) }),
    }),
  );
  const chats = '/v1/chat/conversations';
  const chat = (chatId: string) => `${chats}/${encodeURIComponent(chatId)}`;
  const message = (chatId: string, clientId: string) => `${chat(chatId)}/messages/${encodeURIComponent(clientId)}`;

  return {
    ...createTalkApi(ask, chat),
    ...createMeetingsApi(ask),
    list: query => ask(withQuery(`${chats}/list`, query)),
    searchChats: query => ask(withQuery(`${chats}/search`, { ...query, without: 'title' })),
    chatIds: async query => (await ask<{ ids: string[] }>(withQuery(`${chats}/ids`, query))).ids,
    chatsOfOthers: asked => ask(`${chats}/people`, 'POST', asked),
    filterChoices: () => ask(`${chats}/filters`),
    helpers: async chatId => (await ask<{ children: ChatHelper[] }>(`${chat(chatId)}/helpers`)).children,
    openChat: (chatId, query) => ask(withQuery(`${chat(chatId)}/open`, query)),
    messages: (chatId, query) => ask(withQuery(`${chat(chatId)}/messages`, query)),
    sendMessage: (chatId, sent) => ask(`${chat(chatId)}/messages`, 'POST', sent),
    patchMessage: (chatId, clientId, patch) => ask(message(chatId, clientId), 'PATCH', patch),
    deleteMessage: (chatId, clientId) => ask(message(chatId, clientId), 'DELETE'),
    uploadFile,
    stopChat: (chatId, work) => ask(`${chat(chatId)}/stop`, 'POST', work),
    changeSetup: (chatId, setup) => ask(`${chat(chatId)}/setup`, 'PATCH', setup),
    saveAsAgent: async (chatId, creationId, name) =>
      (await ask<SavedAgentAnswer>(`${chat(chatId)}/save-as-agent`, 'POST', { creationId, name })).agent,
    renameChat: (chatId, title) => ask(chat(chatId), 'PATCH', { title }),
    markChats: (ids, marks) => ask(`${chats}/marks`, 'PATCH', { updates: ids.map(id => ({ id, marks })) }),
    deleteChats: ids => ask(`${chats}/delete`, 'POST', { ids }),
    restoreChats: ids => ask(`${chats}/restore`, 'POST', { ids }),
    deleteForGood: ids => ask(`${chats}/delete`, 'POST', { ids, forGood: true }),
    emptyTrash: query => ask(`${chats}/delete`, 'POST', { filter: { ...query, view: 'deleted' } }),
    needsYou: () => ask('/api/needs-you'),
    answerMatter: (matterId, answer) => ask(`/api/needs-you/${encodeURIComponent(matterId)}`, 'POST', answer),
    stream: (request, { onWord, onLost }) => listen({
      wish: () => ({ page: request() }), hear: word => onWord(word as ChatPageWord), lost: onLost,
    }),
  };
}
