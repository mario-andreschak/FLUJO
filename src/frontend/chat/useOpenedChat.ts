import { useCallback, useEffect, useMemo } from 'react';
import { useSearchParams } from 'next/navigation';
import { useKeyedState } from '@/frontend/components/Chat/hooks/useKeyedState';
import { AT_MESSAGE, chatAddress, DETAILS, WITH_AGENT } from './addresses';
import { NEW_CHAT } from './store';
import { useChatActions } from './store/react';

export interface OpenedPlace {
  chatId?: string;
  /** A link leads to this message. */
  messageId?: string;
  /** What the details show at first: one of their parts, or `map` for the connected chats. */
  details?: string;
}

/** The chat the address names, and the ways to another one. */
export function useOpenedChat() {
  const { changeDraft } = useChatActions();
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
  const becomes = useCallback((chatId?: string) => {
    setPlace(({ details }) => ({ chatId, details }));
    window.history.replaceState(null, '', chatAddress(chatId));
  }, [setPlace]);
  return { place, open, becomes };
}
