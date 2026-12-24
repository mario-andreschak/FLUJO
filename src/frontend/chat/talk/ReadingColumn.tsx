'use client';

import { Fragment, useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import ArrowDownwardRounded from '@mui/icons-material/ArrowDownwardRounded';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useBatchedCallback, useInterval } from '@/frontend/hooks/timing';
import { useLatest } from '@/frontend/hooks/useLatest';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { MessagePage } from '@/shared/types/chatPage';
import type { OwnMessage } from '../store';
import { Announcer } from './Announcer';
import { pageWindowOf } from './pageWindow';
import { TalkContext, type TalkContextValue } from './talkContext';
import { firstNewMessage, newMessagesAfter, orderOf, shownMessages } from './talkMarks';
import { createTalkScroll, messageElement, type TalkScroll } from './talkScroll';
import { turnsOf } from './turns';
import { TurnView } from './TurnView';
import type { ReadingColumnProps, TalkTurn } from './types';
import styles from './ReadingColumn.module.css';

const ROOM_ABOVE = 16;
const TELL_EVERY = 250;

function createTurnKeeper() {
  let turns: TalkTurn[] = [];
  return (pages: readonly MessagePage[], run: ReadingColumnProps['run']) => {
    turns = turnsOf(pages, run, turns);
    return turns;
  };
}

function turnOfOwn({ clientId, text, files, acceptedAt }: OwnMessage): TalkTurn {
  const request: FlujoChatMessage = {
    id: clientId, role: 'user', content: text, timestamp: acceptedAt,
    media: files?.map(({ name, mimeType, href, uri }) => ({
      type: mimeType?.startsWith('image/') ? 'image' as const : 'file' as const, name, mimeType, url: href ?? uri,
    })),
  };
  return {
    key: clientId, messages: [request], request, parts: [], hasBegin: true, hasEnd: true, live: false, afterGap: false,
    startedAt: acceptedAt, endedAt: acceptedAt,
  };
}

function DayMark({ at, today }: { at: number; today: string }) {
  const { t, formatDate } = useI18n();
  const day = new Date(at);
  const dayAfter = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  const isOtherYear = day.getFullYear() !== new Date(today).getFullYear();
  const name = day.toDateString() === today
    ? t('chat.talk.today')
    : dayAfter.toDateString() === today
      ? t('chat.talk.yesterday')
      : formatDate(at, { weekday: 'short', day: 'numeric', month: 'short', ...(isOtherYear ? { year: 'numeric' } : {}) });
  return <div role="listitem" className={styles.day}>{name}</div>;
}

/** The talk of one chat. The page gives every chat a column of its own with `key`. */
export function ReadingColumn(props: ReadingColumnProps) {
  const {
    ref, pages, open, run, stopping = false, own, matters, seen, place, unfolded, folder, helpers,
    editor, readAloud, copied, onlyForward, end, renderSlot, renderStep, onReadHelper, onUnfold, onAction,
  } = props;
  const { t, tp } = useI18n();
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const scroll = useRef<TalkScroll>(undefined);

  const [keepTurns] = useState(createTurnKeeper);
  const loaded = useMemo(() => keepTurns(pages, run), [keepTurns, pages, run]);
  const turns = useMemo(() => own?.length ? [...loaded, ...own.map(turnOfOwn)] : loaded, [loaded, own]);
  const live = loaded.at(-1)?.live ? loaded.at(-1) : undefined;
  const hasEnd = pages.at(-1)?.after === undefined;
  const isWaiting = Boolean(matters?.length);

  const [today, setToday] = useState(() => new Date().toDateString());
  useInterval(() => setToday(new Date().toDateString()), 60_000);

  const [lastVisit] = useState(seen?.messageId);
  const [firstNew, setFirstNew] = useState<string | null | undefined>(lastVisit === undefined ? null : undefined);
  if (firstNew === undefined) {
    const found = firstNewMessage(loaded, lastVisit!);
    if (found !== undefined) setFirstNew(found);
  }
  const [firstPlace] = useState(place);
  const [isFollowing, setFollowing] = useState(true);
  const [lastSeen, setLastSeen] = useState(lastVisit);

  const latest = useLatest({ props, turns, hasEnd, order: () => [...orderOf(turns).keys(), ...(open ? [open.id] : [])] });
  const tell = useBatchedCallback<void>(() => {
    if (!scroll.current) return;
    latest.current.props.onPlace(scroll.current.place());
    const now = scroll.current.lastSeen();
    const order = latest.current.order();
    setLastSeen(before =>
      now !== undefined && order.lastIndexOf(now) >= order.lastIndexOf(before ?? '') ? now : before);
  }, TELL_EVERY);

  useLayoutEffect(() => {
    const lookAround = () => {
      const current = latest.current;
      const window = pageWindowOf(current.props.pages, current.turns, scroll.current!.distances());
      window.before.forEach(current.props.onReadBefore);
      window.after.forEach(current.props.onReadAfter);
      if (window.kept.length < current.props.pages.length && !scroll.current!.isSelecting()) {
        current.props.onKeepPages(window.kept);
      }
    };
    const created = createTalkScroll(scroller.current!, content.current!, {
      hasEnd: () => latest.current.hasEnd,
      onFollowing: setFollowing,
      onMoved() {
        if (!scroll.current) return;
        lookAround();
        tell();
      },
    });
    scroll.current = created;
    return () => {
      created.stop();
      scroll.current = undefined;
    };
  }, [latest, tell]);

  const goTo = useCallback((messageId: string, offset = ROOM_ABOVE) => {
    if (!messageElement(content.current!, messageId)) latest.current.props.onReadAround(messageId);
    scroll.current?.goTo({ messageId, offset });
  }, [latest]);
  const goToEnd = useCallback(() => {
    if (!latest.current.hasEnd) latest.current.props.onReadNewest();
    scroll.current?.goToEnd();
  }, [latest]);
  useImperativeHandle(ref, () => ({ goTo, goToEnd }), [goTo, goToEnd]);

  useLayoutEffect(() => {
    if (firstPlace) goTo(firstPlace.messageId, firstPlace.offset);
    else if (firstNew && scroll.current?.isFollowing()) goTo(firstNew);
    else if (firstNew === undefined) latest.current.props.onReadAround(lastVisit!);
  }, [firstPlace, firstNew, goTo, lastVisit, latest]);

  useLayoutEffect(() => {
    scroll.current?.settle();
    const folded = scroll.current?.waitsFor();
    if (folded !== undefined && orderOf(turns).has(folded)) onUnfold(folded, true);
  }, [turns, matters, unfolded, onUnfold]);

  const sentNow = own?.findLast(message => message.state === 'sending')?.clientId;
  useLayoutEffect(() => {
    if (sentNow !== undefined) goToEnd();
  }, [sentNow, goToEnd]);

  const talk = useMemo<TalkContextValue>(() => ({
    unfolded, folder, helpers, editor, readAloud, copied, onlyForward, renderSlot, renderStep, onReadHelper, onAction,
    onUnfold(id, isOpen) {
      scroll.current?.hold();
      onUnfold(id, isOpen);
    },
  }), [
    unfolded, folder, helpers, editor, readAloud, copied, onlyForward, renderSlot, renderStep, onReadHelper, onAction, onUnfold,
  ]);

  const written = useMemo(
    () => loaded.slice(-2).flatMap(shownMessages).filter(message => message.role === 'assistant'),
    [loaded],
  );
  const news = isFollowing || lastSeen === undefined ? undefined : newMessagesAfter(loaded, lastSeen, live ? open : undefined);
  const state = isWaiting ? 'waiting' : !live ? 'done' : stopping ? 'stopping' : run?.retryAt ? 'retry' : 'working';
  const mark = useMemo(() => firstNew && {
    messageId: firstNew,
    element: <div role="listitem" className={styles.newSince}>{t('chat.talk.newSince')}</div>,
  }, [firstNew, t]);
  const loading = <div role="listitem" className={styles.day}>{t('chat.talk.loading')}</div>;

  return (
    <TalkContext value={talk}>
      <div className={styles.column}>
        <div ref={scroller} className={styles.scroller} tabIndex={-1} data-testid="talk-scroller">
          <div ref={content} className={styles.content} role="list" aria-label={t('chat.talk.messages')}>
            {pages[0]?.before !== undefined && loading}
            {turns.map((turn, index) => {
              const day = new Date(turn.startedAt).toDateString();
              const isNewDay = index === 0 || day !== new Date(turns[index - 1].startedAt).toDateString();
              return (
                <Fragment key={turn.key}>
                  {turn.afterGap && loading}
                  {isNewDay && <DayMark at={turn.startedAt} today={today} />}
                  <TurnView
                    turn={turn}
                    {...(turn === live ? { open, run } : {})}
                    isStopping={turn === live && stopping}
                    isWaiting={turn === live && isWaiting}
                    isFollowing={isFollowing}
                    own={own?.find(message => message.clientId === turn.key)}
                    mark={mark && turn.messages.some(message => message.id === mark.messageId) ? mark : undefined}
                  />
                </Fragment>
              );
            })}
            {!hasEnd && loading}
            {renderSlot && matters?.map(matter => (
              <div key={matter.id} role="listitem" className={styles.work}>
                {renderSlot({ kind: 'matter', id: matter.id, matter })}
              </div>
            ))}
            {end && <div role="listitem" className={styles.work}>{end}</div>}
          </div>
        </div>
        {!isFollowing && (
          <button
            type="button"
            className={styles.toEnd}
            aria-label={news ? undefined : t('chat.talk.toEnd')}
            onClick={() => {
              goToEnd();
              scroller.current?.focus({ preventScroll: true });
            }}
          >
            <ArrowDownwardRounded />
            {news ? tp('chat.talk.newMessages', news) : null}
          </button>
        )}
        <Announcer written={written} open={live ? open : undefined} state={state} />
      </div>
    </TalkContext>
  );
}
