'use client';

import { useCallback, useState } from 'react';
import { wordsOf } from './useServerCopy';

/** Does what the person pressed. The buttons wait meanwhile, and what went wrong is said where it was pressed. */
export function useDoing() {
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const start = useCallback(async (work: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await work();
      return true;
    } catch (error) {
      setProblem(wordsOf(error));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { isBusy, problem, start };
}
