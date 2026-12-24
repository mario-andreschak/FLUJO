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
    return JSON.stringify([row?.helpers, row?.activity]);
  });
  return `${changes} ${counted}`;
}

/** The helpers of a chat with theirs, as a tree. */
export function useHelpers(chatId: string): ServerCopy<ChatHelper[]> {
  const { readHelpers } = useChatActions();
  const read = useCallback(() => readHelpers(chatId), [readHelpers, chatId]);
  return useServerCopy(read, useChangesOfHelpers(chatId));
}
