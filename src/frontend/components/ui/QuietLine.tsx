"use client";

import type { ReactNode } from 'react';
import { Box, IconButton } from '@mui/material';
import CloseRounded from '@mui/icons-material/CloseRounded';
import { useI18n } from '@/frontend/contexts/I18nContext';

/** One hint that stands there until the person uses or closes it. */
export default function QuietLine({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0, mt: 1.75, color: 'text.secondary' }}>
      {children}
      <IconButton size="small" aria-label={t('ui.close')} onClick={onClose}><CloseRounded fontSize="small" /></IconButton>
    </Box>
  );
}
