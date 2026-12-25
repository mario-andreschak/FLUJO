'use client';

import type { ReactNode } from 'react';
import { Alert } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useI18n } from '@/frontend/contexts/I18nContext';

/** The reason when only an admin may add the app, because it runs as a program on the computer of FLUJO. */
export const NEEDS_HOST_ACCESS = 'needs-host-access';

/** Why an app was not added. */
export default function AddFailed({ reason, children, onClose }: {
  reason?: string;
  onClose?: () => void;
  /** What did not work, when it is not the adding itself. */
  children?: ReactNode;
}) {
  const { t } = useI18n();
  if (reason === NEEDS_HOST_ACCESS) return <Alert severity="error" onClose={onClose}>{t('apps.needsHostAccess')}</Alert>;
  return <Failed reason={reason} onClose={onClose}>{children ?? t('apps.add.failed')}</Failed>;
}
