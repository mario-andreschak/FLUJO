"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { mayWorkLater } from '@/frontend/services/personas/unsavedValues';
import { request } from '@/frontend/utils/request';
import type { ChangeTopic } from '@/shared/types/changes';
import { useLatest } from './useLatest';
import { useResetOnChange } from './useResetOnChange';
import { useUpToDate } from './useUpToDate';

/** What was read stays known here while parts of a page come and go, so they are there at once the next time. */
export const KnownAnswers = createContext<Map<string, unknown> | undefined>(undefined);

export interface Reading<Answer> {
  value: Answer | undefined;
  /** Why the last try did not work. The next one follows by itself, unless FLUJO said no. */
  failure: unknown;
  /** Somebody asked for it again, and that answer is not there yet. */
  isReadingAgain: boolean;
  show: (next: Answer | ((now: Answer) => Answer)) => void;
  readAgain: () => Promise<void>;
}

const NO_TOPICS: readonly ChangeTopic[] = [];
/** Until the second try. Each later pause is twice as long. */
const FIRST_PAUSE_MS = 500;

/**
 * What FLUJO has at `address`, asked for until there is an answer, and again after each change of the topics. What was
 * read stays while it is read again, also when `of` is another one. `null` asks for nothing. Another `read` alone asks for nothing new: whatever the
 * answer depends on belongs into the address.
 */
export function useReading<Answer extends object | string | boolean | null | undefined>(
  address: string | null,
  read: (address: string) => Promise<Answer> = request,
  topics = NO_TOPICS,
  of?: unknown,
): Reading<Answer> {
  const known = useContext(KnownAnswers);
  const knownAt = (place: string | null) => (place === null ? undefined : known?.get(place) as Answer | undefined);
  const [value, setValue] = useState(() => knownAt(address));
  const [failure, setFailure] = useState<unknown>();
  const [isReadingAgain, setIsReadingAgain] = useState(false);
  const [begun, setBegun] = useState(0);
  useResetOnChange(address, (next) => {
    setValue(knownAt(next));
    setFailure(undefined);
    setIsReadingAgain(false);
  });
  const wanted = useLatest({ address, read });
  const newest = useRef(0);
  const readNow = useCallback(async () => {
    const { address: asked, read: ask } = wanted.current;
    if (asked === null) return true;
    const turn = newest.current += 1;
    const isWanted = () => newest.current === turn && wanted.current.address === asked;
    try {
      const answer = await ask(asked);
      if (!isWanted()) return true;
      setValue(answer);
      setFailure(undefined);
      return true;
    } catch (cause) {
      if (!isWanted()) return true;
      setFailure(cause);
      return !mayWorkLater(cause);
    }
  }, [wanted]);
  const readAgain = useCallback(async () => {
    setIsReadingAgain(true);
    const isDone = await readNow();
    setIsReadingAgain(false);
    if (!isDone) setBegun((times) => times + 1);
  }, [readNow]);
  const show = useCallback((next: Answer | ((now: Answer) => Answer)) => {
    setValue((now) => (typeof next !== 'function' ? next : now && next(now)));
  }, []);
  useUpToDate(topics, readNow, { of: `${begun} ${String(of)} ${address}`, apartMs: FIRST_PAUSE_MS });
  useEffect(() => {
    if (address !== null && value) known?.set(address, value);
  }, [address, known, value]);
  return { value, failure, isReadingAgain, show, readAgain };
}
