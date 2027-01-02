'use client';

import { Fragment, useCallback, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import isEqual from 'lodash/isEqual';
import ArrowDownwardRounded from '@mui/icons-material/ArrowDownwardRounded';
import { CutTextHint } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { waitsWords } from '@/frontend/utils/workWords';
import { useBatchedCallback } from '@/frontend/hooks/timing';
import { useLatest } from '@/frontend/hooks/useLatest';
import { isHeldBeforeItBegan } from '@/shared/chatRun';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatRun, Matter, MessagePage } from '@/shared/types/chatPage';
import { isFromPerson } from '@/shared/utils/talkTurns';
import type { OwnMessage, ReadingPlace } from '../store';
import { Announcer } from './Announcer';
import { DayMark } from './DayMark';
import { GapMark } from './GapMark';
import { farMessages } from './pageWindow';
import { TalkContext, type TalkContextValue } from './talkContext';
import { spokeBeforeEach } from './speaker';
import { daysBetween, firstNewMessage, newMessagesAfter, orderOf, shownMessages } from './talkMarks';
import { openWithout } from './stepGroups';
import { createTalkScroll, messageElement, type TalkScroll } from './talkScroll';
import { answersOf, idsAround, turnsOf } from './turns';
import { ToEnd } from './ToEnd';
import { TurnView } from './TurnView';
import { useTalkKeys } from './useTalkKeys';
import type { ReadingColumnProps, TalkTurn } from './types';
import styles from './ReadingColumn.module.css';

const ROOM_ABOVE = 16;
/** Leaves the line "New since your last visit" in view. */
const ROOM_FOR_MARK = 72;
const TELL_EVERY = 250;

function createTurnKeeper() {
  let turns: TalkTurn[] = [];
  return (pages: readonly MessagePage[], run?: ChatRun, matters?: readonly Matter[]) => {
    turns = turnsOf(pages, run, turns, matters);
    return turns;
  };
}

function makeTurnOfOwn({ clientId, text, files, skills, acceptedAt, to, writtenBy }: OwnMessage): TalkTurn {
  const request: FlujoChatMessage = {
    id: clientId, role: 'user', content: text, timestamp: acceptedAt, meetingTo: to, writtenBy,
    ...(skills?.length ? { skills: [...skills] } : {}),
    media: files?.map(({ name, mimeType, href, uri }) => ({
      type: mimeType?.startsWith('image/') ? 'image' as const : 'file' as const,
      ...(name ? { name } : {}),
      ...(mimeType && !mimeType.endsWith('/*') ? { mimeType } : {}),
      url: href ?? uri,
    })),
  };
  return {
    key: clientId, messages: [request], request, parts: [], hasBegin: true, hasEnd: true, live: false,
    isCounted: true, stepCount: 0, files: [], startedAt: acceptedAt, endedAt: acceptedAt,
  };
}

const turnsOfOwn = new WeakMap<OwnMessage, TalkTurn>();

function turnOfOwn(message: OwnMessage): TalkTurn {
  const turn = turnsOfOwn.get(message) ?? makeTurnOfOwn(message);
  turnsOfOwn.set(message, turn);
  return turn;
}

/** Another chat knows only what was asked there: its answer is found once the messages are here. */
function placeIn(turns: readonly TalkTurn[], { messageId, offset, isAnswer }: ReadingPlace): ReadingPlace {
  const { parts = [] } = (isAnswer && turns.find(({ request }) => request?.id === messageId)) || {};
  return { messageId: [...answersOf(parts)].at(-1) ?? messageId, offset };
}

/** The last message the person wrote. The beginning of a long turn need not be loaded. */
const lastAskedIn = (turns: readonly TalkTurn[]): string | undefined =>
  turns.findLast(({ request, hasBegin }) => request ? isFromPerson(request) : !hasBegin)?.key;

/** The talk of one chat. The page gives every chat a column of its own with `key`. */
export function ReadingColumn(props: ReadingColumnProps) {
  const {
    ref, chatId, pages, open, run, stopping = false, own, matters, seen, openedAt, isCatchingUp = false, place, unfolded, shownWork, folder, helpers,
    editor, readAloud, copied, askingAgain, onlyForward, versions, meeting, end, renderSlot, renderStep, onShowHelpers, onReadHelper, onOpenVersion, onUnfold, onAction,
  } = props;
  const i18n = useI18n();
  const { t, tp } = i18n;
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const scroll = useRef<TalkScroll>(undefined);
  const keysId = useId();

  const [keepTurns] = useState(createTurnKeeper);
  const isHeld = Boolean(own?.length) && isHeldBeforeItBegan(run);
  const loaded = useMemo(
    () => keepTurns(pages, isHeld ? undefined : run, matters?.filter(({ helper, chat }) => (helper ?? chat) === chatId)),
    [keepTurns, pages, run, isHeld, matters, chatId],
  );
  const turns = useMemo(() => own?.length ? [...loaded, ...own.map(turnOfOwn)] : loaded, [loaded, own]);
  const spokeBefore = useMemo(() => spokeBeforeEach(turns), [turns]);
  const isNewDay = useMemo(() => daysBetween(turns), [turns]);
  const live = isHeld ? turns.at(-1) : loaded.at(-1)?.live ? loaded.at(-1) : undefined;
  const hasEnd = pages.at(-1)?.after === undefined;
  const isWaiting = matters?.some(({ kind }) => kind !== 'note') ?? false;

  const [lastVisit] = useState(seen);
  const [firstNew, setFirstNew] = useState<string | null | undefined>(lastVisit ? undefined : null);
  if (firstNew === undefined) {
    const found = firstNewMessage(loaded, lastVisit!);
    if (found !== undefined && !(found === null && isCatchingUp)) setFirstNew(found);
  }
  const [firstPlace] = useState(() => isWaiting ? undefined : place && placeIn(loaded, place));
  const [isFollowing, setFollowing] = useState(true);
  const [lastSeen, setLastSeen] = useState(lastVisit?.messageId);
  const told = useRef<{ place?: ReadingPlace; seen?: string }>({ place: firstPlace, seen: lastVisit?.messageId });

  const latest = useLatest({ props, turns, hasBegin: pages[0]?.before === undefined, hasEnd, order: () => [...orderOf(turns).keys(), ...(open ? [open.id] : [])] });
  const tellNow = useCallback(() => {
    if (!scroll.current) return;
    const { props: { onPlace, onSeen }, order } = latest.current;
    const stands = scroll.current.place();
    if (!isEqual(stands, told.current.place)) onPlace(stands);
    told.current.place = stands;
    const now = scroll.current.lastSeen();
    const all = order();
    if (now === undefined || all.lastIndexOf(now) <= all.lastIndexOf(told.current.seen ?? '')) return;
    told.current.seen = now;
    setLastSeen(now);
    onSeen(now);
  }, [latest]);
  const tell = useBatchedCallback<void>(tellNow, TELL_EVERY);

  useLayoutEffect(() => {
    const lookAround = () => {
      const { props: current, turns: shown } = latest.current;
      const read = { before: current.onReadBefore, after: current.onReadAfter, around: current.onReadAround };
      for (const { side, messageId } of scroll.current!.wishes()) read[side](messageId);
      if (current.pages.length < 2 || scroll.current!.isSelecting()) return;
      const far = farMessages(current.pages, shown, scroll.current!.messagesInView());
      if (!far.size) return;
      const { opens, forgets } = openWithout(far, shown, current.unfolded);
      if (opens.length) current.onUnfold(opens, true);
      if (forgets.length) current.onUnfold(forgets, false);
      current.onLetGo(far);
    };
    const created = createTalkScroll(scroller.current!, content.current!, {
      hasBegin: () => latest.current.hasBegin,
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
      tellNow();
      created.stop();
      scroll.current = undefined;
    };
  }, [latest, tell, tellNow]);

  const unfoldWished = useCallback(() => {
    const { turns: shown, props: { unfolded: opened, onUnfold: openBlock } } = latest.current;
    const wished = scroll.current?.waitsFor();
    const closed = wished !== undefined && idsAround(shown, wished).find(id => !opened.has(id));
    if (closed) openBlock(closed, true);
  }, [latest]);
  const goTo = useCallback((messageId: string, offset = ROOM_ABOVE, isShown = false) => {
    if (!messageElement(content.current!, messageId)) latest.current.props.onReadAround(messageId);
    scroll.current?.goTo({ messageId, offset }, isShown);
    unfoldWished();
  }, [latest, unfoldWished]);
  const goToBeginning = useCallback(() => {
    if (!latest.current.hasBegin) latest.current.props.onReadFirst();
    scroll.current?.goToBeginning();
  }, [latest]);
  const goToEnd = useCallback(() => {
    if (!latest.current.hasEnd) latest.current.props.onReadNewest();
    scroll.current?.goToEnd();
  }, [latest]);
  const lastAsked = useMemo(() => lastAskedIn(turns), [turns]);
  const looksForLast = useRef(false);
  const goToLastAsked = () => {
    if (hasEnd) goTo(lastAsked!, ROOM_ABOVE, true);
    else {
      looksForLast.current = true;
      goToEnd();
    }
  };
  useLayoutEffect(() => {
    if (!hasEnd || !looksForLast.current) return;
    looksForLast.current = false;
    if (lastAsked) goTo(lastAsked, ROOM_ABOVE, true);
  }, [hasEnd, lastAsked, goTo]);
  const places = [
    ...(lastAsked || !hasEnd ? [{ name: 'chat.talk.toMyLast' as const, go: goToLastAsked }] : []),
    { name: 'chat.talk.toBeginning' as const, go: goToBeginning },
  ];
  const edge = useTalkKeys(content, { Home: goToBeginning, End: goToEnd });
  useImperativeHandle(ref, () => ({ goTo: messageId => goTo(messageId, ROOM_ABOVE, true), goToBeginning, goToEnd }), [goTo, goToBeginning, goToEnd]);

  const [cameBack] = useState(isCatchingUp);
  const [asksAtFirst] = useState(isWaiting);
  useLayoutEffect(() => {
    if (firstPlace) goTo(firstPlace.messageId, firstPlace.offset);
  }, [firstPlace, goTo]);
  useLayoutEffect(() => {
    if (!firstNew || firstPlace || asksAtFirst || !scroll.current!.isFollowing()) return;
    if (cameBack || !scroll.current!.hasShownEnd()) goTo(firstNew, ROOM_FOR_MARK);
  }, [firstNew, firstPlace, asksAtFirst, cameBack, goTo]);

  useLayoutEffect(() => {
    scroll.current?.settle();
    unfoldWished();
  }, [turns, matters, unfolded, unfoldWished]);

  const sentNow = own?.findLast(message => message.state === 'sending')?.clientId;
  const [sentBefore] = useState(sentNow);
  useLayoutEffect(() => {
    if (sentNow !== undefined && sentNow !== sentBefore) goToEnd();
  }, [sentNow, sentBefore, goToEnd]);

  const talk = useMemo<TalkContextValue>(() => ({
    unfolded, shownWork, folder, helpers, editor, readAloud, copied, askingAgain, onlyForward, versions, meeting, renderSlot, renderStep, onShowHelpers, onReadHelper,
    onAction,
    onOpenVersion(chat, messageId, answer) {
      const from = answer && messageElement(content.current!, answer);
      onOpenVersion?.(chat, messageId, from ? from.getBoundingClientRect().top - scroller.current!.getBoundingClientRect().top : undefined);
    },
    onUnfold(ids, isOpen) {
      scroll.current?.hold();
      onUnfold(ids, isOpen);
    },
  }), [
    unfolded, shownWork, folder, helpers, editor, readAloud, copied, askingAgain, onlyForward, versions, meeting, renderSlot, renderStep, onShowHelpers, onReadHelper,
    onOpenVersion, onAction, onUnfold,
  ]);

  const written = useMemo(
    () => hasEnd ? loaded.slice(-2).flatMap(shownMessages).filter(message => message.role === 'assistant') : undefined,
    [loaded, hasEnd],
  );
  const news = isFollowing || lastSeen === undefined ? undefined : newMessagesAfter(loaded, lastSeen, live ? open : undefined, lastVisit ? undefined : openedAt);
  const state = live && stopping ? 'stopping' : isWaiting ? 'waiting' : !live ? 'done' : run?.retryAt ? 'retry' : run?.waitsFor ?? 'working';
  const mark = useMemo(() => firstNew && {
    messageId: firstNew,
    element: <div role="listitem" className={styles.newSince}>{t('chat.talk.newSince')}</div>,
  }, [firstNew, t]);

  return (
    <TalkContext value={talk}>
      <div className={styles.column}>
        <span id={keysId} hidden>{t('chat.talk.keys')}</span>
        {turns.length > 0 && <span {...edge.before} />}
        <div ref={scroller} className={styles.scroller} tabIndex={-1} data-testid="talk-scroller" data-pictures onKeyDown={edge.onEdgeKey}>
          <div
            ref={content}
            className={styles.content}
            role="list"
            aria-label={t('chat.talk.messages')}
            aria-describedby={keysId}
            {...edge.keys}
          >
            {turns.map((turn, index) => (
              <Fragment key={turn.key}>
                {(turn.gapBefore ?? turns[index - 1]?.gapAfter) && (
                  <GapMark gap={turn.gapBefore ?? turns[index - 1].gapAfter!} />
                )}
                {isNewDay[index] && <DayMark at={turn.startedAt} />}
                <TurnView
                  turn={turn}
                  {...(turn === live ? { open, run } : {})}
                  isStopping={turn === live && stopping}
                  needsPerson={turn === live && isWaiting}
                  isFollowing={isFollowing}
                  own={own?.find(message => message.clientId === turn.key)}
                  spokeBefore={spokeBefore[index]}
                  mark={mark && turn.messages.some(message => message.id === mark.messageId) ? mark : undefined}
                />
              </Fragment>
            ))}
            {turns.at(-1)?.gapAfter && <GapMark gap={turns.at(-1)!.gapAfter!} />}
            {renderSlot && matters?.map(matter => (
              <div key={matter.id} role="listitem" className={styles.work}>
                {renderSlot({ kind: 'matter', id: matter.id, matter })}
              </div>
            ))}
            {end && <div role="listitem" className={styles.work}>{end}</div>}
          </div>
        </div>
        {turns.length > 0 && <span {...edge.after} />}
        {(!isFollowing || !hasEnd) && (
          <ToEnd
            places={places}
            aria-label={news || isWaiting ? undefined : t('chat.talk.toEnd')}
            aria-busy={isFollowing}
            onClick={() => {
              goToEnd();
              scroller.current?.focus({ preventScroll: true });
            }}
          >
            {isFollowing ? <span className={styles.ring} /> : <ArrowDownwardRounded />}
            {isWaiting ? t('chat.talk.state.waiting') : news ? tp('chat.talk.newMessages', news) : null}
          </ToEnd>
        )}
        <CutTextHint row={`.${styles.step}`} text={`.${styles.sentence}`} placement="bottom-start" />
        <Announcer
          written={written}
          open={live ? open : undefined}
          endedAt={loaded.at(-1)?.endedAt ?? 0}
          state={state}
          app={run?.app}
          name={run?.agent}
          why={run?.waitsFor === 'machine' && run.there ? waitsWords(run, i18n) : undefined}
        />
      </div>
    </TalkContext>
  );
}
