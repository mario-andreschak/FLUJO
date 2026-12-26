'use client';

import { useMemo, type ReactNode } from 'react';
import isEqual from 'lodash/isEqual';
import orderBy from 'lodash/orderBy';
import sortBy from 'lodash/sortBy';
import uniqBy from 'lodash/uniqBy';
import { Typography } from '@mui/material';
import { ItemRow, QuietButton, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { CHATS_THAT_FAILED, CHATS_THAT_NEED_YOU } from '@/frontend/utils/chatAddresses';
import { nameOfRow } from '@/frontend/utils/waitingWords';
import {
  chatNameOf, chatNewsAt, chatOfEnd, chatStateOf, compareChats, isInChatList, isNewFailure, isOwnChat, matterOfEnd, placeOfMatter, troubleOf,
  type ConversationListItem, type Matter,
} from '@/shared/types/chatPage';
import { FailedChats } from './FailedChats';
import { secondLineOf } from './list/rowFacts';
import { useFocusIsHere, useHeld, usePointerIsHere } from './list/useHeld';
import { putAway, type ChatPageState } from './store';
import { useChatActions, useChatStore } from './store/react';
import { useStartOfToday } from './store/timeWords';
import { DecisionCard } from './talk/cards/DecisionCard';
import { MatterCard } from './talk/cards/MatterCard';
import { matterOfRow } from './talk/cards/useEndedCard';
import styles from './Start.module.css';

/** More would turn the first page into a list, and the list stands beside it. */
const AT_MOST = 3;

const nothingToSay = { folder: false, archived: false };

/** The first question of each chat, in the order of the list. As there, an archived chat waits quietly. */
const chatsThatAsk = ({ matters, rows }: ChatPageState): Matter[] => {
  const isListed = (row: ConversationListItem | undefined) => row === undefined || isInChatList(row, {});
  const open = [...matters.values()].filter(({ id, chat, answeredAt }) =>
    answeredAt === undefined && chatOfEnd(id) === undefined && isListed(rows.get(chat)));
  const timeOf = ({ chat, askedAt }: Matter) => rows.has(chat) ? chatNewsAt(rows.get(chat)!) : askedAt;
  const isOthers = ({ chat, source, kind }: Matter) => rows.has(chat) ? !isOwnChat(rows.get(chat)!) : source === 'automation' || kind === 'missing';
  const isNote = ({ kind }: Matter) => kind === 'note';
  return orderBy(uniqBy(sortBy(open, [placeOfMatter, 'askedAt']), 'chat'), [isNote, isOthers, timeOf], ['asc', 'asc', 'desc']);
};

/** The chats of the whole list that are so, whatever it shows now. */
const chatsThat = (are: (row: ConversationListItem) => boolean) => ({ rows }: ChatPageState): ConversationListItem[] =>
  [...rows.values()].filter(row => isInChatList(row, {}) && are(row)).sort(compareChats);
const chatsThatFailed = chatsThat(isNewFailure);
const chatsThatWork = chatsThat(row => chatStateOf(row) === 'working');

/** Something waits for the person, so Start gives it all the room it has. */
export const hasSomethingToAnswer = (state: ChatPageState): boolean => chatsThatAsk(state).length > 0 || chatsThatFailed(state).length > 0;

interface Shown {
  asks: readonly Matter[];
  cards: readonly Matter[];
  /** A line says how many more ask. */
  hasMore: boolean;
  failed: readonly ConversationListItem[];
  /** The one that could not finish, or those that say why in the one card for all of them. */
  why: readonly ConversationListItem[];
  isOneForAll: boolean;
  work: readonly ConversationListItem[];
  working: readonly ConversationListItem[];
}

const oncePerTrouble = (failed: readonly ConversationListItem[]) => uniqBy(failed, row => troubleOf(row) ?? row.id);

function newestOf({ asks, failed, work }: Pick<Shown, 'asks' | 'failed' | 'work'>): Shown {
  return {
    asks, cards: asks.slice(0, AT_MOST), hasMore: asks.length > AT_MOST,
    failed, why: oncePerTrouble(failed).slice(0, AT_MOST), isOneForAll: failed.length > 1,
    work, working: work.slice(0, Math.max(0, AT_MOST - asks.length - Math.min(1, failed.length))),
  };
}

/** Those that stand here keep their places. One that is gone makes room for another one. */
function samePlaces<T extends { id: string }>(shown: readonly T[], all: readonly T[]): T[] {
  const stay = shown.flatMap(({ id }) => all.find(one => one.id === id) ?? []);
  return [...stay, ...all.filter(one => !stay.includes(one))].slice(0, shown.length);
}

/** While somebody is about to click here, what stands here stays, and nothing new comes above it but the first question. */
function held(shown: Shown, next: Shown): Shown {
  const cards = samePlaces(shown.cards, next.asks);
  const why = shown.isOneForAll ? samePlaces(shown.why, oncePerTrouble(next.failed)) : next.failed.filter(({ id }) => id === shown.why[0]?.id);
  const staysAsItIs = shown.why.length ? why.length > 0 : shown.working.length > 0;
  const isLast = !shown.why.length && !shown.working.length;
  return {
    ...next,
    ...(cards.length ? { cards, hasMore: shown.hasMore || isLast } : {}),
    ...(staysAsItIs ? { why, isOneForAll: shown.isOneForAll } : {}),
    ...(shown.working.length ? { working: samePlaces(shown.working, next.work) } : {}),
  };
}

/** At most three chats that wait for the person or go on without them, and in one card what could not finish. */
export function WhatGoesOn({ onOpenChat }: { onOpenChat: (chatId: string) => void }) {
  const i18n = useI18n();
  const { t, tp } = i18n;
  const today = useStartOfToday();
  const store = useChatActions();
  const pointer = usePointerIsHere();
  const focus = useFocusIsHere();
  const asks = useChatStore(chatsThatAsk);
  const failed = useChatStore(chatsThatFailed);
  const everyWork = useChatStore(chatsThatWork);
  const newest = useMemo(
    () => newestOf({ asks, failed, work: everyWork.filter(({ id }) => !asks.some(({ chat }) => chat === id)) }),
    [asks, failed, everyWork],
  );
  const { cards, hasMore, why, isOneForAll, work, working } = useHeld(newest, {
    held: pointer.isHere || focus.isHere, hold: held, isSame: isEqual,
  });
  const rows = useChatStore(state => state.rows);
  const matters = useChatStore(state => state.matters);
  if (!cards.length && !why.length && !working.length) return null;

  const under = (row: Pick<ConversationListItem, 'id' | 'title' | 'missing'>, card: ReactNode) => {
    const title = nameOfRow(row, t);
    return (
      <div key={row.id} role="group" aria-label={title}>
        <QuietButton size="small" onClick={() => onOpenChat(row.id)}><span className={styles.name}>{title}</span></QuietButton>
        {card}
      </div>
    );
  };
  const more = asks.length - cards.length;

  return (
    <section aria-label={t('chat.start.goesOn')} className={styles.goesOn} data-cards {...pointer.handlers} {...focus.handlers}>
      {cards.map(matter => under(rows.get(matter.chat) ?? { id: matter.chat, title: chatNameOf(matter) }, <MatterCard matter={matter} />))}
      {hasMore && more > 0 && <QuietButton size="small" href={CHATS_THAT_NEED_YOU}>{tp('chat.start.moreAsk', more)}</QuietButton>}
      {isOneForAll
        ? <FailedChats rows={failed} why={why} showAll={CHATS_THAT_FAILED} onOpenChat={onOpenChat} />
        : why.map(row => under(row, (
          <DecisionCard matter={matters.get(matterOfEnd(row.id)) ?? matterOfRow(row, t)} onPutAway={() => putAway(store, [row.id])} />
        )))}
      {working.map(row => (
        <ItemRow
          key={row.id}
          primary={row.title}
          secondary={<StatusLabel state="working" label={t('chat.start.working')} detail={secondLineOf(row, nothingToSay, today, i18n)} />}
          onSelect={() => onOpenChat(row.id)}
        />
      ))}
      {work.length > working.length && (
        <Typography variant="body2" color="textSecondary" className={styles.note}>
          {tp(working.length ? 'chat.start.moreWork' : 'chat.start.atWork', work.length - working.length)}
        </Typography>
      )}
    </section>
  );
}
