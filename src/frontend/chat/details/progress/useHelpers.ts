'use client';

import { useCallback } from 'react';
import type { ChatHelper } from '@/shared/types/chatPage';
import { useChatActions, useChatStore } from '../../store/react';
import { useChangesOf, useServerCopy, type ServerCopy } from '../useServerCopy';

/** Changes whenever the helpers of a chat do. Its row counts them, also those that work in the background. */
export function useChangesOfHelpers(chatId: string): string {
  const changes = useChangesOf(chatId, 'helpers');
  const counted = useChatStore(state => {
    const row = state.rows.get(chatId);
    return `${row?.helpers?.total} ${row?.helpers?.working} ${row?.helpers?.waiting} ${row?.activity}`;
  });
  return `${changes} ${counted}`;
}

/** The helpers of a chat with theirs, as a tree. */
export function useHelpers(chatId: string): ServerCopy<ChatHelper[]> {
  const { helpersOf } = useChatActions();
  const read = useCallback(() => helpersOf(chatId), [helpersOf, chatId]);
  return useServerCopy(read, useChangesOfHelpers(chatId));
}
