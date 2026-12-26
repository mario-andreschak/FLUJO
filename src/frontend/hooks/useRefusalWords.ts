import { useCallback } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { mayWorkLater } from '@/frontend/services/personas/unsavedValues';

const WORDS: Readonly<Record<string, TranslationKey>> = {
  ADMIN_REQUIRED: 'refused.admin',
  HOST_ACCESS_REQUIRED: 'refused.host',
  WORKSPACE_ADMIN_REQUIRED: 'refused.workspace',
  TEAM_VIEW_ONLY: 'refused.viewOnly',
  THIS_COMPUTER_ONLY: 'refused.thisComputer',
  COMPUTER_UNKNOWN: 'refused.computerUnknown',
  REACH_GIVEN_OUTSIDE: 'people.reach.givenOutside',
  SIGN_IN_FAILED: 'people.signIn.wrong',
  SIGN_IN_SLOWED: 'people.signIn.slowed',
  ACCOUNT_DISABLED: 'people.signIn.off',
  ACCOUNTS_DAMAGED: 'signIn.owner.account.damaged',
};

/** The apps that start with a value the person wanted to change. */
const appsOf = (cause: unknown): string[] => (cause instanceof Error && 'apps' in cause && Array.isArray(cause.apps) ? cause.apps : []);

const partOf = (cause: unknown, part: 'code' | 'status') => (cause && typeof cause === 'object' && part in cause ? String((cause as Record<string, unknown>)[part]) : '');
const codeOf = (cause: unknown) => partOf(cause, 'code');
const KEYS_LOCKED = '423';

/** Whether FLUJO said no for a reason that trying again does not change. */
export const isRefusal = (cause: unknown): boolean => codeOf(cause) in WORDS;

/** Says in the person's language why FLUJO said no; for any other reason it says `otherwise`, or what FLUJO said. */
export function useRefusalWords(): (cause: unknown, otherwise?: string) => string {
  const { t, formatList } = useI18n();
  return useCallback((cause, otherwise) => {
    const apps = appsOf(cause);
    if (apps.length > 0) return t('refused.startValue', { names: formatList(apps) });
    const words = partOf(cause, 'status') === KEYS_LOCKED ? 'keys.locked' : WORDS[codeOf(cause)];
    if (words) return t(words);
    return otherwise ?? (cause instanceof Error ? cause.message : String(cause));
  }, [t, formatList]);
}

/** Says why something could not be read, and that FLUJO keeps trying where that can help. */
export function useNotReadWords(): (cause: unknown) => string {
  const { t } = useI18n();
  const wordsOf = useRefusalWords();
  return useCallback((cause) => {
    if (!mayWorkLater(cause)) return wordsOf(cause);
    const status = partOf(cause, 'status');
    return wordsOf(cause, status ? t('notRead.error', { status }) : t('refused.later'));
  }, [t, wordsOf]);
}

/** Says that something is not saved, and why or that FLUJO keeps trying. */
export function useNotSavedWords(): (cause: unknown) => string {
  const { t } = useI18n();
  const wordsOf = useRefusalWords();
  return useCallback((cause) => (
    mayWorkLater(cause) ? t('settings.save.later') : t('settings.save.refused', { reason: wordsOf(cause) })
  ), [t, wordsOf]);
}
