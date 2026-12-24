"use client";

import React from 'react';
import { Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Reading } from '@/frontend/hooks/useReading';
import { useRefusalWords } from '@/frontend/hooks/useRefusalWords';
import { mayWorkLater } from '@/frontend/services/personas/unsavedValues';

interface WhenReadProps<Answer> {
  from: Pick<Reading<Answer>, 'value' | 'failure'>;
  /** What takes a while. */
  waiting?: string;
  children: (value: Answer) => React.ReactNode;
}

/** Shows what was read, that it is on its way, or in one sentence why it is not there. */
export default function WhenRead<Answer>({ from: { value, failure }, waiting, children }: WhenReadProps<Answer>) {
  const { t } = useI18n();
  const wordsOf = useRefusalWords();
  if (value !== undefined) return children(value);
  if (!failure) return <Typography role="status" color="textSecondary">{waiting ?? t('common.loading')}</Typography>;
  return <Typography role="alert" color="textSecondary">{mayWorkLater(failure) ? t('refused.later') : wordsOf(failure)}</Typography>;
}
