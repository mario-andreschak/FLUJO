'use client';

import { useCallback, useState } from 'react';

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
      setProblem(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { isBusy, problem, start };
}
