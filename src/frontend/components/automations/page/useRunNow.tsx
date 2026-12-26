import { useState, type ReactNode } from 'react';
import { Alert } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import TechnicalText from './TechnicalText';

/** Starts an automation now, and says when that did not work. `onAnswer` comes after every try. */
export function useRunNow(id: string, onAnswer: (hasStarted: boolean) => void): { run: (interruptedRunId?: string) => Promise<void>; notStarted: ReactNode } {
  const { t } = useI18n();
  const [problem, setProblem] = useState<{ text: string; technical?: string }>();
  const run = async (interruptedRunId?: string) => {
    setProblem(undefined);
    const { success, lostContact, error } = await plannedExecutionsService.runNow(id, interruptedRunId);
    if (!success) setProblem(lostContact ? { text: t('automations.page.noAnswer') } : { text: t('automations.page.notStarted'), technical: error });
    onAnswer(success);
  };
  return {
    run,
    notStarted: problem && (
      <Alert severity="error" onClose={() => setProblem(undefined)}>
        {problem.text}
        {problem.technical && <TechnicalText>{problem.technical}</TechnicalText>}
      </Alert>
    ),
  };
}
