'use client';

import { Fragment, memo, useMemo, useState, type ReactNode } from 'react';
import compact from 'lodash/compact';
import partition from 'lodash/partition';
import { changeTime } from '@/frontend/components/MachineChanges/changeWords';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useDuration } from '@/frontend/hooks/useDuration';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatRun } from '@/shared/types/chatPage';
import type { OwnMessage } from '../store';
import { DayMark } from './DayMark';
import { daysWithin } from './days';
import { MessageView } from './MessageView';
import { saysSomething } from './messageContent';
import { nameOfWriter, namesAbove } from './speaker';
import { FoldLine, LastSteps, Steps, useUnfold } from './Steps';
import { useTalk } from './talkContext';
import { answersOf, canFold, idsToOpen, stepsOf } from './turns';
import type { TalkPart, TalkSlot, TalkTurn } from './types';
import styles from './ReadingColumn.module.css';

/** The turn was opened, or a block of it while the agent worked. */
function idsOfWork(turn: TalkTurn): string[] {
  return [turn.key, ...turn.parts.flatMap(part => part.kind === 'steps' ? [part.id] : [])];
}

/** Whoever wants to see everything finds the work opened, and closes what they do not want to see. */
function useOpenedWork(turn: TalkTurn): [isOpen: boolean, toggle: () => void] {
  const { unfolded, shownWork, onUnfold } = useTalk();
  const unfold = useUnfold(idsOfWork(turn));
  if (shownWork !== 'everything') return unfold;
  const closed = `closed:${turn.key}`;
  const isOpen = !unfolded.has(closed);
  return [isOpen, () => onUnfold(closed, isOpen)];
}

function WorkLine({ turn, isOpen, onToggle }: { turn: TalkTurn; isOpen: boolean; onToggle: () => void }) {
  const { t, tp, formatNumber } = useI18n();
  const duration = useDuration();
  const { stepCount, files, isCounted } = turn;
  const took = turn.endedAt - turn.startedAt;
  const changedFiles = files.filter(({ back }) => back === undefined).length;
  return (
    <FoldLine isOpen={isOpen} onToggle={onToggle}>
      {[
        ...(isCounted && took >= 1000 ? [t('chat.talk.worked', { duration: duration(took) })] : []),
        isCounted ? tp('chat.talk.stepCount', stepCount) : t('chat.talk.stepsAtLeast', { count: formatNumber(stepCount) }),
        ...(changedFiles ? [tp('chat.talk.filesChanged', changedFiles)] : []),
      ].join(' · ')}
    </FoldLine>
  );
}

const isWaiting = ({ retryAt, waitsFor }: ChatRun) => retryAt !== undefined || waitsFor !== undefined;

/** In the work of an agent: its step, when it has several, and the AI that step asks. */
function whoWorks({ at, answeredBy }: ChatRun): string[] {
  return at && answeredBy?.kind === 'agent' ? compact([answeredBy.steps?.[at.step], at.ai]) : [];
}

/** What the AI does when no step and no text says it. */
function WorkNow({ run, isStopping, isAfterText }: { run: ChatRun; isStopping: boolean; isAfterText: boolean }) {
  const { t, formatDate } = useI18n();
  const words = () => {
    if (isStopping) return t('chat.talk.stopping');
    if (run.retryAt) return t('chat.talk.retry', { time: changeTime(run.retryAt, formatDate) });
    if (run.automation) return t('chat.talk.state.automationNamed', { name: run.automation });
    return run.waitsFor ? t(`chat.talk.state.${run.waitsFor}`, { app: run.app ?? '' }) : [...whoWorks(run), t('chat.talk.thinking')].join(' · ');
  };
  return (
    <div
      role="listitem"
      className={`${styles.step} ${styles.now} ${isAfterText && !isStopping && !isWaiting(run) ? styles.late : ''}`}
    >
      <span className={styles.mark} aria-hidden="true"><span className={styles.ring} /></span>
      {words()}
    </div>
  );
}

interface TurnViewProps {
  turn: TalkTurn;
  /** The message being written in this turn. */
  open?: FlujoChatMessage;
  /** The work going on in this turn. */
  run?: ChatRun;
  isStopping: boolean;
  /** Something in this turn waits for the person. */
  needsPerson: boolean;
  /** The person sees the end grow. Someone who reads further up keeps the work open they may be reading in. */
  isFollowing: boolean;
  own?: OwnMessage;
  /** The name of who spoke last before this turn. */
  spokeBefore?: string;
  /** Stands above this message. */
  mark?: { messageId: string; element: ReactNode };
}

/** Cards that need nobody are lines of a list. */
const lines = new Set<TalkSlot['kind']>(['answered', 'workflow', 'team', 'checklist', 'summary', 'stand-in']);

function isLine(part: TalkPart): boolean {
  return part.kind === 'slot' && lines.has(part.slot.kind);
}

/** The to-do list stands below the text that is being written, as it does when the text is finished. */
function withText(parts: readonly TalkPart[], message: FlujoChatMessage, by: string | undefined): TalkPart[] {
  const [lists, others] = partition(parts, part => part.kind === 'slot' && part.slot.kind === 'checklist');
  return [...others, { kind: 'text', id: message.id, message, ...(by ? { by } : {}) }, ...lists];
}

export const TurnView = memo(function TurnView({
  turn, open, run, isStopping, needsPerson, isFollowing, own, spokeBefore, mark,
}: TurnViewProps) {
  const { shownWork, renderSlot } = useTalk();
  const [isOpen, toggle] = useOpenedWork(turn);
  const isOnlyAnswer = shownWork === 'answer';
  const [isFolded, setFolded] = useState(!turn.live);
  if (turn.live && isFolded) setFolded(false);
  if (!turn.live && !isFolded && isFollowing && !isOpen) setFolded(true);

  const steps = useMemo(() => stepsOf(turn), [turn]);
  const answers = useMemo(() => answersOf(turn.parts), [turn]);
  const isWriting = open !== undefined && saysSomething(open) && !turn.parts.some(part => part.id === open.id);
  const parts: readonly TalkPart[] = isWriting ? withText(turn.parts, open, nameOfWriter(run?.answeredBy, open)) : turn.parts;
  const lastSteps = parts.findLast(part => part.kind === 'steps');
  const isBusy = isWriting || needsPerson || steps.some(step => step.state === 'working');
  const saysNow = run !== undefined && (isStopping || run.waitsFor !== 'test') && (isStopping || isWaiting(run) || !isBusy);
  const isInWork = (part: TalkPart) => canFold(part) && !answers.has(part.id);
  const endsWithText = run !== undefined && parts.at(-1)?.kind === 'text';
  const shownParts = parts.filter(part => !isFolded || turn.stepCount === 0 || isOpen || !isInWork(part));
  const names = namesAbove(shownParts, spokeBefore);
  const days = daysWithin(shownParts, turn.startedAt);
  const workNow = saysNow && <WorkNow run={run} isStopping={isStopping} isAfterText={endsWithText} />;

  const show = (part: TalkPart): ReactNode => {
    if (part.kind === 'slot') return renderSlot?.(part.slot);
    if (part.kind === 'steps' && isOnlyAnswer && !isFolded) {
      return !saysNow && part === lastSteps && <Steps steps={part.steps.slice(-1)} />;
    }
    if (part.kind === 'steps') {
      return isFolded || (shownWork === 'everything' && isOpen)
        ? <Steps {...part} />
        : <LastSteps
            {...part}
            idsToOpen={idsToOpen(turn, part)}
            isLast={part === lastSteps}
            isThinking={saysNow && part === parts.findLast(({ kind }) => kind !== 'slot')}
          />;
    }
    const isAnswer = part.kind === 'text' && (isFolded ? !isInWork(part) : !turn.live && answers.has(part.id));
    return <MessageView message={part.message} as={isAnswer ? 'answer' : 'words'} isOpen={part.message === open} name={part.kind === 'text' ? part.by : undefined} isSameAsBefore={!names.has(part.id)} />;
  };

  return (
    <div data-turn={turn.key} data-folded={isFolded} className={styles.turn}>
      {turn.request && (
        <>
          {mark?.messageId === turn.request.id && mark.element}
          <MessageView message={turn.request} as="request" own={own} isHeld={run !== undefined} />
        </>
      )}
      {isFolded && turn.stepCount > 0 && (isOpen || !isOnlyAnswer) && (
        <div role="listitem" className={styles.work}><WorkLine turn={turn} isOpen={isOpen} onToggle={toggle} /></div>
      )}
      {shownParts.map(part => {
        const shown = show(part);
        const isMessage = part.kind === 'text' || part.kind === 'note';
        return shown && (
          <Fragment key={part.id}>
            {days.has(part.id) && <DayMark at={days.get(part.id)!} />}
            <div role={isMessage ? undefined : 'listitem'} className={isMessage ? undefined : isLine(part) ? styles.line : styles.work}>
              {mark?.messageId === part.id && mark.element}
              {shown}
            </div>
          </Fragment>
        );
      })}
      {endsWithText ? <div className={styles.below}>{workNow}</div> : workNow}
    </div>
  );
});
