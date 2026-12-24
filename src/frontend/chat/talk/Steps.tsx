'use client';

import { memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import { visuallyHidden } from '@mui/utils';
import CheckRounded from '@mui/icons-material/CheckRounded';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import CloseRounded from '@mui/icons-material/CloseRounded';
import RemoveRounded from '@mui/icons-material/RemoveRounded';
import { CutText } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import { stepLineOf } from '@/shared/utils/stepLineOf';
import { useTalk } from './talkContext';
import { turnsOf } from './turns';
import { TalkText } from './TalkText';
import { textOf } from './messageContent';
import type { TalkHelper, TalkStep } from './types';
import styles from './ReadingColumn.module.css';

const LAST_STEPS = 3;
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

export function useDuration(): (milliseconds: number) => string {
  const { formatNumber } = useI18n();
  const part = (value: number, unit: 'hour' | 'minute' | 'second') =>
    formatNumber(Math.floor(value), { style: 'unit', unit, unitDisplay: 'short' });
  return milliseconds => {
    if (milliseconds < MINUTE) return part(milliseconds / SECOND, 'second');
    if (milliseconds < HOUR) return part(milliseconds / MINUTE, 'minute');
    const minutes = (milliseconds % HOUR) / MINUTE;
    const hours = part(milliseconds / HOUR, 'hour');
    return minutes >= 1 ? `${hours} ${part(minutes, 'minute')}` : hours;
  };
}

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
  const { key, values } = stepLineOf({ ...step, helperName: step.helpers[0]?.name }, folder);
  const line = (
    <>
      <span className={styles.mark} aria-hidden="true">{marks[step.state]}</span>
      <CutText className={styles.sentence}>{t(key, values)}</CutText>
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
    <li data-message={[step.messageId, step.result?.id].filter(Boolean).join(' ') || undefined}>
      {canOpen
        ? <button type="button" className={className} aria-expanded={isOpen} onClick={() => onUnfold(id, !isOpen)}>{line}</button>
        : <div className={className}>{line}</div>}
      {isOpen && (
        <div className={styles.inside}>
          {step.helpers.map(helper => (
            <HelperWork key={helper.chat} helper={helper} isNamed={step.helpers.length > 1} />
          ))}
          {renderStep?.(step)}
        </div>
      )}
    </li>
  );
});

function HelperWork({ helper: { chat, name }, isNamed }: { helper: TalkHelper; isNamed: boolean }) {
  const { t } = useI18n();
  const { helpers, onReadHelper } = useTalk();
  const messages = helpers?.get(chat);
  const isMissing = messages === undefined;
  const parts = useMemo(
    () => messages && turnsOf([{ messages: [...messages] }], undefined, []).flatMap(turn => turn.parts),
    [messages],
  );
  useEffect(() => {
    if (isMissing) onReadHelper?.(chat);
  }, [chat, isMissing, onReadHelper]);
  return (
    <>
      {isNamed && name && <p className={styles.helperName}>{name}</p>}
      {parts
        ? parts.map(part => {
            if (part.kind === 'steps') return <Steps key={part.id} steps={part.steps} />;
            return part.kind === 'text'
              ? <div key={part.id} className={styles.helperWords}><TalkText text={textOf(part.message)} /></div>
              : null;
          })
        : <p className={styles.helperName}>{t('chat.talk.loading')}</p>}
    </>
  );
}

export function Steps({ steps }: { steps: readonly TalkStep[] }) {
  return <ul className={styles.steps}>{steps.map(step => <StepRow key={step.id} step={step} />)}</ul>;
}

export function FoldLine({ isOpen, onToggle, children }: { isOpen: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <button type="button" className={styles.foldLine} aria-expanded={isOpen} onClick={onToggle}>
      <ChevronRightRounded className={styles.chevron} />
      {children}
    </button>
  );
}

/** Opens or closes something that is known by any of these ids. */
export function useUnfold(ids: readonly string[]): [isOpen: boolean, toggle: () => void] {
  const { unfolded, onUnfold } = useTalk();
  const open = ids.filter(id => unfolded.has(id));
  return [open.length > 0, () => {
    if (open.length) open.forEach(id => onUnfold(id, false));
    else onUnfold(ids[0], true);
  }];
}

/** Steps of work that goes on: the last ones, with the older ones folded into a line above. */
export function LastSteps({ steps, isLast, isThinking }: {
  steps: readonly TalkStep[];
  isLast: boolean;
  /** Another line stands below and says so. Together they are always as high. */
  isThinking: boolean;
}) {
  const { tp } = useI18n();
  const [isOpen, toggle] = useUnfold(steps.map(step => step.id));
  const shown = isLast ? steps.slice(isThinking ? 1 - LAST_STEPS : -LAST_STEPS) : [];
  const folded = steps.length - shown.length;
  return (
    <>
      {folded > 0 && (
        <FoldLine isOpen={isOpen} onToggle={toggle}>
          {tp(isLast ? 'chat.talk.earlierSteps' : 'chat.talk.stepCount', folded)}
        </FoldLine>
      )}
      {(isOpen || shown.length > 0) && <Steps steps={isOpen ? steps : shown} />}
    </>
  );
}
