import { Cron, type CronCallback, type CronOptions } from 'croner';
import type { ScheduleTriggerConfig } from '@/shared/types/plannedExecution';

export type Timetable = Pick<ScheduleTriggerConfig, 'cron' | 'timezone' | 'everyWeeks'>;

const DAY = 24 * 60 * 60_000;

/** The number of the week, from Monday to Sunday, that a day such as "2027-01-04" is in. */
const weekOf = (day: string) => Math.floor((Date.parse(`${day}T00:00:00Z`) / DAY + 3) / 7);

/** "2027-01-04", as the calendar in this time zone says. */
export const dayIn = (at: Date, timeZone?: string): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

/** Whether the week of this start is one of those it is meant for. */
export function isInItsWeek({ timezone, everyWeeks }: Timetable, at: Date): boolean {
  return !everyWeeks || (weekOf(dayIn(at, timezone)) - weekOf(everyWeeks.from)) % everyWeeks.count === 0;
}

const LAST_OF_FIELD = [59, 59, 23, 31, 12, 7];

/** Ranges in digits: "1-24/2" for hours starts at 1, 3 … 23. Croner refuses the 24, so the range ends at 23. */
function withinFields(cron: string): string {
  const fields = cron.trim().split(/\s+/);
  const largest = fields.length === 5 ? LAST_OF_FIELD.slice(1) : LAST_OF_FIELD;
  return fields.map((field, index) => field.replace(/\b(\d+)-(\d+)\/(\d+)/g, (range, from, to, step) => {
    const lastStart = Number(from) + Math.floor((to - from) / step) * step;
    return to > largest[index] && lastStart <= largest[index] ? `${from}-${largest[index]}/${step}` : range;
  })).join(' ');
}

/** The clock of a timetable. Throws when the pattern or the time zone is none. */
export const clockOf = ({ cron, timezone }: Pick<Timetable, 'cron' | 'timezone'>, options: CronOptions, onStart?: CronCallback): Cron =>
  new Cron(withinFields(cron), { ...options, timezone }, onStart);

/** Works out the starts of a timetable. Throws when the pattern or the time zone is none. */
export function nextStart(timetable: Timetable): (after: Date) => Date | null {
  const job = clockOf(timetable, { paused: true });
  return (after) => {
    let next = job.nextRun(after);
    while (next && !isInItsWeek(timetable, next)) next = job.nextRun(next);
    return next;
  };
}

/** The next starts, as many as asked for or as there are. */
export function nextStarts(timetable: Timetable, count: number, after = new Date()): Date[] {
  const next = nextStart(timetable);
  const starts: Date[] = [];
  for (let at = next(after); at && starts.length < count; at = next(at)) starts.push(at);
  return starts;
}
