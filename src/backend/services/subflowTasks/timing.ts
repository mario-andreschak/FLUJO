/**
 * How long a background job may run, told to both sides (#1701). A job used to stop
 * at its runtime limit without the parent or the job knowing the limit existed; now
 * the job's first message, its handle, task_get and the agent list say when it
 * started, how long it has run and when it stops.
 */
import type { SubflowTaskRecord } from '@/shared/types/subflowTasks';

const minutes = (ms: number) => Math.max(0, Math.round(ms / 60_000));
const limited = (ms: number | undefined): ms is number => typeof ms === 'number' && Number.isFinite(ms) && ms > 0;

export interface TaskTiming {
  startedAt: string;
  elapsedMinutes: number;
  /** Missing when the job has no runtime limit. */
  stopsAfterMinutes?: number;
}

export function taskTiming(task: Pick<SubflowTaskRecord, 'createdAt' | 'completedAt' | 'maxRuntimeMs'>, now: number = Date.now()): TaskTiming {
  return {
    startedAt: new Date(task.createdAt).toISOString(),
    elapsedMinutes: minutes((task.completedAt ?? now) - task.createdAt),
    ...(limited(task.maxRuntimeMs) ? { stopsAfterMinutes: minutes(task.maxRuntimeMs) } : {}),
  };
}

/** The line a background job's first message ends with, so the job can plan to its limit. */
export function jobLimitLine(maxRuntimeMs: number | undefined): string | undefined {
  return limited(maxRuntimeMs)
    ? `[FLUJO] You run as a background job. It stops after ${minutes(maxRuntimeMs)} min if you have not finished by then.`
    : undefined;
}
