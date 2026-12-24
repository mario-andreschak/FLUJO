"use client";

import { useState } from 'react';
import CheckRoundedIcon from '@mui/icons-material/CheckRounded';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { stepLineOf } from './stepLineOf';
import type { StepLine, TalkTurn } from './types';
import styles from './ReadingColumn.module.css';

function countSteps(steps: readonly StepLine[]): number {
  return steps.reduce((count, step) => count + 1 + countSteps(step.children), 0);
}

function durationOf(startedAt: number | undefined, endedAt: number | undefined): {
  value: number;
  unit: 'seconds' | 'minutes';
} {
  const seconds = Math.max(1, Math.round(((endedAt ?? Date.now()) - (startedAt ?? Date.now())) / 1000));
  if (seconds < 60) return { value: seconds, unit: 'seconds' };
  return { value: Math.max(1, Math.round(seconds / 60)), unit: 'minutes' };
}

function WorkStep({
  step,
  nested = false,
}: {
  step: StepLine;
  nested?: boolean;
}) {
  const { t, tp } = useI18n();
  const translate = (key: string, values?: Record<string, string | number>) => (
    t(key as TranslationKey, values)
  );
  const duration = step.endedAt
    ? Math.max(1, Math.round((step.endedAt - step.startedAt) / 1000))
    : undefined;
  const sentence = step.kind === 'helper'
    ? t('chat.talk.step.helperNamed', {
        helper: step.helperName ?? t('chat.talk.step.helper'),
      })
    : stepLineOf({
        name: step.toolName,
        arguments: step.arguments,
      }, translate);

  return (
    <li
      className={nested ? styles.nestedStep : styles.step}
      data-step-state={step.state}
    >
      <span className={styles.stepMark} data-testid={step.state === 'working' ? 'running-mark' : undefined}>
        {step.state === 'working' ? <i className={styles.runningMark} /> : <CheckRoundedIcon />}
      </span>
      <span className={styles.stepWords}>
        {sentence}
        {step.error && <span className={styles.stepError}>{step.error}</span>}
      </span>
      {duration !== undefined && (
        <span className={styles.stepTime}>{tp('chat.talk.seconds', duration)}</span>
      )}
      {step.children.length > 0 && (
        <ol className={styles.helperSteps}>
          {step.children.map(child => <WorkStep key={child.id} step={child} nested />)}
        </ol>
      )}
    </li>
  );
}

export function Work({
  turn,
  expanded,
  onToggle,
}: {
  turn: TalkTurn;
  expanded?: boolean;
  onToggle?: (open: boolean) => void;
}) {
  const { t, tp } = useI18n();
  const [localOpen, setLocalOpen] = useState(false);
  const open = expanded ?? localOpen;
  const setOpen = (next: boolean) => {
    setLocalOpen(next);
    onToggle?.(next);
  };
  const steps = turn.work.steps;

  if (turn.work.state === 'none' || steps.length === 0) return null;

  if (turn.work.state === 'working') {
    const ordinary = steps.filter(step => step.state !== 'failed');
    const recent = ordinary.slice(-3);
    const earlier = ordinary.slice(0, -3);
    const failures = steps.filter(step => step.state === 'failed');
    return (
      <section className={styles.work} aria-label={t('chat.talk.workInProgress')}>
        {earlier.length > 0 && (
          <details className={styles.earlierWork}>
            <summary>{tp('chat.talk.earlierSteps', earlier.length)}</summary>
            <ol className={styles.stepList}>
              {earlier.map(step => <WorkStep key={step.id} step={step} />)}
            </ol>
          </details>
        )}
        <ol className={styles.stepList}>
          {failures.map(step => <WorkStep key={step.id} step={step} />)}
          {recent.map(step => <WorkStep key={step.id} step={step} />)}
        </ol>
      </section>
    );
  }

  const duration = durationOf(turn.work.startedAt, turn.work.endedAt);
  const durationText = tp(
    duration.unit === 'minutes' ? 'chat.talk.minutes' : 'chat.talk.seconds',
    duration.value,
  );
  const parts = [
    t('chat.talk.worked', { duration: durationText }),
    tp('chat.talk.stepCount', countSteps(steps)),
    turn.work.changedFiles.length > 0
      ? tp('chat.talk.filesChanged', turn.work.changedFiles.length)
      : '',
  ].filter(Boolean);
  const summary = parts.join(' · ');

  return (
    <section className={styles.work} aria-label={t('chat.talk.finishedWork')}>
      <button
        type="button"
        className={styles.workSummary}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <ExpandMoreRoundedIcon className={open ? styles.openChevron : undefined} />
        {summary}
      </button>
      {open && (
        <ol className={styles.finishedSteps}>
          {steps.map(step => <WorkStep key={step.id} step={step} />)}
        </ol>
      )}
    </section>
  );
}
