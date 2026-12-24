'use client';

import { memo, useMemo, useState, type ReactNode } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatRun } from '@/shared/types/chatPage';
import type { OwnMessage } from '../store';
import { MessageView } from './MessageView';
import { saysSomething } from './messageContent';
import { FoldLine, LastSteps, Steps, useDuration, useUnfold } from './Steps';
import { useTalk } from './talkContext';
import { answersOf, canFold, stepsOf } from './turns';
import type { TalkPart, TalkSlot, TalkTurn } from './types';
import styles from './ReadingColumn.module.css';

function filesOf(turn: TalkTurn): number {
  return new Set(turn.messages.flatMap(message => message.changedFiles ?? []).map(file => file.path)).size;
}

function WorkLine({ turn, steps }: { turn: TalkTurn; steps: number }) {
  const { t, tp } = useI18n();
  const duration = useDuration();
  const ids = [...turn.messages.map(message => message.id), ...stepsOf(turn).map(step => step.id)];
  const [isOpen, toggle] = useUnfold(ids);
  const took = turn.endedAt - turn.startedAt;
  const files = filesOf(turn);
  const isWhole = turn.hasBegin && turn.hasEnd;
  return (
    <FoldLine isOpen={isOpen} onToggle={toggle}>
      {[
        ...(isWhole && took >= 1000 ? [t('chat.talk.worked', { duration: duration(took) })] : []),
        isWhole ? tp('chat.talk.stepCount', steps) : t('chat.talk.stepsAtLeast', { count: steps }),
        ...(files ? [tp('chat.talk.filesChanged', files)] : []),
      ].join(' · ')}
    </FoldLine>
  );
}

/** What the AI does when no step and no text says it. */
function WorkNow({ run, isStopping }: { run: ChatRun; isStopping: boolean }) {
  const { t, formatDate } = useI18n();
  const words = isStopping
    ? t('chat.talk.stopping')
    : run.retryAt
      ? t('chat.talk.retry', { time: formatDate(run.retryAt, { hour: 'numeric', minute: '2-digit' }) })
      : t('chat.talk.thinking');
  return (
    <div role="listitem" className={`${styles.step} ${styles.now}`}>
      <span className={styles.mark} aria-hidden="true"><span className={styles.ring} /></span>
      {words}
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
  isWaiting: boolean;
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

export const TurnView = memo(function TurnView({
  turn, open, run, isStopping, isWaiting, isFollowing, own, mark,
}: TurnViewProps) {
  const { unfolded, renderSlot } = useTalk();
  const [isFolded, setFolded] = useState(!turn.live);
  if (turn.live && isFolded) setFolded(false);
  if (!turn.live && !isFolded && isFollowing) setFolded(true);

  const steps = useMemo(() => stepsOf(turn), [turn]);
  const answers = useMemo(() => answersOf(turn.parts), [turn]);
  const isOpen = [...turn.messages, ...steps].some(({ id }) => unfolded.has(id));
  const isWriting = open !== undefined && saysSomething(open) && !turn.parts.some(part => part.id === open.id);
  const parts: readonly TalkPart[] = isWriting
    ? [...turn.parts, { kind: 'text', id: open.id, message: open }]
    : turn.parts;
  const lastSteps = parts.findLast(part => part.kind === 'steps');
  const isBusy = isWriting || isWaiting || steps.some(step => step.state === 'working');
  const saysNow = run !== undefined && (isStopping || run.retryAt !== undefined || !isBusy);
  const isInWork = (part: TalkPart) => canFold(part) && !answers.has(part.id);

  const show = (part: TalkPart): ReactNode => {
    if (part.kind === 'slot') return renderSlot?.(part.slot);
    if (part.kind === 'steps') {
      return isFolded
        ? <Steps steps={part.steps} />
        : <LastSteps steps={part.steps} isLast={part === lastSteps} isThinking={saysNow && part === parts.findLast(({ kind }) => kind !== 'slot')} />;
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
      {isFolded && steps.length > 0 && (
        <div role="listitem" className={styles.work}><WorkLine turn={turn} steps={steps.length} /></div>
      )}
      {parts.filter(part => !isFolded || steps.length === 0 || isOpen || !isInWork(part)).map(part => {
        const shown = show(part);
        const isMessage = part.kind === 'text' || part.kind === 'note';
        return shown && (
          <div key={part.id} role={isMessage ? undefined : 'listitem'} className={isMessage ? undefined : isLine(part) ? styles.line : styles.work}>
            {mark?.messageId === part.id && mark.element}
            {shown}
          </div>
        );
      })}
      {saysNow && <WorkNow run={run} isStopping={isStopping} />}
    </div>
  );
});
