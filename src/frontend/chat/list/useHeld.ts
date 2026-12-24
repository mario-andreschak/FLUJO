import { useCallback, useEffect, useMemo, useState } from 'react';

/**
 * Whether the person is about to click in this place: the pointer is over it, and the person neither writes somewhere
 * nor went to another window. `letGo` ends it, for example after the click did something.
 */
export function usePointerIsHere() {
  const [isHere, setIsHere] = useState(false);
  const letGo = useCallback(() => setIsHere(false), []);
  const ref = useCallback(() => letGo, [letGo]);

  useEffect(() => {
    if (!isHere) return undefined;
    document.addEventListener('input', letGo);
    window.addEventListener('blur', letGo);
    return () => {
      document.removeEventListener('input', letGo);
      window.removeEventListener('blur', letGo);
    };
  }, [isHere, letGo]);

  return useMemo(() => {
    const stay = () => setIsHere(true);
    return {
      isHere,
      letGo,
      handlers: { ref, onPointerMove: stay, onPointerDown: stay, onWheel: stay, onPointerLeave: letGo },
    };
  }, [isHere, letGo, ref]);
}

interface Holding<T> {
  held: boolean;
  /** Names what is shown: something else shows at once. */
  of?: unknown;
  hold: (shown: T, next: T) => T;
  /** Whether everything stands where it stood. */
  isSame: (shown: T, next: T) => boolean;
}

/**
 * The newest value, or while `held` what `hold` keeps of the one that was shown. As long as everything stands where it
 * stood it is the same object, so that only the rows that changed are painted.
 */
export function useHeld<T>(newest: T, { held, of, hold, isSame }: Holding<T>): T {
  const [kept, setKept] = useState({ value: newest, of });
  const shown = useMemo(() => {
    const next = held && kept.of === of ? hold(kept.value, newest) : newest;
    return isSame(kept.value, next) ? kept.value : next;
  }, [held, hold, isSame, kept, newest, of]);
  if (shown !== kept.value || of !== kept.of) setKept({ value: shown, of });
  return shown;
}
