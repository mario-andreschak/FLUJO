'use client';

import { Raw } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { textOf } from './messageContent';
import type { TalkStep } from './types';
import styles from './ReadingColumn.module.css';

/** What a tool got and what it answered. */
export function StepResult({ step }: { step: TalkStep }) {
  const { t } = useI18n();
  const answer = step.result && textOf(step.result);
  return (
    <>
      <p className={styles.helperName}>{step.toolName}</p>
      {step.arguments && <Raw text={step.arguments} label={t('chat.details.steps.sent')} />}
      {answer && <Raw text={answer} label={t('chat.details.steps.answer')} />}
    </>
  );
}
