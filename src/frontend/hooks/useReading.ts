"use client";

import { createContext, useCallback, useContext, useEffect, useState } from 'react';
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
  show: (next: Answer | ((now: Answer) => Answer)) => void;
  readAgain: () => Promise<boolean>;
}

const NO_TOPICS: readonly ChangeTopic[] = [];

/** What FLUJO has at `address`, asked for until there is an answer, and again after each change of the topics. `null` asks for nothing. */
export function useReading<Answer extends object | string | null>(
  address: string | null,
  read: (address: string) => Promise<Answer> = request,
  topics = NO_TOPICS,
): Reading<Answer> {
  const known = useContext(KnownAnswers);
  const knownAt = (place: string | null) => (place === null ? undefined : known?.get(place) as Answer | undefined);
  const [value, setValue] = useState(() => knownAt(address));
  const [failure, setFailure] = useState<unknown>();
  useResetOnChange(address, (next) => {
    setValue(knownAt(next));
    setFailure(undefined);
  });
  const wanted = useLatest({ address, read });
  const readAgain = useCallback(async () => {
    if (address === null) return true;
    const isWanted = () => wanted.current.address === address;
    try {
      const answer = await wanted.current.read(address);
      if (!isWanted()) return true;
      setValue(answer);
      setFailure(undefined);
      return true;
    } catch (cause) {
      if (isWanted()) setFailure(cause);
      return !mayWorkLater(cause);
    }
  }, [address, wanted]);
  const show = useCallback((next: Answer | ((now: Answer) => Answer)) => {
    setValue((now) => (typeof next !== 'function' ? next : now && next(now)));
  }, []);
  useUpToDate(topics, readAgain, { of: address });
  useEffect(() => {
    if (address !== null && value) known?.set(address, value);
  }, [address, known, value]);
  return { value, failure, show, readAgain };
}
