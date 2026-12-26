'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useLatest } from '@/frontend/hooks/useLatest';

/** What the person sees and has chosen around a part. An answer from before it changed is not what they want now. */
export const Situation = createContext('');

/** Does something that can take long or fail, and says that it runs or why it did not work. */
export function useDoing(): {
  isBusy: boolean;
  /** The words of the program that failed. They belong behind "Details". */
  failed?: string;
  /** Its own word for the reason, when it has one. */
  code?: string;
  /** `onDone` gets the result only while this part is still there and nothing else was chosen. */
  run<Result>(work: () => Promise<Result>, onDone?: (result: Result) => void): Promise<void>;
} {
  const [state, setState] = useState<{ isBusy: boolean; failed?: string; code?: string }>({ isBusy: false });
  const situation = useLatest(useContext(Situation));
  const isThere = useRef(false);
  useEffect(() => {
    isThere.current = true;
    return () => { isThere.current = false; };
  }, []);

  const run = useCallback(async <Result>(work: () => Promise<Result>, onDone?: (result: Result) => void) => {
    const before = situation.current;
    setState({ isBusy: true });
    try {
      const result = await work();
      setState({ isBusy: false });
      if (isThere.current && situation.current === before) onDone?.(result);
    } catch (error) {
      setState({ isBusy: false, failed: error instanceof Error ? error.message : String(error), code: (error as { code?: string } | null)?.code });
    }
  }, [situation]);
  return { ...state, run };
}
