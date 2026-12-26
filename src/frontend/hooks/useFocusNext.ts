import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Puts the focus where the person goes on, as soon as that place is on the page: on the button that comes back in the
 * place of a field, or at once on what was just made.
 */
export function useFocusNext<Target extends HTMLElement = HTMLButtonElement>(atFirst = false) {
  const target = useRef<Target>(null);
  const [wish, setWish] = useState(atFirst ? 1 : 0);
  useEffect(() => { if (wish) target.current?.focus(); }, [wish]);
  return [target, useCallback(() => setWish(count => count + 1), [])] as const;
}
