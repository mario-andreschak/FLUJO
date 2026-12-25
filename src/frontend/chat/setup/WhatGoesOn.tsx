'use client';

import type { ReactNode } from 'react';
import { Typography } from '@mui/material';
import { ItemRow, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { askedBy, waitingWords } from '@/frontend/utils/waitingWords';
import { chatNameOf, chatStateOf, type ConversationListItem, type Matter } from '@/shared/types/chatPage';
import { sayStep } from '@/shared/utils/stepLineOf';
import type { ChatPageState } from '../store';
import { useChatStore } from '../store/react';
import { sayMachine, useStartOfToday } from '../store/timeWords';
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
  renderMatter?: (matter: Matter) => ReactNode;
  onOpenChat: (chatId: string) => void;
}) {
  const i18n = useI18n();
  const { t, tp } = i18n;
  const today = useStartOfToday();
  const waiting = useChatStore(longestWaitingFirst);
  const working = useChatStore(workingChats).slice(0, AT_MOST - waiting.length);
  const total = useChatStore(state => openMatters(state).length + state.list.working);
  const more = total - waiting.length - working.length;
  if (!waiting.length && !working.length) return null;

  return (
    <section aria-label={t('chat.start.goesOn')} className={styles.goesOn}>
      {waiting.map(matter => renderMatter ? <div key={matter.id}>{renderMatter(matter)}</div> : (
        <ItemRow
          key={matter.id}
          primary={chatNameOf(matter)}
          secondary={<StatusLabel state="needs-you" label={t('chat.start.needsYou')} detail={[waitingWords(askedBy(matter), t), matter.machine && sayMachine(matter.machine, today, i18n)].filter(Boolean).join(' · ')} />}
          onSelect={() => onOpenChat(matter.chat)}
        />
      ))}
      {working.map(row => (
        <ItemRow
          key={row.id}
          primary={row.title}
          secondary={<StatusLabel state="working" label={t('chat.start.working')} detail={row.activity && sayStep(row.activity, t)} />}
          onSelect={() => onOpenChat(row.id)}
        />
      ))}
      {more > 0 && (
        <Typography variant="body2" color="textSecondary" className={styles.note}>{tp('chat.start.more', more)}</Typography>
      )}
    </section>
  );
}
