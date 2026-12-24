'use client';

import { useCallback } from 'react';
import { chatService } from '@/frontend/services/chat';
import { useServerCopy } from './useServerCopy';

/** What a chat used so far. */
export function useUsage(chatId: string, version: unknown) {
  const read = useCallback(async () => {
    const { usage, contextInfo } = await chatService.getConversation(chatId, { messageLimit: 1 });
    return { usage, contextInfo };
  }, [chatId]);
  return useServerCopy(read, version);
}
