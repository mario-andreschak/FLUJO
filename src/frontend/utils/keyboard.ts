import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

export const isAppleDevice = () => /Mac|iPhone|iPad/.test(navigator.platform);

/** The keyboard comes up over the page when a field gets the cursor. */
export const isTouchDevice = () => window.matchMedia('(hover: none) and (pointer: coarse)').matches;

/** The key belongs to a word that is still being put together, as in Chinese. Some browsers only say so by this number. */
export const isPartOfWord = ({ nativeEvent, keyCode }: ReactKeyboardEvent) => nativeEvent.isComposing || keyCode === 229;

/** Enter sends, except where the keyboard is on the screen: there it begins a new line, because it is easily hit. */
export const isSendKey = ({ key, shiftKey, altKey, ctrlKey, metaKey }: ReactKeyboardEvent) =>
  key === 'Enter' && !shiftKey && !altKey && (ctrlKey || metaKey || !isTouchDevice());

/**
 * Ctrl or, on a Mac, Command with this letter or sign. The letter counts as it stands on the keyboard; where the keyboard
 * has other letters, as in Russian or Greek, the key at its place does.
 */
export function isShortcut(event: KeyboardEvent, letter: string, withShift = false): boolean {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return false;
  const key = event.key.toLowerCase();
  if (!/^[a-z]$/.test(letter)) return key === letter;
  return event.shiftKey === withShift && (key === letter || (!/^[a-z]$/.test(key) && event.code === `Key${letter.toUpperCase()}`));
}


const NOT_TYPED_IN = ['button', 'checkbox', 'color', 'file', 'radio', 'range', 'reset', 'submit'].map(type => `[type="${type}"]`);
const FIELDS = `input:not(${NOT_TYPED_IN}), textarea, [contenteditable="true"]`;

/** The field somebody types text in. */
export const fieldOf = (target: EventTarget | null) => target instanceof Element ? target.closest(FIELDS) : null;

export const isInField = (target: EventTarget | null) => target instanceof Element && target.closest(`${FIELDS}, select`) !== null;

function hasOwnUndo(target: EventTarget | null): boolean {
  const field = fieldOf(target);
  if (!field) return false;
  return field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field.value !== '' : Boolean(field.textContent);
}

/** Ctrl+Z, except in a field with something in it: there it undoes what was typed. */
export const isUndoKey = (event: KeyboardEvent) =>
  isShortcut(event, 'z') && !hasOwnUndo(event.target);

/** The person does something, and does not only look around with Tab, the arrows or a scroll key. */
export const goesOnWorking = (event: Event) =>
  !(event instanceof KeyboardEvent) || event.key.length === 1 || ['Enter', 'Backspace', 'Delete'].includes(event.key);
