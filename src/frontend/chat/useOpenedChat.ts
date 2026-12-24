import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useKeyedState } from '@/frontend/hooks/useKeyedState';
import { answererOfLink, AT_MESSAGE, chatAddress, CONNECTED_CHATS, DETAILS } from '@/frontend/utils/chatAddresses';
import { NEW_CHAT } from './store';
import { useChatActions } from './store/react';

export interface OpenedPlace {
  chatId?: string;
  /** A link leads to this message. */
  messageId?: string;
  /** What the details show at first: one of their parts, or the connected chats. */
  details?: string;
}

/** The chat the address names, and the ways to another one. */
export function useOpenedChat() {
  const { areKept, ask, changeDraft, findConnected } = useChatActions();
  const params = useSearchParams();
  const named = useMemo((): OpenedPlace => ({
    chatId: params.get('conversation') ?? undefined,
    messageId: params.get(AT_MESSAGE) ?? undefined,
    details: params.get(DETAILS) ?? undefined,
  }), [params]);
  const [place, setPlace] = useKeyedState(params.toString(), named);

  useEffect(() => {
    const answerer = named.chatId === undefined ? answererOfLink(params) : undefined;
    if (!answerer) return;
    changeDraft(NEW_CHAT, { setup: { answerer } });
    window.history.replaceState(null, '', chatAddress(undefined, { details: named.details }));
  }, [params, changeDraft, named]);

  /** Shows a chat, or without one the page for a new chat. */
  const open = useCallback((chatId?: string) => {
    setPlace({ chatId });
    window.history.pushState(null, '', chatAddress(chatId));
  }, [setPlace]);
  /** The first message made this chat out of the page the person is on, so there is no way back to it. */
  const { chatId, details } = place;
  const becomes = useCallback((next?: string) => setPlace({ chatId: next, details }), [setPlace, details]);
  useEffect(() => {
    if (chatId === named.chatId) return undefined;
    let isHere = true;
    void areKept(chatId ?? NEW_CHAT).then(() => {
      if (isHere) window.history.replaceState(null, '', chatAddress(chatId, { details }));
    });
    return () => { isHere = false; };
  }, [chatId, named, details, areKept]);

  const wantsConnected = place.chatId === undefined && place.details === CONNECTED_CHATS;
  const [noneConnected, setNoneConnected] = useState(false);
  useEffect(() => {
    if (!wantsConnected) return undefined;
    const left = new AbortController();
    ask(findConnected, { signal: left.signal }).then(chat => {
      if (chat) becomes(chat.id);
      else setNoneConnected(true);
    }, () => undefined);
    return () => {
      left.abort();
      setNoneConnected(false);
    };
  }, [wantsConnected, ask, findConnected, becomes]);
  return { place, noneConnected, open, becomes };
}
