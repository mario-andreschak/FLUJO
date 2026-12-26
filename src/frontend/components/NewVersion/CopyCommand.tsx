"use client";

import React from 'react';
import { Box, Typography } from '@mui/material';
import CopyBlock from '@/frontend/components/shared/CopyBlock';
import { useI18n } from '@/frontend/contexts/I18nContext';

/** What a person runs themselves to renew this installation. */
export function CopyCommand({ command }: { command: string }) {
  const { t } = useI18n();
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, minWidth: 0 }}>
      <Typography variant="body2">{t('newVersion.byHand')}</Typography>
      <CopyBlock text={command} />
    </Box>
  );
}
