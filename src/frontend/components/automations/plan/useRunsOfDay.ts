import { useCallback, useState } from 'react';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import type { RunsOfAutomation } from '@/shared/types/plannedExecution';
import { calendarDayBounds, OFTEN } from './dayCalendar';

const APART_MS = 10_000;

/** What really ran on a day, read again when something ran. Missing until it is read. */
export function useRunsOfDay(dayAt: number, isAhead: boolean) {
  const [answers, setAnswers] = useState<{ dayAt: number; runs: RunsOfAutomation[] }>();
  const [isFailed, setIsFailed] = useState(false);
  const read = useCallback(async () => {
    const { startAt, endAt } = calendarDayBounds(dayAt);
    const runs = await plannedExecutionsService.loadRunsBetween(startAt, endAt, OFTEN);
    setIsFailed(!runs);
    if (runs) setAnswers({ dayAt, runs });
    return Boolean(runs);
  }, [dayAt]);
  useUpToDate(['automations'], read, { apartMs: APART_MS, enabled: !isAhead });
  return { runs: answers?.dayAt === dayAt ? answers.runs : undefined, isFailed, read };
}
