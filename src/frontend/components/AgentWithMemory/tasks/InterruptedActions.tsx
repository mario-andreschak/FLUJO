"use client";

import React from 'react';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { PersonaTaskSummary } from '@/shared/types/enduringAgent';
import { useTaskActions } from './useTaskActions';

/** The way out for work that was stopped or lost in the middle: only a person can say how it goes on. */
export default function InterruptedActions({ task }: { task: Pick<PersonaTaskSummary, 'id' | 'title'> }) {
  const { t } = useI18n();
  const { control } = useTaskActions();
  return (
    <>
      <QuietButton changes size="small" onClick={() => void control(task, 'retry')}>{t('agentPage.goOn')}</QuietButton>
      <QuietButton changes size="small" onClick={() => void control(task, 'restart')}>{t('agentPage.startAgain')}</QuietButton>
    </>
  );
}
