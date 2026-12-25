'use client';

import { Fragment, memo, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { visuallyHidden } from '@mui/utils';
import CheckRounded from '@mui/icons-material/CheckRounded';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import CloseRounded from '@mui/icons-material/CloseRounded';
import RemoveRounded from '@mui/icons-material/RemoveRounded';
import { CutText } from '@/frontend/components/ui';
import { RichText } from '@/frontend/components/ui/RichText';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import { useDuration } from '@/frontend/hooks/useDuration';
import { refusalInWords } from '@/frontend/utils/mcpRefusalText';
import { sayStep, stepLineOf } from '@/shared/utils/stepLineOf';
import { GapMark } from './GapMark';
import { TalkContext, useTalk } from './talkContext';
import { turnsOf } from './turns';
import { textOf } from './messageContent';
import type { StepGap, TalkHelper, TalkStep } from './types';
import styles from './ReadingColumn.module.css';

const LAST_STEPS = 3;
const SECOND = 1000;

function Took({ step }: { step: TalkStep }) {
  const duration = useDuration();
  const [now, setNow] = useState(() => Date.now());
  const isWorking = step.state === 'working';
  useInterval(() => setNow(Date.now()), isWorking ? SECOND : null);
  const took = (isWorking ? now : step.endedAt ?? step.startedAt) - step.startedAt;
  return took >= SECOND ? <span className={styles.took}>{duration(took)}</span> : null;
}

const marks = {
  working: <span className={styles.ring} />,
  done: <CheckRounded />,
  failed: <CloseRounded className={styles.bad} />,
  stopped: <RemoveRounded />,
};

const StepRow = memo(function StepRow({ step }: { step: TalkStep }) {
  const { t } = useI18n();
  const { folder, unfolded, renderStep, onUnfold } = useTalk();
  const id = `step:${step.id}`;
  const canOpen = step.helpers.length > 0 || renderStep !== undefined;
  const isOpen = canOpen && unfolded.has(id);
  const refusal = step.state === 'failed' && step.result ? refusalInWords(textOf(step.result), t) : undefined;
  const sentence = stepLineOf({ ...step, helperName: step.helpers[0]?.name }, folder);
  const line = (
    <>
      <span className={styles.mark} aria-hidden="true">{marks[step.state]}</span>
      <CutText className={styles.sentence}>{sayStep(sentence, t, step.state === 'working')}</CutText>
      {step.state === 'working' && step.said && <CutText className={styles.lastLine}>{step.said}</CutText>}
      {step.state === 'working' && <span style={visuallyHidden}>{t('chat.talk.stepWorking')}</span>}
      {(step.state === 'failed' || step.state === 'stopped') && (
        <span className={styles.took}>{t(step.state === 'failed' ? 'chat.talk.stepFailed' : 'chat.talk.stepStopped')}</span>
      )}
      <Took step={step} />
      {canOpen && <ChevronRightRounded className={styles.chevron} />}
    </>
  );
  const className = step.state === 'working' ? `${styles.step} ${styles.now}` : styles.step;
  return (
    <li data-message={step.messageId && [step.messageId, step.result?.id].filter(Boolean).join(' ')}>
      {canOpen
        ? <button type="button" className={className} aria-expanded={isOpen} onClick={() => onUnfold(id, !isOpen)}>{line}</button>
        : <div className={className}>{line}</div>}
      {refusal && <p className={styles.helperName}>{refusal}</p>}
      {isOpen && (
        <div className={styles.inside}>
          {step.helpers.map(helper => (
            <HelperWork
              key={helper.chat}
              helper={helper}
              isNamed={step.helpers.length > 1}
              isWorking={step.state === 'working'}
            />
          ))}
          {renderStep?.(step)}
        </div>
      )}
    </li>
  );
});

function HelperWork({ helper: { chat, name }, isNamed, isWorking }: {
  helper: TalkHelper;
  isNamed: boolean;
  isWorking: boolean;
}) {
  const { t } = useI18n();
  const { helpers, onReadHelper } = useTalk();
  const messages = helpers?.get(chat);
  const isMissing = messages === undefined;
  const parts = useMemo(
    () => messages && turnsOf([{ messages: [...messages] }], isWorking ? { id: chat, startedAt: 0, steps: [] } : undefined, [])
      .flatMap(turn => turn.parts)
      .map(part => part.kind === 'steps' ? { ...part, steps: part.steps.map(step => standsInHelper(step, chat)) } : part),
    [messages, chat, isWorking],
  );
  useEffect(() => {
    if (isMissing) onReadHelper?.(chat);
  }, [chat, isMissing, onReadHelper]);
  return (
    <>
      {isNamed && name && <p className={styles.helperName}>{name}</p>}
      {parts
        ? parts.map(part => {
            if (part.kind === 'steps') return <Steps key={part.id} {...part} />;
            return part.kind === 'text'
              ? <div key={part.id} className={styles.helperWords}><RichText text={textOf(part.message)} /></div>
              : null;
          })
        : <p className={styles.helperName}>{t('chat.talk.loading')}</p>}
    </>
  );
}

/** Its message stands in the chat of the helper, not in this talk. */
function standsInHelper({ messageId: _, ...step }: TalkStep, chat: string): TalkStep {
  return { ...step, chat };
}

interface StepsProps {
  steps: readonly TalkStep[];
  gaps?: readonly StepGap[];
}

export function Steps({ steps, gaps = [] }: StepsProps) {
  const gapsAt = (index: number) => gaps.filter(({ at }) => at === index)
    .map(gap => <GapMark key={gap.fromAbove?.messageId} gap={gap} as="li" />);
  return (
    <ul className={styles.steps}>
      {steps.map((step, index) => <Fragment key={step.id}>{gapsAt(index)}<StepRow step={step} /></Fragment>)}
      {gapsAt(steps.length)}
    </ul>
  );
}

export function FoldLine({ isOpen, onToggle, children }: { isOpen: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <button type="button" className={styles.foldLine} aria-expanded={isOpen} onClick={onToggle}>
      <ChevronRightRounded className={styles.chevron} />
      {children}
    </button>
  );
}

/** Opens or closes something that is known by any of these ids. The talk remembers what is open; a card on Start does so itself. */
export function useUnfold(ids: readonly string[]): [isOpen: boolean, toggle: () => void] {
  const talk = useContext(TalkContext);
  const [isOpenHere, setOpenHere] = useState(false);
  if (!talk) return [isOpenHere, () => setOpenHere(!isOpenHere)];
  const { unfolded, onUnfold } = talk;
  const open = ids.filter(id => unfolded.has(id));
  return [open.length > 0, () => {
    if (open.length) open.forEach(id => onUnfold(id, false));
    else onUnfold(ids[0], true);
  }];
}

/** Steps of work that goes on: the last ones, with the older ones folded into a line above. */
export function LastSteps({ steps, gaps = [], idsToOpen, isLast, isThinking }: StepsProps & {
  idsToOpen: readonly string[];
  isLast: boolean;
  /** Another line stands below and says so. Together they are always as high. */
  isThinking: boolean;
}) {
  const { tp } = useI18n();
  const [isOpen, toggle] = useUnfold(idsToOpen);
  const shown = isLast ? steps.slice(gaps.at(-1)?.at ?? 0).slice(isThinking ? 1 - LAST_STEPS : -LAST_STEPS) : [];
  const folded = steps.length - shown.length + gaps.reduce((missing, gap) => missing + gap.steps, 0);
  return (
    <>
      {folded > 0 && (
        <FoldLine isOpen={isOpen} onToggle={toggle}>
          {tp(isLast ? 'chat.talk.earlierSteps' : 'chat.talk.stepCount', folded)}
        </FoldLine>
      )}
      {isOpen || !folded ? <Steps steps={steps} gaps={gaps} /> : shown.length > 0 && <Steps steps={shown} />}
    </>
  );
}
