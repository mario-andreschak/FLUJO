'use client';

import { Alert } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { SaveProblem } from './appsStore';

/** Why something about an app was not saved, and what helps. */
export default function SaveFailed({ problem }: { problem?: SaveProblem }) {
  const { t } = useI18n();
  if (!problem) return null;
  return (
    <Alert severity="error">
      {t(problem.needsHostAccess ? 'apps.needsHostAccess' : 'apps.notSaved')}
      {!problem.needsHostAccess && problem.message && ` ${problem.message}`}
    </Alert>
  );
}
