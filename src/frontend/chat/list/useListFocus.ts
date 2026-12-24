import { useMemo, useRef } from 'react';

/**
 * Whether the focus is in the list or in what the list has opened. React says nothing when it takes the focused element
 * away itself, so then the focus still counts as here, and the list can give it back.
 */
export function useListFocus() {
  const isHere = useRef(false);
  const handlers = useMemo(() => ({
    onFocus() { isHere.current = true; },
    onBlur(event: React.FocusEvent) {
      const isWindowLeft = document.activeElement === event.target;
      if (!isWindowLeft) isHere.current = false;
    },
  }), []);
  return { isHere, handlers };
}

export type ListFocus = ReturnType<typeof useListFocus>;
