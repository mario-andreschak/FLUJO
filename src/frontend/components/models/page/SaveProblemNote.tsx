'use client';

import { Typography } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { SaveProblem } from '@/frontend/utils/changesStore';

/** A change that is not saved yet, or that FLUJO did not take. */
export default function SaveProblemNote({ problem }: { problem: SaveProblem }) {
  const { t } = useI18n();
  return problem.refused
    ? <Failed reason={problem.message}>{t('aiModels.notSaved')}</Failed>
    : <Typography variant="body2" color="error">{t('ui.savesLater')}</Typography>;
}
