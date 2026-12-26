import { Cron } from 'croner';
import { ScheduleTriggerConfig, type TriggerConfig, type TriggerFirePayload } from '@/shared/types/plannedExecution';
import { intervalMsToCron } from '@/utils/shared/cron';
import { ArmedTrigger } from './types';

/**
 * Cron/interval trigger built on croner. Croner keeps the job in-process only
 * (nothing persisted), so missed-while-closed occurrences are naturally
 * skipped; the catch-up option is implemented by the scheduler service via the
 * persisted lastScheduledFireAt (see catchUpOccurrence).
 */

/** Validate a cron pattern (+ timezone) without arming anything. */
export function validateSchedule(
  cron: string,
  timezone?: string
): { valid: boolean; error?: string } {
  if (typeof cron !== 'string' || !cron.trim()) return { valid: false, error: 'a cron pattern is missing' };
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

const IN_TIME_MS = 60_000;

/** What a timetable starts. After a night in which the computer slept it says when it was due. */
export function timedStart(due: Date, now = Date.now()): Pick<TriggerFirePayload, 'kind' | 'summary' | 'cause' | 'context'> {
  const at = due.toISOString();
  const isLate = now - due.getTime() > IN_TIME_MS;
  const kind = isLate ? 'schedule-catchup' : 'schedule';
  return {
    kind,
    summary: isLate ? 'Schedule (late)' : 'Schedule',
    cause: { kind, ...(isLate ? { due: at } : {}) },
    context: { scheduledOccurrence: at },
  };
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
