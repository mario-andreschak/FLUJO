import { useCallback, useEffect, useRef, useState } from 'react';
import { problemOf, type ChatProblem, type Waiting } from '../store';

interface Doing {
  isBusy: boolean;
  /** Why it did not work, or that the server does not answer yet. */
  problem?: ChatProblem;
}

/** Does something that can take long or fail. Whoever looks away does not stop it. */
export function useDoing() {
  const [state, setState] = useState<Doing>({ isBusy: false });
  const isThere = useRef(false);
  const current = useRef<AbortController>(undefined);
  useEffect(() => {
    isThere.current = true;
    return () => { isThere.current = false; };
  }, []);

  /** `onDone` gets the result only while this part is still there. */
  const run = useCallback(async <Result>(
    work: (waiting: Required<Waiting>) => Promise<Result>, onDone?: (result: Result) => void,
  ) => {
    const controller = new AbortController();
    current.current = controller;
    setState({ isBusy: true });
    const onTrouble = (error?: unknown) => setState({
      isBusy: true, ...(error ? { problem: { ...problemOf(error), key: 'chat.page.notAnsweredYet' } } : {}),
    });
    try {
      const result = await work({ signal: controller.signal, onTrouble });
      setState({ isBusy: false });
      if (isThere.current) onDone?.(result);
    } catch (error) {
      setState({ isBusy: false, problem: problemOf(error) });
    }
  }, []);

  /** The person does not want it any more. */
  const cancel = useCallback(() => current.current?.abort(), []);
  /** The person has read what went wrong. */
  const forget = useCallback(() => setState(({ isBusy }) => ({ isBusy })), []);
  return { ...state, run, cancel, forget };
}
