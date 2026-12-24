'use client';

import { useMemo } from 'react';
import { mattersOf, messagesAtTheEnd, withUploads } from '../store';
import { useChatActions, useChatStore } from '../store/react';
import { ReadingColumn } from './ReadingColumn';
import type { ReadingColumnProps } from './types';

const nothing: ReadonlySet<string> = new Set();

type TalkOfChatProps =
  & Pick<ReadingColumnProps, 'ref' | 'helpers' | 'renderSlot' | 'renderStep' | 'onReadHelper' | 'onAction'>
  & { chatId: string };

/** The reading column of an opened chat, with what the store knows about it. */
export function TalkOfChat({ chatId, onAction, ...rest }: TalkOfChatProps) {
  const store = useChatActions();
  const chat = useChatStore(state => state.chats.get(chatId));
  const unfolded = useChatStore(state => state.unfolded.get(chatId)) ?? nothing;
  const matters = useChatStore(state => mattersOf(state, chatId));
  const uploads = useChatStore(state => state.uploads);
  const own = useMemo(
    () => chat && messagesAtTheEnd(chat).map(message => withUploads(message, uploads)),
    [chat, uploads],
  );
  const actions = useMemo(() => ({
    onReadBefore: (messageId: string) => void store.readBefore(chatId, messageId),
    onReadAfter: (messageId: string) => void store.readAfter(chatId, messageId),
    onReadAround: (messageId: string) => void store.readAround(chatId, messageId),
    onReadNewest: () => void store.readNewest(chatId),
    onKeepPages: (pages: ReadingColumnProps['pages']) => store.keepPages(chatId, pages),
    onPlace: (place: ReadingColumnProps['place']) => store.setReadingPlace(chatId, place),
    onUnfold: (id: string, open: boolean) => store.unfold(chatId, id, open),
    onAction: ((action, messageId) => {
      if (action === 'try-again') void store.tryAgain(chatId, messageId);
      else onAction(action, messageId);
    }) satisfies ReadingColumnProps['onAction'],
  }), [store, chatId, onAction]);
  if (!chat || (!chat.setup && !own?.length)) return null;
  return (
    <ReadingColumn
      {...rest}
      {...actions}
      key={`${chatId} ${chat.setup ? 'loaded' : 'new'}`}
      pages={chat.pages}
      open={chat.open}
      run={chat.run}
      stopping={chat.stopping}
      own={own}
      matters={matters}
      seen={chat.seen}
      place={store.readingPlace(chatId)}
      unfolded={unfolded}
      folder={chat.setup?.folder?.path}
    />
  );
}
