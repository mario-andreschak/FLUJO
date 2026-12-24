'use client';

import { Alert, Button, type SxProps, type Theme } from '@mui/material';
import Link from 'next/link';
import { useI18n } from '@/frontend/contexts/I18nContext';

/** Why an app shows no view, with the way to the field that helps when its address is the cause. */
export default function AppFrameError({ message, sx }: { message: string; sx?: SxProps<Theme> }) {
  const { t } = useI18n();
  const addressIsTheCause = message === t('chat.app.addressHelp');
  return (
    <Alert
      severity={addressIsTheCause ? 'warning' : 'error'}
      sx={sx}
      action={addressIsTheCause
        ? <Button component={Link} href="/settings?section=network" color="inherit" size="small">{t('chat.app.addressSettings')}</Button>
        : undefined}
    >
      {message}
    </Alert>
  );
}
