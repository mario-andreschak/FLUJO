'use client';

import { Fragment, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import compact from 'lodash/compact';
import { visuallyHidden } from '@mui/utils';
import CloseRounded from '@mui/icons-material/CloseRounded';
import PauseRounded from '@mui/icons-material/PauseRounded';
import RemoveRounded from '@mui/icons-material/RemoveRounded';
import { CutText } from '@/frontend/components/ui';
import { RichText } from '@/frontend/components/ui/RichText';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useDuration } from '@/frontend/hooks/useDuration';
import { whenNear } from '@/frontend/hooks/whenNear';
import { useServerNow } from '@/frontend/services/serverClock';
import { heldBackInWords } from '@/frontend/utils/heldBack';
import { appNameInWords, sayStep } from '@/frontend/utils/shippedApps';
import { stepLineOf } from '@/shared/utils/stepLineOf';
import { DayMark } from './DayMark';
import { isOtherDay } from './days';
import { GapMark } from './GapMark';
import { TalkContext, useTalk } from './talkContext';
import { turnsOf } from './turns';
import { textOf } from './messageContent';
import { beginsIn, groupSentence, groupSteps, idToOpen, type StepGroup } from './stepGroups';
import type { StepGap, TalkHelper, TalkStep } from './types';
import { useWriterWords } from './Writer';
import styles from './ReadingColumn.module.css';

const LAST_STEPS = 3;
const SECOND = 1000;

/** An icon of MUI in each of so many lines makes scrolling slow. */
const check = (
  <svg viewBox="0 0 24 24">
    <path d="M9 16.17 5.53 12.7a.996.996 0 0 0-1.41 0c-.39.39-.39 1.02 0 1.41l4.18 4.18c.39.39 1.02.39 1.41 0L20.29 7.71c.39-.39.39-1.02 0-1.41a.996.996 0 0 0-1.41 0z" />
  </svg>
);
const chevron = (
  <svg viewBox="0 0 24 24" className={styles.chevron} aria-hidden="true">
    <path d="M9.29 6.71c-.39.39-.39 1.02 0 1.41L13.17 12l-3.88 3.88c-.39.39-.39 1.02 0 1.41s1.02.39 1.41 0l4.59-4.59c.39-.39.39-1.02 0-1.41L10.7 6.7c-.38-.38-1.02-.38-1.41.01" />
  </svg>
);

function Took({ step }: { step: TalkStep }) {
  const duration = useDuration();
  const isWorking = step.state === 'working';
  const now = useServerNow(isWorking ? SECOND : null);
  const took = (isWorking ? now : step.endedAt ?? step.startedAt) - step.startedAt;
  return took >= SECOND ? <span className={styles.took}>{duration(took)}</span> : null;
}

const marks = {
  working: <span className={styles.ring} />,
  done: check,
  failed: <CloseRounded className={styles.bad} />,
  stopped: <RemoveRounded />,
  paused: <PauseRounded />,
};

const wordOf = { failed: 'chat.talk.stepFailed', stopped: 'chat.talk.stepStopped', paused: 'chat.talk.stepWaits' } as const;

const messagesOf = (...steps: readonly TalkStep[]) =>
  steps.flatMap(({ messageId, result }) => messageId ? [messageId, result?.id] : []).filter(Boolean).join(' ') || undefined;

interface StepRowProps {
  step: TalkStep;
  /** The person is at this step, which is in no group, or opened it. */
  onStay?: (step: TalkStep) => void;
}

const StepRow = memo(function StepRow({ step, onStay }: StepRowProps) {
  const { t } = useI18n();
  const { folder, unfolded, shownWork, renderStep, onUnfold } = useTalk();
  const id = idToOpen('step', step);
  const [isOpenByItself, toggleIt] = useUnlessClosed(id);
  const showsHelpers = shownWork === 'everything' && step.helpers.length > 0;
  const canOpen = step.helpers.length > 0 || renderStep !== undefined;
  const isOpen = showsHelpers ? isOpenByItself : canOpen && unfolded.has(id);
  const refusal = step.state === 'failed' && step.result ? heldBackInWords(textOf(step.result)) : undefined;
  const sentence = stepLineOf({ ...step, helperName: step.helpers[0]?.name }, folder);
  const line = (
    <>
      <span className={styles.mark} aria-hidden="true">{marks[step.state]}</span>
      <span className={styles.sentence}>{sayStep(sentence, t, step.state === 'working' || step.state === 'paused')}</span>
      {step.state === 'working' && step.said && <CutText className={styles.lastLine}>{step.said}</CutText>}
      {step.state === 'working' && <span style={visuallyHidden}>{t('chat.talk.stepWorking')}</span>}
      {step.state in wordOf && <span className={styles.took}>{t(wordOf[step.state as keyof typeof wordOf])}</span>}
      {step.state !== 'paused' && <Took step={step} />}
      {canOpen && chevron}
    </>
  );
  const className = step.state === 'working' ? `${styles.step} ${styles.now}` : styles.step;
  const stay = onStay && (() => onStay(step));
  const toggle = () => {
    if (showsHelpers) toggleIt();
    else onUnfold(stay ? [id, idToOpen('group', step)] : id, !isOpen);
    stay?.();
  };
  return (
    <li data-message={messagesOf(step)}>
      {canOpen
        ? <button type="button" className={className} aria-expanded={isOpen} onClick={toggle} onFocus={stay}>{line}</button>
        : <div className={className}>{line}</div>}
      {refusal && <p className={styles.helperName}>{refusal}</p>}
      {isOpen && (
        <div className={styles.inside}>
          {step.helpers.map((helper, index, { length }) => (
            <HelperWork
              key={helper.chat}
              helper={helper}
              place={helper.place ?? (length > 1 ? { at: index + 1, of: length } : undefined)}
              isWorking={step.state === 'working'}
            />
          ))}
          {renderStep?.(step)}
        </div>
      )}
    </li>
  );
});

function HelperWork({ helper: { chat, name }, place, isWorking }: {
  helper: TalkHelper;
  place: TalkHelper['place'];
  isWorking: boolean;
}) {
  const { t, formatNumber, formatNearTime } = useI18n();
  const { helpers, shownWork, onReadHelper } = useTalk();
  const writerWords = useWriterWords();
  const isToldInFull = shownWork === 'everything';
  const isNotHere = useRef<HTMLParagraphElement>(null);
  const messages = helpers?.get(chat);
  const isMissing = messages === undefined;
  const parts = useMemo(
    () => messages && turnsOf([{ messages: [...messages] }], isWorking ? { id: chat, startedAt: 0, steps: [] } : undefined, [])
      .flatMap(turn => turn.parts)
      .map(part => part.kind === 'steps' ? { ...part, steps: part.steps.map(step => standsInHelper(step, chat)) } : part),
    [messages, chat, isWorking],
  );
  useEffect(() => {
    if (isMissing) return whenNear(isNotHere.current!, isNear => { if (isNear) onReadHelper?.(chat); });
  }, [chat, isMissing, onReadHelper]);
  const title = name && place ? t('chat.talk.helperPlace', { name, place: formatNumber(place.at), count: formatNumber(place.of) })
    : isToldInFull ? name : undefined;
  const isSaidWithText = isToldInFull && parts?.[0]?.kind === 'text';
  const writerOf = (by: string | undefined, isFirst: boolean) => compact([isFirst && title, by !== name && by]).join(' · ');
  return (
    <>
      {title && !isSaidWithText && <p className={styles.helperName}>{title}</p>}
      {parts
        ? parts.map((part, at) => {
            if (part.kind === 'steps') return <Steps key={part.id} {...part} />;
            return part.kind === 'text'
              ? (
                  <div key={part.id} className={styles.helperWords}>
                    {isToldInFull && <p className={styles.helperName}>{writerWords(part.message, writerOf(part.by, at === 0), formatNearTime(part.message.timestamp))}</p>}
                    <RichText text={textOf(part.message)} />
                  </div>
                )
              : null;
          })
        : <p ref={isNotHere} className={styles.helperName}>{t('chat.talk.loading')}</p>}
    </>
  );
}

/** Its message stands in the chat of the helper, not in this talk. */
function standsInHelper({ messageId: _, ...step }: TalkStep, chat: string): TalkStep {
  return { ...step, chat };
}

/** One line for steps that did the same kind of thing. */
const StepsTogether = memo(function StepsTogether({ group: { steps, gaps } }: { group: StepGroup }) {
  const { t, tp, formatNumber } = useI18n();
  const { folder, unfolded, onUnfold } = useTalk();
  const said = useMemo(() => groupSentence(steps, folder), [steps, folder]);
  const count = formatNumber(said.count);
  const missing = gaps.reduce((sum, gap) => sum + gap.steps, 0);
  const last = steps.at(-1)!;
  const opened = steps.filter(step => unfolded.has(idToOpen('group', step)));
  const isOpen = opened.length > 0;
  const toggle = () => {
    const known = isOpen ? opened : beginsIn(steps, index => gaps.some(({ at }) => at === index));
    onUnfold(known.map(step => idToOpen('group', step)), !isOpen);
  };
  return (
    <li data-message={isOpen ? undefined : messagesOf(steps[0], last)}>
      <button type="button" className={styles.step} aria-expanded={isOpen} onClick={toggle}>
        <span className={styles.mark} aria-hidden="true">{marks.done}</span>
        <span className={styles.together}>
          <span className={styles.sentence}>
            {'again' in said
              ? t('chat.step.many.again', { step: sayStep(said.again, t, false), count })
              : t(said.key, { count, app: said.app ? appNameInWords(said.app, t) : '' })}
          </span>
          {missing > 0 && <span className={styles.between}>{tp('chat.step.many.between', missing)}</span>}
        </span>
        <Took step={{ ...last, startedAt: steps[0].startedAt }} />
        {chevron}
      </button>
      {isOpen && (
        <ul className={`${styles.steps} ${styles.inside}`}>
          {steps.map((step, index) => (
            <Fragment key={step.id}>
              {marksOfGaps(gaps, index)}
              <StepRow step={step} />
            </Fragment>
          ))}
        </ul>
      )}
    </li>
  );
});

interface StepsProps {
  steps: readonly TalkStep[];
  gaps?: readonly StepGap[];
}

const noGaps: readonly StepGap[] = [];

const marksOfGaps = (gaps: readonly StepGap[], at: number) => gaps.filter(gap => gap.at === at)
  .map(gap => <GapMark key={gap.fromAbove?.messageId} gap={gap} as="li" />);

/** Whoever wants to see everything gets a line for every step. */
function useLines(steps: readonly TalkStep[], gaps: readonly StepGap[], apart?: ReadonlySet<string>): StepGroup[] {
  const isApart = useTalk().shownWork === 'everything';
  return useMemo(
    () => isApart ? steps.map((step, at) => ({ at, steps: [step], gaps: noGaps })) : groupSteps(steps, gaps, apart),
    [steps, gaps, apart, isApart],
  );
}

/** Steps the person is at, or opened, stay lines of their own when more of the kind come: nothing they read moves away. */
function useApart() {
  const [apart, setApart] = useState<ReadonlySet<string>>(new Set());
  const keepApart = useCallback((step: TalkStep) => {
    const id = idToOpen('step', step);
    setApart(known => known.has(id) ? known : new Set(known).add(id));
  }, []);
  return [apart, keepApart] as const;
}

/** `since`: what stands above them was at this time. */
export function Steps({ steps, gaps = noGaps, since }: StepsProps & { since?: number }) {
  const [apart, keepApart] = useApart();
  const lines = useLines(steps, gaps, apart);
  const newDays = useMemo(
    () => new Set(lines.filter(({ at }) => isOtherDay(steps[at - 1]?.startedAt ?? since ?? steps[at].startedAt, steps[at].startedAt))),
    [lines, steps, since],
  );
  return (
    <ul className={styles.steps}>
      {lines.map(line => (
        <Fragment key={line.steps[0].id}>
          {marksOfGaps(gaps, line.at)}
          {newDays.has(line) && <DayMark at={line.steps[0].startedAt} as="li" />}
          {line.steps.length > 1 ? <StepsTogether group={line} /> : <StepRow step={line.steps[0]} onStay={keepApart} />}
        </Fragment>
      ))}
      {marksOfGaps(gaps, steps.length)}
    </ul>
  );
}

export function FoldLine({ isOpen, onToggle, children }: { isOpen: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <button type="button" className={styles.foldLine} aria-expanded={isOpen} onClick={onToggle}>
      {chevron}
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
    if (open.length) onUnfold(open, false);
    else onUnfold(ids[0], true);
  }];
}

/** For whoever wants to see everything: it is open, and the talk remembers what they closed. */
export function useUnlessClosed(id: string): [isOpen: boolean, toggle: () => void] {
  const { unfolded, onUnfold } = useTalk();
  const closed = `closed:${id}`;
  const isOpen = !unfolded.has(closed);
  return [isOpen, () => onUnfold(closed, isOpen)];
}

/** Steps of work that goes on: the last lines and what is open, with the others folded into a line above. */
export function LastSteps({ steps, gaps = noGaps, idsToOpen, isLast }: StepsProps & {
  idsToOpen: readonly string[];
  isLast: boolean;
}) {
  const { tp } = useI18n();
  const [isOpen, toggle] = useUnfold(idsToOpen);
  const { unfolded } = useTalk();
  const loadedFrom = gaps.at(-1)?.at ?? 0;
  const loaded = useMemo(() => steps.slice(loadedFrom), [steps, loadedFrom]);
  const lines = useLines(loaded, noGaps);
  const shown = useMemo(() => {
    if (!isLast) return [];
    const last = new Set(lines.slice(-LAST_STEPS).flatMap(line => line.steps));
    return steps.filter(step => last.has(step) || unfolded.has(idToOpen('step', step)));
  }, [steps, lines, isLast, unfolded]);
  const folded = steps.length - shown.length + gaps.reduce((missing, gap) => missing + gap.steps, 0);
  return (
    <>
      {folded > 0 && (
        <FoldLine isOpen={isOpen} onToggle={toggle}>
          {tp(isLast ? 'chat.talk.earlierSteps' : 'chat.talk.stepCount', folded)}
        </FoldLine>
      )}
      {isOpen || !folded ? <Steps steps={steps} gaps={gaps} /> : shown.length > 0 && <Steps steps={shown} since={steps[0].startedAt} />}
    </>
  );
}
