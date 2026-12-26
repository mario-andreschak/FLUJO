import { useEffect, useOptimistic } from 'react';

const listeners = new Set<(to: URL) => void>();

/** Next.js says so at each click on a link, each `router.push` and each step back or forward, inside the transition that ends with the page. */
export function tellWhereGoing(address: string): void {
  const to = new URL(address, window.location.href);
  if (to.origin === window.location.origin) listeners.forEach(listener => listener(to));
}

/** `here`. From the click on a link until its page is there, or the way led elsewhere, what `at` says of the address of the link. */
export function useOnTheWay<Value>(here: Value, at: (to: URL) => Value): Value {
  const [value, setValue] = useOptimistic(here);
  useEffect(() => {
    const listen = (to: URL) => setValue(() => at(to));
    listeners.add(listen);
    return () => { listeners.delete(listen); };
  }, [at, setValue]);
  return value;
}

const itself = (to: URL): URL | undefined => to;

/** The address the person is on the way to, if any. */
export const useGoingTo = (): URL | undefined => useOnTheWay(undefined, itself);
