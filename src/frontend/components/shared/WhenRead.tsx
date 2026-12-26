"use client";

import React from 'react';
import { Box, Typography } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Reading } from '@/frontend/hooks/useReading';
import { useRefusalWords } from '@/frontend/hooks/useRefusalWords';
import { mayWorkLater } from '@/frontend/services/personas/unsavedValues';

interface WhenReadProps<Answer> {
  from: Pick<Reading<Answer>, 'value' | 'failure'>;
  /** What takes a while. */
  waiting?: string;
  /**
   * What most people get. Until the answer is here its place is kept by it, so nothing below moves. Only names are
   * seen of it: headings, the labels of settings, the terms of a list, and what is marked `data-known`, but nothing
   * marked `data-value`. `null` where no two answers take the same room.
   */
  usually: Answer | null;
  children: (value: Answer) => React.ReactNode;
}

const NAMES_ONLY = {
  visibility: 'hidden',
  '& :is(h3, dt, [data-known])': { visibility: 'visible' },
  '& [data-value]': { visibility: 'hidden' },
};

/** Shows what was read, that it is on its way, or in one sentence why it is not there. */
export default function WhenRead<Answer>({ from: { value, failure }, waiting, usually, children }: WhenReadProps<Answer>) {
  const { t } = useI18n();
  const wordsOf = useRefusalWords();
  if (value !== undefined) return children(value);
  const isComing = !failure || mayWorkLater(failure);
  const place = usually !== null && isComing && <Box key="place" inert sx={NAMES_ONLY}>{children(usually)}</Box>;
  if (failure) {
    return (
      <>
        <Typography role="alert" color="textSecondary">{isComing ? t('refused.later') : wordsOf(failure)}</Typography>
        {place}
      </>
    );
  }
  const says = waiting ?? t('common.loading');
  return place ? <><Box role="status" sx={visuallyHidden}>{says}</Box>{place}</> : <Typography role="status" color="textSecondary">{says}</Typography>;
}
