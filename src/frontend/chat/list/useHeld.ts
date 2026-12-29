import { useCallback, useEffect, useMemo, useRef, useState, type FocusEvent } from 'react';

/**
 * Whether the person is about to click in this place: the pointer is over it, and the person neither writes somewhere
 * nor went to another window. `letGo` ends it, for example after the click did something.
 */
export function usePointerIsHere() {
  const [isHere, setIsHere] = useState(false);
  const place = useRef<HTMLElement | null>(null);
  const letGo = useCallback(() => setIsHere(false), []);
  const ref = useCallback((node: HTMLElement | null) => {
    place.current = node;
    return () => {
      place.current = null;
      letGo();
    };
  }, [letGo]);

  useEffect(() => {
    if (!isHere) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      if (place.current && event.target instanceof Node && !place.current.contains(event.target)) letGo();
    };
    document.addEventListener('input', letGo);
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('blur', letGo);
    return () => {
      document.removeEventListener('input', letGo);
      document.removeEventListener('pointerdown', onPointerDown, true);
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
 * Whether the focus is in this place. React says nothing when it takes the focused element away itself, so after every
 * change it is looked for.
 */
export function useFocusIsHere() {
  const [isHere, setIsHere] = useState(false);
  const place = useRef<HTMLElement>(null);
  const look = useCallback(() => setIsHere(place.current?.contains(document.activeElement) ?? false), []);
  useEffect(look);
  const handlers = useMemo(() => ({
    onFocus(event: FocusEvent<HTMLElement>) {
      place.current = event.currentTarget;
      look();
    },
    onBlur(event: FocusEvent) { setIsHere(event.currentTarget.contains(event.relatedTarget)); },
  }), [look]);
  return { isHere, handlers };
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
