'use client';

import { useMemo, useState, type FocusEvent, type ReactNode } from 'react';
import isEqual from 'lodash/isEqual';
import orderBy from 'lodash/orderBy';
import sortBy from 'lodash/sortBy';
import uniqBy from 'lodash/uniqBy';
import { Typography } from '@mui/material';
import { ItemRow, QuietButton, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { CHATS_THAT_NEED_YOU } from '@/frontend/utils/chatAddresses';
import { nameOfRow } from '@/frontend/utils/waitingWords';
import {
  chatNameOf, chatNewsAt, chatOfEnd, chatStateOf, compareChats, isInChatList, isNewFailure, matterOfEnd, type ConversationListItem, type Matter,
} from '@/shared/types/chatPage';
import { sayStep } from '@/shared/utils/stepLineOf';
import { useHeld, usePointerIsHere } from '../list/useHeld';
import type { ChatPageState } from '../store';
import { useChatStore } from '../store/react';
import { matterOfRow } from '../talk/cards/useEndedCard';
import { FailedChats } from './FailedChats';
import styles from './Setup.module.css';

/** More would turn the first page into a list, and the list stands beside it. */
const AT_MOST = 3;

/** The oldest question of each chat, in the order of the list. As there, an archived chat waits quietly. */
const chatsThatAsk = ({ matters, rows }: ChatPageState): Matter[] => {
  const isInList = (row: ConversationListItem | undefined) => row === undefined || isInChatList(row, {});
  const open = [...matters.values()].filter(({ id, answeredAt, chat }) =>
    answeredAt === undefined && chatOfEnd(id) === undefined && isInList(rows.get(chat)));
  const timeOf = ({ chat, askedAt }: Matter) => rows.has(chat) ? chatNewsAt(rows.get(chat)!) : askedAt;
  return orderBy(uniqBy(sortBy(open, 'askedAt'), 'chat'), timeOf, 'desc');
};

/** The chats of the whole list that are so, whatever it shows now. */
const chatsThat = (are: (row: ConversationListItem) => boolean) => ({ rows }: ChatPageState): ConversationListItem[] =>
  [...rows.values()].filter(row => isInChatList(row, {}) && are(row)).sort(compareChats);
const chatsThatFailed = chatsThat(isNewFailure);
const chatsThatWork = chatsThat(row => chatStateOf(row) === 'working');

interface Cards {
  all: readonly Matter[];
  shown: readonly Matter[];
}

/** The cards that stand here stay, as long as they ask. One that was answered makes room for another one. */
function heldCards({ shown }: Cards, { all }: Cards): Cards {
  const ids = shown.map(({ id }) => id);
  const stay = ids.flatMap(id => all.find(matter => matter.id === id) ?? []);
  return { all, shown: [...stay, ...all.filter(({ id }) => !ids.includes(id))].slice(0, shown.length) };
}

/** At most three chats that wait for the person or go on without them, and in one card what could not finish. */
export function WhatGoesOn({ renderMatter, onOpenChat }: {
  renderMatter: (matter: Matter) => ReactNode;
  onOpenChat: (chatId: string) => void;
}) {
  const { t, tp } = useI18n();
  const pointer = usePointerIsHere();
  const [hasFocus, setHasFocus] = useState(false);
  const all = useChatStore(chatsThatAsk);
  const newest = useMemo<Cards>(() => ({ all, shown: all.slice(0, AT_MOST) }), [all]);
  const { shown: waiting } = useHeld(newest, { held: pointer.isHere || hasFocus, hold: heldCards, isSame: isEqual });
  const failed = useChatStore(chatsThatFailed);
  const work = useChatStore(chatsThatWork).filter(({ id }) => !all.some(({ chat }) => chat === id));
  const working = work.slice(0, Math.max(0, AT_MOST - waiting.length - Math.min(1, failed.length)));
  const rows = useChatStore(state => state.rows);
  const matters = useChatStore(state => state.matters);
  if (!all.length && !failed.length && !working.length) return null;

  const card = (matter: Matter) => {
    const title = nameOfRow(rows.get(matter.chat) ?? { title: chatNameOf(matter) }, t);
    return (
      <div key={matter.id} role="group" aria-label={title}>
        <QuietButton size="small" onClick={() => onOpenChat(matter.chat)}>{title}</QuietButton>
        {renderMatter(matter)}
      </div>
    );
  };

  return (
    <section
      aria-label={t('chat.start.goesOn')}
      className={styles.goesOn}
      data-cards
      {...pointer.handlers}
      onFocus={() => setHasFocus(true)}
      onBlur={(event: FocusEvent) => setHasFocus(event.currentTarget.contains(event.relatedTarget))}
    >
      {waiting.map(card)}
      {all.length > waiting.length && (
        <QuietButton size="small" href={CHATS_THAT_NEED_YOU}>{tp('chat.start.moreAsk', all.length - waiting.length)}</QuietButton>
      )}
      {failed.length === 1 && card(matters.get(matterOfEnd(failed[0].id)) ?? matterOfRow(failed[0], ['retry', 'put-away'], t))}
      {failed.length > 1 && <FailedChats rows={failed} showAll={CHATS_THAT_NEED_YOU} onOpenChat={onOpenChat} />}
      {working.map(row => (
        <ItemRow
          key={row.id}
          primary={row.title}
          secondary={<StatusLabel state="working" label={t('chat.start.working')} detail={row.activity && sayStep(row.activity, t, true)} />}
          onSelect={() => onOpenChat(row.id)}
        />
      ))}
      {work.length > working.length && (
        <Typography variant="body2" color="textSecondary" className={styles.note}>{tp('chat.start.moreWork', work.length - working.length)}</Typography>
      )}
    </section>
  );
}
