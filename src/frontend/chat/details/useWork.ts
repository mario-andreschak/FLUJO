'use client';

import { useMemo } from 'react';
import { useChatActions, useChatStore } from '../store/react';
import type { TalkForDetails, WorkTurn } from './types';

interface Work {
  /** Oldest first. */
  turns: readonly WorkTurn[];
  isRead: boolean;
  isWorking: boolean;
  /** Set when older turns are not read yet. */
  readEarlier?: () => void;
}

/** What was done in a chat, turn by turn, as far as it is read. */
export function useWork(chatId: string, { workOf }: TalkForDetails): Work {
  const { readBefore } = useChatActions();
  const pages = useChatStore(state => state.chats.get(chatId)?.pages);
  const run = useChatStore(state => state.chats.get(chatId)?.run);
  const isRead = useChatStore(state => state.chats.get(chatId)?.setup !== undefined);
  const turns = useMemo(() => pages ? workOf(pages, run) : [], [pages, run, workOf]);
  const before = pages?.at(0)?.before;
  const oldest = pages?.at(0)?.messages.at(0)?.id;
  return {
    turns,
    isRead,
    isWorking: run !== undefined,
    ...(before !== undefined && oldest !== undefined ? { readEarlier: () => void readBefore(chatId, oldest) } : {}),
  };
}
