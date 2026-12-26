"use client";

import React from 'react';
import { Box } from '@mui/material';
import { Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { mayWorkLater } from '@/frontend/services/personas/unsavedValues';
import { reasonOf } from '@/frontend/utils/request';

/** Says that something is not saved, and why or that FLUJO keeps trying. */
export default function NotSaved({ cause }: { cause: unknown }) {
  const { t } = useI18n();
  return (
    <Box role="alert" sx={{ color: 'error.main', overflowWrap: 'anywhere' }}>
      {mayWorkLater(cause) ? t('settings.save.later') : <Reason says={t('settings.save.refused')}>{reasonOf(cause)}</Reason>}
    </Box>
  );
}
