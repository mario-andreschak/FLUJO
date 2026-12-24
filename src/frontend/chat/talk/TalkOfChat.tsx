'use client';

import { useMemo } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { mattersOf, messagesAtTheEnd, problemId, withUploads } from '../store';
import { useChatActions, useChatStore } from '../store/react';
import { ReadingColumn } from './ReadingColumn';
import type { ReadingColumnProps } from './types';
import styles from './ReadingColumn.module.css';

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
  const hasProblem = useChatStore(state => state.problems.has(problemId('chat', chatId)));
  const uploads = useChatStore(state => state.uploads);
  const { t } = useI18n();
  const outbox = chat?.outbox;
  const own = useMemo(
    () => outbox && messagesAtTheEnd({ outbox }).map(message => withUploads(message, uploads)),
    [outbox, uploads],
  );
  const actions = useMemo(() => ({
    onReadBefore: (messageId: string) => void store.readBefore(chatId, messageId),
    onReadAfter: (messageId: string) => void store.readAfter(chatId, messageId),
    onReadAround: (messageId: string) => void store.readAround(chatId, messageId),
    onReadNewest: () => void store.readNewest(chatId),
    onLetGo: (messageIds: ReadonlySet<string>) => store.letGo(chatId, messageIds),
    onPlace: (place: ReadingColumnProps['place']) => store.setReadingPlace(chatId, place),
    onSeen: (messageId: string) => store.setLastSeen(chatId, messageId),
    onUnfold: (id: string, open: boolean) => store.unfold(chatId, id, open),
    onAction: ((action, messageId) => {
      if (action === 'try-again') void store.tryAgain(chatId, messageId);
      else onAction(action, messageId);
    }) satisfies ReadingColumnProps['onAction'],
  }), [store, chatId, onAction]);
  if (!chat || (!chat.setup && !own?.length)) {
    return hasProblem ? null : <p role="status" className={`${styles.loading} ${styles.late}`}>{t('chat.talk.loading')}</p>;
  }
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
      seen={store.lastSeen(chatId)}
      isCatchingUp={chat.catchingUp}
      place={store.readingPlace(chatId)}
      unfolded={unfolded}
      folder={chat.setup?.folder?.path}
    />
  );
}
