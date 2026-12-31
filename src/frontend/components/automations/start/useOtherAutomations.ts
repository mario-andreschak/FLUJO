import { useMemo } from 'react';
import { useReading } from '@/frontend/hooks/useReading';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';

/** Every automation but the one that is being changed. */
export function useOtherAutomations(currentId?: string) {
  const { value, failure, readAgain } = useReading('automations', () => plannedExecutionsService.list({ throwOnError: true }), ['automations']);
  const others = useMemo(() => value?.executions.filter(({ execution }) => execution.id !== currentId) ?? [], [value, currentId]);
  return { others, isLoading: !value && !failure, isFailed: Boolean(failure) && !value, readAgain };
}
