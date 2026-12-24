import { useMemo } from 'react';
import { useAnswer } from '@/frontend/hooks/useAnswer';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';

/** Every automation but the one that is being changed. */
export function useOtherAutomations(currentId?: string) {
  const { answer, isFailed, readAgain } = useAnswer('automations', () => plannedExecutionsService.list({ throwOnError: true }));
  const others = useMemo(() => answer?.executions.filter(({ execution }) => execution.id !== currentId) ?? [], [answer, currentId]);
  return { others, isLoading: !answer && !isFailed, isFailed: isFailed && !answer, readAgain };
}
