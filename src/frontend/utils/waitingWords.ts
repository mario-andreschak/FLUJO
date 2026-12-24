import type { Translator } from '@/frontend/i18n/core';
import type { ConversationListItem } from '@/shared/types/chatPage';

/** What a chat asks the person: in their language where FLUJO itself asks, else as it was written. */
export function waitingWords(
  { waitingAbout, waitingText }: Pick<ConversationListItem, 'waitingAbout' | 'waitingText'>, t: Translator,
): string | undefined {
  if (waitingAbout?.permission) return t(`chat.permission.${waitingAbout.permission}`);
  return waitingAbout?.skill ? t('chat.card.wantsSkill', { name: waitingAbout.skill.name }) : waitingText;
}
