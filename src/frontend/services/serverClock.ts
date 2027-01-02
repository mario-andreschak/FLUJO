"use client";

import { useState, useSyncExternalStore } from 'react';
import { useInterval } from '@/frontend/hooks/timing';
import { useIsReached } from '@/frontend/hooks/useIsReached';
import { useIsVisible } from '@/frontend/hooks/useIsVisible';
import { useOnReturn } from '@/frontend/hooks/useOnReturn';

/** What a word loses on its way is no other time. */
const SAME_CLOCK_MS = 1000;

const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** How far the clock of the computer with FLUJO is ahead of the one of this device. */
let ahead = 0;
/** What the word before said about it. */
let heardBefore: number | undefined;
const watchers = new Set<() => void>();

/**
 * Both connections say it with their first word and with every ping. A window of an earlier version passes words on
 * without it. A word can only come late, as after a phone slept: that the clock is further back counts when the next
 * word says the same.
 */
export function serverSaysItIs(time: number | undefined): void {
  if (time === undefined) return;
  const heard = time - Date.now();
  const mayBeLate = heard < ahead && heardBefore !== undefined && Math.abs(heard - heardBefore) >= SAME_CLOCK_MS;
  heardBefore = heard;
  if (mayBeLate || Math.abs(heard - ahead) < SAME_CLOCK_MS) return;
  ahead = Math.abs(heard) < SAME_CLOCK_MS ? 0 : heard;
  watchers.forEach(watcher => watcher());
}

/** The time to compare with one that the server wrote. The clock of a phone can be wrong. */
export const serverNow = (): number => Date.now() + ahead;

/** The same moment by the clock of the server. */
export const byServerClock = (deviceTime: number): number => deviceTime + ahead;

export const watchServerClock = (onChange: () => void) => {
  watchers.add(onChange);
  return () => {
    watchers.delete(onChange);
  };
};

/** `serverNow` for the page, read again every so many milliseconds. `null`: only once. It stands still while FLUJO does not answer. */
export function useServerNow(everyMs: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useInterval(() => setNow(Date.now()), useIsReached() ? everyMs : null);
  return now + useSyncExternalStore(watchServerClock, () => ahead, () => 0);
}

/** `serverNow` beside something that goes on since then: read again every second, and after a minute every minute. It rests while nobody sees the window. */
export function useNowSince(since: number): number {
  const [read, setRead] = useState(() => Date.now());
  const now = read + useSyncExternalStore(watchServerClock, () => ahead, () => 0);
  const isVisible = useIsVisible();
  const isReached = useIsReached();
  const look = () => setRead(Date.now());
  const until = now - since < MINUTE ? SECOND : MINUTE - (now - since) % MINUTE;
  useInterval(look, isVisible && isReached ? until : null);
  useOnReturn(look);
  return now;
}
