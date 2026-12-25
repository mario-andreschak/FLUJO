import type { Translator } from '@/frontend/i18n/core';
import type { ConversationListItem, Matter } from '@/shared/types/chatPage';
import { lineOf } from '@/shared/utils/lineOf';

type Asked = Pick<ConversationListItem, 'waitingFor' | 'waitingText'>;

/** What a matter asks, as the row of its chat has it. */
export function askedBy({ kind, text }: Matter): Asked {
  return { waitingFor: kind === 'task' || kind === 'ticket' ? 'question' : kind, waitingText: lineOf(text) };
}

/** What a chat asks the person: in their language where FLUJO itself asks, else as it was written. */
export function waitingWords({ waitingFor, waitingText }: Asked, t: Translator): string | undefined {
  if (waitingFor === 'decision') return t('chat.card.cutOff');
  if (waitingFor !== 'approval' || !waitingText) return waitingText;
  return t('chat.list.wants', { tool: waitingText.replaceAll(/_+/g, ' ') });
}
