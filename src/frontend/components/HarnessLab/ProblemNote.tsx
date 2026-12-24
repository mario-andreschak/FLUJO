'use client';

import { Alert, Typography } from '@mui/material';
import { Fold } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { errorKey, type Problem } from './harnessApi';

export default function ProblemNote({ problem, onClose }: { problem: Problem; onClose?: () => void }) {
  const { t } = useI18n();
  return (
    <Alert severity="error" onClose={onClose}>
      {t(errorKey(problem.code))}
      {problem.details && <Fold title={t('harness.details')}><Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{problem.details}</Typography></Fold>}
    </Alert>
  );
}
