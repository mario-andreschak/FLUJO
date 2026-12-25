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
  SIGN_IN_FAILED: 'people.signIn.wrong',
  SIGN_IN_SLOWED: 'people.signIn.slowed',
  ACCOUNT_DISABLED: 'people.signIn.off',
  ACCOUNTS_DAMAGED: 'signIn.owner.account.damaged',
};

const codeOf = (cause: unknown) => (cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '');

/** Says in the person's language why FLUJO said no; for any other reason it says `otherwise`, or what FLUJO said. */
export function useRefusalWords(): (cause: unknown, otherwise?: string) => string {
  const { t } = useI18n();
  return useCallback((cause, otherwise) => {
    const words = WORDS[codeOf(cause)];
    if (words) return t(words);
    return otherwise ?? (cause instanceof Error ? cause.message : String(cause));
  }, [t]);
}

/** Says that something is not saved, and why or that FLUJO keeps trying. */
export function useNotSavedWords(): (cause: unknown) => string {
  const { t } = useI18n();
  const wordsOf = useRefusalWords();
  return useCallback((cause) => (
    mayWorkLater(cause) ? t('settings.save.later') : t('settings.save.refused', { reason: wordsOf(cause) })
  ), [t, wordsOf]);
}
