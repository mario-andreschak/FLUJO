"use client";

import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useDebouncedCallback, useTimeout } from './timing';
import { useLatest } from './useLatest';

const TYPING_PAUSE_MS = 600;
const TRY_AGAIN_MS = 5_000;

const mayWorkLater = (cause: unknown) => {
  const status = cause && typeof cause === 'object' && 'status' in cause ? cause.status : undefined;
  return typeof status !== 'number' || status >= 500 || status === 408 || status === 429;
};

export interface SavedValue<T> {
  value: T;
  change: (value: T) => void;
  /** Saves now instead of after a pause in typing. */
  flush: () => void;
  /** Why the last try failed. What was typed stays, and is tried again when that can help. */
  failure: unknown;
}

/**
 * A value that saves itself: shown at once, stored after a pause in typing, on leaving the field and on leaving
 * the page. Later values wait for earlier ones, so the newest is stored last.
 */
export function useSavedValue<T>(
  stored: T,
  save: (value: T) => Promise<unknown>,
  ready: (value: T) => boolean = () => true,
): SavedValue<T> {
  const [draft, setDraft] = useState<{ value: T } | null>(null);
  const [failure, setFailure] = useState<{ cause: unknown } | null>(null);
  const latest = useLatest({ save, ready });
  const earlier = useRef<Promise<unknown>>(Promise.resolve());

  const store = useCallback((next: { value: T }) => {
    if (!latest.current.ready(next.value)) return;
    earlier.current = earlier.current
      .then(() => latest.current.save(next.value))
      .then(() => {
        setFailure(null);
        setDraft((current) => (current === next ? null : current));
      }, (cause) => setFailure({ cause }));
  }, [latest]);
  const later = useDebouncedCallback(store, TYPING_PAUSE_MS);

  useLayoutEffect(() => later.flush, [later]);
  useTimeout(() => {
    if (draft) store(draft);
  }, draft && failure && mayWorkLater(failure.cause) ? TRY_AGAIN_MS : null, failure);

  const change = useCallback((value: T) => {
    const next = { value };
    setDraft(next);
    setFailure(null);
    later(next);
  }, [later]);

  return { value: draft ? draft.value : stored, change, flush: later.flush, failure: failure?.cause ?? null };
}
