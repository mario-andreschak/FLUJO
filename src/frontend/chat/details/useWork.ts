'use client';

import { useCallback, useMemo, useState } from 'react';
import type { MessagePage } from '@/shared/types/chatPage';
import type { ChatContent, ChatWord } from '../store';
import { withWord } from '../store/chatWords';
import { joinBeside } from '../store/messagePages';
import { PAGE_SIZE } from '../store/pageSize';
import { useChatActions } from '../store/react';
import type { TalkForDetails, WorkTurn } from './types';
import { useDoing } from './useDoing';
import { useLiveCopy, type ServerCopy } from './useServerCopy';
import { reasonOf } from '@/frontend/utils/request';

export interface Work {
  copy: ServerCopy<ChatContent>;
  pages: readonly MessagePage[];
  /** Oldest first. */
  turns: readonly WorkTurn[];
  isWorking: boolean;
  /** Older turns that are not read yet. */
  earlier: {
    areThere: boolean;
    isBusy: boolean;
    /** Why it did not come, or while it is busy, why it does not come yet. */
    problem?: string;
    /** Reads one more page, or as many as it takes until the person says something in them. */
    read: (until?: 'request') => void;
  };
}

const none: readonly MessagePage[] = [];
const messagesIn = (pages: readonly MessagePage[]) => pages.reduce((count, { messages }) => count + messages.length, 0);

/** Only messages and steps matter here. A message that is older than all of these changes nothing. */
function withWork(content: ChatContent, word: ChatWord): ChatContent {
  if (word.type !== 'chat' || word.data.event.type === 'model:delta') return content;
  const next = withWord(content, word);
  const isSame = next.pages === content.pages && next.run === content.run;
  return isSame || next.unplacedSeq !== content.unplacedSeq ? content : next;
}

/**
 * What was done in a chat, turn by turn. The talk lets go of pages the person does not see, so the work has pages of
 * its own: from the newest message on, and as many earlier ones as somebody asked for.
 */
export function useWork(chatId: string, { createWorkReader }: TalkForDetails): Work {
  const { readContent, readMessages } = useChatActions();
  const [workOf] = useState(createWorkReader);
  const read = useCallback(
    (known?: ChatContent) => readContent(chatId, Math.max(PAGE_SIZE, messagesIn(known?.pages ?? none))),
    [readContent, chatId],
  );
  const { copy, reader } = useLiveCopy(chatId, read, withWork);
  const { isBusy, problem, start } = useDoing();
  const [trouble, setTrouble] = useState<string>();
  const pages = copy.value?.pages ?? none;
  const run = copy.value?.run;
  const turns = useMemo(() => workOf(pages, run), [workOf, pages, run]);

  const requestsIn = (content: ChatContent) => workOf(content.pages, content.run).filter(({ request }) => request).length;
  const readEarlier = async (until?: 'request') => {
    const had = requestsIn(copy.value!);
    let isEnough = false;
    setTrouble(undefined);
    for (let before = pages[0]?.before; before !== undefined && !isEnough;) {
      const oldest = before;
      const now = await reader.current!.add(
        () => readMessages(chatId, { before: oldest, limit: PAGE_SIZE }),
        (content, page) => ({ ...content, pages: joinBeside(content.pages, oldest, 'before', page) }),
        error => setTrouble(error === undefined ? undefined : reasonOf(error)),
      );
      isEnough = until === undefined || requestsIn(now) > had;
      before = now.pages[0]?.before;
    }
  };
  return {
    copy,
    pages,
    turns,
    isWorking: run !== undefined,
    earlier: {
      areThere: pages[0]?.before !== undefined,
      isBusy,
      problem: isBusy ? trouble : problem,
      read: until => void start(() => readEarlier(until)),
    },
  };
}
