import { useCallback, useEffect, useState } from 'react';
import type { ChatHelper } from '@/shared/types/chatPage';
import { useChatActions, useChatStore } from '../store/react';

type OpenHelpers = ReadonlyMap<string, readonly ChatHelper[]>;

/** The helpers of the chats that were opened in the list. They are read again whenever their chat has news. */
export function useOpenHelpers() {
  const { helpersOf } = useChatActions();
  const [helpers, setHelpers] = useState<OpenHelpers>(new Map());
  const chats = useChatStore(state => [...helpers.keys()].map(id => state.rows.get(id)));

  useEffect(() => {
    let isOld = false;
    for (const chat of chats) {
      if (!chat) continue;
      helpersOf(chat.id).then(answer => {
        if (!isOld) setHelpers(now => now.has(chat.id) ? new Map(now).set(chat.id, answer) : now);
      }, () => undefined);
    }
    return () => { isOld = true; };
  }, [chats, helpersOf]);

  const toggle = useCallback((id: string, open?: boolean) => setHelpers(now => {
    if (now.has(id) === (open ?? !now.has(id))) return now;
    const next = new Map(now);
    if (!next.delete(id)) next.set(id, []);
    return next;
  }), []);

  return { helpers, toggle };
}
