'use client';

import type { ReactNode } from 'react';
import { Typography } from '@mui/material';
import { ItemRow, QuietButton, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatNameOf, chatStateOf, type ConversationListItem, type Matter } from '@/shared/types/chatPage';
import { sayStep } from '@/shared/utils/stepLineOf';
import type { ChatPageState } from '../store';
import { useChatStore } from '../store/react';
import styles from './Setup.module.css';

/** More would turn the first page into a list, and the list stands beside it. */
const AT_MOST = 3;

const openMatters = ({ matters }: ChatPageState): Matter[] => [...matters.values()].filter(({ answeredAt }) => answeredAt === undefined);
const longestWaitingFirst = (state: ChatPageState): Matter[] =>
  openMatters(state).sort((left, right) => left.askedAt - right.askedAt).slice(0, AT_MOST);

const workingChats = ({ rows, list }: ChatPageState): ConversationListItem[] => list.order
  .slice(0, list.needsYou + list.working)
  .flatMap(id => rows.get(id) ?? [])
  .filter(row => chatStateOf(row) === 'working')
  .slice(0, AT_MOST);

/** At most three things that wait for the person or go on without them. */
export function WhatGoesOn({ renderMatter, onOpenChat }: {
  renderMatter: (matter: Matter) => ReactNode;
  onOpenChat: (chatId: string) => void;
}) {
  const { t, tp } = useI18n();
  const waiting = useChatStore(longestWaitingFirst);
  const working = useChatStore(workingChats).slice(0, AT_MOST - waiting.length);
  const rows = useChatStore(state => state.rows);
  const titleOf = (matter: Matter) => rows.get(matter.chat)?.title || chatNameOf(matter);
  const total = useChatStore(state => openMatters(state).length + state.list.working);
  const more = total - waiting.length - working.length;
  if (!waiting.length && !working.length) return null;

  return (
    <section aria-label={t('chat.start.goesOn')} className={styles.goesOn}>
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
