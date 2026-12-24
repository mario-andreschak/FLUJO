import { useSyncExternalStore } from 'react';

function subscribe(onChange: () => void): () => void {
  const { visualViewport } = window;
  visualViewport?.addEventListener('resize', onChange);
  return () => visualViewport?.removeEventListener('resize', onChange);
}

/** Zooming in makes the visible part smaller too, and that is no keyboard. */
function read(): number {
  const { visualViewport, innerHeight } = window;
  return visualViewport ? Math.max(0, Math.round(innerHeight - visualViewport.height * visualViewport.scale)) : 0;
}

/** How much of the page the keyboard on the screen covers. */
export const useKeyboardHeight = (): number => useSyncExternalStore(subscribe, read, () => 0);
