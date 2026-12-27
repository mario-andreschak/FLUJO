'use client';

import type { ReactNode } from 'react';
import { Alert } from '@mui/material';
import { Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { reasonParts } from '@/frontend/utils/request';

/** Nothing until there is a reason. */
export function Failed({ reason, children, action, onClose }: {
  reason?: string;
  /** What did not work, in a sentence. Not needed where the reason is one that says it all. */
  children?: ReactNode;
  /** What the person can do about it. */
  action?: ReactNode;
  /** The person read it. */
  onClose?: () => void;
}) {
  if (reason === undefined) return null;
  return (
    <Alert severity="error" onClose={onClose}>
      <Reason says={children}>{reason}</Reason>
      {action && <div>{action}</div>}
    </Alert>
  );
}

export function ConnectFailed({ reason }: { reason?: string }) {
  const { t } = useI18n();
  return <Failed reason={reason}>{reason !== undefined && !reasonParts(reason).says && t('chat.connect.failed')}</Failed>;
}
