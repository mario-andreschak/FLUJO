/**
 * Convert a legacy poll interval (ms) into an equivalent croner pattern.
 * Used to migrate mcp-poll triggers that were saved before they switched to
 * cron scheduling (backend derives at arm time; the editor derives when
 * opening a legacy config). Croner's 6-field form carries the seconds.
 */
export function intervalMsToCron(intervalMs?: number): string {
  const seconds = Math.max(5, Math.round((intervalMs ?? 60_000) / 1000));
  if (seconds < 60) {
    return `*/${seconds} * * * * *`;
  }
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) {
    return `*/${minutes} * * * *`;
  }
  const hours = Math.max(1, Math.min(23, Math.round(minutes / 60)));
  return `0 */${hours} * * *`;
}

/** A schedule a person can say in one short sentence. Anything else stays a pattern. */
export type Rhythm =
  | { every: 'seconds' | 'minutes' | 'hours'; count: number }
  /** On one day, such as "2027-01-04", and never again. */
  | { every: 'once'; on: string; at: string }
  | { every: 'day' | 'weekday'; at: string }
  /** 0 is Sunday. */
  | { every: 'week'; on: number[]; at: string }
  | { every: 'month'; on: DayOfMonth; at: string }
  | { every: 'year'; month: number; day: number; at: string };

export type Nth = 1 | 2 | 3 | 4 | 'last';

/** The 24th, the last day, or the first Monday. */
export type DayOfMonth = number | 'last' | { nth: Nth; weekday: number };

/** It has one time of day, so it starts once on each of its days. */
export function isAtMostDaily(cron: string): boolean {
  const pattern = cron.trim();
  if (pattern.startsWith('@')) return pattern !== '@hourly';
  const fields = pattern.split(/\s+/);
  return fields.slice(0, fields.length - 3).every(field => /^\d+$/.test(field));
}

/** How many of them fit into the next larger unit. A pattern starts anew with each of those, so only these steps keep the same distance. */
const ROUND = { seconds: 60, minutes: 60, hours: 24 } as const;

export const evenSteps = (every: keyof typeof ROUND): number[] =>
  Array.from({ length: ROUND[every] - 1 }, (_, index) => index + 1).filter(count => ROUND[every] % count === 0);

function stepOf(every: keyof typeof ROUND, count: string): Rhythm | undefined {
  return evenSteps(every).includes(Number(count)) ? { every, count: Number(count) } : undefined;
}

const AT = String.raw`(\d{1,2}) (\d{1,2})`;

export function rhythmOf(cron: string): Rhythm | undefined {
  const pattern = cron.trim().replace(/\s+/g, ' ');
  const match = (expression: string) => new RegExp(`^${expression}$`).exec(pattern);
  const time = ([, minute, hour]: RegExpExecArray) => `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`;
  let found: RegExpExecArray | null;
  if (match(String.raw`(?:0 )?\* \* \* \* \*`)) return { every: 'minutes', count: 1 };
  if ((found = match(String.raw`\*/(\d+) \* \* \* \* \*`))) return stepOf('seconds', found[1]);
  if ((found = match(String.raw`\*/(\d+) \* \* \* \*`))) return stepOf('minutes', found[1]);
  if (match(String.raw`0 \* \* \* \*`)) return { every: 'hours', count: 1 };
  if ((found = match(String.raw`0 \*/(\d+) \* \* \*`))) return stepOf('hours', found[1]);
  if ((found = match(String.raw`${AT} \* \* \*`))) return { every: 'day', at: time(found) };
  if ((found = match(String.raw`${AT} \* \* 1-5`))) return { every: 'weekday', at: time(found) };
  if ((found = match(String.raw`${AT} \* \* ([0-7](?:,[0-7])*)`))) return { every: 'week', on: [...new Set(found[3].split(',').map(day => Number(day) % 7))], at: time(found) };
  if ((found = match(String.raw`${AT} (\d{1,2}|L) \* \*`))) return { every: 'month', on: found[3] === 'L' ? 'last' : Number(found[3]), at: time(found) };
  if ((found = match(String.raw`${AT} \* \* ([0-7])#([1-4L])`))) {
    return { every: 'month', on: { weekday: Number(found[3]) % 7, nth: found[4] === 'L' ? 'last' : Number(found[4]) as Nth }, at: time(found) };
  }
  if ((found = match(String.raw`${AT} (\d{1,2}) (\d{1,2}) \*`))) return { every: 'year', day: Number(found[3]), month: Number(found[4]), at: time(found) };
  if ((found = match(String.raw`(\d{4}-\d\d-\d\d)T(\d\d:\d\d)(?::00)?`))) return { every: 'once', on: found[1], at: found[2] };
  return undefined;
}

function monthPattern(on: DayOfMonth): string {
  if (typeof on === 'object') return `* * ${on.weekday}#${on.nth === 'last' ? 'L' : on.nth}`;
  return `${on === 'last' ? 'L' : on} * *`;
}

export function cronOf(rhythm: Rhythm): string {
  if (rhythm.every === 'once') return `${rhythm.on}T${rhythm.at}:00`;
  if ('count' in rhythm) {
    const step = `*/${rhythm.count}`;
    if (rhythm.every === 'seconds') return `${step} * * * * *`;
    return rhythm.every === 'minutes' ? `${step} * * * *` : `0 ${step} * * *`;
  }
  const [hour, minute] = rhythm.at.split(':').map(Number);
  const at = `${minute} ${hour}`;
  switch (rhythm.every) {
    case 'day': return `${at} * * *`;
    case 'weekday': return `${at} * * 1-5`;
    case 'week': return `${at} * * ${rhythm.on.join(',')}`;
    case 'month': return `${at} ${monthPattern(rhythm.on)}`;
    case 'year': return `${at} ${rhythm.day} ${rhythm.month} *`;
  }
}

const LENGTH = { seconds: 1_000, minutes: 60_000, hours: 3_600_000 } as const;

/** The time between two starts of a pattern that keeps the same distance. */
export function periodOf(cron: string): number | undefined {
  const rhythm = rhythmOf(cron);
  return rhythm && 'count' in rhythm ? rhythm.count * LENGTH[rhythm.every] : undefined;
}
