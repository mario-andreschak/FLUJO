"use client";

import React from 'react';
import { Box, Typography } from '@mui/material';
import { EmptyState, QuietButton, Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Reading } from '@/frontend/hooks/useReading';
import { reasonOf } from '@/frontend/utils/request';

type Tried = Omit<Reading<unknown>, 'value' | 'show'>;

/** This person may not see it. Asking again changes nothing. */
export const isForbidden = ({ failure }: Pick<Tried, 'failure'>) => (failure as { status?: unknown } | undefined)?.status === 403;

/** Something could not be read. It can be tried again at once, when trying can help. */
export function NotLoaded({ from, children }: { from: Tried; children: React.ReactNode }) {
  const { t } = useI18n();
  return (
    <Box role="alert" sx={{ p: 1 }}>
      <Box sx={{ color: 'text.secondary' }}><Reason says={children}>{reasonOf(from.failure)}</Reason></Box>
      {!isForbidden(from) && (
        <QuietButton onClick={() => void from.readAgain()}>{t(from.isReadingAgain ? 'common.loading' : 'common.tryAgain')}</QuietButton>
      )}
    </Box>
  );
}

/** Shows what was read, that it is on its way, or that it did not work and can be tried again at once. */
export function Loaded<Value>({ from, failed, children }: {
  from: Tried & Pick<Reading<Value>, 'value'>;
  /** What did not work, in a sentence. */
  failed: string;
  children?: (value: Value) => React.ReactNode;
}) {
  const { t } = useI18n();
  if (from.value !== undefined) return children?.(from.value);
  if (!from.failure) return <Typography role="status" color="textSecondary" sx={{ p: 1 }}>{t('common.loading')}</Typography>;
  return <NotLoaded from={from}>{failed}</NotLoaded>;
}

/** A page has no list to show, because the list could not be read. */
export function ListNotLoaded({ title, reason, onAgain }: { title: string; reason: string; onAgain: () => unknown }) {
  const { t } = useI18n();
  return <EmptyState title={title} description={<Reason>{reason}</Reason>} action={<QuietButton onClick={() => void onAgain()}>{t('common.tryAgain')}</QuietButton>} />;
}
