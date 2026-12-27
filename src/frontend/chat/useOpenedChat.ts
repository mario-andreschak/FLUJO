import { useCallback, useEffect, useEffectEvent, useMemo } from 'react';
import { useKeyedState } from '@/frontend/hooks/useKeyedState';
import { useSearchOf, writeAddress } from '@/frontend/hooks/useSearchOf';
import { ANSWER_OF, answererOfLink, AT_MESSAGE, CHAT_PAGES, chatAddress, DETAILS, isChatPage, meetingOfLink, startOfLink } from '@/frontend/utils/chatAddresses';
import type { ChatSetup } from '@/shared/types/chatPage';
import { NEW_CHAT } from './store';
import { useChatActions } from './store/react';

export interface OpenedPlace {
  chatId?: string;
  /** A link leads to this message. */
  messageId?: string;
  /** What the details show at first: one of their parts, or the connected chats. */
  details?: string;
  /** The address came from an action that asked to open Details, rather than a link somebody followed. */
  opensDetails?: boolean;
}

/** Whom a link to a new meeting brings along, if anybody. */
export type MeetingOfLink = NonNullable<ReturnType<typeof meetingOfLink>> & Pick<ChatSetup, 'folder'>;

/** The chat the address names, and the ways to another one. `onMeeting`: a link begins a meeting. */
export function useOpenedChat({ onMeeting }: { onMeeting: (meeting: MeetingOfLink) => void }) {
  const { areKept, ask, changeDraft, findAnswerOf, getState } = useChatActions();
  const params = useSearchOf(...CHAT_PAGES);
  const named = useMemo((): OpenedPlace => ({
    chatId: params.get('conversation') ?? undefined,
    messageId: params.get(AT_MESSAGE) ?? undefined,
    details: params.get(DETAILS) ?? undefined,
    opensDetails: typeof window !== 'undefined' && window.history.state?.opensDetails === true,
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

  /** Shows a chat, at a message when there is one, or without one the page for a new chat. */
  const open = useCallback((chatId?: string, messageId?: string, details?: string) => {
    const opensDetails = details !== undefined;
    setPlace({ chatId, messageId, details, opensDetails });
    writeAddress('pushState', chatAddress(chatId, { message: messageId, details }), { opensDetails });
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

  return { place, open, becomes };
}
