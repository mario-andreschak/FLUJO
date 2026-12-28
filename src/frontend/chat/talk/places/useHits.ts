import { useEffect, useState } from 'react';
import { useDebouncedValue, useTimeout } from '@/frontend/hooks/timing';
import { useLatest } from '@/frontend/hooks/useLatest';
import type { ChatHit } from '@/shared/types/chatPage';
import { isRefusal } from '../../store/asking';
import { useChatActions, useChatStore } from '../../store/react';
import { hitsIn } from './findWords';

export const WRITING_PAUSE = 200;
const LOOK_AGAIN = 3000;
/** Without an answer the pause grows up to this. */
const LONGEST_PAUSE = 60_000;

export interface Hits {
  words: string;
  hits: readonly ChatHit[];
  /**
   * `reading`: the server still reads older messages. `silent`: it did not answer the last time. `loaded`: it has not
   * said anything yet, so only the messages this page has were searched.
   */
  missing?: 'reading' | 'silent' | 'loaded';
}

interface Found extends Hits {
  round: number;
  /** How long until the server is asked again. Without it nothing new comes by asking. */
  askAgainIn?: number;
}

/**
 * Where the words stand in the whole chat. While somebody writes, `found` is still about the words of before.
 * `onHits` is told every answer.
 */
export function useHits(
  chatId: string, words: string, onHits: (found: Hits) => void,
): { found?: Hits; isSearching: boolean } {
  const { findInChat } = useChatActions();
  const loaded = useLatest(useChatStore(state => state.chats.get(chatId)?.pages));
  const wanted = useDebouncedValue(words.trim(), WRITING_PAUSE);
  const tell = useLatest(onHits);
  const [found, setFound] = useState<Found>();
  const known = useLatest(found);
  const [round, setRound] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const withoutAnswer = (error: unknown): Found => {
      const before = known.current?.words === wanted ? known.current : undefined;
      const pause = before?.missing && before.missing !== 'reading' && before.askAgainIn ? before.askAgainIn * 2 : LOOK_AGAIN;
      return {
        ...(before && before.missing !== 'loaded'
          ? { ...before, missing: 'silent' }
          : { words: wanted, hits: hitsIn(loaded.current ?? [], wanted), missing: 'loaded' }),
        round,
        askAgainIn: isRefusal(error) ? undefined : Math.min(LONGEST_PAUSE, pause),
      };
    };
    findInChat(chatId, wanted, signal).then(
      ({ hits, indexed = 1 }): Found => ({ words: wanted, hits, round, ...(indexed < 1 ? { missing: 'reading', askAgainIn: LOOK_AGAIN } : {}) }),
      withoutAnswer,
    ).then(answer => {
      if (signal.aborted) return;
      setFound(answer);
      tell.current(answer);
    });
    return () => controller.abort();
  }, [findInChat, chatId, wanted, round, loaded, known, tell]);
  const isAnswered = found?.round === round && found.words === wanted;
  useTimeout(() => setRound(before => before + 1), isAnswered ? found.askAgainIn ?? null : null, round);
  return { found, isSearching: found?.words !== words.trim() };
}
