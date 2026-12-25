"use client";

import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { useLatest } from './useLatest';

/** After this long a read counts as stuck, and the timer reads again beside it. */
const STUCK_READ_MS = 60_000;

/** A ref that says whether the component is still on screen, for work that ends after an await. */
export function useOnScreen(): RefObject<boolean> {
  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    return () => { onScreen.current = false; };
  }, []);
  return onScreen;
}

export interface FreshRead {
  /** Reads now, also beside a read that is under way. Settles when this read has ended, with `false` when it failed. */
  readNow: () => Promise<boolean>;
  /** For a timer: reads unless a read is under way. */
  readWhenIdle: () => void;
}

/**
 * Reads something again and again without losing slow answers: every read is shown unless a later one was shown
 * before it. Once the component is gone nothing is read or shown any more, so give it a `key` when it is about
 * something else.
 */
export function useFreshRead<T>(source: () => Promise<T>, onRead: (value: T) => void, onFailed: (error: unknown) => void): FreshRead {
  const latest = useLatest({ source, onRead, onFailed });
  const onScreen = useOnScreen();
  const reads = useRef({ started: 0, startedAt: 0, shown: 0, underWay: 0 });

  const readNow = useCallback(async () => {
    if (!onScreen.current) return true;
    const state = reads.current;
    const id = ++state.started;
    state.startedAt = Date.now();
    state.underWay += 1;
    const { works, show } = await latest.current.source().then(
      (value) => ({ works: true, show: () => latest.current.onRead(value) }),
      (error: unknown) => ({ works: false, show: () => latest.current.onFailed(error) }),
    );
    state.underWay -= 1;
    if (onScreen.current && id >= state.shown) {
      state.shown = id;
      show();
    }
    return works;
  }, [latest, onScreen]);

  const readWhenIdle = useCallback(() => {
    const { underWay, startedAt } = reads.current;
    if (underWay === 0 || Date.now() - startedAt >= STUCK_READ_MS) void readNow();
  }, [readNow]);

  return { readNow, readWhenIdle };
}
