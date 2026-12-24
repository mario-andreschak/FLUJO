"use client";

import { useEffect, useState } from 'react';
import { useTimeout } from './timing';
import { useLatest } from './useLatest';
import { useResetOnChange } from './useResetOnChange';

const AGAIN_MS = 10_000;

export interface Answer<T> {
  /** Missing until FLUJO has answered once. A later failure does not take it away. */
  answer?: T;
  isFailed: boolean;
  readAgain: () => void;
}

/** What FLUJO says about one thing. A read that failed is told apart from an empty answer and is tried again by itself. Without `about` nothing is asked. */
export function useAnswer<T>(about: string | undefined, read: () => Promise<T>): Answer<T> {
  const [answer, setAnswer] = useState<{ value: T }>();
  const [failures, setFailures] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const latestRead = useLatest(read);
  useResetOnChange(about, () => {
    setAnswer(undefined);
    setFailures(0);
  });
  useEffect(() => {
    if (about === undefined) return undefined;
    let isWanted = true;
    latestRead.current().then(value => {
      if (!isWanted) return;
      setAnswer({ value });
      setFailures(0);
    }, () => { if (isWanted) setFailures(count => count + 1); });
    return () => { isWanted = false; };
  }, [about, attempt, latestRead]);
  const readAgain = () => setAttempt(count => count + 1);
  useTimeout(readAgain, failures ? AGAIN_MS : null, failures);
  return { answer: answer?.value, isFailed: failures > 0, readAgain };
}
