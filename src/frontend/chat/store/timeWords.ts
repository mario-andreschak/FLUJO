import { useSyncExternalStore } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { everyFew } from '@/frontend/hooks/timing';
import { serverNow, watchServerClock } from '@/frontend/services/serverClock';
import type { MatterMachine } from '@/shared/types/chatPage';

type I18n = ReturnType<typeof useI18n>;

const LOOK_AT_THE_CLOCK_MS = 60_000;

export const clock = { hour: 'numeric', minute: '2-digit' } as const;

/** When the day began that was so many days ago. */
export function startOfDay(time: number, daysAgo = 0): number {
  const day = new Date(time);
  day.setDate(day.getDate() - daysAgo);
  return day.setHours(0, 0, 0, 0);
}

const watchClocks = (onChange: () => void) => {
  const stops = [watchServerClock(onChange), everyFew(onChange, LOOK_AT_THE_CLOCK_MS)];
  return () => stops.forEach(stop => stop());
};
const startOfToday = () => startOfDay(serverNow());

export const useStartOfToday = (): number => useSyncExternalStore(watchClocks, startOfToday, startOfToday);

/** The clock for today, with the day for any other day. */
export function timeWords(time: number, today: number, { formatDate }: Pick<I18n, 'formatDate'>): string {
  return formatDate(time, startOfDay(time) === today ? clock : { ...clock, day: 'numeric', month: 'short' });
}

const DAYS_WITH_A_NAME = 6;

/** "Since 14:05" today, "Since Friday" within a week, else with the date. */
export function sayDayOf(time: number, today: number, { t, formatDate }: Pick<I18n, 't' | 'formatDate'>): string {
  if (startOfDay(time) === today) return t('chat.since.time', { time: formatDate(time, clock) });
  return time >= startOfDay(today, DAYS_WITH_A_NAME)
    ? t('chat.since.day', { day: formatDate(time, { weekday: 'long' }) })
    : t('chat.since.date', { date: formatDate(time, { day: 'numeric', month: 'long' }) });
}

/** Where an answer to a linked machine is that this machine does not have yet. */
export function sayAnswer({ name, knownAt, isAsleep }: MatterMachine, { t }: Pick<I18n, 't'>): string {
  return t(knownAt === undefined || isAsleep ? 'chat.elsewhere.answerOnItsWay' : 'chat.elsewhere.answerWaits', { machine: name });
}

/** The name of a linked machine, and how old its words are while it does not answer. */
export function sayMachine({ name, knownAt }: MatterMachine, today: number, i18n: Pick<I18n, 't' | 'formatDate'>): string {
  return knownAt === undefined ? name : i18n.t('chat.elsewhere.asOf', { machine: name, time: timeWords(knownAt, today, i18n) });
}
