import { useCallback, useRef, useState } from 'react';
import { createChatPageApi } from '@/frontend/chat/api';
import type { AtWork } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/mapEditing';
import type { PartToTry } from '@/frontend/utils/chatAddresses';
import { onTryNews, type TryNews } from '@/frontend/utils/insideOtherPage';
import { createLogger } from '@/utils/logger';

const log = createLogger('frontend/components/Agents/page/useTry');

/** The chat beside the steps in which somebody tries the agent. */
export function useTry() {
  const [attempt, setAttempt] = useState<{ number: number; part: PartToTry }>({ number: 0, part: {} });
  const [atWork, setAtWork] = useState<AtWork>();
  const news = useRef<TryNews>({});

  const frame = useCallback((element: HTMLIFrameElement | null) => {
    if (!element) return undefined;
    const stopListening = onTryNews(element, next => {
      news.current = next;
      setAtWork(next.atWork);
    });
    return () => {
      stopListening();
      news.current = {};
      setAtWork(undefined);
    };
  }, []);

  /** Begins a new chat. What the former one still does ends. */
  const begin = (part: PartToTry = attempt.part) => {
    const { chat, run } = news.current;
    if (chat && run) createChatPageApi().stopChat(chat, { run, messages: [] }).catch(error => log.warn('The former try goes on.', error));
    setAttempt({ number: attempt.number + 1, part });
  };

  return { ...attempt, atWork, frame, begin };
}

export type Trying = ReturnType<typeof useTry>;
