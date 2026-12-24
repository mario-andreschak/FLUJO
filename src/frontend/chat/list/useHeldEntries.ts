import { useCallback, useEffect, useMemo, useState } from 'react';
import { heldEntries, isSameList, type ListEntry } from './listEntries';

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

/**
 * The newest entries, or while `held` the ones that were shown. `of` names the list: another one shows at once. As long
 * as every chat stands where it stood it is the same array, so that only the rows that changed are painted.
 */
export function useHeldEntries(newest: readonly ListEntry[], held: boolean, of: unknown): readonly ListEntry[] {
  const [kept, setKept] = useState({ entries: newest, of });
  const shown = useMemo(() => {
    const next = held && kept.of === of ? heldEntries(kept.entries, newest) : newest;
    return isSameList(kept.entries, next) ? kept.entries : next;
  }, [held, kept, newest, of]);
  if (shown !== kept.entries || of !== kept.of) setKept({ entries: shown, of });
  return shown;
}
