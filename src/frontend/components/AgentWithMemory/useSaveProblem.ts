"use client";

import { useI18n } from '@/frontend/contexts/I18nContext';
import { PersonasApiError } from '@/frontend/services/personas';
import { mayWorkLater } from '@/frontend/services/personas/unsavedValues';

/** What a field says when it could not be stored: FLUJO goes on trying, or it said no, and why. */
export function useSaveProblem(): (failure: unknown) => string | undefined {
  const { t } = useI18n();
  return (failure) => {
    if (!failure) return undefined;
    if (mayWorkLater(failure)) return t('agentPage.notSavedYet');
    if (failure instanceof PersonasApiError && failure.code === 'PERSONA_WORK_ITEM_CIRCLE') return t('agentPage.task.circle');
    return t('agentPage.refused', { reason: failure instanceof Error ? failure.message : String(failure) });
  };
}
