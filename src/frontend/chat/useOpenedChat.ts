import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useKeyedState } from '@/frontend/components/Chat/hooks/useKeyedState';
import { AT_MESSAGE, chatAddress, CONNECTED_CHATS, DETAILS, WITH_AGENT } from './addresses';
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
  const { ask, changeDraft, findConnected } = useChatActions();
  const params = useSearchParams();
  const named = useMemo((): OpenedPlace => ({
    chatId: params.get('conversation') ?? undefined,
    messageId: params.get(AT_MESSAGE) ?? undefined,
    details: params.get(DETAILS) ?? undefined,
  }), [params]);
  const [place, setPlace] = useKeyedState(params.toString(), named);

  const agent = named.chatId === undefined ? params.get(WITH_AGENT) : null;
  useEffect(() => {
    if (!agent) return;
    changeDraft(NEW_CHAT, { setup: { answerer: { kind: 'agent', id: agent, name: '' } } });
    window.history.replaceState(null, '', chatAddress(undefined, named.details));
  }, [agent, changeDraft, named]);

  /** Shows a chat, or without one the page for a new chat. */
  const open = useCallback((chatId?: string) => {
    setPlace({ chatId });
    window.history.pushState(null, '', chatAddress(chatId));
  }, [setPlace]);
  /** The first message made this chat out of the page the person is on, so there is no way back to it. */
  const { details } = place;
  const becomes = useCallback((chatId?: string) => {
    setPlace({ chatId, details });
    window.history.replaceState(null, '', chatAddress(chatId, details));
  }, [setPlace, details]);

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
