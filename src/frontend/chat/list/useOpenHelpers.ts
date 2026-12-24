import isEqual from 'lodash/isEqual';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConversationListItem } from '@/shared/types/chatPage';
import { useChatActions, useChatStore } from '../store/react';
import { heldHelpers, type OpenHelpers } from './listLayout';
import { useHeld } from './useHeld';

/**
 * The helpers of the chats that were opened in the list. They are read again when their chat has news: one request per
 * chat at a time, and one more behind it when there was news meanwhile. While `held` none changes its place.
 */
export function useOpenHelpers(held: boolean) {
  const { helpersOf } = useChatActions();
  const [helpers, setHelpers] = useState<OpenHelpers>(new Map());
  const chats = useChatStore(state => [...helpers.keys()].map(id => state.rows.get(id)));
  const newest = useRef(new Map<string, ConversationListItem>());
  const reading = useRef(new Set<string>());

  const read = useCallback(async (id: string) => {
    if (reading.current.has(id)) return;
    reading.current.add(id);
    let chat: ConversationListItem | undefined;
    do {
      chat = newest.current.get(id);
      const answer = await helpersOf(id);
      setHelpers(now => {
        if (!now.has(id)) return now;
        const next = new Map(now);
        if (answer) next.set(id, answer);
        else if (!now.get(id)) next.delete(id);
        return next;
      });
    } while (newest.current.has(id) && newest.current.get(id) !== chat);
    reading.current.delete(id);
  }, [helpersOf]);

  useEffect(() => {
    for (const id of [...newest.current.keys()]) if (!helpers.has(id)) newest.current.delete(id);
    for (const chat of chats) {
      if (!chat || newest.current.get(chat.id) === chat) continue;
      newest.current.set(chat.id, chat);
      void read(chat.id);
    }
  }, [helpers, chats, read]);

  const toggle = useCallback((id: string, open?: boolean) => setHelpers(now => {
    if (now.has(id) === (open ?? !now.has(id))) return now;
    const next = new Map(now);
    if (!next.delete(id)) next.set(id, undefined);
    return next;
  }), []);

  return { helpers: useHeld(helpers, { held, hold: heldHelpers, isSame: isEqual }), toggle };
}
