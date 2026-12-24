import { useEffect, useState } from 'react';
import { useDebouncedValue, useInterval } from '@/frontend/hooks/timing';
import { useLatest } from '@/frontend/hooks/useLatest';
import type { ChatHit } from '@/shared/types/chatPage';
import { useChatActions, useChatStore } from '../../store/react';
import { hitsIn } from './findWords';

const WRITING_PAUSE = 200;
const LOOK_AGAIN = 3000;

interface Hits {
  words: string;
  hits: readonly ChatHit[];
  /** Older messages may have more: the server still reads them, or does not answer. */
  isPartial: boolean;
}

/** Where the words stand in the whole chat. While the server does not say, the messages this page has are searched. */
export function useHits(chatId: string, words: string): Hits | undefined {
  const { findInChat } = useChatActions();
  const loaded = useLatest(useChatStore(state => state.chats.get(chatId)?.pages));
  const wanted = useDebouncedValue(words.trim(), WRITING_PAUSE);
  const [found, setFound] = useState<Hits>();
  const [round, setRound] = useState(0);
  useEffect(() => {
    let isWanted = true;
    findInChat(chatId, wanted).then(
      ({ hits, indexed = 1 }) => ({ words: wanted, hits, isPartial: indexed < 1 }),
      () => ({ words: wanted, hits: hitsIn(loaded.current ?? [], wanted), isPartial: true }),
    ).then(answer => { if (isWanted) setFound(answer); });
    return () => { isWanted = false; };
  }, [findInChat, chatId, wanted, round, loaded]);
  useInterval(() => setRound(before => before + 1), found?.isPartial ? LOOK_AGAIN : null);
  return found;
}
