import { sourceOf } from '@/shared/types/chatPage';
import { useChatStore } from '../../store/react';

/** What an automation or another chat began stays as it is: another message or answer there is a chat of its own and no version. */
export const useStartsNewChat = (chatId: string): boolean => useChatStore(({ rows }) => {
  const row = rows.get(chatId);
  return row !== undefined && Boolean(row.automation || row.parentConversationId || sourceOf(row) === 'subflow');
});
