'use client';

import { useI18n } from '@/frontend/contexts/I18nContext';
import type { SaveAnswer } from '@/frontend/services/plannedExecutions';
import TechnicalText from './TechnicalText';

/** Why FLUJO did not save an automation: in plain words when it knows them, else what it said. */
export default function Refusal({ answer: { reason, error } }: { answer: SaveAnswer }) {
  const { t } = useI18n();
  if (reason?.kind === 'folder-not-allowed') return <div>{t('automations.reason.folder-not-allowed')}</div>;
  return error ? <TechnicalText>{error}</TechnicalText> : null;
}
