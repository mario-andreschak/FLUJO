import { useEffect } from 'react';
import { useIsPersonHere } from '@/frontend/hooks/personHere';
import { chatNewsAt } from '@/shared/types/chatPage';
import { useChatActions, useChatStore } from './store/react';

/** Tells the server that the news of the opened chat were seen. */
export function useSeen(chatId: string | undefined) {
  const store = useChatActions();
  const newsAt = useChatStore(({ rows }) => {
    const row = chatId === undefined ? undefined : rows.get(chatId);
    return row && chatNewsAt(row);
  });
  const isSeen = useIsPersonHere();
  useEffect(() => { if (chatId !== undefined && newsAt && isSeen) void store.markSeen(chatId); }, [store, chatId, newsAt, isSeen]);
}
