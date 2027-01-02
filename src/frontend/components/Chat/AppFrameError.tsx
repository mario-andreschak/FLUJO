'use client';

import { Alert, Button, type SxProps, type Theme } from '@mui/material';
import Link from 'next/link';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { Reason } from '@/frontend/components/ui';
import { APP_VIEW_ADDRESS_PROBLEM } from './appViewEndpoints';

/** Why an app shows no view, with the way to the field that helps when its address is the cause. */
export default function AppFrameError({ message, onReload, sx }: { message: string; onReload?: () => void; sx?: SxProps<Theme> }) {
  const { t } = useI18n();
  const addressIsTheCause = message === APP_VIEW_ADDRESS_PROBLEM;
  return (
    <Alert
      severity={addressIsTheCause ? 'warning' : 'error'}
      sx={sx}
      action={addressIsTheCause
        ? <Button component={Link} href="/settings?section=network" color="inherit" size="small">{t('chat.app.addressSettings')}</Button>
        : onReload && <Button color="inherit" size="small" onClick={onReload}>{t('chat.app.reload')}</Button>}
    >
      {addressIsTheCause ? t('chat.app.addressHelp') : <Reason says={t('chat.app.loadFailed')}>{message}</Reason>}
    </Alert>
  );
}
