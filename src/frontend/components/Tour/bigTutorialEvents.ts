export const BIG_TUTORIAL_EVENT = 'flujo:big-tutorial';

export type BigTutorialEventDetail =
  | { type: 'conversation-created'; conversationId: string }
  | { type: 'chat-run-status'; conversationId: string; status: 'running' | 'completed' | 'error' }
  | { type: 'send-example'; conversationId: string; message: string }
  | { type: 'open-chat-flow-picker'; query: string }
  | { type: 'open-app-marketplace' };

export function emitBigTutorialEvent(detail: BigTutorialEventDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<BigTutorialEventDetail>(BIG_TUTORIAL_EVENT, { detail }));
}

export function isBigTutorialEvent(event: Event): event is CustomEvent<BigTutorialEventDetail> {
  return event instanceof CustomEvent && !!event.detail && typeof event.detail.type === 'string';
}
