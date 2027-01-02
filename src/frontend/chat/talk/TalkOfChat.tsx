'use client';

import { useMemo } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useShownWork } from '@/frontend/hooks/useShownWork';
import { mattersOf, messagesAtTheEnd, problemId } from '../store';
import { useChatActions, useChatStore, useMeeting, useWithUploads } from '../store/react';
import { ReadingColumn } from './ReadingColumn';
import type { ReadingColumnProps } from './types';
import styles from './ReadingColumn.module.css';

const nothing: ReadonlySet<string> = new Set();

type TalkOfChatProps =
  & Pick<
    ReadingColumnProps,
    | 'ref' | 'openedAt' | 'helpers' | 'editor' | 'readAloud' | 'copied' | 'askingAgain' | 'end' | 'renderSlot' | 'renderStep' | 'onShowHelpers' | 'onReadHelper' | 'onOpenVersion' | 'onAction'
  >
  & { chatId: string };

/** The reading column of an opened chat, with what the store knows about it. */
export function TalkOfChat({ chatId, ...rest }: TalkOfChatProps) {
  const store = useChatActions();
  const chat = useChatStore(state => state.chats.get(chatId));
  const unfolded = useChatStore(state => state.unfolded.get(chatId)) ?? nothing;
  const matters = useChatStore(state => mattersOf(state, chatId));
  const hasProblem = useChatStore(state => state.problems.has(problemId('chat', chatId)));
  const own = useWithUploads(useChatStore(state => messagesAtTheEnd(state.chats.get(chatId))));
  const versions = useChatStore(state => state.rows.get(chatId)?.versions);
  const isMeeting = chat?.setup?.answerer.kind === 'meeting';
  const people = useMeeting(chatId)?.participants;
  const meeting = useMemo(
    () => isMeeting ? { pictureOf: (name: string) => people?.find(one => one.name === name)?.picture } : undefined,
    [isMeeting, people],
  );
  const { t } = useI18n();
  const [shownWork] = useShownWork();
  const actions = useMemo(() => ({
    onReadBefore: (messageId: string) => void store.readBefore(chatId, messageId),
    onReadAfter: (messageId: string) => void store.readAfter(chatId, messageId),
    onReadAround: (messageId: string) => void store.readAround(chatId, messageId),
    onReadFirst: () => void store.readFirst(chatId),
    onReadNewest: () => void store.readNewest(chatId),
    onLetGo: (messageIds: ReadonlySet<string>) => store.letGo(chatId, messageIds),
    onPlace: (place: ReadingColumnProps['place']) => store.setReadingPlace(chatId, place),
    onSeen: (messageId: string) => store.setLastSeen(chatId, messageId),
    onUnfold: (ids: string | readonly string[], open: boolean) => store.unfold(chatId, ids, open),
  }), [store, chatId]);
  if (!chat || (!chat.setup && !own.length)) {
    return hasProblem ? null : <p role="status" className={`${styles.loading} ${styles.late}`}>{t('chat.talk.loading')}</p>;
  }
  return (
    <ReadingColumn
      {...rest}
      {...actions}
      key={`${chatId} ${chat.setup ? 'loaded' : 'new'}`}
      chatId={chatId}
      pages={chat.pages}
      open={chat.open}
      run={isMeeting ? undefined : chat.run}
      stopping={chat.stopping}
      own={own}
      matters={matters}
      seen={store.lastSeen(chatId)}
      isCatchingUp={chat.catchingUp}
      place={store.readingPlace(chatId)}
      unfolded={unfolded}
      shownWork={shownWork}
      folder={chat.setup?.folder?.path}
      onlyForward={isMeeting || chat.setup?.answerer.kind === 'memory'}
      versions={versions}
      meeting={meeting}
    />
  );
}
