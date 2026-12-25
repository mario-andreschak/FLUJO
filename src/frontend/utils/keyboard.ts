import type { KeyboardEvent } from 'react';

/** The keyboard comes up over the page when a field gets the cursor. */
export const isTouchDevice = () => window.matchMedia('(hover: none) and (pointer: coarse)').matches;

/** The key belongs to a word that is still being put together, as in Chinese. Some browsers only say so by this number. */
export const isPartOfWord = ({ nativeEvent, keyCode }: KeyboardEvent) => nativeEvent.isComposing || keyCode === 229;

/** Enter sends, except where the keyboard is on the screen: there it begins a new line, because it is easily hit. */
export const isSendKey = ({ key, shiftKey, altKey, ctrlKey, metaKey }: KeyboardEvent) =>
  key === 'Enter' && !shiftKey && !altKey && (ctrlKey || metaKey || !isTouchDevice());
