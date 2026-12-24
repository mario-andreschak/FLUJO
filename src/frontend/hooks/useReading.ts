"use client";

import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { mayWorkLater } from '@/frontend/services/personas/unsavedValues';
import { request } from '@/frontend/utils/request';
import { useInterval } from './timing';

const TRY_AGAIN_MS = 5_000;

/** What was read stays known here while parts of a page come and go, so they are there at once the next time. */
export const KnownAnswers = createContext<Map<string, unknown> | undefined>(undefined);

export interface Reading<Answer> {
  value: Answer | undefined;
  /** Why the last try did not work. The next one follows by itself, unless FLUJO said no. */
  failure: unknown;
  show: (next: Answer | ((now: Answer) => Answer)) => void;
  readAgain: () => Promise<void>;
}

/** What FLUJO has at `address`, asked for until there is an answer. `null` asks for nothing. */
export function useReading<Answer extends object>(
  address: string | null,
  read: (address: string) => Promise<Answer> = request,
): Reading<Answer> {
  const known = useContext(KnownAnswers);
  const [value, setValue] = useState(() => (address === null ? undefined : known?.get(address) as Answer | undefined));
  const [failure, setFailure] = useState<unknown>();
  const readAgain = useCallback(async () => {
    if (address === null) return;
    try {
      setValue(await read(address));
      setFailure(undefined);
    } catch (cause) {
      setFailure(cause);
    }
  }, [address, read]);
  const show = useCallback((next: Answer | ((now: Answer) => Answer)) => {
    setValue((now) => (typeof next !== 'function' ? next : now && next(now)));
  }, []);
  useEffect(() => { void readAgain(); }, [readAgain]);
  useEffect(() => {
    if (address !== null && value) known?.set(address, value);
  }, [address, known, value]);
  useInterval(() => void readAgain(), failure && mayWorkLater(failure) ? TRY_AGAIN_MS : null);
  return { value, failure, show, readAgain };
}
