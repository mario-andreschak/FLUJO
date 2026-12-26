import { fleetErrorTitle } from '@/frontend/components/Chat/fleetTexts';
import type { Translator } from '@/frontend/i18n/core';
import type { ConversationListItem, Matter, MatterOptions } from '@/shared/types/chatPage';
import { HOST_ACCESS_REQUIRED } from '@/shared/types/accounts';
import { lineOf } from '@/shared/utils/lineOf';

type Ended = Pick<ConversationListItem, 'lastError' | 'recovery'>;
type Asked = Pick<ConversationListItem, 'waitingFor' | 'waitingAbout' | 'waitingText' | 'status'> & Ended;

/** What a matter asks, as the row of its chat has it. */
export function askedBy({ kind, text, options }: Matter): Asked {
  const [question] = kind === 'question' ? options as MatterOptions['question'] | undefined ?? [] : [];
  const { permission, skill } = question ?? {};
  const helper = kind === 'approval' ? (options as MatterOptions['approval'] | undefined)?.asks?.helper : undefined;
  const { error, recovery } = kind === 'decision' ? options as MatterOptions['decision'] | undefined ?? {} : {};
  return {
    waitingFor: kind === 'task' || kind === 'ticket' ? 'question' : kind,
    waitingText: lineOf(text),
    ...(permission || skill || helper ? { waitingAbout: { permission, skill, helper } } : {}),
    ...(error ? { status: 'error' as const, lastError: error, recovery } : {}),
  };
}

/** Why the work of a chat ended before it was done. The words of the program that failed stand under "Details". */
export function endedWords({ lastError, recovery }: Ended, t: Translator): string | undefined {
  const machine = fleetErrorTitle(lastError?.fleet, t);
  if (machine) return machine;
  if (recovery?.classification === 'interrupted') return t('chat.card.wasClosed');
  if (lastError?.code === HOST_ACCESS_REQUIRED) return t('people.app.host');
  if (lastError?.app) return t(`automations.reason.${lastError.app.kind}`, { app: lastError.app.app });
  return lastError && t(`chat.card.error.${lastError.errorClass ?? 'unknown'}`);
}

/** What a chat asks the person: in their language where FLUJO itself asks, else as it was written. */
export function waitingWords(asked: Asked, t: Translator): string | undefined {
  const { waitingFor, waitingAbout, waitingText } = asked;
  if (waitingAbout?.permission) return t(`chat.permission.${waitingAbout.permission}`);
  if (waitingAbout?.skill) return t('chat.card.wantsSkill', { name: waitingAbout.skill.name });
  if (waitingFor === 'decision') return endedWords(asked, t) ?? t('chat.card.cutOff');
  if (waitingFor === 'note' && waitingText) return t('chat.list.wantsToRemember', { text: waitingText });
  if (waitingAbout?.helper) return t('chat.list.wantsHelper', { helper: waitingAbout.helper });
  if (waitingFor !== 'approval' || !waitingText) return waitingText;
  return t('chat.list.wants', { tool: waitingText.replaceAll(/_+/g, ' ') });
}
