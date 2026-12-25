"use client";

import { useState, useSyncExternalStore } from 'react';
import { useInterval } from '@/frontend/hooks/timing';

/** What a word loses on its way is no other time. */
const SAME_CLOCK_MS = 1000;

/** How far the clock of the computer with FLUJO is ahead of the one of this device. */
let ahead = 0;
const watchers = new Set<() => void>();

/** Both connections say it with their first word and with every ping. A window of an earlier version passes words on without it. */
export function serverSaysItIs(time: number | undefined): void {
  if (time === undefined) return;
  const heard = time - Date.now();
  if (Math.abs(heard - ahead) < SAME_CLOCK_MS) return;
  ahead = Math.abs(heard) < SAME_CLOCK_MS ? 0 : heard;
  watchers.forEach(watcher => watcher());
}

/** The time to compare with one that the server wrote. The clock of a phone can be wrong. */
export const serverNow = (): number => Date.now() + ahead;

/** The same moment by the clock of the server. */
export const byServerClock = (deviceTime: number): number => deviceTime + ahead;

const watch = (onChange: () => void) => {
  watchers.add(onChange);
  return () => {
    watchers.delete(onChange);
  };
};

/** `serverNow` for the page, read again every so many milliseconds. `null`: only once. */
export function useServerNow(everyMs: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useInterval(() => setNow(Date.now()), everyMs);
  return now + useSyncExternalStore(watch, () => ahead, () => 0);
}
