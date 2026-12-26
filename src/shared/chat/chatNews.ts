import { chatGroupOf, chatNewsAt, chatStateOf, isInChatList, type ChatState, type ConversationListItem } from '@/shared/types/chatPage';

/** What a person is told about a chat, by an open page and by a message to their phone. */
export interface ChatNews {
  state: Extract<ChatState, 'needs-you' | 'done' | 'failed'>;
  at: number;
  row: ConversationListItem;
}

const PERSONAL = new Set<ConversationListItem['source']>([undefined, null, 'chat', 'meeting']);

/** What there is to tell about this chat as long as the person has not seen it. A note the agent wants to keep is no news. */
export function newsOf(row: ConversationListItem): ChatNews | undefined {
  const state = chatStateOf(row);
  const at = row.waitingFor === 'note' ? row.finishedAt ?? 0 : chatNewsAt(row);
  if (!isInChatList(row, {}) || state === 'working' || state === 'paused' || at <= (row.seenAt ?? 0)) return undefined;
  if (state === 'done' && !PERSONAL.has(row.source)) return undefined;
  return { state, at, row };
}

/** Whether it counts in the number of chats that wait for the person. */
export const waitsForPerson = (row: ConversationListItem): boolean => chatGroupOf(row) === 'needs-you' && isInChatList(row, {});

/** Whether it counts in the number of chats that work on this computer right now. */
export const isWorkingChat = (row: ConversationListItem): boolean => chatStateOf(row) === 'working' && !row.elsewhere && isInChatList(row, {});
