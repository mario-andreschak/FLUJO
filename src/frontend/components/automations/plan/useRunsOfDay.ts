import { useCallback, useState } from 'react';
import { useLatest } from '@/frontend/hooks/useLatest';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import type { RunsOfAutomation } from '@/shared/types/plannedExecution';
import { calendarDayBounds, OFTEN } from './dayCalendar';

const APART_MS = 10_000;

/** What really ran on a day, read again when something ran. Without runs and without a failure it is still being read. */
export function useRunsOfDay(dayAt: number, isAhead: boolean): { runs?: RunsOfAutomation[]; isFailed?: boolean; read: () => Promise<boolean> } {
  const [answer, setAnswer] = useState<{ dayAt: number; runs?: RunsOfAutomation[]; isFailed: boolean }>();
  const shownDay = useLatest(dayAt);
  const read = useCallback(async () => {
    const { startAt, endAt } = calendarDayBounds(dayAt);
    const runs = await plannedExecutionsService.loadRunsBetween(startAt, endAt, OFTEN);
    if (shownDay.current !== dayAt) return true;
    setAnswer(before => ({ dayAt, runs: runs ?? (before?.dayAt === dayAt ? before.runs : undefined), isFailed: !runs }));
    return Boolean(runs);
  }, [dayAt, shownDay]);
  useUpToDate(['automations'], read, { of: dayAt, apartMs: APART_MS, enabled: !isAhead });
  return { ...(answer?.dayAt === dayAt ? answer : {}), read };
}
