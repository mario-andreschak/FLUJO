import { useCallback } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';

const WORDS: Readonly<Record<string, TranslationKey>> = {
  ADMIN_REQUIRED: 'refused.admin',
  HOST_ACCESS_REQUIRED: 'refused.host',
  WORKSPACE_ADMIN_REQUIRED: 'refused.workspace',
  TEAM_VIEW_ONLY: 'refused.viewOnly',
};

const codeOf = (cause: unknown) => (cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '');

/** Says in the person's language why FLUJO said no. */
export function useRefusalWords(): (cause: unknown) => string {
  const { t } = useI18n();
  return useCallback((cause) => {
    const words = WORDS[codeOf(cause)];
    if (words) return t(words);
    return cause instanceof Error ? cause.message : String(cause);
  }, [t]);
}
