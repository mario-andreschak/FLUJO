import { useSyncExternalStore } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { everyFew } from '@/frontend/hooks/timing';
import { serverNow, watchServerClock } from '@/frontend/services/serverClock';
import type { MatterMachine } from '@/shared/types/chatPage';

type I18n = ReturnType<typeof useI18n>;

const LOOK_AT_THE_CLOCK_MS = 60_000;

/** When the day began that was so many days ago. */
export function startOfDay(time: number, daysAgo = 0): number {
  const day = new Date(time);
  day.setDate(day.getDate() - daysAgo);
  return day.setHours(0, 0, 0, 0);
}

/** As a date field and the server write it: "2026-12-31". */
export function dayOf(time: number): string {
  const day = new Date(time);
  const parts = [day.getMonth() + 1, day.getDate()].map(part => String(part).padStart(2, '0'));
  return [day.getFullYear(), ...parts].join('-');
}

const watchClocks = (onChange: () => void) => {
  const stops = [watchServerClock(onChange), everyFew(onChange, LOOK_AT_THE_CLOCK_MS)];
  return () => stops.forEach(stop => stop());
};
export const startOfToday = () => startOfDay(serverNow());

export const useStartOfToday = (): number => useSyncExternalStore(watchClocks, startOfToday, startOfToday);

/** The clock for today, with the day for any other day. */
export function timeWords(time: number, today: number, { formatNearTime }: Pick<I18n, 'formatNearTime'>): string {
  return formatNearTime(time, { now: today });
}

/** "Since 14:05" today, else with the day. */
export function sayDayOf(time: number, today: number, { t, formatDay, formatNearTime }: Pick<I18n, 't' | 'formatDay' | 'formatNearTime'>): string {
  return startOfDay(time) === today
    ? t('chat.since.time', { time: formatNearTime(time, { now: today }) })
    : t('chat.since.date', { date: formatDay(time, { now: today }) });
}

/** Where an answer to a linked machine is that this machine does not have yet. */
export function sayAnswer({ name, knownAt, isAsleep }: MatterMachine, { t }: Pick<I18n, 't'>): string {
  return t(knownAt === undefined || isAsleep ? 'chat.elsewhere.answerOnItsWay' : 'chat.elsewhere.answerWaits', { machine: name });
}

/** The name of a linked machine, and how old its words are while it does not answer. */
export function sayMachine({ name, knownAt }: MatterMachine, today: number, i18n: Pick<I18n, 't' | 'formatNearTime'>): string {
  return knownAt === undefined ? name : i18n.t('chat.elsewhere.asOf', { machine: name, time: timeWords(knownAt, today, i18n) });
}
