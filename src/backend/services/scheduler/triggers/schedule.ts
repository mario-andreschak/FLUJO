import { ScheduleTriggerConfig, type RunRecord, type TriggerConfig, type TriggerFirePayload } from '@/shared/types/plannedExecution';
import { intervalMsToCron, periodOf, rhythmOf } from '@/utils/shared/cron';
import { clockOf, isInItsWeek, nextStart, nextStarts, type Timetable } from '@/utils/shared/timetable';
import { shortTurn } from '@/utils/shortTurn';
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
    const job = clockOf({ cron, timezone }, { paused: true });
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
  timetable: Timetable,
  count: number,
): string[] {
  return nextStarts(timetable, count).map(d => d.toISOString());
}

/** When a trigger with a timetable is due next, or first at or after a time, armed or not; null for every other trigger. */
export function plannedNextRun(trigger: TriggerConfig, from?: string): string | null {
  if (trigger.type !== 'schedule' && trigger.type !== 'url-watch' && trigger.type !== 'mcp-poll') return null;
  try {
    const cron = trigger.cron ?? intervalMsToCron(trigger.type === 'mcp-poll' ? trigger.intervalMs : undefined);
    return nextStarts({ ...trigger, cron }, 1, from ? new Date(Date.parse(from) - 1) : undefined)[0]?.toISOString() ?? null;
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
  const due = nextStart(config)(new Date(lastScheduledFireAt));
  return due !== null && due.getTime() <= through ? due : null;
}

/** The starts after the first moment, up to and with the second one. Those at even distances are not counted one by one. */
export async function startsBetween(config: ScheduleTriggerConfig, after: number, through: number): Promise<RunRecord['missed']> {
  const next = nextStart(config);
  const first = next(new Date(after));
  if (!first || first.getTime() > through) return undefined;
  const period = !config.everyWeeks && (config.timezone === 'UTC' || rhythmOf(config.cron)?.every !== 'hours')
    ? periodOf(config.cron)
    : undefined;
  if (period) {
    const steps = Math.floor((through - first.getTime()) / period);
    const candidate = new Date(first.getTime() + steps * period);
    if (next(new Date(candidate.getTime() - 1))?.getTime() === candidate.getTime()) {
      return { count: 1 + steps, from: first.toISOString(), to: candidate.toISOString() };
    }
  }
  let [count, last] = [1, first];
  for (let at = next(last); at && at.getTime() <= through; at = next(at)) {
    await shortTurn();
    count += 1;
    last = at;
  }
  return { count, from: first.toISOString(), to: last.toISOString() };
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
  const next = nextStart(config);
  const job = clockOf(
    config,
    {
      // Don't keep the Node process alive just for schedules.
      unref: true,
    },
    (job) => {
      // Croner.currentRun() is callback wall time, which may be late. Retain
      // the intended occurrence for the persisted cursor and audit metadata.
      const occurrence = due ?? job.currentRun() ?? new Date();
      due = job.nextRun();
      if (isInItsWeek(config, occurrence)) return onFire(occurrence);
      const missed = next(occurrence);
      return missed && missed.getTime() <= Date.now() ? onFire(missed) : undefined;
    }
  );
  due = job.nextRun();
  return {
    dispose: () => job.stop(),
    nextRun: () => nextStarts(config, 1)[0]?.toISOString() ?? null,
  };
}
