import { useState, type ReactNode } from 'react';
import { Alert } from '@mui/material';
import { Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';

/** Starts an automation now, and says when that did not work. `onAnswer` comes after every try. */
export function useRunNow(onAnswer: (hasStarted: boolean) => void): { run: (id: string, interruptedRunId?: string) => Promise<void>; notStarted: ReactNode } {
  const { t } = useI18n();
  const [problem, setProblem] = useState<{ says: string; reason?: string }>();
  const run = async (id: string, interruptedRunId?: string) => {
    setProblem(undefined);
    const { success, lostContact, error } = await plannedExecutionsService.runNow(id, interruptedRunId);
    if (!success) setProblem(lostContact ? { says: t('automations.page.noAnswer') } : { says: t('automations.page.notStarted'), reason: error });
    onAnswer(success);
  };
  return {
    run,
    notStarted: problem && (
      <Alert severity="error" onClose={() => setProblem(undefined)}>
        <Reason says={problem.says}>{problem.reason ?? ''}</Reason>
      </Alert>
    ),
  };
}
