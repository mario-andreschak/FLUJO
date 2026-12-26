'use client';

import type { ReactNode } from 'react';
import sortBy from 'lodash/sortBy';
import uniqBy from 'lodash/uniqBy';
import { Typography } from '@mui/material';
import { ItemRow, QuietButton, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { nameOfRow } from '@/frontend/utils/waitingWords';
import {
  chatGroupOf, chatNameOf, chatStateOf, compareChats, isInChatList, type ConversationListItem, type Matter,
} from '@/shared/types/chatPage';
import { sayStep } from '@/shared/utils/stepLineOf';
import type { ChatPageState } from '../store';
import { useChatStore } from '../store/react';
import styles from './Setup.module.css';

/** More would turn the first page into a list, and the list stands beside it. */
const AT_MOST = 3;

/** The oldest question of each chat. As in the list, an archived chat waits quietly. */
const chatsThatAsk = ({ matters, rows }: ChatPageState): Matter[] => {
  const isInList = (row: ConversationListItem | undefined) => row === undefined || isInChatList(row, {});
  const open = [...matters.values()].filter(({ answeredAt, chat }) => answeredAt === undefined && isInList(rows.get(chat)));
  return uniqBy(sortBy(open, [({ kind }) => kind === 'note', 'askedAt']), 'chat');
};

/** The chats the whole list has under "Working", whatever it shows now. */
const chatsThatWork = ({ rows }: ChatPageState): ConversationListItem[] =>
  [...rows.values()].filter(row => isInChatList(row, {}) && chatGroupOf(row) === 'working').sort(compareChats);

/** At most three chats that wait for the person or go on without them. */
export function WhatGoesOn({ renderMatter, onOpenChat }: {
  renderMatter: (matter: Matter) => ReactNode;
  onOpenChat: (chatId: string) => void;
}) {
  const { t, tp } = useI18n();
  const asking = useChatStore(chatsThatAsk);
  const others = useChatStore(chatsThatWork).filter(({ id }) => !asking.some(({ chat }) => chat === id));
  const waiting = asking.slice(0, AT_MOST);
  const working = others.filter(row => chatStateOf(row) === 'working').slice(0, AT_MOST - waiting.length);
  const rows = useChatStore(state => state.rows);
  const titleOf = (matter: Matter) => nameOfRow(rows.get(matter.chat) ?? { title: chatNameOf(matter) }, t);
  const more = asking.length + others.length - waiting.length - working.length;
  if (!waiting.length && !working.length) return null;

  return (
    <section aria-label={t('chat.start.goesOn')} className={styles.goesOn} data-cards>
      {waiting.map(matter => (
        <div key={matter.id} role="group" aria-label={titleOf(matter)}>
          <QuietButton size="small" onClick={() => onOpenChat(matter.chat)}>{titleOf(matter)}</QuietButton>
          {renderMatter(matter)}
        </div>
      ))}
      {working.map(row => (
        <ItemRow
          key={row.id}
          primary={row.title}
          secondary={<StatusLabel state="working" label={t('chat.start.working')} detail={row.activity && sayStep(row.activity, t, true)} />}
          onSelect={() => onOpenChat(row.id)}
        />
      ))}
      {more > 0 && (
        <Typography variant="body2" color="textSecondary" className={styles.note}>{tp('chat.start.more', more)}</Typography>
      )}
    </section>
  );
}
