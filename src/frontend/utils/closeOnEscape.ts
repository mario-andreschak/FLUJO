import type { KeyboardEvent } from 'react';

/** Escape closes this small form, and not what it stands in. */
export const closeOnEscape = (close: () => void) => (event: KeyboardEvent): void => {
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  event.preventDefault();
  event.stopPropagation();
  close();
};
