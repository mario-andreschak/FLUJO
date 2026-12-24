import type { Translator } from '@/frontend/i18n/core';
import type { ConversationListItem } from '@/shared/types/chatPage';

/** What a chat asks the person: in their language where FLUJO itself asks, else as it was written. */
export function waitingWords(
  { waitingFor, waitingAbout, waitingText }: Pick<ConversationListItem, 'waitingFor' | 'waitingAbout' | 'waitingText'>,
  t: Translator,
): string | undefined {
  if (waitingAbout?.permission) return t(`chat.permission.${waitingAbout.permission}`);
  if (waitingAbout?.skill) return t('chat.card.wantsSkill', { name: waitingAbout.skill.name });
  if (waitingFor !== 'approval' || !waitingText) return waitingText;
  return t('chat.list.wants', { tool: waitingText.replaceAll(/_+/g, ' ') });
}
