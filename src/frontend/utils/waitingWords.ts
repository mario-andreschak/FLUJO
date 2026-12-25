import type { Translator } from '@/frontend/i18n/core';
import type { ConversationListItem, Matter, MatterOptions } from '@/shared/types/chatPage';
import { lineOf } from '@/shared/utils/lineOf';

type Asked = Pick<ConversationListItem, 'waitingFor' | 'waitingAbout' | 'waitingText'>;

/** What a matter asks, as the row of its chat has it. */
export function askedBy({ kind, text, options }: Matter): Asked {
  const [question] = kind === 'question' ? options as MatterOptions['question'] | undefined ?? [] : [];
  const { permission, skill } = question ?? {};
  return {
    waitingFor: kind === 'task' || kind === 'ticket' ? 'question' : kind,
    waitingText: lineOf(text),
    ...(permission || skill ? { waitingAbout: { permission, skill } } : {}),
  };
}

/** What a chat asks the person: in their language where FLUJO itself asks, else as it was written. */
export function waitingWords({ waitingFor, waitingAbout, waitingText }: Asked, t: Translator): string | undefined {
  if (waitingAbout?.permission) return t(`chat.permission.${waitingAbout.permission}`);
  if (waitingAbout?.skill) return t('chat.card.wantsSkill', { name: waitingAbout.skill.name });
  if (waitingFor !== 'approval' || !waitingText) return waitingText;
  return t('chat.list.wants', { tool: waitingText.replaceAll(/_+/g, ' ') });
}
