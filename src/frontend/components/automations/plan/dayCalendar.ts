import type { AutomationMapExecution, AutomationMapResponse } from '@/shared/types/waves/automationMap';
import { restsUntilLater } from '@/shared/types/plannedExecution';
import { nextStarts, type Timetable } from '@/utils/shared/timetable';

/** Starts or runs more often than this on one day are one line. */
export const OFTEN = 24;

/** An automation on the page of a day. */
export interface PlannedAutomation {
  id: string;
  name: string;
  /** What starts after it, as far as the links between automations say. */
  after: string[];
  /** It only looks whether something is new, and starts when it is. */
  onlyLooks: boolean;
}

export interface PlannedStart extends PlannedAutomation {
  key: string;
  at: number;
  /** A person paused it for this long, or skipped this start. */
  isLeftOut: boolean;
}

/** What is still to come on a day. */
export interface DayPlan {
  starts: PlannedStart[];
  /** Too many starts for one day to list. */
  often: PlannedAutomation[];
  /** Started by something else than the time. */
  waiting: PlannedAutomation[];
}

export interface MonthDay {
  date: Date;
  key: string;
  inMonth: boolean;
}

/** Noon, so that going from day to day survives the change of the clocks. */
export function normalizeCalendarDay(value: Date | number): Date {
  const date = new Date(value);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12);
}

export function addCalendarDays(value: Date | number, amount: number): Date {
  const date = new Date(value);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + amount, 12);
}

export function calendarDayBounds(value: Date | number): { startAt: number; endAt: number } {
  const date = new Date(value);
  const midnight = (days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime();
  return { startAt: midnight(0), endAt: midnight(1) };
}

export function calendarDayKey(value: Date | number): string {
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** The day a key such as "2026-12-24" names. */
export function calendarDayOf(key: string | undefined): Date | undefined {
  const date = new Date(`${key}T12:00:00`);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export const isSameCalendarDay = (left: Date | number, right: Date | number): boolean => calendarDayKey(left) === calendarDayKey(right);

/** Six whole weeks from Sunday on. */
export function buildMonthGrid(value: Date | number): MonthDay[] {
  const month = new Date(value);
  const first = new Date(month.getFullYear(), month.getMonth(), 1, 12);
  return Array.from({ length: 42 }, (_, index) => {
    const date = addCalendarDays(first, index - first.getDay());
    return { date, key: calendarDayKey(date), inMonth: date.getMonth() === month.getMonth() };
  });
}

/** The starts of a pattern on one day, or `often` as soon as there are too many to list. */
export function startsOfDay(timetable: Timetable, startAt: number, endAt: number): number[] | 'often' {
  try {
    const starts = nextStarts(timetable, OFTEN + 1, new Date(startAt - 1)).map(at => at.getTime()).filter(at => at < endAt);
    return starts.length > OFTEN ? 'often' : starts;
  } catch {
    return [];
  }
}

function timetableOf({ trigger, schedule, timezone }: AutomationMapExecution, ownZone: string | undefined): Timetable | undefined {
  const cron = schedule?.cron ?? ('cron' in trigger ? trigger.cron : undefined);
  return cron ? { cron, everyWeeks: 'everyWeeks' in trigger ? trigger.everyWeeks : undefined, timezone: schedule?.timezone ?? timezone ?? ('timezone' in trigger ? trigger.timezone : undefined) ?? ownZone } : undefined;
}

/** Everything one automation may start, near ones first. */
function followersIn({ executions, relations }: AutomationMapResponse) {
  const names = new Map(executions.map(({ executionId, name }) => [executionId, name]));
  const next = new Map<string, string[]>();
  for (const relation of relations) {
    if (relation.kind === 'subflow' || !relation.producerExecutionId) continue;
    next.set(relation.producerExecutionId, [...(next.get(relation.producerExecutionId) ?? []), relation.consumerExecutionId]);
  }
  return (id: string): string[] => {
    const seen = new Set([id]);
    for (const known of seen) next.get(known)?.forEach(follower => seen.add(follower));
    return [...seen].slice(1).flatMap(follower => names.get(follower) ?? []);
  };
}

const byName = (a: PlannedAutomation, b: PlannedAutomation) => a.name.localeCompare(b.name);

export function planOfDay(data: AutomationMapResponse, day: Date | number, now: number, isShown: (packageNames: readonly string[]) => boolean = () => true): DayPlan {
  const { startAt, endAt } = calendarDayBounds(day);
  const followersOf = followersIn(data);
  const plan: DayPlan = { starts: [], often: [], waiting: [] };
  if (endAt <= now) return plan;
  for (const execution of data.executions) {
    if (!execution.enabled || !isShown(execution.packageNames)) continue;
    const { executionId: id, trigger } = execution;
    const automation: PlannedAutomation = {
      id,
      name: execution.name,
      after: followersOf(id),
      onlyLooks: trigger.type === 'mcp-poll' || trigger.type === 'url-watch',
    };
    const timetable = timetableOf(execution, data.timezone);
    if (!timetable) {
      plan.waiting.push(automation);
      continue;
    }
    const starts = startsOfDay(timetable, Math.max(startAt, now + 1), endAt);
    if (starts === 'often') plan.often.push(automation);
    else plan.starts.push(...starts.map(at => ({ ...automation, key: `${id}@${at}`, at, isLeftOut: restsUntilLater(execution, at) })));
  }
  plan.starts.sort((a, b) => a.at - b.at || byName(a, b));
  plan.often.sort(byName);
  plan.waiting.sort(byName);
  return plan;
}
