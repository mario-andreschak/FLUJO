import { useEffect, useState } from 'react';
import { plannedExecutionsService, type PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';

export function useOtherAutomations(currentId?: string): PlannedExecutionListEntry[] {
  const [entries, setEntries] = useState<PlannedExecutionListEntry[]>([]);
  useEffect(() => {
    let isShown = true;
    void plannedExecutionsService.list().then(({ executions }) => {
      if (isShown) setEntries(executions.filter(({ execution }) => execution.id !== currentId));
    });
    return () => { isShown = false; };
  }, [currentId]);
  return entries;
}
