import type { useI18n } from '@/frontend/contexts/I18nContext';
import type { Translator } from '@/frontend/i18n/core';
import type { ConversationListItem, Matter, MatterOptions, MissingThing } from '@/shared/types/chatPage';
import { lineOf } from '@/shared/utils/lineOf';

type Ended = Pick<ConversationListItem, 'lastError' | 'recovery'>;
export type Asked = Pick<ConversationListItem, 'waitingFor' | 'waitingAbout' | 'waitingText' | 'status' | 'missing'> & Ended;

/** What a matter asks, as the row of its chat has it. */
export function askedBy({ kind, text, options }: Matter): Asked {
  const [question] = kind === 'question' ? options as MatterOptions['question'] | undefined ?? [] : [];
  const { permission, skill } = question ?? {};
  const helper = kind === 'approval' ? (options as MatterOptions['approval'] | undefined)?.asks?.helper : undefined;
  const { error, recovery } = kind === 'decision' ? options as MatterOptions['decision'] | undefined ?? {} : {};
  return {
    waitingFor: kind === 'task' || kind === 'ticket' ? 'question' : kind === 'missing' ? 'decision' : kind,
    ...(kind === 'missing' ? { missing: options as MissingThing } : {}),
    waitingText: lineOf(text),
    ...(permission || skill || helper ? { waitingAbout: { permission, skill, helper } } : {}),
    ...(error ? { status: 'error' as const, lastError: error, recovery } : {}),
  };
}

/** What a row is called. What is missing may have no name any more. */
export function nameOfRow(row: Pick<ConversationListItem, 'title' | 'missing'>, t: Translator): string {
  return row.title || (row.missing ? t('chat.missing.noName') : '');
}

/** What cannot do its work because something is missing. */
export function missingWords({ kind, automations, agents }: MissingThing, { tp }: Pick<ReturnType<typeof useI18n>, 'tp'>): string {
  return [
    ...(automations.length ? [tp(kind === 'app' ? 'chat.missing.automationsNeedApp' : 'chat.missing.automationsNeedAgent', automations.length)] : []),
    ...(agents.length ? [tp('chat.missing.agentsNeedAgent', agents.length)] : []),
  ].join(' · ');
}

/** Why the work of a chat ended before it was done. The words of the program that failed stand under "Details". */
export function endedWords({ lastError, recovery }: Ended, t: Translator): string | undefined {
  if (recovery?.classification === 'interrupted') return t('chat.card.wasClosed');
  if (lastError?.app) return t(`automations.reason.${lastError.app.kind}`, { app: lastError.app.app });
  return lastError && t(`chat.card.error.${lastError.errorClass ?? 'unknown'}`);
}

/** What a chat asks the person: in their language where FLUJO itself asks, else as it was written. */
export function waitingWords(asked: Asked, i18n: Pick<ReturnType<typeof useI18n>, 't' | 'tp'>): string | undefined {
  const { t } = i18n;
  const { waitingFor, waitingAbout, waitingText, missing } = asked;
  if (missing) return missingWords(missing, i18n);
  if (waitingAbout?.permission) return t(`chat.permission.${waitingAbout.permission}`);
  if (waitingAbout?.skill) return t('chat.card.wantsSkill', { name: waitingAbout.skill.name });
  if (waitingFor === 'decision') return endedWords(asked, t) ?? t('chat.card.cutOff');
  if (waitingFor === 'note' && waitingText) return t('chat.list.wantsToRemember', { text: waitingText });
  if (waitingAbout?.helper) return t('chat.list.wantsHelper', { helper: waitingAbout.helper });
  if (waitingFor !== 'approval' || !waitingText) return waitingText;
  return t('chat.list.wants', { tool: waitingText.replaceAll(/_+/g, ' ') });
}
