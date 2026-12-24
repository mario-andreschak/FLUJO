'use client';

import { Alert, Box } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { errorKey, type Problem } from './harnessApi';

export default function ProblemNote({ problem, onClose }: { problem: Problem; onClose?: () => void }) {
  const { t } = useI18n();
  return <Alert severity="error" onClose={onClose}>
    {t(errorKey(problem.code))}
    {problem.details && <Box component="details" sx={{ mt: 1 }}>
      <Box component="summary" sx={{ cursor: 'pointer' }}>{t('harness.details')}</Box>
      <Box sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{problem.details}</Box>
    </Box>}
  </Alert>;
}
