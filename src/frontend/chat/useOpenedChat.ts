import { useCallback, useEffect, useEffectEvent, useMemo, useState } from 'react';
import { useKeyedState } from '@/frontend/hooks/useKeyedState';
import { useSearchOf, writeAddress } from '@/frontend/hooks/useSearchOf';
import { ANSWER_OF, answererOfLink, AT_MESSAGE, CHAT_PAGES, chatAddress, CONNECTED_CHATS, DETAILS, isChatPage, meetingOfLink, startOfLink } from '@/frontend/utils/chatAddresses';
import { NEW_CHAT } from './store';
import { useChatActions } from './store/react';

export interface OpenedPlace {
  chatId?: string;
  /** A link leads to this message. */
  messageId?: string;
  /** What the details show at first: one of their parts, or the connected chats. */
  details?: string;
}

/** Whom a link to a new meeting brings along, if anybody. */
export type MeetingOfLink = NonNullable<ReturnType<typeof meetingOfLink>>;

/** The chat the address names, and the ways to another one. `onMeeting`: a link begins a meeting. */
export function useOpenedChat({ onMeeting }: { onMeeting: (meeting: MeetingOfLink) => void }) {
  const { areKept, ask, changeDraft, findAnswerOf, findConnected, getState } = useChatActions();
  const params = useSearchOf(...CHAT_PAGES);
  const named = useMemo((): OpenedPlace => ({
    chatId: params.get('conversation') ?? undefined,
    messageId: params.get(AT_MESSAGE) ?? undefined,
    details: params.get(DETAILS) ?? undefined,
  }), [params]);
  const [place, setPlace] = useKeyedState(params.toString(), named);

  const beginMeeting = useEffectEvent(onMeeting);
  useEffect(() => {
    const isNew = named.chatId === undefined;
    const answerer = isNew ? answererOfLink(params) : undefined;
    const meeting = isNew ? meetingOfLink(params) : undefined;
    if (!answerer && !meeting) return;
    if (answerer) {
      const { options: _ofAnotherOne, ...setup } = getState().drafts.get(NEW_CHAT)?.setup ?? {};
      const options = startOfLink(params);
      changeDraft(NEW_CHAT, { setup: { ...setup, answerer, ...(options ? { options } : {}) } });
    }
    if (meeting) beginMeeting(meeting);
    writeAddress('replaceState', chatAddress(undefined, { details: named.details }));
  }, [params, changeDraft, getState, named]);

  /** Shows a chat, or without one the page for a new chat. */
  const open = useCallback((chatId?: string) => {
    setPlace({ chatId });
    writeAddress('pushState', chatAddress(chatId));
  }, [setPlace]);
  /** The first message made this chat out of the page the person is on, so there is no way back to it. */
  const { chatId, details } = place;
  const becomes = useCallback((next?: string) => setPlace({ chatId: next, details }), [setPlace, details]);
  useEffect(() => {
    if (chatId === named.chatId) return undefined;
    let isHere = true;
    void areKept(chatId ?? NEW_CHAT).then(() => {
      if (isHere && isChatPage(window.location.pathname)) writeAddress('replaceState', chatAddress(chatId, { details }));
    });
    return () => { isHere = false; };
  }, [chatId, named, details, areKept]);

  const automation = place.chatId === undefined ? params.get(ANSWER_OF) : null;
  useEffect(() => {
    if (automation === null) return undefined;
    const left = new AbortController();
    ask(() => findAnswerOf(automation), { signal: left.signal }).then(chatId => { if (chatId !== undefined) becomes(chatId); }, () => undefined);
    return () => left.abort();
  }, [automation, ask, findAnswerOf, becomes]);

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
