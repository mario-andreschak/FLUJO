import type { KeyboardEvent } from 'react';

/** So long Material UI waits for the next letter of a name. */
const NAME_ENDS_MS = 500;

/**
 * Somebody finds an entry of a menu by typing its name. A space in the middle of the name is a part of it. Material UI
 * would take it for the key that chooses the entry.
 */
export function spacesInNames() {
  let typedAt = -NAME_ENDS_MS;
  let isInName = false;
  const isTyping = ({ target }: KeyboardEvent) => target instanceof HTMLInputElement;
  return {
    onKeyDownCapture(event: KeyboardEvent) {
      if (isTyping(event) || event.key.length !== 1) return;
      const isSpace = event.key === ' ';
      isInName = Date.now() - typedAt < NAME_ENDS_MS;
      if (isSpace && isInName) event.preventDefault();
      if (!isSpace || isInName) typedAt = Date.now();
    },
    onKeyUpCapture(event: KeyboardEvent) {
      if (event.key === ' ' && isInName && !isTyping(event)) event.preventDefault();
    },
  };
}
