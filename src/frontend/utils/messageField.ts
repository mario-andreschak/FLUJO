import { isTouchDevice } from '@/frontend/utils/keyboard';

/** The one field for messages of the page. */
export const MESSAGE_FIELD = 'message-field';

/** Tells whether the person is in the message box now. A keyboard on the screen comes only when somebody asks for it. */
export function goOnWriting(): boolean {
  const field = isTouchDevice() ? null : document.getElementById(MESSAGE_FIELD);
  field?.focus();
  return field !== null && document.activeElement === field;
}
