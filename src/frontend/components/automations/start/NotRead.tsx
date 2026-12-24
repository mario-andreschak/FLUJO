'use client';

import type { ReactNode } from 'react';
import { Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';

/** Says what could not be loaded, which is not the same as "there is none". */
export default function NotRead({ children, onAgain }: { children: ReactNode; onAgain: () => void }) {
  const { t } = useI18n();
  return (
    <Typography role="alert" variant="body2" color="error">
      {children} <QuietButton size="small" onClick={onAgain}>{t('common.tryAgain')}</QuietButton>
    </Typography>
  );
}
