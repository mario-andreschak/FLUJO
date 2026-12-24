'use client';

import { memo, useMemo, useState, type ReactNode } from 'react';
import partition from 'lodash/partition';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useDuration } from '@/frontend/hooks/useDuration';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatRun } from '@/shared/types/chatPage';
import type { OwnMessage } from '../store';
import { MessageView } from './MessageView';
import { saysSomething } from './messageContent';
import { FoldLine, LastSteps, Steps, useUnfold } from './Steps';
import { useTalk } from './talkContext';
import { answersOf, canFold, idsToOpen, stepsOf } from './turns';
import type { TalkPart, TalkSlot, TalkTurn } from './types';
import styles from './ReadingColumn.module.css';

/** The turn was opened, or a block of it while the agent worked. */
function idsOfWork(turn: TalkTurn): string[] {
  return [turn.key, ...turn.parts.flatMap(part => part.kind === 'steps' ? [part.id] : [])];
}

function WorkLine({ turn }: { turn: TalkTurn }) {
  const { t, tp, formatNumber } = useI18n();
  const duration = useDuration();
  const [isOpen, toggle] = useUnfold(idsOfWork(turn));
  const { stepCount, files, isCounted } = turn;
  const took = turn.endedAt - turn.startedAt;
  return (
    <FoldLine isOpen={isOpen} onToggle={toggle}>
      {[
        ...(isCounted && took >= 1000 ? [t('chat.talk.worked', { duration: duration(took) })] : []),
        isCounted ? tp('chat.talk.stepCount', stepCount) : t('chat.talk.stepsAtLeast', { count: formatNumber(stepCount) }),
        ...(files.length ? [tp('chat.talk.filesChanged', files.length)] : []),
      ].join(' · ')}
    </FoldLine>
  );
}

const isWaiting = ({ retryAt, waitsFor }: ChatRun) => retryAt !== undefined || waitsFor !== undefined;

/** What the AI does when no step and no text says it. */
function WorkNow({ run, isStopping, isAfterText }: { run: ChatRun; isStopping: boolean; isAfterText: boolean }) {
  const { t, formatDate } = useI18n();
  const words = () => {
    if (isStopping) return t('chat.talk.stopping');
    if (run.retryAt) return t('chat.talk.retry', { time: formatDate(run.retryAt, { hour: 'numeric', minute: '2-digit' }) });
    return t(run.waitsFor ? `chat.talk.state.${run.waitsFor}` : 'chat.talk.thinking');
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
  /** Stands above this message. */
  mark?: { messageId: string; element: ReactNode };
}

/** Cards that need nobody are lines of a list. */
const lines = new Set<TalkSlot['kind']>(['answered', 'workflow', 'team', 'checklist', 'summary']);

function isLine(part: TalkPart): boolean {
  return part.kind === 'slot' && lines.has(part.slot.kind);
}

/** The to-do list stands below the text that is being written, as it does when the text is finished. */
function withText(parts: readonly TalkPart[], message: FlujoChatMessage): TalkPart[] {
  const [lists, others] = partition(parts, part => part.kind === 'slot' && part.slot.kind === 'checklist');
  return [...others, { kind: 'text', id: message.id, message }, ...lists];
}

export const TurnView = memo(function TurnView({
  turn, open, run, isStopping, needsPerson, isFollowing, own, mark,
}: TurnViewProps) {
  const { unfolded, renderSlot } = useTalk();
  const isOpen = idsOfWork(turn).some(id => unfolded.has(id));
  const [isFolded, setFolded] = useState(!turn.live);
  if (turn.live && isFolded) setFolded(false);
  if (!turn.live && !isFolded && isFollowing && !isOpen) setFolded(true);

  const steps = useMemo(() => stepsOf(turn), [turn]);
  const answers = useMemo(() => answersOf(turn.parts), [turn]);
  const isWriting = open !== undefined && saysSomething(open) && !turn.parts.some(part => part.id === open.id);
  const parts: readonly TalkPart[] = isWriting ? withText(turn.parts, open) : turn.parts;
  const lastSteps = parts.findLast(part => part.kind === 'steps');
  const isBusy = isWriting || needsPerson || steps.some(step => step.state === 'working');
  const saysNow = run !== undefined && (isStopping || isWaiting(run) || !isBusy);
  const isInWork = (part: TalkPart) => canFold(part) && !answers.has(part.id);
  const endsWithText = run !== undefined && parts.at(-1)?.kind === 'text';
  const workNow = saysNow && <WorkNow run={run} isStopping={isStopping} isAfterText={endsWithText} />;

  const show = (part: TalkPart): ReactNode => {
    if (part.kind === 'slot') return renderSlot?.(part.slot);
    if (part.kind === 'steps') {
      return isFolded
        ? <Steps {...part} />
        : <LastSteps
            {...part}
            idsToOpen={idsToOpen(turn, part)}
            isLast={part === lastSteps}
            isThinking={saysNow && part === parts.findLast(({ kind }) => kind !== 'slot')}
          />;
    }
    const isAnswer = part.kind === 'text' && (isFolded ? !isInWork(part) : !turn.live && answers.has(part.id));
    return <MessageView message={part.message} as={isAnswer ? 'answer' : 'words'} isOpen={part.message === open} />;
  };

  return (
    <div data-turn={turn.key} data-folded={isFolded} className={styles.turn}>
      {turn.request && (
        <>
          {mark?.messageId === turn.request.id && mark.element}
          <MessageView message={turn.request} as="request" own={own} />
        </>
      )}
      {isFolded && turn.stepCount > 0 && (
        <div role="listitem" className={styles.work}><WorkLine turn={turn} /></div>
      )}
      {parts.filter(part => !isFolded || turn.stepCount === 0 || isOpen || !isInWork(part)).map(part => {
        const shown = show(part);
        const isMessage = part.kind === 'text' || part.kind === 'note';
        return shown && (
          <div key={part.id} role={isMessage ? undefined : 'listitem'} className={isMessage ? undefined : isLine(part) ? styles.line : styles.work}>
            {mark?.messageId === part.id && mark.element}
            {shown}
          </div>
        );
      })}
      {endsWithText ? <div className={styles.below}>{workNow}</div> : workNow}
    </div>
  );
});
