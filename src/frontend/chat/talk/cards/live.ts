import { useCallback, useEffect, useState } from 'react';
import { useInterval } from '@/frontend/hooks/timing';
import { useLatest } from '@/frontend/hooks/useLatest';

const READ_EVERY = 3000;

/**
 * Work beside the talk, such as a team: read when it is shown and whenever `since` changes, and again and again while
 * it goes on and somebody looks. A failed read keeps what was known and is made again.
 */
export function useLive<Value>(read: () => Promise<Value>, goesOn: (value: Value) => boolean, since?: unknown) {
  const [known, setKnown] = useState<{ value?: Value; hasFailed?: boolean }>({});
  const latest = useLatest(read);
  const readAgain = useCallback(() => latest.current().then(
    value => setKnown({ value }),
    () => setKnown(before => ({ ...before, hasFailed: true })),
  ), [latest]);
  useEffect(() => { void readAgain(); }, [readAgain, since]);
  const isAlive = known.hasFailed || (known.value !== undefined && goesOn(known.value));
  useInterval(() => {
    if (document.visibilityState === 'visible') void readAgain();
  }, isAlive ? READ_EVERY : null);
  return { value: known.value, readAgain };
}
