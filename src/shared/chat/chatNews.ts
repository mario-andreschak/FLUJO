import { chatGroupOf, chatNewsAt, chatStateOf, isInChatList, isUnread, type ChatState, type ConversationListItem } from '@/shared/types/chatPage';

/** What a person is told about a chat, by an open page and by a message to their phone. */
export interface ChatNews {
  chat: string;
  title: string;
  state: Extract<ChatState, 'needs-you' | 'done' | 'failed'>;
  at: number;
  asks?: Pick<ConversationListItem, 'waitingFor' | 'waitingText' | 'waitingAbout'>;
}

const PERSONAL = new Set<ConversationListItem['source']>([undefined, null, 'chat', 'meeting']);

/** What there is to tell about this chat as long as the person has not seen it. */
export function newsOf(row: ConversationListItem): ChatNews | undefined {
  const state = chatStateOf(row);
  if (row.parentConversationId || state === 'working' || state === 'paused' || !isUnread(row)) return undefined;
  if (state === 'done' && !PERSONAL.has(row.source)) return undefined;
  return { chat: row.id, title: row.title, state, at: chatNewsAt(row), ...(state === 'needs-you' ? { asks: row } : {}) };
}

/** Whether it counts in the number of chats that wait for the person. */
export const waitsForPerson = (row: ConversationListItem): boolean => chatGroupOf(row) === 'needs-you' && isInChatList(row, {});
