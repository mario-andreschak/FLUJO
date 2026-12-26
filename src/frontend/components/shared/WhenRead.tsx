"use client";

import React from 'react';
import { Box, Typography } from '@mui/material';
import { Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Reading } from '@/frontend/hooks/useReading';
import { mayWorkLater } from '@/frontend/services/personas/unsavedValues';
import { reasonOf } from '@/frontend/utils/request';

interface WhenReadProps<Answer> {
  from: Pick<Reading<Answer>, 'value' | 'failure'>;
  /** What takes a while. */
  waiting?: string;
  children: (value: Answer) => React.ReactNode;
}

/** Shows what was read, that it is on its way, or in one sentence why it is not there. */
export default function WhenRead<Answer>({ from: { value, failure }, waiting, children }: WhenReadProps<Answer>) {
  const { t } = useI18n();
  if (value !== undefined) return children(value);
  if (!failure) return <Typography role="status" color="textSecondary">{waiting ?? t('common.loading')}</Typography>;
  return <Box role="alert" sx={{ color: 'text.secondary' }}>{mayWorkLater(failure) ? t('refused.later') : <Reason>{reasonOf(failure)}</Reason>}</Box>;
}
