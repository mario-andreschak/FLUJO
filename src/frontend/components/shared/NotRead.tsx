"use client";

import React from 'react';
import { Alert } from '@mui/material';
import { EmptyState, QuietButton } from '@/frontend/components/ui';
import Spinner from '@/frontend/components/shared/Spinner';
import WhyNotRead from '@/frontend/components/shared/WhyNotRead';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useIsReached } from '@/frontend/hooks/useIsReached';

interface NotReadProps {
  failure: unknown;
  /** Why, where the page knows it better than `failure` tells. */
  reason?: string;
  onTryAgain: () => unknown;
}

const TryAgain = ({ onTryAgain }: Pick<NotReadProps, 'onTryAgain'>) => {
  const { t } = useI18n();
  return <QuietButton size="small" onClick={() => void onTryAgain()}>{t('common.tryAgain')}</QuietButton>;
};

/** Stands where a page would be that could not be read. While FLUJO does not answer at all, the line above every page says so. */
export default function NotRead({ failure, reason, onTryAgain }: NotReadProps) {
  const { t } = useI18n();
  if (!useIsReached()) return <Spinner />;
  return <EmptyState title={t('notRead.page')} description={reason ?? <WhyNotRead cause={failure} />} action={<TryAgain onTryAgain={onTryAgain} />} />;
}

/** Stands above what was read before, or, with its own words, above a page of which one part is missing. */
export function MayBeOld({ failure, reason, onTryAgain, children }: NotReadProps & { children?: React.ReactNode }) {
  const { t } = useI18n();
  return useIsReached() && (
    <Alert severity="warning" action={<TryAgain onTryAgain={onTryAgain} />}>{children ?? t('notRead.old')} {reason ?? <WhyNotRead cause={failure} />}</Alert>
  );
}
