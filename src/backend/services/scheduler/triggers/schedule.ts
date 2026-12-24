import { Cron } from 'croner';
import { ScheduleTriggerConfig, type TriggerConfig } from '@/shared/types/plannedExecution';
import { intervalMsToCron } from '@/utils/shared/cron';
import { ArmedTrigger } from './types';

/**
 * Cron/interval trigger built on croner. Croner keeps the job in-process only
 * (nothing persisted), so missed-while-closed occurrences are naturally
 * skipped; the catch-up option is implemented by the scheduler service via the
 * persisted lastScheduledFireAt (see isCatchUpDue).
 */

/** Validate a cron pattern (+ timezone) without arming anything. */
export function validateSchedule(
  cron: string,
  timezone?: string
): { valid: boolean; error?: string } {
  try {
    // paused: never schedules a timer, just parses. Croner validates the
    // timezone lazily, so compute a next run to surface bad timezones too.
    const job = new Cron(cron, { timezone, paused: true });
    job.nextRun();
    job.stop();
    return { valid: true };
  } catch (error) {
    return {
      valid: false,
      error: error instanceof Error ? error.message : 'Invalid cron pattern',
    };
  }
}

/** The next `count` fire times as ISO strings (for the UI preview). */
export function scheduleNextRuns(
  cron: string,
  timezone: string | undefined,
  count: number
): string[] {
  const job = new Cron(cron, { timezone, paused: true });
  try {
    return job.nextRuns(count).map(d => d.toISOString());
  } finally {
    job.stop();
  }
}

/** When a trigger with a timetable is due next, armed or not; null for every other trigger. */
export function plannedNextRun(trigger: TriggerConfig): string | null {
  if (trigger.type !== 'schedule' && trigger.type !== 'url-watch' && trigger.type !== 'mcp-poll') return null;
  try {
    return scheduleNextRuns(trigger.cron ?? intervalMsToCron(trigger.type === 'mcp-poll' ? trigger.intervalMs : undefined), trigger.timezone, 1)[0] ?? null;
  } catch {
    return null;
  }
}

/**
 * True when a scheduled occurrence fell between the last recorded fire and
 * now — i.e. FLUJO was closed while a run was due and catch-up should run once.
 */
export function isCatchUpDue(
  config: ScheduleTriggerConfig,
  lastScheduledFireAt: string
): boolean {
  const job = new Cron(config.cron, { timezone: config.timezone, paused: true });
  try {
    const due = job.nextRun(new Date(lastScheduledFireAt));
    return due !== null && due.getTime() <= Date.now();
  } finally {
    job.stop();
  }
}

/**
 * Exact first occurrence after the persisted baseline, or null when none is
 * currently due. The scheduler uses this timestamp as a durable Persona
 * delivery identity; wall-clock startup time would change across retries.
 */
export function catchUpOccurrence(
  config: ScheduleTriggerConfig,
  lastScheduledFireAt: string,
  through: number = Date.now(),
): Date | null {
  const job = new Cron(config.cron, { timezone: config.timezone, paused: true });
  try {
    const due = job.nextRun(new Date(lastScheduledFireAt));
    return due !== null && due.getTime() <= through ? due : null;
  } finally {
    job.stop();
  }
}

/** Arm the cron job. Throws on an invalid pattern/timezone. */
export function armSchedule(
  config: ScheduleTriggerConfig,
  onFire: (occurrence: Date) => void | Promise<void>
): ArmedTrigger {
  let due: Date | null = null;
  const job = new Cron(
    config.cron,
    {
      timezone: config.timezone,
      // Don't keep the Node process alive just for schedules.
      unref: true,
    },
    (job) => {
      // Croner.currentRun() is callback wall time, which may be late. Retain
      // the intended occurrence for the persisted cursor and audit metadata.
      const occurrence = due ?? job.currentRun() ?? new Date();
      due = job.nextRun();
      return onFire(occurrence);
    }
  );
  due = job.nextRun();
  return {
    dispose: () => job.stop(),
    nextRun: () => job.nextRun()?.toISOString() ?? null,
  };
}
