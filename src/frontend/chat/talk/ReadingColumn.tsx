"use client";

import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ExecutionEvent } from '@/shared/types/execution/events';
import { pageWindowOf, talkPageBudgetBytes } from './pageWindow';
import { TurnView } from './TurnView';
import { turnsOf } from './turns';
import { useAnchoredTalkScroll } from './useAnchoredTalkScroll';
import { useSentenceAnnouncements } from './useSentenceAnnouncements';
import type { ReadingColumnProps, ReadingPlace, TalkPage, TalkTurn } from './types';
import styles from './ReadingColumn.module.css';

function uniqueMessages(pages: readonly TalkPage[]): FlujoChatMessage[] {
  const messages = new Map<string, FlujoChatMessage>();
  for (const page of pages) {
    for (const message of page.messages) messages.set(message.id, message);
  }
  return [...messages.values()].sort((left, right) => (
    left.timestamp - right.timestamp || left.id.localeCompare(right.id)
  ));
}

function uniqueEvents(
  pages: readonly TalkPage[],
  live: readonly ExecutionEvent[],
): ExecutionEvent[] {
  const events = new Map<string, ExecutionEvent>();
  for (const event of [...pages.flatMap(page => page.events ?? []), ...live]) {
    events.set(`${event.conversationId}:${event.seq}`, event);
  }
  return [...events.values()].sort((left, right) => (
    left.timestamp - right.timestamp || left.seq - right.seq
  ));
}

function textOf(message: FlujoChatMessage | undefined): string {
  if (!message) return '';
  if (typeof message.content === 'string') return message.content;
  if (!Array.isArray(message.content)) return '';
  return message.content.map(part => {
    if (!part || typeof part !== 'object') return '';
    const value = part as { text?: unknown };
    return typeof value.text === 'string' ? value.text : '';
  }).join('\n');
}

function pageForPlace(pages: readonly TalkPage[], place: ReadingPlace): string | undefined {
  return pages.find(page => page.messages.some(message => message.id === place.messageId))?.id;
}

function newTurnAfter(
  turns: readonly TalkTurn[],
  seenMessageId: string | undefined,
  seenAt: number | undefined,
): string | undefined {
  if (seenMessageId) {
    const seenIndex = turns.findIndex(turn => (
      turn.request?.id === seenMessageId || turn.answers.some(answer => answer.id === seenMessageId)
    ));
    return turns[seenIndex + 1]?.id;
  }
  return seenAt === undefined ? undefined : turns.find(turn => turn.startedAt > seenAt)?.id;
}

export function ReadingColumn({
  pages,
  openMessage,
  runEvents = [],
  seenMessageId,
  seenAt,
  initialReadingPlace,
  expandedWork,
  totalMessages,
  renderSlot,
  onLoadBefore,
  onLoadAfter,
  onReadingPlace,
  onToggleWork,
  onMessageAction,
}: ReadingColumnProps) {
  const { formatDate, t, tp } = useI18n();
  const [budget, setBudget] = useState(Number.MAX_SAFE_INTEGER);
  const [portalHost, setPortalHost] = useState<HTMLElement | null>(null);
  const [anchorPageId, setAnchorPageId] = useState(() => (
    initialReadingPlace
      ? pageForPlace(pages, initialReadingPlace)
      : pages.at(-1)?.id
  ));
  useTimeout(() => setBudget(talkPageBudgetBytes()), 0);
  useTimeout(() => setPortalHost(document.body), 0);

  const windowPages = useMemo(
    () => pageWindowOf(pages, anchorPageId, budget),
    [anchorPageId, budget, pages],
  );
  const messages = useMemo(() => {
    const stable = uniqueMessages(windowPages);
    if (!openMessage) return stable;
    return [...stable.filter(message => message.id !== openMessage.id), openMessage]
      .sort((left, right) => left.timestamp - right.timestamp || left.id.localeCompare(right.id));
  }, [openMessage, windowPages]);
  const events = useMemo(
    () => uniqueEvents(windowPages, runEvents),
    [runEvents, windowPages],
  );
  const turns = useMemo(
    () => turnsOf(messages, events),
    [events, messages],
  );

  const latestMessage = messages.at(-1);
  const contentKey = [
    windowPages.map(page => page.id).join(','),
    latestMessage?.id,
    textOf(latestMessage).length,
    events.at(-1)?.seq,
  ].join(':');
  const firstPage = windowPages[0];
  const lastPage = windowPages.at(-1);
  const handleReadingPlace = (place: ReadingPlace) => {
    setAnchorPageId(pageForPlace(pages, place));
    onReadingPlace?.(place);
  };
  const {
    scrollRef,
    contentRef,
    following,
    unseen,
    goToEnd,
    scrollProps,
  } = useAnchoredTalkScroll({
    contentKey,
    latestMessageId: latestMessage?.id,
    before: firstPage?.before,
    after: lastPage?.after,
    initialReadingPlace,
    onLoadBefore,
    onLoadAfter,
    onReadingPlace: handleReadingPlace,
  });
  const announcement = useSentenceAnnouncements(
    openMessage ? textOf(openMessage) : '',
  );
  const firstNewTurn = newTurnAfter(turns, seenMessageId, seenAt);

  return (
    <section className={styles.columnShell} data-testid="talk-column">
      <div
        ref={scrollRef}
        className={styles.scroll}
        data-testid="talk-scroll"
        tabIndex={0}
        aria-label={t('chat.talk.messages')}
        {...scrollProps}
      >
        <div
          ref={contentRef}
          className={styles.column}
          role="list"
          data-testid="talk-reading-column"
          aria-label={t('chat.talk.messages')}
          data-total-messages={totalMessages ?? messages.length}
        >
          {turns.map((turn, index) => {
            const day = new Date(turn.startedAt);
            const previousDay = index > 0 ? new Date(turns[index - 1].startedAt) : undefined;
            const showDay = !previousDay || day.toDateString() !== previousDay.toDateString();
            const today = new Date();
            const yesterday = new Date(today);
            yesterday.setDate(today.getDate() - 1);
            const label = day.toDateString() === today.toDateString()
              ? t('chat.talk.today')
              : day.toDateString() === yesterday.toDateString()
                ? t('chat.talk.yesterday')
                : formatDate(day, { weekday: 'short', day: 'numeric', month: 'short' });
            return (
              <div key={turn.id} role="presentation">
                {showDay && (
                  <div key="day" className={styles.dayMark} role="separator" aria-label={label}>
                    {label}
                  </div>
                )}
                {turn.id === firstNewTurn && (
                  <div key="new" className={styles.newSince} role="separator">
                    {t('chat.talk.newSince')}
                  </div>
                )}
                <TurnView
                  key="turn"
                  turn={turn}
                  openMessageId={openMessage?.id}
                  expanded={expandedWork?.has(turn.id)}
                  renderSlot={renderSlot}
                  onToggleWork={onToggleWork}
                  onMessageAction={onMessageAction}
                />
              </div>
            );
          })}
        </div>
      </div>
      {portalHost && !following && unseen > 0 && createPortal(
        <button type="button" className={styles.newButton} onClick={goToEnd}>
          ↓ {tp('chat.talk.newMessages', unseen)}
        </button>,
        portalHost,
      )}
      <div
        className={styles.liveAnnouncement}
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="talk-announcer"
      >
        {announcement}
      </div>
    </section>
  );
}

export default ReadingColumn;
