"use client";

import { useCallback, useLayoutEffect, useMemo, useSyncExternalStore } from 'react';
import { unsavedValues, type UnsavedValue } from '@/frontend/services/personas/unsavedValues';
import { useLatest } from './useLatest';

export interface SavedValue<T> {
  value: T;
  change: (value: T) => void;
  /** Saves now. Call it when the field is left. */
  flush: () => void;
  /** Why the last try failed. What was typed stays, and is tried again when that can help. */
  failure: unknown;
}

const nothing = () => undefined;

/**
 * A value that saves itself: shown at once, stored after a pause in typing, on leaving the field and on leaving
 * the page, or only on leaving with `onlyWhenLeft`. Until that has worked it is kept under its key, also while the field is not on the page.
 */
export function useSavedValue<T>(
  key: string,
  stored: T,
  save: (value: T, before: T) => Promise<unknown>,
  ready: (value: T) => boolean = () => true,
  onlyWhenLeft = false,
): SavedValue<T> {
  const draft = useSyncExternalStore(unsavedValues.watch, () => unsavedValues.get(key), nothing) as UnsavedValue<T> | undefined;
  const latest = useLatest({ save, ready, stored });
  const way = useMemo(() => ({
    save: (value: T, before: T) => latest.current.save(value, before),
    ready: (value: T) => latest.current.ready(value),
    onlyWhenLeft,
  }), [latest, onlyWhenLeft]);
  useLayoutEffect(() => unsavedValues.show(key, way), [key, way]);
  const change = useCallback((value: T) => unsavedValues.change(key, value, way, latest.current.stored), [key, latest, way]);
  const flush = useCallback(() => unsavedValues.flush(key), [key]);
  return { value: draft ? draft.value : stored, change, flush, failure: draft?.failure ?? null };
}
