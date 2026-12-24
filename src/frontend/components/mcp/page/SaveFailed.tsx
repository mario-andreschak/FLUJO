'use client';

import { Failed } from '@/frontend/chat/setup/Failed';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { AppProblem } from './appsStore';

/** Why something about an app was not saved, and what helps. */
export default function SaveFailed({ problem }: { problem?: AppProblem }) {
  const { t } = useI18n();
  if (!problem) return null;
  if (problem.needsHostAccess) return <Failed reason="">{t('apps.needsHostAccess')}</Failed>;
  return <Failed reason={problem.message}>{t(problem.refused ? 'apps.notSaved' : 'chat.page.notReached')}</Failed>;
}
